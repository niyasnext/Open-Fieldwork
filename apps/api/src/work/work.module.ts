import { checkReplyChoice, replyChoiceInput } from '../communications/email-reply-to';
import { copyPayload } from '../communications/email-copy';
import { documentRecipients } from '../communications/email-recipients';
import { chooseRecipients, recipientChoiceInput, recipientPayload } from '../communications/recipient-choice';
import {
  JobFollowUpReportController,
  JobFollowUpsController,
  PublicJobFollowUpsController,
  queueAutomaticFollowUp,
} from './job-follow-ups';
import { copyScheduleToJob, copyScheduleToQuote, QuoteScheduleController } from './quote-schedule';
import { scheduleFits } from '../finance/progress-policy';
import { scheduleFacts } from '../finance/progress-policy';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { QuoteStatus } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { accessibleJob, clientProperty, documentInclude, nextNumber, office } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { takeCustomFields, transferCustomFields, writeCustomValues } from '../operations/custom-fields';
import { captureReminderEpisode, cancelDocumentReminders } from '../reminders/reminder-hooks';
import { documentSchema, id, jobLineSchema, money, parse, pageLimit, patchOf } from '../common/validation';
import { expectedUpdatedAt, requireCurrent } from '../common/stale';
import { seriesForField } from '../scheduling/series';
import { assertItemImages } from '../documents/item-images';
import { DocumentsModule } from '../documents/documents.module';
import { EmailAttachmentsService } from '../documents/email-attachments';
import { emailMessageInput } from '../communications/email-template-policy';
import { includedLine, nextQuoteStatus } from '../common/money';
import { assertApprovable, quoteInputSchema, quoteLines } from './quote-options';
import { applyDefaultDisclaimer, assertSalesperson, clientViewKeys, resolveQuoteDetails } from './quote-details';
import { quoteViewDefaults } from '../operations/document-settings';
import { QuoteTemplatesController } from './quote-templates';
import { depositFields, requiredDepositCents } from '../finance/deposit-policy';
import { depositSelect, depositView } from '../finance/deposits';
import {
  activeVersion,
  recordAcceptance,
  supersedeAcceptance,
  termsChanged,
  versionListSelect,
  type QuoteSnapshot,
} from './quote-versions';
import { attachNewJobChecklists } from '../checklists/checklist-hooks';
import { defaultJobInvoicing, jobClosedInvoicing, invoicingSummary } from '../invoicing/invoicing-hooks';
import { BillingService } from '../finance/billing.service';
import { BillingModule } from '../finance/billing.module';
import { jobInvoiceWhere, mergeJobInvoices } from '../finance/billing-ledger';
import { effectivePermissions, RequirePermission, requirePermission, viewsArea } from '../common/permissions';
import { expenseScope } from '../expenses/expense-access';
import { Prisma } from '@prisma/client';
import { documentTax, snapshotData, storedSnapshot } from '../finance/taxes';
import {
  endingSoon,
  jobDeletionBlockers,
  jobDeletionRefusal,
  jobDisplayStatus,
  jobFilters,
  jobFilterWhere,
  openVisitsAtClose,
} from './job-status';
import { METRIC_WINDOW_DAYS, visitMetrics } from './job-metrics';
import { bindChecklistJob, ensureChecklistCompletion } from '../checklists/checklist-hooks';
import { visitCompletedInvoicing } from '../invoicing/invoicing-hooks';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import { withMentions } from '../crm/note-mentions';

const companyTimeZone = async (db: { company: Prisma.CompanyDelegate }, companyId: string) =>
  (await db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } })).timeZone;
/** Closing resolves open visits explicitly: due ones are completed or cancelled, later ones cancelled. */
const closeJobInput = z
  .object({ dueVisits: z.enum(['COMPLETE', 'CANCEL']).optional(), laterVisits: z.enum(['CANCEL']).optional() })
  .strict();
const similarJobInput = z.object({ clientId: id.optional(), propertyId: id.nullable().optional() }).strict();
function quoteDeposit(deposit: Parameters<typeof depositFields>[0], totalCents: number) {
  try {
    return depositFields(deposit, totalCents);
  } catch (error) {
    throw new BadRequestException((error as Error).message);
  }
}
@ApiTags('Quotes')
@Controller('quotes')
class QuotesController {
  constructor(
    private readonly db: PrismaService,
    private readonly attachments: EmailAttachmentsService,
  ) {}
  @Get() async list(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.quote.findMany({
      where: { companyId: req.actor.companyId },
      include: documentInclude,
      orderBy: { createdAt: 'desc' },
      take: pageLimit,
    });
  }
  @Get(':id') async get(@Req() req: AuthRequest, @Param('id') quoteId: string) {
    office(req.actor);
    const result = await this.db.quote.findFirst({
      where: { id: quoteId, companyId: req.actor.companyId },
      include: {
        ...documentInclude,
        salesperson: { select: { id: true, name: true } },
        job: true,
        deposits: { select: depositSelect, orderBy: { receivedAt: 'asc' } },
        versions: { select: versionListSelect, orderBy: { version: 'desc' } },
      },
    });
    if (!result) throw new NotFoundException('Quote not found');
    // An approved quote whose acceptance was superseded by an edit keeps its status but needs approval again.
    const acceptance = result.versions.find((row) => !row.supersededAt) ?? null;
    return {
      ...result,
      deposits: result.deposits.map(depositView),
      acceptance,
      acceptanceRemoved: result.status === 'APPROVED' && !acceptance,
    };
  }
  @RequirePermission({ area: 'quotes', level: 'EDIT' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    // Field values entered on the create form.
    const { rest, values: customFields } = takeCustomFields(body);
    const {
      deposit,
      acknowledgeApprovalChange: _acknowledge,
      applyDisclaimerToFutureQuotes,
      salespersonId,
      clientMessage,
      disclaimer,
      showQuantities,
      showUnitPrices,
      showLineTotals,
      showTotals,
      showSignatureLine,
      ...input
    } = parse(quoteInputSchema, rest);
    return this.db.serial(async (tx) => {
      await assertItemImages(
        tx,
        req.actor.companyId,
        input.lineItems.map((line) => line.imageId),
      );
      const tax = await documentTax(tx, req.actor.companyId, input);
      const { lineItems, ...totals } = money({ ...input, taxBps: tax.taxBps, lineItems: quoteLines(input.lineItems) });
      const required = quoteDeposit(deposit, totals.totalCents);
      await clientProperty(tx, req.actor.companyId, input.clientId, input.propertyId, req.actor);
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: {
          quoteDisclaimer: true,
          quoteShowQuantities: true,
          quoteShowUnitPrices: true,
          quoteShowLineTotals: true,
          quoteShowTotals: true,
          quoteShowSignatureLine: true,
        },
      });
      const details = resolveQuoteDetails(
        {
          salespersonId,
          clientMessage,
          disclaimer,
          showQuantities,
          showUnitPrices,
          showLineTotals,
          showTotals,
          showSignatureLine,
        },
        null,
        { disclaimer: company.quoteDisclaimer, view: quoteViewDefaults(company) },
      );
      await assertSalesperson(tx, req.actor.companyId, details.salespersonId);
      if (applyDisclaimerToFutureQuotes) await applyDefaultDisclaimer(tx, req.actor, details.disclaimer);
      const result = await tx.quote.create({
        data: {
          companyId: req.actor.companyId,
          number: await nextNumber(tx, req.actor.companyId, 'quote'),
          clientId: input.clientId,
          propertyId: input.propertyId,
          title: input.title,
          description: input.description,
          dueAt: input.dueAt,
          ...details,
          ...totals,
          discountBps: input.discountBps ?? null,
          ...snapshotData(tax),
          ...required,
          lineItems: { create: lineItems },
        },
        include: documentInclude,
      });
      await transferCustomFields(tx, req.actor.companyId, [{ type: 'PROPERTY', id: result.propertyId }], {
        type: 'QUOTE',
        id: result.id,
      });
      await record(
        tx,
        req.actor,
        'quote.created',
        'quote',
        result.id,
        details.salespersonId ? { salespersonId: details.salespersonId } : undefined,
      );
      // Values typed on the create form win over transferred ones.
      await writeCustomValues(tx, req.actor, 'QUOTE', result.id, customFields);
      if (applyDisclaimerToFutureQuotes)
        await record(tx, req.actor, 'settings.quote_disclaimer_updated', 'company', req.actor.companyId, {
          fromQuoteId: result.id,
        });
      return result;
    });
  }
  @RequirePermission({ area: 'quotes', level: 'EDIT' })
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') quoteId: string, @Body() body: unknown) {
    office(req.actor);
    const {
      deposit,
      acknowledgeApprovalChange,
      applyDisclaimerToFutureQuotes,
      salespersonId,
      clientMessage,
      disclaimer,
      showQuantities,
      showUnitPrices,
      showLineTotals,
      showTotals,
      showSignatureLine,
      expectedUpdatedAt: expected,
      ...input
    } = parse(quoteInputSchema.extend({ expectedUpdatedAt }).strict(), body);
    return this.db.serial(async (tx) => {
      await assertItemImages(
        tx,
        req.actor.companyId,
        input.lineItems.map((line) => line.imageId),
      );
      const tax = await documentTax(tx, req.actor.companyId, input);
      const { lineItems, ...totals } = money({ ...input, taxBps: tax.taxBps, lineItems: quoteLines(input.lineItems) });
      const requested = deposit ? quoteDeposit(deposit, totals.totalCents) : null;
      const quote = await tx.quote.findFirst({
        where: { id: quoteId, companyId: req.actor.companyId },
      });
      if (!quote) throw new NotFoundException();
      requireCurrent(quote, expected, 'quote');
      if (!['DRAFT', 'CHANGES_REQUESTED', 'APPROVED'].includes(quote.status))
        throw new ConflictException('Only draft, changes-requested or approved quotes can be edited');
      const details = resolveQuoteDetails(
        {
          salespersonId,
          clientMessage,
          disclaimer,
          showQuantities,
          showUnitPrices,
          showLineTotals,
          showTotals,
          showSignatureLine,
        },
        quote,
        null,
      );
      await assertSalesperson(tx, req.actor.companyId, details.salespersonId, quote.salespersonId);
      // Without a new requirement the current one is kept and follows the new total.
      const required = requested ?? {
        depositKind: quote.depositKind,
        depositValue: quote.depositValue,
        depositCents: requiredDepositCents(quote.depositKind, quote.depositValue, totals.totalCents),
      };
      // A deposit that is the payment schedule's first installment changes with the schedule, and the
      // schedule must still fit the new total (a fixed schedule's last installment takes the rest).
      if (
        quote.scheduleDeposit &&
        requested &&
        (requested.depositKind !== quote.depositKind || requested.depositValue !== quote.depositValue)
      )
        throw new ConflictException(
          "The required deposit is the payment schedule's first installment; change it in the payment schedule",
        );
      if (
        !scheduleFits(
          await tx.quoteInstallment.findMany({
            where: { quoteId },
            select: { position: true, kind: true, value: true },
          }),
          totals.totalCents,
        )
      )
        throw new ConflictException('The quote total no longer covers its payment schedule; adjust the schedule first');
      let termsKept = false;
      let superseded: Awaited<ReturnType<typeof supersedeAcceptance>> = null;
      if (quote.status === 'APPROVED') {
        // The quote stays approved; an edit to the accepted terms removes the client's acceptance, which
        // staff must acknowledge, and keeps the accepted version as history. Other fields change without it.
        if (input.clientId !== quote.clientId) throw new ConflictException('An approved quote keeps its client');
        const accepted = await activeVersion(tx, quoteId);
        if (accepted) {
          termsKept = !termsChanged(accepted.snapshot as unknown as QuoteSnapshot, {
            description: input.description ?? quote.description,
            clientMessage: details.clientMessage,
            disclaimer: details.disclaimer,
            discountCents: totals.discountCents,
            discountBps: input.discountBps ?? null,
            taxName: tax.taxName,
            taxComponents: tax.taxComponents,
            taxBps: totals.taxBps,
            depositKind: required.depositKind,
            depositValue: required.depositValue,
            lineItems,
          });
          if (!termsKept) {
            if (!acknowledgeApprovalChange)
              throw new ConflictException(
                "Editing the accepted terms removes the client's approval. Confirm to continue.",
              );
            superseded = await supersedeAcceptance(tx, req.actor, quoteId);
          }
        }
        const recorded = await tx.deposit.aggregate({
          where: { companyId: req.actor.companyId, quoteId, voidedAt: null },
          _sum: { amountCents: true },
        });
        if ((recorded._sum.amountCents ?? 0) > totals.totalCents)
          throw new ConflictException('The quote total cannot fall below the deposits already recorded for it');
      }
      await clientProperty(tx, req.actor.companyId, input.clientId, input.propertyId);
      const result = await tx.quote.update({
        where: { id: quoteId },
        data: termsKept
          ? {
              propertyId: input.propertyId ?? null,
              title: input.title,
              dueAt: input.dueAt,
              salespersonId: details.salespersonId,
              ...Object.fromEntries(clientViewKeys.map((key) => [key, details[key]])),
            }
          : {
              clientId: input.clientId,
              propertyId: input.propertyId ?? null,
              title: input.title,
              description: input.description,
              dueAt: input.dueAt,
              ...details,
              ...totals,
              discountBps: input.discountBps ?? null,
              ...snapshotData(tax),
              ...required,
              lineItems: { deleteMany: {}, create: lineItems },
            },
        include: documentInclude,
      });
      if (applyDisclaimerToFutureQuotes) await applyDefaultDisclaimer(tx, req.actor, details.disclaimer);
      const salesperson =
        details.salespersonId !== quote.salespersonId
          ? { salespersonFrom: quote.salespersonId, salespersonTo: details.salespersonId }
          : {};
      if (superseded)
        await record(tx, req.actor, 'quote.revised_after_approval', 'quote', quoteId, {
          supersededVersion: superseded.version,
          totalBefore: quote.totalCents,
          totalAfter: result.totalCents,
          ...salesperson,
        });
      else
        await record(
          tx,
          req.actor,
          'quote.updated',
          'quote',
          quoteId,
          Object.keys(salesperson).length ? salesperson : undefined,
        );
      if (applyDisclaimerToFutureQuotes)
        await record(tx, req.actor, 'settings.quote_disclaimer_updated', 'company', req.actor.companyId, {
          fromQuoteId: quoteId,
        });
      return result;
    });
  }
  @RequirePermission({ area: 'quotes', level: 'EDIT' })
  @Post(':id/transition')
  transition(@Req() req: AuthRequest, @Param('id') quoteId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({
          action: z.enum(['send', 'approve', 'request_changes', 'archive', 'request_reapproval', 'resend']),
          // The quote PDF (off by default) and files from its notes.
          attachPdf: z.boolean().optional(),
          attachmentIds: z
            .array(id)
            .max(10)
            .refine((ids) => new Set(ids).size === ids.length, 'Choose each file once')
            .optional(),
          // The email's subject and message as changed for this send.
          message: emailMessageInput.optional(),
          // Where replies to this email go, when changed on the send screen.
          replyTo: replyChoiceInput.optional(),
          // A blind copy of this email to the person sending it.
          copyToSender: z.boolean().optional(),
          // People left out of this email and other addresses added to it.
          recipients: recipientChoiceInput.optional(),
        })
        .strict()
        .refine(
          (value) =>
            value.action === 'send' ||
            value.action === 'request_reapproval' ||
            value.action === 'resend' ||
            (value.attachPdf === undefined &&
              value.attachmentIds === undefined &&
              value.message === undefined &&
              value.replyTo === undefined &&
              value.copyToSender === undefined &&
              value.recipients === undefined),
          'Attachments and a message go with sending the quote',
        ),
      body,
    );
    // A resend is a send of a quote already awaiting a response; its new email starts a new
    // follow-up schedule and replaces the pending one (captureReminderEpisode supersedes the earlier episode).
    const sending = input.action === 'send' || input.action === 'request_reapproval' || input.action === 'resend';
    if (input.action === 'archive') requirePermission(req.actor, { area: 'quotes', level: 'DELETE' });
    return this.db.serial(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: { id: quoteId, companyId: req.actor.companyId },
        include: { lineItems: true },
      });
      if (!quote) throw new NotFoundException();
      // Checked before the quote changes: files from its notes, within 10 MB together with the PDF.
      const files = sending
        ? await this.attachments.check(req.actor, 'QUOTE', quoteId, !!input.attachPdf, input.attachmentIds ?? [], tx)
        : [];
      if (input.replyTo) await checkReplyChoice(tx, req.actor.companyId, 'QUOTES', input.replyTo);
      // Checked against who the email would go to now.
      const chosen = input.recipients
        ? chooseRecipients(
            (await documentRecipients(tx, req.actor.companyId, 'QUOTE', quoteId)).recipients,
            input.recipients,
          )
        : null;
      let status: QuoteStatus;
      try {
        status = nextQuoteStatus(quote.status, input.action) as QuoteStatus;
      } catch (e) {
        throw new ConflictException((e as Error).message);
      }
      if (input.action === 'send' && quote.lineItems.length === 0)
        throw new BadRequestException('Add line items before sending');
      if (input.action === 'approve') assertApprovable(quote.lineItems);
      if (input.action === 'request_reapproval' && (await activeVersion(tx, quoteId)))
        throw new ConflictException("The client's approval still stands; editing the accepted terms removes it first");
      const result = await tx.quote.update({
        where: { id: quoteId },
        data: {
          status,
          ...(sending ? { sentAt: new Date() } : {}),
          ...(input.action === 'approve' ? { approvedAt: new Date() } : {}),
        },
        include: documentInclude,
      });
      const sendDetails = {
        ...(files.length ? { attachments: files.map((file) => ({ id: file.id, fileName: file.fileName })) } : {}),
        ...(input.message ? { messageEdited: true } : {}),
        ...(sending && input.copyToSender ? { copyToSender: true } : {}),
        ...(chosen?.leaveOut.length ? { leftOut: chosen.leaveOut } : {}),
        ...(chosen?.others.length ? { added: chosen.others } : {}),
      };
      await record(
        tx,
        req.actor,
        `quote.${input.action}`,
        'quote',
        quoteId,
        Object.keys(sendDetails).length ? sendDetails : undefined,
      );
      // An archived opportunity's tasks are deleted.
      if (input.action === 'archive')
        await tx.opportunityTask.deleteMany({ where: { companyId: req.actor.companyId, quoteId } });
      if (input.action === 'approve')
        await recordAcceptance(
          tx,
          req.actor.companyId,
          quoteId,
          { method: 'STAFF_RECORDED', acceptedById: req.actor.id },
          result.approvedAt!,
        );
      if (sending) {
        const event = await enqueue(tx, req.actor.companyId, 'quote.send_requested', {
          quoteId,
          ...(input.attachPdf ? { attachPdf: true } : {}),
          ...(files.length ? { attachmentIds: files.map((file) => file.id) } : {}),
          ...(input.message ? { message: input.message } : {}),
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
          ...copyPayload(input.copyToSender, req.actor.id),
          ...(chosen ? recipientPayload(chosen) : {}),
          senderId: req.actor.id,
        });
        await this.attachments.markSent(
          tx,
          req.actor.companyId,
          files.map((file) => file.id),
          result.sentAt!,
        );
        await captureReminderEpisode(
          tx,
          req.actor.companyId,
          'QUOTE',
          quoteId,
          event.id,
          result.sentAt!,
          chosen?.leaveOut,
        );
      } else await cancelDocumentReminders(tx, req.actor.companyId, 'QUOTE', quoteId, 'DOCUMENT_INELIGIBLE');
      return result;
    });
  }
  /**
   * A new draft quote with the same line items (and their optional choices), title,
   * client message, client view settings, disclaimer, deposit requirement, discount and tax snapshot, for the same or
   * another client. Not copied: the description, salesperson, due date, approvals and versions, recorded deposits,
   * follow-ups, change requests and conversion.
   */
  @RequirePermission({ area: 'quotes', level: 'EDIT' }, { switch: 'showPricing' })
  @Post(':id/similar')
  similar(@Req() req: AuthRequest, @Param('id') quoteId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(similarJobInput, body ?? {});
    return this.db.serial(async (tx) => {
      const source = await tx.quote.findFirst({
        where: { id: quoteId, companyId: req.actor.companyId },
        include: { lineItems: { orderBy: { position: 'asc' } } },
      });
      if (!source) throw new NotFoundException('Quote not found');
      const clientId = input.clientId ?? source.clientId;
      const propertyId =
        input.propertyId !== undefined ? input.propertyId : clientId === source.clientId ? source.propertyId : null;
      await clientProperty(tx, req.actor.companyId, clientId, propertyId ?? undefined, req.actor);
      const lines = quoteLines(
        source.lineItems.map(
          ({ name, quantity, unitPriceCents, unitCostCents, taxable, optional, selected, imageId }) => ({
            name,
            quantity: Number(quantity),
            unitPriceCents,
            unitCostCents,
            taxable,
            optional,
            selected,
            imageId,
          }),
        ),
      );
      const { lineItems, ...totals } = money({
        lineItems: lines,
        taxBps: source.taxBps,
        discountCents: source.discountCents,
        discountBps: source.discountBps,
      });
      const result = await tx.quote.create({
        data: {
          companyId: req.actor.companyId,
          number: await nextNumber(tx, req.actor.companyId, 'quote'),
          clientId,
          propertyId,
          title: source.title,
          clientMessage: source.clientMessage,
          disclaimer: source.disclaimer,
          ...Object.fromEntries(clientViewKeys.map((key) => [key, source[key]])),
          ...totals,
          discountBps: source.discountBps,
          ...snapshotData(storedSnapshot(source)),
          depositKind: source.depositKind,
          depositValue: source.depositValue,
          depositCents: requiredDepositCents(source.depositKind, source.depositValue, totals.totalCents),
          // The payment schedule is copied too.
          scheduleDeposit: source.scheduleDeposit,
          lineItems: { create: lineItems },
        },
        include: documentInclude,
      });
      await copyScheduleToQuote(tx, req.actor.companyId, quoteId, result.id);
      await transferCustomFields(tx, req.actor.companyId, [{ type: 'PROPERTY', id: result.propertyId }], {
        type: 'QUOTE',
        id: result.id,
      });
      await record(tx, req.actor, 'quote.created', 'quote', result.id, { similarTo: quoteId });
      return result;
    });
  }
  @RequirePermission({ area: 'quotes', level: 'EDIT' }, { area: 'jobs', level: 'EDIT' })
  @Post(':id/convert')
  convert(@Req() req: AuthRequest, @Param('id') quoteId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: { id: quoteId, companyId: req.actor.companyId },
        include: { lineItems: true, job: true },
      });
      if (!quote) throw new NotFoundException();
      if (quote.job)
        return tx.job.findUnique({
          where: { id: quote.job.id },
          include: documentInclude,
        });
      if (quote.status !== 'APPROVED') throw new ConflictException('Only approved quotes can become jobs');
      // Selected optional items become regular job items; items the client left out are not carried over.
      const included = quote.lineItems.filter(includedLine).sort((a, b) => a.position - b.position);
      await clientProperty(tx, req.actor.companyId, quote.clientId, quote.propertyId ?? undefined, req.actor);
      const result = await tx.job.create({
        data: {
          companyId: req.actor.companyId,
          number: await nextNumber(tx, req.actor.companyId, 'job'),
          quoteId,
          clientId: quote.clientId,
          propertyId: quote.propertyId,
          title: quote.title,
          description: quote.description,
          // The salesperson is visible on jobs and invoices that come from the quote.
          salespersonId: quote.salespersonId,
          taxBps: quote.taxBps,
          discountCents: quote.discountCents,
          discountBps: quote.discountBps,
          // The named tax snapshot carries over.
          taxName: quote.taxName,
          taxComponents: quote.taxComponents ?? Prisma.DbNull,
          subtotalCents: quote.subtotalCents,
          taxCents: quote.taxCents,
          totalCents: quote.totalCents,
          lineItems: {
            create: included.map(
              ({ name, quantity, unitPriceCents, unitCostCents, taxable, totalCents, imageId }, position) => ({
                name,
                quantity,
                unitPriceCents,
                unitCostCents,
                taxable,
                totalCents,
                position,
                // The item's image, read-only on the job.
                imageId,
              }),
            ),
          },
        },
        include: documentInclude,
      });
      // Transferable property and quote values follow the work onto the job.
      await transferCustomFields(
        tx,
        req.actor.companyId,
        [
          { type: 'PROPERTY', id: result.propertyId },
          { type: 'QUOTE', id: quoteId },
        ],
        { type: 'JOB', id: result.id },
      );
      await attachNewJobChecklists(tx, req.actor, result.id);
      // The accepted payment schedule carries over to the job.
      await copyScheduleToJob(tx, req.actor, quoteId, result);
      await defaultJobInvoicing(tx, req.actor, result.id);
      await tx.quote.update({
        where: { id: quoteId },
        data: { status: 'CONVERTED' },
      });
      await record(tx, req.actor, 'quote.converted', 'quote', quoteId, {
        jobId: result.id,
        excludedItemIds: quote.lineItems.filter((line) => !includedLine(line)).map((line) => line.id),
      });
      return result;
    });
  }
}
/** A job's invoices; with invoices off, only the number of the one it is billed on. */
function shownInvoices<T extends { id: string; number: number; status: string }>(
  actor: AuthRequest['actor'],
  invoices: T[],
) {
  const current = invoices.find((row) => row.status !== 'VOID') ?? null;
  return viewsArea(actor, 'invoices')
    ? { invoices, invoice: current }
    : { invoices: [], invoice: current && { id: current.id, number: current.number } };
}
/** A job's notes, newest first, without the idempotency key and fingerprint of notes synced from a device. */
// Deleted notes are hidden; an edited note says when it changed. With the files attached to each.
const noteList = {
  where: { deletedAt: null },
  orderBy: { createdAt: 'desc' as const },
  select: {
    id: true,
    companyId: true,
    jobId: true,
    authorId: true,
    body: true,
    createdAt: true,
    editedAt: true,
    linked: true,
    linkedTo: true,
    attachments: {
      where: { status: 'READY', removedAt: null },
      orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
      select: { id: true, fileName: true, contentType: true, size: true, createdAt: true },
    },
  },
};
/** Notes name their author (a note written offline is the writer's, whenever it synced). And who they mention, with read receipts. */
async function withNoteAuthors<T extends { id: string; authorId: string }>(
  db: PrismaService,
  companyId: string,
  notes: T[],
) {
  const authors = await db.user.findMany({
    where: { companyId, id: { in: [...new Set(notes.map((note) => note.authorId))] } },
    select: { id: true, name: true },
  });
  return withMentions(
    db,
    companyId,
    notes.map((note) => ({ ...note, author: authors.find((author) => author.id === note.authorId) ?? null })),
  );
}
const fieldJobSelect = (userId: string) =>
  ({
    id: true,
    number: true,
    title: true,
    description: true,
    status: true,
    recurringRule: true,
    // Field users see when the job was created (lists and the job heading).
    createdAt: true,
    client: { select: { id: true, name: true, phone: true } },
    property: true,
    visits: {
      where: { assignments: { some: { userId } } },
      orderBy: { startAt: 'asc' as const },
      select: {
        id: true,
        jobId: true,
        startAt: true,
        endAt: true,
        anytime: true,
        status: true,
        completedAt: true,
        // The web app finds the visits this user may complete by `userId`, as in the office's answer.
        assignments: { select: { userId: true, user: { select: { id: true, name: true } } } },
      },
    },
    notes: noteList,
    checklistItems: { orderBy: { position: 'asc' as const } },
  }) as const;
/** The series of a job as field users get it, in both shapes a job carries. */
const fieldSeries = (job: { recurringRule: string | null }) => {
  const recurrence = seriesForField(job.recurringRule);
  return { recurringRule: recurrence && JSON.stringify(recurrence), recurrence };
};
@ApiTags('Jobs')
@Controller('jobs')
class JobsController {
  constructor(
    private readonly db: PrismaService,
    private readonly billing: BillingService,
  ) {}
  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown) {
    // Office lists filter by status and job type.
    const filters = parse(
      z.object({ status: z.enum(jobFilters).optional(), type: z.enum(['ONE_OFF', 'RECURRING']).optional() }).strict(),
      query ?? {},
    );
    if (req.actor.role === 'FIELD')
      return (
        await this.db.job.findMany({
          where: {
            companyId: req.actor.companyId,
            visits: { some: { assignments: { some: { userId: req.actor.id } } } },
          },
          select: fieldJobSelect(req.actor.id),
          orderBy: { createdAt: 'desc' },
          take: pageLimit,
        })
      ).map((job) => ({ ...job, recurringRule: fieldSeries(job).recurringRule }));
    const now = new Date(),
      timeZone = await companyTimeZone(this.db, req.actor.companyId),
      today = localDate(now, timeZone);
    const jobs = await this.db.job.findMany({
      where: {
        companyId: req.actor.companyId,
        ...(filters.status ? jobFilterWhere(filters.status, now, timeZone) : {}),
        ...(filters.type ? { recurringRule: filters.type === 'RECURRING' ? { not: null } : null } : {}),
      },
      include: {
        ...documentInclude,
        invoicingReminders: { where: { state: 'OPEN', dueDate: { lte: today } }, select: { id: true }, take: 1 },
        visits: {
          orderBy: { startAt: 'asc' },
          include: {
            assignments: {
              include: { user: { select: { id: true, name: true } } },
            },
            completedBy: { select: { id: true, name: true } },
          },
        },
        invoices: { orderBy: { createdAt: 'desc' } },
        invoiceJobs: { select: { invoice: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: pageLimit,
    });
    return jobs.map(({ invoiceJobs, invoicingReminders, ...job }) => {
      const invoices = mergeJobInvoices(job.invoices, invoiceJobs);
      const requiresInvoicing = invoicingReminders.length > 0;
      return {
        ...job,
        ...shownInvoices(req.actor, invoices),
        requiresInvoicing,
        displayStatus: jobDisplayStatus(job, requiresInvoicing, now, timeZone),
        endingSoon: endingSoon(job, now, timeZone),
      };
    });
  }
  /**
   * Counts of jobs by status (overlapping, like the list filters) and the visits of the last
   * and next 30 days with their value (see job-metrics.ts). Office users; values are removed without Show pricing.
   */
  @Get('metrics') async metrics(@Req() req: AuthRequest) {
    office(req.actor);
    const companyId = req.actor.companyId,
      now = new Date(),
      timeZone = await companyTimeZone(this.db, companyId),
      today = localDate(now, timeZone);
    const statuses = [
      'ACTIVE',
      'ENDING_SOON',
      'LATE',
      'TODAY',
      'UPCOMING',
      'UNSCHEDULED',
      'ACTION_REQUIRED',
      'REQUIRES_INVOICING',
    ] as const;
    const counts = await Promise.all(
      statuses.map((status) => this.db.job.count({ where: { companyId, ...jobFilterWhere(status, now, timeZone) } })),
    );
    const from = localMidnight(addDays(today, -METRIC_WINDOW_DAYS), timeZone),
      until = localMidnight(addDays(today, METRIC_WINDOW_DAYS), timeZone);
    const inWindow = await this.db.visit.findMany({
      where: { companyId, status: { not: 'CANCELLED' }, startAt: { gte: from, lt: until } },
      select: { jobId: true },
    });
    const jobIds = [...new Set(inWindow.map((visit) => visit.jobId))];
    const [jobs, visits] = await Promise.all([
      this.db.job.findMany({
        where: { companyId, id: { in: jobIds } },
        select: { id: true, billingBasis: true, subtotalCents: true },
      }),
      this.db.visit.findMany({
        where: { companyId, jobId: { in: jobIds }, status: { not: 'CANCELLED' } },
        select: { id: true, jobId: true, status: true, startAt: true, lineItems: { select: { totalCents: true } } },
      }),
    ]);
    const { recentVisits, scheduledVisits } = visitMetrics(
      visits.map(({ lineItems, ...visit }) => ({
        ...visit,
        lineCents: lineItems.reduce((sum, line) => sum + line.totalCents, 0),
      })),
      jobs,
      now,
      timeZone,
    );
    return {
      overview: Object.fromEntries(statuses.map((status, index) => [status, counts[index]])),
      recentVisits,
      scheduledVisits,
      windowDays: METRIC_WINDOW_DAYS,
    };
  }
  @Get(':id') async get(@Req() req: AuthRequest, @Param('id') jobId: string) {
    await accessibleJob(this.db, req.actor, jobId);
    if (req.actor.role === 'FIELD') {
      const result = await this.db.job.findUniqueOrThrow({
        where: { id: jobId },
        select: fieldJobSelect(req.actor.id),
      });
      return {
        ...result,
        notes: await withNoteAuthors(this.db, req.actor.companyId, result.notes),
        ...fieldSeries(result),
      };
    }
    const sees = effectivePermissions(req.actor);
    const result = await this.db.job.findUniqueOrThrow({
      where: { id: jobId },
      include: {
        ...documentInclude,
        salesperson: { select: { id: true, name: true } },
        // The job links back to the quote it was converted from.
        quote: { select: { id: true, number: true, title: true } },
        visits: {
          orderBy: { startAt: 'asc' },
          include: {
            assignments: {
              include: { user: { select: { id: true, name: true } } },
            },
            completedBy: { select: { id: true, name: true } },
          },
        },
        invoices: { orderBy: { createdAt: 'desc' } },
        invoiceJobs: { select: { invoice: true } },
        // Time and expenses follow the person's own levels.
        expenses: { where: { ...expenseScope(req.actor), deletedAt: null } },
        timeEntries: {
          where: { deletedAt: null, ...(sees.timesheets === 'ALL' ? {} : { userId: req.actor.id }) },
          include: { user: { select: { id: true, name: true } } },
        },
        notes: noteList,
        checklistItems: { orderBy: { position: 'asc' } },
      },
    });
    const { invoiceJobs, ...detail } = result;
    const invoices = mergeJobInvoices(detail.invoices, invoiceJobs);
    const invoicing = await invoicingSummary(this.db, req.actor.companyId, jobId);
    // A job billed by a payment schedule says how many installments it has and how many are left to invoice.
    const schedule = await scheduleFacts(this.db, jobId);
    return {
      ...detail,
      // Wages belong to job costing.
      timeEntries: detail.timeEntries.map(({ hourlyCostCents, ...entry }) =>
        sees.jobCosting ? { ...entry, hourlyCostCents } : entry,
      ),
      notes: await withNoteAuthors(this.db, req.actor.companyId, detail.notes),
      ...shownInvoices(req.actor, invoices),
      invoicing,
      paymentSchedule: schedule.scheduled ? { installments: schedule.count, remaining: schedule.remaining } : null,
      // The status the job shows (Late, Today, Upcoming, Unscheduled, Action required, Requires invoicing, Archived).
      displayStatus: jobDisplayStatus(
        detail,
        invoicing.requiresInvoicing,
        new Date(),
        await companyTimeZone(this.db, req.actor.companyId),
      ),
      recurrence: result.recurringRule ? (JSON.parse(result.recurringRule) as unknown) : null,
    };
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      patchOf(
        documentSchema
          .omit({ clientId: true, propertyId: true, dueAt: true })
          .extend({ lineItems: z.array(jobLineSchema).min(1).max(200) }),
      )
        .extend({ expectedUpdatedAt })
        .strict(),
      body,
    );
    // Priced job items need Show pricing; titles and descriptions do not.
    if (
      input.lineItems !== undefined ||
      input.taxBps !== undefined ||
      input.taxId !== undefined ||
      input.discountCents !== undefined ||
      input.discountBps !== undefined
    )
      requirePermission(req.actor, { switch: 'showPricing' });
    return this.db.serial(async (tx) => {
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: req.actor.companyId },
        include: { lineItems: true },
      });
      if (!job) throw new NotFoundException('Job not found');
      requireCurrent(job, input.expectedUpdatedAt, 'job');
      // A job billed by a payment schedule stays editable while installments remain to be invoiced.
      const unbilledInstallments = await tx.jobInstallment.count({
        where: { jobId: jobId, charges: { none: { releasedAt: null } } },
      });
      if (
        job.status !== 'ACTIVE' ||
        (!job.recurringRule &&
          !unbilledInstallments &&
          (await tx.invoice.count({
            where: jobInvoiceWhere(req.actor.companyId, jobId),
          })) > 0)
      )
        throw new ConflictException('Only active, uninvoiced jobs can be edited');
      // A job's item images come from its quote and are read-only here: an edit may keep or drop them.
      const kept = (input.lineItems ?? []).map((line) => line.imageId).filter((value): value is string => !!value);
      if (kept.length) {
        const fromQuote = job.quoteId
          ? new Set(
              (
                await tx.quoteLineItem.findMany({
                  where: { quoteId: job.quoteId, imageId: { in: kept } },
                  select: { imageId: true },
                })
              ).map((line) => line.imageId),
            )
          : new Set();
        if (kept.some((imageId) => !fromQuote.has(imageId)))
          throw new BadRequestException('Job item images come from the quote; change them on the quote');
      }
      // An omitted percentage keeps the job's, unless a fixed amount is sent instead.
      const discountBps =
        input.discountBps !== undefined
          ? input.discountBps
          : input.discountCents !== undefined
            ? null
            : job.discountBps;
      const tax = await documentTax(
        tx,
        req.actor.companyId,
        { taxId: input.taxId, taxBps: input.taxBps },
        storedSnapshot(job),
      );
      const { lineItems, ...totals } = money({
        lineItems:
          input.lineItems ??
          job.lineItems.map((l) => ({
            name: l.name,
            quantity: Number(l.quantity),
            unitPriceCents: l.unitPriceCents,
            unitCostCents: l.unitCostCents,
            taxable: l.taxable,
            imageId: l.imageId,
          })),
        taxBps: tax.taxBps,
        discountCents: input.discountCents ?? job.discountCents,
        discountBps,
      });
      if (unbilledInstallments) {
        // The remaining installments absorb the change, but the job cannot go below what is already billed.
        const billed = await tx.invoiceCharge.aggregate({
          where: { companyId: req.actor.companyId, jobId, kind: 'INSTALLMENT', releasedAt: null },
          _sum: { subtotalCents: true, discountCents: true, taxCents: true, totalCents: true },
        });
        const sum = billed._sum;
        if (
          totals.totalCents - (sum.totalCents ?? 0) < unbilledInstallments ||
          totals.subtotalCents < (sum.subtotalCents ?? 0) ||
          totals.discountCents < (sum.discountCents ?? 0) ||
          totals.taxCents < (sum.taxCents ?? 0)
        )
          throw new ConflictException(
            'The job cannot go below what its progress invoices already bill; each remaining installment needs something left to bill',
          );
      }
      const result = await tx.job.update({
        where: { id: jobId },
        data: {
          title: input.title,
          description: input.description,
          ...totals,
          discountBps,
          ...snapshotData(tax),
          lineItems: { deleteMany: {}, create: lineItems },
        },
        include: documentInclude,
      });
      if (job.recurringRule) {
        const upcoming = await tx.visit.findMany({
          where: {
            jobId,
            companyId: req.actor.companyId,
            status: 'SCHEDULED',
            pricingCustomized: false,
          },
          select: { id: true },
        });
        // A visit's lines hold the pricing only; item images stay with the job.
        const visitLines = lineItems.map(
          ({ name, quantity, unitPriceCents, unitCostCents, taxable, totalCents, position }) => ({
            name,
            quantity,
            unitPriceCents,
            unitCostCents,
            taxable,
            totalCents,
            position,
          }),
        );
        for (const visit of upcoming)
          await tx.visit.update({
            where: { id: visit.id },
            data: {
              taxBps: totals.taxBps,
              pricingCapturedAt: new Date(),
              lineItems: { deleteMany: {}, create: visitLines },
            },
          });
      }
      await record(tx, req.actor, 'job.updated', 'job', jobId);
      return result;
    });
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const { rest, values: customFields } = takeCustomFields(body);
    const input = parse(documentSchema.omit({ dueAt: true }), rest);
    return this.db.serial(async (tx) => {
      const tax = await documentTax(tx, req.actor.companyId, input);
      const { lineItems, ...totals } = money({ ...input, taxBps: tax.taxBps });
      await clientProperty(tx, req.actor.companyId, input.clientId, input.propertyId, req.actor);
      const result = await tx.job.create({
        data: {
          companyId: req.actor.companyId,
          number: await nextNumber(tx, req.actor.companyId, 'job'),
          clientId: input.clientId,
          propertyId: input.propertyId,
          title: input.title,
          description: input.description,
          ...totals,
          discountBps: input.discountBps ?? null,
          ...snapshotData(tax),
          lineItems: { create: lineItems },
        },
        include: documentInclude,
      });
      await transferCustomFields(tx, req.actor.companyId, [{ type: 'PROPERTY', id: result.propertyId }], {
        type: 'JOB',
        id: result.id,
      });
      await record(tx, req.actor, 'job.created', 'job', result.id);
      await writeCustomValues(tx, req.actor, 'JOB', result.id, customFields);
      await attachNewJobChecklists(tx, req.actor, result.id);
      await defaultJobInvoicing(tx, req.actor, result.id);
      return result;
    });
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Post(':id/complete')
  complete(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(closeJobInput, body ?? {});
    return this.db.serial(async (tx) => {
      const job = await accessibleJob(tx, req.actor, jobId);
      if (job.status === 'COMPLETED')
        return tx.job.findUnique({
          where: { id: jobId },
          include: documentInclude,
        });
      if (job.status !== 'ACTIVE') throw new ConflictException('Job is not active');
      // Visits due today or earlier may have been done but not marked, so they are completed or
      // cancelled as chosen; later and unscheduled visits are removed (cancelled, kept in history).
      const now = new Date(),
        timeZone = await companyTimeZone(tx, req.actor.companyId);
      const openVisits = await tx.visit.findMany({
        where: { jobId, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } },
        select: { id: true, status: true, startAt: true, endAt: true, anytime: true },
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      });
      const { due, later } = openVisitsAtClose(openVisits, now, timeZone);
      if ((due.length && !input.dueVisits) || (later.length && !input.laterVisits))
        throw new ConflictException({
          code: 'JOB_HAS_OPEN_VISITS',
          message: 'Complete or cancel outstanding visits first',
          dueVisits: due.length,
          laterVisits: later.length,
        });
      const cancelled = [...(input.dueVisits === 'CANCEL' ? due : []), ...later];
      // Cancelling the remaining visits takes them off the schedule.
      if (cancelled.length) requirePermission(req.actor, { schedule: 'DELETE_ALL' });
      for (const visit of input.dueVisits === 'COMPLETE' ? due : []) {
        await ensureChecklistCompletion(tx, req.actor, { visitId: visit.id }, true);
        await tx.visit.update({
          where: { id: visit.id },
          data: { status: 'COMPLETED', completedAt: now, completedById: req.actor.id },
        });
        await record(tx, req.actor, 'visit.updated', 'visit', visit.id, {
          status: 'COMPLETED',
          completed: true,
          closedWithJob: jobId,
        });
        await visitCompletedInvoicing(tx, req.actor, visit.id, now);
      }
      for (const visit of cancelled) {
        await tx.visit.update({ where: { id: visit.id }, data: { status: 'CANCELLED' } });
        await record(tx, req.actor, 'visit.updated', 'visit', visit.id, { status: 'CANCELLED', closedWithJob: jobId });
      }
      const warnings = await tx.checklistItem.findMany({
        where: { jobId, required: true, completed: false },
        select: { id: true, label: true },
      });
      const result = await tx.job.update({
        where: { id: jobId },
        data: { status: 'COMPLETED', completedAt: new Date() },
        include: documentInclude,
      });
      await record(tx, req.actor, 'job.completed', 'job', jobId, {
        incompleteRequiredChecklistCount: warnings.length,
        ...(input.dueVisits === 'COMPLETE' && due.length ? { completedVisitIds: due.map((visit) => visit.id) } : {}),
        ...(cancelled.length ? { cancelledVisitIds: cancelled.map((visit) => visit.id) } : {}),
      });
      await jobClosedInvoicing(tx, req.actor, jobId, result.completedAt!);
      // The follow-up email, when the company sends them automatically.
      await queueAutomaticFollowUp(tx, req.actor, jobId);
      return { ...result, warnings };
    });
  }
  /** A closed job becomes active again so more visits can be scheduled. */
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Post(':id/reopen')
  reopen(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const job = await accessibleJob(tx, req.actor, jobId);
      if (job.status === 'ACTIVE') return tx.job.findUniqueOrThrow({ where: { id: jobId }, include: documentInclude });
      const result = await tx.job.update({
        where: { id: jobId },
        data: { status: 'ACTIVE', completedAt: null },
        include: documentInclude,
      });
      await record(tx, req.actor, 'job.reopened', 'job', jobId, {
        statusBefore: job.status,
        completedAt: job.completedAt?.toISOString() ?? null,
      });
      return result;
    });
  }
  /**
   * Delete job. Only a job with nothing recorded against it can be deleted (see jobDeletionBlockers); otherwise 409
   * JOB_HAS_RECORDS names what is recorded. The job, its line items, scheduled and cancelled visits (with their teams
   * and prices), notes, unanswered forms and open invoicing reminders are removed. A source quote stays Converted and
   * a source request stays Converted; the deletion is audited with what was removed.
   */
  @RequirePermission({ area: 'jobs', level: 'DELETE' })
  @Delete(':id')
  remove(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    const companyId = req.actor.companyId;
    return this.db.serial(async (tx) => {
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId },
        include: { visits: { select: { id: true, status: true, clientConfirmedAt: true } } },
      });
      if (!job) throw new NotFoundException('Job not found');
      const visitIds = job.visits.map((visit) => visit.id);
      const forms = { companyId, OR: [{ jobId }, { visitId: { in: visitIds } }] };
      const [
        invoices,
        timeEntries,
        expenses,
        reminders,
        attachments,
        answeredForms,
        completedItems,
        notes,
        signatures,
        chemicalTreatments,
        followUps,
      ] = await Promise.all([
        tx.invoice.count({ where: jobInvoiceWhere(companyId, jobId, true) }),
        tx.timeEntry.count({ where: { companyId, OR: [{ jobId }, { visitId: { in: visitIds } }] } }),
        tx.expense.count({ where: { companyId, jobId } }),
        tx.appointmentReminder.count({ where: { companyId, visitId: { in: visitIds } } }),
        // Files on the job's notes are kept like the job's own files.
        tx.attachment.count({ where: { companyId, OR: [{ jobId }, { note: { jobId } }] } }),
        tx.checklistInstance.count({
          where: {
            ...forms,
            AND: [{ OR: [{ submissions: { some: {} } }, { assets: { some: {} } }, { emails: { some: {} } }] }],
          },
        }),
        tx.checklistItem.count({ where: { companyId, jobId, completed: true } }),
        tx.note.count({ where: { companyId, jobId } }),
        // What a client signed is kept.
        tx.jobSignature.count({ where: { companyId, jobId } }),
        // Treatment records (removed ones included) are kept.
        tx.chemicalTreatment.count({ where: { companyId, jobId } }),
        // follow-up emails sent to the client are kept.
        tx.jobFollowUp.count({ where: { companyId, jobId } }),
      ]);
      const blockers = jobDeletionBlockers({
        invoices,
        timeEntries,
        expenses,
        reminders,
        attachments,
        startedVisits: job.visits.filter((visit) => visit.status === 'IN_PROGRESS' || visit.status === 'COMPLETED')
          .length,
        confirmations: job.visits.filter((visit) => visit.clientConfirmedAt).length,
        checklists: answeredForms + completedItems,
        signatures,
        chemicalTreatments,
        followUps,
      });
      if (blockers.length)
        throw new ConflictException({ message: jobDeletionRefusal(blockers), code: 'JOB_HAS_RECORDS', blockers });
      await tx.checklistInstance.deleteMany({ where: forms });
      await tx.jobChecklistBinding.deleteMany({ where: { companyId, jobId } });
      await tx.checklistItem.deleteMany({ where: { companyId, jobId } });
      await tx.note.deleteMany({ where: { companyId, jobId } });
      const openReminders = await tx.invoicingReminder.deleteMany({ where: { companyId, jobId } });
      await tx.jobInvoicingPlan.deleteMany({ where: { companyId, jobId } });
      await tx.visit.deleteMany({ where: { companyId, jobId } });
      // Custom field values point at the job by id only, so they go with it.
      const customFieldValues = await tx.customFieldValue.deleteMany({
        where: { companyId, entityType: 'JOB', entityId: jobId },
      });
      await tx.job.delete({ where: { id: jobId } });
      await record(tx, req.actor, 'job.deleted', 'job', jobId, {
        number: job.number,
        title: job.title,
        clientId: job.clientId,
        quoteId: job.quoteId,
        totalCents: job.totalCents,
        recurring: !!job.recurringRule,
        visits: visitIds.length,
        notes,
        invoicingReminders: openReminders.count,
        customFieldValues: customFieldValues.count,
      });
      return { id: jobId, number: job.number, deleted: true };
    });
  }
  /**
   * Create similar job: a new active job with the same title, line items, tax, discount, salesperson and attached
   * forms, for the same or another client. Instructions (the description), visits, times and invoices are not copied;
   * a recurring source needs its new schedule set again.
   */
  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Post(':id/similar')
  similar(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(similarJobInput, body ?? {});
    return this.db.serial(async (tx) => {
      await accessibleJob(tx, req.actor, jobId);
      const source = await tx.job.findUniqueOrThrow({
        where: { id: jobId },
        include: { lineItems: { orderBy: { position: 'asc' } } },
      });
      const clientId = input.clientId ?? source.clientId;
      const propertyId =
        input.propertyId !== undefined ? input.propertyId : clientId === source.clientId ? source.propertyId : null;
      await clientProperty(tx, req.actor.companyId, clientId, propertyId ?? undefined, req.actor);
      const result = await tx.job.create({
        data: {
          companyId: req.actor.companyId,
          number: await nextNumber(tx, req.actor.companyId, 'job'),
          clientId,
          propertyId,
          title: source.title,
          salespersonId: source.salespersonId,
          taxBps: source.taxBps,
          taxName: source.taxName,
          taxComponents: source.taxComponents ?? Prisma.DbNull,
          discountCents: source.discountCents,
          discountBps: source.discountBps,
          subtotalCents: source.subtotalCents,
          taxCents: source.taxCents,
          totalCents: source.totalCents,
          lineItems: {
            create: source.lineItems.map(
              ({ name, quantity, unitPriceCents, unitCostCents, taxable, totalCents, position }) => ({
                name,
                quantity,
                unitPriceCents,
                unitCostCents,
                taxable,
                totalCents,
                position,
              }),
            ),
          },
        },
        include: documentInclude,
      });
      await transferCustomFields(tx, req.actor.companyId, [{ type: 'PROPERTY', id: result.propertyId }], {
        type: 'JOB',
        id: result.id,
      });
      await record(tx, req.actor, 'job.created', 'job', result.id, { similarTo: jobId });
      await attachNewJobChecklists(tx, req.actor, result.id);
      const bindings = await tx.jobChecklistBinding.findMany({
        where: { companyId: req.actor.companyId, jobId },
        include: { template: { select: { active: true, currentRevisionId: true } } },
      });
      for (const binding of bindings)
        if (binding.template.active && binding.template.currentRevisionId)
          await bindChecklistJob(tx, req.actor, result.id, binding.templateId, binding.template.currentRevisionId);
      await defaultJobInvoicing(tx, req.actor, result.id);
      return result;
    });
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post(':id/invoice')
  invoice(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    return this.billing.createOneOff(req.actor, jobId, body ?? {});
  }
}
@Module({
  imports: [BillingModule, DocumentsModule],
  controllers: [
    QuotesController,
    QuoteScheduleController,
    JobsController,
    QuoteTemplatesController,
    JobFollowUpsController,
    PublicJobFollowUpsController,
    JobFollowUpReportController,
  ],
})
export class WorkModule {}

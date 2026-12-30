import { checkReplyChoice, replyChoiceInput } from '../communications/email-reply-to';
import { copyPayload } from '../communications/email-copy';
import { documentRecipients } from '../communications/email-recipients';
import { chooseRecipients, recipientChoiceInput, recipientPayload } from '../communications/recipient-choice';
import { invoiceViewInput, newInvoiceView } from '../operations/document-settings';
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { clientProperty, nextNumber, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { takeCustomFields, transferToInvoice, writeCustomValues } from '../operations/custom-fields';
import { DocumentsModule } from '../documents/documents.module';
import { EmailAttachmentsService } from '../documents/email-attachments';
import { emailMessageInput } from '../communications/email-template-policy';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { cents, documentSchema, id, money, parse, pageLimit } from '../common/validation';
import { expectedUpdatedAt, requireCurrent } from '../common/stale';
import { BillingModule } from './billing.module';
import { paymentWithRefunds, recordRefund } from './refunds';
import { invoiceDocumentInclude, invoiceProjection, syncIndividualInvoice } from './billing-ledger';
import { issueDraftInvoice, markDraftSent } from './invoice-issue';
import { PaymentTermsController } from './payment-terms';
import { StatementSettingsController } from './statement-settings';
import {
  badDebtInput,
  badDebtWriteOff,
  canCloseAsBadDebt,
  canVoid,
  reopenedStatus,
  voidInput,
} from './invoice-closure';
import { voidInvoice } from './invoice-void';
import {
  closeCollectionFollowUp,
  closeFollowUpInput,
  collectionFollowUp,
  reopenCollectionFollowUp,
  reopenFollowUpInput,
} from './collection-follow-up';
import { deleteDraftInvoice } from './invoice-deletion';
import { recordInvoicePayment } from './invoice-payment';
import { progressSummaries } from './progress-policy';
import { RequirePermission } from '../common/permissions';
import { documentTax, snapshotData } from './taxes';
@ApiTags('Invoices and payments')
@Controller('invoices')
class FinanceController {
  constructor(
    private readonly db: PrismaService,
    private readonly attachments: EmailAttachmentsService,
  ) {}
  @Get() list(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.invoice
      .findMany({
        where: { companyId: req.actor.companyId },
        include: { ...invoiceDocumentInclude, payments: true },
        orderBy: { createdAt: 'desc' },
        take: pageLimit,
      })
      .then((rows) => rows.map(invoiceProjection));
  }
  @Get(':id') async get(@Req() req: AuthRequest, @Param('id') invoiceId: string) {
    office(req.actor);
    const invoice = await this.db.invoice.findFirst({
      where: { id: invoiceId, companyId: req.actor.companyId },
      include: {
        ...invoiceDocumentInclude,
        salesperson: { select: { id: true, name: true } },
        payments: {
          orderBy: { createdAt: 'desc' },
          include: { refunds: { orderBy: { refundedAt: 'asc' } }, onlinePayment: { select: { provider: true } } },
        },
        job: true,
        billedVisits: { select: { visitId: true, serviceDate: true } },
      },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    // A progress invoice shows its place in the job's payment schedule.
    const progress =
      invoice.pricingMode === 'PROGRESS'
        ? (await progressSummaries(this.db, req.actor.companyId, [invoice.id])).get(invoice.id)
        : undefined;
    // Each payment shows what was refunded and whether it is Refunded or Partially refunded.
    // A payment made online says so, and whether it went through the test gateway (no money moved).
    const payments = invoice.payments.map(({ onlinePayment, ...payment }) => ({
      ...paymentWithRefunds(payment),
      paidOnline: !!onlinePayment,
      testPayment: onlinePayment?.provider === 'simulated',
    }));
    // The collection follow-up state, its history and what an editor may do.
    const followUp = await collectionFollowUp(this.db, req.actor.companyId, invoice);
    return { ...invoiceProjection(invoice), payments, collectionFollowUp: followUp, ...(progress ? { progress } : {}) };
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    // Field values entered on the create form.
    const { rest, values: customFields } = takeCustomFields(body);
    const input = parse(documentSchema, rest);
    return this.db.serial(async (tx) => {
      const tax = await documentTax(tx, req.actor.companyId, input);
      const { lineItems, ...totals } = money({ ...input, taxBps: tax.taxBps });
      await clientProperty(tx, req.actor.companyId, input.clientId, input.propertyId, req.actor);
      const invoice = await tx.invoice.create({
        data: {
          // The invoice starts with the company's client-view defaults.
          ...(await newInvoiceView(tx, req.actor.companyId)),
          companyId: req.actor.companyId,
          number: await nextNumber(tx, req.actor.companyId, 'invoice'),
          clientId: input.clientId,
          propertyId: input.propertyId,
          title: input.title,
          dueAt: input.dueAt,
          ...totals,
          discountBps: input.discountBps ?? null,
          ...snapshotData(tax),
          lineItems: { create: lineItems },
        },
        include: invoiceDocumentInclude,
      });
      await transferToInvoice(tx, req.actor.companyId, invoice);
      await record(tx, req.actor, 'invoice.created', 'invoice', invoice.id);
      await writeCustomValues(tx, req.actor, 'INVOICE', invoice.id, customFields);
      return invoiceProjection(invoice);
    });
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(documentSchema.extend({ expectedUpdatedAt }).strict(), body);
    return this.db.serial(async (tx) => {
      const tax = await documentTax(tx, req.actor.companyId, input);
      const { lineItems, ...totals } = money({ ...input, taxBps: tax.taxBps });
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, companyId: req.actor.companyId },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      requireCurrent(invoice, input.expectedUpdatedAt, 'invoice');
      if (invoice.status !== 'DRAFT') throw new ConflictException('Issued invoices are immutable');
      if (invoice.billingBasis || invoice.pricingMode === 'SOURCE_SUM')
        throw new ConflictException(
          'Cycle invoice snapshots are immutable; review visit or job prices before creating the cycle',
        );
      if (invoice.pricingMode === 'PROGRESS')
        throw new ConflictException(
          "Progress invoice amounts come from the job's payment schedule; change the job or its schedule, or void this draft and create it again",
        );
      if (invoice.depositCents > 0 && input.clientId !== invoice.clientId)
        throw new ConflictException('Remove the applied deposits before changing the client');
      if (totals.totalCents < invoice.paidCents)
        throw new ConflictException('The total cannot be less than the deposits applied to this invoice');
      if (invoice.jobId && (input.clientId !== invoice.clientId || (input.propertyId ?? null) !== invoice.propertyId))
        throw new ConflictException('A job invoice must retain its client and property');
      await clientProperty(tx, req.actor.companyId, input.clientId, input.propertyId);
      const result = await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          clientId: input.clientId,
          propertyId: input.propertyId ?? null,
          title: input.title,
          dueAt: input.dueAt,
          ...totals,
          discountBps: input.discountBps ?? null,
          ...snapshotData(tax),
          lineItems: { deleteMany: {}, create: lineItems },
        },
        include: invoiceDocumentInclude,
      });
      await record(tx, req.actor, 'invoice.updated', 'invoice', invoiceId);
      await syncIndividualInvoice(tx, invoiceId, false);
      return invoiceProjection(
        await tx.invoice.findUniqueOrThrow({ where: { id: result.id }, include: invoiceDocumentInclude }),
      );
    });
  }
  /**
   * Whether the client sees quantities, unit prices and line totals, the late stamp when overdue and their account
   * balance. Presentation only, so it can change on any invoice that is not void.
   */
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Patch(':id/client-view')
  clientView(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object(invoiceViewInput)
        .strict()
        .refine(
          (value) => Object.values(value).some((flag) => flag !== undefined),
          'Change at least one client view setting',
        ),
      body,
    );
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, companyId: req.actor.companyId },
        select: { id: true, status: true },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (invoice.status === 'VOID') throw new ConflictException('A void invoice cannot change');
      const result = await tx.invoice.update({
        where: { id: invoiceId },
        data: input,
        select: {
          id: true,
          showQuantities: true,
          showUnitPrices: true,
          showLineTotals: true,
          showLateStamp: true,
          showAccountBalance: true,
        },
      });
      await record(tx, req.actor, 'invoice.client_view_updated', 'invoice', invoiceId, input);
      return result;
    });
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post(':id/issue')
  issue(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    // The first email may carry the PDF and files from the invoice's notes.
    // And the email's subject and message as changed for this send.
    const input = parse(
      z
        .object({
          attachPdf: z.boolean().optional(),
          attachmentIds: z
            .array(id)
            .max(10)
            .refine((ids) => new Set(ids).size === ids.length, 'Choose each file once')
            .optional(),
          message: emailMessageInput.optional(),
          replyTo: replyChoiceInput.optional(),
          copyToSender: z.boolean().optional(),
          recipients: recipientChoiceInput.optional(),
        })
        .strict(),
      body ?? {},
    );
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, companyId: req.actor.companyId },
      });
      if (!invoice) throw new NotFoundException();
      if (invoice.status !== 'DRAFT') {
        if (invoice.status === 'VOID') throw new ConflictException('Voided invoice cannot be issued');
        return tx.invoice
          .findUniqueOrThrow({
            where: { id: invoiceId },
            include: invoiceDocumentInclude,
          })
          .then(invoiceProjection);
      }
      const files = await this.attachments.check(
        req.actor,
        'INVOICE',
        invoiceId,
        !!input.attachPdf,
        input.attachmentIds ?? [],
        tx,
      );
      const ids = files.map((file) => file.id);
      // Checked against who the email would go to now.
      const chosen = input.recipients
        ? chooseRecipients(
            (await documentRecipients(tx, req.actor.companyId, 'INVOICE', invoiceId)).recipients,
            input.recipients,
          )
        : null;
      const details = {
        ...(files.length ? { attachments: files.map((file) => ({ id: file.id, fileName: file.fileName })) } : {}),
        ...(input.message ? { messageEdited: true } : {}),
        ...(input.copyToSender ? { copyToSender: true } : {}),
        ...(chosen?.leaveOut.length ? { leftOut: chosen.leaveOut } : {}),
        ...(chosen?.others.length ? { added: chosen.others } : {}),
      };
      // Where replies to this email go, when changed on the send screen.
      if (input.replyTo) await checkReplyChoice(tx, req.actor.companyId, 'INVOICES', input.replyTo);
      const choices = {
        ...(input.attachPdf ? { attachPdf: true } : {}),
        ...(ids.length ? { attachmentIds: ids } : {}),
        ...(input.message ? { message: input.message } : {}),
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        ...copyPayload(input.copyToSender, req.actor.id),
        ...(chosen ? recipientPayload(chosen) : {}),
      };
      const { result } = await issueDraftInvoice(
        tx,
        req.actor,
        invoice,
        Object.keys(details).length ? details : undefined,
        Object.keys(choices).length ? choices : undefined,
      );
      await this.attachments.markSent(tx, req.actor.companyId, ids, result.issuedAt ?? new Date());
      return invoiceProjection(result);
    });
  }
  /** Close as bad debt: write off the remaining balance, stop payment and delivery, cancel unsent reminders. */
  @RequirePermission({ area: 'invoices', level: 'DELETE' })
  @Post(':id/bad-debt')
  badDebt(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(badDebtInput, body ?? {});
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, companyId: req.actor.companyId } });
      if (!invoice) throw new NotFoundException();
      if (invoice.status === 'BAD_DEBT')
        return tx.invoice
          .findUniqueOrThrow({ where: { id: invoiceId }, include: invoiceDocumentInclude })
          .then(invoiceProjection);
      if (!canCloseAsBadDebt(invoice))
        throw new ConflictException('Only issued invoices with a balance can be closed as bad debt');
      const badDebtCents = badDebtWriteOff(invoice),
        badDebtAt = new Date();
      const result = await tx.invoice.update({
        where: { id: invoiceId },
        data: { status: 'BAD_DEBT', badDebtAt, badDebtCents, badDebtReason: input.reason ?? null },
        include: invoiceDocumentInclude,
      });
      await record(tx, req.actor, 'invoice.bad_debt', 'invoice', invoiceId, {
        badDebtCents,
        statusBefore: invoice.status,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      await cancelDocumentReminders(tx, req.actor.companyId, 'INVOICE', invoiceId, 'DOCUMENT_INELIGIBLE', badDebtAt);
      return invoiceProjection(result);
    });
  }
  /** Void an unpaid draft or issued invoice and release the work it billed for re-invoicing. */
  @RequirePermission({ area: 'invoices', level: 'DELETE' })
  @Post(':id/void')
  voidInvoice(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(voidInput, body ?? {});
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, companyId: req.actor.companyId } });
      if (!invoice) throw new NotFoundException();
      if (invoice.status === 'VOID')
        return tx.invoice
          .findUniqueOrThrow({ where: { id: invoiceId }, include: invoiceDocumentInclude })
          .then(invoiceProjection);
      if (!canVoid(invoice)) throw new ConflictException('Only unpaid draft or issued invoices can be voided');
      return invoiceProjection((await voidInvoice(tx, req.actor, invoiceId, input.reason)).result);
    });
  }
  /**
   * Delete a draft that was never sent, when it has no payments, deposits, refunds, deliveries, reminders, emails or
   * files to keep (409 INVOICE_HAS_RECORDS names them); a sent invoice is voided instead.
   */
  @RequirePermission({ area: 'invoices', level: 'DELETE' })
  @Delete(':id')
  @HttpCode(200)
  deleteDraft(@Req() req: AuthRequest, @Param('id') invoiceId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, companyId: req.actor.companyId },
        select: { id: true },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      return deleteDraftInvoice(tx, req.actor, invoiceId);
    });
  }
  /**
   * Close the collection follow-up on an issued or partly paid invoice with a balance. The invoice keeps its status,
   * balance, payments and reports; automated collection reminders stop until it is reopened.
   */
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post(':id/collection-follow-up/close')
  closeFollowUp(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(closeFollowUpInput, body ?? {});
    return this.db.serial((tx) => closeCollectionFollowUp(tx, req.actor, invoiceId, input));
  }
  /** Reopen the collection follow-up; reminders resume for future dates only. */
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post(':id/collection-follow-up/reopen')
  reopenFollowUp(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(reopenFollowUpInput, body ?? {});
    return this.db.serial((tx) => reopenCollectionFollowUp(tx, req.actor, invoiceId, input));
  }
  /** Restore the issued or partially paid state so a later payment can be recorded. */
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post(':id/reopen')
  reopen(@Req() req: AuthRequest, @Param('id') invoiceId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, companyId: req.actor.companyId } });
      if (!invoice) throw new NotFoundException();
      if (['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
        return tx.invoice
          .findUniqueOrThrow({ where: { id: invoiceId }, include: invoiceDocumentInclude })
          .then(invoiceProjection);
      if (invoice.status !== 'BAD_DEBT') throw new ConflictException('Only bad-debt invoices can be reopened');
      const status = reopenedStatus(invoice);
      const result = await tx.invoice.update({
        where: { id: invoiceId },
        data: { status, badDebtAt: null, badDebtCents: null, badDebtReason: null },
        include: invoiceDocumentInclude,
      });
      await record(tx, req.actor, 'invoice.bad_debt_reversed', 'invoice', invoiceId, {
        writtenOffCents: invoice.badDebtCents,
        statusAfter: status,
      });
      return invoiceProjection(result);
    });
  }
  /** Record a draft as sent without any message; repeating it on a sent invoice changes nothing. */
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post(':id/mark-sent')
  markSent(@Req() req: AuthRequest, @Param('id') invoiceId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, companyId: req.actor.companyId } });
      if (!invoice) throw new NotFoundException();
      if (invoice.status === 'VOID') throw new ConflictException('Voided invoice cannot be marked as sent');
      if (invoice.status !== 'DRAFT')
        return tx.invoice
          .findUniqueOrThrow({ where: { id: invoiceId }, include: invoiceDocumentInclude })
          .then(invoiceProjection);
      return invoiceProjection(await markDraftSent(tx, req.actor, invoice));
    });
  }
  @RequirePermission({ switch: 'payments' })
  @Post(':id/payments')
  pay(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({
          amountCents: cents.refine((v) => v > 0),
          method: z.enum([
            'CASH',
            'CHECK',
            'BANK_TRANSFER',
            'CARD',
            'OTHER',
            'cash',
            'check',
            'bank_transfer',
            'card',
            'other',
          ]),
          reference: z.string().max(300).optional(),
          idempotencyKey: z.string().min(8).max(100),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, companyId: req.actor.companyId },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      const existing = await tx.payment.findUnique({
        where: {
          companyId_idempotencyKey: {
            companyId: req.actor.companyId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (existing) {
        if (
          existing.invoiceId !== invoiceId ||
          existing.amountCents !== input.amountCents ||
          existing.method !== input.method.toUpperCase() ||
          (existing.reference ?? '') !== (input.reference ?? '')
        )
          throw new ConflictException('Idempotency key already used with different payment details');
        return {
          payment: existing,
          invoice: await tx.invoice
            .findUniqueOrThrow({
              where: { id: invoiceId },
              include: { ...invoiceDocumentInclude, payments: true },
            })
            .then(invoiceProjection),
        };
      }
      // The one rule for recording money on an invoice.
      const { payment, invoice: updated } = await recordInvoicePayment(tx, req.actor, invoice, {
        ...input,
        method: input.method.toUpperCase(),
      });
      return { payment, invoice: invoiceProjection(updated) };
    });
  }
  /**
   * Record an offline refund of part or all of a payment on this invoice (money already returned outside Open
   * Fieldwork). Needs the Payments permission, like recording a payment. Payment reminders that stopped are not
   * restarted.
   */
  @RequirePermission({ switch: 'payments' })
  @Post(':id/payments/:paymentId/refunds')
  refund(
    @Req() req: AuthRequest,
    @Param('id') invoiceId: string,
    @Param('paymentId') paymentId: string,
    @Body() body: unknown,
  ) {
    office(req.actor);
    return this.db.serial(async (tx) => recordRefund(tx, req.actor, invoiceId, paymentId, body));
  }
}
@Module({
  imports: [BillingModule, DocumentsModule],
  controllers: [FinanceController, PaymentTermsController, StatementSettingsController],
})
export class FinanceModule {}

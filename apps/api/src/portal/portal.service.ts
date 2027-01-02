import { acceptTerms, hubLegal, requireAcceptedTerms } from '../legal/legal-documents';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { clientHubSettingsSelect, MAX_PORTAL_SIGNATURE_BYTES } from '../operations/client-hub-settings';
import { validateChecklistImage } from '../checklists/checklist-images';
import { clientFacingFields } from '../operations/custom-fields';
import { progressSummaries } from '../finance/progress-policy';
import { InvoiceStatus, Prisma, QuoteStatus } from '@prisma/client';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { publicSources, sourceJobsInclude } from '../finance/billing-ledger';
import { Actor, office } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { applyQuoteSelection, assertApprovable, planQuoteSelection } from '../work/quote-options';
import { recordAcceptance } from '../work/quote-versions';
import { clientQuoteView } from '../work/quote-details';
import { upcoming } from '../scheduling/visit-schedule';
import { publicCompanyContact } from '../operations/company-settings';
import { clientInvoiceView } from '../operations/document-settings';

import { hashPortalToken, rotatePortalLink, unknownPortalLink } from './portal-links';
export { hashPortalToken };
export const validPortalToken = (token: unknown): token is string =>
  typeof token === 'string' && token.length === 43 && /^[A-Za-z0-9_-]{43}$/.test(token);
const propertySelect = { id: true, name: true, address: true, city: true, postalCode: true } as const;
const lineSelect = {
  id: true,
  name: true,
  quantity: true,
  unitPriceCents: true,
  taxable: true,
  totalCents: true,
  position: true,
} as const;
export const portalQuoteSelect = {
  id: true,
  number: true,
  status: true,
  subtotalCents: true,
  discountCents: true,
  discountBps: true,
  taxName: true,
  taxComponents: true,
  taxBps: true,
  taxCents: true,
  totalCents: true,
  depositCents: true,
  dueAt: true,
  sentAt: true,
  approvedAt: true,
  // The client sees each item's image (served by GET /portal/quotes/:id/items/:itemId/image).
  property: { select: propertySelect },
  lineItems: {
    select: { ...lineSelect, optional: true, selected: true, imageId: true },
    orderBy: { position: 'asc' as const },
  },
  // Whether an approval stands (an edited approved quote has none until the client approves again).
  versions: { where: { supersededAt: null }, select: { version: true, acceptedAt: true } },
  // The required deposit already paid (shown as a total; Pay deposit online asks for the rest).
  deposits: { where: { voidedAt: null }, select: { amountCents: true } },
  // The client message, contract/disclaimer and client view; hidden amounts are withheld by clientQuoteView.
  clientMessage: true,
  disclaimer: true,
  showQuantities: true,
  showUnitPrices: true,
  showLineTotals: true,
  showTotals: true,
  // The quote's payment schedule (shown with the totals).
  scheduleDeposit: true,
  installments: {
    select: { position: true, description: true, kind: true, value: true },
    orderBy: { position: 'asc' as const },
  },
} as const;
// Pricing inputs for recalculating a client's optional-item selection; never returned to the portal (costs are internal).
const selectableQuoteSelect = {
  id: true,
  status: true,
  sentAt: true,
  taxBps: true,
  discountCents: true,
  discountBps: true,
  totalCents: true,
  depositKind: true,
  depositValue: true,
  installments: { select: { position: true, kind: true, value: true } },
  lineItems: {
    select: {
      id: true,
      name: true,
      quantity: true,
      unitPriceCents: true,
      unitCostCents: true,
      taxable: true,
      optional: true,
      selected: true,
      position: true,
    },
  },
} as const;

/**
 * A client answers the version of the quote they were shown. A quote's terms cannot change while it awaits a response
 * and every send renews `sentAt`, so the same `sentAt` means the same version.
 */
export function assertShownVersion(quote: { sentAt: Date | null }, expectedSentAt: string | null) {
  if ((quote.sentAt?.getTime() ?? null) !== (expectedSentAt === null ? null : Date.parse(expectedSentAt)))
    throw new ConflictException({
      code: 'QUOTE_UPDATED',
      message: 'This quote was updated after you opened it. Look at the current version before you answer.',
    });
}

export function assertActivePortalAccess(
  access: {
    revokedAt: Date | null;
    expiresAt: Date;
    companyId: string;
    client: { archived: boolean; companyId: string };
    company?: { clientHubKey: string };
  } | null,
  now = new Date(),
) {
  if (!access || access.revokedAt || access.expiresAt <= now || access.companyId !== access.client.companyId) {
    // A link that was real but has expired or been replaced points to the company's sign-in page, where the
    // client asks for a new one. An unknown link says nothing about any company.
    const signIn = access && access.companyId === access.client.companyId ? access.company?.clientHubKey : undefined;
    if (signIn)
      throw new UnauthorizedException({
        code: 'PORTAL_LINK_EXPIRED',
        message:
          'This client hub link has expired or was replaced by a newer one. Enter your email address to get a new link.',
        signIn,
      });
    throw new UnauthorizedException(unknownPortalLink);
  }
}

// The client never sees draft, archived or changes-requested quotes, or draft and written-off invoices.
const hiddenQuoteStatuses: QuoteStatus[] = ['DRAFT', 'ARCHIVED', 'CHANGES_REQUESTED'];
const hiddenInvoiceStatuses: InvoiceStatus[] = ['DRAFT', 'BAD_DEBT'];

/**
 * The client's visits: the next open ones, soonest first, then the others, latest first. Unscheduled visits are
 * internal placeholders until they get a date; anytime visits show their date only.
 */
async function portalVisits(tx: Prisma.TransactionClient, companyId: string, clientId: string) {
  const dated = { companyId, job: { companyId, clientId }, startAt: { not: null } };
  const ahead: Prisma.VisitWhereInput = {
    status: { in: ['SCHEDULED', 'IN_PROGRESS'] },
    endAt: { gt: new Date() },
  };
  const select = {
    id: true,
    startAt: true,
    endAt: true,
    anytime: true,
    status: true,
    completedAt: true,
    clientConfirmedAt: true,
    job: { select: { number: true, property: { select: propertySelect } } },
  } as const;
  const [next, others] = await Promise.all([
    tx.visit.findMany({
      where: { ...dated, ...ahead },
      select,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: 200,
    }),
    tx.visit.findMany({
      where: { ...dated, NOT: ahead },
      select,
      orderBy: [{ startAt: 'desc' }, { id: 'asc' }],
      take: 200,
    }),
  ]);
  return [...next, ...others];
}

/** What one client's portal shows (the client's own view and the staff preview). */
export async function portalView(
  tx: Prisma.TransactionClient,
  companyId: string,
  clientId: string,
  documentId?: string,
) {
  const scope = { companyId, clientId };
  const [company, client, properties, quotes, invoices, visits, requests, assessments] = await Promise.all([
    // The portal's contact details hide a private address and show business hours only when chosen.
    tx.company
      .findUnique({
        where: { id: companyId },
        select: {
          name: true,
          email: true,
          phone: true,
          address: true,
          currency: true,
          timeZone: true,
          website: true,
          keepAddressPrivate: true,
          businessHours: true,
          showBusinessHours: true,
          dateFormat: true,
          timeFormat: true,
          brandColor: true,
          accentColor: true,
          logoId: true,
          quoteAsEstimate: true,
          quoteDepositText: true,
          country: true,
          taxRegistrationNumber: true,
          ...clientHubSettingsSelect,
        },
      })
      .then((row) => {
        if (!row) return row;
        // The portal shows the company logo (served by GET /portal/logo) and its brand colors.
        // "Estimate" wording and the deposit language reach the client hub too.
        const { logoId, quoteAsEstimate, quoteDepositText, country, taxRegistrationNumber, ...contact } = row;
        // Australian companies with a tax ID number call their invoices "Tax Invoice".
        return {
          ...publicCompanyContact(contact),
          hasLogo: !!logoId,
          quoteAsEstimate,
          quoteDepositText,
          taxInvoice: country === 'AU' && !!taxRegistrationNumber,
        };
      }),
    tx.client.findFirst({
      where: { id: clientId, companyId: companyId },
      // The first name, and whether the company name is the shown name, decide how the portal greets the client.
      select: {
        id: true,
        name: true,
        firstName: true,
        companyNamePrimary: true,
        email: true,
        phone: true,
        billingAddress: true,
      },
    }),
    tx.property.findMany({ where: scope, select: propertySelect, orderBy: { name: 'asc' }, take: 500 }),
    // A quote with requested changes is hidden until staff amend and resend it.
    tx.quote.findMany({
      where: {
        ...scope,
        OR: [{ status: { notIn: [...hiddenQuoteStatuses] } }, ...(documentId ? [{ id: documentId }] : [])],
      },
      select: portalQuoteSelect,
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    tx.invoice.findMany({
      where: {
        ...scope,
        OR: [{ status: { notIn: [...hiddenInvoiceStatuses] } }, ...(documentId ? [{ id: documentId }] : [])],
      },
      select: {
        id: true,
        number: true,
        status: true,
        subtotalCents: true,
        discountCents: true,
        discountBps: true,
        taxName: true,
        taxComponents: true,
        taxBps: true,
        taxCents: true,
        totalCents: true,
        paidCents: true,
        depositCents: true,
        allowPartialOnline: true,
        dueAt: true,
        issuedAt: true,
        pricingMode: true,
        showQuantities: true,
        showUnitPrices: true,
        showLineTotals: true,
        property: { select: propertySelect },
        sourceJobs: sourceJobsInclude,
        lineItems: { select: { ...lineSelect, serviceDate: true, dueCents: true }, orderBy: { position: 'asc' } },
        payments: {
          select: { id: true, amountCents: true, method: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    portalVisits(tx, companyId, clientId),
    tx.serviceRequest.findMany({
      where: { ...scope, fromPortal: true, status: { not: 'ARCHIVED' } },
      select: { id: true, title: true, description: true, status: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    // The client's dated assessments, which reminders ask them to confirm; a held online booking is
    // shown as awaiting approval and cannot be confirmed yet.
    tx.requestAssessment.findMany({
      where: { companyId, startAt: { not: null }, request: { ...scope, status: { not: 'ARCHIVED' } } },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        anytime: true,
        status: true,
        completedAt: true,
        clientConfirmedAt: true,
        request: { select: { title: true, approvalPending: true, property: { select: propertySelect } } },
      },
      orderBy: { startAt: 'desc' },
      take: 200,
    }),
  ]);
  // Deposits not yet applied are credit on the client's account.
  // Money already returned to the client from a deposit is no longer credit.
  const deposits = await tx.deposit.findMany({
    where: { ...scope, voidedAt: null },
    select: {
      amountCents: true,
      applications: { where: { releasedAt: null }, select: { amountCents: true } },
      refunds: { select: { amountCents: true } },
    },
  });
  const creditCents = deposits.reduce(
    (sum, row) =>
      sum + row.amountCents - [...row.applications, ...row.refunds].reduce((used, item) => used + item.amountCents, 0),
    0,
  );
  // Only client-facing custom fields reach the portal.
  // Progress invoices carry the job's payment schedule.
  const progress = await progressSummaries(
    tx,
    companyId,
    invoices.filter((invoice) => invoice.pricingMode === 'PROGRESS').map((invoice) => invoice.id),
  );
  const [quoteFields, invoiceFields] = await Promise.all([
    clientFacingFields(
      tx,
      companyId,
      'QUOTE',
      quotes.map((quote) => quote.id),
    ),
    clientFacingFields(
      tx,
      companyId,
      'INVOICE',
      invoices.map((invoice) => invoice.id),
    ),
  ]);
  // Links to the documents in effect, and Client Hub Terms this client still has to accept.
  const legal = await hubLegal(tx, companyId, clientId);
  return {
    company,
    client,
    properties,
    legal,
    quotes: quotes.map((quote) => ({
      ...clientQuoteView(quote),
      customFields: quoteFields.get(quote.id) ?? [],
      ...(hiddenQuoteStatuses.includes(quote.status) ? { previewOnly: true } : {}),
    })),
    creditCents,
    invoices: invoices.map(({ pricingMode, sourceJobs, ...invoice }) => ({
      ...clientInvoiceView(invoice),
      customFields: invoiceFields.get(invoice.id) ?? [],
      ...(hiddenInvoiceStatuses.includes(invoice.status) ? { previewOnly: true } : {}),
      ...(progress.has(invoice.id) ? { progress: progress.get(invoice.id) } : {}),
      sourceJobs: pricingMode === 'SOURCE_SUM' ? publicSources(sourceJobs) : [],
      balanceCents: invoice.status === 'VOID' ? 0 : invoice.totalCents - invoice.paidCents,
    })),
    visits,
    requests,
    assessments: assessments.map(({ request, ...assessment }) => ({
      ...assessment,
      title: request.title,
      property: request.property,
      awaitingApproval: request.approvalPending,
    })),
  };
}

@Injectable()
export class PortalService {
  constructor(private readonly db: PrismaService) {}

  /** The image of a line item on a quote this client can see, or null. */
  async quoteItemImage(token: unknown, quoteId: string, itemId: string) {
    const access = await this.authenticate(token);
    const line = await this.db.quoteLineItem.findFirst({
      where: {
        id: itemId,
        quoteId,
        quote: { companyId: access.companyId, clientId: access.clientId, status: { notIn: [...hiddenQuoteStatuses] } },
      },
      select: { imageId: true },
    });
    return line?.imageId ? { companyId: access.companyId, imageId: line.imageId } : null;
  }

  /**
   * A quote or invoice the client can see here (drafts, archived quotes, quotes awaiting changes
   * and written-off invoices stay hidden), or 404.
   */
  async visibleDocument(token: unknown, kind: 'quote' | 'invoice', id: string) {
    const access = await this.authenticate(token);
    const where = { id, companyId: access.companyId, clientId: access.clientId };
    const found =
      kind === 'quote'
        ? await this.db.quote.findFirst({
            where: { ...where, status: { notIn: [...hiddenQuoteStatuses] } },
            select: { id: true },
          })
        : await this.db.invoice.findFirst({
            where: { ...where, status: { notIn: [...hiddenInvoiceStatuses] } },
            select: { id: true },
          });
    if (!found) throw new NotFoundException(kind === 'quote' ? 'Quote not found' : 'Invoice not found');
    return access;
  }
  /** Payments on the client's visible invoices. */
  async receiptScope(token: unknown) {
    const access = await this.authenticate(token);
    return {
      access,
      where: {
        invoice: { clientId: access.clientId, status: { notIn: [...hiddenInvoiceStatuses] } },
      } satisfies Prisma.PaymentWhereInput,
    };
  }

  async authenticate(token: unknown, tx: Prisma.TransactionClient = this.db) {
    if (!validPortalToken(token)) throw new UnauthorizedException(unknownPortalLink);
    const access = await tx.portalAccess.findUnique({
      where: { tokenHash: hashPortalToken(token) },
      include: { client: { select: { archived: true, companyId: true } }, company: { select: { clientHubKey: true } } },
    });
    assertActivePortalAccess(access);
    // The preceding validation throws for null, but retains a focused public helper for tests.
    if (!access) throw new UnauthorizedException();
    return access;
  }

  async issue(actor: Actor, clientId: string, expiresInHours = 168) {
    office(actor);
    return this.db.serial(async (tx) => {
      const client = await tx.client.findFirst({
        where: { id: clientId, companyId: actor.companyId },
        select: { id: true },
      });
      if (!client) throw new NotFoundException('Client not found');
      const link = await rotatePortalLink(tx, actor.companyId, clientId, expiresInHours);
      await record(tx, actor, 'portal.access_issued', 'client', clientId, {
        accessId: link.accessId,
        expiresAt: link.expiresAt.toISOString(),
      });
      return { url: link.url, expiresAt: link.expiresAt };
    });
  }

  async revoke(actor: Actor, clientId: string) {
    office(actor);
    return this.db.serial(async (tx) => {
      if (!(await tx.client.findFirst({ where: { id: clientId, companyId: actor.companyId }, select: { id: true } })))
        throw new NotFoundException('Client not found');
      const result = await tx.portalAccess.updateMany({
        where: { companyId: actor.companyId, clientId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await record(tx, actor, 'portal.access_revoked', 'client', clientId, { count: result.count });
      return { revoked: result.count };
    });
  }

  /** The client accepts the Client Hub Terms in effect (recorded once per version). */
  async acceptTerms(token: unknown, versionId: string) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      return acceptTerms(tx, access, versionId);
    });
  }
  /** Online payments wait for accepted Client Hub Terms too. */
  async requireAcceptedTerms(access: { id: string; companyId: string; clientId: string }) {
    return this.db.$transaction((tx) => requireAcceptedTerms(tx, access));
  }

  async overview(token: unknown) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      return portalView(tx, access.companyId, access.clientId);
    });
  }

  /**
   * Staff see exactly what the client's portal shows, read-only. No portal token is issued and the client's own link
   * is untouched; the portal's write endpoints need a client token, so a preview cannot approve, request, choose
   * items or confirm visits. A document preview also shows that one quote or invoice while the client cannot see it
   * yet (for example a draft), marked previewOnly.
   */
  async preview(actor: Actor, clientId: string, documentId?: string) {
    office(actor);
    return this.db.serial(async (tx) => {
      if (!(await tx.client.findFirst({ where: { id: clientId, companyId: actor.companyId }, select: { id: true } })))
        throw new NotFoundException('Client not found');
      const view = await portalView(tx, actor.companyId, clientId, documentId);
      if (documentId && ![...view.quotes, ...view.invoices].some((item) => item.id === documentId))
        throw new NotFoundException('Quote or invoice not found for this client');
      await record(tx, actor, 'portal.previewed', 'client', clientId, documentId ? { documentId } : undefined);
      return { ...view, preview: true };
    });
  }

  /** The client includes or leaves out optional items while the quote awaits a response; totals follow. */
  async selectItems(token: unknown, quoteId: string, selectedItemIds: string[]) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      await requireAcceptedTerms(tx, access);
      const quote = await tx.quote.findFirst({
        where: {
          id: quoteId,
          companyId: access.companyId,
          clientId: access.clientId,
          status: { notIn: ['DRAFT', 'ARCHIVED'] },
        },
        select: selectableQuoteSelect,
      });
      if (!quote) throw new NotFoundException('Quote not found');
      if (quote.status !== 'AWAITING_RESPONSE')
        throw new ConflictException('Optional items can be changed only while the quote awaits your approval');
      const plan = planQuoteSelection(quote, selectedItemIds);
      if (await applyQuoteSelection(tx, quoteId, plan))
        await tx.auditLog.create({
          data: {
            companyId: access.companyId,
            action: 'quote.portal_selection_changed',
            entityType: 'quote',
            entityId: quoteId,
            metadata: {
              portalAccessId: access.id,
              clientId: access.clientId,
              selectedItemIds: plan.selectedItemIds,
              previousTotalCents: quote.totalCents,
              totalCents: plan.totalCents,
            },
          },
        });
      return clientQuoteView(await tx.quote.findUniqueOrThrow({ where: { id: quoteId }, select: portalQuoteSelect }));
    });
  }

  async approve(
    token: unknown,
    quoteId: string,
    expectedSentAt: string | null,
    name: string | undefined,
    selectedItemIds?: string[],
    signature?: string,
  ) {
    // Checked again in the transaction; here it keeps strangers from having images decoded.
    if (signature) await this.authenticate(token);
    // A drawn signature is a real PNG of at most 1 MiB, given with the signer's name.
    const drawn = signature ? Buffer.from(signature.slice(signature.indexOf(',') + 1), 'base64') : undefined;
    if (drawn) {
      if (!name) throw new BadRequestException('Type your name with your signature');
      if (drawn.length > MAX_PORTAL_SIGNATURE_BYTES)
        throw new BadRequestException('The signature image is larger than 1 MiB');
      try {
        await validateChecklistImage(drawn, 'image/png');
      } catch {
        throw new BadRequestException('The signature is not a valid PNG image');
      }
    }
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      await requireAcceptedTerms(tx, access);
      const settings = await tx.company.findUniqueOrThrow({
        where: { id: access.companyId },
        select: { portalRequireSignature: true },
      });
      if (settings.portalRequireSignature && !name) throw new BadRequestException('Type your name to approve');
      const current = await tx.quote.findFirst({
        where: {
          id: quoteId,
          companyId: access.companyId,
          clientId: access.clientId,
          status: { notIn: ['DRAFT', 'ARCHIVED'] },
        },
        select: selectableQuoteSelect,
      });
      if (!current) throw new NotFoundException('Quote not found');
      if (current.status !== 'AWAITING_RESPONSE') throw new ConflictException('This quote is not awaiting approval');
      assertShownVersion(current, expectedSentAt);
      // The selection the client is looking at is applied in the same transaction, so the approval covers exactly it.
      let lines = current.lineItems;
      let selection: { selectedItemIds: string[]; previousTotalCents: number; totalCents: number } | undefined;
      if (selectedItemIds) {
        const plan = planQuoteSelection(current, selectedItemIds);
        const chosen = new Set(plan.selectedItemIds);
        lines = lines.map((line) => ({ ...line, selected: !line.optional || chosen.has(line.id) }));
        assertApprovable(lines);
        if (await applyQuoteSelection(tx, quoteId, plan))
          selection = {
            selectedItemIds: plan.selectedItemIds,
            previousTotalCents: current.totalCents,
            totalCents: plan.totalCents,
          };
      }
      assertApprovable(lines);
      const quote = await tx.quote.findUniqueOrThrow({ where: { id: quoteId }, select: portalQuoteSelect });
      const approvedAt = new Date();
      const result = await tx.quote.update({
        where: { id: quoteId },
        data: { status: 'APPROVED', approvedAt },
        select: portalQuoteSelect,
      });
      await cancelDocumentReminders(tx, access.companyId, 'QUOTE', quoteId, 'DOCUMENT_INELIGIBLE', approvedAt);
      // The terms the client accepted become an immutable version (typed-name acknowledgement).
      await recordAcceptance(
        tx,
        access.companyId,
        quoteId,
        name
          ? { method: 'PORTAL_TYPED_NAME', typedName: name, portalAccessId: access.id, signature: drawn }
          : { method: 'PORTAL_APPROVED', portalAccessId: access.id },
        approvedAt,
      );
      // The client gets an approval confirmation and the quote-reply recipient is told (local mailbox).
      await enqueue(tx, access.companyId, 'quote.approval_confirmation', { quoteId });
      await enqueue(tx, access.companyId, 'quote.reply_notification', { quoteId, kind: 'APPROVED' });
      await tx.auditLog.create({
        data: {
          companyId: access.companyId,
          action: 'quote.portal_approved',
          entityType: 'quote',
          entityId: quoteId,
          metadata: {
            portalAccessId: access.id,
            clientId: access.clientId,
            typedName: name ?? null,
            method: drawn ? 'DRAWN_SIGNATURE' : name ? 'TYPED_NAME_ACKNOWLEDGEMENT' : 'APPROVED_WITHOUT_SIGNATURE',
            approvedAt: approvedAt.toISOString(),
            quoteSnapshot: JSON.parse(JSON.stringify(quote)) as Prisma.InputJsonValue,
            ...(selection ? { selectionChanged: selection } : {}),
          },
        },
      });
      return clientQuoteView(result);
    });
  }

  /**
   * The client confirms an upcoming scheduled assessment of their own request, as for visits; repeating keeps the
   * first confirmation. A booking awaiting approval is not confirmed by the client.
   */
  async confirmAssessment(token: unknown, assessmentId: string, now = new Date()) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      await requireAcceptedTerms(tx, access);
      const assessment = await tx.requestAssessment.findFirst({
        where: {
          id: assessmentId,
          companyId: access.companyId,
          request: { clientId: access.clientId, status: { not: 'ARCHIVED' } },
        },
        select: {
          id: true,
          status: true,
          startAt: true,
          endAt: true,
          anytime: true,
          clientConfirmedAt: true,
          request: { select: { approvalPending: true } },
        },
      });
      if (!assessment) throw new NotFoundException('Assessment not found');
      if (assessment.request.approvalPending)
        throw new ConflictException('This booking is waiting for the business to accept it');
      if (assessment.status !== 'SCHEDULED' || !upcoming(assessment, now))
        throw new ConflictException('Only upcoming scheduled assessments can be confirmed');
      if (assessment.clientConfirmedAt) return { id: assessment.id, clientConfirmedAt: assessment.clientConfirmedAt };
      const result = await tx.requestAssessment.update({
        where: { id: assessmentId },
        data: { clientConfirmedAt: now },
        select: { id: true, clientConfirmedAt: true },
      });
      await tx.auditLog.create({
        data: {
          companyId: access.companyId,
          action: 'assessment.portal_confirmed',
          entityType: 'assessment',
          entityId: assessmentId,
          metadata: {
            portalAccessId: access.id,
            clientId: access.clientId,
            startAt: assessment.startAt!.toISOString(),
            anytime: assessment.anytime,
          },
        },
      });
      return result;
    });
  }

  /** The client confirms an upcoming scheduled visit; repeating keeps the first confirmation. */
  async confirmVisit(token: unknown, visitId: string, now = new Date()) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      await requireAcceptedTerms(tx, access);
      const visit = await tx.visit.findFirst({
        where: { id: visitId, companyId: access.companyId, job: { clientId: access.clientId } },
        select: { id: true, status: true, startAt: true, endAt: true, anytime: true, clientConfirmedAt: true },
      });
      if (!visit) throw new NotFoundException('Visit not found');
      if (visit.status !== 'SCHEDULED' || !upcoming(visit, now))
        throw new ConflictException('Only upcoming scheduled visits can be confirmed');
      if (visit.clientConfirmedAt) return { id: visit.id, clientConfirmedAt: visit.clientConfirmedAt };
      const result = await tx.visit.update({
        where: { id: visitId },
        data: { clientConfirmedAt: now },
        select: { id: true, clientConfirmedAt: true },
      });
      await tx.auditLog.create({
        data: {
          companyId: access.companyId,
          action: 'visit.portal_confirmed',
          entityType: 'visit',
          entityId: visitId,
          metadata: {
            portalAccessId: access.id,
            clientId: access.clientId,
            startAt: visit.startAt!.toISOString(),
            anytime: visit.anytime,
          },
        },
      });
      return result;
    });
  }

  async requestChanges(token: unknown, quoteId: string, expectedSentAt: string | null, message: string) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      await requireAcceptedTerms(tx, access);
      // Clients can request changes: off, client hub offers no Request Changes.
      if (
        !(
          await tx.company.findUniqueOrThrow({
            where: { id: access.companyId },
            select: { portalChangeRequests: true },
          })
        ).portalChangeRequests
      )
        throw new ForbiddenException('Change requests are not taken in this client hub; contact your service provider');
      const quote = await tx.quote.findFirst({
        where: {
          id: quoteId,
          companyId: access.companyId,
          clientId: access.clientId,
          status: { notIn: ['DRAFT', 'ARCHIVED'] },
        },
        select: { id: true, status: true, sentAt: true },
      });
      if (!quote) throw new NotFoundException('Quote not found');
      if (quote.status !== 'AWAITING_RESPONSE') throw new ConflictException('This quote is not awaiting a response');
      assertShownVersion(quote, expectedSentAt);
      // The request is shown on the quote and sent to the quote-reply recipient.
      const result = await tx.quote.update({
        where: { id: quoteId },
        data: { status: 'CHANGES_REQUESTED', changeRequest: message, changesRequestedAt: new Date() },
        select: portalQuoteSelect,
      });
      await cancelDocumentReminders(tx, access.companyId, 'QUOTE', quoteId, 'DOCUMENT_INELIGIBLE');
      await enqueue(tx, access.companyId, 'quote.reply_notification', { quoteId, kind: 'CHANGES_REQUESTED' });
      await tx.auditLog.create({
        data: {
          companyId: access.companyId,
          action: 'quote.portal_changes_requested',
          entityType: 'quote',
          entityId: quoteId,
          metadata: { portalAccessId: access.id, clientId: access.clientId, message },
        },
      });
      return clientQuoteView(result);
    });
  }

  async createRequest(token: unknown, input: { title: string; description?: string; propertyId?: string }) {
    return this.db.serial(async (tx) => {
      const access = await this.authenticate(token, tx);
      await requireAcceptedTerms(tx, access);
      if (
        input.propertyId &&
        !(await tx.property.findFirst({
          where: { id: input.propertyId, companyId: access.companyId, clientId: access.clientId },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Property not found');
      if (access.client.archived) {
        await tx.client.update({ where: { id: access.clientId }, data: { archived: false, archivedAt: null } });
        await tx.auditLog.create({
          data: {
            companyId: access.companyId,
            action: 'client.reactivated',
            entityType: 'client',
            entityId: access.clientId,
            metadata: { origin: 'PORTAL_REQUEST', portalAccessId: access.id },
          },
        });
      }
      const result = await tx.serviceRequest.create({
        data: { ...input, companyId: access.companyId, clientId: access.clientId, fromPortal: true },
        select: { id: true, title: true, description: true, status: true, createdAt: true },
      });
      await tx.auditLog.create({
        data: {
          companyId: access.companyId,
          action: 'request.portal_created',
          entityType: 'request',
          entityId: result.id,
          metadata: { portalAccessId: access.id, clientId: access.clientId },
        },
      });
      // The client is told the request arrived, when they have an email address.
      if ((await tx.client.findUnique({ where: { id: access.clientId }, select: { email: true } }))?.email)
        await enqueue(tx, access.companyId, 'request.received_confirmation', { requestId: result.id });
      return result;
    });
  }
}

import {
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { loadPaymentReceipt, renderReceiptPdf } from './receipt-pdf';
import { Actor, admin, office } from '../common/access';
import { parse } from '../common/validation';
import { defaultTaxFor } from '../finance/taxes';
import { documentSettingsSelect } from '../operations/document-settings';
import { documentPreviewInput, previewBrand, previewDocument, previewSettings } from './document-preview';
import { PrismaService } from '../common/prisma';
import { PublicDocument, DocumentKind } from './document-model';
import { publicSources, sourceJobsInclude } from '../finance/billing-ledger';
import { renderDocumentPdf, UnsupportedDocumentTextError } from './pdf-renderer';
import type { QuoteSnapshot } from '../work/quote-versions';
import { taxRegistrationLine } from '../operations/company-settings';
import { BrandingService } from './branding.service';
import { clientFacingFields, clientHeaderFields } from '../operations/custom-fields';
import { progressSummaries, quoteScheduleView } from '../finance/progress-policy';
import { clientBilling } from '../finance/deposits';
import { invoiceOverdue } from '../operations/document-settings';

const safeDocument = {
  number: true,
  status: true,
  createdAt: true,
  dueAt: true,
  subtotalCents: true,
  discountCents: true,
  discountBps: true,
  taxBps: true,
  taxComponents: true,
  taxCents: true,
  totalCents: true,
  company: {
    select: {
      name: true,
      email: true,
      phone: true,
      address: true,
      currency: true,
      timeZone: true,
      website: true,
      keepAddressPrivate: true,
      taxRegistrationName: true,
      taxRegistrationNumber: true,
      dateFormat: true,
      timeFormat: true,
      country: true,
    },
  },
  client: { select: { name: true, email: true, phone: true, billingAddress: true } },
  property: { select: { name: true, address: true, city: true, postalCode: true } },
} as const;
type CompanyRow = {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  currency: string;
  timeZone: string;
  website: string | null;
  keepAddressPrivate: boolean;
  taxRegistrationName: string | null;
  taxRegistrationNumber: string | null;
  dateFormat: string | null;
  timeFormat: string | null;
  country?: string | null;
};
/** Client documents leave out a private address and carry the website, formats and tax registration. */
export function documentCompany(company: CompanyRow): PublicDocument['company'] {
  const { keepAddressPrivate, taxRegistrationName, taxRegistrationNumber, address, country, ...rest } = company;
  // With a tax ID number and the country set to Australia, invoices say "Tax Invoice".
  return {
    ...rest,
    address: keepAddressPrivate ? null : address,
    taxRegistration: taxRegistrationLine({ taxRegistrationName, taxRegistrationNumber }),
    taxInvoice: country === 'AU' && !!taxRegistrationNumber,
  };
}
const safeLine = { name: true, quantity: true, unitPriceCents: true, taxable: true, totalCents: true } as const;
// client-facing quote details; the salesperson is internal and never printed.
const clientDetails = {
  clientMessage: true,
  disclaimer: true,
  showQuantities: true,
  showUnitPrices: true,
  showLineTotals: true,
  showTotals: true,
  showSignatureLine: true,
} as const;
// An invoice's client view.
const invoiceView = {
  showQuantities: true,
  showUnitPrices: true,
  showLineTotals: true,
  showLateStamp: true,
  showAccountBalance: true,
} as const;

@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: PrismaService,
    @Optional() private readonly branding?: BrandingService,
  ) {}
  /** PDFs carry the company's logo, header color and header contact choices (default look without branding). */
  async brand(companyId: string) {
    return this.branding?.documentBrand(companyId);
  }
  /** The company name and logo for an email's HTML part, or null without a logo. */
  async emailBrand(companyId: string) {
    const logo = await this.branding?.currentLogo(companyId);
    if (!logo || (logo.contentType !== 'image/png' && logo.contentType !== 'image/jpeg')) return null;
    const company = await this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: { name: true } });
    return {
      companyName: company.name,
      logo: { content: logo.bytes, contentType: logo.contentType as 'image/png' | 'image/jpeg' },
    };
  }
  /** The brand, and the client's custom fields when the company shows them in the header. */
  async presentation(companyId: string, kind: DocumentKind, id: string) {
    const brand = await this.brand(companyId);
    if (!brand?.showClientCustomFields) return { brand };
    const where = { id, companyId },
      select = { clientId: true } as const;
    const owner =
      kind === 'quote'
        ? await this.db.quote.findFirst({ where, select })
        : kind === 'job'
          ? await this.db.job.findFirst({ where, select })
          : await this.db.invoice.findFirst({ where, select });
    return { brand, clientFields: owner ? await clientHeaderFields(this.db, companyId, owner.clientId) : [] };
  }
  async model(actor: Actor, kind: DocumentKind, id: string): Promise<PublicDocument> {
    office(actor);
    return this.companyModel(actor.companyId, kind, id);
  }
  /** Company-scoped projection for trusted server work (outbox delivery, print downloads); callers authorize first. */
  async companyModel(companyId: string, kind: DocumentKind, id: string): Promise<PublicDocument> {
    const where = { id, companyId };
    if (kind === 'quote') {
      const quote = await this.db.quote.findFirst({
        where,
        select: {
          ...safeDocument,
          sentAt: true,
          approvedAt: true,
          depositCents: true,
          ...clientDetails,
          scheduleDeposit: true,
          installments: {
            select: { position: true, description: true, kind: true, value: true },
            orderBy: { position: 'asc' },
          },
          lineItems: { select: { ...safeLine, optional: true, selected: true }, orderBy: { position: 'asc' } },
        },
      });
      if (!quote) throw new NotFoundException('Quote not found');
      const {
        showQuantities,
        showUnitPrices,
        showLineTotals,
        showTotals,
        showSignatureLine,
        installments,
        scheduleDeposit,
        ...document
      } = quote;
      // The payment schedule prints with the totals.
      const schedule =
        installments?.length && showTotals !== false
          ? { paymentSchedule: quoteScheduleView({ totalCents: quote.totalCents, scheduleDeposit, installments }) }
          : {};
      const customFields = (await clientFacingFields(this.db, companyId, 'QUOTE', [id])).get(id) ?? [];
      return {
        ...document,
        customFields,
        ...schedule,
        taxComponents: document.taxComponents as PublicDocument['taxComponents'],
        company: documentCompany(quote.company),
        kind,
        issuedAt: quote.sentAt,
        generatedAt: new Date(),
        clientView: { showQuantities, showUnitPrices, showLineTotals, showTotals, showSignatureLine },
        lineItems: quote.lineItems.map((line) => ({ ...line, quantity: line.quantity.toString() })),
      };
    }
    if (kind === 'job') {
      // The job PDF shows the work and its prices; the job title stays internal.
      const { dueAt: _due, ...jobDocument } = safeDocument;
      const job = await this.db.job.findFirst({
        where,
        select: { ...jobDocument, lineItems: { select: safeLine, orderBy: { position: 'asc' } } },
      });
      if (!job) throw new NotFoundException('Job not found');
      return {
        ...job,
        dueAt: null,
        taxComponents: job.taxComponents as PublicDocument['taxComponents'],
        company: documentCompany(job.company),
        kind,
        generatedAt: new Date(),
        lineItems: job.lineItems.map((line) => ({ ...line, quantity: line.quantity.toString() })),
      };
    }
    const invoice = await this.db.invoice.findFirst({
      where,
      select: {
        ...safeDocument,
        ...invoiceView,
        clientId: true,
        issuedAt: true,
        paidCents: true,
        depositCents: true,
        pricingMode: true,
        sourceJobs: sourceJobsInclude,
        lineItems: { select: { ...safeLine, serviceDate: true, dueCents: true }, orderBy: { position: 'asc' } },
        payments: {
          select: {
            amountCents: true,
            method: true,
            createdAt: true,
            refunds: { select: { amountCents: true, method: true, refundedAt: true }, orderBy: { refundedAt: 'asc' } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    const {
      pricingMode,
      sourceJobs,
      showQuantities,
      showUnitPrices,
      showLineTotals,
      showLateStamp,
      showAccountBalance,
      clientId,
      ...document
    } = invoice;
    // The late stamp, the client's account balance and the paid date, as the invoice's settings ask.
    const view = {
      showQuantities,
      showUnitPrices,
      showLineTotals,
      showTotals: true,
      showLateStamp,
      showAccountBalance,
    };
    const overdue = invoiceOverdue(invoice, new Date(), invoice.company.timeZone);
    const accountBalanceCents = showAccountBalance
      ? (await clientBilling(this.db, companyId, clientId)).balanceCents
      : null;
    const paidAt =
      invoice.status === 'PAID' && invoice.payments.length
        ? invoice.payments[invoice.payments.length - 1].createdAt
        : null;
    const customFields = (await clientFacingFields(this.db, companyId, 'INVOICE', [id])).get(id) ?? [];
    // A progress invoice shows the job's payment schedule.
    const progress =
      pricingMode === 'PROGRESS' ? (await progressSummaries(this.db, companyId, [id])).get(id) : undefined;
    // Single-job documents keep their established layout; combined drafts explain each source amount.
    // A bad-debt invoice's customer document does not name the write-off: it reads Closed with no balance due.
    return {
      ...document,
      customFields,
      ...(progress ? { progress } : {}),
      taxComponents: document.taxComponents as PublicDocument['taxComponents'],
      company: documentCompany(document.company),
      status: document.status === 'BAD_DEBT' ? 'CLOSED' : document.status,
      kind,
      generatedAt: new Date(),
      clientView: view,
      overdue,
      accountBalanceCents,
      paidAt,
      sourceJobs: pricingMode === 'SOURCE_SUM' ? publicSources(sourceJobs) : [],
      lineItems: invoice.lineItems.map((line) => ({ ...line, quantity: line.quantity.toString() })),
    };
  }
  async pdf(actor: Actor, kind: DocumentKind, id: string) {
    const data = { ...(await this.model(actor, kind, id)), ...(await this.presentation(actor.companyId, kind, id)) };
    try {
      return { buffer: await renderDocumentPdf(data), filename: `${kind}-${data.number}.pdf` };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
  /**
   * The PDF of an accepted quote version, rendered from its stored snapshot so it shows exactly the terms
   * the client accepted. Office access only.
   */
  async quoteVersionPdf(actor: Actor, quoteId: string, versionId: string) {
    office(actor);
    const version = await this.db.quoteVersion.findFirst({
      where: { id: versionId, quoteId, companyId: actor.companyId },
      include: {
        quote: {
          select: {
            createdAt: true,
            dueAt: true,
            sentAt: true,
            company: safeDocument.company,
            client: safeDocument.client,
          },
        },
      },
    });
    if (!version) throw new NotFoundException('Accepted version not found');
    const terms = version.snapshot as unknown as QuoteSnapshot;
    const property = terms.propertyId
      ? await this.db.property.findFirst({
          where: { id: terms.propertyId, companyId: actor.companyId },
          select: safeDocument.property.select,
        })
      : null;
    const data: PublicDocument = {
      kind: 'quote',
      number: terms.number,
      status: `ACCEPTED V${version.version}`,
      createdAt: version.quote.createdAt,
      dueAt: version.quote.dueAt,
      issuedAt: version.quote.sentAt,
      approvedAt: version.acceptedAt,
      generatedAt: new Date(),
      company: documentCompany(version.quote.company),
      client: version.quote.client,
      property,
      lineItems: terms.lineItems.map((line) => ({
        name: line.name,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        taxable: line.taxable,
        totalCents: line.totalCents,
        optional: line.optional,
        selected: line.selected,
      })),
      subtotalCents: terms.subtotalCents,
      discountCents: terms.discountCents,
      discountBps: terms.discountBps ?? null,
      taxBps: terms.taxBps,
      taxComponents: (terms.taxComponents as PublicDocument['taxComponents']) ?? null,
      taxCents: terms.taxCents,
      totalCents: terms.totalCents,
      depositCents: terms.depositCents ?? 0,
      // Internal record: every amount is shown; message and disclaimer are the accepted ones.
      clientMessage: terms.clientMessage ?? null,
      disclaimer: terms.disclaimer ?? null,
      // The accepted payment schedule (absent before it existed).
      ...(terms.installments?.length
        ? {
            paymentSchedule: quoteScheduleView({
              totalCents: terms.totalCents,
              scheduleDeposit: terms.scheduleDeposit ?? false,
              installments: terms.installments,
            }),
          }
        : {}),
      ...(await this.presentation(actor.companyId, 'quote', quoteId)),
      // A drawn signature closes the accepted version, as on signed jobs.
      ...(version.signatureImage && version.typedName
        ? {
            signature: {
              signerName: version.typedName,
              signedAt: version.acceptedAt,
              image: Buffer.from(version.signatureImage),
            },
          }
        : {}),
    };
    try {
      return {
        buffer: await renderDocumentPdf(data),
        filename: `quote-${terms.number}-accepted-v${version.version}.pdf`,
      };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
  /**
   * A sample quote, invoice or job PDF with the company's saved details and the unsaved branding and document
   * settings in the request. Administrators only (they edit the settings); nothing is stored.
   */
  async previewPdf(actor: Actor, body: unknown) {
    admin(actor);
    const input = parse(documentPreviewInput, body);
    if (!this.branding) throw new ServiceUnavailableException('Document branding is unavailable');
    const companyId = actor.companyId;
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: {
        ...safeDocument.company.select,
        quoteDisclaimer: true,
        brandColor: true,
        documentHeaderColor: true,
        ...documentSettingsSelect,
      },
    });
    const brand = previewBrand(await this.branding.documentBrand(companyId), company, input.branding, input.documents);
    const settings = previewSettings(company, input.documents);
    const kind = input.kind === 'QUOTE' ? 'quote' : input.kind === 'INVOICE' ? 'invoice' : 'job';
    const tax = await defaultTaxFor(this.db, companyId);
    const { quoteDisclaimer, brandColor: _brand, documentHeaderColor: _header, ...companyRow } = company;
    // The client's custom fields in the header: the company's client fields, each with a sample value.
    const clientFields = brand.showClientCustomFields
      ? (
          await this.db.customField.findMany({
            where: { companyId, target: 'CLIENT', archivedAt: null },
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
            take: 6,
            select: { name: true },
          })
        ).map((field) => ({ name: field.name, value: 'Sample' }))
      : undefined;
    const data = {
      ...previewDocument(kind, documentCompany(companyRow), tax, settings, quoteDisclaimer, new Date()),
      brand,
      ...(clientFields ? { clientFields } : {}),
    };
    try {
      return { buffer: await renderDocumentPdf(data), filename: `${kind}-preview.pdf` };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
  /** The quote PDF a client downloads from client hub; the caller authorizes first. */
  async quotePdf(companyId: string, quoteId: string) {
    const data = {
      ...(await this.companyModel(companyId, 'quote', quoteId)),
      ...(await this.presentation(companyId, 'quote', quoteId)),
    };
    try {
      return { buffer: await renderDocumentPdf(data), filename: `quote-${data.number}.pdf` };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
  /** A payment's receipt, limited by `where` (the portal passes the client's visible invoices). */
  async receiptPdf(companyId: string, paymentId: string, where: Prisma.PaymentWhereInput = {}) {
    const receipt = await loadPaymentReceipt(this.db, companyId, paymentId, where);
    try {
      return {
        buffer: await renderReceiptPdf(receipt, await this.brand(companyId)),
        filename: `receipt-invoice-${receipt.invoice.number}.pdf`,
      };
    } catch (error) {
      if (error instanceof UnsupportedDocumentTextError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
  }
  /** Staff download a payment's receipt (office users and administrators). */
  async staffReceiptPdf(actor: Actor, paymentId: string) {
    office(actor);
    return this.receiptPdf(actor.companyId, paymentId);
  }
  /** Rendering errors propagate unchanged so the worker can record a configuration failure. */
  async invoicePdf(companyId: string, invoiceId: string) {
    const data = {
      ...(await this.companyModel(companyId, 'invoice', invoiceId)),
      ...(await this.presentation(companyId, 'invoice', invoiceId)),
    };
    return { buffer: await renderDocumentPdf(data), filename: `invoice-${data.number}.pdf` };
  }
}

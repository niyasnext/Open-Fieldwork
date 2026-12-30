import type { ProgressSummary, QuoteScheduleView } from '../finance/progress-policy';
export type DocumentKind = 'quote' | 'invoice' | 'job';
export interface PublicDocument {
  kind: DocumentKind;
  number: number;
  status: string;
  createdAt: Date;
  dueAt: Date | null;
  issuedAt?: Date | null;
  approvedAt?: Date | null;
  generatedAt: Date;
  /** Address is null when the company keeps it private; taxRegistration is printed on invoices. */
  company: {
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    currency: string;
    timeZone: string;
    website?: string | null;
    dateFormat?: string | null;
    timeFormat?: string | null;
    taxRegistration?: string | null;
    /** Australian companies with a tax ID print "Tax Invoice". */ taxInvoice?: boolean;
  };
  /** Logo bytes (loaded from sealed storage), logo size, header color and header contact choices. */
  brand?: DocumentBrand;
  client: { name: string; email: string | null; phone: string | null; billingAddress: string | null };
  property: { name: string; address: string; city: string | null; postalCode: string | null } | null;
  /** Quote items may be optional; an optional item left out by the client has selected=false. */
  lineItems: {
    name: string;
    quantity: string;
    unitPriceCents: number;
    taxable: boolean;
    totalCents: number;
    serviceDate?: Date | null;
    optional?: boolean;
    selected?: boolean;
    /** On a progress invoice, this line's share; totalCents is the item total. */ dueCents?: number | null;
  }[];
  subtotalCents: number;
  discountCents: number;
  /** The discount percentage in basis points, when it is one. */
  discountBps?: number | null;
  taxBps: number;
  /** The named tax's components (each rate of a group); null for a custom rate. */
  taxComponents?: { name: string; rateBps: number }[] | null;
  taxCents: number;
  totalCents: number;
  paidCents?: number;
  /** A quote's required deposit, or the deposits applied to an invoice (part of paidCents). */
  depositCents?: number;
  payments?: {
    amountCents: number;
    method: string;
    createdAt: Date;
    refunds?: { amountCents: number; method: string; refundedAt: Date }[];
  }[];
  /** Customer-facing source jobs of a combined invoice; never internal titles, costs or staff data. */
  sourceJobs?: PublicSource[];
  /** A quote's client message, contract/disclaimer and what the client view shows (all shown when absent). */
  clientMessage?: string | null;
  disclaimer?: string | null;
  clientView?: {
    showQuantities: boolean;
    showUnitPrices: boolean;
    showLineTotals: boolean;
    showTotals: boolean;
    /** Quotes. */ showSignatureLine?: boolean;
    /** Invoices. */ showLateStamp?: boolean;
    showAccountBalance?: boolean;
  };
  /** An issued invoice past its due date with a balance (for the late stamp). */
  overdue?: boolean;
  /** The client's account balance (open invoice balances less unapplied credit), when the invoice shows it. */
  accountBalanceCents?: number | null;
  /** When a paid invoice was paid in full (its latest payment or deposit). */
  paidAt?: Date | null;
  /** client-facing custom fields with their display text; internal fields are never included. */
  customFields?: { name: string; value: string }[];
  /** The client's own custom fields, shown in the header when the company chooses. */
  clientFields?: { name: string; value: string }[];
  /** A progress invoice's place in the job's payment schedule. */
  progress?: ProgressSummary;
  /** A quote's payment schedule (left out when the quote hides its totals). */
  paymentSchedule?: QuoteScheduleView;
  /** The client's signature on a signed job PDF. */
  signature?: { signerName: string; signedAt: Date; image: Buffer };
}
type SourceAmounts = { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number };
export type PublicSource = SourceAmounts & {
  jobNumber: number | null;
  serviceAddress: { name: string; address: string; city: string | null; postalCode: string | null } | null;
  snapshotOrigin: string;
  charges: (SourceAmounts & { kind: string; taxBps: number; periodStart: Date | null; periodEnd: Date | null })[];
};

/** How a client document is branded. Without a brand, PDFs keep Open Fieldwork's default look. */
export type DocumentBrand = {
  logo: { bytes: Buffer; contentType: string } | null;
  logoSize: 'SMALL' | 'MEDIUM' | 'LARGE';
  headerColor: string;
  showCompanyPhone: boolean;
  showCompanyEmail: boolean;
  showWebsite: boolean;
  showClientPhone: boolean;
  /** "Estimate" wording, the quote deposit language, the job signature line and the invoice paid date. */
  quoteAsEstimate?: boolean;
  quoteDepositText?: string | null;
  jobSignatureLine?: boolean;
  invoicePaidDate?: boolean;
  /** Style and Invoices: the header layout and style, footer size, client custom fields and the payment stub. */
  headerLayout?: 'BASIC' | 'COMPACT' | 'ENVELOPE_SINGLE' | 'ENVELOPE_DUAL';
  headerStyle?: 'CLEAN' | 'MODERN';
  footerSize?: 'SMALL' | 'MEDIUM' | 'LARGE';
  showClientCustomFields?: boolean;
  paymentStub?: boolean;
};

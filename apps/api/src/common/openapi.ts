import { OpenAPIObject } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
const str: SchemaObject = { type: 'string' };
const date: SchemaObject = { type: 'string', format: 'date-time' };
const cents: SchemaObject = {
  type: 'integer',
  minimum: 0,
  maximum: 100000000,
  description: 'Integer minor currency units; never a floating point amount',
};
/** A line unit price may be negative (a discount line item). */
const lineCents: SchemaObject = {
  ...cents,
  minimum: -100000000,
  description: 'Integer minor currency units; negative for a discount line item',
};
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const object = (
  properties: Record<string, SchemaObject | { $ref: string }>,
  required: string[] = [],
): SchemaObject => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const array = (name: string): SchemaObject => ({
  type: 'array',
  items: ref(name),
});
const lineInput = object(
  {
    name: { type: 'string', minLength: 1, maxLength: 500 },
    quantity: {
      type: 'number',
      exclusiveMinimum: true,
      minimum: 0,
      maximum: 1000000,
      multipleOf: 0.001,
    },
    unitPriceCents: lineCents,
    unitCostCents: cents,
    taxable: { type: 'boolean', default: true },
  },
  ['name', 'quantity', 'unitPriceCents'],
);
const documentInput = object(
  {
    clientId: str,
    propertyId: str,
    title: str,
    description: str,
    lineItems: {
      type: 'array',
      minItems: 1,
      maxItems: 200,
      items: ref('LineItemInput'),
    },
    taxBps: { type: 'integer', minimum: 0, maximum: 10000, default: 0 },
    discountCents: {
      type: 'integer',
      minimum: 0,
      maximum: 2000000000,
      default: 0,
    },
    discountBps: {
      type: 'integer',
      minimum: 1,
      maximum: 10000,
      nullable: true,
      description:
        'Percentage discount in basis points; when set, discountCents is that share of the subtotal (rounded half up) and follows later changes to it',
    },
    taxId: {
      type: 'string',
      nullable: true,
      description:
        'A named tax (rate or group) instead of taxBps; the document stores taxName and taxComponents. Omitted or null: taxBps is a custom rate (job PATCH: omitted keeps the current tax).',
    },
    dueAt: { ...date, nullable: true, description: 'Null removes the due date; an update that omits it keeps it' },
  },
  ['clientId', 'title', 'lineItems'],
);
// Totals count required items and selected optional items only.
const quoteLineInput = object(
  {
    ...lineInput.properties,
    optional: { type: 'boolean', default: false, description: 'The client may include or leave out this item' },
    selected: {
      type: 'boolean',
      default: true,
      description: 'Optional items only: included in the total (preselected). Required items cannot be false.',
    },
  },
  ['name', 'quantity', 'unitPriceCents'],
);
const quoteDocumentInput = object(
  {
    ...documentInput.properties,
    lineItems: { type: 'array', minItems: 1, maxItems: 100, items: ref('QuoteLineItemInput') },
    // Omitted on update keeps the current value; a new quote takes the company default disclaimer.
    salespersonId: {
      type: 'string',
      nullable: true,
      description: 'Active user of the company who sold the work; carried to the job and its invoices',
    },
    clientMessage: {
      type: 'string',
      nullable: true,
      maxLength: 4000,
      description: 'Shown to the client on the quote PDF and portal; empty clears it',
    },
    disclaimer: {
      type: 'string',
      nullable: true,
      maxLength: 5000,
      description: 'Contract/disclaimer shown at the end of the quote; defaults to the company setting',
    },
    showQuantities: { type: 'boolean', default: true, description: 'Client view: quantities' },
    showUnitPrices: { type: 'boolean', default: true, description: 'Client view: unit prices' },
    showLineTotals: { type: 'boolean', default: true, description: 'Client view: line item totals' },
    showTotals: { type: 'boolean', default: true, description: 'Client view: subtotal, discount, tax and total' },
    applyDisclaimerToFutureQuotes: {
      type: 'boolean',
      description: 'ADMIN only: the disclaimer becomes the company default for new quotes',
    },
    acknowledgeApprovalChange: {
      type: 'boolean',
      description: "Required to change the accepted terms of an APPROVED quote; the client's acceptance is superseded",
    },
    deposit: object(
      {
        kind: { type: 'string', enum: ['NONE', 'FIXED', 'PERCENT'] },
        value: {
          type: 'integer',
          minimum: 0,
          maximum: 100000000,
          description: 'FIXED: cents (at most the total when saved); PERCENT: basis points 1-10000; NONE: 0',
        },
      },
      ['kind'],
    ),
  },
  ['clientId', 'title', 'lineItems'],
);
// Deposits and client credit: offline bookkeeping, never a card charge.
const depositInput = object(
  {
    amountCents: { ...cents, minimum: 1 },
    method: { type: 'string', enum: ['CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER'] },
    reference: { type: 'string', maxLength: 300 },
    receivedAt: date,
    idempotencyKey: { type: 'string', minLength: 8, maxLength: 150 },
  },
  ['amountCents', 'method', 'idempotencyKey'],
);
const depositApplication = {
  type: 'object',
  properties: {
    id: str,
    invoiceId: str,
    amountCents: cents,
    appliedAt: date,
    releasedAt: { ...date, nullable: true },
    releaseReason: { type: 'string', enum: ['INVOICE_VOIDED', 'REMOVED'], nullable: true },
  },
} as SchemaObject;
const deposit = {
  type: 'object',
  properties: {
    id: str,
    clientId: str,
    quoteId: { ...str, nullable: true },
    amountCents: cents,
    appliedCents: cents,
    availableCents: cents,
    method: str,
    reference: { ...str, nullable: true },
    receivedAt: date,
    voidedAt: { ...date, nullable: true },
    voidReason: { ...str, nullable: true },
    version: { type: 'integer', minimum: 1 },
    applications: { type: 'array', items: depositApplication },
    // Credit returned to the client; availableCents = amountCents - appliedCents - refundedCents.
    refundedCents: cents,
    refunds: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: str,
          amountCents: cents,
          method: str,
          reference: { ...str, nullable: true },
          note: { ...str, nullable: true },
          refundedAt: date,
          createdAt: date,
        },
      },
    },
  },
} as SchemaObject;
const clientInput = object(
  {
    name: str,
    email: { type: 'string', format: 'email' },
    phone: str,
    billingAddress: str,
    notes: str,
    leadSourceId: { ...str, nullable: true },
    tagIds: { type: 'array', items: str, maxItems: 50, uniqueItems: true },
  },
  ['name'],
);
const propertyInput = object({ name: str, address: str, city: str, postalCode: str, accessNotes: str }, [
  'name',
  'address',
]);
// TIMED needs startAt and endAt; ANYTIME a local date; UNSCHEDULED neither. Without schedule, startAt
// and endAt mean TIMED and date means ANYTIME.
const visitInput = object(
  {
    schedule: { type: 'string', enum: ['TIMED', 'ANYTIME', 'UNSCHEDULED'] },
    startAt: date,
    endAt: date,
    date: {
      type: 'string',
      format: 'date',
      description: "ANYTIME: the visit's local calendar date in the company time zone",
    },
    assignedUserIds: { type: 'array', items: str, maxItems: 100 },
  },
  [],
);
const userInput = object(
  {
    name: str,
    email: { type: 'string', format: 'email' },
    password: { type: 'string', minLength: 12, maxLength: 200 },
    role: { type: 'string', enum: ['ADMIN', 'OFFICE', 'FIELD'] },
    hourlyCostCents: cents,
  },
  ['name', 'email', 'password', 'role'],
);
const schemas: Record<string, SchemaObject> = {
  ContactInput: object(
    {
      name: str,
      role: str,
      email: { type: 'string', format: 'email' },
      phone: str,
      isBillingContact: { type: 'boolean' },
      propertyIds: {
        type: 'array',
        items: str,
        maxItems: 50,
        uniqueItems: true,
      },
    },
    ['name'],
  ),
  ContactPatch: object({
    name: str,
    role: str,
    email: { type: 'string', format: 'email' },
    phone: str,
    isBillingContact: { type: 'boolean' },
    active: { type: 'boolean' },
    propertyIds: { type: 'array', items: str, maxItems: 50, uniqueItems: true },
  }),
  LabelInput: object({ name: { ...str, minLength: 1, maxLength: 100 } }, ['name']),
  LabelPatch: object({
    name: { ...str, minLength: 1, maxLength: 100 },
    active: { type: 'boolean' },
  }),
  PropertyPatch: {
    ...propertyInput,
    required: [],
    properties: { ...propertyInput.properties, expectedUpdatedAt: date },
  },
  Contact: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      clientId: str,
      name: str,
      role: { ...str, nullable: true },
      email: { ...str, nullable: true },
      phone: { ...str, nullable: true },
      isBillingContact: { type: 'boolean' },
      active: { type: 'boolean' },
      propertyIds: { type: 'array', items: str },
      createdAt: date,
      updatedAt: date,
    },
  },
  Label: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      name: str,
      active: { type: 'boolean' },
      createdAt: date,
    },
  },
  LineItemInput: lineInput,
  DocumentInput: documentInput,
  QuoteLineItemInput: quoteLineInput,
  QuoteDocumentInput: quoteDocumentInput,
  QuotePatch: { ...quoteDocumentInput, properties: { ...quoteDocumentInput.properties, expectedUpdatedAt: date } },
  DepositInput: depositInput,
  DepositApplyInput: object(
    {
      depositId: str,
      amountCents: { ...cents, minimum: 1 },
      idempotencyKey: { type: 'string', minLength: 8, maxLength: 150 },
    },
    ['depositId', 'idempotencyKey'],
  ),
  DepositVoidInput: object({ reason: { type: 'string', enum: ['RECORDED_IN_ERROR', 'DUPLICATE', 'REFUNDED'] } }, [
    'reason',
  ]),
  DepositRefundInput: object(
    {
      amountCents: { ...cents, minimum: 1, maximum: 100000000 },
      method: { type: 'string', enum: ['CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER'] },
      reference: { type: 'string', minLength: 1, maxLength: 300 },
      note: { type: 'string', minLength: 1, maxLength: 1000 },
      refundedAt: date,
      idempotencyKey: { type: 'string', minLength: 8, maxLength: 150 },
    },
    ['amountCents', 'method', 'idempotencyKey'],
  ),
  DepositEditInput: object(
    {
      version: { type: 'integer', minimum: 1 },
      method: { type: 'string', enum: ['CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER'] },
      reference: { type: 'string', maxLength: 300, nullable: true },
      receivedAt: date,
    },
    ['version'],
  ),
  Deposit: deposit,
  ClientBilling: {
    type: 'object',
    properties: {
      outstandingCents: cents,
      creditCents: cents,
      balanceCents: { type: 'integer', description: 'Outstanding minus credit; negative means credit on account' },
      openInvoices: { type: 'array', items: { type: 'object' } },
      deposits: { type: 'array', items: ref('Deposit') },
      initialBalanceCents: { type: 'integer', description: 'Standing initial balances, included in outstandingCents' },
      initialBalances: { type: 'array', items: { type: 'object' } },
    },
  },
  ClientInput: clientInput,
  PropertyInput: propertyInput,
  VisitInput: visitInput,
  UserInput: userInput,
  UserPatch: object({
    name: str,
    role: { type: 'string', enum: ['ADMIN', 'OFFICE', 'FIELD'] },
    active: { type: 'boolean' },
    hourlyCostCents: cents,
  }),
  LoginInput: object(
    {
      email: { type: 'string', format: 'email' },
      password: { type: 'string', minLength: 1, maxLength: 200 },
    },
    ['email', 'password'],
  ),
  RequestInput: object(
    {
      clientId: str,
      propertyId: str,
      title: str,
      description: str,
      requestedAt: date,
    },
    ['clientId', 'title'],
  ),
  RequestPatch: object({
    clientId: str,
    propertyId: { ...str, nullable: true },
    title: str,
    description: str,
    requestedAt: { ...date, nullable: true },
    action: { type: 'string', enum: ['archive'] },
    expectedUpdatedAt: date,
  }),
  ClientPatch: {
    ...clientInput,
    required: [],
    properties: { ...clientInput.properties, archived: { type: 'boolean' }, expectedUpdatedAt: date },
  },
  JobPatch: {
    ...documentInput,
    required: [],
    properties: {
      ...Object.fromEntries(
        Object.entries(documentInput.properties ?? {}).filter(
          ([key]) => !['clientId', 'propertyId', 'dueAt'].includes(key),
        ),
      ),
      expectedUpdatedAt: date,
    },
  },
  InvoicePatch: { ...documentInput, properties: { ...documentInput.properties, expectedUpdatedAt: date } },
  JobInput: {
    ...documentInput,
    properties: Object.fromEntries(Object.entries(documentInput.properties ?? {}).filter(([key]) => key !== 'dueAt')),
  },
  VisitPatch: {
    ...visitInput,
    required: [],
    properties: {
      ...visitInput.properties,
      status: {
        type: 'string',
        enum: ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
      },
    },
  },
  QuoteTransitionInput: object(
    {
      action: {
        type: 'string',
        enum: ['send', 'approve', 'request_changes', 'archive', 'request_reapproval', 'resend'],
      },
      // Only with send, request_reapproval or resend.
      attachPdf: { type: 'boolean' },
      attachmentIds: { type: 'array', maxItems: 10, items: { type: 'string' } },
      // The email's subject and message as changed for this send.
      message: object({ subject: { type: 'string', maxLength: 200 }, body: { type: 'string', maxLength: 5000 } }, [
        'subject',
        'body',
      ]),
    },
    ['action'],
  ),
  PaymentInput: object(
    {
      amountCents: { ...cents, minimum: 1 },
      method: {
        type: 'string',
        enum: ['CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER'],
      },
      reference: str,
      idempotencyKey: {
        type: 'string',
        minLength: 8,
        maxLength: 100,
        description: 'Unique key reused for retries of this exact payment only',
      },
    },
    ['amountCents', 'method', 'idempotencyKey'],
  ),
  ProductInput: object(
    {
      name: str,
      description: str,
      type: {
        type: 'string',
        enum: ['SERVICE', 'PRODUCT'],
        default: 'SERVICE',
      },
      unitPriceCents: cents,
      unitCostCents: cents,
    },
    ['name', 'unitPriceCents'],
  ),
  ExpenseInput: object(
    {
      jobId: str,
      description: str,
      amountCents: { ...cents, minimum: 1 },
      incurredAt: date,
    },
    ['jobId', 'description', 'amountCents', 'incurredAt'],
  ),
  TimeEntryInput: object({ jobId: str, visitId: str, startedAt: date, endedAt: date, note: str }, [
    'jobId',
    'startedAt',
    'endedAt',
  ]),
  SettingsInput: object({
    name: str,
    email: { type: 'string', format: 'email' },
    phone: str,
    address: str,
    currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    timeZone: str,
    taxBps: { type: 'integer', minimum: 0, maximum: 10000 },
    quoteReplyUserId: {
      type: 'string',
      nullable: true,
      description:
        'Active admin or office user who receives quote approvals and change requests; null = active administrators',
    },
    quoteDisclaimer: {
      type: 'string',
      nullable: true,
      maxLength: 5000,
      description: 'Default contract/disclaimer for new quotes; empty or null clears it',
    },
    website: {
      type: 'string',
      nullable: true,
      maxLength: 300,
      description: 'http(s) address shown on client documents and the portal',
    },
    keepAddressPrivate: {
      type: 'boolean',
      description: 'Hide the address from client PDFs, statements, checklists and the portal',
    },
    businessHours: {
      type: 'object',
      nullable: true,
      description: '{mon..sun: {open: "HH:MM", close: "HH:MM"} | null (closed)}; all seven days',
    },
    showBusinessHours: {
      type: 'boolean',
      description: 'Show business hours in the client portal (requires businessHours)',
    },
    taxRegistrationName: {
      type: 'string',
      nullable: true,
      maxLength: 40,
      description: 'For example GSTIN or VAT; set with the number or not at all',
    },
    taxRegistrationNumber: {
      type: 'string',
      nullable: true,
      maxLength: 60,
      description: 'Printed at the bottom of invoices',
    },
    country: {
      type: 'string',
      pattern: '^[A-Z]{2}$',
      description:
        'ISO 3166-1 alpha-2 (the country sets the currency; with a tax ID number, AU invoices say Tax Invoice)',
    },
    dateFormat: {
      type: 'string',
      enum: ['MDY', 'DMY', 'MDY_NUMERIC', 'DMY_NUMERIC', 'YMD'],
      nullable: true,
      description:
        'null = automatic; MDY Jan 31, 2026; DMY 31 Jan 2026; MDY_NUMERIC 01/31/2026; DMY_NUMERIC 31/01/2026; YMD 2026-01-31',
    },
    timeFormat: { type: 'string', enum: ['12', '24'], nullable: true, description: 'null = automatic' },
    defaultTaxId: {
      type: 'string',
      nullable: true,
      description:
        'Default named tax; sets taxBps to its rate. Sending taxBps instead clears it; both together is 400.',
    },
  }),
  Client: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      ...clientInput.properties,
      archived: { type: 'boolean' },
      archivedAt: { ...date, nullable: true },
      contacts: array('Contact'),
      tags: array('Label'),
      leadSource: { oneOf: [ref('Label')], nullable: true },
      createdAt: date,
      updatedAt: date,
      properties: array('Property'),
    },
  },
  Property: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      clientId: str,
      ...propertyInput.properties,
    },
  },
  User: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      name: str,
      email: str,
      role: { type: 'string', enum: ['ADMIN', 'OFFICE', 'FIELD'] },
      active: { type: 'boolean' },
      hourlyCostCents: { ...cents, description: 'Omitted for field users' },
      company: ref('Settings'),
    },
  },
  Settings: {
    type: 'object',
    properties: {
      id: str,
      ...object({
        name: str,
        email: str,
        phone: str,
        address: str,
        currency: str,
        timeZone: str,
        taxBps: { type: 'integer' },
        quoteReplyUserId: { type: 'string', nullable: true },
        quoteDisclaimer: { type: 'string', nullable: true },
        website: { type: 'string', nullable: true },
        keepAddressPrivate: { type: 'boolean' },
        businessHours: { type: 'object', nullable: true },
        showBusinessHours: { type: 'boolean' },
        taxRegistrationName: { type: 'string', nullable: true },
        taxRegistrationNumber: { type: 'string', nullable: true },
        dateFormat: { type: 'string', nullable: true },
        timeFormat: { type: 'string', nullable: true },
        defaultTaxId: { type: 'string', nullable: true },
      }).properties,
    },
  },
  LineItem: {
    type: 'object',
    properties: {
      id: str,
      ...lineInput.properties,
      quantity: {
        type: 'string',
        description: 'Decimal quantity serialized as a string',
      },
      totalCents: cents,
      position: { type: 'integer' },
      optional: { type: 'boolean', description: 'Quote items only' },
      selected: { type: 'boolean', description: 'Quote items only: false when the client left this optional item out' },
    },
  },
  Document: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      number: { type: 'integer' },
      title: str,
      description: str,
      status: str,
      clientId: str,
      propertyId: { ...str, nullable: true },
      client: ref('Client'),
      property: ref('Property'),
      lineItems: array('LineItem'),
      subtotalCents: cents,
      taxBps: { type: 'integer' },
      taxCents: cents,
      discountCents: cents,
      totalCents: cents,
      paidCents: cents,
      dueAt: { ...date, nullable: true },
      createdAt: date,
      updatedAt: date,
    },
  },
  Request: {
    type: 'object',
    properties: {
      id: str,
      companyId: str,
      ...schemasPlaceholder(),
      client: ref('Client'),
      property: ref('Property'),
      status: {
        type: 'string',
        enum: ['NEW', 'ASSESSMENT', 'ASSESSMENT_COMPLETED', 'CONVERTED', 'ARCHIVED'],
      },
      convertedQuoteId: { ...str, nullable: true },
      convertedJobId: { ...str, nullable: true },
      createdAt: date,
    },
  },
  Visit: {
    type: 'object',
    properties: {
      id: str,
      jobId: str,
      startAt: { ...date, nullable: true, description: 'Null for an unscheduled visit' },
      endAt: { ...date, nullable: true },
      anytime: { type: 'boolean', description: 'A date without a time; startAt/endAt span that local day' },
      status: {
        type: 'string',
        enum: ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
      },
      completedAt: { ...date, nullable: true },
      completedById: { ...str, nullable: true, description: 'Who completed the visit (null before migration 022)' },
      job: {
        type: 'object',
        description: 'Nonfinancial job summary with client contact and property',
      },
      assignments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            userId: str,
            user: {
              type: 'object',
              properties: { id: str, name: str, role: str },
            },
          },
        },
      },
    },
  },
  Payment: {
    type: 'object',
    properties: {
      id: str,
      invoiceId: str,
      amountCents: cents,
      method: str,
      reference: { ...str, nullable: true },
      idempotencyKey: str,
      createdAt: date,
    },
  },
  PaymentResult: object({ payment: ref('Payment'), invoice: ref('Document') }, ['payment', 'invoice']),
  Error: {
    type: 'object',
    properties: {
      message: { oneOf: [str, { type: 'array', items: str }] },
      errors: { type: 'object', description: 'Zod validation errors' },
    },
  },
};
function schemasPlaceholder() {
  return {
    clientId: str,
    propertyId: str,
    title: str,
    description: str,
    requestedAt: date,
  };
}
const contracts: Record<string, { input?: string; output?: string; list?: boolean; description?: string }> = {
  'post /auth/login': { input: 'LoginInput', output: 'User' },
  'get /auth/me': { output: 'User' },
  'get /clients': { output: 'Client', list: true },
  'post /clients': { input: 'ClientInput', output: 'Client' },
  'get /clients/{id}': { output: 'Client' },
  'patch /clients/{id}': { input: 'ClientPatch', output: 'Client' },
  'post /clients/{id}/contacts': { input: 'ContactInput', output: 'Contact' },
  'patch /clients/{id}/contacts/{contactId}': {
    input: 'ContactPatch',
    output: 'Contact',
  },
  'get /properties/{id}': {
    output: 'Property',
    description:
      'Property detail includes contacts and property-specific requests, quotes, jobs, invoices, visits and assessments. recentPricing lists each product or service with the price it last had at this property ([{name, unitPriceCents, quantity, at, source: {kind QUOTE|JOB|INVOICE, id, number}}], newest first, up to 20), or null without Show pricing.',
  },
  'patch /properties/{id}': { input: 'PropertyPatch', output: 'Property' },
  'get /tags': { output: 'Label', list: true },
  'post /tags': { input: 'LabelInput', output: 'Label' },
  'patch /tags/{id}': { input: 'LabelPatch', output: 'Label' },
  'get /lead-sources': { output: 'Label', list: true },
  'post /lead-sources': { input: 'LabelInput', output: 'Label' },
  'patch /lead-sources/{id}': { input: 'LabelPatch', output: 'Label' },
  'post /clients/{id}/properties': {
    input: 'PropertyInput',
    output: 'Property',
  },
  'get /requests': { output: 'Request', list: true },
  'post /requests': { input: 'RequestInput', output: 'Request' },
  'get /requests/{id}': { output: 'Request' },
  'patch /requests/{id}': {
    input: 'RequestPatch',
    output: 'Request',
    description:
      'Edit an open request or archive it. Converted and archived requests are terminal. Archiving cancels unfinished assessments.',
  },
  'get /quotes': { output: 'Document', list: true },
  'post /quotes': {
    input: 'QuoteDocumentInput',
    output: 'Document',
    description:
      'OFFICE/ADMIN. Items may be optional (preselected unless selected=false); subtotal, tax and total count required and selected optional items only.',
  },
  'get /quotes/{id}': {
    output: 'Document',
    description: 'OFFICE/ADMIN. A converted quote includes its job (the conversion link).',
  },
  'patch /quotes/{id}': {
    input: 'QuotePatch',
    output: 'Document',
    description:
      'OFFICE/ADMIN. DRAFT, CHANGES_REQUESTED or APPROVED. Replaces items, including optional flags and default selection. On an APPROVED quote with a standing acceptance, changing the accepted terms (items, discount, tax, deposit, client message) requires acknowledgeApprovalChange=true (409 otherwise): the acceptance is superseded and kept as a version, the status stays APPROVED; the client stays fixed and the total may not fall below recorded deposits. Title, due date and property change without it.',
  },
  'post /quotes/{id}/transition': {
    input: 'QuoteTransitionInput',
    output: 'Document',
    description:
      'Office-recorded workflow action (DRAFT send/archive; AWAITING_RESPONSE approve/request_changes/archive/resend; CHANGES_REQUESTED send/archive; APPROVED archive/request_reapproval; CONVERTED and ARCHIVED are final, 409 otherwise; the database enforces the same matrix). Archive needs the quote Delete level, cancels pending follow-ups and hides the quote from the portal; recorded deposits stay client credit. Approve is an internal recorded approval of the current selection (409 when no item is included) and stores an accepted version; customer approval uses the portal. request_reapproval returns an APPROVED quote whose acceptance was superseded to AWAITING_RESPONSE and re-sends it (409 while an acceptance stands). Send queues a communication; delivery depends on the configured worker. Send and request_reapproval take an optional replyTo {target SENDER|COMPANY|USER, userId?} for this email only (400 for another action, or a person who cannot edit quotes). copyToSender (boolean) blind-copies the person sending it at their address when it goes out (not reminders; none once they leave or when they already receive it); 400 for another action. Recipients {leaveOut?: addresses of the usual recipients, others?: up to 10 other addresses} chooses who this email goes to (400 for a stranger left out, an address already receiving it, or nobody left); only the people left in are pinned for follow-ups.',
  },
  'post /quotes/{id}/convert': {
    output: 'Document',
    description:
      'Convert approved quote to a job, preserving line-item prices, costs, taxes and discount. Selected optional items become regular job items; items the client left out are not carried over. Idempotent.',
  },
  'get /jobs': {
    output: 'Document',
    list: true,
    description: 'Field users receive assigned jobs only, with financial properties omitted.',
  },
  'post /jobs': { input: 'JobInput', output: 'Document' },
  'get /jobs/{id}': {
    output: 'Document',
    description: 'Office users also receive quote {id, number, title} for a job converted from a quote.',
  },
  'patch /jobs/{id}': { input: 'JobPatch', output: 'Document' },
  'post /jobs/{id}/complete': { output: 'Document' },
  'post /jobs/{id}/invoice': { output: 'Document' },
  'get /visits': {
    output: 'Visit',
    list: true,
    description:
      "Query from/to (ISO) for dated visits, or unscheduled=true for the SCHEDULED visits without a date (oldest first). FIELD users see their assigned visits. crewId (staff) narrows to work of the crew's current members; with unscheduled=true it also keeps every unassigned visit. Unscheduled lists give staff each job's totalCents (removed without Show pricing) and every visit its queuePosition in the company's manual order (null when not placed). At most 500 visits per answer; X-Total-Count has the total, and limit/offset read the rest.",
  },
  'get /opportunity-tasks': {
    description:
      "Opportunity tasks due from..to (company-local YYYY-MM-DD, at most 62 days apart, both required), open and completed, oldest due first. People with pipeline access (administrators, or office users with requests and quotes editing, schedule editing, Show pricing and Reports) see everyone's; anyone else, field users included, sees the tasks they own. crewId narrows to tasks owned by the crew's current members. Each task carries its owner and opportunity {kind, id, number, title, client}.",
  },
  'patch /opportunity-tasks/{id}': {
    description:
      "Complete or reopen a task from the schedule. Body {completed: boolean}. The task's owner, or anyone with pipeline access; others get 404. The opportunity must be open (409 OPPORTUNITY_CLOSED) and keep at most five open and five completed tasks (409 TASK_LIMIT). Audited with from: schedule.",
  },
  'put /visits/unscheduled-order': {
    description:
      "OFFICE/ADMIN with schedule editing. Body {visitIds: string[] (at most 500, each once)}: the company's order of unscheduled visits, shared by everyone. Listed visits take places 0, 1, 2 …; other unscheduled visits leave the order. Unknown visits are 404; a visit with a date or not SCHEDULED is 409. A visit leaves the order when it gets a date, is cancelled or completed. Audited as visit.unscheduled_reordered. Returns {visitIds}.",
  },
  'post /jobs/{id}/visits': {
    input: 'VisitInput',
    output: 'Visit',
    description:
      'Timed, anytime or unscheduled visit for an ACTIVE job. Anytime and unscheduled visits skip team time-conflict checks.',
  },
  'get /taxes': {
    description:
      "OFFICE/ADMIN. Query status=active|archived|all. {defaultTaxId, companyRateBps, items: [{id, name, kind RATE|GROUP, rateBps (a group's sum), archived, isDefault, components, members, propertyCount}]}",
  },
  'post /taxes': {
    description:
      'ADMIN. {name, rateBps} for a rate or {name, memberIds (2-10 active rates)} for a group. Active names are unique (case-insensitive).',
  },
  'patch /taxes/{id}': {
    description:
      'ADMIN. {name?, rateBps? (rates), memberIds? (groups), archived?}. Existing documents keep their snapshots; the company default rate follows. Archiving the default, a property tax or a rate in an active group is 409.',
  },
  'get /taxes/default': {
    description:
      "OFFICE/ADMIN. Query propertyId?. The tax a new document starts with: the property's custom tax, else the company default, else the company rate. {taxId, source PROPERTY|COMPANY_DEFAULT|COMPANY_RATE, taxBps, taxName, taxComponents}",
  },
  'post /jobs/{id}/visits/batch': {
    description:
      'Body {visits: VisitInput[1..20]}; all visits are created or none (errors name the visit number). Returns {visits}.',
  },
  'patch /visits/{id}': { input: 'VisitPatch', output: 'Visit' },
  'get /invoices': { output: 'Document', list: true },
  'post /invoices': { input: 'DocumentInput', output: 'Document' },
  'get /invoices/{id}': { output: 'Document' },
  'patch /invoices/{id}': { input: 'InvoicePatch', output: 'Document' },
  'post /invoices/{id}/issue': {
    output: 'Document',
    description:
      'OFFICE/ADMIN. Optional body {replyTo {target SENDER|COMPANY|USER, userId?}} changes where replies to this invoice email go (400 for a person who cannot edit invoices). copyToSender (boolean) blind-copies the person issuing it; recipients {leaveOut?, others?} chooses who this email goes to, as on the quote send.',
  },
  'post /invoices/{id}/bad-debt': {
    output: 'Document',
    description:
      'OFFICE/ADMIN. Body {reason?: 1-500 chars}. Closes an ISSUED or PARTIALLY_PAID invoice with a balance as BAD_DEBT, writing off exactly the remaining balance (badDebtCents, badDebtAt) and cancelling unsent payment reminders. Payments and delivery are then refused; the portal hides it. Repeating it returns the invoice unchanged; other statuses are 409.',
  },
  'post /invoices/{id}/void': {
    output: 'Document',
    description:
      'OFFICE/ADMIN. Body {reason: DUPLICATE|CREATED_IN_ERROR|CLIENT_REQUEST}. Voids an unpaid DRAFT or ISSUED invoice: records voidedAt/voidReason, releases its billing claims and visit reservations (kept as release history), reopens invoicing reminders it resolved, cancels payment reminders and, if it was issued, queues a local void notice. The invoice becomes read-only; repeating returns it unchanged; paid, partly paid and bad-debt invoices are 409.',
  },
  'get /legal-documents': {
    description:
      'ADMIN. Each legal document (PRIVACY_POLICY, CLIENT_HUB_TERMS, DATA_RETENTION_POLICY) with publicUrl, the version in effect today (company-local), the next scheduled version, its draft, its published history (each with an acknowledgments count) and capabilities {canStart, canCopyPrevious, canAskForAcceptance}.',
  },
  'post /legal-documents': {
    description:
      "ADMIN. Body {kind, startFrom: STARTER|BLANK|PREVIOUS}. Starts the next version as a draft: Open Fieldwork's starter text (with [[placeholders]] and a review note), a blank page or a copy of the latest published version. 409 DRAFT_EXISTS or NO_PUBLISHED_VERSION. Nothing is published.",
  },
  'get /legal-documents/{id}': {
    description:
      'ADMIN. One version with its body, placeholders still in it, acknowledgments count and publicUrl; a draft also has publishProblems for its planned date and earliestEffectiveDate.',
  },
  'patch /legal-documents/{id}': {
    description:
      'ADMIN. Body {revision, title?, body? (at most 60,000 characters), effectiveDate? (YYYY-MM-DD or null), requiresAcknowledgment? (Client Hub Terms only), changeSummary?}. Saves a draft edited from that revision. 409 VERSION_PUBLISHED or STALE_REVISION.',
  },
  'delete /legal-documents/{id}': {
    description:
      'ADMIN. Body {revision}. Discards a draft that was never published; published versions are never deleted (409 VERSION_PUBLISHED).',
  },
  'post /legal-documents/{id}/publish': {
    description:
      'ADMIN. Body {revision, effectiveDate: YYYY-MM-DD}. Publishes a draft from a company-local date that is today or later and not before the previous version; it can never change afterwards. 409 CANNOT_PUBLISH with problems PLACEHOLDERS_LEFT, EMPTY_TEXT, EFFECTIVE_DATE_PAST or EFFECTIVE_BEFORE_PREVIOUS.',
  },
  'get /legal-documents/{id}/acknowledgments': {
    description:
      'ADMIN. The clients who accepted a Client Hub Terms version in their client hub {version, total, items[{id, acknowledgedAt, client {id, name}}]} (newest first, at most 500).',
  },
  'get /public/legal/{key}': {
    description:
      'Public, by the company client hub key (rate limited). {companyName, documents[{kind, slug, title, version, effectiveDate}]} for the documents in effect today.',
  },
  'get /public/legal/{key}/{slug}': {
    description:
      'Public. slug privacy-policy|client-hub-terms|data-retention-policy; query version? for an earlier version that was in effect. {companyName, kind, title, body, version, effectiveDate, changeSummary, isCurrent, versions, upcoming, documents}. 404 when nothing is published or the version was never in effect.',
  },
  'post /portal/legal/accept': {
    description:
      'Client hub link (x-portal-token). Body {versionId}. Accepts the Client Hub Terms version in effect when the company asks clients to accept it (recorded once per client and version). Until then approving, choosing items, confirming, requesting and paying online are 409 TERMS_ACCEPTANCE_REQUIRED. 409 TERMS_NOT_CURRENT for any other version.',
  },
  'post /invoices/{id}/collection-follow-up/close': {
    description:
      'OFFICE/ADMIN with invoices Edit. Body {reason: 1-500 chars}. Closes the collection follow-up on an ISSUED or PARTIALLY_PAID invoice with a balance: an audited administrative record (invoice.collection_follow_up_closed) that changes no status, amount, payment, receivable or report. Unsent payment reminders are cancelled with FOLLOW_UP_CLOSED and due-date automation messages are skipped until it is reopened; payments can still be recorded. Returns {closed, current, history[{id, reason, closedAt, closedBy {id,name}, reopenedAt, reopenedBy, reopenReason}], collectible, capabilities {canClose, canReopen}}. 409 FOLLOW_UP_ALREADY_CLOSED or NO_COLLECTION_FOLLOW_UP (draft, paid, void, bad debt or no balance).',
  },
  'post /invoices/{id}/collection-follow-up/reopen': {
    description:
      'OFFICE/ADMIN with invoices Edit. Body {reason?: 1-500 chars}. Reopens the open closure (invoice.collection_follow_up_reopened): payment reminders are worked out again, so those still to come are scheduled and those whose time passed while closed are skipped (PAST_CONFIGURATION). Returns the same shape as close. 409 FOLLOW_UP_NOT_CLOSED.',
  },
  'post /invoices/{id}/reopen': {
    output: 'Document',
    description:
      'OFFICE/ADMIN. Unmarks bad debt: restores PARTIALLY_PAID when payments exist, otherwise ISSUED, and clears the write-off. Cancelled reminders are not restored. Open invoices are returned unchanged; other statuses are 409.',
  },
  'get /clients/{id}/statement': {
    description:
      "OFFICE/ADMIN with Show pricing. Query {range: LIFETIME|SINCE_ZERO|FROM (default LIFETIME), from? (company-local YYYY-MM-DD, required for FROM)}. Chronological lines {date, kind: INVOICE|PAYMENT|CLIENT_PAYMENT|DEPOSIT|BAD_DEBT, description, chargeCents, creditCents, balanceCents} with openingCents, closingCents (equals the profile's signed balance), closingLabel and totals. Drafts and voided invoices or deposits never count; a deposit share held for a draft invoice is credited when it is issued.",
  },
  'get /clients/{id}/statement/pdf': { description: 'The same statement as a PDF (application/pdf attachment).' },
  'get /client-exports/csv': {
    description:
      "ADMIN. Query {tagIds?} (comma-separated; clients with every tag). The client list as CSV with the client import's headings, one row per service property, archived clients included, client custom fields as columns. At most 10,000 clients (400 beyond). Audited client_export.downloaded.",
  },
  'get /client-exports/vcard': {
    description:
      'ADMIN. Query {tagIds?}. The same clients as vCard 3.0, one card each with name, email, phone, billing and property addresses, tags (CATEGORIES) and notes.',
  },
  'get /clients/{id}/merge-preview': {
    description:
      'Clients DELETE permission. Query {secondaryClientId}. What merging the secondary client into this one moves (counts), the fields it fills, a different email or phone kept as a contact, different internal notes kept as a note, and the client hub links that stop.',
  },
  'post /clients/{id}/merge': {
    description:
      'Clients DELETE permission. Body {secondaryClientId}. Permanently merge the secondary client into this one: its records move here, empty fields are filled, a different email or phone becomes a contact and different internal notes a note, tags and custom fields combine, its client hub links stop, and it is deleted (audited as merged).',
  },
  'post /clients/{id}/statement/email': {
    description:
      "Show pricing and invoice editing. Body {range, from?}. Queues client.statement_requested; at delivery the statement is rendered and attached as a PDF for the client's primary address and account-wide billing contacts. 409 when there is no address.",
  },
  'get /payments': {
    description:
      'OFFICE/ADMIN with Show pricing. Query {search?, kind?: PAYMENT|DEPOSIT, status?: RECORDED|VOIDED, method?, from?, to? (company-local YYYY-MM-DD, inclusive), limit 1-100 (25), offset}. Every invoice payment, each payment for several invoices once (multiInvoice) and every deposit, newest first, with appliedTo invoices; totals {recordedCents, voidedCents} cover all matching rows. Search matches client name, reference, invoice or quote number; wildcards are literal.',
  },
  'post /notes/{id}/export': {
    description:
      "Whoever may open the note's files (office users by their notes level and the record; field users for notes on their jobs). Empty body. The note needs at least 5 files and the ZIP at most 10 MB (400 otherwise). Answers 202 {count, to, outboxId}: a ZIP of the files is queued for the person's own sign-in address (local Mailpit only); files removed before it is sent are left out.",
  },
  'post /jobs/{id}/notes': {
    description:
      "Job editors and assigned field users. Body {body (1-10000 characters), idempotencyKey?, clientAt?}. A note written offline syncs with the key the device gave it (a retry returns the first note; the same key with another note is 409) and shows the time it was written (clientAt, when no more than two minutes ahead and no more than seven days old; otherwise the server time). Never refused for its clock. The audit marks it as recorded offline. Also mentionUserIds? (up to 50) and mentionAdmins?; anyone who cannot read the job's notes makes it 400 with their userIds. Also linked? (boolean); false keeps the note off the job's invoices (by default it shows there), and an offline retry must repeat the same choice.",
  },
  'post /pipeline/stages': {
    description:
      'Pipeline access. Body {section: REQUEST|QUOTE, name (1–40), afterStage (a built-in stage of that section)}. Adds a stage last in that place; at most 25 (409).',
  },
  'patch /pipeline/stages/{id}': {
    description:
      'Pipeline access. Body {name?, afterStage?, position?}: rename or move a custom stage within its section.',
  },
  'delete /pipeline/stages/{id}': {
    description:
      'Pipeline access. Deletes a custom stage; its cards return to their built-in stages. Returns {deleted, returnedCards}.',
  },
  'put /pipeline/requests/{id}/stage': {
    description:
      'Pipeline access. Body {stageId (a custom stage) | null}. Places the open request in a custom stage (or takes it out); a later built-in state wins.',
  },
  'put /pipeline/quotes/{id}/stage': { description: 'Pipeline access. Body {stageId | null}, as for requests.' },
  'get /schedule-settings': {
    description:
      'Any signed-in user. Their own {appointmentLayout: NESTED|STACKED, completedStyle: GRAYED|STRIKETHROUGH, dayOrientation: VERTICAL|HORIZONTAL, showWeekends}; the defaults until saved.',
  },
  'put /schedule-settings': {
    description:
      "Any signed-in user. Body: all four settings. Saves them for that person only; teammates' schedules do not change.",
  },
  'post /jobs/{id}/recurrence/preview': {
    description:
      "Office users with job editing and everyone's schedule. Body: a series pattern {startDate, startTime?, endTime?, repeat, ends} and, for a change, from?. {description, visits, tooMany, first, last, replaces, kept: [{date, reasons}]}, plus from for a recurring job. Saves nothing.",
  },
  'put /jobs/{id}/recurrence': {
    description:
      "Office users with job editing and everyone's schedule. Body: a series pattern, assignedUserIds?, crewIds?, from? (today or later; today by default) and confirmReplace?. Upcoming SCHEDULED visits from that date with nothing recorded are replaced by the new pattern's visits (409 SERIES_REPLACES_VISITS without confirmReplace); visits with records are kept and their dates skipped; a conflict refuses all. A month-end invoicing plan made with the series follows its new last visit (an explicit plan stays); the response adds invoicing.",
  },
  'get /notes/mentionable': {
    description:
      "Query {entityType, entityId}. The teammates who can be mentioned on that record's notes ({id, name, role}): administrators, office users whose notes level reads it and, on a job, the field users assigned to it; not the person asking. Field users may ask about their own jobs only.",
  },
  'get /mentions': {
    description:
      'Any signed-in user. Query {status: ALL|UNREAD}. Their mentions feed, {unread, items} newest first (at most 50): each item has the note, who mentioned them (or @admins), a preview and the record (kind, id, label, client). Deleted notes and notes they can no longer read are left out.',
  },
  'post /mentions/read': {
    description:
      "Any signed-in user. Body {ids (up to 50)} or {all: true}. Marks their own mentions read and returns {read}; other people's mentions are untouched.",
  },
  'get /activity-feed': {
    description:
      "Administrators, and office users who may view clients with clients on their menu (field users 403). {types (the notification types they may see), hidden (types they hide), seenAt, newCount, items} with at most the latest 100 entries they may see, newest first, less their hidden types. Each item has {id, at, type, action, who (null for Open Fieldwork notices), summary, client, amountCents (only with Show pricing), visitAt, href, isNew}. Notes need view-all notes and the note item's area; payments need invoices; profit alerts need job costing; clock-ins need everyone's timesheets.",
  },
  'post /activity-feed/seen': {
    description:
      'Feed users. Body {through: the time of the newest entry they were shown}. Entries up to then are no longer new, so one that arrived after the panel loaded stays new; the marker never moves back or past now. Returns {seenAt}. Not written to the activity log.',
  },
  'get /email-attachments': {
    description:
      'Office users with View on quotes or invoices, or with Client communications on a job they may view. Query {kind: QUOTE|INVOICE|JOB, id}; a job has no PDF (pdfBytes null). What the email can carry: {limitBytes (10 MB for all attachments together), maxFiles (10), pdfBytes (the PDF as rendered now, or null), files: the files of the notes the person sees on the quote or invoice (its own and linked notes), each {id, noteId, fileName, contentType, size, createdAt, sentToClientAt, linked}, canAddFiles}. Office users without notes access get no files. canAddFiles: the person may add a note to the quote or invoice, so the composer can keep a file from the computer on a new note (kept off later work) and attach it.',
  },
  'get /email-templates': {
    description:
      'Office users and administrators. {items} for QUOTE, INVOICE, RECEIPT, QUOTE_APPROVED, STATEMENT, SIGNED_DOCUMENT, BOOKING_CONFIRMED, REQUEST_RECEIVED, CHECKLIST and CHEMICAL_TREATMENT, each {kind, subject, body, custom (false while the built-in template applies), updatedAt, defaults, tokens (the variables of that kind)}.',
  },
  'put /email-templates/{kind}': {
    description:
      "Administrators. Body {subject (one line, 1-200), body (1-5000)} with variables written {{name}} from that kind's tokens only. Saves the company's template for new quote or invoice emails; recorded as email_template.updated.",
  },
  'get /email-reply-to': {
    description:
      'Office users and administrators. {companyEmail, canManage, items: [{itemType REQUESTS|QUOTES|JOBS|INVOICES, target SENDER|COMPANY|USER, userId, userName, choices: [{id, name, email}]}]}. SENDER (no saved row) means replies go to whoever sends each email; choices are the active administrators and office users who edit that type.',
  },
  'put /email-reply-to/{itemType}': {
    description:
      "Administrators. Body {target SENDER|COMPANY|USER, userId (only and always for USER)}. 400 for a person who cannot edit the type, or COMPANY without a company email. QUOTES also sets the earlier quoteReplyUserId. Client emails of the type carry the Reply-To when sent (a deactivated choice returns replies to the sender, then the company email, then the first administrator); the type's staff notices (new requests; quote approvals and change requests; job follow-up feedback as job.follow_up_answered) go to the chosen person, the company email, or every administrator. Recorded as company.email_reply_to_updated.",
  },
  'delete /email-templates/{kind}': {
    description:
      'Administrators. Body {}. Returns to the built-in template; recorded as email_template.reset when a template was saved.',
  },
  'post /chemical-treatments/{id}/email': {
    description:
      "Office users with View on clients and the Client communications switch. Body {recipient (an email address), message? {subject, body} (the message changed for this email; without it the company's CHEMICAL_TREATMENT template is filled when sent)}. Queues the record for the local Mailpit only (chemical_treatment.email_requested; audit chemical_treatment.emailed) and returns {outboxId, delivery: QUEUED}. The email lists the record below the message; a treatment removed before sending is not sent.",
  },
  'get /job-follow-up-settings': {
    description:
      'Office users and administrators. {auto (a follow-up when a job is closed), survey (whether automatic follow-ups ask the question), question, canManage}.',
  },
  'put /job-follow-up-settings': {
    description:
      'Administrators. Body with any of {auto, survey, question (one line, 1-200)}. Recorded as company.job_follow_ups_updated.',
  },
  'get /jobs/{id}/follow-ups': {
    description:
      'Office users who may view the job. {recipients (who would receive one now: the client and contacts covering the property, unless opted out), blocked (why nobody can, or null), survey, question, items: newest first, up to 50: {id, createdAt, automatic, sentBy, survey, question, score, comment, respondedAt, status}}.',
  },
  'post /jobs/{id}/follow-ups': {
    description:
      'Office users who may view the job, with the Client communications switch. Body {survey (boolean), message? {subject, body} (else the JOB_FOLLOW_UP template is filled when sent)}. 409 FOLLOW_UP_NO_RECIPIENT when nobody can receive it. Queues job.follow_up for the local Mailpit only and returns {id, outboxId, recipients, delivery: QUEUED}. With the survey, the email links to /feedback/<token> (only the SHA-256 hash is kept). copyToSender (boolean) blind-copies the person sending it, survey link included; recipients {leaveOut?, others?} leaves people out or adds addresses (a follow-up nobody may receive stays 409). attachmentIds (up to 10) from GET /email-attachments?kind=JOB, within 10 MB together; they become client-facing when queued and are read when it is sent.',
  },
  'get /clients/{id}/communications/{eventId}': {
    description:
      "Client communications switch. One of the client's emails as listed by GET /clients/{id}/communications (which adds hasCopy), with email: {subject, body, sentAt, recipients, copies, attachments: [{fileName, contentType, size}]} as kept when it was sent (link codes removed), or null when there is no copy (sent before migration 091, or not sent yet). 404 for an email that is not this client's.",
  },
  'get /email-recipients': {
    description:
      "Office users who may view the quote, invoice or job (a follow-up also needs Client communications). Query {kind QUOTE|INVOICE|JOB_FOLLOW_UP, id}. {recipients: [{name, email, source PRIMARY|CONTACT}] (who one email would go to now), clientEmails: [{address, type}] (the client's other addresses not among them), maxOthers: 10}.",
  },
  'get /reports/job-follow-ups': {
    description:
      'Office users with the Reports switch. Query {from?, to?} (both or neither; company-local dates of when follow-ups were queued). Only follow-ups that asked the survey question: {from, to, timeZone, columns, truncated, summary {sent, answered, averageScore}, rows newest first: {id, clientId, clientName, jobId, jobNumber, jobTitle, sentAt, sentDate, question, score, comment, respondedAt, respondedDate, automatic, sentBy, status}}.',
  },
  'get /reports/job-follow-ups/csv': {
    description:
      'The same report as CSV (title line, then Client name and every column); a byte-order mark for spreadsheets.',
  },
  'get /public/job-follow-ups/{token}': {
    description:
      'Public (the link is the key). {company, question, answered: {score, comment, respondedAt} | null}. 404 for an unknown link, 410 after 60 days. At most 120 lookups per sender in ten minutes.',
  },
  'post /public/job-follow-ups/{token}': {
    description:
      'Public. Body {score (whole number 0-10), comment? (up to 2000)}. Records the answer once (409 FOLLOW_UP_ANSWERED after); recorded as job.follow_up_answered without an actor. At most 20 answers per sender in ten minutes.',
  },
  'post /email-templates/preview': {
    description:
      "Office users with View on quotes (QUOTE, QUOTE_APPROVED), jobs (SIGNED_DOCUMENT, BOOKING_CONFIRMED, CHECKLIST; a CHECKLIST with documentId follows that form's own access), requests (REQUEST_RECEIVED), clients (CHEMICAL_TREATMENT) or invoices (INVOICE, RECEIPT, STATEMENT). Body {kind, documentId? (QUOTE, INVOICE, CHECKLIST (a checklist instance) and CHEMICAL_TREATMENT only), subject?, body?}. Returns {subject, body} filled for that quote or invoice, or with sample values; with subject and body, previews unsaved text. Changes nothing. Send routes take the result, as edited, as message {subject, body} for that email only.",
  },
  'put /activity-feed/settings': {
    description:
      'Feed users. Body {hidden: notification types, each once}. The types they hide, for themselves only; returns {hidden}. Not written to the activity log.',
  },
  'post /clients/{id}/payments': {
    description:
      "OFFICE/ADMIN with the Payments permission. Body {method: CASH|CHECK|BANK_TRANSFER|CARD|OTHER, reference?, idempotencyKey, allocations: [{invoiceId, amountCents}] (1-50, one per invoice)}. Records one offline payment allocated across the client's ISSUED/PARTIALLY_PAID invoices; each amount must not exceed its invoice balance. Returns {clientPayment, replayed, billing}; a retry with the same key returns the first payment, the same key with other details is 409. Queues one combined receipt to the local test mailbox; nothing is charged.",
  },
  'get /users/{id}/permissions': {
    description:
      'ADMIN only. Effective permissions of a user, the preset name (MANAGER, CREW_LEAD, VIEWER or CUSTOM) for office users, whether they are editable (office users only), the presets and the dependency rules.',
  },
  'put /users/{id}/permissions': {
    description:
      "ADMIN only. Body {preset} or {permissions: {clients, requests, quotes, jobs, invoices: VIEW|EDIT|DELETE, schedule: VIEW_OWN|COMPLETE_OWN|EDIT_OWN|VIEW_ALL|EDIT_ALL|DELETE_ALL, timesheets: TIMERS|OWN|ALL, expenses: NONE|OWN|ALL, showPricing, payments, jobCosting, reports, clientCommunications, filesAndMedia, notes: JOBS|VIEW_ALL|EDIT_ALL|DELETE_ALL, menu: {clients, requests, quotes, jobs, invoices}}} (strict; notes defaults from the record levels and menu to every area when left out). Removing a prerequisite turns dependants off and lists them in turnedOff; newly enabling a permission without its prerequisites is 400. Administrators and field users are 409. Applies on the user's next request.",
  },
  'get /appointment-reminder-settings': {
    description:
      'OFFICE/ADMIN. Visit and assessment reminder schedules: two slots per kind {slot, enabled, daysBefore 0-14, at: APPOINTMENT_TIME|HH:mm, subject, body}, company time zone, template tokens and channel EMAIL. Disabled by default.',
  },
  'patch /appointment-reminder-settings': {
    description:
      'ADMIN only. Body {version, visit:[slot1,slot2], assessment:[slot1,slot2]} (strict, unknown template variables are 400); a stale version is 409. Reminders are created when due from the current settings, so no reconciliation is needed.',
  },
  'get /visits/{id}/reminders': {
    description:
      "OFFICE/ADMIN. A visit's planned reminders (per slot: due local time and state), current recipients (primary address and property contacts that allow appointment reminders), history and the client's portal confirmation.",
  },
  'post /visits/{id}/reminders': {
    description:
      'ADMIN only. Queue a manual reminder now for an upcoming scheduled visit, in addition to automatic ones; optional {subject, body} templates (default: reminder 1). 409 when the visit is not upcoming or nobody accepts reminders.',
  },
  'get /assessments/{id}/reminders': {
    description: "OFFICE/ADMIN. An assessment's planned reminders, recipients and history.",
  },
  'post /assessments/{id}/reminders': {
    description: 'ADMIN only. Queue a manual assessment reminder now (same rules as visits).',
  },
  'get /clients/{id}/billing': {
    output: 'ClientBilling',
    description:
      'OFFICE/ADMIN. Client account balance: open invoice balances, unapplied deposit credit and the net, with every deposit and its applications.',
  },
  'post /clients/{id}/initial-balances': {
    description:
      'OFFICE/ADMIN with the payments permission. Body {amountCents, details?, idempotencyKey}. What the client owed before Open Fieldwork, outstanding on the account until removed. One standing initial balance per client (409 INITIAL_BALANCE_EXISTS); idempotent by key. Returns {initialBalance, billing}.',
  },
  'delete /clients/{id}/initial-balances/{balanceId}': {
    description:
      "OFFICE/ADMIN with the payments permission. Removes the initial balance from the client's account; the record stays (removedAt, removedBy). Removing it again changes nothing. Returns {initialBalance, billing}.",
  },
  'post /clients/{id}/deposits': {
    input: 'DepositInput',
    output: 'Deposit',
    description:
      'OFFICE/ADMIN. Record money received offline as client credit (no card charge). Idempotent by key; a reused key with different details is 409.',
  },
  'post /quotes/{id}/deposits': {
    input: 'DepositInput',
    output: 'Deposit',
    description:
      "OFFICE/ADMIN. Record a deposit for an APPROVED or CONVERTED quote; the quote's deposits never exceed its total. Invoices created from the converted job apply it automatically. A new deposit (not a repeat with the same key) queues deposit.receipt_requested, a receipt to the client from the RECEIPT template (local Mailpit only).",
  },
  'post /deposits/{id}/refunds': {
    input: 'DepositRefundInput',
    output: 'Deposit',
    description:
      "OFFICE/ADMIN with Payments. Record money returned to the client outside Open Fieldwork from the deposit's unapplied credit: at most availableCents (400 beyond it; 409 when nothing is unapplied or the deposit is voided), dated no later than now and not before the deposit was received. Idempotent by key; a reused key with different details is 409. The deposit stays as received; audited as deposit.refunded. A deposit with refunds cannot be voided.",
  },
  'patch /deposits/{id}': {
    input: 'DepositEditInput',
    output: 'Deposit',
    description:
      'OFFICE/ADMIN with Payments. Correct the method, reference (null or blank clears it) or date received of a deposit that is not voided; the version must match (409 otherwise) and rises by one. The amount, client and quote never change. A date received more than a day ahead is 400. Audited as deposit.edited with before and after.',
  },
  'post /deposits/{id}/void': {
    input: 'DepositVoidInput',
    output: 'Deposit',
    description:
      'OFFICE/ADMIN. Void a deposit recorded by mistake (RECORDED_IN_ERROR, DUPLICATE) or returned to the client outside Open Fieldwork; 409 while any of it is applied. Deposits are never deleted.',
  },
  'post /invoices/{id}/deposits': {
    input: 'DepositApplyInput',
    output: 'Document',
    description:
      'OFFICE/ADMIN. Apply part or all of a same-client deposit to an open invoice (DRAFT, ISSUED, PARTIALLY_PAID) up to its balance; paidCents includes it and the status follows. Idempotent by key.',
  },
  'post /invoices/{id}/deposits/{applicationId}/remove': {
    output: 'Document',
    description:
      'OFFICE/ADMIN. Remove an applied deposit (back to client credit) unless the invoice is VOID or BAD_DEBT; the balance reopens. Cancelled reminders are not restored.',
  },
  'post /invoices/{id}/mark-sent': {
    output: 'Document',
    description:
      'OFFICE/ADMIN. Records a DRAFT as sent without queueing any message or reminder episode; repeated calls on a sent invoice return it unchanged. VOID is 409.',
  },
  'post /invoices/{id}/payments': {
    input: 'PaymentInput',
    output: 'PaymentResult',
    description:
      'Record an externally collected payment; does not charge a payment processor. Exact retries return the original payment.',
  },
  'get /products': {
    description:
      'OFFICE/ADMIN. Query {search? (name or description), type?: SERVICE|PRODUCT, status: active (default, used by line-item pickers)|inactive|all, sort: name|type}. Items include markupBps (null without a cost).',
  },
  'post /products': { input: 'ProductInput', description: 'Show pricing required.' },
  'patch /products/{id}': {
    description:
      'Show pricing required. Partial {name, description, type, unitPriceCents, unitCostCents, taxable, active} (strict, at least one). Edits affect new line items only; audit product.updated keeps before/after values.',
  },
  'delete /products/{id}': {
    description:
      'Show pricing required. Body {} (JSON). Removes the item; quotes, jobs and invoices keep their own copies. Audit product.deleted.',
  },
  'post /expenses': { input: 'ExpenseInput' },
  'post /time-entries': { input: 'TimeEntryInput' },
  'post /users': { input: 'UserInput', output: 'User' },
  'get /users': { output: 'User', list: true },
  'get /settings': { output: 'Settings' },
  'patch /settings': { input: 'SettingsInput', output: 'Settings' },
  'patch /users/{id}': {
    input: 'UserPatch',
    output: 'User',
    description:
      'Administrator only. Cannot remove the last active administrator. Role changes and deactivation revoke the affected user sessions. Existing time-entry wage snapshots remain unchanged.',
  },
};
export function addApiContracts(document: OpenAPIObject) {
  document.components ??= {};
  document.components.schemas = { ...document.components.schemas, ...schemas };
  for (const [key, contract] of Object.entries(contracts)) {
    const [method, path] = key.split(' ');
    const operation = document.paths[`/api/v1${path}`]?.[method as 'get' | 'post' | 'patch'];
    if (!operation) continue;
    operation.security = path === '/auth/login' ? [] : [{ cookie: [] }];
    if (contract.input)
      operation.requestBody = {
        required: true,
        content: { 'application/json': { schema: ref(contract.input) } },
      };
    if (contract.output)
      operation.responses[method === 'post' ? '201' : '200'] = {
        description: 'Success',
        content: {
          'application/json': {
            schema: contract.list ? array(contract.output) : ref(contract.output),
          },
        },
      };
    if (contract.description) operation.description = contract.description;
    for (const code of ['400', '401', '403', '404', '409'])
      operation.responses[code] = {
        description: (
          {
            '400': 'Validation failed',
            '401': 'Authentication required',
            '403': 'Permission denied or untrusted origin',
            '404': 'Not found in the accessible company scope',
            '409': 'Workflow conflict or duplicate',
          } as Record<string, string>
        )[code],
        content: { 'application/json': { schema: ref('Error') } },
      };
  }
  const convert = document.paths['/api/v1/requests/{id}/convert']?.post;
  if (convert) {
    convert.requestBody = {
      required: true,
      content: {
        'application/json': {
          schema: object({ target: { type: 'string', enum: ['quote', 'job'] } }, ['target']),
        },
      },
    };
    convert.responses['201'] = {
      description: 'Created document (idempotent on retry)',
      content: { 'application/json': { schema: ref('Document') } },
    };
  }
  const visits = document.paths['/api/v1/visits']?.get;
  if (visits) {
    visits.parameters = [
      { in: 'query', name: 'from', required: false, schema: date },
      { in: 'query', name: 'to', required: false, schema: date },
      { in: 'query', name: 'limit', schema: { type: 'integer', minimum: 1, maximum: 500, default: 500 } },
      { in: 'query', name: 'offset', schema: { type: 'integer', minimum: 0, maximum: 100000, default: 0 } },
    ];
    const response = visits.responses['200'];
    if (response && !('$ref' in response))
      response.headers = {
        'X-Total-Count': { description: 'Matching visit count before pagination', schema: { type: 'integer' } },
        'X-Result-Limit': { schema: { type: 'integer' } },
        'X-Result-Offset': { schema: { type: 'integer' } },
      };
  }
  const clients = document.paths['/api/v1/clients']?.get;
  if (clients) {
    clients.parameters = [
      { in: 'query', name: 'search', schema: str },
      {
        in: 'query',
        name: 'status',
        schema: {
          type: 'string',
          enum: ['active', 'archived', 'all'],
          default: 'active',
        },
      },
      {
        in: 'query',
        name: 'tagIds',
        description: 'Comma-separated tag identifiers',
        schema: str,
      },
      {
        in: 'query',
        name: 'tagMode',
        schema: { type: 'string', enum: ['any', 'all'], default: 'any' },
      },
      { in: 'query', name: 'leadSourceId', schema: str },
      {
        in: 'query',
        name: 'limit',
        schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
      {
        in: 'query',
        name: 'offset',
        schema: { type: 'integer', minimum: 0, maximum: 100000, default: 0 },
      },
    ];
    const response = clients.responses['200'];
    if (response && !('$ref' in response))
      response.headers = {
        'X-Total-Count': {
          description: 'Matching client count before pagination',
          schema: { type: 'integer' },
        },
        'X-Result-Limit': { schema: { type: 'integer' } },
        'X-Result-Offset': { schema: { type: 'integer' } },
      };
  }
  for (const path of ['/api/v1/tags', '/api/v1/lead-sources']) {
    const operation = document.paths[path]?.get;
    if (operation)
      operation.parameters = [
        {
          in: 'query',
          name: 'status',
          schema: {
            type: 'string',
            enum: ['active', 'inactive', 'all'],
            default: 'active',
          },
        },
        { in: 'query', name: 'search', schema: str },
      ];
  }
  const recipients = document.paths['/api/v1/clients/{id}/billing-recipients']?.get;
  if (recipients) {
    recipients.parameters = [
      { in: 'path', name: 'id', required: true, schema: str },
      { in: 'query', name: 'propertyId', schema: str },
    ];
    recipients.responses['200'] = {
      description: 'Eligible deduplicated billing recipients; this read does not deliver a message',
      content: {
        'application/json': {
          schema: object(
            {
              recipients: {
                type: 'array',
                items: object(
                  {
                    name: str,
                    email: { type: 'string', format: 'email' },
                    source: { type: 'string', enum: ['PRIMARY', 'CONTACT'] },
                    contactId: str,
                  },
                  ['name', 'email', 'source'],
                ),
              },
            },
            ['recipients'],
          ),
        },
      },
    };
  }
  return document;
}

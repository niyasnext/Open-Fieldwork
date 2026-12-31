import 'reflect-metadata';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import PDFDocument from 'pdfkit';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Actor } from '../common/access';
import { PrismaService } from '../common/prisma';
import { PublicDocument } from './document-model';
import { DocumentsService } from './documents.service';
import {
  assertDocumentTextSupported,
  mailingAddress,
  paymentStubWanted,
  renderDocumentPdf,
  UnsupportedDocumentTextError,
} from './pdf-renderer';

const actor: Actor = {
  id: 'staff-a',
  companyId: 'company-a',
  role: 'ADMIN',
  name: 'Staff',
  email: 'staff@example.test',
  hourlyCostCents: 0,
};
const fixture = (): PublicDocument => ({
  kind: 'quote',
  number: 17,
  status: 'DRAFT',
  createdAt: new Date('2026-10-15T08:00:00Z'),
  dueAt: new Date('2026-10-29T08:00:00Z'),
  generatedAt: new Date('2026-10-15T08:00:00Z'),
  company: {
    name: 'Greenway Services',
    email: 'office@example.test',
    phone: null,
    address: '12 Garden Road',
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
  },
  client: {
    name: 'Zoë García / कविता / தமிழ்',
    email: 'client@example.test',
    phone: null,
    billingAddress: '26 Park Street',
  },
  property: { name: 'Home', address: '26 Park Street', city: 'Chennai', postalCode: '600001' },
  lineItems: [{ name: 'Garden maintenance', quantity: '1.5', unitPriceCents: 10000, taxable: true, totalCents: 15000 }],
  subtotalCents: 15000,
  discountCents: 5000,
  taxBps: 1800,
  taxCents: 1800,
  totalCents: 11800,
});

/** The text a PDF prints, one string per printed row, from top to bottom of each page. */
async function printedRows(t: TestContext, data: PublicDocument) {
  const print = t.mock.method(PDFDocument.prototype, 'text');
  await renderDocumentPdf(data);
  const rows: { y: number; text: string }[] = [];
  for (const { arguments: call } of print.mock.calls as unknown as { arguments: [string, number, number] }[]) {
    const [text, , y] = call;
    if (rows.at(-1)?.y === y) rows.at(-1)!.text += ` ${text}`;
    else rows.push({ y, text });
  }
  print.mock.restore();
  return rows.map((row) => row.text);
}

test('embedded document fonts accept supported Unicode and reject unsupported glyphs explicitly', () => {
  assert.doesNotThrow(() => assertDocumentTextSupported('Zoë García Łódź Ελληνικά Москва कविता தமிழ்'));
  assert.throws(() => assertDocumentTextSupported('Customer 😀'), UnsupportedDocumentTextError);
});

test('renderer creates a one-page quote and paginates long invoices without blank footer pages', async () => {
  const data = fixture();
  const quote = await renderDocumentPdf(data);
  assert.equal(quote.subarray(0, 5).toString(), '%PDF-');
  assert.equal((quote.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  const invoice = await renderDocumentPdf({
    ...data,
    kind: 'invoice',
    status: 'PARTIALLY_PAID',
    paidCents: 1000,
    lineItems: Array.from({ length: 75 }, (_, i) => ({
      ...data.lineItems[0],
      name: `Service ${i + 1} - Grounds maintenance and seasonal planting with irrigation inspection`,
      serviceDate: new Date('2026-10-01T08:00:00Z'),
    })),
    payments: [{ amountCents: 1000, method: 'BANK_TRANSFER', createdAt: data.createdAt }],
  });
  const pages = (invoice.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  assert.ok(pages >= 5 && pages <= 12, `Expected bounded multi-page output, received ${pages}`);
  assert.ok(invoice.subarray(-16).toString().includes('%%EOF'));
});

test('optional quote items render on one page with their included or not-included marking', async () => {
  const data = fixture();
  const lineItems = [
    data.lineItems[0],
    {
      name: 'Pressure wash',
      quantity: '1',
      unitPriceCents: 4000,
      taxable: true,
      totalCents: 4000,
      optional: true,
      selected: true,
    },
    {
      name: 'Hedge shaping',
      quantity: '2',
      unitPriceCents: 2500,
      taxable: false,
      totalCents: 5000,
      optional: true,
      selected: false,
    },
  ];
  const marked = await renderDocumentPdf({
    ...data,
    lineItems,
    subtotalCents: 19000,
    taxCents: 2520,
    totalCents: 16520,
  });
  const unmarked = await renderDocumentPdf({
    ...data,
    lineItems: lineItems.map(({ optional: _optional, selected: _selected, ...line }) => line),
    subtotalCents: 19000,
    taxCents: 2520,
    totalCents: 16520,
  });
  assert.equal((marked.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  assert.ok(marked.length > unmarked.length, 'labels and the not-included note add content');
});

test('Discount line items print with negative amounts; a line whose total has the wrong sign is refused', async () => {
  const data = fixture();
  const lineItems = [
    ...data.lineItems,
    { name: 'Loyalty discount', quantity: '1', unitPriceCents: -3000, taxable: true, totalCents: -3000 },
  ];
  const pdf = await renderDocumentPdf({
    ...data,
    lineItems,
    subtotalCents: 12000,
    discountCents: 0,
    taxCents: 2160,
    totalCents: 14160,
  });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(
    () =>
      renderDocumentPdf({
        ...data,
        lineItems: [
          ...data.lineItems,
          { name: 'Wrong sign', quantity: '1', unitPriceCents: -3000, taxable: true, totalCents: 3000 },
        ],
      }),
    /invalid monetary amounts/,
  );
  await assert.rejects(
    () => renderDocumentPdf({ ...data, totalCents: -1 }),
    /invalid monetary amounts/,
    'document totals stay non-negative',
  );
});

test('A branded PDF prints the logo at each size and keeps one page; without a logo the company name heads it', async () => {
  const data = fixture();
  // A 1×1 PNG: enough for pdfkit to embed an image.
  const logo = {
    bytes: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
    contentType: 'image/png',
  };
  const brand = (overrides = {}) => ({
    logo,
    logoSize: 'MEDIUM' as const,
    headerColor: '#2F6B4F',
    showCompanyPhone: true,
    showCompanyEmail: true,
    showWebsite: true,
    showClientPhone: true,
    ...overrides,
  });
  const plain = await renderDocumentPdf(data);
  for (const logoSize of ['SMALL', 'MEDIUM', 'LARGE'] as const) {
    const pdf = await renderDocumentPdf({ ...data, brand: brand({ logoSize }) });
    assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1, logoSize);
    assert.match(pdf.toString('latin1'), /\/Subtype \/Image/, `${logoSize}: the logo is embedded`);
  }
  assert.doesNotMatch(plain.toString('latin1'), /\/Subtype \/Image/, 'no logo without branding');
  const named = await renderDocumentPdf({
    ...data,
    brand: brand({ logo: null, headerColor: '#F2B705', showCompanyEmail: false, showClientPhone: false }),
  });
  assert.equal(named.subarray(0, 5).toString(), '%PDF-');
  assert.doesNotMatch(named.toString('latin1'), /\/Subtype \/Image/);
});

test('quotes show their required deposit and invoices separate applied deposits from payments', async () => {
  const data = fixture();
  const quote = await renderDocumentPdf({ ...data, depositCents: 2950 });
  assert.equal((quote.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  assert.ok(quote.length > (await renderDocumentPdf(data)).length, 'the required deposit adds a row');
  const invoice = await renderDocumentPdf({
    ...data,
    kind: 'invoice',
    status: 'PARTIALLY_PAID',
    paidCents: 5000,
    depositCents: 3000,
  });
  assert.equal(invoice.subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(
    () => renderDocumentPdf({ ...data, kind: 'invoice', status: 'ISSUED', paidCents: 1000, depositCents: 3000 }),
    /invalid monetary amounts/,
    'deposits are part of the paid amount',
  );
});

test('invalid financial data and unsupported document text fail without returning a PDF', async () => {
  await assert.rejects(() => renderDocumentPdf({ ...fixture(), totalCents: Number.NaN }), /invalid monetary/);
  const data = fixture();
  data.client.name = 'Unsupported 😀';
  await assert.rejects(() => renderDocumentPdf(data), UnsupportedDocumentTextError);
});

test('PDF access rejects field users before fetching and scopes every document to the company', async () => {
  const queries: unknown[] = [];
  const db = {
    quote: {
      findFirst: async (query: unknown) => {
        queries.push(query);
        return null;
      },
    },
    invoice: {
      findFirst: async (query: unknown) => {
        queries.push(query);
        return null;
      },
    },
  };
  const service = new DocumentsService(db as unknown as PrismaService);
  await assert.rejects(() => service.model({ ...actor, role: 'FIELD' }, 'quote', 'document-b'), ForbiddenException);
  assert.equal(queries.length, 0);
  for (const kind of ['quote', 'invoice'] as const)
    await assert.rejects(() => service.model(actor, kind, 'document-b'), NotFoundException);
  for (const query of queries as { where: object; select: object }[]) {
    assert.deepEqual(query.where, { id: 'document-b', companyId: 'company-a' });
    // A payment schedule's installment descriptions are printed for the client; nothing else is selected.
    const { installments, ...documentSelect } = query.select as { installments?: unknown };
    if (installments)
      assert.deepEqual(installments, {
        select: { position: true, description: true, kind: true, value: true },
        orderBy: { position: 'asc' },
      });
    const selected = JSON.stringify(documentSelect);
    for (const privateField of [
      'title',
      'description',
      'unitCostCents',
      'notes',
      'accessNotes',
      'reference',
      'hourlyCostCents',
    ])
      assert.equal(selected.includes(`"${privateField}"`), false, privateField);
  }
});

test('PDF model preserves stored totals and historical line values without recalculation', async () => {
  const data = fixture();
  const db = {
    quote: {
      findFirst: async () => ({
        ...data,
        sentAt: null,
        approvedAt: null,
        lineItems: data.lineItems.map((item) => ({ ...item, quantity: { toString: () => '1.5' } })),
      }),
    },
    customField: { findMany: async () => [] },
  };
  const actual = await new DocumentsService(db as unknown as PrismaService).model(actor, 'quote', 'quote-a');
  assert.equal(actual.totalCents, data.totalCents);
  assert.equal(actual.lineItems[0].quantity, '1.5');
  assert.equal(actual.lineItems[0].unitPriceCents, 10000);
});

test('The totals leave out a discount of zero, and refunds complete the payment history', async (t) => {
  const quote = await printedRows(t, fixture());
  assert.ok(quote.includes('Discount -INR 50.00'));
  const plain = await printedRows(t, { ...fixture(), discountCents: 0, taxCents: 2700, totalCents: 17700 });
  assert.ok(plain.includes('Subtotal INR 150.00'));
  assert.deepEqual(
    plain.filter((row) => row.startsWith('Discount')),
    [],
  );
  // Received 80.00 and 20.00, returned 30.00: the payments add up to the 70.00 in the totals.
  const invoice = await printedRows(t, {
    ...fixture(),
    kind: 'invoice',
    status: 'PARTIALLY_PAID',
    paidCents: 7000,
    payments: [
      {
        amountCents: 8000,
        method: 'BANK_TRANSFER',
        createdAt: new Date('2026-10-16T08:00:00Z'),
        refunds: [{ amountCents: 3000, method: 'CASH', refundedAt: new Date('2026-10-20T08:00:00Z') }],
      },
      { amountCents: 2000, method: 'CHECK', createdAt: new Date('2026-10-18T08:00:00Z'), refunds: [] },
    ],
  });
  assert.ok(invoice.includes('Recorded payments INR 70.00'));
  const history = invoice.indexOf('PAYMENT HISTORY');
  assert.deepEqual(invoice.slice(history + 1, history + 4), [
    '16 Oct 2026 bank transfer INR 80.00',
    '18 Oct 2026 check INR 20.00',
    '20 Oct 2026 refund (cash) -INR 30.00',
  ]);
});

test('a quote client view leaves hidden columns and totals out and prints its message and disclaimer', async () => {
  const data = fixture();
  const full = await renderDocumentPdf(data);
  const shown = await renderDocumentPdf({
    ...data,
    clientView: { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: true },
  });
  assert.equal(shown.length, full.length, 'an all-shown client view matches the default layout');
  const hidden = await renderDocumentPdf({
    ...data,
    clientView: { showQuantities: false, showUnitPrices: false, showLineTotals: false, showTotals: false },
  });
  assert.ok(hidden.length < full.length, 'hidden quantities, prices and totals remove content');
  const deposit = await renderDocumentPdf({
    ...data,
    depositCents: 2950,
    clientView: { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: false },
  });
  assert.ok(
    deposit.length >
      (
        await renderDocumentPdf({
          ...data,
          clientView: { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: false },
        })
      ).length,
    'a required deposit is still stated without totals',
  );
  const notes = await renderDocumentPdf({
    ...data,
    clientMessage: 'Thank you for choosing Greenway.\nWe look forward to the work.',
    disclaimer: 'Prices are valid for 30 days. Zoë García — कविता.',
  });
  assert.equal((notes.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  assert.ok(notes.length > full.length, 'the message and disclaimer add content');
  const long = await renderDocumentPdf({
    ...data,
    disclaimer: Array.from(
      { length: 60 },
      (_, i) =>
        `Clause ${i + 1}: work is scheduled in good weather and materials remain the company's property until paid.`,
    ).join('\n'),
  });
  const pages = (long.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  assert.ok(pages >= 2 && pages <= 4, `a long disclaimer continues on later pages (${pages})`);
});

test('client-facing custom fields print in a Details section; a document without them is unchanged', async () => {
  const data = fixture();
  const plain = await renderDocumentPdf(data);
  assert.equal((await renderDocumentPdf({ ...data, customFields: [] })).length, plain.length);
  const detailed = await renderDocumentPdf({
    ...data,
    customFields: [
      { name: 'Permit needed', value: 'Yes' },
      { name: 'Lawn area', value: '30 × 12.5' },
      {
        name: 'Access notes for the crew and the client',
        value: Array.from({ length: 12 }, () => 'Use the side lane gate.').join(' '),
      },
    ],
  });
  assert.ok(detailed.length > plain.length, 'the details add content');
  assert.equal((detailed.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  await assert.rejects(
    () => renderDocumentPdf({ ...data, customFields: [{ name: 'Gate', value: '\u{1F600}' }] }),
    UnsupportedDocumentTextError,
  );
});

test('The document model carries only client-facing fields that have a value or a default', async () => {
  const data = fixture(),
    queries: unknown[] = [];
  const field = (
    id: string,
    target: string,
    name: string,
    valueType: string,
    defaultValue: unknown = null,
    transferable = false,
  ) => ({ id, target, name, valueType, defaultValue, transferable });
  const db = {
    quote: { findFirst: async () => ({ ...data, sentAt: null, approvedAt: null, lineItems: [] }) },
    customField: {
      findMany: async (query: unknown) => {
        queries.push(query);
        return [
          field('f1', 'QUOTE', 'Permit needed', 'BOOLEAN'),
          field('f2', 'PROPERTY', 'Gate code', 'TEXT', null, true),
          field('f3', 'QUOTE', 'Terms', 'TEXT', 'Standard'),
          field('f4', 'QUOTE', 'Crew', 'NUMBER'),
          field('f5', 'INVOICE', 'PO', 'TEXT', 'none'),
        ];
      },
    },
    customFieldValue: {
      findMany: async (query: unknown) => {
        queries.push(query);
        return [
          { entityId: 'quote-a', fieldId: 'f1', value: true },
          { entityId: 'quote-a', fieldId: 'f2', value: '4417#' },
        ];
      },
    },
  };
  const model = await new DocumentsService(db as unknown as PrismaService).model(actor, 'quote', 'quote-a');
  assert.deepEqual(model.customFields, [
    { name: 'Permit needed', value: 'Yes' },
    { name: 'Terms', value: 'Standard' },
  ]);
  assert.deepEqual((queries[0] as { where: object }).where, {
    companyId: 'company-a',
    clientFacing: true,
    archivedAt: null,
  });
  assert.deepEqual((queries[1] as { where: { entityType: string; entityId: unknown } }).where.entityType, 'QUOTE');
});

test('A progress invoice prints item totals, the share due and the payment schedule on one page', async () => {
  const data = { ...fixture(), kind: 'invoice' as const, status: 'ISSUED' };
  const lineItems = [{ ...data.lineItems[0], dueCents: 4500 }];
  const progress = {
    position: 1,
    count: 3,
    description: 'Deposit',
    jobNumber: 42,
    jobTotalCents: 35400,
    schedule: [
      {
        position: 1,
        description: 'Deposit',
        percentBps: 3000,
        totalCents: 10620,
        status: 'AWAITING_PAYMENT' as const,
        current: true,
      },
      {
        position: 2,
        description: 'Progress payment',
        percentBps: 4000,
        totalCents: 14160,
        status: 'UPCOMING' as const,
        current: false,
      },
      {
        position: 3,
        description: 'Final payment',
        percentBps: 3000,
        totalCents: 10620,
        status: 'UPCOMING' as const,
        current: false,
      },
    ],
  };
  const plain = await renderDocumentPdf({ ...data, lineItems });
  const pdf = await renderDocumentPdf({
    ...data,
    lineItems,
    subtotalCents: 4500,
    discountCents: 1500,
    taxCents: 540,
    totalCents: 3540,
    progress,
  });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > plain.length, 'the schedule adds content');
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  // A due share follows its line's sign and never exceeds the item total.
  for (const dueCents of [15001, -1])
    await assert.rejects(
      () => renderDocumentPdf({ ...data, lineItems: [{ ...lineItems[0], dueCents }], progress }),
      /invalid monetary amounts/,
      String(dueCents),
    );
});

test('Long installment descriptions wrap in the payment schedule instead of failing', async () => {
  const data = {
    ...fixture(),
    kind: 'invoice' as const,
    status: 'ISSUED',
    lineItems: [{ ...fixture().lineItems[0], dueCents: 15000 }],
  };
  const description = Array.from({ length: 12 }, () => 'Framing and roofing stage')
    .join(' ')
    .slice(0, 200);
  const progress = {
    position: 1,
    count: 2,
    description,
    jobNumber: 7,
    jobTotalCents: 23600,
    schedule: [
      { position: 1, description, percentBps: 5000, totalCents: 11800, status: 'PAID' as const, current: true },
      {
        position: 2,
        description: 'Final payment',
        percentBps: 5000,
        totalCents: 11800,
        status: 'UPCOMING' as const,
        current: false,
      },
    ],
  };
  const pdf = await renderDocumentPdf({ ...data, progress });
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
});

test('A quote prints its payment schedule with the deposit marked, on one page', async () => {
  const data = fixture();
  const plain = await renderDocumentPdf(data);
  const paymentSchedule = {
    scheduled: true,
    kind: 'PERCENT',
    firstIsDeposit: true,
    quoteTotalCents: 11800,
    problems: [],
    installments: [
      {
        position: 1,
        description: 'Deposit',
        kind: 'PERCENT',
        value: 2500,
        amountCents: 2950,
        deposit: true,
        last: false,
      },
      {
        position: 2,
        description: 'Final payment',
        kind: 'PERCENT',
        value: 7500,
        amountCents: 8850,
        deposit: false,
        last: true,
      },
    ],
  };
  const pdf = await renderDocumentPdf({ ...data, paymentSchedule });
  assert.ok(pdf.length > plain.length, 'the schedule adds content');
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  assert.equal(
    (await renderDocumentPdf({ ...data, paymentSchedule: { ...paymentSchedule, scheduled: false, installments: [] } }))
      .length,
    plain.length,
    'no schedule, no section',
  );
});

test('A job PDF reads as a job, and a signed one adds the client signature on the same page', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const job = { ...fixture(), kind: 'job' as const, status: 'ACTIVE' };
  const plain = await renderDocumentPdf(job);
  assert.equal(plain.subarray(0, 5).toString(), '%PDF-');
  assert.match(plain.toString('latin1'), /\(Job #17\)/, 'the document title names the job');
  const signed = await renderDocumentPdf({
    ...job,
    signature: { signerName: 'Zoë García', signedAt: new Date('2026-10-16T09:30:00Z'), image: png },
  });
  assert.ok(signed.length > plain.length, 'the signature block adds content');
  assert.equal((signed.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  await assert.rejects(() =>
    renderDocumentPdf({
      ...job,
      signature: { signerName: 'X', signedAt: new Date(), image: Buffer.from('not an image') },
    }),
  );
});

test('Estimate wording, signature lines, the late stamp, account balance and paid date render on one page', async () => {
  const brand = {
    logo: null,
    logoSize: 'MEDIUM' as const,
    headerColor: '#17372E',
    showCompanyPhone: true,
    showCompanyEmail: true,
    showWebsite: true,
    showClientPhone: true,
    quoteAsEstimate: true,
    quoteDepositText: 'A deposit secures your place in our schedule.',
    jobSignatureLine: true,
    invoicePaidDate: true,
  };
  const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  const estimate = await renderDocumentPdf({
    ...fixture(),
    brand,
    depositCents: 2000,
    clientView: {
      showQuantities: true,
      showUnitPrices: true,
      showLineTotals: true,
      showTotals: true,
      showSignatureLine: true,
    },
  });
  assert.equal(estimate.toString('latin1').includes('Estimate #17'), true, 'the PDF title names an estimate');
  assert.equal(pages(estimate), 1);
  const plainQuote = await renderDocumentPdf({ ...fixture(), brand: { ...brand, quoteAsEstimate: false } });
  assert.equal(plainQuote.toString('latin1').includes('Quote #17'), true);
  const overdue = await renderDocumentPdf({
    ...fixture(),
    kind: 'invoice',
    status: 'ISSUED',
    paidCents: 0,
    brand,
    overdue: true,
    accountBalanceCents: 25800,
    clientView: {
      showQuantities: false,
      showUnitPrices: false,
      showLineTotals: true,
      showTotals: true,
      showLateStamp: true,
      showAccountBalance: true,
    },
  });
  assert.equal(pages(overdue), 1);
  const paid = await renderDocumentPdf({
    ...fixture(),
    kind: 'invoice',
    status: 'PAID',
    paidCents: 11800,
    brand,
    paidAt: new Date('2026-10-16T08:00:00Z'),
    payments: [{ amountCents: 11800, method: 'CASH', createdAt: new Date('2026-10-16T08:00:00Z') }],
  });
  assert.equal(pages(paid), 1);
  const job = await renderDocumentPdf({ ...fixture(), kind: 'job', status: 'ACTIVE', dueAt: null, brand });
  assert.equal(pages(job), 1);
});

test('Style: the envelope window takes the billing address, else the service property; stubs only on invoices with a balance', () => {
  const property = { address: '26 Park Street', city: 'Chennai', postalCode: '600001' };
  assert.equal(mailingAddress({ billingAddress: '  PO Box 9\nChennai  ' }, property), 'PO Box 9\nChennai');
  assert.equal(mailingAddress({ billingAddress: ' ' }, property), '26 Park Street\nChennai 600001');
  assert.equal(mailingAddress({ billingAddress: null }, { address: 'Plot 4', city: null, postalCode: null }), 'Plot 4');
  assert.equal(mailingAddress({ billingAddress: null }, null), null);
  const invoice = {
    kind: 'invoice',
    status: 'AWAITING_PAYMENT',
    totalCents: 11800,
    paidCents: 1000,
    brand: { paymentStub: true },
  };
  assert.equal(paymentStubWanted(invoice), true);
  assert.deepEqual(
    ['DRAFT', 'VOID', 'CLOSED', 'PAID', 'PARTIALLY_PAID', 'PAST_DUE'].map((status) =>
      paymentStubWanted({ ...invoice, status }),
    ),
    [false, false, false, false, true, true],
  );
  assert.deepEqual(
    [
      paymentStubWanted({ ...invoice, paidCents: 11800 }),
      paymentStubWanted({ ...invoice, brand: { paymentStub: false } }),
      paymentStubWanted({ ...invoice, brand: undefined }),
      paymentStubWanted({ ...invoice, kind: 'quote' }),
    ],
    [false, false, false, false],
  );
});

test('Style: every header layout and style renders a quote with client custom fields on one page; the stub fits or takes its own last page', async () => {
  const logo = {
    bytes: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
    contentType: 'image/png',
  };
  const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  const base = {
    logoSize: 'MEDIUM' as const,
    headerColor: '#2F6B4F',
    showCompanyPhone: true,
    showCompanyEmail: true,
    showWebsite: true,
    showClientPhone: true,
    showClientCustomFields: true,
  };
  const clientFields = [
    { name: 'Gate code', value: '2468' },
    { name: 'Pets', value: 'Yes' },
  ];
  for (const headerLayout of ['BASIC', 'COMPACT', 'ENVELOPE_SINGLE', 'ENVELOPE_DUAL'] as const)
    for (const headerStyle of ['CLEAN', 'MODERN'] as const)
      for (const withLogo of [true, false]) {
        const brand = {
          ...base,
          logo: withLogo ? logo : null,
          headerLayout,
          headerStyle,
          footerSize: 'LARGE' as const,
        };
        const label = `${headerLayout} ${headerStyle} ${withLogo ? 'logo' : 'name'}`;
        assert.equal(
          pages(
            await renderDocumentPdf({
              ...fixture(),
              brand,
              clientFields,
              disclaimer: 'Payment is due within 14 days.',
            }),
          ),
          1,
          label,
        );
        // With the stub, content that reaches the stub area moves the stub to a last page of its own.
        assert.ok(
          [1, 2].includes(
            pages(
              await renderDocumentPdf({
                ...fixture(),
                kind: 'invoice',
                status: 'AWAITING_PAYMENT',
                paidCents: 0,
                brand: { ...brand, paymentStub: true },
                clientFields,
                disclaimer: 'Payment is due within 14 days.',
              }),
            ),
          ),
          label,
        );
      }
  const short = { ...fixture(), kind: 'invoice' as const, status: 'AWAITING_PAYMENT', paidCents: 0 };
  assert.equal(
    pages(
      await renderDocumentPdf({ ...short, brand: { ...base, logo: null, headerLayout: 'COMPACT', paymentStub: true } }),
    ),
    1,
    'Compact fits a short invoice and its stub on one page',
  );
  assert.equal(
    pages(
      await renderDocumentPdf({ ...short, brand: { ...base, logo: null, headerLayout: 'BASIC', paymentStub: true } }),
    ),
    2,
    'Basic moves the stub to a page of its own',
  );
  assert.equal(
    pages(
      await renderDocumentPdf({ ...short, brand: { ...base, logo: null, headerLayout: 'BASIC', paymentStub: false } }),
    ),
    1,
  );
  // A two-page invoice: the stub takes the bottom of the last page.
  const lineItems = Array.from({ length: 16 }, (_, index) => ({
    name: `Service visit ${index + 1}`,
    quantity: '1',
    unitPriceCents: 1000,
    taxable: false,
    totalCents: 1000,
  }));
  const long = {
    ...fixture(),
    kind: 'invoice' as const,
    status: 'AWAITING_PAYMENT',
    paidCents: 0,
    lineItems,
    subtotalCents: 16000,
    discountCents: 0,
    taxBps: 0,
    taxCents: 0,
    totalCents: 16000,
  };
  const without = await renderDocumentPdf({ ...long, brand: { ...base, logo: null, paymentStub: false } });
  const withStub = await renderDocumentPdf({ ...long, brand: { ...base, logo: null, paymentStub: true } });
  assert.equal(pages(without), 2);
  assert.equal(pages(withStub), 2, 'the stub takes the bottom of the last page when the content leaves room');
  assert.ok(withStub.length > without.length);
  const paid = await renderDocumentPdf({
    ...long,
    status: 'PAID',
    paidCents: 16000,
    brand: { ...base, logo: null, paymentStub: true },
  });
  assert.equal(pages(paid), 2, 'a paid invoice has no stub');
});

test('Style: client custom fields are read for the header only when the company shows them', async () => {
  const calls: string[] = [];
  const db = {
    quote: { findFirst: async () => ({ clientId: 'client-a' }) },
    job: { findFirst: async () => ({ clientId: 'client-a' }) },
    invoice: { findFirst: async () => ({ clientId: 'client-a' }) },
    customField: {
      findMany: async () => {
        calls.push('fields');
        return [
          { id: 'f1', name: 'Gate code', valueType: 'TEXT', defaultValue: null },
          { id: 'f2', name: 'Pets', valueType: 'BOOLEAN', defaultValue: false },
          { id: 'f3', name: 'Notes', valueType: 'TEXT', defaultValue: null },
        ];
      },
    },
    customFieldValue: { findMany: async () => [{ fieldId: 'f1', value: '2468' }] },
  };
  const brand = (showClientCustomFields: boolean) => ({
    documentBrand: async () => ({
      logo: null,
      logoSize: 'MEDIUM',
      headerColor: '#17372E',
      showCompanyPhone: true,
      showCompanyEmail: true,
      showWebsite: true,
      showClientPhone: true,
      showClientCustomFields,
    }),
  });
  const off = await new DocumentsService(db as unknown as PrismaService, brand(false) as never).presentation(
    'company-a',
    'quote',
    'q1',
  );
  assert.equal('clientFields' in off, false);
  assert.deepEqual(calls, [], 'no field lookup when the company does not show them');
  const on = await new DocumentsService(db as unknown as PrismaService, brand(true) as never).presentation(
    'company-a',
    'invoice',
    'i1',
  );
  assert.deepEqual(
    on.clientFields,
    [
      { name: 'Gate code', value: '2468' },
      { name: 'Pets', value: 'No' },
    ],
    'a value or a default; a field with neither is left out',
  );
});

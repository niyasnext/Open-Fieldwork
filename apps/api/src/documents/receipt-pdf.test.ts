import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import PDFDocument from 'pdfkit';
import type { ClientStatement } from '../finance/statements';
import { loadPaymentReceipt, methodLabels, renderReceiptPdf, type PaymentReceipt } from './receipt-pdf';
import { renderStatementPdf } from './statement-pdf';

const receipt = (patch: Partial<PaymentReceipt> = {}): PaymentReceipt => ({
  company: {
    name: 'Synthetic Gardens',
    email: 'office@example.invalid',
    phone: '+91 90000 00000',
    address: '12 Lake Road, Pune',
    website: null,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    dateFormat: null,
    taxRegistration: 'GSTIN 27AAAAA0000A1Z5',
  },
  client: { name: 'Asha Rao', billingAddress: '4 Hill View, Pune', email: 'asha@example.invalid', phone: null },
  payment: {
    id: 'p1',
    receivedAt: new Date('2026-10-18T05:30:00Z'),
    amountCents: 125050,
    method: 'BANK_TRANSFER',
    reference: 'UTR 1234',
  },
  invoice: {
    number: 42,
    totalCents: 250000,
    paidCents: 125050,
    balanceCents: 124950,
    issuedAt: new Date('2026-10-01T05:30:00Z'),
    closedAs: null,
  },
  received: null,
  refunds: [],
  generatedAt: new Date('2026-10-18T06:00:00Z'),
  ...patch,
});

test('A printable receipt for a payment, with refunds and a payment for several invoices', async () => {
  const plain = await renderReceiptPdf(receipt());
  assert.equal(plain.subarray(0, 5).toString(), '%PDF-');
  assert.ok(plain.length > 3000, 'embedded fonts');
  const detailed = await renderReceiptPdf(
    receipt({
      received: { amountCents: 300000, invoices: [42, 43] },
      refunds: [{ refundedAt: new Date('2026-10-19T05:30:00Z'), amountCents: 5000 }],
      invoice: { number: 42, totalCents: 250000, paidCents: 250000, balanceCents: 0, issuedAt: null, closedAs: null },
    }),
  );
  assert.equal(detailed.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(
    [methodLabels.CASH, methodLabels.BANK_TRANSFER, methodLabels.OTHER],
    ['Cash', 'Bank transfer', 'Other'],
  );
});

/** Every piece of text a PDF prints, with where it starts and ends across the page. */
async function printed(t: TestContext, render: () => Promise<Buffer>) {
  const pieces: { text: string; left: number; right: number; y: number }[] = [];
  const write = PDFDocument.prototype.text;
  const spy = t.mock.method(PDFDocument.prototype, 'text', function (this: PDFKit.PDFDocument, ...args: unknown[]) {
    const [text, left, y] = args as [string, number, number];
    pieces.push({ text, left, right: left + this.widthOfString(text), y });
    return Reflect.apply(write, this, args);
  });
  await render();
  spy.mock.restore();
  return pieces;
}

test('Only an open invoice still has a balance on its receipt', async () => {
  const load = async (status: string) => {
    const { company, client, payment, invoice } = receipt();
    const row = { ...payment, createdAt: payment.receivedAt, clientPayment: null, refunds: [], company };
    const tx = { payment: { findFirst: async () => ({ ...row, invoice: { ...invoice, status, client } }) } };
    const { balanceCents, closedAs } = (await loadPaymentReceipt(tx as never, 'company-a', payment.id)).invoice;
    return [balanceCents, closedAs];
  };
  assert.deepEqual(await load('PARTIALLY_PAID'), [124950, null]);
  assert.deepEqual(await load('BAD_DEBT'), [0, 'Closed'], 'the write-off is not named');
  assert.deepEqual(await load('VOID'), [0, 'Void']);
});

test('A receipt for a closed or void invoice shows no balance and does not call it paid', async (t) => {
  const texts = async (closedAs: 'Void' | 'Closed' | null) => {
    const { invoice } = receipt();
    const pieces = await printed(t, () =>
      renderReceiptPdf(
        receipt({ invoice: { ...invoice, balanceCents: closedAs ? 0 : invoice.balanceCents, closedAs } }),
      ),
    );
    return pieces.map((piece) => piece.text);
  };
  assert.ok((await texts(null)).includes('INR 1,249.50 still due'));
  for (const closedAs of ['Closed', 'Void'] as const) {
    const closed = await texts(closedAs);
    assert.ok(closed.includes(closedAs));
    assert.equal(closed[closed.indexOf('Balance due') + 1], 'INR 0.00');
    assert.ok(!closed.some((text) => /Paid in full|still due/.test(text)));
  }
});

test('Long names and references stay on the page and clear of the title, on receipts and statements', async (t) => {
  const { company, client, payment, generatedAt } = receipt();
  const long = { ...company, name: 'Synthetic Gardens and Grounds Maintenance '.repeat(4).trim() };
  const pieces = await printed(t, () =>
    renderReceiptPdf(receipt({ company: long, payment: { ...payment, reference: 'R'.repeat(300) } })),
  );
  const statement = {
    company: long,
    client: { ...client, name: 'W'.repeat(200) },
    range: 'LIFETIME',
    order: 'OLDEST_FIRST',
    periodStart: null,
    openingCents: 0,
    closingCents: 0,
    closingLabel: 'Nothing owed',
    totals: { chargeCents: 0, creditCents: 0 },
    lines: [],
    generatedAt,
  } as unknown as ClientStatement;
  for (const [title, page] of [
    ['Receipt', pieces],
    ['Statement', await printed(t, () => renderStatementPdf(statement))],
  ] as const) {
    assert.deepEqual(
      page.filter((piece) => piece.right > 552).map((piece) => piece.text),
      [],
    );
    const heading = page.find((piece) => piece.y === 34)!;
    assert.ok(heading.right <= page.find((piece) => piece.text === title)!.left, title);
  }
  assert.equal(
    pieces.filter((piece) => /^R+$/.test(piece.text)).reduce((sum, row) => sum + row.text.length, 0),
    300,
  );
});

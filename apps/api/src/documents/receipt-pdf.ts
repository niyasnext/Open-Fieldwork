import PDFDocument from 'pdfkit';
import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { companyHeading, documentTextRuns, registerDocumentFonts, wrapDocumentText } from './pdf-renderer';
import { dateLocale, documentDateOptions, taxRegistrationLine } from '../operations/company-settings';
import { logoBox } from '../operations/branding';
import type { DocumentBrand } from './document-model';

type Tx = Prisma.TransactionClient;

/**
 * A printable receipt for one payment on an invoice. It names the payment (date, method, reference), the invoice it
 * paid and what the invoice still owes, any refunds of it, and, for a payment received for several invoices, the
 * whole amount received. Recorded payments are bookkeeping, not money movement.
 */
export type PaymentReceipt = {
  company: {
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    website: string | null;
    currency: string;
    timeZone: string;
    dateFormat: string | null;
    taxRegistration: string | null;
  };
  client: { name: string; billingAddress: string | null; email: string | null; phone: string | null };
  payment: { id: string; receivedAt: Date; amountCents: number; method: string; reference: string | null };
  invoice: {
    number: number;
    totalCents: number;
    paidCents: number;
    balanceCents: number;
    issuedAt: Date | null;
    /** How the invoice reads when nothing is due on it although it was not paid in full, as on its PDF. */
    closedAs: 'Void' | 'Closed' | null;
  };
  received: { amountCents: number; invoices: number[] } | null;
  refunds: { refundedAt: Date; amountCents: number }[];
  generatedAt: Date;
};

export const methodLabels: Record<string, string> = {
  CASH: 'Cash',
  CHECK: 'Check',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  OTHER: 'Other',
};

/** The receipt of a company's payment, limited by \`where\` (for example to one client's visible invoices). */
export async function loadPaymentReceipt(
  tx: Tx,
  companyId: string,
  paymentId: string,
  where: Prisma.PaymentWhereInput = {},
): Promise<PaymentReceipt> {
  const payment = await tx.payment.findFirst({
    where: {
      ...where,
      id: paymentId,
      companyId,
      invoice: { companyId, ...(where.invoice as Prisma.InvoiceWhereInput | undefined) },
    },
    select: {
      id: true,
      amountCents: true,
      method: true,
      reference: true,
      createdAt: true,
      invoice: {
        select: {
          number: true,
          totalCents: true,
          paidCents: true,
          status: true,
          issuedAt: true,
          client: { select: { name: true, billingAddress: true, email: true, phone: true } },
        },
      },
      clientPayment: {
        select: {
          amountCents: true,
          reference: true,
          payments: { select: { invoice: { select: { number: true } } }, orderBy: { createdAt: 'asc' } },
        },
      },
      refunds: { select: { refundedAt: true, amountCents: true }, orderBy: { refundedAt: 'asc' } },
      company: {
        select: {
          name: true,
          email: true,
          phone: true,
          address: true,
          keepAddressPrivate: true,
          website: true,
          currency: true,
          timeZone: true,
          dateFormat: true,
          taxRegistrationName: true,
          taxRegistrationNumber: true,
        },
      },
    },
  });
  if (!payment) throw new NotFoundException('Payment not found');
  const { company, invoice } = payment;
  // Nothing is due on a void or written-off invoice; the client's documents do not name the write-off.
  const closedAs = invoice.status === 'VOID' ? 'Void' : invoice.status === 'BAD_DEBT' ? 'Closed' : null;
  return {
    company: {
      name: company.name,
      email: company.email,
      phone: company.phone,
      address: company.keepAddressPrivate ? null : company.address,
      website: company.website,
      currency: company.currency,
      timeZone: company.timeZone,
      dateFormat: company.dateFormat,
      taxRegistration: taxRegistrationLine(company),
    },
    client: invoice.client,
    payment: {
      id: payment.id,
      receivedAt: payment.createdAt,
      amountCents: payment.amountCents,
      method: payment.method,
      reference: payment.reference ?? payment.clientPayment?.reference ?? null,
    },
    invoice: {
      number: invoice.number,
      totalCents: invoice.totalCents,
      paidCents: invoice.paidCents,
      balanceCents: closedAs ? 0 : Math.max(invoice.totalCents - invoice.paidCents, 0),
      issuedAt: invoice.issuedAt,
      closedAs,
    },
    received:
      payment.clientPayment && payment.clientPayment.payments.length > 1
        ? {
            amountCents: payment.clientPayment.amountCents,
            invoices: payment.clientPayment.payments.map((row) => row.invoice.number),
          }
        : null,
    refunds: payment.refunds,
    generatedAt: new Date(),
  };
}

const COLORS = { ink: '#17372E', text: '#253B35', muted: '#61756D', line: '#DCE5E0', pale: '#F2F6F3' };
const LEFT = 44,
  RIGHT = 551,
  WIDTH = RIGHT - LEFT;

export async function renderReceiptPdf(receipt: PaymentReceipt, brand?: DocumentBrand): Promise<Buffer> {
  const pdf = new PDFDocument({
    size: 'A4',
    margin: 44,
    bufferPages: true,
    autoFirstPage: false,
    info: {
      Title: `Receipt for invoice #${receipt.invoice.number}`,
      Author: receipt.company.name,
      Creator: 'Open Fieldwork',
    },
  });
  registerDocumentFonts(pdf);
  const chunks: Buffer[] = [];
  pdf.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) => pdf.on('end', () => resolve(Buffer.concat(chunks))));
  const measure = (text: string, size: number, bold = false) =>
    documentTextRuns(text, bold).reduce(
      (width, run) => width + pdf.font(run.font).fontSize(size).widthOfString(run.text),
      0,
    );
  const write = (
    text: string,
    x: number,
    y: number,
    size = 9,
    options: { bold?: boolean; color?: string; width?: number; align?: 'left' | 'right' } = {},
  ) => {
    let offset = options.align === 'right' ? x + (options.width ?? 0) - measure(text, size, options.bold) : x;
    pdf.fillColor(options.color ?? COLORS.text);
    for (const run of documentTextRuns(text, options.bold)) {
      pdf.font(run.font).fontSize(size).text(run.text, offset, y, { lineBreak: false });
      offset += pdf.widthOfString(run.text);
    }
  };
  const wrap = (text: string, width: number, size = 9) =>
    wrapDocumentText(text, (line) => measure(line, size) <= width);
  const date = (value: Date) =>
    new Intl.DateTimeFormat(dateLocale(receipt.company.dateFormat, 'en-GB'), {
      timeZone: receipt.company.timeZone,
      ...documentDateOptions(receipt.company.dateFormat),
    }).format(value);
  const money = (cents: number) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: receipt.company.currency,
      currencyDisplay: 'code',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
      .format(cents / 100)
      .replace(/ /g, ' ');

  pdf.addPage();
  // The company logo (or its name) on the left; the title and dates on the right, as on statements.
  const box = logoBox[brand?.logoSize ?? 'MEDIUM'];
  let bottom = 52;
  if (brand?.logo) {
    pdf.image(brand.logo.bytes, LEFT, 28, { fit: [box.width, box.height] });
    bottom = 28 + box.height;
  } else {
    const heading = companyHeading(receipt.company.name, 13, measure);
    write(heading.text, LEFT, 34, heading.size, { bold: true, color: brand?.headerColor ?? COLORS.ink });
  }
  write('Receipt', 300, 30, 20, { width: 251, align: 'right', bold: true, color: COLORS.ink });
  write(`Payment received ${date(receipt.payment.receivedAt)}`, 300, 58, 8.5, {
    width: 251,
    align: 'right',
    bold: true,
    color: COLORS.ink,
  });
  write(`Generated ${date(receipt.generatedAt)}`, 300, 72, 8, { width: 251, align: 'right', color: COLORS.muted });
  const rule = Math.max(92, bottom + 10);
  pdf.moveTo(LEFT, rule).lineTo(RIGHT, rule).lineWidth(0.7).strokeColor(COLORS.line).stroke();
  let y = rule + 16;
  const company = [
    receipt.company.name,
    receipt.company.address,
    brand?.showCompanyEmail === false ? null : receipt.company.email,
    brand?.showCompanyPhone === false ? null : receipt.company.phone,
    brand?.showWebsite === false ? null : receipt.company.website,
  ]
    .filter(Boolean)
    .join('\n');
  const client = [
    receipt.client.name,
    receipt.client.billingAddress,
    receipt.client.email,
    brand?.showClientPhone === false ? null : receipt.client.phone,
  ]
    .filter(Boolean)
    .join('\n');
  const left = wrap(company, 235),
    right = wrap(client, 235);
  write('FROM', LEFT, y, 8, { bold: true, color: COLORS.muted });
  write('RECEIVED FROM', 316, y, 8, { bold: true, color: COLORS.muted });
  y += 18;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i]) write(left[i], LEFT, y);
    if (right[i]) write(right[i], 316, y);
    y += 15;
  }
  y += 14;
  pdf.rect(LEFT, y - 8, WIDTH, 52).fill(COLORS.pale);
  write('Amount received', LEFT + 12, y, 8, { color: COLORS.muted });
  write(money(receipt.payment.amountCents), LEFT + 12, y + 12, 16, { bold: true, color: COLORS.ink });
  write(`Invoice #${receipt.invoice.number}`, RIGHT - 192, y, 8, { color: COLORS.muted, width: 180, align: 'right' });
  write(
    receipt.invoice.closedAs ??
      (receipt.invoice.balanceCents > 0 ? `${money(receipt.invoice.balanceCents)} still due` : 'Paid in full'),
    RIGHT - 192,
    y + 14,
    11,
    { bold: true, width: 180, align: 'right' },
  );
  y += 64;
  const rows: [string, string][] = [
    ['Payment date', date(receipt.payment.receivedAt)],
    ['Method', methodLabels[receipt.payment.method] ?? receipt.payment.method],
    ...(receipt.payment.reference ? [['Reference', receipt.payment.reference] as [string, string]] : []),
    [
      'Applied to',
      `Invoice #${receipt.invoice.number}${receipt.invoice.issuedAt ? ` issued ${date(receipt.invoice.issuedAt)}` : ''}`,
    ],
    ['Invoice total', money(receipt.invoice.totalCents)],
    ['Paid to date', money(receipt.invoice.paidCents)],
    ['Balance due', money(receipt.invoice.balanceCents)],
    ...(receipt.received
      ? [
          [
            'Payment received',
            `${money(receipt.received.amountCents)} for invoices ${receipt.received.invoices.map((number) => `#${number}`).join(', ')}`,
          ] as [string, string],
        ]
      : []),
    ...receipt.refunds.map(
      (refund) => ['Refunded', `${money(refund.amountCents)} on ${date(refund.refundedAt)}`] as [string, string],
    ),
  ];
  for (const [label, value] of rows) {
    const lines = wrap(value, WIDTH - 170);
    write(label, LEFT, y, 9, { color: COLORS.muted });
    lines.forEach((text, index) => write(text, LEFT + 170, y + index * 13, 9, { bold: label === 'Balance due' }));
    y += lines.length * 13 + 8;
    pdf
      .moveTo(LEFT, y - 4)
      .lineTo(RIGHT, y - 4)
      .lineWidth(0.4)
      .strokeColor(COLORS.line)
      .stroke();
  }
  y += 10;
  if (receipt.company.taxRegistration) {
    write(receipt.company.taxRegistration, LEFT, y, 8.5, { color: COLORS.muted });
    y += 16;
  }
  for (const text of wrap(
    'Thank you for your payment. This receipt records a payment your service provider received; keep it for your records.',
    WIDTH,
    8,
  )) {
    write(text, LEFT, y, 8, { color: COLORS.muted });
    y += 12;
  }
  pdf.end();
  return done;
}

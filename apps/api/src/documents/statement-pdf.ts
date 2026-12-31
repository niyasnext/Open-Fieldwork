import PDFDocument from 'pdfkit';
import { companyHeading, documentTextRuns, registerDocumentFonts, wrapDocumentText } from './pdf-renderer';
import type { ClientStatement } from '../finance/statements';
import { dateLocale, documentDateOptions } from '../operations/company-settings';
import { logoBox } from '../operations/branding';
import type { DocumentBrand } from './document-model';

// Printable client statement. Same fonts, script coverage and failure rules as quote/invoice PDFs.
const COLORS = { ink: '#17372E', text: '#253B35', muted: '#61756D', line: '#DCE5E0', pale: '#F2F6F3', due: '#9B2C1D' };
const LEFT = 44,
  RIGHT = 551,
  WIDTH = RIGHT - LEFT,
  BOTTOM = 781;
const COLUMNS = { date: LEFT, description: LEFT + 74, charge: 360, credit: 425, balance: 490, amountWidth: 61 };

export async function renderStatementPdf(statement: ClientStatement, brand?: DocumentBrand): Promise<Buffer> {
  const pdf = new PDFDocument({
    size: 'A4',
    margin: 44,
    bufferPages: true,
    autoFirstPage: false,
    info: {
      Title: `Statement for ${statement.client.name}`,
      Author: statement.company.name,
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
  const date = (value: Date | string | null) =>
    value
      ? new Intl.DateTimeFormat(dateLocale(statement.company.dateFormat, 'en-GB'), {
          timeZone: statement.company.timeZone,
          ...documentDateOptions(statement.company.dateFormat),
        }).format(new Date(value))
      : '—';
  const money = (cents: number) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: statement.company.currency,
      currencyDisplay: 'code',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
      .format(cents / 100)
      .replace(/ /g, ' ');
  const period =
    statement.range === 'SINCE_ZERO'
      ? 'Since the last zero balance'
      : statement.range === 'FROM'
        ? `From ${date(statement.periodStart)}`
        : 'Full account history';
  let y = 0;
  const header = (first: boolean) => {
    pdf.addPage();
    // The company logo (or its name) on the left; the title, period and date on the right.
    const box = logoBox[brand?.logoSize ?? 'MEDIUM'];
    let bottom = 52;
    if (brand?.logo) {
      pdf.image(brand.logo.bytes, LEFT, 28, { fit: [box.width, box.height] });
      bottom = 28 + box.height;
    } else {
      const heading = companyHeading(statement.company.name, 13, measure);
      write(heading.text, LEFT, 34, heading.size, { bold: true, color: brand?.headerColor ?? COLORS.ink });
    }
    write('Statement', 300, 30, first ? 20 : 15, { width: 251, align: 'right', bold: true, color: COLORS.ink });
    write(period, 300, 58, 8.5, { width: 251, align: 'right', bold: true, color: COLORS.ink });
    write(`Generated ${date(statement.generatedAt)}`, 300, 72, 8, { width: 251, align: 'right', color: COLORS.muted });
    const rule = Math.max(92, bottom + 10);
    pdf.moveTo(LEFT, rule).lineTo(RIGHT, rule).lineWidth(0.7).strokeColor(COLORS.line).stroke();
    y = rule + 16;
  };
  const tableHeader = () => {
    pdf.rect(LEFT, y - 6, WIDTH, 22).fill(COLORS.pale);
    write('DATE', COLUMNS.date + 4, y, 7.5, { bold: true, color: COLORS.muted });
    write('DESCRIPTION', COLUMNS.description, y, 7.5, { bold: true, color: COLORS.muted });
    write('CHARGES', COLUMNS.charge, y, 7.5, {
      bold: true,
      color: COLORS.muted,
      width: COLUMNS.amountWidth,
      align: 'right',
    });
    write('PAYMENTS', COLUMNS.credit, y, 7.5, {
      bold: true,
      color: COLORS.muted,
      width: COLUMNS.amountWidth,
      align: 'right',
    });
    write('BALANCE', COLUMNS.balance, y, 7.5, {
      bold: true,
      color: COLORS.muted,
      width: COLUMNS.amountWidth,
      align: 'right',
    });
    y += 24;
  };
  header(true);
  // The same contact choices as quotes and invoices.
  const company = [
    statement.company.name,
    statement.company.address,
    brand?.showCompanyEmail === false ? null : statement.company.email,
    brand?.showCompanyPhone === false ? null : statement.company.phone,
    brand?.showWebsite === false ? null : statement.company.website,
  ]
    .filter(Boolean)
    .join('\n');
  const client = [
    statement.client.name,
    statement.client.billingAddress,
    statement.client.email,
    brand?.showClientPhone === false ? null : statement.client.phone,
  ]
    .filter(Boolean)
    .join('\n');
  const left = wrap(company, 235),
    right = wrap(client, 235);
  write('FROM', LEFT, y, 8, { bold: true, color: COLORS.muted });
  write('PREPARED FOR', 316, y, 8, { bold: true, color: COLORS.muted });
  y += 18;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i]) write(left[i], LEFT, y);
    if (right[i]) write(right[i], 316, y);
    y += 15;
  }
  y += 14;
  const summary: [string, number][] = [
    ['Opening balance', statement.openingCents],
    ['Charges', statement.totals.chargeCents],
    ['Payments and credits', statement.totals.creditCents],
  ];
  pdf.rect(LEFT, y - 8, WIDTH, 64).fill(COLORS.pale);
  summary.forEach(([label, cents], index) => {
    write(label, LEFT + 12 + index * 130, y, 8, { color: COLORS.muted });
    write(money(cents), LEFT + 12 + index * 130, y + 14, 10.5, { bold: true });
  });
  write(statement.closingLabel, RIGHT - 142, y, 8, { color: COLORS.muted, width: 130, align: 'right' });
  write(money(Math.abs(statement.closingCents)), RIGHT - 142, y + 12, 15, {
    bold: true,
    color: statement.closingCents > 0 ? COLORS.due : COLORS.ink,
    width: 130,
    align: 'right',
  });
  y += 76;
  tableHeader();
  // The opening balance sits before the oldest line, at the top or, newest first, the bottom.
  const opening = () => {
    if (statement.range === 'LIFETIME') return;
    write(statement.range === 'FROM' ? 'Balance brought forward' : 'Opening balance', COLUMNS.description, y, 9, {
      color: COLORS.muted,
    });
    write(money(statement.openingCents), COLUMNS.balance, y, 9, {
      width: COLUMNS.amountWidth,
      align: 'right',
      color: COLORS.muted,
    });
    y += 18;
  };
  if (statement.order !== 'NEWEST_FIRST') opening();
  if (!statement.lines.length) {
    write('No activity in this period.', COLUMNS.description, y, 9, { color: COLORS.muted });
    y += 18;
  }
  for (const line of statement.lines) {
    const description = wrap(line.description, COLUMNS.charge - COLUMNS.description - 10);
    const height = description.length * 13 + 8;
    if (y + height > BOTTOM - 40) {
      header(false);
      tableHeader();
    }
    write(date(line.date), COLUMNS.date + 4, y, 8.5);
    description.forEach((text, index) => write(text, COLUMNS.description, y + index * 13, 9));
    if (line.chargeCents)
      write(money(line.chargeCents), COLUMNS.charge, y, 8.5, { width: COLUMNS.amountWidth, align: 'right' });
    if (line.creditCents)
      write(money(line.creditCents), COLUMNS.credit, y, 8.5, { width: COLUMNS.amountWidth, align: 'right' });
    write(money(line.balanceCents), COLUMNS.balance, y, 8.5, {
      width: COLUMNS.amountWidth,
      align: 'right',
      bold: true,
    });
    y += height;
    pdf
      .moveTo(LEFT, y - 4)
      .lineTo(RIGHT, y - 4)
      .lineWidth(0.4)
      .strokeColor(COLORS.line)
      .stroke();
  }
  if (statement.order === 'NEWEST_FIRST') {
    if (y + 18 > BOTTOM - 40) {
      header(false);
      tableHeader();
    }
    opening();
  }
  if (y > BOTTOM - 40) header(false);
  y += 10;
  for (const text of wrap(
    'This statement is for reference only. Payments are made against individual invoices. A positive balance is owed by the client; a negative balance is credit on their account.',
    WIDTH,
    8,
  )) {
    write(text, LEFT, y, 8, { color: COLORS.muted });
    y += 12;
  }
  // The company's contract/disclaimer at the bottom of every statement.
  if (statement.disclaimer) {
    y += 8;
    for (const paragraph of statement.disclaimer.split(/\r?\n/))
      for (const text of wrap(paragraph || ' ', WIDTH, 8.5)) {
        if (y > BOTTOM) {
          header(false);
        }
        write(text, LEFT, y, 8.5);
        y += 12;
      }
  }
  const range = pdf.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index++) {
    pdf.switchToPage(index);
    write(`Page ${index + 1} of ${range.count}`, LEFT, 805, 7.5, { color: COLORS.muted, width: WIDTH, align: 'right' });
  }
  pdf.end();
  return done;
}

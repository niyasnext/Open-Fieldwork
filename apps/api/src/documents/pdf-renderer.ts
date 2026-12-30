import PDFDocument from 'pdfkit';
import { openSync, Font } from 'fontkit';
import { resolve } from 'node:path';
import { PublicDocument } from './document-model';
import { dateLocale, documentDateOptions } from '../operations/company-settings';
import { logoBox, textOn } from '../operations/branding';
import { taxLines } from '../finance/taxes';

const ROOT = resolve(__dirname, '../../assets/fonts');
const COLORS = {
  ink: '#17372E',
  text: '#253B35',
  muted: '#61756D',
  line: '#DCE5E0',
  pale: '#F2F6F3',
  white: '#FFFFFF',
};
const LEFT = 44,
  RIGHT = 551,
  WIDTH = RIGHT - LEFT,
  BOTTOM = 781,
  PAGE_WIDTH = 595.28;
/**
 * Where a page folded in three shows through a #10 envelope's windows, in points from the page's top left (geometry
 * from common #10 window envelope dimensions). The recipient window is 4 in wide and 1 in tall, 7/8 in from the left
 * and 2 1/8 in from the top; the return address window of a dual-window envelope is 3 1/4 by 7/8 in, 1/2 in from the
 * left and 5/8 in from the top.
 */
export const ENVELOPE_WINDOWS = {
  recipient: { x: 63, y: 153, width: 288, height: 72 },
  returnAddress: { x: 36, y: 45, width: 234, height: 63 },
} as const;
const ENVELOPE_RULE = 240;
/**
 * The tear-off stub takes the bottom 3 1/2 in above the page footer, so it fits a #8 remittance envelope (3 5/8 in
 * tall); the remittance address sits where such an envelope's window shows it.
 */
export const PAYMENT_STUB = { top: 549, remitTo: { x: 54, y: 657, width: 252 } } as const;
/** The client's mailing address for an envelope window: the billing address, else the service property's address. */
export function mailingAddress(
  client: { billingAddress: string | null },
  property: { address: string; city: string | null; postalCode: string | null } | null,
) {
  if (client.billingAddress?.trim()) return client.billingAddress.trim();
  return property
    ? [property.address, [property.city, property.postalCode].filter(Boolean).join(' ')].filter(Boolean).join('\n')
    : null;
}
/** An invoice with a balance left to pay gets the stub when the company includes one; drafts, void, closed and paid ones do not. */
export function paymentStubWanted(document: {
  kind: string;
  status: string;
  totalCents: number;
  paidCents?: number;
  brand?: { paymentStub?: boolean };
}) {
  return (
    document.kind === 'invoice' &&
    document.brand?.paymentStub === true &&
    document.totalCents - (document.paidCents ?? 0) > 0 &&
    !['DRAFT', 'VOID', 'CLOSED', 'PAID'].includes(document.status)
  );
}
const FOOTER_TEXT = { SMALL: 7, MEDIUM: 8, LARGE: 9 } as const;
const fontDefinitions = [
  ['regular', 'NotoSans-Regular.ttf'],
  ['bold', 'NotoSans-Bold.ttf'],
  ['devanagari', 'NotoSansDevanagari-Regular.ttf'],
  ['tamil', 'NotoSansTamil-Regular.ttf'],
] as const;
type FontName = (typeof fontDefinitions)[number][0];
type Run = { font: FontName; text: string };
let fontFaces: Map<FontName, Font> | undefined;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

export class UnsupportedDocumentTextError extends Error {}

function faces() {
  if (!fontFaces)
    fontFaces = new Map(
      fontDefinitions.map(([name, file]) => {
        const font = openSync(resolve(ROOT, file));
        if (!('hasGlyphForCodePoint' in font)) throw new Error('Expected a single embedded document font');
        return [name, font];
      }),
    );
  return fontFaces;
}

function normalize(value: string) {
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

// Select whole grapheme clusters so Indic combining sequences stay in one font.
// Unsupported scripts fail explicitly; they are never silently changed to boxes.
function runs(value: string, bold = false): Run[] {
  const result: Run[] = [];
  const choices: FontName[] = bold ? ['bold', 'devanagari', 'tamil'] : ['regular', 'devanagari', 'tamil'];
  for (const { segment } of graphemes.segment(normalize(value))) {
    const points = [...segment].map((c) => c.codePointAt(0)!).filter((c) => ![0x200c, 0x200d].includes(c));
    const font = choices.find((name) => points.every((point) => faces().get(name)!.hasGlyphForCodePoint(point)));
    if (!font) {
      const codes = points.map((point) => `U+${point.toString(16).toUpperCase().padStart(4, '0')}`).join(', ');
      throw new UnsupportedDocumentTextError(
        `PDF font coverage is unavailable for ${codes}. Supported scripts are Latin, Greek, Cyrillic, Devanagari and Tamil.`,
      );
    }
    if (result.at(-1)?.font === font) result.at(-1)!.text += segment;
    else result.push({ font, text: segment });
  }
  return result;
}

export function assertDocumentTextSupported(value: string) {
  runs(value.replace(/\n/g, ' '));
}
/** Shared with other printable outputs (mailing labels) so every PDF uses the same scripts and failure rules. */
export function registerDocumentFonts(pdf: PDFKit.PDFDocument) {
  for (const [name, file] of fontDefinitions) pdf.registerFont(name, resolve(ROOT, file));
}
/** Lines that fit, broken at spaces; a word that does not fit on a line of its own breaks between characters. */
export function wrapDocumentText(text: string, fits: (line: string) => boolean): string[] {
  const lines: string[] = [];
  for (const paragraph of normalize(text).split('\n')) {
    let current = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (fits(next)) {
        current = next;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      for (const { segment } of graphemes.segment(word)) {
        if (current && !fits(current + segment)) {
          lines.push(current);
          current = '';
        }
        current += segment;
      }
    }
    if (current || !paragraph) lines.push(current);
  }
  return lines.length ? lines : [''];
}
/** The company name in place of a logo: one bold line that shrinks to fit 300 pt, beside the document's title. */
export function companyHeading(
  name: string,
  size: number,
  measure: (text: string, size: number, bold: boolean) => number,
) {
  const chosen = Math.max(7, Math.min(size, (size * 300) / Math.max(1, measure(name, size, true))));
  const text = chosen === 7 ? wrapDocumentText(name, (line) => measure(line, 7, true) <= 300)[0] : name;
  return { text, size: chosen };
}
export { runs as documentTextRuns, normalize as normalizeDocumentText };

const kindLabels = { quote: 'Quote', invoice: 'Invoice', job: 'Job' } as const;
class Canvas {
  readonly pdf: PDFKit.PDFDocument;
  y = 0;
  private page = 0;
  constructor(readonly data: PublicDocument) {
    this.pdf = new PDFDocument({
      size: 'A4',
      margin: 44,
      bufferPages: true,
      autoFirstPage: false,
      info: {
        Title: `${data.kind === 'quote' && data.brand?.quoteAsEstimate ? 'Estimate' : data.kind === 'invoice' && data.company.taxInvoice ? 'Tax Invoice' : kindLabels[data.kind]} #${data.number}`,
        Author: data.company.name,
        Creator: 'Open Fieldwork',
        CreationDate: data.generatedAt,
      },
    });
    for (const [name, file] of fontDefinitions) this.pdf.registerFont(name, resolve(ROOT, file));
  }
  measure(text: string, size: number, bold = false) {
    return runs(text, bold).reduce(
      (width, run) => width + this.pdf.font(run.font).fontSize(size).widthOfString(run.text),
      0,
    );
  }
  text(
    text: string,
    x: number,
    y: number,
    size = 9.5,
    options: { bold?: boolean; color?: string; width?: number; align?: 'left' | 'right' } = {},
  ) {
    const width = this.measure(text, size, options.bold);
    let offset = options.align === 'right' ? x + (options.width ?? 0) - width : x;
    this.pdf.fillColor(options.color ?? COLORS.text);
    for (const run of runs(text, options.bold)) {
      this.pdf.font(run.font).fontSize(size).text(run.text, offset, y, { lineBreak: false });
      offset += this.pdf.widthOfString(run.text);
    }
  }
  fit(text: string, x: number, y: number, width: number, size = 9, bold = false, color?: string) {
    const measured = this.measure(text, size, bold);
    const chosen = measured > width ? (size * width) / measured : size;
    if (chosen < 6) throw new Error('Document numeric value exceeds printable column width');
    this.text(text, x, y, chosen, { width, align: 'right', bold, color });
  }
  wrap(text: string, width: number, size = 9.5, bold = false): string[] {
    return wrapDocumentText(text, (line) => this.measure(line, size, bold) <= width);
  }
  date(value: Date | null | undefined) {
    // The company's date format (day-first by default, as before).
    return value
      ? new Intl.DateTimeFormat(dateLocale(this.data.company.dateFormat, 'en-GB'), {
          timeZone: this.data.company.timeZone,
          ...documentDateOptions(this.data.company.dateFormat),
        }).format(value)
      : 'Not set';
  }
  money(cents: number) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: this.data.company.currency,
      currencyDisplay: 'code',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
      .format(cents / 100)
      .replace(/\u00A0/g, ' ');
  }
  /** The header color fills the item table header and the total; text on it keeps its contrast. */
  get headerColor() {
    return this.data.brand?.headerColor ?? COLORS.ink;
  }
  /** A quote reads "Estimate" when the company refers to quotes that way. */
  get label() {
    return this.data.kind === 'quote' && this.data.brand?.quoteAsEstimate
      ? 'Estimate'
      : this.data.kind === 'invoice' && this.data.company.taxInvoice
        ? 'Tax Invoice'
        : kindLabels[this.data.kind];
  }
  lateStamp() {
    this.pdf.save();
    this.pdf
      .rotate(-24, { origin: [300, 420] })
      .opacity(0.18)
      .font('bold')
      .fontSize(64)
      .fillColor('#B4553B')
      .text('PAST DUE', 110, 390, { width: 380, align: 'center', lineBreak: false });
    this.pdf.restore();
    this.pdf.opacity(1);
  }
  get onHeader() {
    return textOn(this.headerColor);
  }
  /** The header layout; a window envelope layout applies to the first page only. */
  get layout() {
    return this.data.brand?.headerLayout ?? 'BASIC';
  }
  get envelopeLayout() {
    return this.layout === 'ENVELOPE_SINGLE' || this.layout === 'ENVELOPE_DUAL';
  }
  get compact() {
    return this.layout === 'COMPACT';
  }
  /** Modern fills the header band with the header color; Clean keeps it white above a thin rule. */
  get modern() {
    return this.data.brand?.headerStyle === 'MODERN';
  }
  get headerInk() {
    return this.modern ? this.onHeader : COLORS.ink;
  }
  get headerMuted() {
    return this.modern ? this.onHeader : COLORS.muted;
  }
  addPage() {
    this.pdf.addPage();
    this.page++;
    const first = this.page === 1,
      envelope = first && this.envelopeLayout,
      compact = first && this.compact;
    // The Modern band stays above the recipient window, so the window shows the address on white.
    const band = envelope ? 132 : compact ? 74 : 96;
    if (this.modern) this.pdf.rect(0, 0, PAGE_WIDTH, band).fill(this.headerColor);
    // The company logo (or its name) on the left, or in the return window of a dual-window envelope.
    const left = envelope && this.layout === 'ENVELOPE_DUAL' ? this.returnWindow() : this.brandMark(compact);
    this.text(
      `${this.label} #${String(this.data.number).padStart(4, '0')}`,
      300,
      compact ? 26 : 30,
      first ? (compact ? 16 : 20) : 15,
      { width: 251, align: 'right', bold: true, color: this.headerInk },
    );
    // The late stamp setting puts a stamp across the first page of an overdue invoice.
    if (first && this.data.kind === 'invoice' && this.data.clientView?.showLateStamp && this.data.overdue)
      this.lateStamp();
    const state = this.data.status.replace(/_/g, ' ');
    if (compact)
      this.text(`${state} · Created ${this.date(this.data.createdAt)}`, 300, 48, 8, {
        width: 251,
        align: 'right',
        color: this.headerMuted,
      });
    else {
      this.text(state, 300, 58, 8.5, { width: 251, align: 'right', bold: true, color: this.headerInk });
      this.text(`Created ${this.date(this.data.createdAt)}`, 300, 72, 8, {
        width: 251,
        align: 'right',
        color: this.headerMuted,
      });
    }
    if (envelope) {
      this.recipientWindow();
      this.companyBesideWindow();
      if (!this.modern)
        this.pdf
          .moveTo(LEFT, ENVELOPE_RULE)
          .lineTo(RIGHT, ENVELOPE_RULE)
          .lineWidth(0.7)
          .strokeColor(COLORS.line)
          .stroke();
      this.y = ENVELOPE_RULE + 16;
      return;
    }
    const rule = this.modern ? band : Math.max(compact ? 66 : 92, left + (compact ? 6 : 10));
    if (!this.modern) this.pdf.moveTo(LEFT, rule).lineTo(RIGHT, rule).lineWidth(0.7).strokeColor(COLORS.line).stroke();
    this.y = rule + (compact ? 12 : 16);
  }
  /** The logo at its chosen size (smaller in the Compact layout), or the company name; returns where it ends. */
  brandMark(compact: boolean) {
    const brand = this.data.brand,
      box = logoBox[brand?.logoSize ?? 'MEDIUM'],
      scale = compact ? 0.8 : 1;
    if (brand?.logo) {
      const width = box.width * scale,
        height = box.height * scale;
      // On the Modern color band the logo sits on a white tile so its own colors stay true.
      if (this.modern) this.pdf.roundedRect(LEFT - 6, 22, width + 12, height + 12, 4).fill(COLORS.white);
      this.pdf.image(brand.logo.bytes, LEFT, 28, { fit: [width, height] });
      return 28 + height;
    }
    const heading = companyHeading(this.data.company.name, compact ? 12 : 13, (text, size, bold) =>
      this.measure(text, size, bold),
    );
    this.text(heading.text, LEFT, compact ? 30 : 34, heading.size, {
      bold: true,
      color: this.modern ? this.onHeader : this.headerColor,
    });
    return compact ? 46 : 52;
  }
  /** #10 dual-window envelope: the company's logo, name and address show through the upper (return address) window. */
  returnWindow() {
    const box = ENVELOPE_WINDOWS.returnAddress,
      brand = this.data.brand,
      company = this.data.company;
    let y = box.y;
    if (brand?.logo) {
      if (this.modern) this.pdf.roundedRect(box.x - 4, y - 4, 118, 30, 3).fill(COLORS.white);
      this.pdf.image(brand.logo.bytes, box.x, y, { fit: [110, 22] });
      y += 26;
    }
    const lines = [
      ...this.wrap(company.name, box.width, 8.5, true).map((text) => ({ text, bold: true })),
      ...(company.address ? this.wrap(company.address, box.width, 8) : []).map((text) => ({ text, bold: false })),
    ];
    for (const line of lines) {
      if (y + 10 > box.y + box.height) break;
      this.text(line.text, box.x, y, line.bold ? 8.5 : 8, { bold: line.bold, color: this.headerInk });
      y += 10;
    }
    return box.y + box.height;
  }
  /** #10 window envelope: the client's name and mailing address where the (lower) window shows them. */
  recipientWindow() {
    const box = ENVELOPE_WINDOWS.recipient,
      address = mailingAddress(this.data.client, this.data.property);
    const lines = [
      ...this.wrap(this.data.client.name, box.width, 10, true).map((text) => ({ text, bold: true })),
      ...(address ? this.wrap(address, box.width, 9.5) : []).map((text) => ({ text, bold: false })),
    ];
    lines.slice(0, 5).forEach((line, index) =>
      this.text(line.text, box.x, box.y + 4 + index * 13.5, line.bold ? 10 : 9.5, {
        bold: line.bold,
        color: COLORS.text,
      }),
    );
  }
  /** Beside the window: the company's details (name and address too with a single window). */
  companyBesideWindow() {
    const brand = this.data.brand,
      company = this.data.company,
      single = this.layout === 'ENVELOPE_SINGLE';
    const text = [
      ...(single ? [company.name, company.address] : []),
      brand?.showCompanyEmail === false ? null : company.email,
      brand?.showCompanyPhone === false ? null : company.phone,
      brand?.showWebsite === false ? null : company.website,
    ]
      .filter(Boolean)
      .join('\n');
    if (!text) return;
    const x = 372,
      width = RIGHT - x;
    let y = ENVELOPE_WINDOWS.recipient.y;
    this.text('FROM', x, y - 14, 7.5, { bold: true, color: COLORS.muted });
    for (const line of this.wrap(text, width, 8.5)) {
      if (y + 12 > ENVELOPE_RULE - 4) break;
      this.text(line, x, y, 8.5);
      y += 12;
    }
  }
  ensure(height: number) {
    if (this.y + height > BOTTOM) this.addPage();
  }
  /** A section heading stays with its first line. */
  section(label: string, firstLine = 25) {
    this.ensure(32 + firstLine);
    this.text(label.toUpperCase(), LEFT, this.y, 8, { bold: true, color: COLORS.muted });
    this.y += 20;
  }
  parties() {
    // The company phone, email and website and the client phone show unless the company hides them.
    const brand = this.data.brand,
      compact = this.compact,
      size = compact ? 8.5 : 9.5,
      step = compact ? 13 : 16;
    // The client's custom fields follow the client when the company shows them.
    const clientFields = brand?.showClientCustomFields
      ? (this.data.clientFields ?? []).map((field) => `${field.name}: ${field.value}`)
      : [];
    const clientPhone = brand?.showClientPhone === false ? null : this.data.client.phone;
    if (this.envelopeLayout) {
      // The header already shows the company and the client's mailing address; the client's other details follow.
      const details = this.wrap(
        [this.data.client.email, clientPhone, ...clientFields].filter(Boolean).join('\n'),
        WIDTH,
      );
      if (details.join('')) {
        this.text('CLIENT DETAILS', LEFT, this.y, 8, { bold: true, color: COLORS.muted });
        this.y += 19;
        for (const line of details) {
          this.ensure(17);
          this.text(line, LEFT, this.y, size);
          this.y += step;
        }
        this.y += 14;
      }
    } else {
      const company = [
        this.data.company.name,
        this.data.company.address,
        brand?.showCompanyEmail === false ? null : this.data.company.email,
        brand?.showCompanyPhone === false ? null : this.data.company.phone,
        brand?.showWebsite === false ? null : this.data.company.website,
      ]
        .filter(Boolean)
        .join('\n');
      const client = [
        this.data.client.name,
        this.data.client.billingAddress,
        this.data.client.email,
        clientPhone,
        ...clientFields,
      ]
        .filter(Boolean)
        .join('\n');
      const left = this.wrap(company, 235, size),
        right = this.wrap(client, 235, size);
      this.text('FROM', LEFT, this.y, 8, { bold: true, color: COLORS.muted });
      this.text('PREPARED FOR', 316, this.y, 8, { bold: true, color: COLORS.muted });
      this.y += compact ? 15 : 19;
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        this.ensure(17);
        if (left[i]) this.text(left[i], LEFT, this.y, size);
        if (right[i]) this.text(right[i], 316, this.y, size);
        this.y += step;
      }
      this.y += compact ? 12 : 20;
    }
    if (this.data.property) {
      this.section('Service property');
      const property = this.data.property;
      for (const line of this.wrap(
        [property.name, property.address, [property.city, property.postalCode].filter(Boolean).join(' ')]
          .filter(Boolean)
          .join('\n'),
        WIDTH,
      )) {
        this.ensure(17);
        this.text(line, LEFT, this.y);
        this.y += 16;
      }
      this.y += 14;
    }
    // A job has no due date; quotes and invoices show theirs.
    const dates = this.data.kind === 'job' ? [] : [`Due: ${this.date(this.data.dueAt)}`];
    if (this.data.issuedAt)
      dates.push(`${this.data.kind === 'invoice' ? 'Issued' : 'Sent'}: ${this.date(this.data.issuedAt)}`);
    if (this.data.approvedAt) dates.push(`Approved: ${this.date(this.data.approvedAt)}`);
    if (dates.length) {
      this.ensure(38);
      this.text(dates.join('   |   '), LEFT, this.y, 8, { color: COLORS.muted });
      this.y += 30;
    }
  }
  /** client-facing custom fields, each name beside its value. */
  details() {
    const fields = this.data.customFields ?? [];
    if (!fields.length) return;
    this.section('Details');
    for (const field of fields) {
      const names = this.wrap(field.name, 170, 9),
        values = this.wrap(field.value, 330, 9);
      for (let i = 0; i < Math.max(names.length, values.length); i++) {
        this.ensure(17);
        if (names[i]) this.text(names[i], LEFT, this.y, 9, { color: COLORS.muted });
        if (values[i]) this.text(values[i], 221, this.y, 9);
        this.y += 15;
      }
    }
    this.y += 16;
  }
  sources() {
    const sources = this.data.sourceJobs ?? [];
    if (!sources.length) return;
    this.section('Services covered');
    for (const source of sources) {
      const address = source.serviceAddress
        ? [
            source.serviceAddress.name,
            source.serviceAddress.address,
            [source.serviceAddress.city, source.serviceAddress.postalCode].filter(Boolean).join(' '),
          ]
            .filter(Boolean)
            .join(', ')
        : source.snapshotOrigin === 'LEGACY_UNKNOWN'
          ? 'Historical service address not recorded'
          : 'No service property';
      const lines = this.wrap(
        `${source.jobNumber == null ? 'Historical service' : `Job #${source.jobNumber}`} | ${address}`,
        360,
      );
      for (const charge of source.charges)
        if (charge.periodStart && charge.periodEnd)
          lines.push(
            `Service period: ${this.date(charge.periodStart)} to ${this.date(charge.periodEnd)} (end excluded)`,
          );
      lines.push(
        `Subtotal ${this.money(source.subtotalCents)} | Discount ${this.money(source.discountCents)} | Tax ${this.money(source.taxCents)}`,
      );
      for (const [index, line] of lines.entries()) {
        this.ensure(17);
        this.text(line, LEFT, this.y, index ? 8.5 : 9.5, index ? { color: COLORS.muted } : { bold: true });
        if (!index) this.fit(this.money(source.totalCents), 421, this.y, 130, 9, true);
        this.y += 16;
      }
      this.y += 6;
    }
    for (const line of this.wrap(
      'Each job keeps its own discount and rounded tax. The invoice total is the sum of these job amounts.',
      WIDTH,
      8,
    )) {
      this.ensure(15);
      this.text(line, LEFT, this.y, 8, { color: COLORS.muted });
      this.y += 14;
    }
    this.y += 16;
  }
  /** The quote's client view decides which columns and totals the client sees. */
  get view() {
    const view = this.data.clientView;
    return {
      showQuantities: view?.showQuantities !== false,
      showUnitPrices: view?.showUnitPrices !== false,
      showLineTotals: view?.showLineTotals !== false,
      showTotals: view?.showTotals !== false,
    };
  }
  itemHeader() {
    this.ensure(40);
    this.pdf.rect(LEFT, this.y, WIDTH, 26).fill(this.headerColor);
    const view = this.view;
    // A progress invoice lists each item's total and the share due on this invoice.
    const columns = this.data.progress
      ? ([
          ['SERVICE / PRODUCT', 52, true],
          ['QTY', 291, true],
          ['ITEM TOTAL', 382, true],
          ['DUE THIS INVOICE', 472, true],
        ] as const)
      : ([
          ['SERVICE / PRODUCT', 52, true],
          ['QTY', 291, view.showQuantities],
          ['UNIT PRICE', 333, view.showUnitPrices],
          ['TAX', 415, true],
          ['AMOUNT', 493, view.showLineTotals],
        ] as const);
    for (const [label, x, shown] of columns)
      if (shown) this.text(label, x, this.y + 8, 7, { bold: true, color: this.onHeader });
    this.y += 26;
  }
  items() {
    this.itemHeader();
    if (!this.data.lineItems.length) {
      this.text('No line items.', LEFT + 8, this.y + 12, 9, { color: COLORS.muted });
      this.y += 40;
    }
    for (const [index, item] of this.data.lineItems.entries()) {
      const lines = this.wrap(item.name, 230, 9.5);
      if (item.serviceDate) lines.push(`Service date: ${this.date(item.serviceDate)}`);
      // Optional quote items carry the client-hub label; items left out stay visible but greyed and outside the totals.
      const excluded = item.optional === true && item.selected === false;
      const color = excluded ? COLORS.muted : undefined;
      let offset = 0;
      while (offset < lines.length) {
        if (this.y + 34 > BOTTOM) {
          this.addPage();
          this.itemHeader();
        }
        const count = Math.min(lines.length - offset, Math.max(1, Math.floor((BOTTOM - this.y - 18) / 15)));
        const height = 18 + count * 15;
        if (index % 2 === 0) this.pdf.rect(LEFT, this.y, WIDTH, height).fill(COLORS.pale);
        for (let i = 0; i < count; i++) this.text(lines[offset + i], LEFT + 8, this.y + 8 + i * 15, 9.5, { color });
        if (offset === 0 && this.data.progress) {
          this.fit(item.quantity, 286, this.y + 9, 35, 9, false, color);
          this.fit(this.money(item.totalCents), 330, this.y + 9, 100, 8.5, false, color);
          this.fit(this.money(item.dueCents ?? 0), 447, this.y + 9, 96, 8.5, true, color);
        } else if (offset === 0) {
          const view = this.view;
          if (view.showQuantities) this.fit(item.quantity, 286, this.y + 9, 35, 9, false, color);
          if (view.showUnitPrices) this.fit(this.money(item.unitPriceCents), 327, this.y + 9, 79, 8.5, false, color);
          this.text(item.unitPriceCents < 0 ? 'Discount' : item.taxable ? 'Yes' : 'No', 417, this.y + 9, 8, { color });
          if (view.showLineTotals) this.fit(this.money(item.totalCents), 447, this.y + 9, 96, 8.5, true, color);
          if (item.optional)
            this.text(excluded ? 'NOT INCLUDED' : 'OPTIONAL', 447, this.y + 22, 6.5, {
              width: 96,
              align: 'right',
              bold: true,
              color: COLORS.muted,
            });
        }
        this.pdf
          .moveTo(LEFT, this.y + height)
          .lineTo(RIGHT, this.y + height)
          .lineWidth(0.4)
          .strokeColor(COLORS.line)
          .stroke();
        this.y += height;
        offset += count;
      }
    }
    if (this.data.lineItems.some((item) => item.optional && item.selected === false)) {
      this.ensure(24);
      this.text(
        `Items marked not included are not part of the ${this.label.toLowerCase()} total.`,
        LEFT + 8,
        this.y + 8,
        8,
        { color: COLORS.muted },
      );
      this.y += 18;
    }
    this.y += 18;
  }
  totals() {
    if (this.data.kind === 'quote' && !this.view.showTotals) {
      // Client view without totals: only a required deposit is stated.
      const deposit = this.data.depositCents ?? 0;
      if (deposit) {
        this.ensure(30);
        this.text('Required deposit', 296, this.y, 9, { color: COLORS.muted });
        this.fit(this.money(deposit), 421, this.y, 130, 9, true);
        this.y += 30;
        this.depositLanguage();
      }
      return;
    }
    // A named tax shows each of its rates, with amounts that add up to the document's tax.
    const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
    const taxRows: [string, number][] = this.data.taxComponents?.length
      ? taxLines(this.data.taxCents, this.data.taxComponents).map((line) => [
          `${line.name} (${percent(line.rateBps)})`,
          line.cents,
        ])
      : [[`Tax (${percent(this.data.taxBps)})`, this.data.taxCents]];
    const discountRow: [string, number] = [
      this.data.discountBps ? `Discount (${percent(this.data.discountBps)})` : 'Discount',
      -this.data.discountCents,
    ];
    const rows: [string, number][] = [
      ['Subtotal', this.data.subtotalCents],
      ...(this.data.discountCents ? [discountRow] : []),
      ...taxRows,
    ];
    const deposits = this.data.depositCents ?? 0;
    // Deposits applied to an invoice are shown apart from recorded payments; both reduce the balance.
    if (this.data.kind === 'invoice')
      rows.push(
        ['Invoice total', this.data.totalCents],
        ...(deposits ? [['Deposits applied', deposits] as [string, number]] : []),
        ['Recorded payments', (this.data.paidCents ?? 0) - deposits],
      );
    this.ensure(rows.length * 22 + 84);
    for (const [label, value] of rows) {
      this.text(label, 296, this.y, 9, { color: COLORS.muted });
      this.fit(this.money(value), 421, this.y, 130, 9);
      this.y += 22;
    }
    const balance = ['VOID', 'CLOSED'].includes(this.data.status)
      ? 0
      : this.data.totalCents - (this.data.paidCents ?? 0);
    const finalValue = this.data.kind === 'invoice' ? balance : this.data.totalCents;
    this.pdf.roundedRect(286, this.y, 265, 38, 4).fill(this.headerColor);
    this.text(this.data.kind === 'invoice' ? 'Balance due' : `${this.label} total`, 298, this.y + 12, 10, {
      bold: true,
      color: this.onHeader,
    });
    const total = this.money(finalValue);
    this.text(total, 412, this.y + 12, Math.min(11, (11 * 127) / Math.max(127, this.measure(total, 11, true))), {
      width: 127,
      align: 'right',
      bold: true,
      color: this.onHeader,
    });
    this.y += 56;
    // A quote's required deposit follows its total.
    if (this.data.kind === 'quote' && deposits) {
      this.text('Required deposit', 296, this.y - 6, 9, { color: COLORS.muted });
      this.fit(this.money(deposits), 421, this.y - 6, 130, 9, true);
      this.y += 22;
      this.depositLanguage();
    }
    // The client's account balance and the date a paid invoice was paid.
    if (
      this.data.kind === 'invoice' &&
      this.data.clientView?.showAccountBalance &&
      this.data.accountBalanceCents !== undefined &&
      this.data.accountBalanceCents !== null
    ) {
      this.ensure(24);
      this.text('Account balance', 296, this.y - 6, 9, { color: COLORS.muted });
      this.fit(this.money(this.data.accountBalanceCents), 421, this.y - 6, 130, 9, true);
      this.y += 22;
    }
    if (
      this.data.kind === 'invoice' &&
      this.data.brand?.invoicePaidDate &&
      this.data.status === 'PAID' &&
      this.data.paidAt
    ) {
      this.ensure(24);
      this.text(`Paid on ${this.date(this.data.paidAt)}`, 296, this.y - 6, 9, { bold: true, color: COLORS.ink });
      this.y += 22;
    }
  }
  /** Deposit language: the company's words under a quote's required deposit. */
  depositLanguage() {
    const text = this.data.brand?.quoteDepositText;
    if (!text) return;
    for (const line of this.wrap(text, 255, 8)) {
      this.ensure(14);
      this.text(line, 296, this.y - 6, 8, { color: COLORS.muted });
      this.y += 12;
    }
    this.y += 8;
  }
  /** Show client signature line: a line to sign on a printed quote or job (not when a signature was captured). */
  signatureLine() {
    const wanted =
      this.data.kind === 'quote'
        ? this.data.clientView?.showSignatureLine === true
        : this.data.kind === 'job' && this.data.brand?.jobSignatureLine === true && !this.data.signature;
    if (!wanted) return;
    this.section('Client signature');
    this.ensure(56);
    this.pdf
      .moveTo(LEFT, this.y + 30)
      .lineTo(LEFT + 300, this.y + 30)
      .moveTo(LEFT + 340, this.y + 30)
      .lineTo(RIGHT, this.y + 30)
      .lineWidth(0.7)
      .strokeColor(COLORS.ink)
      .stroke();
    this.text('Signature', LEFT, this.y + 36, 8, { color: COLORS.muted });
    this.text('Date', LEFT + 340, this.y + 36, 8, { color: COLORS.muted });
    this.y += 64;
  }
  /** The client message closes the quote; the contract/disclaimer follows in smaller type at the bottom left. */
  notes() {
    if (this.data.clientMessage) {
      this.section('Message');
      for (const line of this.wrap(this.data.clientMessage, WIDTH)) {
        this.ensure(17);
        this.text(line, LEFT, this.y);
        this.y += 15;
      }
      this.y += 16;
    }
    if (this.data.disclaimer) {
      // The contract/disclaimer at the bottom follows the footer size.
      const size = this.footerSize + 1;
      this.section('Contract / disclaimer');
      for (const line of this.wrap(this.data.disclaimer, 330, size)) {
        this.ensure(size + 6);
        this.text(line, LEFT, this.y, size, { color: COLORS.muted });
        this.y += size + 4;
      }
      this.y += 16;
    }
  }
  /** The work's payment schedule: each payment's status, share of the job, description and total. */
  schedule() {
    const progress = this.data.progress;
    if (!progress) {
      this.quoteSchedule();
      return;
    }
    this.section(`Payment schedule · job #${progress.jobNumber} · ${this.money(progress.jobTotalCents)}`);
    const labels = {
      PAID: 'Paid',
      AWAITING_PAYMENT: 'Awaiting payment',
      UPCOMING: 'Upcoming',
      CLOSED: 'Closed',
    } as const;
    for (const row of progress.schedule) {
      // Long descriptions wrap rather than shrink.
      const lines = this.wrap(
        `${row.position}. ${row.description}${row.current ? ' (this invoice)' : ''}`,
        230,
        9,
        row.current,
      );
      this.ensure(lines.length * 12 + 6);
      lines.forEach((line, index) => this.text(line, LEFT, this.y + index * 12, 9, { bold: row.current }));
      if (row.percentBps !== null)
        this.text(`${Number((row.percentBps / 100).toFixed(2))}%`, 290, this.y, 8.5, { color: COLORS.muted });
      this.text(labels[row.status], 340, this.y, 8.5, { color: COLORS.muted });
      this.fit(this.money(row.totalCents), 421, this.y, 130, 9, row.current);
      this.y += Math.max(16, lines.length * 12 + 4);
    }
    this.y += 14;
  }
  /** A quote's payment schedule: each installment's description, share and amount of the quote total. */
  quoteSchedule() {
    const schedule = this.data.paymentSchedule;
    if (!schedule?.scheduled) return;
    this.section(`Payment schedule · ${this.money(schedule.quoteTotalCents)}`);
    for (const row of schedule.installments) {
      const lines = this.wrap(`${row.position}. ${row.description}${row.deposit ? ' (required deposit)' : ''}`, 280, 9);
      this.ensure(lines.length * 12 + 6);
      lines.forEach((line, index) => this.text(line, LEFT, this.y + index * 12, 9));
      this.text(row.kind === 'PERCENT' ? `${Number((row.value / 100).toFixed(2))}%` : 'Fixed', 340, this.y, 8.5, {
        color: COLORS.muted,
      });
      this.fit(this.money(row.amountCents), 421, this.y, 130, 9);
      this.y += Math.max(16, lines.length * 12 + 4);
    }
    this.y += 14;
  }
  /** The client's signature closes a signed job PDF. */
  signatureBlock() {
    const signature = this.data.signature;
    if (!signature) return;
    this.ensure(130);
    this.section('Client signature');
    this.pdf.rect(LEFT, this.y, 240, 80).lineWidth(0.6).stroke(COLORS.muted);
    this.pdf.image(signature.image, LEFT + 8, this.y + 6, { fit: [224, 68] });
    this.y += 90;
    this.wrap(`Signed by ${signature.signerName}`, 240, 9, true).forEach((line, index) =>
      this.text(line, LEFT, this.y + index * 12, 9, { bold: true }),
    );
    this.y += Math.max(0, this.wrap(`Signed by ${signature.signerName}`, 240, 9, true).length - 1) * 12;
    this.text(
      `${this.date(signature.signedAt)} · ${new Intl.DateTimeFormat('en-GB', { timeZone: this.data.company.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(signature.signedAt)} (${this.data.company.timeZone})`,
      LEFT,
      this.y + 14,
      8.5,
      { color: COLORS.muted },
    );
    this.y += 40;
  }
  /** The tax registration appears at the bottom of invoices. */
  registration() {
    if (this.data.kind !== 'invoice' || !this.data.company.taxRegistration) return;
    this.ensure(28);
    this.y += 6;
    this.text(this.data.company.taxRegistration, LEFT, this.y, 8.5, { bold: true, color: COLORS.muted });
    this.y += 20;
  }
  payments() {
    if (!this.data.payments?.length) return;
    this.section('Payment history');
    // Payments as received and the refunds of them, by date, so the list adds up to the recorded payments above.
    const method = (value: string) => value.replace(/_/g, ' ').toLowerCase();
    const rows = this.data.payments
      .flatMap((payment) => [
        { date: payment.createdAt, label: method(payment.method), cents: payment.amountCents },
        ...(payment.refunds ?? []).map((refund) => ({
          date: refund.refundedAt,
          label: `refund (${method(refund.method)})`,
          cents: -refund.amountCents,
        })),
      ])
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    for (const row of rows) {
      this.ensure(25);
      this.text(this.date(row.date), LEFT, this.y, 8.5);
      this.text(row.label, 211, this.y, 8.5);
      this.fit(this.money(row.cents), 421, this.y, 130, 8.5);
      this.y += 24;
    }
  }
  /** The footer text size (small keeps the original 7 pt). */
  get footerSize() {
    return FOOTER_TEXT[this.data.brand?.footerSize ?? 'SMALL'];
  }
  footer() {
    const pages = this.pdf.bufferedPageRange(),
      size = this.footerSize;
    for (let i = 0; i < pages.count; i++) {
      this.pdf.switchToPage(pages.start + i);
      this.pdf.moveTo(LEFT, 801).lineTo(RIGHT, 801).lineWidth(0.6).strokeColor(COLORS.line).stroke();
      this.text(`Generated ${this.date(this.data.generatedAt)} | ${this.data.company.currency}`, LEFT, 811, size, {
        color: COLORS.muted,
      });
      this.text(`Page ${i + 1} of ${pages.count}`, 430, 811, size, { width: 121, align: 'right', color: COLORS.muted });
    }
  }
  /**
   * A tear-off stub at the bottom of the last page of an invoice with a balance: who and what the payment is for, the
   * balance due, a line for the amount enclosed and where to send it.
   */
  paymentStub() {
    if (!paymentStubWanted(this.data)) return;
    const top = PAYMENT_STUB.top,
      number = `#${String(this.data.number).padStart(4, '0')}`;
    if (this.y > top - 12) this.addPage();
    this.pdf.save();
    this.pdf
      .moveTo(LEFT, top)
      .lineTo(RIGHT, top)
      .lineWidth(0.8)
      .dash(5, { space: 4 })
      .strokeColor(COLORS.muted)
      .stroke();
    this.pdf.undash().restore();
    const notice = 'Detach and return this portion with your payment';
    this.text(notice, LEFT + (WIDTH - this.measure(notice, 7.5)) / 2, top + 6, 7.5, { color: COLORS.muted });
    this.text('PAYMENT STUB', LEFT, top + 28, 11, { bold: true, color: COLORS.ink });
    const balance = this.data.totalCents - (this.data.paidCents ?? 0);
    const rows: [string, string, boolean][] = [
      ['Client', this.wrap(this.data.client.name, 130, 9)[0], false],
      ['Invoice', number, false],
      ['Due date', this.date(this.data.dueAt), false],
      ['Balance due', this.money(balance), true],
    ];
    let y = top + 32;
    for (const [label, value, bold] of rows) {
      this.text(label, 330, y, 8.5, { color: COLORS.muted });
      this.text(value, 421, y, 9, { width: 130, align: 'right', bold });
      y += 18;
    }
    this.text('Amount enclosed', 330, y + 4, 8.5, { color: COLORS.muted });
    this.pdf
      .moveTo(421, y + 16)
      .lineTo(RIGHT, y + 16)
      .lineWidth(0.7)
      .strokeColor(COLORS.ink)
      .stroke();
    const remit = PAYMENT_STUB.remitTo,
      company = this.data.company;
    this.text('REMIT TO', remit.x, remit.y - 16, 7.5, { bold: true, color: COLORS.muted });
    const lines = [
      ...this.wrap(company.name, remit.width, 10, true).map((text) => ({ text, bold: true })),
      ...(company.address ? this.wrap(company.address, remit.width, 9.5) : []).map((text) => ({ text, bold: false })),
    ];
    lines
      .slice(0, 5)
      .forEach((line, index) =>
        this.text(line.text, remit.x, remit.y + index * 13.5, line.bold ? 10 : 9.5, { bold: line.bold }),
      );
    this.text(`Please write invoice ${number} on your payment.`, LEFT, top + 228, 8, { color: COLORS.muted });
  }
}

export async function renderDocumentPdf(data: PublicDocument): Promise<Buffer> {
  for (const amount of [
    data.subtotalCents,
    data.discountCents,
    data.taxCents,
    data.totalCents,
    data.paidCents ?? 0,
    data.depositCents ?? 0,
    ...(data.kind === 'invoice' ? [(data.paidCents ?? 0) - (data.depositCents ?? 0)] : []),
    ...(data.payments ?? []).flatMap((p) => [p.amountCents, ...(p.refunds ?? []).map((refund) => refund.amountCents)]),
    ...(data.sourceJobs ?? []).flatMap((source) => [
      source.subtotalCents,
      source.discountCents,
      source.taxCents,
      source.totalCents,
    ]),
  ]) {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('Document contains invalid monetary amounts');
  }
  // A discount line item has a negative unit price and a line total of the same sign (or zero).
  for (const item of data.lineItems) {
    if (
      !Number.isSafeInteger(item.unitPriceCents) ||
      !Number.isSafeInteger(item.totalCents) ||
      (item.unitPriceCents < 0 ? item.totalCents > 0 : item.totalCents < 0)
    )
      throw new Error('Document contains invalid monetary amounts');
    if (
      item.dueCents !== undefined &&
      item.dueCents !== null &&
      (!Number.isSafeInteger(item.dueCents) ||
        Math.abs(item.dueCents) > Math.abs(item.totalCents) ||
        item.dueCents * item.totalCents < 0)
    )
      throw new Error('Document contains invalid monetary amounts');
  }
  const canvas = new Canvas(data);
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolveBuffer, reject) => {
    canvas.pdf.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    canvas.pdf.on('end', () => resolveBuffer(Buffer.concat(chunks)));
    canvas.pdf.on('error', reject);
  });
  try {
    canvas.addPage();
    canvas.parties();
    canvas.details();
    canvas.sources();
    canvas.items();
    canvas.totals();
    canvas.schedule();
    canvas.signatureBlock();
    canvas.signatureLine();
    canvas.notes();
    canvas.payments();
    canvas.registration();
    canvas.paymentStub();
    canvas.footer();
    canvas.pdf.end();
  } catch (error) {
    canvas.pdf.destroy();
    throw error;
  }
  return completed;
}

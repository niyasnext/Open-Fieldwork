import PDFDocument from 'pdfkit';
import { openSync, Font } from 'fontkit';
import { resolve } from 'node:path';
import { dateLocale, documentDateOptions, hourCycle } from '../operations/company-settings';
import type { ChecklistAnswer, ChecklistDefinition, ChecklistProgress } from './checklist-policy';

export interface ChecklistPdfModel {
  company: {
    name: string;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    timeZone: string;
    dateFormat?: string | null;
    timeFormat?: string | null;
  };
  title: string;
  description: string | null;
  revision: number;
  target: {
    type: 'VISIT' | 'ASSESSMENT';
    label: string;
    scheduledAt: Date | null;
    clientName: string;
    serviceAddress: string | null;
  };
  submission: { id: string; version: number; savedAt: Date; savedBy: string };
  definition: ChecklistDefinition;
  answers: Record<string, ChecklistAnswer>;
  progress: ChecklistProgress;
  /** The company logo, a sealed PNG or JPEG, when it has one. */
  logo?: { bytes: Buffer; contentType: string } | null;
}

const LEFT = 44,
  RIGHT = 551,
  WIDTH = RIGHT - LEFT,
  BOTTOM = 777;
const colors = {
  ink: '#17372E',
  text: '#253B35',
  muted: '#61756D',
  line: '#DCE5E0',
  pale: '#F2F6F3',
  amber: '#865D16',
};
const fontRoot = resolve(__dirname, '../../assets/fonts');
const fontFiles = {
  regular: 'NotoSans-Regular.ttf',
  bold: 'NotoSans-Bold.ttf',
  devanagari: 'NotoSansDevanagari-Regular.ttf',
  tamil: 'NotoSansTamil-Regular.ttf',
};
type FontName = keyof typeof fontFiles;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
let fonts: Map<FontName, Font> | undefined;

export class ChecklistPdfError extends Error {
  readonly code = 'CHECKLIST_PDF_INVALID';
}
export const CHECKLIST_PDF_LIMITS = {
  totalBytes: 100 * 1024 * 1024,
  totalPixels: 25_000_000,
  dimension: 10_000,
  pages: 100,
  textCharacters: 200_000,
} as const;

function normalized(text: string) {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}
function fontRuns(value: string, bold = false) {
  if (!fonts)
    fonts = new Map(
      (Object.keys(fontFiles) as FontName[]).map((name) => {
        const font = openSync(resolve(fontRoot, fontFiles[name]));
        if (!('hasGlyphForCodePoint' in font)) throw new ChecklistPdfError('Invalid embedded font');
        return [name, font];
      }),
    );
  const result: Array<{ font: FontName; text: string }> = [];
  const choices: FontName[] = bold ? ['bold', 'devanagari', 'tamil'] : ['regular', 'devanagari', 'tamil'];
  for (const { segment } of graphemes.segment(normalized(value))) {
    const points = [...segment]
      .map((char) => char.codePointAt(0)!)
      .filter((point) => ![0x200c, 0x200d].includes(point));
    const font = choices.find((name) => points.every((point) => fonts!.get(name)!.hasGlyphForCodePoint(point)));
    if (!font)
      throw new ChecklistPdfError(
        'Checklist PDF supports Latin, Greek, Cyrillic, Devanagari and Tamil text; another script requires additional fonts',
      );
    if (result.at(-1)?.font === font) result.at(-1)!.text += segment;
    else result.push({ font, text: segment });
  }
  return result;
}

/** Inspect only binary headers before PDFKit can allocate decoded image memory. */
export function checklistImageSize(bytes: Buffer): { width: number; height: number } {
  let width = 0,
    height = 0;
  if (
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString('ascii', 12, 16) === 'IHDR'
  ) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset] !== 0xff) throw new ChecklistPdfError('Invalid JPEG marker');
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) throw new ChecklistPdfError('Truncated JPEG image');
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        if (length < 8) throw new ChecklistPdfError('Invalid JPEG dimensions');
        height = bytes.readUInt16BE(offset + 3);
        width = bytes.readUInt16BE(offset + 5);
        break;
      }
      offset += length;
    }
  }
  if (
    !width ||
    !height ||
    width > CHECKLIST_PDF_LIMITS.dimension ||
    height > CHECKLIST_PDF_LIMITS.dimension ||
    width * height > CHECKLIST_PDF_LIMITS.totalPixels
  )
    throw new ChecklistPdfError('Checklist image format or dimensions exceed PDF limits');
  return { width, height };
}

export function formatChecklistDate(
  value: Date,
  company: Pick<ChecklistPdfModel['company'], 'timeZone' | 'dateFormat' | 'timeFormat'>,
  includeTime = false,
) {
  if (!Number.isFinite(value.getTime())) throw new ChecklistPdfError('Checklist PDF contains an invalid date');
  const locale = dateLocale(company.dateFormat, 'en-GB');
  const formattedDate = new Intl.DateTimeFormat(locale, {
    timeZone: company.timeZone,
    ...documentDateOptions(company.dateFormat),
  })
    .format(value)
    .replace(/\u202F|\u00A0/g, ' ');
  if (!includeTime) return formattedDate;
  const cycle = hourCycle(company.timeFormat);
  const timeOptions: Intl.DateTimeFormatOptions =
    cycle === 'h12'
      ? { hour: 'numeric', minute: '2-digit', hourCycle: cycle }
      : cycle === 'h23'
        ? { hour: '2-digit', minute: '2-digit', hourCycle: cycle }
        : { timeStyle: 'short' };
  const formattedTime = new Intl.DateTimeFormat(locale, {
    timeZone: company.timeZone,
    ...timeOptions,
  })
    .format(value)
    .replace(/\u202F|\u00A0/g, ' ');
  return `${formattedDate}, ${formattedTime}`;
}

class ChecklistCanvas {
  readonly pdf: PDFKit.PDFDocument;
  y = 0;
  private pages = 0;
  private totalCharacters = 0;
  constructor(readonly data: ChecklistPdfModel) {
    this.pdf = new PDFDocument({
      size: 'A4',
      margin: 44,
      bufferPages: true,
      autoFirstPage: false,
      info: {
        Title: data.title,
        Author: data.company.name,
        Creator: 'Open Fieldwork',
        CreationDate: data.submission.savedAt,
      },
    });
    for (const [name, file] of Object.entries(fontFiles)) this.pdf.registerFont(name, resolve(fontRoot, file));
  }
  width(text: string, size: number, bold = false) {
    return fontRuns(text, bold).reduce(
      (sum, run) => sum + this.pdf.font(run.font).fontSize(size).widthOfString(run.text),
      0,
    );
  }
  text(value: string, x: number, y: number, size = 9.5, bold = false, color = colors.text) {
    this.totalCharacters += value.length;
    if (this.totalCharacters > CHECKLIST_PDF_LIMITS.textCharacters)
      throw new ChecklistPdfError('Checklist PDF text exceeds its rendering limit');
    let position = x;
    for (const run of fontRuns(value, bold)) {
      this.pdf.font(run.font).fontSize(size).fillColor(color).text(run.text, position, y, { lineBreak: false });
      position += this.pdf.widthOfString(run.text);
    }
  }
  lines(value: string, width = WIDTH, size = 9.5, bold = false) {
    if (value.length > CHECKLIST_PDF_LIMITS.textCharacters)
      throw new ChecklistPdfError('Checklist answer exceeds its rendering limit');
    const result: string[] = [];
    for (const paragraph of normalized(value).split('\n')) {
      let current = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const next = current ? `${current} ${word}` : word;
        if (this.width(next, size, bold) <= width) {
          current = next;
          continue;
        }
        if (current) {
          result.push(current);
          current = '';
        }
        for (const { segment } of graphemes.segment(word)) {
          if (current && this.width(current + segment, size, bold) > width) {
            result.push(current);
            current = '';
          }
          current += segment;
        }
      }
      if (current || !paragraph) result.push(current);
    }
    return result.length ? result : [''];
  }
  date(value: Date, includeTime = false) {
    return formatChecklistDate(value, this.data.company, includeTime);
  }
  page() {
    if (++this.pages > CHECKLIST_PDF_LIMITS.pages) throw new ChecklistPdfError('Checklist PDF exceeds 100 pages');
    this.pdf.addPage();
    this.text('SERVICE CHECKLIST', LEFT, 32, 8, true, colors.ink);
    const heading = this.pages === 1 ? this.data.title : `${this.data.title} - continued`;
    this.y = 52;
    // A long title gets smaller, so that the header stays above y = 180.
    let size = 18,
      lines = this.lines(heading, WIDTH, size, true);
    while (this.y + lines.length * (size + 6) > 180 && size > 8) lines = this.lines(heading, WIDTH, --size, true);
    for (const line of lines) {
      this.text(line, LEFT, this.y, size, true, colors.ink);
      this.y += size + 6;
    }
    if (this.y > 180) throw new ChecklistPdfError('Checklist title is too long for the document header');
    this.pdf
      .moveTo(LEFT, this.y + 6)
      .lineTo(RIGHT, this.y + 6)
      .lineWidth(0.7)
      .strokeColor(colors.line)
      .stroke();
    this.y += 24;
  }
  ensure(height: number) {
    if (this.y + height > BOTTOM) this.page();
  }
  paragraph(value: string, options: { bold?: boolean; size?: number; color?: string; indent?: number } = {}) {
    const size = options.size ?? 9.5,
      indent = options.indent ?? 0,
      lineHeight = size + 5;
    for (const line of this.lines(value, WIDTH - indent, size, options.bold)) {
      this.ensure(lineHeight);
      this.text(line, LEFT + indent, this.y, size, options.bold, options.color);
      this.y += lineHeight;
    }
  }
  overview() {
    // The logo above the company name, fitted to 160 × 48 points; one that cannot be drawn is left out.
    if (this.data.logo) {
      try {
        this.ensure(56);
        this.pdf.image(this.data.logo.bytes, LEFT, this.y, { fit: [160, 48] });
        this.y += 56;
      } catch {
        /* the name still heads the record */
      }
    }
    this.paragraph(this.data.company.name, { bold: true, size: 11 });
    for (const line of [this.data.company.address, this.data.company.email, this.data.company.phone].filter(Boolean))
      this.paragraph(line!, { size: 8.5, color: colors.muted });
    this.y += 14;
    this.paragraph(`Prepared for: ${this.data.target.clientName}`, { bold: true });
    if (this.data.target.serviceAddress) this.paragraph(`Service address: ${this.data.target.serviceAddress}`);
    this.paragraph(
      `${this.data.target.type === 'VISIT' ? 'Visit' : 'Assessment'}: ${this.data.target.label} | ${this.data.target.scheduledAt ? `Scheduled ${this.date(this.data.target.scheduledAt)}` : 'Not yet scheduled'}`,
      { size: 8.5, color: colors.muted },
    );
    this.paragraph(
      `Saved ${this.date(this.data.submission.savedAt, true)} (${this.data.company.timeZone}) | Response ${this.data.submission.version} | Template revision ${this.data.revision}`,
      { size: 8, color: colors.muted },
    );
    this.y += 12;
    const { requiredCount, answeredRequiredCount } = this.data.progress;
    if (
      !Number.isSafeInteger(requiredCount) ||
      !Number.isSafeInteger(answeredRequiredCount) ||
      answeredRequiredCount < 0 ||
      answeredRequiredCount > requiredCount
    )
      throw new ChecklistPdfError('Checklist progress is invalid');
    const complete = answeredRequiredCount === requiredCount;
    this.paragraph(
      requiredCount
        ? `${complete ? 'Complete' : 'Incomplete'} - ${answeredRequiredCount} of ${requiredCount} required answers saved`
        : 'No required questions',
      { bold: true, color: complete ? colors.ink : colors.amber },
    );
    this.y += 10;
    if (this.data.description) {
      this.paragraph(this.data.description);
      this.y += 10;
    }
  }
  section(title: string) {
    const lines = this.lines(title, WIDTH - 18, 10, true);
    this.ensure(lines.length * 15 + 60);
    const height = lines.length * 15 + 16;
    this.pdf.rect(LEFT, this.y, WIDTH, height).fill(colors.pale);
    for (const [index, line] of lines.entries())
      this.text(line, LEFT + 9, this.y + 8 + index * 15, 10, true, colors.ink);
    this.y += height + 14;
  }
  footer() {
    const range = this.pdf.bufferedPageRange();
    for (let index = 0; index < range.count; index++) {
      this.pdf.switchToPage(range.start + index);
      this.pdf.moveTo(LEFT, 798).lineTo(RIGHT, 798).lineWidth(0.6).strokeColor(colors.line).stroke();
      this.text('Saved checklist response', LEFT, 810, 7, false, colors.muted);
      const number = `Page ${index + 1} of ${range.count}`;
      this.text(number, RIGHT - this.width(number, 7), 810, 7, false, colors.muted);
    }
  }
}

export async function renderChecklistPdf(
  data: ChecklistPdfModel,
  loadAsset: (id: string) => Promise<Buffer>,
): Promise<Buffer> {
  const canvas = new ChecklistCanvas(data);
  const chunks: Buffer[] = [];
  let totalBytes = 0,
    totalPixels = 0,
    outputBytes = 0;
  const usedImages = new Map<string, { bytes: Buffer; width: number; height: number }>();
  const completed = new Promise<Buffer>((resolveBuffer, reject) => {
    canvas.pdf.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > CHECKLIST_PDF_LIMITS.totalBytes)
        canvas.pdf.destroy(new ChecklistPdfError('Checklist PDF exceeds its output size limit'));
      else chunks.push(Buffer.from(chunk));
    });
    canvas.pdf.on('end', () => resolveBuffer(Buffer.concat(chunks)));
    canvas.pdf.on('error', reject);
  });
  // Rendering can fail synchronously before the stream finishes; handle both paths.
  void completed.catch(() => undefined);
  async function loadImage(id: string) {
    let image = usedImages.get(id);
    if (!image) {
      const bytes = await loadAsset(id);
      if (!Buffer.isBuffer(bytes) || !bytes.length) throw new ChecklistPdfError('Saved checklist image is unavailable');
      totalBytes += bytes.length;
      if (totalBytes > CHECKLIST_PDF_LIMITS.totalBytes)
        throw new ChecklistPdfError('Checklist images exceed the aggregate byte limit');
      const dimensions = checklistImageSize(bytes);
      image = { bytes, ...dimensions };
      usedImages.set(id, image);
    }
    return image;
  }
  function imageLayout(image: { width: number; height: number }, signature: boolean) {
    const maxHeight = signature ? 120 : 260,
      maxWidth = signature ? 300 : WIDTH - 20;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
    return { width: image.width * scale, height: image.height * scale };
  }
  async function drawImage(id: string, signature: boolean) {
    const image = await loadImage(id);
    totalPixels += image.width * image.height;
    if (totalPixels > CHECKLIST_PDF_LIMITS.totalPixels)
      throw new ChecklistPdfError('Checklist images exceed the aggregate pixel limit');
    const { width, height } = imageLayout(image, signature);
    canvas.ensure(height + 22);
    canvas.pdf.image(image.bytes, LEFT + 10, canvas.y + 5, { width, height });
    canvas.pdf
      .rect(LEFT + 9, canvas.y + 4, width + 2, height + 2)
      .lineWidth(0.5)
      .strokeColor(colors.line)
      .stroke();
    canvas.y += height + 22;
  }
  try {
    canvas.page();
    canvas.overview();
    let fieldCount = 0;
    for (const section of data.definition.sections) {
      canvas.section(section.title);
      for (const field of section.fields) {
        if (++fieldCount > 500) throw new ChecklistPdfError('Checklist exceeds its PDF field limit');
        const answer = data.answers[field.id];
        const label = `${field.label}${field.required ? ' (required)' : ''}`;
        const firstImageId =
          answer && typeof answer === 'object'
            ? 'assetIds' in answer
              ? answer.assetIds[0]
              : answer.assetId
            : undefined;
        const imageHeight = firstImageId
          ? imageLayout(await loadImage(firstImageId), field.type === 'SIGNATURE').height
          : 0;
        const labelHeight = canvas.lines(label, WIDTH, 9.5, true).length * 14.5;
        const descriptionHeight = field.description ? canvas.lines(field.description, WIDTH, 8).length * 13 : 0;
        canvas.ensure(firstImageId ? imageHeight + labelHeight + descriptionHeight + 65 : 65);
        canvas.paragraph(label, { bold: true });
        if (field.description) canvas.paragraph(field.description, { size: 8, color: colors.muted });
        if (answer === undefined || answer === null || answer === '')
          canvas.paragraph('Not answered', { color: colors.muted, indent: 10 });
        else if (field.type === 'IMAGE' && typeof answer === 'object' && 'assetIds' in answer) {
          const ids = answer.assetIds as string[];
          if (!ids.length) canvas.paragraph('No images saved', { color: colors.muted, indent: 10 });
          for (const [index, id] of ids.entries()) {
            canvas.ensure(imageLayout(await loadImage(id), false).height + 35);
            canvas.paragraph(`Photo ${index + 1}`, { size: 8, color: colors.muted, indent: 10 });
            await drawImage(id, false);
          }
        } else if (field.type === 'SIGNATURE' && typeof answer === 'object' && 'assetId' in answer) {
          await drawImage(answer.assetId as string, true);
          canvas.paragraph(`Signed by: ${String(answer.signerName)}`, { indent: 10 });
          canvas.paragraph('Recorded acknowledgement', { size: 7.5, color: colors.muted, indent: 10 });
        } else if (typeof answer === 'boolean') canvas.paragraph(answer ? 'Checked' : 'Not checked', { indent: 10 });
        else if (typeof answer === 'string' || (typeof answer === 'number' && Number.isFinite(answer)))
          canvas.paragraph(String(answer), { indent: 10 });
        else throw new ChecklistPdfError('Checklist contains an invalid saved answer');
        canvas.y += 16;
      }
      canvas.y += 8;
    }
    canvas.footer();
    canvas.pdf.end();
    return await completed;
  } catch (error) {
    canvas.pdf.destroy();
    throw error instanceof ChecklistPdfError
      ? error
      : new ChecklistPdfError(error instanceof Error ? error.message : 'Checklist PDF could not be rendered');
  }
}

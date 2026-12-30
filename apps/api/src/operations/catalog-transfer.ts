import { BadRequestException, Body, ConflictException, Controller, Get, Header, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma, Product } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { csvLines } from '../common/csv';
import { bookingDefaults, catalogEditor, noBooking, type BookingDefaults } from './catalog-policy';

type Tx = Prisma.TransactionClient;

/**
 * The catalog exports to CSV and imports from a CSV in the same format (Name, Description, Unit Price, Unit Cost,
 * Taxable, Category, Active). Re-importing with "Update existing items" overwrites items of the same name; without it
 * they are skipped. A column the file does not have keeps the items' values. The online-booking columns (Bookable,
 * Duration mins, Quantity enabled, Minimum quantity, Maximum quantity) are imported and exported too; a blank booking
 * cell keeps the item's value, and new items start without booking defaults.
 */
export const catalogHeadings = [
  'Name',
  'Description',
  'Unit Price',
  'Unit Cost',
  'Taxable',
  'Category',
  'Active',
  'Bookable',
  'Duration mins',
  'Quantity enabled',
  'Minimum quantity',
  'Maximum quantity',
] as const;
type Field =
  | 'name'
  | 'description'
  | 'unitPrice'
  | 'unitCost'
  | 'taxable'
  | 'category'
  | 'active'
  | 'bookable'
  | 'durationMins'
  | 'quantityEnabled'
  | 'minQuantity'
  | 'maxQuantity';
const headingFields: Record<string, Field> = {
  name: 'name',
  description: 'description',
  'unit price': 'unitPrice',
  price: 'unitPrice',
  'unit cost': 'unitCost',
  cost: 'unitCost',
  taxable: 'taxable',
  category: 'category',
  type: 'category',
  active: 'active',
};
const bookingHeadingFields: Record<string, Field> = {
  bookable: 'bookable',
  'duration mins': 'durationMins',
  duration: 'durationMins',
  'quantity enabled': 'quantityEnabled',
  'minimum quantity': 'minQuantity',
  'maximum quantity': 'maxQuantity',
};
export const maxCatalogRows = 5000;
const heading = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
export const catalogKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Undoes the export's spreadsheet-formula guard (a leading apostrophe before = + - @). */
const unguard = (value: string) => (/^'[\s]*[=+@-]/.test(value) ? value.slice(1) : value);

/** Which column holds each field, the columns that are not imported, and problems with the headings. */
export function catalogColumns(headers: string[]) {
  const at: Partial<Record<Field, number>> = {},
    ignored: string[] = [],
    problems: string[] = [];
  headers.forEach((raw, index) => {
    const key = heading(raw),
      field = headingFields[key] ?? bookingHeadingFields[key];
    if (field && at[field] === undefined) at[field] = index;
    else if (field) problems.push(`“${raw.trim()}” appears twice.`);
    else if (raw.trim()) ignored.push(raw.trim());
  });
  if (at.name === undefined) problems.push('The file needs a Name column.');
  if (at.unitPrice === undefined) problems.push('The file needs a Unit Price column.');
  return { at, ignored, problems };
}

/**
 * 1250.50, 1,250.50, 1 250.50 or, as in India, 1,25,000.50. Anything else, such as a decimal comma, is refused, because
 * reading it another way would change the price.
 */
const amount = /^(\d+|[1-9]\d{0,2}([, ])\d{3}(\2\d{3})*|[1-9]\d?(,\d{2})+,\d{3})(\.\d{1,2})?$/;
const money = (raw: string) => {
  if (!raw) return { cents: null as number | null, problem: null as string | null };
  if (/[^\d.,\s]/.test(raw))
    return {
      cents: null,
      problem: raw.includes('-') ? 'must be zero or more' : 'must be a number without a currency symbol',
    };
  if (!amount.test(raw.replace(/\s/g, ' ')))
    return { cents: null, problem: 'must be a number with at most two decimals, written like 1250.50 or 1,250.50' };
  const cents = Math.round(Number(raw.replace(/[,\s]/g, '')) * 100);
  return cents > 100000000 ? { cents: null, problem: 'is above 1,000,000.00' } : { cents, problem: null };
};
const flag = (raw: string, fallback: boolean) => {
  const value = raw.trim().toLowerCase();
  if (!value) return { value: fallback, problem: null as string | null };
  if (['true', 'yes', 'y', '1'].includes(value)) return { value: true, problem: null };
  if (['false', 'no', 'n', '0'].includes(value)) return { value: false, problem: null };
  return { value: fallback, problem: 'must be TRUE or FALSE' };
};

export type CatalogRow = {
  line: number;
  name: string;
  errors: string[];
  item: {
    name: string;
    description: string | null;
    type: 'SERVICE' | 'PRODUCT';
    unitPriceCents: number;
    unitCostCents: number | null;
    taxable: boolean;
    active: boolean;
    booking: Partial<BookingDefaults>;
  } | null;
};

/** One row through the import rules: price required and numeric; Taxable blank means taxable; Category blank means Product. */
export function readCatalogRow(at: Partial<Record<Field, number>>, cells: string[], index: number): CatalogRow {
  const get = (field: Field) => (at[field] === undefined ? '' : unguard((cells[at[field]!] ?? '').trim()));
  const errors: string[] = [];
  const name = get('name').replace(/\s+/g, ' ');
  if (!name) errors.push('Name is empty.');
  else if (name.length > 500) errors.push('Name is longer than 500 characters.');
  const description = get('description') || null;
  if (description && description.length > 5000) errors.push('Description is longer than 5,000 characters.');
  const price = money(get('unitPrice')),
    cost = money(get('unitCost'));
  if (price.problem) errors.push(`Unit Price ${price.problem}.`);
  else if (price.cents === null) errors.push('Unit Price is empty.');
  if (cost.problem) errors.push(`Unit Cost ${cost.problem}.`);
  const category = get('category').toLowerCase();
  if (category && category !== 'product' && category !== 'service') errors.push('Category must be Product or Service.');
  const taxable = flag(get('taxable'), true),
    active = flag(get('active'), true);
  if (taxable.problem) errors.push(`Taxable ${taxable.problem}.`);
  if (active.problem) errors.push(`Active ${active.problem}.`);
  // Only the booking cells that are filled in change the item.
  const booking: Partial<BookingDefaults> = {};
  const bookable = get('bookable'),
    quantities = get('quantityEnabled'),
    minutes = get('durationMins');
  if (bookable) {
    const value = flag(bookable, false);
    if (value.problem) errors.push(`Bookable ${value.problem}.`);
    else booking.bookable = value.value;
  }
  if (minutes) {
    const value = Number(minutes);
    if (!/^\d+$/.test(minutes) || value < 15 || value > 720 || value % 15)
      errors.push('Duration mins must be 15 to 720 in steps of 15.');
    else booking.bookingMinutes = value;
  }
  if (quantities) {
    const value = flag(quantities, false);
    if (value.problem) errors.push(`Quantity enabled ${value.problem}.`);
    else booking.allowQuantity = value.value;
  }
  for (const [field, label] of [
    ['minQuantity', 'Minimum quantity'],
    ['maxQuantity', 'Maximum quantity'],
  ] as const) {
    const cell = get(field);
    if (!cell) continue;
    const value = Number(cell);
    if (!/^\d+$/.test(cell) || value < 1 || value > 99) errors.push(`${label} must be a whole number from 1 to 99.`);
    else booking[field] = value;
  }
  return {
    line: index + 2,
    name,
    errors,
    item: errors.length
      ? null
      : {
          name,
          description,
          type: category === 'service' ? 'SERVICE' : 'PRODUCT',
          unitPriceCents: price.cents!,
          unitCostCents: cost.cents,
          taxable: taxable.value,
          active: active.value,
          booking,
        },
  };
}

const label = (product: Pick<Product, 'type'>) => (product.type === 'SERVICE' ? 'Service' : 'Product');
/** Export: every item, active or not, in the import format (amounts as plain numbers). */
export function catalogCsv(
  products: Pick<
    Product,
    | 'name'
    | 'description'
    | 'type'
    | 'unitPriceCents'
    | 'unitCostCents'
    | 'taxable'
    | 'active'
    | 'bookable'
    | 'bookingMinutes'
    | 'allowQuantity'
    | 'minQuantity'
    | 'maxQuantity'
  >[],
) {
  const truth = (value: boolean) => (value ? 'TRUE' : 'FALSE');
  const rows = products.map((product) => [
    product.name,
    product.description ?? '',
    (product.unitPriceCents / 100).toFixed(2),
    (product.unitCostCents / 100).toFixed(2),
    truth(product.taxable),
    label(product),
    truth(product.active),
    truth(product.bookable),
    product.bookingMinutes === null ? '' : String(product.bookingMinutes),
    truth(product.allowQuantity),
    String(product.minQuantity),
    String(product.maxQuantity),
  ]);
  return csvLines([catalogHeadings, ...rows]);
}

export const catalogImportInput = z
  .object({
    headers: z.array(z.string().max(200)).min(1).max(50),
    rows: z
      .array(z.array(z.string().max(5000)).max(50))
      .min(1)
      .max(maxCatalogRows),
    updateExisting: z.boolean().default(false),
    previewToken: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
type ImportInput = z.infer<typeof catalogImportInput>;
type Changes = Partial<
  Record<
    'description' | 'type' | 'unitPriceCents' | 'unitCostCents' | 'taxable' | 'active' | keyof BookingDefaults,
    unknown
  >
>;

/** The plan: new items, updates with the changed fields, unchanged and skipped existing items, and invalid rows. */
export async function catalogPlan(tx: Tx, companyId: string, input: ImportInput) {
  const columns = catalogColumns(input.headers);
  const existing = await tx.product.findMany({ where: { companyId }, orderBy: { createdAt: 'asc' } });
  const byName = new Map<string, Product[]>();
  for (const product of existing)
    byName.set(catalogKey(product.name), [...(byName.get(catalogKey(product.name)) ?? []), product]);
  const seen = new Map<string, number>();
  const items = columns.problems.length
    ? []
    : input.rows
        .map((cells, index) => ({ cells, index }))
        .filter(({ cells }) => cells.some((value) => value.trim()))
        .map(({ cells, index }) => {
          const row = readCatalogRow(columns.at, cells, index);
          if (!row.item)
            return {
              line: row.line,
              status: 'INVALID' as const,
              name: (row.name || null) as string | null,
              errors: row.errors,
              changes: [] as string[],
              row,
            };
          const key = catalogKey(row.item.name);
          if (seen.has(key))
            return {
              line: row.line,
              status: 'INVALID' as const,
              name: row.item.name,
              errors: [`Repeats “${row.item.name}” from row ${seen.get(key)}.`],
              changes: [],
              row,
            };
          seen.set(key, row.line);
          const matches = byName.get(key) ?? [];
          if (matches.length > 1)
            return {
              line: row.line,
              status: 'INVALID' as const,
              name: row.item.name,
              errors: [
                `${matches.length} catalog items are named “${row.item.name}”; rename or delete the extra ones first.`,
              ],
              changes: [],
              row,
            };
          if (!matches.length) {
            const settled = bookingDefaults(noBooking, row.item.booking);
            if (settled.problem)
              return {
                line: row.line,
                status: 'INVALID' as const,
                name: row.item.name,
                errors: [`${settled.problem}.`],
                changes: [],
                row,
              };
            return {
              line: row.line,
              status: 'NEW' as const,
              name: row.item.name,
              errors: [],
              changes: [],
              row,
              booking: settled.value,
            };
          }
          const current = matches[0];
          // A blank Unit Cost keeps the item's cost, and a column the file does not have keeps the item's value.
          const has = (field: Field) => columns.at[field] !== undefined;
          // Booking cells are checked against the item's other booking defaults.
          const settled = bookingDefaults(current, row.item.booking);
          if (settled.problem)
            return {
              line: row.line,
              status: 'INVALID' as const,
              name: row.item.name,
              errors: [`${settled.problem}.`],
              changes: [],
              row,
            };
          const next: Changes = {
            ...(has('description') ? { description: row.item.description } : {}),
            ...(has('category') ? { type: row.item.type } : {}),
            unitPriceCents: row.item.unitPriceCents,
            ...(row.item.unitCostCents !== null ? { unitCostCents: row.item.unitCostCents } : {}),
            ...(has('taxable') ? { taxable: row.item.taxable } : {}),
            ...(has('active') ? { active: row.item.active } : {}),
            ...settled.value,
          };
          const changes = (Object.keys(next) as (keyof Changes)[]).filter(
            (field) => next[field] !== (current as Record<string, unknown>)[field],
          );
          if (!changes.length)
            return {
              line: row.line,
              status: 'UNCHANGED' as const,
              name: row.item.name,
              errors: [],
              changes,
              row,
              current,
            };
          return {
            line: row.line,
            status: input.updateExisting ? ('UPDATE' as const) : ('SKIPPED' as const),
            name: row.item.name,
            errors: [],
            changes,
            row,
            current,
            next,
          };
        });
  const count = (status: string) => items.filter((item) => item.status === status).length;
  const summary = {
    rows: items.length,
    invalid: count('INVALID'),
    new: count('NEW'),
    update: count('UPDATE'),
    unchanged: count('UNCHANGED'),
    skipped: count('SKIPPED'),
  };
  const view = items.map((item) => ({
    line: item.line,
    status: item.status,
    name: item.name,
    errors: item.errors,
    changes: item.changes,
    // The price as it was read from the file, and the price of the item it matches.
    unitPriceCents: item.row.item?.unitPriceCents ?? null,
    currentUnitPriceCents: 'current' in item ? (item.current?.unitPriceCents ?? null) : null,
  }));
  const { previewToken: _token, ...data } = input;
  const token = createHash('sha256')
    .update(
      JSON.stringify({ data, view, ids: items.map((item) => ('current' in item ? (item.current?.id ?? null) : null)) }),
    )
    .digest('hex');
  return { summary, problems: columns.problems, ignored: columns.ignored, items: view, plan: items, token };
}

@ApiTags('Catalog import and export')
@Controller('products')
export class CatalogTransferController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'showPricing' })
  @Get('export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="products-and-services.csv"')
  async export(@Req() req: AuthRequest) {
    office(req.actor);
    const products = await this.db.product.findMany({
      where: { companyId: req.actor.companyId },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
    });
    return catalogCsv(products);
  }

  @RequirePermission({ switch: 'showPricing' })
  @Post('import/preview')
  preview(@Req() req: AuthRequest, @Body() body: unknown) {
    catalogEditor(req.actor);
    office(req.actor);
    const input = parse(catalogImportInput, body);
    return this.db.serial(async (tx) => {
      const { summary, problems, ignored, items, token } = await catalogPlan(tx, req.actor.companyId, input);
      return { summary, problems, ignored, items, previewToken: token };
    });
  }

  @RequirePermission({ switch: 'showPricing' })
  @Post('import')
  run(@Req() req: AuthRequest, @Body() body: unknown) {
    catalogEditor(req.actor);
    office(req.actor);
    const input = parse(catalogImportInput, body);
    if (!input.previewToken) throw new BadRequestException('Preview the import first');
    return this.db.serial(
      async (tx) => {
        const plan = await catalogPlan(tx, req.actor.companyId, input);
        if (plan.token !== input.previewToken)
          throw new ConflictException('The file or the catalog changed since the preview; review the import again');
        if (plan.problems.length) throw new BadRequestException(plan.problems[0]);
        if (plan.summary.invalid) throw new BadRequestException('Fix the invalid rows first');
        if (!plan.summary.new && !plan.summary.update)
          throw new BadRequestException('Nothing to import: every item is already in the catalog');
        const companyId = req.actor.companyId;
        const fresh = plan.plan
          .filter((item) => item.status === 'NEW')
          .map((item) => {
            const { unitCostCents, booking: _cells, ...rest } = item.row.item!;
            return {
              companyId,
              ...rest,
              unitCostCents: unitCostCents ?? 0,
              ...('booking' in item ? item.booking : noBooking),
            };
          });
        const created = fresh.length ? await tx.product.createManyAndReturn({ data: fresh, select: { id: true } }) : [];
        const updates = plan.plan.filter((item) => item.status === 'UPDATE');
        for (const item of updates)
          if ('next' in item && item.next && item.current)
            await tx.product.update({
              where: { id: item.current.id },
              data: Object.fromEntries(
                item.changes.map((field) => [field, (item.next as Record<string, unknown>)[field]]),
              ),
            });
        const audits = updates.flatMap((item) =>
          'current' in item && item.current && 'next' in item && item.next
            ? [
                {
                  companyId,
                  actorId: req.actor.id,
                  action: 'product.updated',
                  entityType: 'product',
                  entityId: item.current.id,
                  metadata: {
                    changed: item.changes,
                    before: Object.fromEntries(
                      item.changes.map((field) => [field, (item.current as Record<string, unknown>)[field]]),
                    ),
                    after: Object.fromEntries(
                      item.changes.map((field) => [field, (item.next as Record<string, unknown>)[field]]),
                    ),
                    source: 'import',
                  } as Prisma.InputJsonObject,
                },
              ]
            : [],
        );
        if (audits.length) await tx.auditLog.createMany({ data: audits });
        const counts = {
          created: created.length,
          updated: updates.length,
          unchanged: plan.summary.unchanged,
          skipped: plan.summary.skipped,
        };
        await record(tx, req.actor, 'catalog_import.completed', 'company', companyId, counts);
        return counts;
      },
      { timeout: 60000 },
    );
  }
}

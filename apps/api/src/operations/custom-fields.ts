import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office, type Actor } from '../common/access';
import { requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse, safeRecord } from '../common/validation';
import { requireReachableClient, requireReachableProperty } from '../crm/client-scope';

type Tx = Prisma.TransactionClient;

/**
 * Company-defined fields on clients, properties, quotes, jobs and invoices (team fields are later). Administrators
 * define them; users who may edit a record fill its fields in. Transferable fields (on properties, quotes and jobs)
 * follow the work forward. A default shows wherever a record has no value of its own.
 */
/** TEAM fields sit on team members (users), are never transferable or client-facing, and only administrators read or fill them (migration 082). */
export const customFieldTargets = ['CLIENT', 'PROPERTY', 'QUOTE', 'JOB', 'INVOICE', 'TEAM'] as const;
export type CustomFieldTarget = (typeof customFieldTargets)[number];
export const customValueTypes = ['BOOLEAN', 'NUMBER', 'AREA', 'DROPDOWN', 'TEXT'] as const;
export type CustomValueType = (typeof customValueTypes)[number];
/** Where a transferable field's value flows. */
export const transfersTo: Record<CustomFieldTarget, CustomFieldTarget[]> = {
  CLIENT: [],
  PROPERTY: ['QUOTE', 'JOB', 'INVOICE'],
  QUOTE: ['JOB', 'INVOICE'],
  JOB: ['INVOICE'],
  INVOICE: [],
  TEAM: [],
};
/** The fields a record of `entity` shows: its own, plus transferable fields of earlier steps. */
export const appliesTo = (field: { target: string; transferable: boolean }, entity: CustomFieldTarget) =>
  field.target === entity || (field.transferable && transfersTo[field.target as CustomFieldTarget].includes(entity));

const optionText = z.string().trim().min(1).max(100);
const area = z
  .object({ length: z.number().finite().min(0).max(1e9), width: z.number().finite().min(0).max(1e9) })
  .strict();
/** A value checked against its field's type (the same rule the database enforces). */
export function customValue(type: CustomValueType, options: string[] | null, value: unknown) {
  const result =
    type === 'BOOLEAN'
      ? z.boolean().safeParse(value)
      : type === 'NUMBER'
        ? z.number().finite().safeParse(value)
        : type === 'TEXT'
          ? z.string().trim().min(1).max(2000).safeParse(value)
          : type === 'AREA'
            ? area.safeParse(value)
            : z
                .string()
                .refine((choice) => (options ?? []).includes(choice), "Choose one of the field's options")
                .safeParse(value);
  if (!result.success) throw new BadRequestException(`The value does not fit this ${type.toLowerCase()} field`);
  return result.data as Prisma.InputJsonValue;
}

const definitionInput = z
  .object({
    target: z.enum(customFieldTargets),
    name: z.string().trim().min(1).max(100),
    valueType: z.enum(customValueTypes),
    options: z.array(optionText).min(1).max(50).optional(),
    defaultValue: z.unknown().optional(),
    transferable: z.boolean().default(false),
  })
  .strict();
const definitionUpdate = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    defaultValue: z.unknown().optional(),
    addOptions: z.array(optionText).min(1).max(50).optional(),
    clientFacing: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .strict();
const valuesInput = z
  .object({ entityType: z.enum(customFieldTargets), entityId: id, values: safeRecord(id, z.unknown()) })
  .strict();
/** Values entered while creating a record, by field id; create routes accept them as `customFields`. */
export const customFieldsInput = safeRecord(id, z.unknown()).refine(
  (values) => Object.keys(values).length <= 200,
  'At most 200 fields',
);

type FieldRow = Prisma.CustomFieldGetPayload<object>;
const fieldView = (field: FieldRow) => ({
  id: field.id,
  target: field.target,
  name: field.name,
  valueType: field.valueType,
  options: (field.options as string[] | null) ?? null,
  defaultValue: field.defaultValue,
  transferable: field.transferable,
  clientFacing: field.clientFacing,
  position: field.position,
  archived: !!field.archivedAt,
});
const areaFor = (entity: Exclude<CustomFieldTarget, 'TEAM'>) =>
  (entity === 'CLIENT' || entity === 'PROPERTY'
    ? 'clients'
    : entity === 'QUOTE'
      ? 'quotes'
      : entity === 'JOB'
        ? 'jobs'
        : 'invoices') as 'clients' | 'quotes' | 'jobs' | 'invoices';
/** Team fields belong to Manage Team (administrators); the rest follow the record's area. */
const recordAccess = (actor: Actor, entity: CustomFieldTarget, level: 'VIEW' | 'EDIT') =>
  entity === 'TEAM' ? admin(actor) : requirePermission(actor, { area: areaFor(entity), level });

async function entityExists(tx: Tx, actor: Actor, entity: CustomFieldTarget, entityId: string) {
  const where = { id: entityId, companyId: actor.companyId };
  const found =
    entity === 'CLIENT'
      ? await tx.client.findFirst({ where, select: { id: true } })
      : entity === 'PROPERTY'
        ? await tx.property.findFirst({ where, select: { id: true } })
        : entity === 'QUOTE'
          ? await tx.quote.findFirst({ where, select: { id: true } })
          : entity === 'JOB'
            ? await tx.job.findFirst({ where, select: { id: true } })
            : entity === 'TEAM'
              ? await tx.user.findFirst({ where, select: { id: true } })
              : await tx.invoice.findFirst({ where, select: { id: true } });
  if (!found) throw new NotFoundException('Record not found');
  if (entity === 'CLIENT') await requireReachableClient(tx, actor, entityId, 'Record not found');
  if (entity === 'PROPERTY') await requireReachableProperty(tx, actor, entityId, 'Record not found');
}

/** The fields shown on one record, with its stored value or the field's default. */
export async function recordCustomFields(tx: Tx, companyId: string, entity: CustomFieldTarget, entityId: string) {
  const [fields, values] = await Promise.all([
    tx.customField.findMany({ where: { companyId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
    tx.customFieldValue.findMany({ where: { companyId, entityType: entity, entityId } }),
  ]);
  const stored = new Map(values.map((row) => [row.fieldId, row.value]));
  return fields
    .filter((field) => appliesTo(field, entity) && (!field.archivedAt || stored.has(field.id)))
    .map((field) => ({
      ...fieldView(field),
      value: stored.has(field.id) ? stored.get(field.id)! : (field.defaultValue ?? null),
      isDefault: !stored.has(field.id) && field.defaultValue !== null,
      inherited: field.target !== entity,
    }));
}

/**
 * Copies transferable values forward onto a new record: from the property and the records it came from. A value
 * already on the target is kept; sources later in `sources` win over earlier ones (e.g. a quote's value over its
 * property's).
 */
export async function transferCustomFields(
  tx: Tx,
  companyId: string,
  sources: { type: CustomFieldTarget; id: string | null | undefined }[],
  target: { type: CustomFieldTarget; id: string },
) {
  const present = sources.filter((source): source is { type: CustomFieldTarget; id: string } => !!source.id);
  if (!present.length) return;
  const rows = await tx.customFieldValue.findMany({
    where: {
      companyId,
      OR: present.map((source) => ({ entityType: source.type, entityId: source.id })),
      field: { transferable: true, archivedAt: null },
    },
    include: { field: true },
  });
  const order = new Map(present.map((source, index) => [`${source.type}:${source.id}`, index]));
  const chosen = new Map<string, Prisma.InputJsonValue>();
  for (const row of rows.sort(
    (a, b) => (order.get(`${a.entityType}:${a.entityId}`) ?? 0) - (order.get(`${b.entityType}:${b.entityId}`) ?? 0),
  ))
    if (appliesTo(row.field, target.type)) chosen.set(row.fieldId, row.value as Prisma.InputJsonValue);
  if (!chosen.size) return;
  const existing = new Set(
    (
      await tx.customFieldValue.findMany({
        where: { companyId, entityType: target.type, entityId: target.id, fieldId: { in: [...chosen.keys()] } },
        select: { fieldId: true },
      })
    ).map((row) => row.fieldId),
  );
  const data = [...chosen]
    .filter(([fieldId]) => !existing.has(fieldId))
    .map(([fieldId, value]) => ({ companyId, fieldId, entityType: target.type, entityId: target.id, value }));
  if (data.length) await tx.customFieldValue.createMany({ data });
}

/** How a value reads on client documents and in the portal. */
export function customValueText(type: string, value: unknown) {
  if (value === null || value === undefined) return null;
  if (type === 'BOOLEAN') return value ? 'Yes' : 'No';
  if (type === 'AREA') {
    const area = value as { length: number; width: number };
    return `${area.length} × ${area.width}`;
  }
  return String(value);
}

/** Quote and invoice fields can be client-facing; a job field reaches the client only on invoices it transfers to. */
export const mayBeClientFacing = (field: { target: string; transferable: boolean }) =>
  field.target === 'QUOTE' || field.target === 'INVOICE' || (field.target === 'JOB' && field.transferable);

/**
 * The client-facing fields of quotes or invoices, for PDFs and the client portal. Internal and archived
 * fields never leave the office, and a field with neither a value nor a default is left out.
 */
export async function clientFacingFields(tx: Tx, companyId: string, entity: 'QUOTE' | 'INVOICE', ids: string[]) {
  const result = new Map<string, { name: string; value: string }[]>();
  if (!ids.length) return result;
  const fields = (
    await tx.customField.findMany({
      where: { companyId, clientFacing: true, archivedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    })
  ).filter((field) => mayBeClientFacing(field) && appliesTo(field, entity));
  if (!fields.length) return result;
  const values = await tx.customFieldValue.findMany({
    where: { companyId, entityType: entity, entityId: { in: ids }, fieldId: { in: fields.map((field) => field.id) } },
  });
  const stored = new Map(values.map((row) => [`${row.entityId}:${row.fieldId}`, row.value]));
  for (const id of ids) {
    const shown = fields.flatMap((field) => {
      const key = `${id}:${field.id}`,
        text = customValueText(field.valueType, stored.has(key) ? stored.get(key) : field.defaultValue);
      return text === null ? [] : [{ name: field.name, value: text }];
    });
    if (shown.length) result.set(id, shown);
  }
  return result;
}

/**
 * The client's own fields for a document header, when the company shows them. Every active client field with a value
 * or default is shown; the company chooses this for all its documents.
 */
export async function clientHeaderFields(tx: Tx, companyId: string, clientId: string) {
  const fields = await tx.customField.findMany({
    where: { companyId, target: 'CLIENT', archivedAt: null },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  if (!fields.length) return [];
  const values = await tx.customFieldValue.findMany({
    where: { companyId, entityType: 'CLIENT', entityId: clientId, fieldId: { in: fields.map((field) => field.id) } },
  });
  const stored = new Map(values.map((row) => [row.fieldId, row.value]));
  return fields.flatMap((field) => {
    const text = customValueText(field.valueType, stored.has(field.id) ? stored.get(field.id) : field.defaultValue);
    return text === null ? [] : [{ name: field.name, value: text }];
  });
}

/** A new invoice takes transferable values from its property and, when it bills one job, from that job's quote and the job. */
export async function transferToInvoice(
  tx: Tx,
  companyId: string,
  invoice: { id: string; propertyId: string | null; jobId: string | null },
) {
  const job = invoice.jobId
    ? await tx.job.findFirst({ where: { id: invoice.jobId, companyId }, select: { quoteId: true } })
    : null;
  await transferCustomFields(
    tx,
    companyId,
    [
      { type: 'PROPERTY', id: invoice.propertyId },
      { type: 'QUOTE', id: job?.quoteId },
      { type: 'JOB', id: invoice.jobId },
    ],
    { type: 'INVOICE', id: invoice.id },
  );
}

@ApiTags('Custom fields')
@Controller('custom-fields')
export class CustomFieldsController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(z.object({ target: z.enum(customFieldTargets).optional() }).strict(), query);
    const fields = await this.db.customField.findMany({
      where: { companyId: req.actor.companyId, ...(input.target ? { target: input.target } : {}) },
      orderBy: [{ target: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }],
    });
    return { items: fields.map(fieldView) };
  }

  @Post() create(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(definitionInput, body);
    if (input.valueType === 'DROPDOWN' ? !input.options : input.options)
      throw new BadRequestException('Only drop-down fields have options, and a drop-down needs at least one');
    if (input.options && new Set(input.options).size !== input.options.length)
      throw new BadRequestException('Drop-down options must differ');
    if (input.transferable && !transfersTo[input.target].length)
      throw new BadRequestException('Only property, quote and job fields can be transferable');
    const defaultValue =
      input.defaultValue === undefined || input.defaultValue === null
        ? Prisma.DbNull
        : customValue(input.valueType, input.options ?? null, input.defaultValue);
    return this.db.serial(async (tx) => {
      if (
        await tx.customField.findFirst({
          where: { companyId: req.actor.companyId, target: input.target, name: input.name },
          select: { id: true },
        })
      )
        throw new ConflictException('A field with this name already exists here');
      const position = await tx.customField.count({ where: { companyId: req.actor.companyId, target: input.target } });
      const field = await tx.customField.create({
        data: {
          companyId: req.actor.companyId,
          target: input.target,
          name: input.name,
          valueType: input.valueType,
          options: input.options ?? Prisma.DbNull,
          defaultValue,
          transferable: input.transferable,
          position,
          createdById: req.actor.id,
        },
      });
      await record(tx, req.actor, 'custom_field.created', 'custom_field', field.id, {
        target: field.target,
        name: field.name,
        valueType: field.valueType,
        transferable: field.transferable,
      });
      return fieldView(field);
    });
  }

  @Patch(':id') update(@Req() req: AuthRequest, @Param('id') fieldId: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(definitionUpdate, body);
    return this.db.serial(async (tx) => {
      const field = await tx.customField.findFirst({ where: { id: fieldId, companyId: req.actor.companyId } });
      if (!field) throw new NotFoundException('Custom field not found');
      const options = [...((field.options as string[] | null) ?? []), ...(input.addOptions ?? [])];
      if (input.addOptions && field.valueType !== 'DROPDOWN')
        throw new BadRequestException('Only drop-down fields have options');
      if (new Set(options).size !== options.length) throw new BadRequestException('Drop-down options must differ');
      if (options.length > 50) throw new BadRequestException('A drop-down has at most 50 options');
      if (
        input.name &&
        input.name !== field.name &&
        (await tx.customField.findFirst({
          where: { companyId: req.actor.companyId, target: field.target, name: input.name },
          select: { id: true },
        }))
      )
        throw new ConflictException('A field with this name already exists here');
      const archived = input.archived ?? !!field.archivedAt;
      if (input.clientFacing && archived) throw new BadRequestException('An archived field cannot be client-facing');
      if (input.clientFacing && !mayBeClientFacing(field))
        throw new BadRequestException(
          'Only quote and invoice fields, and transferable job fields, can be client-facing',
        );
      const updated = await tx.customField.update({
        where: { id: fieldId },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.addOptions ? { options } : {}),
          ...(input.defaultValue !== undefined
            ? {
                defaultValue:
                  input.defaultValue === null
                    ? Prisma.DbNull
                    : customValue(
                        field.valueType as CustomValueType,
                        field.valueType === 'DROPDOWN' ? options : null,
                        input.defaultValue,
                      ),
              }
            : {}),
          ...(input.archived !== undefined
            ? {
                archivedAt: input.archived ? (field.archivedAt ?? new Date()) : null,
                ...(input.archived ? { clientFacing: false } : {}),
              }
            : {}),
          ...(input.clientFacing !== undefined && !(input.archived ?? false)
            ? { clientFacing: input.clientFacing }
            : {}),
        },
      });
      await record(tx, req.actor, 'custom_field.updated', 'custom_field', fieldId, { changed: Object.keys(input) });
      return fieldView(updated);
    });
  }

  /** Deleting removes the field and all its values permanently, and only an archived field can be deleted. */
  @Delete(':id') remove(@Req() req: AuthRequest, @Param('id') fieldId: string, @Body() body: unknown) {
    admin(req.actor);
    parse(z.object({ confirm: z.literal(true) }).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const field = await tx.customField.findFirst({ where: { id: fieldId, companyId: req.actor.companyId } });
      if (!field) throw new NotFoundException('Custom field not found');
      if (!field.archivedAt) throw new ConflictException('Archive the field before deleting it');
      const values = await tx.customFieldValue.count({ where: { fieldId } });
      await tx.customField.delete({ where: { id: fieldId } });
      await record(tx, req.actor, 'custom_field.deleted', 'custom_field', fieldId, {
        name: field.name,
        target: field.target,
        values,
      });
      return { id: fieldId, deleted: true, values };
    });
  }

  @Post('reorder') reorder(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(
      z.object({ target: z.enum(customFieldTargets), fieldIds: z.array(id).min(1).max(200) }).strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const fields = await tx.customField.findMany({
        where: { companyId: req.actor.companyId, target: input.target },
        select: { id: true },
      });
      const known = new Set(fields.map((field) => field.id));
      if (
        input.fieldIds.length !== known.size ||
        input.fieldIds.some((fieldId) => !known.has(fieldId)) ||
        new Set(input.fieldIds).size !== input.fieldIds.length
      )
        throw new BadRequestException('List every field of this record type once');
      for (const [position, fieldId] of input.fieldIds.entries())
        await tx.customField.update({ where: { id: fieldId }, data: { position } });
      return {
        items: (
          await tx.customField.findMany({
            where: { companyId: req.actor.companyId, target: input.target },
            orderBy: { position: 'asc' },
          })
        ).map(fieldView),
      };
    });
  }

  @Get('values') async values(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(z.object({ entityType: z.enum(customFieldTargets), entityId: id }).strict(), query);
    recordAccess(req.actor, input.entityType, 'VIEW');
    return this.db.serial(async (tx) => {
      await entityExists(tx, req.actor, input.entityType, input.entityId);
      return { items: await recordCustomFields(tx, req.actor.companyId, input.entityType, input.entityId) };
    });
  }

  /** Fill in a record's fields; null clears one. Needs edit access to the record (clients for client and property fields). */
  @Put('values') setValues(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(valuesInput, body);
    recordAccess(req.actor, input.entityType, 'EDIT');
    return this.db.serial(async (tx) => {
      await entityExists(tx, req.actor, input.entityType, input.entityId);
      await writeCustomValues(tx, req.actor, input.entityType, input.entityId, input.values);
      return { items: await recordCustomFields(tx, req.actor.companyId, input.entityType, input.entityId) };
    });
  }
}

/**
 * Writes a record's field values (null clears one) and records it: the fields must apply to the record and not be
 * archived, and each value must fit its type. Used by PUT /custom-fields/values and, for values entered on a create form
 *, by the create routes inside their own transaction, after any values transferred from earlier steps.
 */
export async function writeCustomValues(
  tx: Tx,
  actor: Actor,
  entityType: CustomFieldTarget,
  entityId: string,
  values: Record<string, unknown>,
) {
  const fieldIds = Object.keys(values);
  if (!fieldIds.length) return;
  const fields = await tx.customField.findMany({ where: { companyId: actor.companyId, id: { in: fieldIds } } });
  const byId = new Map(fields.map((field) => [field.id, field]));
  for (const [fieldId, raw] of Object.entries(values)) {
    const field = byId.get(fieldId);
    if (!field || !appliesTo(field, entityType)) throw new BadRequestException('A field does not apply to this record');
    if (field.archivedAt) throw new ConflictException(`"${field.name}" is archived`);
    const key = { fieldId_entityType_entityId: { fieldId, entityType, entityId } };
    if (raw === null) await tx.customFieldValue.deleteMany({ where: { fieldId, entityType, entityId } });
    else {
      const value = customValue(field.valueType as CustomValueType, (field.options as string[] | null) ?? null, raw);
      await tx.customFieldValue.upsert({
        where: key,
        create: { companyId: actor.companyId, fieldId, entityType, entityId, value, updatedById: actor.id },
        update: { value, updatedById: actor.id },
      });
    }
  }
  await record(tx, actor, 'custom_field.values_updated', entityType.toLowerCase(), entityId, { fields: fieldIds });
}

/** A create body's `customFields` (fields can be filled in on create pages), taken out before the record's own strict schema reads the rest. */
export function takeCustomFields(body: unknown): { rest: unknown; values: Record<string, unknown> } {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('customFields' in body))
    return { rest: body, values: {} };
  const { customFields, ...rest } = body as Record<string, unknown>;
  return { rest, values: parse(customFieldsInput, customFields) };
}

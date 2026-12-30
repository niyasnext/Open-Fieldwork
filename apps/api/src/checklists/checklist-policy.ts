import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { parse, safeRecord } from '../common/validation';
export const fieldTypes = [
  'SHORT_TEXT',
  'LONG_TEXT',
  'DROPDOWN',
  'CHECKBOX',
  'NUMBER',
  'IMAGE',
  'DATE',
  'SIGNATURE',
] as const;
const reservedIds = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
const stableId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,100}$/)
  .refine((value) => !reservedIds.has(value), 'Reserved identifier');
const fieldSchema = z
  .object({
    id: stableId,
    type: z.enum(fieldTypes),
    label: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    required: z.boolean(),
    options: z.array(z.string().trim().min(1).max(200)).min(1).max(100).optional(),
  })
  .strict()
  .superRefine((field, context) => {
    if (field.type === 'DROPDOWN' && !field.options)
      context.addIssue({ code: 'custom', message: 'Dropdown requires options' });
    if (field.type !== 'DROPDOWN' && field.options)
      context.addIssue({ code: 'custom', message: 'Only dropdown supports options' });
    if (field.options && new Set(field.options).size !== field.options.length)
      context.addIssue({ code: 'custom', message: 'Options must be distinct' });
  });
export const definitionSchema = z
  .object({
    sections: z
      .array(
        z
          .object({
            id: stableId,
            title: z.string().trim().min(1).max(200),
            fields: z.array(fieldSchema).min(1).max(100),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .superRefine((definition, context) => {
    const fields = definition.sections.flatMap((section) => section.fields);
    const identifiers = [...definition.sections.map((section) => section.id), ...fields.map((field) => field.id)];
    if (fields.length > 100) context.addIssue({ code: 'custom', message: 'Maximum 100 fields' });
    if (new Set(identifiers).size !== identifiers.length)
      context.addIssue({ code: 'custom', message: 'Section and field IDs must be unique' });
  });
export type ChecklistDefinition = z.infer<typeof definitionSchema>;
export type ChecklistField = ChecklistDefinition['sections'][number]['fields'][number];
export type ChecklistAnswer =
  null | string | number | boolean | { assetIds: string[] } | { assetId: string; signerName: string };
export type ChecklistProgress = {
  requiredCount: number;
  answeredRequiredCount: number;
  missingRequired: { fieldId: string; label: string }[];
};
export const fieldsOf = (definition: ChecklistDefinition) => definition.sections.flatMap((section) => section.fields);
export function readDefinition(value: unknown): ChecklistDefinition {
  return parse(definitionSchema, value);
}
export function compatibleFieldTypes(previous: ChecklistDefinition, next: ChecklistDefinition) {
  const existing = new Map(fieldsOf(previous).map((field) => [field.id, field.type]));
  for (const field of fieldsOf(next))
    if (existing.has(field.id) && existing.get(field.id) !== field.type)
      throw new BadRequestException('Use a new field ID when changing question type');
}
export function validateAnswers(definition: ChecklistDefinition, input: unknown): Record<string, ChecklistAnswer> {
  const raw = parse(safeRecord(stableId, z.unknown()), input),
    result: Record<string, ChecklistAnswer> = {};
  const fields = new Map(fieldsOf(definition).map((field) => [field.id, field]));
  for (const [id, value] of Object.entries(raw)) {
    const field = fields.get(id);
    if (!field) throw new BadRequestException(`Unknown field: ${id}`);
    if (value === null) {
      result[id] = null;
      continue;
    }
    switch (field.type) {
      case 'SHORT_TEXT':
        result[id] = parse(z.string().max(500), value);
        break;
      case 'LONG_TEXT':
        result[id] = parse(z.string().max(10000), value);
        break;
      case 'DROPDOWN':
        result[id] = parse(
          z.string().refine((option) => option === '' || field.options!.includes(option), 'Unknown dropdown option'),
          value,
        );
        break;
      case 'CHECKBOX':
        result[id] = parse(z.boolean(), value);
        break;
      case 'NUMBER':
        result[id] = parse(z.number().finite().min(-1e9).max(1e9), value);
        break;
      case 'DATE':
        result[id] = parse(
          z
            .string()
            .refine(
              (date) =>
                date === '' ||
                (/^\d{4}-\d{2}-\d{2}$/.test(date) &&
                  Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
                  new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date),
              'Invalid calendar date',
            ),
          value,
        );
        break;
      case 'IMAGE':
        result[id] = parse(
          z
            .object({
              assetIds: z
                .array(stableId)
                .max(10)
                .refine((ids) => new Set(ids).size === ids.length, 'Duplicate asset'),
            })
            .strict(),
          value,
        );
        break;
      case 'SIGNATURE':
        result[id] = parse(
          z.object({ assetId: stableId, signerName: z.string().trim().min(1).max(200) }).strict(),
          value,
        );
        break;
    }
  }
  const imageCount = fieldsOf(definition)
    .filter((field) => field.type === 'IMAGE')
    .reduce((count, field) => count + ((result[field.id] as { assetIds?: string[] } | null)?.assetIds?.length ?? 0), 0);
  if (imageCount > 10) throw new BadRequestException('Maximum ten image files per form');
  return result;
}
export function progressFor(
  definition: ChecklistDefinition,
  answers: Record<string, ChecklistAnswer>,
): ChecklistProgress {
  const required = fieldsOf(definition).filter((field) => field.required);
  const missingRequired = required
    .filter((field) => {
      const answer = answers[field.id];
      if (answer === null || answer === undefined) return true;
      if (typeof answer === 'string') return !answer.trim();
      if (typeof answer === 'boolean') return !answer;
      if (typeof answer === 'number') return false;
      return 'assetIds' in answer ? answer.assetIds.length === 0 : !answer.assetId || !answer.signerName.trim();
    })
    .map(({ id, label }) => ({ fieldId: id, label }));
  return {
    requiredCount: required.length,
    answeredRequiredCount: required.length - missingRequired.length,
    missingRequired,
  };
}
export function referencedAssets(answers: Record<string, ChecklistAnswer>): { fieldId: string; assetId: string }[] {
  return Object.entries(answers).flatMap(([fieldId, value]) =>
    value && typeof value === 'object'
      ? ('assetIds' in value ? value.assetIds : [value.assetId]).map((assetId) => ({ fieldId, assetId }))
      : [],
  );
}
export type ReportColumn = {
  fieldId: string;
  label: string;
  type: ChecklistField['type'];
  revisionVersion: number;
  removed: boolean;
};
/**
 * One column per question under its current label, following the current template's fields.
 * Answers saved under an earlier label stay in that column, and a question since removed
 * keeps the label of the newest revision that had it, marked removed (no label-based historical omission).
 * Current questions come first in the template's order, then removed ones, newest revision first and in its order.
 */
export function reportColumns(
  current: { version: number; definition: ChecklistDefinition },
  saved: { version: number; definition: ChecklistDefinition }[],
): ReportColumn[] {
  const columns = new Map<string, ReportColumn>();
  for (const field of fieldsOf(current.definition))
    columns.set(field.id, {
      fieldId: field.id,
      label: field.label,
      type: field.type,
      revisionVersion: current.version,
      removed: false,
    });
  const newestFirst = [...new Map(saved.map((revision) => [revision.version, revision])).values()].sort(
    (a, b) => b.version - a.version,
  );
  for (const revision of newestFirst)
    for (const field of fieldsOf(revision.definition))
      if (!columns.has(field.id))
        columns.set(field.id, {
          fieldId: field.id,
          label: field.label,
          type: field.type,
          revisionVersion: revision.version,
          removed: true,
        });
  return [...columns.values()];
}
/**
 * The checklist report as CSV (download or email). Headers are the questions' current labels, a removed one marked
 * "(removed)", and two questions with one label get their field id so no column is ambiguous. Before the
 * questions: the client's first email and phone, the service address and when the form was last emailed, a
 * Mailpit capture marked "(local test mailbox)".
 */
export function checklistReportCsv(report: {
  columns: { fieldId: string; label: string; removed: boolean }[];
  rows: {
    instanceId: string;
    sourceTitle: string;
    clientName: string;
    clientEmail: string | null;
    clientPhone: string | null;
    serviceAddress: string | null;
    scheduledAt: Date;
    savedAt: Date;
    savedBy: { name: string };
    lastEmail: { at: Date; local: boolean } | null;
    answers: Record<string, unknown>;
  }[];
}) {
  const titles = report.columns.map((column) => `${column.label}${column.removed ? ' (removed)' : ''}`);
  const repeated = new Set(titles.filter((title, index) => titles.indexOf(title) !== index));
  const headings = [
    'Instance',
    'Source',
    'Client',
    'Client email',
    'Client phone',
    'Service address',
    'Scheduled',
    'Saved',
    'Saved by',
    'Last emailed',
    ...titles.map((title, index) => (repeated.has(title) ? `${title} [${report.columns[index].fieldId}]` : title)),
  ];
  const cell = (value: unknown) => {
    if (value && typeof value === 'object')
      return 'assetIds' in value
        ? `${(value as { assetIds: unknown[] }).assetIds.length} image(s)`
        : `Signature: ${(value as { signerName?: string }).signerName ?? ''}`;
    return value as string | number | boolean | null | undefined;
  };
  const lines = report.rows.map((row) => [
    row.instanceId,
    row.sourceTitle,
    row.clientName,
    row.clientEmail,
    row.clientPhone,
    row.serviceAddress,
    row.scheduledAt.toISOString(),
    row.savedAt.toISOString(),
    row.savedBy.name,
    row.lastEmail && `${row.lastEmail.at.toISOString()}${row.lastEmail.local ? ' (local test mailbox)' : ''}`,
    ...report.columns.map((column) => cell(row.answers[column.fieldId])),
  ]);
  return csvFile([headings, ...lines]);
}

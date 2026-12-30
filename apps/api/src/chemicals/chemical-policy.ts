import { emailMessageInput } from '../communications/email-template-policy';
import { z } from 'zod';
import { csvFile } from '../common/csv';
import { validLocalDate } from '../time/time-policy';

/**
 * What a chemical treatment records, how the list sorts and what the CSV holds. Contract:
 * docs/features/chemical-tracking.md.
 */
export const MAX_TREATMENT_CHEMICALS = 20;
export const TREATMENT_LIST_LIMIT = 2000;

/** Optional text: trimmed; empty means none; left out stays left out. */
const optional = (max: number) =>
  z
    .string()
    .max(max + 200)
    .nullable()
    .optional()
    .transform((value, context) => {
      if (value === undefined) return undefined;
      const trimmed = value?.trim() ?? '';
      if (trimmed.length > max) {
        context.addIssue({ code: 'too_big', maximum: max, origin: 'string', inclusive: true, input: trimmed });
        return z.NEVER;
      }
      return trimmed || null;
    });
const name = z.string().trim().min(1).max(120);
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time (HH:MM)')
  .nullable()
  .optional()
  .transform((value) => value ?? null);
const optionalId = z
  .string()
  .min(1)
  .max(100)
  .nullable()
  .optional()
  .transform((value) => value ?? null);

export const licenseInput = optional(60);
export const chemicalInput = z.object({ name, registrationNo: optional(60), defaultPest: optional(120) }).strict();
export const chemicalUpdate = z
  .object({
    name: name.optional(),
    registrationNo: optional(60),
    defaultPest: optional(120),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change at least one field');
const mixtureItems = z
  .array(z.object({ chemicalId: z.string().min(1).max(100), concentration: optional(60) }).strict())
  .min(1)
  .max(MAX_TREATMENT_CHEMICALS)
  .refine((items) => new Set(items.map((item) => item.chemicalId)).size === items.length, 'List each chemical once');
export const mixtureInput = z.object({ name, items: mixtureItems }).strict();
export const mixtureUpdate = z
  .object({ name: name.optional(), active: z.boolean().optional(), items: mixtureItems.optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change at least one field');
export const trackingSettings = z
  .object({
    enabled: z.boolean().optional(),
    companyLicenseNo: licenseInput,
    applicators: z
      .array(z.object({ userId: z.string().min(1).max(100), licenseNo: licenseInput }).strict())
      .max(500)
      .optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change at least one setting');

const treatmentFields = {
  propertyId: optionalId,
  jobId: optionalId,
  applicatorId: optionalId,
  appliedOn: z.string().refine(validLocalDate, 'Use a real date (YYYY-MM-DD)'),
  startTime: time,
  endTime: time,
  items: z
    .array(z.object({ chemicalId: z.string().min(1).max(100), concentration: optional(60) }).strict())
    .min(1, 'Add at least one chemical')
    .max(MAX_TREATMENT_CHEMICALS),
  targetedPest: optional(120),
  totalApplied: optional(60),
  units: optional(60),
  applicationArea: optional(120),
  applicationRate: optional(120),
  windDirection: optional(60),
  windVelocity: optional(60),
  temperature: optional(60),
  apparatusInfo: optional(5000),
  notes: optional(5000),
};
const ordered = (value: { startTime: string | null; endTime: string | null }) =>
  !value.startTime || !value.endTime || value.endTime >= value.startTime;
export const treatmentInput = z
  .object({ clientId: z.string().min(1).max(100), ...treatmentFields })
  .strict()
  .refine(ordered, { message: 'The end time is before the start time', path: ['endTime'] });
/** An edit restates the treatment; the client stays. */
export const treatmentUpdate = z
  .object(treatmentFields)
  .strict()
  .refine(ordered, { message: 'The end time is before the start time', path: ['endTime'] });
export type TreatmentInput = z.infer<typeof treatmentUpdate>;

/** The list sorts by date (newest first), client or applicator; ties fall back to the newest application. */
export type TreatmentSort = 'date' | 'client' | 'applicator';
export type SortableTreatment = {
  id: string;
  appliedOn: string;
  startTime: string | null;
  createdAt: Date;
  client: { name: string };
  applicator: { name: string } | null;
};
const newestFirst = (a: SortableTreatment, b: SortableTreatment) =>
  b.appliedOn.localeCompare(a.appliedOn) ||
  (b.startTime ?? '').localeCompare(a.startTime ?? '') ||
  b.createdAt.getTime() - a.createdAt.getTime() ||
  a.id.localeCompare(b.id);
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });
export function sortTreatments<T extends SortableTreatment>(rows: T[], sort: TreatmentSort): T[] {
  return [...rows].sort((a, b) => {
    if (sort === 'client') return byName(a.client.name, b.client.name) || newestFirst(a, b);
    // Treatments whose applicator is still to be set come last.
    if (sort === 'applicator')
      return (
        (a.applicator ? 0 : 1) - (b.applicator ? 0 : 1) ||
        byName(a.applicator?.name ?? '', b.applicator?.name ?? '') ||
        newestFirst(a, b)
      );
    return newestFirst(a, b);
  });
}

/** "Glyphosate 41% (REG-100) 2%; Neem oil 0.5%". */
export const chemicalsText = (items: { name: string; registrationNo: string | null; concentration: string | null }[]) =>
  items
    .map((item) =>
      [item.name, item.registrationNo ? `(${item.registrationNo})` : null, item.concentration]
        .filter(Boolean)
        .join(' '),
    )
    .join('; ');

/**
 * What the record email lists below the message, in the order of the treatment form; empty fields are left out. The
 * day reads "18 October 2026".
 */
export const treatmentEmailInput = z
  .object({ recipient: z.string().trim().email().max(254), message: emailMessageInput.optional() })
  .strict();
export const treatmentDay = (appliedOn: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${appliedOn}T00:00:00Z`),
  );
export const treatmentRecordSelect = {
  appliedOn: true,
  startTime: true,
  endTime: true,
  applicatorLicenseNo: true,
  companyLicenseNo: true,
  targetedPest: true,
  totalApplied: true,
  units: true,
  applicationArea: true,
  applicationRate: true,
  windDirection: true,
  windVelocity: true,
  temperature: true,
  apparatusInfo: true,
  notes: true,
  client: { select: { name: true } },
  property: { select: { name: true, address: true } },
  job: { select: { number: true, title: true } },
  applicator: { select: { name: true } },
  items: { orderBy: { position: 'asc' }, select: { name: true, registrationNo: true, concentration: true } },
} as const;
export type RecordTreatment = {
  appliedOn: string;
  startTime: string | null;
  endTime: string | null;
  applicatorLicenseNo: string | null;
  companyLicenseNo: string | null;
  targetedPest: string | null;
  totalApplied: string | null;
  units: string | null;
  applicationArea: string | null;
  applicationRate: string | null;
  windDirection: string | null;
  windVelocity: string | null;
  temperature: string | null;
  apparatusInfo: string | null;
  notes: string | null;
  client: { name: string };
  property: { name: string; address: string } | null;
  job: { number: number; title: string } | null;
  applicator: { name: string } | null;
  items: { name: string; registrationNo: string | null; concentration: string | null }[];
};
export function treatmentRecordLines(t: RecordTreatment) {
  const times = [t.startTime, t.endTime].filter(Boolean).join('–');
  const facts: [string, string | null][] = [
    ['Date', `${treatmentDay(t.appliedOn)}${times ? `, ${times}` : ''}`],
    ['Client', t.client.name],
    ['Service address', t.property ? `${t.property.name}, ${t.property.address}` : null],
    ['Job', t.job ? `#${t.job.number} ${t.job.title}` : null],
    [
      'Applicator',
      t.applicator ? `${t.applicator.name}${t.applicatorLicenseNo ? ` (license ${t.applicatorLicenseNo})` : ''}` : null,
    ],
    ['Company license', t.companyLicenseNo],
    ['Targeted pest', t.targetedPest],
    ['Total applied', [t.totalApplied, t.units].filter(Boolean).join(' ') || null],
    ['Application area', t.applicationArea],
    ['Application rate', t.applicationRate],
    ['Wind direction', t.windDirection],
    ['Wind velocity', t.windVelocity],
    ['Temperature', t.temperature],
    ['Apparatus', t.apparatusInfo],
    ['Notes', t.notes],
  ];
  return [
    'Chemical treatment record',
    ...facts.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`),
    'Chemicals:',
    ...t.items.map(
      (item) =>
        `- ${[item.name, item.registrationNo ? `(registration ${item.registrationNo})` : null, item.concentration].filter(Boolean).join(' ')}`,
    ),
  ];
}

export type ExportTreatment = SortableTreatment & {
  endTime: string | null;
  property: { name: string; address: string } | null;
  job: { number: number; title: string } | null;
  applicatorLicenseNo: string | null;
  companyLicenseNo: string | null;
  items: { name: string; registrationNo: string | null; concentration: string | null }[];
  targetedPest: string | null;
  totalApplied: string | null;
  units: string | null;
  applicationArea: string | null;
  applicationRate: string | null;
  windDirection: string | null;
  windVelocity: string | null;
  temperature: string | null;
  apparatusInfo: string | null;
  notes: string | null;
  recordedBy: string;
};
export const csvHeader = [
  'Date',
  'Start time',
  'End time',
  'Client',
  'Service address',
  'Job',
  'Applicator',
  'Applicator license',
  'Company license',
  'Chemicals',
  'Targeted pest',
  'Total applied',
  'Units',
  'Application area',
  'Application rate',
  'Wind direction',
  'Wind velocity',
  'Temperature',
  'Apparatus info',
  'Notes',
  'Recorded by',
  'Recorded at',
];
/** The download: one row per treatment, spreadsheet formulas neutralised. */
export function treatmentsCsv(rows: ExportTreatment[]) {
  const lines = rows.map((row) => [
    row.appliedOn,
    row.startTime,
    row.endTime,
    row.client.name,
    row.property ? `${row.property.name}, ${row.property.address}` : null,
    row.job ? `#${row.job.number} ${row.job.title}` : null,
    row.applicator?.name ?? null,
    row.applicatorLicenseNo,
    row.companyLicenseNo,
    chemicalsText(row.items),
    row.targetedPest,
    row.totalApplied,
    row.units,
    row.applicationArea,
    row.applicationRate,
    row.windDirection,
    row.windVelocity,
    row.temperature,
    row.apparatusInfo,
    row.notes,
    row.recordedBy,
    row.createdAt.toISOString(),
  ]);
  return csvFile([csvHeader, ...lines]);
}

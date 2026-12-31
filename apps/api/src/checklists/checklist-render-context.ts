import { z } from 'zod';
import { dateFormats } from '../operations/company-settings';

/** Server-created queue snapshot. Never accepted from an HTTP request. */
export const checklistRenderContextSchema = z
  .object({
    company: z
      .object({
        name: z.string().min(1).max(500),
        email: z.string().max(320).nullable(),
        phone: z.string().max(50).nullable(),
        address: z.string().max(5000).nullable(),
        timeZone: z
          .string()
          .min(1)
          .max(100)
          .refine((value) => {
            try {
              new Intl.DateTimeFormat('en', { timeZone: value });
              return true;
            } catch {
              return false;
            }
          }, 'Invalid company timezone'),
        // Optional so render contexts queued before these fields existed still validate and fall back to en-GB.
        dateFormat: z.enum(dateFormats).nullable().optional(),
        timeFormat: z.enum(['12', '24']).nullable().optional(),
      })
      .strict(),
    target: z
      .object({
        type: z.enum(['VISIT', 'ASSESSMENT']),
        label: z.string().min(1).max(200),
        // null for a checklist saved on a visit that is not yet scheduled.
        scheduledAtISO: z.string().datetime({ offset: true }).nullable(),
        clientName: z.string().min(1).max(500),
        serviceAddress: z.string().max(10000).nullable(),
      })
      .strict(),
    savedBy: z.string().min(1).max(500),
  })
  .strict();

export type ChecklistRenderContext = z.infer<typeof checklistRenderContextSchema>;

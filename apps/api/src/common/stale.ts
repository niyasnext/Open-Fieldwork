import { ConflictException } from '@nestjs/common';
import { date } from './validation';

/**
 * The `updatedAt` of the record as the person's form showed it. A form sends every field, so without this check the
 * second of two people editing the same record would undo the first one's change. Optional for other API callers.
 */
export const expectedUpdatedAt = date.optional();

/** Refuses an edit of a record that changed after the form was opened. */
export function requireCurrent(record: { updatedAt: Date }, expected: string | undefined, label: string) {
  if (expected !== undefined && record.updatedAt.getTime() !== new Date(expected).getTime())
    throw new ConflictException({
      code: 'STALE_RECORD',
      message: `This ${label} changed after you opened it, so nothing was saved. Close this form and open it again to see the current details.`,
    });
}

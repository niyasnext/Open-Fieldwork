import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaService } from '../common/prisma';
import { InvoicingExtensionService } from './invoicing-extension';

test('one pass reaches every open-ended plan, however many there are', async () => {
  const ids = Array.from({ length: 1201 }, (_, index) => `plan-${String(index).padStart(5, '0')}`);
  const reached: string[] = [];
  const db = {
    jobInvoicingPlan: {
      findMany: async ({ where, take }: { where: { id?: { gt: string } }; take: number }) =>
        ids
          .filter((id) => !where.id || id > where.id.gt)
          .slice(0, take)
          .map((id) => ({ id })),
      // The plan was removed meanwhile, so there is nothing to add.
      findUnique: async ({ where }: { where: { id: string } }) => {
        reached.push(where.id);
        return null;
      },
    },
    serial: async <T>(run: (tx: unknown) => Promise<T>) => run(db),
  };
  assert.equal(await new InvoicingExtensionService(db as unknown as PrismaService).extendOnce(), 0);
  assert.deepEqual(reached, ids);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { documentSchema, hasNullCharacter, patchOf, safeRecord } from './validation';
import { productInput, productUpdate } from '../operations/catalog-policy';

test('an update leaves omitted fields omitted, even those with create-time defaults', () => {
  const create = z
    .object({ name: z.string(), assignedUserIds: z.array(z.string()).default([]), taxBps: z.number().default(0) })
    .strict();
  assert.deepEqual(
    create.parse({ name: 'Visit' }),
    { name: 'Visit', assignedUserIds: [], taxBps: 0 },
    'creating still applies defaults',
  );
  const update = patchOf(create).strict();
  assert.deepEqual(update.parse({}), {}, 'nothing is cleared or reset by an empty update');
  assert.deepEqual(update.parse({ taxBps: 500 }), { taxBps: 500 });
  assert.equal(update.safeParse({ unknown: true }).success, false, 'strictness is kept');
  assert.equal(update.safeParse({ name: 5 }).success, false, 'field validation is kept');
});

test('job, catalog item, visit and assessment updates never apply defaults', () => {
  const job = patchOf(documentSchema.omit({ clientId: true, propertyId: true, dueAt: true })).strict();
  const parsed = job.parse({ title: 'Hedges' }) as Record<string, unknown>;
  assert.equal('taxBps' in parsed, false, 'a job edit without tax keeps the job tax');
  assert.equal('discountCents' in parsed, false, 'a job edit without a discount keeps the job discount');
  assert.deepEqual(
    productUpdate.parse({ active: false }),
    { active: false },
    'archiving an item does not reset its type, cost or tax',
  );
  assert.equal(productUpdate.safeParse({}).success, false, 'an empty item update is refused');
  assert.deepEqual(productInput.parse({ name: 'Mulch', unitPriceCents: 500 }), {
    name: 'Mulch',
    type: 'SERVICE',
    unitPriceCents: 500,
    unitCostCents: 0,
    taxable: true,
  });
});

test('records keyed by user input refuse an own __proto__ key instead of silently dropping it', () => {
  const answers = safeRecord(z.string().max(24), z.unknown());
  assert.equal(answers.safeParse(JSON.parse('{"__proto__":{"polluted":true}}')).success, false);
  assert.deepEqual(answers.parse({ q1: 'yes' }), { q1: 'yes' });
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});

test('a null character is found in texts and keys at any depth', () => {
  assert.equal(hasNullCharacter({ title: 'Hedges', lineItems: [{ name: 'Trim\0' }] }), true);
  assert.equal(hasNullCharacter({ answers: { 'q\0': 'yes' } }), true);
  assert.equal(hasNullCharacter({ title: 'Line\nbreak \\u0000', count: 0, none: null, list: [true, 1.5] }), false);
});

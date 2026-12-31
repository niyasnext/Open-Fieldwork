import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { redactMoney } from './pricing.interceptor';

test('money values are removed from nested plain objects and arrays; other values are untouched', () => {
  const when = new Date('2026-10-16T00:00:00.000Z'),
    quantity = new Prisma.Decimal('1.5'),
    bytes = Buffer.from('pdf');
  const redacted = redactMoney({
    id: 'inv',
    totalCents: 100,
    paidCents: 0,
    taxBps: 1800,
    createdAt: when,
    file: bytes,
    lineItems: [{ name: 'Item', quantity, unitPriceCents: 50, unitCostCents: 20 }],
    client: { name: 'Client', balanceCents: 100, tags: ['a'] },
    notes: null,
  });
  assert.deepEqual(Object.keys(redacted).sort(), ['client', 'createdAt', 'file', 'id', 'lineItems', 'notes', 'taxBps']);
  assert.equal(redacted.createdAt, when, 'dates stay the same instance');
  assert.equal(redacted.file, bytes, 'binary bodies are not walked');
  assert.equal(redacted.lineItems[0].quantity, quantity, 'decimals are kept');
  assert.deepEqual(Object.keys(redacted.lineItems[0]).sort(), ['name', 'quantity']);
  assert.deepEqual(redacted.client, { name: 'Client', tags: ['a'] });
  assert.deepEqual(redactMoney([{ amountCents: 1, label: 'x' }]), [{ label: 'x' }]);
  assert.equal(redactMoney('text'), 'text');
});

test('a fixed deposit or installment is money; a percentage is not', () => {
  assert.deepEqual(redactMoney({ depositKind: 'FIXED', depositValue: 5000, depositCents: 5000 }), {
    depositKind: 'FIXED',
  });
  assert.deepEqual(redactMoney({ depositKind: 'PERCENT', depositValue: 2500, depositCents: 5000 }), {
    depositKind: 'PERCENT',
    depositValue: 2500,
  });
  assert.deepEqual(
    redactMoney({
      installments: [
        { kind: 'FIXED', value: 5000, description: 'Start' },
        { kind: 'PERCENT', value: 5000, description: 'End' },
      ],
    }),
    {
      installments: [
        { kind: 'FIXED', description: 'Start' },
        { kind: 'PERCENT', value: 5000, description: 'End' },
      ],
    },
  );
  assert.deepEqual(redactMoney({ kind: 'QUOTE', value: 'kept' }), { kind: 'QUOTE', value: 'kept' });
});

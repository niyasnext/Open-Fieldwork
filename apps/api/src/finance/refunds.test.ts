import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { localDate } from '../time/time-policy';
import {
  paymentWithRefunds,
  refundable,
  refundInput,
  refundLabel,
  refundTime,
  sameRefund,
  statusAfterRefund,
} from './refunds';

test('A payment can be refunded up to what is left of it, in part or in full', () => {
  assert.equal(refundable(10000, 0), 10000);
  assert.equal(refundable(10000, 2500), 7500);
  assert.equal(refundable(10000, 10000), 0);
  assert.deepEqual(
    [refundLabel(10000, 0), refundLabel(10000, 2500), refundLabel(10000, 10000)],
    [null, 'PARTIALLY_REFUNDED', 'REFUNDED'],
  );
  const shown = paymentWithRefunds({
    id: 'p',
    amountCents: 10000,
    refunds: [{ amountCents: 2500 }, { amountCents: 1000 }],
  });
  assert.deepEqual(
    [shown.refundedCents, shown.refundableCents, shown.refundStatus],
    [3500, 6500, 'PARTIALLY_REFUNDED'],
  );
});

test('after a refund the invoice is partly paid while money remains, otherwise awaiting payment', () => {
  assert.equal(statusAfterRefund(4000), 'PARTIALLY_PAID');
  assert.equal(statusAfterRefund(0), 'ISSUED');
});

test('a refund names a positive amount, a known method and an idempotency key', () => {
  assert.equal(
    refundInput.safeParse({ amountCents: 100, method: 'CASH', idempotencyKey: 'refund-key-1' }).success,
    true,
  );
  for (const body of [
    { amountCents: 0, method: 'CASH', idempotencyKey: 'refund-key-1' },
    { amountCents: 100, method: 'BITCOIN', idempotencyKey: 'refund-key-1' },
    { amountCents: 100, method: 'CASH', idempotencyKey: 'short' },
    { amountCents: 100, method: 'CASH', idempotencyKey: 'refund-key-1', extra: true },
  ])
    assert.equal(refundInput.safeParse(body).success, false, JSON.stringify(body));
});

test('a refund is dated on a company-local day from the receipt to today, and always follows the receipt', () => {
  const day = (instant: Date) => localDate(instant, 'America/New_York');
  // Received at 18:30 and refunded at 19:00 on 31 January in New York, where it is already February in UTC.
  const received = new Date('2030-01-31T23:30:00Z'),
    now = new Date('2030-02-01T00:00:00Z');
  const at = (requested?: string, receivedAt = received) =>
    refundTime(requested, receivedAt, now, day, 'Too early').toISOString();
  assert.equal(at(), now.toISOString(), 'without a date it is dated now');
  assert.equal(at('2030-01-31T23:45:00Z'), '2030-01-31T23:45:00.000Z');
  assert.equal(at('2030-01-31T17:00:00Z'), '2030-01-31T23:30:01.000Z', 'noon, before the receipt');
  assert.equal(at('2030-02-01T04:59:00Z'), now.toISOString(), 'later today');
  const ahead = new Date('2030-02-01T01:00:00Z');
  assert.equal(at(undefined, ahead), '2030-02-01T01:00:01.000Z', 'a deposit stored at a time later today');
  assert.throws(() => at('2030-02-01T05:00:00Z'), /cannot be dated in the future/, 'tomorrow');
  assert.throws(() => at('2030-01-31T04:59:00Z'), /Too early/, 'the day before the receipt');
});

test('a retry repeats a refund only with the same details', () => {
  const day = (instant: Date) => localDate(instant, 'Asia/Kolkata');
  const stored = {
    amountCents: 100,
    method: 'CASH',
    reference: null,
    note: 'Late',
    refundedAt: new Date('2030-03-05T10:00:00Z'),
  };
  const same = (changes = {}) =>
    sameRefund(
      stored,
      refundInput.parse({
        amountCents: 100,
        method: 'CASH',
        note: 'Late',
        idempotencyKey: 'refund-key-1',
        ...changes,
      }),
      day,
    );
  assert.equal(same(), true, 'without a date');
  assert.equal(same({ refundedAt: '2030-03-05T06:30:00Z' }), true, 'the same day');
  for (const changes of [
    { refundedAt: '2030-03-04T06:30:00Z' },
    { note: 'Other' },
    { note: undefined },
    { reference: 'R1' },
    { amountCents: 99 },
    { method: 'CARD' },
  ])
    assert.equal(same(changes), false, JSON.stringify(changes));
});

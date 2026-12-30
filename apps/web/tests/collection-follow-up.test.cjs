const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { closureLine, reasonProblem, showFollowUp } = load('collection-follow-up');
const when = (iso) => iso.slice(0, 10);
const closure = {
  id: 'c1',
  reason: 'Disputed visit',
  closedAt: '2026-10-20T05:00:00Z',
  closedBy: { id: 'u1', name: 'Asha' },
  reopenedAt: null,
  reopenedBy: null,
  reopenReason: null,
};

test('The card shows when follow-up can close, is closed or was closed', () => {
  assert.equal(showFollowUp(null), false);
  assert.equal(
    showFollowUp({
      closed: false,
      current: null,
      history: [],
      collectible: true,
      capabilities: { canClose: false, canReopen: false },
    }),
    false,
    'a paid or draft invoice with no history',
  );
  assert.equal(
    showFollowUp({
      closed: false,
      current: null,
      history: [],
      collectible: true,
      capabilities: { canClose: true, canReopen: false },
    }),
    true,
  );
  assert.equal(
    showFollowUp({
      closed: true,
      current: closure,
      history: [closure],
      collectible: true,
      capabilities: { canClose: false, canReopen: true },
    }),
    true,
  );
  assert.equal(
    showFollowUp({
      closed: false,
      current: null,
      history: [{ ...closure, reopenedAt: '2026-10-21T05:00:00Z' }],
      collectible: false,
      capabilities: { canClose: false, canReopen: false },
    }),
    true,
    'past closures stay visible',
  );
});

test('Closures in words; reasons are required to close and optional to reopen', () => {
  assert.equal(closureLine(closure, when), 'Closed 2026-10-20 by Asha: Disputed visit');
  assert.equal(
    closureLine(
      {
        ...closure,
        reopenedAt: '2026-10-21T05:00:00Z',
        reopenedBy: { id: 'u2', name: 'Ravi' },
        reopenReason: 'Client asked for a copy',
      },
      when,
    ),
    'Closed 2026-10-20 by Asha: Disputed visit. Reopened 2026-10-21 by Ravi: Client asked for a copy.',
  );
  assert.equal(
    closureLine({ ...closure, closedBy: null, reopenedAt: '2026-10-21T05:00:00Z' }, when),
    'Closed 2026-10-20: Disputed visit. Reopened 2026-10-21.',
  );
  assert.match(reasonProblem('  ', true), /Give a reason/);
  assert.equal(reasonProblem('  ', false), null);
  assert.equal(reasonProblem('x'.repeat(501), false), 'Keep the reason to 500 characters.');
  assert.equal(reasonProblem('Payment plan agreed', true), null);
});

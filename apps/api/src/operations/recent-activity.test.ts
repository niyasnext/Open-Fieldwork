import assert from 'node:assert/strict';
import test from 'node:test';
import { presets, type Permissions } from '../common/permissions';
import { hiddenActivity } from './recent-activity';

const hidden = (changes: Partial<Permissions>) => {
  const [types, actions] = hiddenActivity({
    role: 'OFFICE',
    permissions: { ...presets.MANAGER, ...changes },
  }) as [{ entityType: { in: string[] } }, { action: { in: string[] } }];
  return [...types.entityType.in, ...actions.action.in];
};

test('recent activity follows the areas, timesheets, expenses and job costing of a person', () => {
  assert.deepEqual(hiddenActivity({ role: 'ADMIN' }), [{ entityType: { in: [] } }, { action: { in: [] } }]);
  assert.deepEqual(hidden({}), []);
  assert.deepEqual(hidden({ requests: 'NONE' }), ['request', 'assessment']);
  assert.ok(hidden({ quotes: 'NONE' }).includes('deposit'));
  const invoices = hidden({ invoices: 'NONE' });
  for (const entry of ['invoice', 'payment', 'client.initial_balance_set', 'client_payment.recorded'])
    assert.ok(invoices.includes(entry), entry);
  assert.deepEqual(hidden({ jobCosting: false }), ['job.profit_alert']);
  assert.ok(hidden({ jobCosting: false, timesheets: 'OWN' }).includes('timeEntry'));
  assert.ok(hidden({ jobCosting: false, expenses: 'OWN' }).includes('expense'));
});

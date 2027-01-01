const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { activityHref, activityText, isNews } = load('activity');

test('the activity log says in plain words what happened', () => {
  for (const [action, text] of [
    ['auth.login', 'Signed in'],
    ['settings.updated', 'Company settings changed'],
    ['client.created', 'Client created'],
    ['quote.send', 'Quote sent'],
    ['quote.approve', 'Approval of a quote recorded'],
    ['custom_field.values_updated', 'Custom field values changed'],
    ['time.category.created', 'Time category created'],
    ['someThing.new-kind', 'Some thing new kind'],
    ['constructor', 'Constructor'],
    ['', 'Something changed'],
  ])
    assert.equal(activityText({ action }), text, action);
  assert.equal(
    activityText({ action: 'job.profit_alert', metadata: { jobNumber: 3 } }),
    'A job dropped below your minimum profit threshold',
  );
});

test('an entry leads to its record while the record has a page', () => {
  assert.equal(activityHref({ action: 'quote.created', entityType: 'QUOTE', entityId: 'a/b' }), '/quotes/a%2Fb');
  assert.equal(activityHref({ action: 'job.updated', entityType: 'job', entityId: 'j1' }), '/jobs/j1');
  assert.equal(activityHref({ action: 'job.deleted', entityType: 'job', entityId: 'j1' }), null);
  assert.equal(activityHref({ action: 'client.merged', entityType: 'client', entityId: 'c1' }), null);
  assert.equal(activityHref({ action: 'tag.created', entityType: 'tag', entityId: 't1' }), null);
  assert.equal(activityHref({ action: 'job.updated', entityType: 'job' }), null);
});

test('signing in is not news for Home', () => {
  assert.equal(isNews({ action: 'auth.login' }), false);
  assert.equal(isNews({ action: 'invoice.issued' }), true);
});

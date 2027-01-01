const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { settingsGroups, settingsSection, settingsAddress, findSettings } = load('settings-sections');
const { pageTitle } = load('page-title');

const found = (search) => findSettings(search).groups.flatMap((group) => [...group.sections].map((item) => item.key));

test('every topic of Settings has its own address and a description', () => {
  const topics = settingsGroups.flatMap((group) => [...group.sections]);
  const addresses = topics.map((topic) => settingsAddress(topic.key));
  assert.equal(new Set(addresses).size, topics.length);
  for (const topic of topics) {
    assert.match(topic.key, /^[a-z-]+$/);
    assert.ok(topic.description && topic.description.length <= 60, topic.key);
  }
  assert.equal(settingsAddress('team'), '/team');
  assert.equal(settingsAddress('taxes'), '/settings/taxes');
  assert.equal(settingsSection('nothing-here'), undefined);
  assert.equal(settingsSection(undefined), undefined);
});

test('the search finds a topic by the words people use for it', () => {
  for (const [search, key] of [
    ['logo', 'branding'],
    ['VAT', 'taxes'],
    ['time zone', 'region'],
    ['opening hours', 'region'],
    ['net 30', 'payment-terms'],
    ['stripe', 'online-payments'],
    ['permission', 'team'],
    ['survey', 'follow-ups'],
    ['disclaimer', 'documents'],
    ['bounced', 'email'],
  ])
    assert.ok(found(search).includes(key), `${search} should find ${key}`);
  assert.equal(found('zzz').length, 0);
  assert.equal(found('  ').length, settingsGroups.flatMap((group) => [...group.sections]).length);
});

test('settings that stay on another page appear only while searching', () => {
  assert.equal(findSettings('').elsewhere.length, 0);
  assert.deepEqual(
    [...findSettings('timesheet').elsewhere].map((item) => item.href),
    ['/time'],
  );
});

test('the browser tab names the topic', () => {
  assert.equal(pageTitle('/settings/taxes'), 'Taxes · Open Fieldwork');
  assert.equal(pageTitle('/settings'), 'Settings · Open Fieldwork');
});

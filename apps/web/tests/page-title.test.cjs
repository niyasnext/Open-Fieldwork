const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { pageName, pageTitle } = load('page-title');

test('each section names itself first and Open Fieldwork second', () => {
  assert.equal(pageTitle('/'), 'Home · Open Fieldwork');
  assert.equal(pageTitle(''), 'Home · Open Fieldwork');
  assert.equal(pageTitle('/quotes'), 'Quotes · Open Fieldwork');
  assert.equal(pageTitle('/schedule'), 'Schedule · Open Fieldwork');
  assert.equal(pageTitle('/invoices/42'), 'Invoices · Open Fieldwork');
  assert.equal(pageTitle('/settings?tab=company'), 'Settings · Open Fieldwork');
});

test('the client portal uses the company name instead of Open Fieldwork', () => {
  assert.equal(pageTitle('/portal', 'Northwind Gardens'), 'Client portal · Northwind Gardens');
  assert.equal(pageTitle('/portal'), 'Client portal · Open Fieldwork');
  assert.equal(pageTitle('/portal', '   '), 'Client portal · Open Fieldwork');
});

test('public pages have a name and unknown paths say page not found', () => {
  assert.equal(pageTitle('/request/spring-clean'), 'Request form · Open Fieldwork');
  assert.equal(pageTitle('/forgot-password'), 'Forgot password · Open Fieldwork');
  assert.equal(pageTitle('/not-a-page'), 'Page not found · Open Fieldwork');
});

test('a page name exists only for a real page', () => {
  assert.equal(pageName('invoicing'), 'To invoice');
  assert.equal(pageName('not-a-page'), undefined);
  assert.equal(pageName('constructor'), undefined);
});

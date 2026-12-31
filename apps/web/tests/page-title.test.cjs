const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
function load(name) {
  const source = fs.readFileSync(path.join(__dirname, `../lib/${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    Object,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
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

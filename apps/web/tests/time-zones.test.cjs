const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
function load(name, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, `../lib/${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
    ...globals,
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const { browserTimeZones, timeZoneOptions } = load('time-zones');
const known = ['Europe/London', 'America/New_York', 'Asia/Calcutta'];

test('The list has every zone the browser knows and UTC, sorted and without repeats', () => {
  assert.deepEqual(
    [...timeZoneOptions('Europe/London', known)],
    ['America/New_York', 'Asia/Calcutta', 'Europe/London', 'UTC'],
  );
  assert.deepEqual(
    [...timeZoneOptions(null, [...known, 'UTC'])].filter((zone) => zone === 'UTC'),
    ['UTC'],
  );
  const all = [...timeZoneOptions('America/New_York')];
  assert.ok(all.length > 300, 'this runtime lists its zones');
  for (const zone of all) assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: zone }), zone);
});

test('A stored zone that the browser does not list is kept', () => {
  assert.ok(timeZoneOptions('Asia/Kolkata', known).includes('Asia/Kolkata'));
  assert.ok(timeZoneOptions('Etc/GMT+5', known).includes('Etc/GMT+5'));
});

test('A browser without a list offers only the stored zone', () => {
  const old = load('time-zones', { Intl: {} });
  assert.deepEqual([...old.browserTimeZones()], []);
  assert.deepEqual([...old.timeZoneOptions('Asia/Kolkata')], ['Asia/Kolkata']);
  assert.deepEqual([...old.timeZoneOptions(undefined)], []);
  assert.ok(browserTimeZones().length > 300);
});

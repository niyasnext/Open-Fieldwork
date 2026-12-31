const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../lib/api.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const context = { exports: {}, Intl, Date, Map, Set, Error, fetch };
vm.runInNewContext(compiled, context);
const {
  setTimeZone,
  localInputToIso,
  companyDateKey,
  companyDateTimeInput,
  dueDateInput,
  dueDateToIso,
  time,
  setCurrency,
  money,
} = context.exports;

test('company scheduling uses IANA timezone rather than machine timezone', () => {
  setTimeZone('Asia/Kolkata');
  assert.equal(localInputToIso('2026-10-15T09:00'), '2026-10-15T03:30:00.000Z');
  assert.equal(companyDateKey('2026-10-14T20:00:00Z'), '2026-10-15');
  assert.match(time('2026-10-15T03:30:00Z'), /9:00/);
});
test('offset changes across daylight saving time are observed', () => {
  setTimeZone('America/New_York');
  assert.equal(localInputToIso('2026-01-15T09:00'), '2026-01-15T14:00:00.000Z');
  assert.equal(localInputToIso('2026-07-15T09:00'), '2026-07-15T13:00:00.000Z');
});
test('DST gaps and overlapping clock times are rejected explicitly', () => {
  setTimeZone('America/New_York');
  assert.throws(() => localInputToIso('2026-03-08T02:30'), /does not exist/);
  assert.throws(() => localInputToIso('2026-11-01T01:30'), /occurs twice/);
});
test('invalid local calendar values cannot silently normalize', () => {
  setTimeZone('UTC');
  assert.throws(() => localInputToIso('2026-02-31T10:00'), /valid local/);
  assert.throws(() => localInputToIso('2026-10-15T25:00'), /valid local/);
  assert.throws(() => localInputToIso(''), /valid local/);
});
test('money formatting uses the configured company currency', () => {
  setCurrency('INR');
  assert.equal(money(12345), '₹123.45');
  assert.equal(money(12345, 'USD'), '$123.45');
});
test('assessment rescheduling preserves the original company local time', () => {
  setTimeZone('Asia/Kolkata');
  const instant = '2026-10-15T03:30:00.000Z';
  assert.equal(companyDateTimeInput(instant), '2026-10-15T09:00');
  assert.equal(localInputToIso(companyDateTimeInput(instant)), instant);
  setTimeZone('America/New_York');
  assert.equal(companyDateTimeInput('2026-07-15T13:15:00Z'), '2026-07-15T09:15');
});
test('calendar day keys remain tied to the company across UTC day boundaries', () => {
  setTimeZone('America/Los_Angeles');
  assert.equal(companyDateKey('2026-10-15T01:30:00Z'), '2026-10-14');
  setTimeZone('Pacific/Auckland');
  assert.equal(companyDateKey('2026-10-15T20:30:00Z'), '2026-10-16');
});
test('a due date keeps its day when an invoice is edited, and an empty one is removed', () => {
  for (const zone of ['Pacific/Auckland', 'Pacific/Kiritimati', 'Pacific/Honolulu', 'Asia/Kolkata', 'UTC']) {
    setTimeZone(zone);
    for (const day of ['2026-01-01', '2026-07-15', '2026-12-31'])
      assert.equal(dueDateInput(dueDateToIso(day)), day, `${zone} ${day}`);
  }
  setTimeZone('Pacific/Auckland');
  assert.equal(dueDateToIso('2026-12-31'), '2026-12-30T23:00:00.000Z');
  assert.equal(dueDateToIso(''), null);
  assert.deepEqual([dueDateInput(null), dueDateInput(undefined)], ['', '']);
});

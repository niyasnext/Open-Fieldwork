const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { csvFile } = load('csv');

const lines = (rows) =>
  csvFile(rows)
    .replace(/^\uFEFF/, '')
    .split('\r\n');

test('A loss keeps its minus sign, and stays a number', () => {
  assert.deepEqual(lines([['Hedge trimming', 100, -350, -0.5]]), ['"Hedge trimming","100","-350","-0.5"', '']);
});

test('Text that could start a formula keeps every character behind an apostrophe', () => {
  assert.equal(lines([['-10% spring offer']])[0], `"'-10% spring offer"`);
  for (const text of ['=1+1', '+1 555 0100', '@SUM(A1)', '-1+1', '\t=1+1', ' =1+1', '-'])
    assert.equal(lines([[text]])[0], `"'${text}"`, text);
});

test('Quotes are doubled, and other text is unchanged', () => {
  assert.deepEqual(
    lines([
      ['Say "hi", José', ''],
      ['A - B', '2 = 2'],
    ]),
    ['"Say ""hi"", José",""', '"A - B","2 = 2"', ''],
  );
});

test('The file starts with the mark that tells a spreadsheet it is UTF-8', () => {
  assert.equal(csvFile([['a']]), '\uFEFF"a"\r\n');
});

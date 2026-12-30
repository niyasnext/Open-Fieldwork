import assert from 'node:assert/strict';
import test from 'node:test';
import { csvCell, csvFile, csvLines, unguard } from './csv';

test('Cells are quoted: commas, quotes, line breaks and empty values', () => {
  assert.equal(csvCell('Hedges, front'), '"Hedges, front"');
  assert.equal(csvCell('One, "two"\nthree'), '"One, ""two""\nthree"');
  assert.equal(csvCell('a\r\nb'), '"a\r\nb"');
  for (const empty of ['', null, undefined]) assert.equal(csvCell(empty), '""');
  assert.deepEqual([csvCell(0), csvCell(false), csvCell({ a: 1 })], ['"0"', '"false"', '"{""a"":1}"']);
});

test('Cells that a spreadsheet would run as a formula get an apostrophe', () => {
  for (const text of ['=SUM(A1)', '+44 20', '-1+2', '-', '-5e3', '@remote', ' =SUM(A1)', ' \t@remote', '\r+2'])
    assert.equal(csvCell(text), `"'${text}"`, JSON.stringify(text));
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('a=b'), '"a=b"', 'only at the start');
});

test('Reading a cell back takes away only the apostrophe that writing it added', () => {
  for (const text of ['=SUM(A1)', '+44 20', '-', ' @remote', '\r+2']) assert.equal(unguard(`'${text}`), text);
  for (const text of ["'s-Hertogenbosch", "'", "O'Neil", '+44 20', '', "''=1"]) assert.equal(unguard(text), text);
});

test('Plain numbers stay numbers, negative ones included', () => {
  assert.deepEqual([csvCell('-25.00'), csvCell(-3), csvCell('12')], ['"-25.00"', '"-3"', '"12"']);
});

test('A file starts with the byte order mark and ends every line with CRLF', () => {
  const rows = [
    ['Name', 'Amount'],
    ['Asha "A" Rao', -2500],
  ];
  assert.equal(csvFile(rows), '\uFEFF"Name","Amount"\r\n"Asha ""A"" Rao","-2500"\r\n');
  assert.equal(csvLines(rows), '"Name","Amount"\r\n"Asha ""A"" Rao","-2500"\r\n', 'without the mark');
  assert.equal(
    csvFile(rows, { negativeNumbersAsText: true }),
    '\uFEFF"Name","Amount"\r\n"Asha ""A"" Rao","\'-2500"\r\n',
    'the expense export',
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checklistReportCsv,
  compatibleFieldTypes,
  progressFor,
  readDefinition,
  reportColumns,
  validateAnswers,
} from './checklist-policy';
const definition = () =>
  readDefinition({
    sections: [
      {
        id: 'section',
        title: 'Safety',
        fields: [
          { id: 'number', label: 'Count', type: 'NUMBER', required: true },
          { id: 'checkbox', label: 'Confirmed', type: 'CHECKBOX', required: true },
          { id: 'text', label: 'Notes', type: 'SHORT_TEXT', required: true },
          { id: 'choice', label: 'Choice', type: 'DROPDOWN', required: false, options: ['A', 'B'] },
          { id: 'date', label: 'Date', type: 'DATE', required: false },
        ],
      },
    ],
  });
test('prototype identifiers are rejected before building answer dictionaries', () => {
  for (const id of ['__proto__', 'constructor', 'prototype', 'toString']) {
    const input = definition();
    input.sections[0]!.fields[0]!.id = id;
    assert.throws(() => readDefinition(input));
  }
  assert.throws(() => validateAnswers(definition(), JSON.parse('{"__proto__":{"polluted":true}}')));
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});
test('required presence distinguishes numeric zero, unchecked and whitespace', () => {
  const schema = definition(),
    answers = validateAnswers(schema, { number: 0, checkbox: false, text: '  ' });
  assert.deepEqual(
    progressFor(schema, answers).missingRequired.map((field) => field.fieldId),
    ['checkbox', 'text'],
  );
  assert.equal(progressFor(schema, { number: 0, checkbox: true, text: 'Ready' }).answeredRequiredCount, 3);
});
test('answer validation rejects coercion, unknown choices and impossible calendar dates', () => {
  for (const answer of [
    { number: '2' },
    { checkbox: 'true' },
    { choice: 'C' },
    { date: '2026-02-29' },
    { missing: 'test' },
  ])
    assert.throws(() => validateAnswers(definition(), answer));
  assert.equal(validateAnswers(definition(), { date: '2028-02-29' }).date, '2028-02-29');
});
test('stable field identity prevents historical type reinterpretation', () => {
  const next = definition();
  next.sections[0]!.fields[0]!.type = 'SHORT_TEXT';
  assert.throws(() => compatibleFieldTypes(definition(), next));
});
const revision = (fields: { id: string; label: string; type?: string }[]) =>
  readDefinition({
    sections: [
      {
        id: 'section',
        title: 'Form',
        fields: fields.map((field) => ({ type: 'SHORT_TEXT', required: false, ...field })),
      },
    ],
  });
test('report columns: one per question under its current label, removed ones last with their newest label', () => {
  const first = revision([
    { id: 'name', label: 'name' },
    { id: 'gone', label: 'Old gone' },
    { id: 'early', label: 'Early only' },
  ]);
  const second = revision([
    { id: 'name', label: 'Client name' },
    { id: 'gone', label: 'Gone question' },
  ]);
  const current = revision([
    { id: 'added', label: 'Added later', type: 'NUMBER' },
    { id: 'name', label: 'Renamed client question' },
  ]);
  const columns = reportColumns({ version: 3, definition: current }, [
    { version: 1, definition: first },
    { version: 2, definition: second },
    { version: 1, definition: first },
  ]);
  assert.deepEqual(columns, [
    { fieldId: 'added', label: 'Added later', type: 'NUMBER', revisionVersion: 3, removed: false },
    { fieldId: 'name', label: 'Renamed client question', type: 'SHORT_TEXT', revisionVersion: 3, removed: false },
    { fieldId: 'gone', label: 'Gone question', type: 'SHORT_TEXT', revisionVersion: 2, removed: true },
    { fieldId: 'early', label: 'Early only', type: 'SHORT_TEXT', revisionVersion: 1, removed: true },
  ]);
  assert.deepEqual(
    reportColumns({ version: 1, definition: first }, []).map((column) => column.removed),
    [false, false, false],
  );
});
test('report CSV: current-label headers, removed and repeated labels told apart, media counted, formulas escaped', () => {
  const at = new Date('2040-01-05T09:00:00.000Z');
  const csv = checklistReportCsv({
    columns: [
      { fieldId: 'name', label: 'Client', removed: false },
      { fieldId: 'contact', label: 'Client', removed: false },
      { fieldId: 'photos', label: 'Photos', removed: false },
      { fieldId: 'sign', label: 'Sign-off', removed: true },
    ],
    rows: [
      {
        instanceId: 'i1',
        sourceTitle: 'Job',
        clientName: 'Example Client',
        clientEmail: 'client@example.invalid',
        clientPhone: null,
        serviceAddress: '1 Test Street, Kochi',
        scheduledAt: at,
        savedAt: at,
        savedBy: { name: 'Office' },
        lastEmail: { at, local: true },
        answers: { name: '=SUM(1,2)', photos: { assetIds: ['a', 'b'] }, sign: { assetId: 's', signerName: 'Pat' } },
      },
    ],
  });
  assert.ok(csv.startsWith('﻿'));
  const [header, line] = csv.slice(1).split('\r\n');
  assert.equal(
    header,
    '"Instance","Source","Client","Client email","Client phone","Service address","Scheduled","Saved","Saved by","Last emailed","Client [name]","Client [contact]","Photos","Sign-off (removed)"',
  );
  assert.equal(
    line,
    `"i1","Job","Example Client","client@example.invalid","","1 Test Street, Kochi","2040-01-05T09:00:00.000Z","2040-01-05T09:00:00.000Z","Office","2040-01-05T09:00:00.000Z (local test mailbox)","'=SUM(1,2)","","2 image(s)","Signature: Pat"`,
  );
  assert.ok(!csv.includes('"a"') && !csv.includes('"s"'), 'asset ids stay private');
  const relayed = checklistReportCsv({
    columns: [],
    rows: [
      {
        instanceId: 'i2',
        sourceTitle: 'Job',
        clientName: 'C',
        clientEmail: null,
        clientPhone: '+91 90000 00000',
        serviceAddress: null,
        scheduledAt: at,
        savedAt: at,
        savedBy: { name: 'Office' },
        lastEmail: { at, local: false },
        answers: {},
      },
    ],
  });
  assert.equal(
    relayed.slice(1).split('\r\n')[1],
    `"i2","Job","C","","'+91 90000 00000","","2040-01-05T09:00:00.000Z","2040-01-05T09:00:00.000Z","Office","2040-01-05T09:00:00.000Z"`,
    "a relay-accepted email has no local mark; a phone's leading + is neutralised like any formula",
  );
});

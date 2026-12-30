const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const templates = load('email-templates');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Insert variable puts {{name}} at the caret or over the selection', () => {
  assert.deepEqual(plain(templates.insertToken('Hi ,', 3, 3, 'client_name')), {
    text: 'Hi {{client_name}},',
    caret: 18,
  });
  assert.deepEqual(plain(templates.insertToken('Hi NAME!', 3, 7, 'client_name')), {
    text: 'Hi {{client_name}}!',
    caret: 18,
  });
  assert.ok(Object.keys(templates.tokenLabels).includes('balance'));
});

test('Only a changed message is sent with the email; the API rules are checked first', () => {
  const filled = { subject: 'Quote #12 from Acme', body: 'Hi Alex,\n\nHere is your quote.' };
  assert.equal(templates.changedMessage(filled, { ...filled }), null, 'untouched: the template is filled at send time');
  assert.equal(
    templates.changedMessage(filled, { subject: ' Quote #12 from Acme ', body: 'Hi Alex,\n\nHere is your quote.\n' }),
    null,
    'spaces at the ends do not count',
  );
  assert.deepEqual(plain(templates.changedMessage(filled, { subject: 'Your quote', body: 'Hi Alex' })), {
    subject: 'Your quote',
    body: 'Hi Alex',
  });
  assert.equal(templates.changedMessage(null, filled), null);
  assert.equal(templates.messageProblem(filled), null);
  assert.equal(templates.messageProblem({ subject: ' ', body: 'x' }), 'Write a subject.');
  assert.equal(
    templates.messageProblem({ subject: 'x'.repeat(201), body: 'x' }),
    'The subject is at most 200 characters.',
  );
  assert.equal(templates.messageProblem({ subject: 'x', body: '' }), 'Write a message.');
});

test('Every template kind has a title, a hint saying what follows it, and labelled variables', () => {
  const kinds = [
    'QUOTE',
    'INVOICE',
    'RECEIPT',
    'QUOTE_APPROVED',
    'STATEMENT',
    'SIGNED_DOCUMENT',
    'BOOKING_CONFIRMED',
    'REQUEST_RECEIVED',
    'CHECKLIST',
    'CHEMICAL_TREATMENT',
    'JOB_FOLLOW_UP',
  ];
  assert.deepEqual(Object.keys(templates.templateTitles), kinds);
  assert.deepEqual(Object.keys(templates.templateHints), kinds);
  for (const token of ['amount', 'payment_method', 'payment_date', 'statement_balance', 'appointment'])
    assert.ok(templates.tokenLabels[token], token);
});

test('An edited batch template keeps variables of its kind only and is sent only when changed', () => {
  const tokens = ['client_name', 'document_number', 'balance'];
  assert.equal(
    templates.templateProblem(
      { subject: 'Invoice #{{document_number}}', body: 'Hi {{client_name}}, {{balance}} is due.' },
      tokens,
    ),
    null,
  );
  assert.equal(
    templates.templateProblem({ subject: 'Invoice', body: 'Paid {{amount}}' }, tokens),
    'Unknown variable: {{amount}}.',
  );
  assert.equal(
    templates.templateProblem({ subject: 'Invoice', body: 'Hi {client_name}' }, tokens),
    'Write variables as {{name}}.',
  );
  assert.equal(templates.templateProblem({ subject: ' ', body: 'Hi' }, tokens), 'Write a subject.');
  const saved = { subject: 'Invoice #{{document_number}}', body: 'Hello' };
  assert.equal(templates.changedTemplate(saved, { subject: ' Invoice #{{document_number}} ', body: 'Hello\n' }), null);
  assert.deepEqual(
    plain(templates.changedTemplate(saved, { subject: 'Invoice #{{document_number}}', body: ' Hello again ' })),
    { subject: 'Invoice #{{document_number}}', body: 'Hello again' },
  );
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const preview = load('document-preview'),
  branding = load('branding');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The request names the sample and only the unsaved settings given', () => {
  assert.deepEqual(['quotes', 'invoices', 'jobs'].map(preview.previewKindForTab), ['QUOTE', 'INVOICE', 'JOB']);
  assert.deepEqual(plain(preview.previewRequest('INVOICE')), { kind: 'INVOICE' });
  assert.deepEqual(plain(preview.previewRequest('QUOTE', { documents: { quoteAsEstimate: true }, branding: null })), {
    kind: 'QUOTE',
    documents: { quoteAsEstimate: true },
  });
  assert.equal(preview.previewTitle('JOB'), 'Sample job PDF');
});

test('The Branding form reads the same for saving and previewing; a bad color is reported', () => {
  const data = new FormData();
  for (const [key, value] of [
    ['brandColor', '2f6b4f'],
    ['accentColor', ''],
    ['documentHeaderColor', '#aa0000'],
    ['logoSize', 'LARGE'],
    ['documentHeaderLayout', 'COMPACT'],
    ['documentHeaderStyle', 'MODERN'],
    ['documentFooterSize', 'MEDIUM'],
    ['pdfShowCompanyPhone', 'on'],
  ])
    data.append(key, value);
  const body = plain(branding.brandingFormPayload(data));
  assert.deepEqual(
    [
      body.brandColor,
      body.accentColor,
      body.documentHeaderColor,
      body.logoSize,
      body.documentHeaderLayout,
      body.documentHeaderStyle,
      body.documentFooterSize,
      body.pdfShowCompanyPhone,
      body.pdfShowCompanyEmail,
    ],
    ['#2F6B4F', null, '#AA0000', 'LARGE', 'COMPACT', 'MODERN', 'MEDIUM', true, false],
  );
  data.set('brandColor', 'green');
  assert.throws(() => branding.brandingFormPayload(data), /The main brand color must be a six-digit HEX code/);
});

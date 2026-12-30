const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const branding = load('branding');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Colors are entered as HEX and saved upper-case; empty means none', () => {
  assert.equal(branding.normalizeHex(' 2f6b4f ', 'Color'), '#2F6B4F');
  assert.equal(branding.normalizeHex('#F2B705', 'Color'), '#F2B705');
  assert.equal(branding.normalizeHex('', 'Color'), null);
  assert.throws(
    () => branding.normalizeHex('green', 'The accent color'),
    /The accent color must be a six-digit HEX code/,
  );
});

test('a logo is a PNG or JPG of at most 5 MB', () => {
  assert.equal(branding.logoProblem({ type: 'image/png', size: 1000 }), null);
  assert.equal(branding.logoProblem({ type: 'image/jpeg', size: branding.maxLogoBytes }), null);
  assert.equal(branding.logoProblem({ type: 'image/gif', size: 1000 }), 'Choose a PNG or JPG image.');
  assert.equal(
    branding.logoProblem({ type: 'image/png', size: branding.maxLogoBytes + 1 }),
    'A logo can be at most 5 MB.',
  );
});

test('the branding form sends colors, the logo size and every header choice', () => {
  assert.deepEqual(
    plain(
      branding.brandingPayload({
        brandColor: '2f6b4f',
        accentColor: '',
        documentHeaderColor: '#123456',
        logoSize: 'LARGE',
        checked: {
          pdfShowCompanyPhone: false,
          pdfShowCompanyEmail: true,
          pdfShowWebsite: true,
          pdfShowClientPhone: false,
        },
      }),
    ),
    {
      brandColor: '#2F6B4F',
      accentColor: null,
      documentHeaderColor: '#123456',
      logoSize: 'LARGE',
      pdfShowCompanyPhone: false,
      pdfShowCompanyEmail: true,
      pdfShowWebsite: true,
      pdfShowClientPhone: false,
      pdfShowClientCustomFields: false,
    },
  );
});

test('Style: the layout, style and footer size are sent; client custom fields are off unless ticked', () => {
  const body = plain(
    branding.brandingPayload({
      brandColor: '',
      accentColor: '',
      documentHeaderColor: '',
      logoSize: 'SMALL',
      headerLayout: 'ENVELOPE_DUAL',
      headerStyle: 'MODERN',
      footerSize: 'LARGE',
      checked: { pdfShowClientCustomFields: true },
    }),
  );
  assert.deepEqual(
    [
      body.documentHeaderLayout,
      body.documentHeaderStyle,
      body.documentFooterSize,
      body.pdfShowClientCustomFields,
      body.pdfShowClientPhone,
    ],
    ['ENVELOPE_DUAL', 'MODERN', 'LARGE', true, true],
  );
  assert.equal(
    'documentHeaderLayout' in
      plain(
        branding.brandingPayload({
          brandColor: '',
          accentColor: '',
          documentHeaderColor: '',
          logoSize: 'SMALL',
          checked: {},
        }),
      ),
    false,
    'a form without the selects leaves them unchanged',
  );
  assert.deepEqual(plain(branding.headerLayoutOptions.map((option) => option.value)), [
    'BASIC',
    'COMPACT',
    'ENVELOPE_SINGLE',
    'ENVELOPE_DUAL',
  ]);
  const clientFields = branding.headerChoices.find((choice) => choice.key === 'pdfShowClientCustomFields');
  const phone = branding.headerChoices.find((choice) => choice.key === 'pdfShowClientPhone');
  assert.deepEqual(
    [
      branding.headerChoiceOn(clientFields, {}),
      branding.headerChoiceOn(clientFields, { pdfShowClientCustomFields: true }),
      branding.headerChoiceOn(phone, {}),
      branding.headerChoiceOn(phone, { pdfShowClientPhone: false }),
    ],
    [false, true, true, false],
  );
});

test('Button text that reads on the brand color', () => {
  assert.deepEqual(
    ['#2d6147', '#000000', '#1d4ed8', '#ffffff', '#f4d35e', '#a3e635', 'nonsense'].map(branding.readableOn),
    ['#ffffff', '#ffffff', '#ffffff', '#1f2a1f', '#1f2a1f', '#1f2a1f', '#ffffff'],
  );
});

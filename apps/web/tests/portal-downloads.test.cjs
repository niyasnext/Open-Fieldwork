const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const downloads = load('portal-downloads');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Portal and staff-preview downloads', () => {
  assert.deepEqual(plain(downloads.portalDownload({ kind: 'quote', id: 'q1', number: 12 }, false)), {
    path: 'portal/quotes/q1/pdf',
    fileName: 'quote-12.pdf',
  });
  assert.deepEqual(plain(downloads.portalDownload({ kind: 'invoice', id: 'i 1', number: 7 }, false)), {
    path: 'portal/invoices/i%201/pdf',
    fileName: 'invoice-7.pdf',
  });
  assert.deepEqual(plain(downloads.portalDownload({ kind: 'receipt', id: 'p1', number: 7 }, false)), {
    path: 'portal/payments/p1/receipt',
    fileName: 'receipt-invoice-7.pdf',
  });
  assert.deepEqual(
    plain(downloads.portalDownload({ kind: 'receipt', id: 'p1', number: 7 }, true)),
    { path: 'payments/p1/receipt', fileName: 'receipt-invoice-7.pdf' },
    'a staff preview uses the staff download',
  );
  assert.equal(downloads.paymentMethodLabels.BANK_TRANSFER, 'Bank transfer');
});

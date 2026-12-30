const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { canWhatsapp, openedNotice } = load('whatsapp');

test('Who sees the WhatsApp button, and that opening it is not sending', () => {
  const admin = { role: 'ADMIN' },
    office = { role: 'OFFICE', permissions: { clients: 'VIEW' } },
    restricted = { role: 'OFFICE', permissions: { clients: 'NAME_ADDRESS' } },
    field = { role: 'FIELD' };
  for (const kind of ['CLIENT', 'QUOTE', 'JOB', 'VISIT', 'ASSESSMENT', 'INVOICE']) {
    assert.equal(canWhatsapp(admin, kind), true, kind);
    assert.equal(canWhatsapp(office, kind), true, kind);
    assert.equal(canWhatsapp(restricted, kind), false, `${kind}: no contact details with name and address only`);
    assert.equal(
      canWhatsapp(field, kind),
      kind === 'JOB' || kind === 'VISIT',
      `${kind}: field users on their own work`,
    );
  }
  assert.equal(canWhatsapp(null, 'CLIENT'), false);
  assert.equal(
    openedNotice('+971500000001'),
    'WhatsApp opened for +971500000001. Review the message and press Send in WhatsApp; Open Fieldwork does not know whether it was sent.',
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { clickToChatUrl, phoneHint, toE164, whatsappText } from './whatsapp-policy';

test("Numbers become E.164 from the international form or the company's country", () => {
  const ok = (raw: string, country: string | null) => {
    const result = toE164(raw, country);
    assert.equal(result.ok, true, `${raw} ${country}`);
    return result.ok ? result.e164 : '';
  };
  assert.equal(ok('+971 50 000 0001', null), '+971500000001');
  assert.equal(ok('00971-50-000-0001', 'IN'), '+971500000001', '00 is the international prefix');
  assert.equal(ok('050 000 0001', 'AE'), '+971500000001', 'the UAE trunk 0 is dropped');
  assert.equal(ok('090000 00001', 'IN'), '+919000000001');
  assert.equal(ok('90000 00001', 'IN'), '+919000000001');
  assert.equal(ok('055 000 0001', 'SA'), '+966550000001');
  assert.equal(ok('(415) 555-0134', 'US'), '+14155550134');
  assert.equal(ok('1 415 555 0134', 'US'), '+14155550134', 'a North American number may start with its 1');
  assert.equal(ok('3300 0001', 'QA'), '+97433000001');
  assert.equal(ok('+44 (0)7700 900123', 'GB'), '+447700900123', 'the (0) is dialed only inside the country');
  assert.equal(ok('0044 (0) 7700 900123', null), '+447700900123');
  assert.equal(ok('(0)7700 900123', 'GB'), '+447700900123');
  assert.equal(ok('91234 56789', 'IN'), '+919123456789', 'a local number may start with the digits of the code');
  const problem = (raw: string | null, country: string | null) => {
    const result = toE164(raw, country);
    assert.equal(result.ok, false, `${raw}`);
    return result.ok ? '' : result.problem;
  };
  assert.match(problem(null, 'AE'), /no phone number/);
  assert.match(problem('  ', 'AE'), /no phone number/);
  assert.match(problem('call the office', 'AE'), /not a phone number WhatsApp can use/);
  assert.match(problem('050 000 0001', null), /no country code/);
  assert.match(problem('050 000 0001', 'ZZ'), /no country code/);
  assert.match(problem('91 90000 00001', 'IN'), /country code already.*\+919000000001/);
  assert.match(problem('65 9123 4567', 'SG'), /country code already.*\+6591234567/);
  assert.match(problem('+971 12', null), /not a complete international number/);
  assert.match(problem('+0971500000001', null), /not a complete international number/);
  assert.match(problem('+97150000000000001', null), /not a complete international number/, 'more than 15 digits');
});

test('The message names the record, the click-to-chat link carries it, and the audit keeps four digits', () => {
  const base = { company: 'Greenway Services', clientName: 'Asha Rao', firstName: 'Asha' };
  assert.equal(whatsappText({ ...base, kind: 'CLIENT' }), 'Hello Asha, this is Greenway Services.');
  assert.equal(
    whatsappText({
      ...base,
      kind: 'QUOTE',
      number: 12,
      title: 'Gutters',
      hubUrl: 'https://app.example.invalid/client-hub/abc',
    }),
    'Hello Asha, this is Greenway Services about your quote #12 (Gutters). You can view it in our client hub: https://app.example.invalid/client-hub/abc',
  );
  assert.equal(
    whatsappText({ ...base, kind: 'INVOICE', number: 7 }),
    'Hello Asha, this is Greenway Services about your invoice #7.',
  );
  assert.equal(
    whatsappText({
      ...base,
      kind: 'VISIT',
      title: 'Lawn care',
      when: 'Tue 3 Nov 2026, 10:00 AM',
      address: '12 Lake Road, Kochi',
    }),
    'Hello Asha, this is Greenway Services. Your visit for Lawn care is booked for Tue 3 Nov 2026, 10:00 AM at 12 Lake Road, Kochi.',
  );
  assert.equal(
    whatsappText({ company: 'Greenway Services', clientName: 'Birch Studio', kind: 'ASSESSMENT', when: null }),
    'Hello Birch Studio, this is Greenway Services. Your assessment is booked for a time we will confirm.',
  );
  assert.equal(
    whatsappText({ ...base, kind: 'JOB', number: 4, title: 'Hedges' }),
    'Hello Asha, this is Greenway Services about your job #4 (Hedges).',
  );
  assert.equal(
    clickToChatUrl('+971500000001', 'Hello Asha & co, 10:00?'),
    'https://wa.me/971500000001?text=Hello%20Asha%20%26%20co%2C%2010%3A00%3F',
  );
  assert.equal(phoneHint('+971500000001'), '…0001');
});

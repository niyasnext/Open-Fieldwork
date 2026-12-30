const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const settings = load('company-settings');
const plain = (value) => JSON.parse(JSON.stringify(value));
const week = {
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '08:00', close: '17:00' },
  wed: { open: '08:00', close: '17:00' },
  thu: { open: '08:00', close: '17:00' },
  fri: { open: '08:00', close: '16:30' },
  sat: { open: '09:00', close: '13:00' },
  sun: null,
};

test('the hours editor starts from stored hours or a weekday default', () => {
  const rows = plain(settings.hoursRows(null));
  assert.deepEqual(rows.mon, { open: true, from: '08:00', to: '17:00' });
  assert.deepEqual(rows.sun, { open: false, from: '08:00', to: '17:00' });
  assert.deepEqual(plain(settings.hoursRows(week)).fri, { open: true, from: '08:00', to: '16:30' });
  assert.deepEqual(plain(settings.hoursFromRows(settings.hoursRows(week))), week, 'stored hours round-trip');
});

test('a day must open before it closes', () => {
  const rows = settings.hoursRows(week);
  assert.throws(
    () => settings.hoursFromRows({ ...rows, tue: { open: true, from: '17:00', to: '08:00' } }),
    /Tuesday must open before it closes/,
  );
  assert.equal(
    settings.hoursFromRows({ ...rows, tue: { open: false, from: 'bad', to: '' } }).tue,
    null,
    'closed days ignore their times',
  );
});

test('consecutive days with the same hours read together, in 24- or 12-hour time', () => {
  assert.deepEqual(plain(settings.hoursSummary(week)), [
    'Mon–Thu 08:00–17:00',
    'Fri 08:00–16:30',
    'Sat 09:00–13:00',
    'Sun Closed',
  ]);
  assert.deepEqual(plain(settings.hoursSummary(week, '12')), [
    'Mon–Thu 8:00 AM–5:00 PM',
    'Fri 8:00 AM–4:30 PM',
    'Sat 9:00 AM–1:00 PM',
    'Sun Closed',
  ]);
  const closed = Object.fromEntries(Object.keys(week).map((key) => [key, null]));
  assert.deepEqual(plain(settings.hoursSummary(closed)), ['Mon–Sun Closed']);
});

test('regional formats map to a locale and hour cycle for the web helpers', () => {
  assert.deepEqual(plain(settings.regionalFormat({ dateFormat: 'MDY', timeFormat: '24' })), {
    locale: 'en-US',
    hourCycle: 'h23',
  });
  assert.deepEqual(plain(settings.regionalFormat({ dateFormat: 'DMY', timeFormat: '12' })), {
    locale: 'en-GB',
    hourCycle: 'h12',
  });
  assert.deepEqual(plain(settings.regionalFormat(null)), {});
  assert.deepEqual(plain(settings.dateFormatOptions.map((option) => option.value)), [
    '',
    'MDY',
    'DMY',
    'MDY_NUMERIC',
    'DMY_NUMERIC',
    'YMD',
  ]);
  // Numeric dates.
  assert.deepEqual(plain(settings.regionalFormat({ dateFormat: 'MDY_NUMERIC' })), {
    locale: 'en-US',
    numericDates: true,
  });
  assert.deepEqual(plain(settings.regionalFormat({ dateFormat: 'DMY_NUMERIC' })), {
    locale: 'en-GB',
    numericDates: true,
  });
  assert.deepEqual(plain(settings.regionalFormat({ dateFormat: 'YMD', timeFormat: '24' })), {
    locale: 'en-CA',
    numericDates: true,
    hourCycle: 'h23',
  });
});

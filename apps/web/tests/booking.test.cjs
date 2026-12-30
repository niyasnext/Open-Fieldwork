const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const booking = load('booking');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Booking settings read plainly and start from the documented defaults', () => {
  assert.deepEqual([15, 60, 90, 180].map(booking.minutesLabel), ['15 min', '1 hour', '1 h 30 min', '3 hours']);
  const fresh = booking.newBooking(['u1']);
  assert.deepEqual(plain(fresh), {
    kind: 'ASSESSMENT',
    minutes: 60,
    interval: 30,
    earliestDays: 1,
    buffer: 30,
    approval: true,
    memberIds: ['u1'],
  });
  assert.equal(
    booking.bookingSummary(fresh),
    'Assessment booking · 1 hour · every 30 min · from 1 business day ahead · 30 min between appointments · needs approval',
  );
  assert.equal(
    booking.bookingSummary({ ...fresh, earliestDays: 0, buffer: 0, approval: false, interval: 120 }),
    'Assessment booking · 1 hour · every 2 hours · from today',
  );
  assert.deepEqual(plain(booking.areaCodes('411001\n 4110* ,SW1A 1AA;;\n')), ['411001', '4110*', 'SW1A 1AA']);
});

test('The time picker moves a week at a time inside the bookable window', () => {
  assert.equal(booking.dayLabel('2026-10-19'), 'Mon 19 Oct');
  assert.equal(booking.longDayLabel('2026-10-19'), 'Monday, 19 October 2026');
  assert.equal(booking.shiftDate('2026-10-30', 3), '2026-11-02');
  assert.equal(booking.nextWeek('2026-10-19', 1, '2026-10-19', '2026-12-15'), '2026-10-26');
  assert.equal(
    booking.nextWeek('2026-10-26', -1, '2026-10-21', '2026-12-15'),
    '2026-10-21',
    'never before the earliest day',
  );
  assert.equal(booking.nextWeek('2026-12-10', 1, '2026-10-19', '2026-12-15'), '2026-12-10', 'never past the last day');
  assert.equal(
    booking.declineNote('Meera Iyer', 'Greenway Services', 'Monday 19 October 2026 at 09:00'),
    "Hi Meera Iyer,\n\nThank you for booking with Greenway Services. Unfortunately we can't take the appointment on Monday 19 October 2026 at 09:00. Please contact us and we'll find another time.\n\nGreenway Services",
  );
});

test('Job booking services start from catalog items, and picks keep their ranges and total length', () => {
  const service = booking.serviceFromItem({
    id: 'p1',
    name: 'Lawn mowing',
    description: '  ',
    unitPriceCents: 4500,
    unitCostCents: 1000,
    taxable: true,
  });
  assert.deepEqual(plain(service), {
    productId: 'p1',
    name: 'Lawn mowing',
    description: null,
    minutes: 60,
    unitPriceCents: 4500,
    unitCostCents: 1000,
    taxable: true,
    allowQuantity: false,
    minQuantity: 1,
    maxQuantity: 1,
  });
  const job = {
    ...booking.newJobBooking(['u1']),
    services: [service, { ...service, productId: 'p2', name: 'Hedge trim' }],
  };
  assert.equal(
    booking.bookingSummary(job),
    'Job booking · 2 services · every 30 min · from 1 business day ahead · 30 min between appointments',
  );
  const services = [
    {
      id: 'mow',
      name: 'Lawn mowing',
      description: null,
      minutes: 60,
      unitPriceCents: 5000,
      allowQuantity: true,
      minQuantity: 1,
      maxQuantity: 4,
    },
    {
      id: 'trim',
      name: 'Hedge trim',
      description: null,
      minutes: 90,
      unitPriceCents: 3000,
      allowQuantity: false,
      minQuantity: 1,
      maxQuantity: 1,
    },
  ];
  let picks = booking.setPick([], services[0], 9);
  assert.deepEqual(plain(picks), [{ id: 'mow', quantity: 4 }], 'kept within the range');
  picks = booking.setPick(picks, services[1], 1);
  assert.deepEqual(plain(booking.pickedTotals(services, picks)), { minutes: 330, cents: 23000, tooLong: false });
  assert.deepEqual(
    plain(booking.setPick(picks, services[0], null)),
    [{ id: 'trim', quantity: 1 }],
    'unticking removes it',
  );
  assert.equal(booking.pickedTotals([{ ...services[0], minutes: 720 }, services[1]], picks).tooLong, true);
  assert.match(booking.priceLabel(14800, 'INR'), /148\.00/);
  assert.equal(booking.priceLabel(500, 'NOTACODE'), 'NOTACODE 5.00');
});

test("A form service starts from the catalog item's booking defaults; bookable items come first", () => {
  const item = {
    id: 'p1',
    name: 'Gutter clean',
    description: 'Front and back',
    unitPriceCents: 6000,
    unitCostCents: 0,
    taxable: true,
    bookable: true,
    bookingMinutes: 90,
    allowQuantity: true,
    minQuantity: 1,
    maxQuantity: 3,
  };
  assert.deepEqual(plain(booking.serviceFromItem(item)), {
    productId: 'p1',
    name: 'Gutter clean',
    description: 'Front and back',
    minutes: 90,
    unitPriceCents: 6000,
    unitCostCents: 0,
    taxable: true,
    allowQuantity: true,
    minQuantity: 1,
    maxQuantity: 3,
  });
  assert.deepEqual(
    plain(
      booking.serviceFromItem({ ...item, bookingMinutes: null, allowQuantity: false, minQuantity: 1, maxQuantity: 1 }),
    ).minutes,
    60,
    'an hour without a catalog duration',
  );
  assert.deepEqual(
    plain(
      booking
        .bookableFirst([
          { name: 'Weeding' },
          { name: 'Mowing', bookable: true },
          { name: 'Aeration', bookable: false },
          { name: 'Edging', bookable: true },
        ])
        .map((row) => row.name),
    ),
    ['Edging', 'Mowing', 'Aeration', 'Weeding'],
  );
});

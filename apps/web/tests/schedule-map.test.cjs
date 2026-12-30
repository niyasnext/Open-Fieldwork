const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { scheduleMap, PALETTE, UNASSIGNED, UNSCHEDULED } = load('schedule-map');
const plain = (value) => JSON.parse(JSON.stringify(value));
const pin = (latitude, longitude, locationSource = 'GEOCODED') => ({
  latitude,
  longitude,
  locationSource,
  address: 'x',
});
const person = (id, name) => ({ userId: id, user: { id, name } });
const when = (startAt, anytime) => (anytime ? `${startAt.slice(0, 10)} anytime` : startAt.slice(11, 16));

test('Map: appointments with pins, coloured by team member, unassigned grey and unscheduled amber', () => {
  const visits = [
    {
      id: 'v1',
      jobId: 'j1',
      startAt: '2026-10-20T09:00:00Z',
      status: 'SCHEDULED',
      job: { title: 'Hedges', client: { name: 'Asha' }, property: pin(25.2, 55.27) },
      assignments: [person('u2', 'Zara'), person('u1', 'Bilal')],
    },
    {
      id: 'v2',
      startAt: '2026-10-20T11:00:00Z',
      status: 'COMPLETED',
      job: { title: 'Lawn', client: { name: 'Omar' }, property: pin(25.1, 55.2, 'MANUAL') },
      assignments: [person('u2', 'Zara')],
    },
    {
      id: 'v3',
      startAt: '2026-10-21T00:00:00Z',
      anytime: true,
      status: 'SCHEDULED',
      job: { title: 'Pool', client: { name: 'Mona' }, property: pin(25.3, 55.3) },
      assignments: [],
    },
    {
      id: 'v4',
      startAt: '2026-10-21T08:00:00Z',
      status: 'SCHEDULED',
      job: {
        title: 'No pin',
        client: { name: 'Huda' },
        property: { latitude: null, longitude: null, locationSource: 'NOT_FOUND' },
      },
      assignments: [],
    },
    {
      id: 'v5',
      startAt: '2026-10-21T10:00:00Z',
      status: 'CANCELLED',
      job: { title: 'Cancelled', property: pin(25.4, 55.4) },
      assignments: [],
    },
  ];
  const assessments = [
    {
      id: 'a1',
      requestId: 'r1',
      startAt: '2026-10-22T07:30:00Z',
      status: 'SCHEDULED',
      request: { title: 'Quote visit', client: { name: 'Layla' }, property: pin(25.25, 55.3) },
      assignments: [person('u2', 'Zara')],
    },
  ];
  const unscheduled = [
    {
      id: 'u9',
      startAt: null,
      status: 'SCHEDULED',
      job: { title: 'Gutters', client: { name: 'Saeed' }, property: pin(25.05, 55.1) },
      assignments: [person('u1', 'Bilal')],
    },
  ];
  const map = plain(scheduleMap({ visits, assessments, unscheduled }, when));
  assert.deepEqual(
    map.points.map((point) => [point.id, point.label, point.color, point.who]),
    [
      ['visit-v1', '09:00 · Hedges · Asha', PALETTE[0], 'Bilal'],
      ['visit-v2', '11:00 · Lawn · Omar', PALETTE[1], 'Zara'],
      ['visit-v3', '2026-10-21 anytime · Pool · Mona', UNASSIGNED, 'Unassigned'],
      ['assessment-a1', '07:30 · Assessment: Quote visit · Layla', PALETTE[1], 'Zara'],
      ['unscheduled-u9', 'Unscheduled · Gutters · Saeed', UNSCHEDULED, 'Unscheduled'],
    ],
    'the first assignee by name sets the colour; cancelled work is left out; unscheduled come last',
  );
  assert.equal(map.missing, 1, 'one appointment has no pin');
  assert.deepEqual(map.legend, [
    { name: 'Bilal', color: PALETTE[0] },
    { name: 'Zara', color: PALETTE[1] },
    { name: 'Unassigned', color: UNASSIGNED },
    { name: 'Unscheduled', color: UNSCHEDULED },
  ]);
  assert.deepEqual(
    [map.points[0].latitude, map.points[0].longitude, map.points[0].recordId, map.points[0].kind, map.points[0].href],
    [25.2, 55.27, 'v1', 'visit', '/jobs/j1'],
  );
  assert.deepEqual(
    [map.points[3].href, map.points[1].href],
    ['/requests/r1', null],
    'an assessment opens its request; without a parent there is no link',
  );
});

test('An empty view, and colours past the palette repeat', () => {
  assert.deepEqual(plain(scheduleMap({ visits: [], assessments: [], unscheduled: [] }, when)), {
    points: [],
    missing: 0,
    legend: [],
  });
  const many = Array.from({ length: 10 }, (_, index) => ({
    id: `v${index}`,
    startAt: '2026-10-20T09:00:00Z',
    status: 'SCHEDULED',
    job: { title: 'Job', property: pin(25 + index / 100, 55) },
    assignments: [person(`u${index}`, `Person ${String(index).padStart(2, '0')}`)],
  }));
  const map = plain(scheduleMap({ visits: many, assessments: [], unscheduled: [] }, when));
  assert.equal(map.points[8].color, PALETTE[0]);
  assert.equal(map.legend.length, 10);
  // An unscheduled visit in the dated list (or a dated one in the unscheduled list) is not drawn twice.
  const once = plain(
    scheduleMap(
      {
        visits: [{ id: 'x', startAt: null, status: 'SCHEDULED', job: { property: pin(1, 1) } }],
        assessments: [],
        unscheduled: [{ id: 'y', startAt: '2026-10-20T09:00:00Z', status: 'SCHEDULED', job: { property: pin(1, 1) } }],
      },
      when,
    ),
  );
  assert.deepEqual(once.points, []);
});

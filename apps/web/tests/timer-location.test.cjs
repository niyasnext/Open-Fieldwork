const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { locate, waypointLink, waypointText } = load('timer-location');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The browser position when allowed, and nothing (never an error) otherwise', async () => {
  const at = Date.parse('2026-10-20T03:00:00Z');
  const allowed = {
    getCurrentPosition: (ok, _fail, options) => {
      assert.deepEqual(plain(options), { enableHighAccuracy: true, timeout: 50, maximumAge: 60000 });
      ok({ coords: { latitude: 9.9312, longitude: 76.2673, accuracy: 18.4 }, timestamp: at });
    },
  };
  assert.deepEqual(plain(await locate(allowed, 50)), {
    latitude: 9.9312,
    longitude: 76.2673,
    accuracyMeters: 18.4,
    capturedAt: '2026-10-20T03:00:00.000Z',
  });
  assert.equal(await locate({ getCurrentPosition: (_ok, fail) => fail({ code: 1 }) }, 50), null, 'declined');
  assert.equal(await locate({ getCurrentPosition: () => {} }, 10), null, 'no answer in time');
  assert.equal(
    await locate(
      {
        getCurrentPosition: () => {
          throw new Error('blocked');
        },
      },
      10,
    ),
    null,
    'a browser that throws',
  );
  assert.equal(await locate(undefined, 10), null, 'no geolocation at all');
  assert.equal(
    await locate(
      { getCurrentPosition: (ok) => ok({ coords: { latitude: 91, longitude: 0, accuracy: 5 }, timestamp: at }) },
      10,
    ),
    null,
    'an impossible position',
  );
  assert.equal(
    (
      await locate(
        { getCurrentPosition: (ok) => ok({ coords: { latitude: 1, longitude: 2, accuracy: 250000 }, timestamp: at }) },
        10,
      )
    ).accuracyMeters,
    100000,
    'accuracy capped at 100 km',
  );
});

test('A waypoint in words', () => {
  assert.equal(
    waypointText({ kind: 'START', latitude: 9.9312, longitude: 76.2673, accuracyMeters: 24.6 }),
    'Started · 9.931200, 76.267300 · within 25 m',
  );
  assert.equal(
    waypointText({ kind: 'STOP', latitude: -33.8688, longitude: 151.2093, accuracyMeters: 1500 }),
    'Stopped · -33.868800, 151.209300 · within 1.5 km',
  );
  assert.equal(
    waypointLink({ latitude: -33.8688, longitude: 151.2093 }),
    'https://www.google.com/maps/search/?api=1&query=-33.8688%2C151.2093',
  );
});

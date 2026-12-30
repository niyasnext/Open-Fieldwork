const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { formatLatLng, hasPin, locationStatus, mapsLinks, parseLatLng, plotPositions, testLocation } = load('maps');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Google Maps links use the pin, or the address without one', () => {
  const pinned = { latitude: 25.2048, longitude: 55.2708, locationSource: 'MANUAL', address: 'Villa 4', city: 'Dubai' };
  assert.deepEqual(plain(mapsLinks(pinned)), {
    open: 'https://www.google.com/maps/search/?api=1&query=25.2048%2C55.2708',
    directions: 'https://www.google.com/maps/dir/?api=1&destination=25.2048%2C55.2708',
  });
  assert.equal(
    mapsLinks({ address: ' 12 Lake Road ', city: 'Kochi', postalCode: '682001', locationSource: 'NOT_FOUND' }).open,
    'https://www.google.com/maps/search/?api=1&query=12%20Lake%20Road%2C%20Kochi%2C%20682001',
  );
  assert.equal(mapsLinks({ address: ' ', city: null }), null);
  assert.equal(hasPin({ latitude: 1, longitude: 2, locationSource: 'NOT_FOUND' }), false);
  assert.equal(hasPin({ latitude: null, longitude: 2, locationSource: 'MANUAL' }), false);
  assert.equal(formatLatLng({ latitude: 25.2, longitude: -0.12 }), '25.200000, -0.120000');
});

test('The pin says where it came from, and test locations say they are not real', () => {
  const fake = { mode: 'fake', test: true, retentionDays: 30 },
    google = { mode: 'google', test: false, retentionDays: 30 },
    off = { mode: 'off', test: false, retentionDays: 30 };
  assert.equal(locationStatus({ latitude: 1, longitude: 2, locationSource: 'MANUAL' }, off), 'Placed by hand');
  assert.equal(
    locationStatus({ latitude: 1, longitude: 2, locationSource: 'GEOCODED', locationPlaceId: 'ChIJ-real' }, google),
    'Found from the address with Google Maps; looked up again after 30 days',
  );
  assert.equal(
    locationStatus({ latitude: 1, longitude: 2, locationSource: 'GEOCODED', locationPlaceId: 'fake:0123' }, fake),
    'A test location from the address (made up, not a real place); looked up again after 30 days',
  );
  // Labelled by the provider that found it, even after maps are switched off or changed.
  assert.match(
    locationStatus({ latitude: 1, longitude: 2, locationSource: 'GEOCODED', locationPlaceId: 'fake:0123' }, off),
    /^A test location/,
  );
  assert.match(
    locationStatus({ latitude: 1, longitude: 2, locationSource: 'GEOCODED', locationPlaceId: 'ChIJ-real' }, off),
    /^Found from the address with Google Maps/,
  );
  assert.equal(testLocation({ locationSource: 'MANUAL', locationPlaceId: null }), false);
  assert.match(locationStatus({ locationSource: 'NOT_FOUND' }, google), /^The address was not found on the map/);
  assert.match(locationStatus({}, off), /Maps are not set up/);
  assert.match(locationStatus({}, null), /Maps are not set up/);
  assert.match(locationStatus({}, google), /looked up from the address shortly/);
});

test('Typed coordinates are read from one box or two and checked', () => {
  assert.deepEqual(plain(parseLatLng('25.2048, 55.2708')), {
    ok: true,
    point: { latitude: 25.2048, longitude: 55.2708 },
  });
  assert.deepEqual(plain(parseLatLng('25.2048 55.2708')), {
    ok: true,
    point: { latitude: 25.2048, longitude: 55.2708 },
  });
  assert.deepEqual(plain(parseLatLng(' -33.8688 ', '151.20931234')), {
    ok: true,
    point: { latitude: -33.8688, longitude: 151.209312 },
  });
  assert.match(parseLatLng('25°12′N', '55°16′E').problem, /decimal degrees/);
  assert.match(parseLatLng('', '').problem, /decimal degrees/);
  assert.match(parseLatLng('1e2', '5').problem, /decimal degrees/);
  assert.match(parseLatLng('91', '5').problem, /latitude must be between -90 and 90/);
  assert.match(parseLatLng('45', '-181').problem, /longitude must be between -180 and 180/);
});

test('The test plot fits points north up, keeping the scale of both axes', () => {
  assert.deepEqual(plain(plotPositions([], 300, 200)), []);
  assert.deepEqual(plain(plotPositions([{ latitude: 25, longitude: 55 }], 300, 200)), [{ x: 150, y: 100 }]);
  const [north, south] = plotPositions(
    [
      { latitude: 25.3, longitude: 55.2 },
      { latitude: 25.1, longitude: 55.2 },
    ],
    300,
    200,
    20,
  );
  assert.deepEqual([north.x, south.x], [150, 150]);
  assert.ok(north.y < south.y, 'north is up');
  assert.deepEqual([north.y, south.y], [20, 180]);
  const points = plotPositions(
    [
      { latitude: 0, longitude: 0 },
      { latitude: 0, longitude: 1 },
      { latitude: 1, longitude: 0 },
    ],
    400,
    400,
    0,
  );
  for (const point of points) assert.ok(point.x >= 0 && point.x <= 400 && point.y >= 0 && point.y <= 400);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { driveNote, driveRange, fitText, minutesText, typedMinutes } = load('availability');

test('Drive times and why they are missing', () => {
  assert.equal(minutesText(2580), 'about 43 min');
  assert.equal(minutesText(20), 'about 1 min');
  assert.equal(minutesText(3900), 'about 1 h 5 min');
  assert.equal(minutesText(3600), 'about 1 h');
  assert.equal(driveNote('ON', 'google'), null);
  assert.match(driveNote('ON', 'fake'), /test estimates/);
  assert.match(driveNote('OFF', 'off'), /Maps are not set up/);
  assert.match(driveNote('NO_PROPERTY', 'google'), /job with a property/);
  assert.match(driveNote('NO_PIN', 'google'), /no pin yet/);
  assert.match(driveNote('UNAVAILABLE', 'google'), /only the clock counts/);
  assert.match(driveNote('PARTIAL', 'google'), /25/);
  assert.equal(driveRange([{ driveSeconds: 700 }, { driveSeconds: 2580 }, { driveSeconds: null }]), '12–43 min drive');
  assert.equal(driveRange([{ driveSeconds: 600 }]), '10 min drive');
  assert.equal(driveRange([{ driveSeconds: null }]), null);
});

test('Available, unavailable and unfeasible in words', () => {
  const leg = (title, seconds, gapSeconds) => ({ id: 'x', title, seconds, gapSeconds });
  assert.equal(
    fitText({
      name: 'Omar',
      status: 'UNFEASIBLE',
      reason: 'DRIVE_FROM',
      previous: leg('Far hedges', 2580, 900),
      next: null,
    }),
    'Omar: unfeasible, about 43 min drive from Far hedges, 15 min between them',
  );
  assert.equal(
    fitText({ name: 'Omar', status: 'UNFEASIBLE', reason: 'DRIVE_TO', previous: null, next: leg('Lawn', 2400, 0) }),
    'Omar: unfeasible, about 40 min drive to Lawn, no time between them',
  );
  assert.equal(
    fitText({ name: 'Omar', status: 'UNAVAILABLE', reason: 'CONFLICT', conflict: { id: 'v', title: 'Far hedges' } }),
    'Omar: unavailable, Far hedges at this time',
  );
  assert.equal(
    fitText({ name: 'Asha', status: 'UNAVAILABLE', reason: 'OUTSIDE_HOURS' }),
    'Asha: unavailable, outside their working hours',
  );
  assert.equal(
    fitText({ name: 'Asha', status: 'UNAVAILABLE', reason: 'NO_HOURS' }),
    'Asha: unavailable, no working hours this day',
  );
  assert.equal(fitText({ name: 'Asha', status: 'AVAILABLE', previous: null, next: null }), null, 'nothing to say');
  assert.equal(
    fitText({ name: 'Asha', status: 'AVAILABLE', previous: leg('Hedges', 1200, 1800), next: leg('Stock', null, 600) }),
    'Asha: available, about 20 min drive from Hedges, 30 min between them',
  );
});

test('The typed appointment length', () => {
  assert.equal(typedMinutes('2046-03-05T10:00', '2046-03-05T11:30'), 90);
  assert.equal(typedMinutes('2046-03-05T10:00', '2046-03-05T10:00'), null);
  assert.equal(typedMinutes('', '2046-03-05T10:00'), null);
});

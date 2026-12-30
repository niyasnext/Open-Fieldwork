const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const chem = load('chemicals');
const plain = (value) => JSON.parse(JSON.stringify(value));
const chemicals = [
  {
    id: 'g',
    name: 'Glyphosate 41%',
    registrationNo: 'REG-100',
    defaultPest: 'Broadleaf weeds',
    active: true,
    inUse: true,
  },
  { id: 'n', name: 'Neem oil', registrationNo: null, defaultPest: 'Aphids', active: false, inUse: true },
  { id: 'c', name: 'Copper', registrationNo: null, defaultPest: null, active: true, inUse: false },
];

test('Treatments read as chemicals with concentrations and a time range', () => {
  assert.equal(
    chem.chemicalsLine([
      { name: 'Glyphosate 41%', concentration: '2%' },
      { name: 'Neem oil', concentration: null },
    ]),
    'Glyphosate 41% 2%, Neem oil',
  );
  assert.deepEqual(
    [
      chem.timeRange('09:00', '09:45'),
      chem.timeRange('09:00', null),
      chem.timeRange(null, '09:45'),
      chem.timeRange(null, null),
    ],
    ['09:00–09:45', 'from 09:00', 'until 09:45', ''],
  );
});

test('A tank mixture fills its active chemicals, and the first default pest is suggested', () => {
  const mixture = {
    id: 'm',
    name: 'Spring',
    active: true,
    items: [
      { chemicalId: 'n', concentration: '0.5%', name: 'Neem oil', active: false },
      { chemicalId: 'g', concentration: '2%', name: 'Glyphosate 41%', active: true },
      { chemicalId: 'c', concentration: null, name: 'Copper', active: true },
    ],
  };
  assert.deepEqual(plain(chem.mixtureRows(mixture)), [
    { chemicalId: 'g', concentration: '2%' },
    { chemicalId: 'c', concentration: '' },
  ]);
  assert.equal(
    chem.suggestedPest(
      [
        { chemicalId: 'c', concentration: '' },
        { chemicalId: 'g', concentration: '' },
      ],
      chemicals,
    ),
    'Broadleaf weeds',
    'the first chosen chemical with a default',
  );
  assert.equal(chem.suggestedPest([{ chemicalId: 'c', concentration: '' }], chemicals), '');
  assert.deepEqual(
    plain(chem.choosableChemicals(chemicals)).map((row) => row.id),
    ['g', 'c'],
    'inactive chemicals are not offered',
  );
  assert.deepEqual(
    plain(chem.choosableChemicals(chemicals, ['n'])).map((row) => row.id),
    ['g', 'n', 'c'],
    'unless already on the record being edited',
  );
});

test('The form sends empty choices as none and leaves out empty chemical rows', () => {
  const body = plain(
    chem.treatmentBody(
      {
        propertyId: 'p',
        jobId: '',
        applicatorId: '',
        appliedOn: '2026-10-16',
        startTime: '09:00',
        endTime: '',
        targetedPest: '  Aphids ',
        notes: '   ',
        units: 'L',
      },
      [
        { chemicalId: 'g', concentration: ' 2% ' },
        { chemicalId: '', concentration: '1%' },
        { chemicalId: 'c', concentration: '' },
      ],
    ),
  );
  assert.deepEqual(
    [body.propertyId, body.jobId, body.applicatorId, body.startTime, body.endTime],
    ['p', null, null, '09:00', null],
  );
  assert.deepEqual(body.items, [
    { chemicalId: 'g', concentration: '2%' },
    { chemicalId: 'c', concentration: null },
  ]);
  assert.deepEqual([body.targetedPest, body.notes, body.units, body.windDirection], ['Aphids', null, 'L', null]);
});

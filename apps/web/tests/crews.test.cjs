const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const crews = load('crews');
const plain = (value) => JSON.parse(JSON.stringify(value));

const member = (id, name, active = true) => ({ id, name, role: 'FIELD', active });
const north = {
  id: 'n',
  name: 'North crew',
  createdAt: '',
  updatedAt: '',
  members: [member('a', 'Ana'), member('b', 'Ben'), member('x', 'Xi', false)],
};
const south = { id: 's', name: 'South crew', createdAt: '', updatedAt: '', members: [member('c', 'Cai')] };

test('A crew reads as its active members', () => {
  assert.equal(crews.memberSummary(north), 'Ana and Ben');
  assert.equal(crews.memberSummary(south), 'Cai');
  assert.equal(crews.memberSummary({ members: [] }), 'No members yet');
  assert.equal(
    crews.memberSummary({ members: ['A', 'B', 'C', 'D', 'E'].map((name, i) => member(String(i), name)) }),
    'A, B, C and 2 more',
  );
});

test('One crew per team member; moving is explicit', () => {
  assert.equal(crews.crewOf([north, south], 'c').name, 'South crew');
  assert.equal(crews.crewOf([north, south], 'z'), null);
  assert.deepEqual(
    plain(crews.movingMembers([north, south], 'n', ['a', 'c']).map((entry) => [entry.userId, entry.crew.id])),
    [['c', 's']],
  );
  assert.deepEqual(plain(crews.movingMembers([north, south], null, ['d'])), []);
});

test('Crew names are required, short and unique ignoring case', () => {
  assert.equal(crews.crewNameProblem(' ', [north], null), 'Name the crew.');
  assert.equal(crews.crewNameProblem('north CREW', [north], null), 'A crew with this name already exists.');
  assert.equal(crews.crewNameProblem('North crew', [north], 'n'), null, 'a crew keeps its own name');
  assert.equal(crews.crewNameProblem('x'.repeat(81), [], null), 'Keep the name to 80 characters.');
});

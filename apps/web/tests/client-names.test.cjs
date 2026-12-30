const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const names = load('client-names');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The shown name and the line under it', () => {
  const person = {
    title: 'MS',
    firstName: 'Asha',
    lastName: 'Rao',
    companyName: 'Alder Works',
    companyNamePrimary: false,
  };
  assert.equal(names.nameFromParts(person), 'Asha Rao');
  assert.equal(names.nameDetail(person), 'Ms. Asha Rao · Alder Works');
  assert.equal(names.nameFromParts({ ...person, companyNamePrimary: true }), 'Alder Works');
  assert.equal(names.nameDetail({ ...person, companyNamePrimary: true }), 'Ms. Asha Rao');
  assert.equal(names.nameDetail({ ...person, title: null, companyName: null }), '', 'nothing repeats the name');
  assert.equal(names.nameDetail({ companyName: 'Alder Works' }), '');
  assert.equal(names.personLabel({ title: 'DR', lastName: 'Rao' }), 'Dr. Rao');
  assert.equal(names.nameDetail({}), '');
});

test('The form sends parts once any is filled, a single name otherwise, and explains what is missing', () => {
  const blank = { title: '', firstName: '', lastName: '', companyName: '', companyNamePrimary: false };
  assert.deepEqual(
    plain(names.namePayload({ ...blank, firstName: ' Asha ', lastName: 'Rao', companyNamePrimary: true }, false)),
    { title: null, firstName: 'Asha', lastName: 'Rao', companyName: null, companyNamePrimary: false },
  );
  assert.deepEqual(
    plain(
      names.namePayload(
        { ...blank, title: 'MR', lastName: 'Rao', companyName: 'Alder Works', companyNamePrimary: true },
        false,
      ),
    ),
    { title: 'MR', firstName: null, lastName: 'Rao', companyName: 'Alder Works', companyNamePrimary: true },
  );
  assert.deepEqual(plain(names.namePayload({ ...blank, name: ' Asha R. ' }, true)), { name: 'Asha R.' });
  assert.throws(
    () => names.namePayload({ ...blank, name: 'Asha' }, false),
    /Add a first name, last name or company name/,
  );
  assert.throws(
    () => names.namePayload({ ...blank, title: 'MR', companyName: 'Alder Works' }, false),
    /A title needs a first or last name/,
  );
  assert.equal(names.hasParts({ firstName: '  ' }), false);
});

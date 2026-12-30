const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const countries = load('countries');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The country list and its currencies', () => {
  const options = countries.countryOptions('en');
  assert.deepEqual(plain(options.leading.map((option) => option.code)), ['AU', 'CA', 'GB', 'US']);
  assert.deepEqual(plain([options.leading[0].name, options.leading[0].currency]), ['Australia', 'AUD']);
  assert.equal(options.leading.length + options.rest.length, 243);
  assert.ok(
    !options.rest.some((option) => ['AU', 'CA', 'GB', 'US'].includes(option.code)),
    'the leading four are not repeated',
  );
  const names = options.rest.map((option) => option.name);
  assert.deepEqual(plain(names), plain([...names].sort((a, b) => a.localeCompare(b))), 'the rest by name');
  assert.deepEqual(plain([countries.currencyOf('IN'), countries.currencyOf('ZZ')]), ['INR', null]);
});

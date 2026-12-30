import assert from 'node:assert/strict';
import test from 'node:test';
import { sameText } from './same-text';

test('characters with a meaning in a search pattern are matched as themselves', () => {
  assert.deepEqual(sameText('Ana@Example.invalid'), { equals: 'Ana@Example.invalid', mode: 'insensitive' });
  assert.equal(sameText('a_b@example.invalid').equals, 'a\\_b@example.invalid');
  assert.equal(sameText('50% \\ net').equals, '50\\% \\\\ net');
});

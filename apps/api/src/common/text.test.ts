import assert from 'node:assert/strict';
import test from 'node:test';
import { cutText } from './text';

test('text is cut at whole characters', () => {
  assert.equal(cutText('Garden care', 20), 'Garden care');
  assert.equal(cutText('Garden care', 6), 'Garden');
  assert.equal(cutText('abc🌿🌿', 4), 'abc🌿');
  assert.equal(cutText('🌿🌿🌿', 2), '🌿🌿');
});

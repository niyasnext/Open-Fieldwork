import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordIdOf, routeOf } from './route';

const request = (path: string, params: Record<string, string> = {}) => ({ route: { path }, params });

test('rules see the route as declared, without the prefix', () => {
  assert.equal(routeOf(request('/api/v1/clients/:id/billing')), '/clients/:id/billing');
  assert.equal(routeOf(request('/api/v1/invoices')), '/invoices');
  assert.equal(routeOf(request('/api/v1')), '/');
  assert.throws(() => routeOf({ route: undefined }), /matched route/);
});

test('the record of a route is the id after its first segment', () => {
  assert.equal(recordIdOf(request('/api/v1/clients/:id/files/:fileId', { id: 'c1', fileId: 'f1' })), 'c1');
  assert.equal(recordIdOf(request('/api/v1/properties/:propertyId', { propertyId: 'p1' })), 'p1');
  assert.equal(recordIdOf(request('/api/v1/clients/summary')), null);
  assert.equal(recordIdOf(request('/api/v1/clients')), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute } from '../public/js/route.js';

test('parseRoute', () => {
  assert.deepEqual(parseRoute('/'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/t/12'), { view: 'table', tableId: 12 });
  assert.deepEqual(parseRoute('/t/abc'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/admin'), { view: 'admin' });
});

test('parseRoute: anything else is the lobby', () => {
  assert.deepEqual(parseRoute('/t/'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/t/12/x'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/nope'), { view: 'lobby' });
  assert.deepEqual(parseRoute(''), { view: 'lobby' });
});

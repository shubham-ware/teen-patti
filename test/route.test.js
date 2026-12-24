import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, tablePath } from '../public/js/route.js';

test('parseRoute', () => {
  assert.deepEqual(parseRoute('/'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/t/12'), { view: 'table', tableId: 12, game: 'teenpatti' });
  assert.deepEqual(parseRoute('/poker/7'), { view: 'table', tableId: 7, game: 'poker' });
  assert.deepEqual(parseRoute('/t/abc'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/admin'), { view: 'dashboard' });
  assert.deepEqual(parseRoute('/shop'), { view: 'shop' });
});

test('parseRoute: anything else is the lobby', () => {
  assert.deepEqual(parseRoute('/t/'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/t/12/x'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/nope'), { view: 'lobby' });
  assert.deepEqual(parseRoute(''), { view: 'lobby' });
});

test('tablePath', () => {
  assert.equal(tablePath(7, 'poker'), '/poker/7');
  assert.equal(tablePath(7, 'teenpatti'), '/t/7');
  assert.equal(tablePath(7), '/t/7');
});

test('parseRoute: poker paths need digits only', () => {
  assert.deepEqual(parseRoute('/poker/x'), { view: 'lobby' });
  assert.deepEqual(parseRoute('/poker/7/y'), { view: 'lobby' });
});

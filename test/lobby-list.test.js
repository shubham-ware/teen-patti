import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterTables, lobbyFilters } from '../public/js/lobby-list.js';

test('filterTables: all, by mode, main table first', () => {
  const rows = [{ id: 3, modeId: 'ak47', main: false }, { id: 1, modeId: 'classic', main: true }, { id: 2, modeId: 'ak47', main: false }];
  assert.deepEqual(filterTables(rows, 'all').map((r) => r.id), [1, 2, 3]);
  assert.deepEqual(filterTables(rows, 'ak47').map((r) => r.id), [2, 3]);
  assert.deepEqual(filterTables(rows, 'joker'), []);
});

test('filterTables: the main table leads even with a higher id, and the input is left alone', () => {
  const rows = [{ id: 5, modeId: 'classic', main: false }, { id: 9, modeId: 'classic', main: true }];
  assert.deepEqual(filterTables(rows, 'all').map((r) => r.id), [9, 5]);
  assert.deepEqual(rows.map((r) => r.id), [5, 9]);
});

test('lobbyFilters puts All first', () => {
  assert.deepEqual(lobbyFilters([{ id: 'classic', name: 'Classic' }]).map((f) => f.label), ['All', 'Classic']);
  assert.deepEqual(lobbyFilters([{ id: 'muflis', name: 'Muflis' }]), [{ id: 'all', label: 'All' }, { id: 'muflis', label: 'Muflis' }]);
});

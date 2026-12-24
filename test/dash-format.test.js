import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtChips, pct, sparkPath, hourRange, ago } from '../public/js/dash-format.js';

test('fmtChips: plain under 1,000, then k and M', () => {
  assert.equal(fmtChips(999), '999');
  assert.equal(fmtChips(1234), '1.2k');
  assert.equal(fmtChips(41000), '41k');
  assert.equal(fmtChips(8_400_000), '8.4M');
  assert.equal(fmtChips(-12000), '−12k');
  assert.equal(fmtChips(0), '0');
});

test('pct: null is a dash', () => {
  assert.equal(pct(null), '—');
  assert.equal(pct(2.13), '2.1%');
  assert.equal(pct(61), '61%');
});

test('sparkPath: empty, flat and rising', () => {
  assert.equal(sparkPath([], 100, 20), '');
  assert.equal(sparkPath([3, 3, 3], 100, 20), 'M0 10 L50 10 L100 10');
  assert.equal(sparkPath([0, 10], 100, 20), 'M0 20 L100 0');
  assert.equal(sparkPath([5], 100, 20), 'M0 10 L100 10');
});

test('hourRange', () => {
  assert.equal(hourRange(null), '—');
  assert.equal(hourRange({ startHour: 21, endHour: 23 }), '9–11 pm');
  assert.equal(hourRange({ startHour: 11, endHour: 13 }), '11 am–1 pm');
  assert.equal(hourRange({ startHour: 22, endHour: 24 }), '10 pm–12 am');
  assert.equal(hourRange({ startHour: 0, endHour: 2 }), '12–2 am');
});

test('ago', () => {
  assert.equal(ago(5_000), 'just now');
  assert.equal(ago(90_000), '1 min ago');
  assert.equal(ago(2 * 60 * 60_000), '2 h ago');
});

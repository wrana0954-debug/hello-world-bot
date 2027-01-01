import test from 'node:test';
import assert from 'node:assert';
import { formatDate, formatTime, getMonthRange } from './dateUtils';

const month = (date: Date, first: string, last: string) =>
  assert.deepStrictEqual(getMonthRange(date), [first, last]);

test('31-day month', () => month(new Date(2026, 11, 15), '2026-12-01', '2026-12-31'));
test('30-day month', () => month(new Date(2026, 3, 10), '2026-04-01', '2026-04-30'));
test('leap-year February', () => month(new Date(2028, 1, 5), '2028-02-01', '2028-02-29'));
test('normal February', () => month(new Date(2027, 1, 5), '2027-02-01', '2027-02-28'));
test('date just after midnight stays local', () =>
  assert.strictEqual(formatDate(new Date(2027, 0, 1, 0, 5)), '2027-01-01'));
test('check-in time', () => assert.strictEqual(formatTime('2027-01-01 9:05:00'), '09:05'));
test('missing time', () => assert.strictEqual(formatTime(null), '-'));

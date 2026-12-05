import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { weeklySlotOverlapsInterval } from '../src/openpath/schedule-time.js';

void describe('openpath schedule-time adapter', () => {
  void test('re-exports weekly/one-off overlap detection through the local boundary', () => {
    // Thursday 2026-12-10, 12:00-14:00 Europe/Madrid.
    const startAt = new Date('2026-12-10T11:00:00Z');
    const endAt = new Date('2026-12-10T13:00:00Z');
    const slot = { dayOfWeek: 4, startTime: '13:00', endTime: '15:00' };
    assert.equal(weeklySlotOverlapsInterval(slot, startAt, endAt, 'Europe/Madrid'), true);
    assert.equal(
      weeklySlotOverlapsInterval({ ...slot, dayOfWeek: 3 }, startAt, endAt, 'Europe/Madrid'),
      false
    );
  });
});

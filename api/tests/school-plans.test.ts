import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  CLASSROOM_DEVICE_LIMIT,
  PAID_PLANS_OPEN,
  REMOTE_SESSION_PRICE,
  SCHOOL_PLANS,
  getSchoolPlanForClassrooms,
} from '@classroompath/contracts';

describe('school plans contract', () => {
  test('has one source for the four plans and commercial values', () => {
    assert.deepEqual(
      SCHOOL_PLANS.map((plan) => ({
        id: plan.id,
        maxClassrooms: plan.maxClassrooms,
        annualPrice: plan.annualPrice,
      })),
      [
        { id: 'free', maxClassrooms: 1, annualPrice: 0 },
        { id: 'small', maxClassrooms: 3, annualPrice: 190 },
        { id: 'medium', maxClassrooms: 10, annualPrice: 350 },
        { id: 'large', maxClassrooms: 25, annualPrice: 590 },
      ]
    );
    assert.equal(PAID_PLANS_OPEN, true);
    assert.equal(REMOTE_SESSION_PRICE, 149);
    assert.equal(CLASSROOM_DEVICE_LIMIT, 30);
  });

  for (const [classrooms, id, max, price] of [
    [1, 'free', 1, 0],
    [2, 'small', 3, 190],
    [3, 'small', 3, 190],
    [4, 'medium', 10, 350],
    [10, 'medium', 10, 350],
    [11, 'large', 25, 590],
    [25, 'large', 25, 590],
  ] as const) {
    test(`maps ${String(classrooms)} classrooms to the right plan`, () => {
      const plan = getSchoolPlanForClassrooms(classrooms);
      assert.ok(plan);
      assert.equal(plan.id, id);
      assert.equal(plan.maxClassrooms, max);
      assert.equal(plan.annualPrice, price);
    });
  }

  test('returns null above 25 classrooms', () => {
    assert.equal(getSchoolPlanForClassrooms(26), null);
  });
});

import { describe, expect, it } from 'vitest';
import {
  CLASSROOM_DEVICE_LIMIT,
  PAID_PLANS_OPEN,
  REMOTE_SESSION_PRICE,
  SCHOOL_PLANS,
  getSchoolPlanForClassrooms,
} from '@classroompath/contracts';
import { formatCurrency, getIncludedPerClassroom, getNotIncludedBasePlan } from '../pricing-data';
import { translateClassroomPathText } from '../../i18n/classroompath-i18n-catalog';

describe('pricing-data', () => {
  describe('school plans', () => {
    it('defines the four plans and the shared commercial constants', () => {
      expect(SCHOOL_PLANS.map((plan) => plan.id)).toEqual(['free', 'small', 'medium', 'large']);
      expect(SCHOOL_PLANS.map((plan) => plan.annualPrice)).toEqual([0, 149, 290, 490]);
      expect(SCHOOL_PLANS.map((plan) => plan.maxClassrooms)).toEqual([1, 3, 10, 25]);
      expect(PAID_PLANS_OPEN).toBe(false);
      expect(REMOTE_SESSION_PRICE).toBe(149);
      expect(CLASSROOM_DEVICE_LIMIT).toBe(30);
    });

    it.each([
      [1, 'free', 1, 0],
      [2, 'small', 3, 149],
      [3, 'small', 3, 149],
      [4, 'medium', 10, 290],
      [10, 'medium', 10, 290],
      [11, 'large', 25, 490],
      [25, 'large', 25, 490],
    ])('returns the right plan for %i classrooms', (classrooms, id, max, price) => {
      const plan = getSchoolPlanForClassrooms(classrooms);
      expect(plan).not.toBeNull();
      expect(plan?.id).toBe(id);
      expect(plan?.maxClassrooms).toBe(max);
      expect(plan?.annualPrice).toBe(price);
    });

    it('returns null above 25 classrooms', () => {
      expect(getSchoolPlanForClassrooms(26)).toBeNull();
    });
  });

  describe('formatCurrency', () => {
    it('formats euros with the active locale', () => {
      expect(formatCurrency(490, 'es').replace(/\s/g, ' ')).toContain('490 €');
      expect(formatCurrency(490, 'en').replace(/\s/g, ' ')).toContain('€490');
    });
  });

  describe('presentation lists', () => {
    it('keeps the included and not included lists populated', () => {
      const t = (key: Parameters<typeof translateClassroomPathText>[1]) =>
        translateClassroomPathText('es', key);
      const included = getIncludedPerClassroom(t);
      const notIncluded = getNotIncludedBasePlan(t);

      expect(included.length).toBeGreaterThan(0);
      expect(notIncluded.length).toBeGreaterThan(0);
      expect(included.join(' ')).toContain('Guía de instalación');
      expect(included.join(' ')).not.toContain('planes de pago');
      expect(notIncluded.join(' ')).toContain('Soporte prioritario');
      expect(getIncludedPerClassroom(t, true).join(' ')).toContain(
        'Ayuda por correo en los planes de pago'
      );
    });
  });
});

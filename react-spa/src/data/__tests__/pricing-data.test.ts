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
      expect(SCHOOL_PLANS.map((plan) => plan.annualPrice)).toEqual([0, 190, 350, 590]);
      expect(SCHOOL_PLANS.map((plan) => plan.maxClassrooms)).toEqual([1, 3, 10, 25]);
      expect(PAID_PLANS_OPEN).toBe(true);
      expect(REMOTE_SESSION_PRICE).toBe(149);
      expect(CLASSROOM_DEVICE_LIMIT).toBe(30);
    });

    it.each([
      [1, 'free', 1, 0],
      [2, 'small', 3, 190],
      [3, 'small', 3, 190],
      [4, 'medium', 10, 350],
      [10, 'medium', 10, 350],
      [11, 'large', 25, 590],
      [25, 'large', 25, 590],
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
      expect(formatCurrency(590, 'es').replace(/\s/g, ' ')).toContain('590 €');
      expect(formatCurrency(590, 'en').replace(/\s/g, ' ')).toContain('€590');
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
      const includedText = included.join(' ');
      expect(includedText).toContain('Guía de instalación paso a paso');
      expect(includedText).toContain(
        'Soporte por correo para incidencias del servicio en planes de pago'
      );
      expect(includedText).toContain('Listas de webs permitidas por aula y horarios');
      expect(includedText).toContain('Servicio alojado en la Unión Europea');
      const notIncludedText = notIncluded.join(' ');
      expect(notIncludedText).toContain('Ver ni grabar las pantallas del alumnado');
      expect(notIncludedText).toContain('Móviles, tabletas ni Chromebooks');
      expect(notIncludedText).toContain('Integración con Active Directory, SAML');
      expect(notIncludedText).not.toContain('Políticas muy personalizadas');

      const includedWithoutPaidSupport = getIncludedPerClassroom(t, false).join(' ');
      expect(includedWithoutPaidSupport).not.toContain('planes de pago');
      expect(includedWithoutPaidSupport).toContain('Guía de instalación paso a paso');
    });
  });
});

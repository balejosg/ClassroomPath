import { PAID_PLANS_OPEN } from '@classroompath/contracts';

import type { ProductLocale } from '../openpath/public-i18n';
import type { ClassroomPathT } from '../i18n/classroompath-i18n';

export function getIncludedPerClassroom(
  t: ClassroomPathT,
  paidPlansOpen: boolean = PAID_PLANS_OPEN
) {
  return [
    t('pricing.data.included.devices'),
    t('pricing.data.included.policies'),
    t('pricing.data.included.requests'),
    t('pricing.data.included.admin'),
    t('pricing.data.included.hosting'),
    t('pricing.data.included.updates'),
    t('pricing.data.included.guide'),
    ...(paidPlansOpen ? [t('pricing.data.included.support')] : []),
    t('pricing.data.included.openpath'),
  ];
}

export function getNotIncludedBasePlan(t: ClassroomPathT) {
  return [
    t('pricing.data.notIncluded.screens'),
    t('pricing.data.notIncluded.devices'),
    t('pricing.data.notIncluded.installation'),
    t('pricing.data.notIncluded.phoneSupport'),
    t('pricing.data.notIncluded.directory'),
    t('pricing.data.notIncluded.custom'),
  ];
}

function toIntlLocale(locale: ProductLocale): string {
  return locale === 'es' ? 'es-ES' : 'en-US';
}

export function formatCurrency(value: number, locale: ProductLocale = 'es') {
  return new Intl.NumberFormat(toIntlLocale(locale), {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(value);
}

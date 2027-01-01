import { PAID_PLANS_OPEN } from '@classroompath/contracts';

import { translateClassroomPathText, type ClassroomPathT } from '../i18n/classroompath-i18n';

export type FaqItem = {
  q: string;
  a: string;
  link?: {
    href: string;
    label: string;
  };
};

export function getLandingFaqs(
  t: ClassroomPathT,
  paidPlansOpen: boolean = PAID_PLANS_OPEN
): FaqItem[] {
  return [
    {
      q: t('faq.landing.screenTime.q'),
      a: t('faq.landing.screenTime.a'),
    },
    {
      q: t('faq.landing.filter.q'),
      a: t('faq.landing.filter.a'),
    },
    {
      q: t('faq.landing.openSource.q'),
      a: t('faq.landing.openSource.a'),
    },
    {
      q: t('faq.landing.fit.q'),
      a: t('faq.landing.fit.a'),
    },
    {
      q: t('faq.landing.time.q'),
      a: t(paidPlansOpen ? 'faq.landing.time.a' : 'faq.landing.time.a.freeOnly'),
    },
  ];
}

export const LANDING_FAQS = getLandingFaqs((key, params) =>
  translateClassroomPathText('en', key, params)
);

export function getPricingFaqs(
  t: ClassroomPathT,
  options: { guideHref?: string; paidPlansOpen?: boolean } | boolean = {}
): FaqItem[] {
  const settings = typeof options === 'boolean' ? { paidPlansOpen: options } : options;
  const paidPlansOpen = settings.paidPlansOpen ?? PAID_PLANS_OPEN;

  return [
    {
      q: t('faq.pricing.classroom.q'),
      a: t('faq.pricing.classroom.a'),
    },
    {
      q: t('faq.pricing.more.q'),
      a: t(paidPlansOpen ? 'faq.pricing.more.a' : 'faq.pricing.more.a.freeOnly'),
    },
    {
      q: t('faq.pricing.install.q'),
      a: t('faq.pricing.install.a'),
      ...(settings.guideHref
        ? { link: { href: settings.guideHref, label: t('pricing.guide.link') } }
        : {}),
    },
    {
      q: t('faq.pricing.help.q'),
      a: t(paidPlansOpen ? 'faq.pricing.help.a' : 'faq.pricing.help.a.freeOnly'),
    },
    {
      q: t('faq.pricing.payment.q'),
      a: t(paidPlansOpen ? 'faq.pricing.payment.a' : 'faq.pricing.payment.a.freeOnly'),
    },
    {
      q: t('faq.pricing.cheap.q'),
      a: t('faq.pricing.cheap.a'),
    },
    {
      q: t('faq.pricing.close.q'),
      a: t('faq.pricing.close.a'),
    },
    {
      q: t('faq.pricing.difference.q'),
      a: t('faq.pricing.difference.a'),
    },
  ];
}

export const PRICING_FAQS = getPricingFaqs((key, params) =>
  translateClassroomPathText('en', key, params)
);

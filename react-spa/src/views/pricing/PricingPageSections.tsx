/**
 * PricingPageSections -- named section components that compose the public pricing page.
 *
 * The four school plans and their numbers come from `@classroompath/contracts`; this file
 * only renders them with translated copy and presentation data from src/data/pricing-data.
 */
import React from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  CLASSROOM_DEVICE_LIMIT,
  MAX_SELF_SERVICE_CLASSROOMS,
  PAID_PLANS_OPEN,
  SCHOOL_PLANS,
  type SchoolPlan,
} from '@classroompath/contracts';

import { BrandMark } from '../../components/BrandMark';
import { ContactForm, type ContactFormPrefill } from '../../components/ContactForm';
import { FaqAccordion } from '../../components/FaqAccordion';
import { RevealSection } from '../../components/RevealSection';
import { getPricingFaqs } from '../../data/faqs';
import {
  formatCurrency,
  getIncludedPerClassroom,
  getNotIncludedBasePlan,
} from '../../data/pricing-data';
import { useClassroomPathI18n, useClassroomPathT } from '../../i18n/classroompath-i18n';
import type { ClassroomPathI18nKey } from '../../i18n/classroompath-i18n-catalog';

const PLAN_NAME_KEYS: Record<(typeof SCHOOL_PLANS)[number]['id'], ClassroomPathI18nKey> = {
  free: 'pricing.plan.free.name',
  small: 'pricing.plan.small.name',
  medium: 'pricing.plan.medium.name',
  large: 'pricing.plan.large.name',
};

export function PricingPageHeader({ onNavigateToLogin }: { onNavigateToLogin: () => void }) {
  const t = useClassroomPathT();
  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-slate-900">
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 sm:gap-4">
          <a href="/" className="flex min-w-0 items-center gap-3">
            <BrandMark className="h-10 w-10 shrink-0" eager />
            <div className="min-w-0">
              <div className="truncate text-base font-semibold tracking-tight text-white">
                ClassroomPath
              </div>
              <div className="truncate text-xs text-slate-400">{t('public.nav.tagline')}</div>
            </div>
          </a>

          <div className="flex shrink-0 items-center gap-2 sm:gap-5">
            <a
              href="/"
              className="hidden text-sm font-medium text-slate-300 transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center"
            >
              {t('public.nav.home')}
            </a>
            <a
              href="/guias"
              className="hidden text-sm font-medium text-slate-300 transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center"
            >
              {t('public.nav.guides')}
            </a>
            <a
              href="/login"
              onClick={(event) => {
                event.preventDefault();
                onNavigateToLogin();
              }}
              className="hidden text-sm font-medium text-slate-400 transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center"
            >
              {t('public.nav.access')}
            </a>
            <a
              href="/register"
              className="inline-flex shrink-0 items-center whitespace-nowrap rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white shadow-lg shadow-sky-900/50 transition hover:bg-sky-500 sm:px-4 sm:text-sm touch:min-h-11"
            >
              {t('public.nav.requestActivation')}
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}

export function PricingHero({
  paidPlansOpen = PAID_PLANS_OPEN,
}: {
  paidPlansOpen?: boolean;
} = {}) {
  const t = useClassroomPathT();
  return (
    <section className="relative overflow-hidden border-b border-white/10 bg-slate-900">
      <div
        className="absolute inset-0 opacity-90"
        style={{
          background:
            'radial-gradient(circle at top left, rgba(56, 189, 248, 0.16), transparent 34%), radial-gradient(circle at bottom right, rgba(14, 116, 144, 0.22), transparent 30%)',
        }}
      />
      <div
        className="absolute inset-0 opacity-[0.08]"
        style={{
          backgroundImage: 'radial-gradient(#ffffff 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      />

      <div className="relative mx-auto max-w-5xl px-6 pb-20 pt-16 lg:px-8 lg:pb-28 lg:pt-20">
        <div className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-4 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-sky-300">
          {t('pricing.hero.badge')}
        </div>
        <h1 className="mt-6 max-w-4xl text-4xl font-semibold tracking-tight text-white sm:text-5xl lg:text-6xl">
          {t(paidPlansOpen ? 'pricing.hero.title' : 'pricing.hero.title.freeOnly')}
        </h1>
        <p className="mt-6 max-w-3xl text-lg leading-8 text-slate-200">
          {t(paidPlansOpen ? 'pricing.hero.body' : 'pricing.hero.body.freeOnly')}
        </p>
        <div className="mt-8 flex flex-wrap gap-4">
          <a
            href="/register"
            className="rounded-lg bg-sky-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-sky-900/50 transition hover:bg-sky-500"
          >
            {t('pricing.cta.free')}
          </a>
          <a
            href="#pricing"
            className="rounded-lg border border-white/10 bg-white/5 px-6 py-3 text-sm font-semibold text-white transition hover:bg-white/10"
          >
            {t('pricing.hero.seePlans')}
          </a>
        </div>
      </div>
    </section>
  );
}

export function PricingTiersSection({
  paidPlansOpen = PAID_PLANS_OPEN,
  onSelectPaidPlan,
}: {
  paidPlansOpen?: boolean;
  onSelectPaidPlan?: (plan: SchoolPlan) => void;
} = {}) {
  const { locale, t } = useClassroomPathI18n();
  return (
    <RevealSection id="pricing" className="border-b border-slate-200 bg-slate-50">
      <div className="mx-auto max-w-7xl px-6 py-20 lg:px-8">
        <div className="max-w-3xl">
          <div className="text-sm font-semibold uppercase tracking-[0.18em] text-sky-700">
            {t('pricing.tiers.label')}
          </div>
          <h2 className="mt-4 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            {t(paidPlansOpen ? 'pricing.tiers.title' : 'pricing.tiers.title.freeOnly')}
          </h2>
          <p className="mt-5 text-base leading-8 text-slate-600">
            {t(paidPlansOpen ? 'pricing.tiers.body' : 'pricing.tiers.body.freeOnly')}
          </p>
        </div>

        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {SCHOOL_PLANS.map((plan) => {
            const isFree = plan.annualPrice === 0;
            return (
              <div
                key={plan.id}
                data-testid={`pricing-plan-${plan.id}`}
                className="flex flex-col rounded-[2rem] border border-slate-200 bg-white p-6 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <h3 className="text-lg font-semibold text-slate-900">
                    {t(PLAN_NAME_KEYS[plan.id])}
                  </h3>
                  {!isFree && !paidPlansOpen ? (
                    <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                      {t('pricing.plan.later')}
                    </span>
                  ) : null}
                </div>
                <div className="mt-5 text-4xl font-semibold tracking-tight text-slate-950">
                  {formatCurrency(plan.annualPrice, locale)}
                </div>
                <div className="mt-1 text-sm text-slate-500">
                  {isFree ? t('pricing.plan.forever') : t('pricing.plan.pricePerYear')}
                </div>
                <p className="mt-4 text-sm leading-7 text-slate-600">
                  {plan.maxClassrooms === 1
                    ? t('pricing.plan.classroomsOne')
                    : t('pricing.plan.classroomsOther', { count: plan.maxClassrooms })}
                </p>
                <p className="mt-2 text-sm leading-7 text-slate-600">
                  {isFree ? (
                    <a
                      href="/guia-instalacion.html"
                      className="font-medium text-sky-700 underline hover:text-sky-600"
                    >
                      {t('pricing.guide.link')}
                    </a>
                  ) : (
                    t('pricing.plan.helpPaid')
                  )}
                </p>
                {isFree ? (
                  <a
                    href="/register"
                    className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 touch:min-h-11"
                  >
                    {t('pricing.cta.free')}
                  </a>
                ) : paidPlansOpen ? (
                  <a
                    href="#request"
                    onClick={() => onSelectPaidPlan?.(plan)}
                    className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 touch:min-h-11"
                  >
                    {t('pricing.cta.requestPlan')}
                  </a>
                ) : null}
              </div>
            );
          })}
        </div>

        {paidPlansOpen ? (
          <p className="mt-8 max-w-4xl text-sm leading-7 text-slate-600">
            {t('pricing.tiers.vatNote', { devices: CLASSROOM_DEVICE_LIMIT })}{' '}
            {t('pricing.tiers.more', { max: MAX_SELF_SERVICE_CLASSROOMS })}{' '}
            <a href="#request" className="font-semibold text-sky-700 underline hover:text-sky-600">
              {t('pricing.tiers.askQuote')}
            </a>
            .
          </p>
        ) : (
          <>
            <p className="mt-8 max-w-4xl text-sm leading-7 text-slate-600">
              {t('pricing.tiers.closed.notice')}
              <a
                href="#request"
                className="font-semibold text-sky-700 underline hover:text-sky-600"
              >
                {t('pricing.tiers.closed.link')}
              </a>
              {t('pricing.tiers.closed.after')}
            </p>
            <p className="mt-3 max-w-4xl text-sm leading-7 text-slate-600">
              {t('pricing.tiers.more', { max: MAX_SELF_SERVICE_CLASSROOMS })}{' '}
              <a
                href="#request"
                className="font-semibold text-sky-700 underline hover:text-sky-600"
              >
                {t('pricing.tiers.askQuote')}
              </a>
              .
            </p>
          </>
        )}
      </div>
    </RevealSection>
  );
}

export function PricingIncludedSection({
  paidPlansOpen = PAID_PLANS_OPEN,
}: {
  paidPlansOpen?: boolean;
} = {}) {
  const t = useClassroomPathT();
  const included = getIncludedPerClassroom(t, paidPlansOpen);
  return (
    <RevealSection className="border-b border-slate-200 bg-white">
      <div className="mx-auto max-w-7xl px-6 py-16 lg:px-8">
        <div className="max-w-3xl">
          <div className="text-sm font-semibold uppercase tracking-[0.18em] text-sky-700">
            {t('pricing.included.label')}
          </div>
          <h2 className="mt-4 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            {t('pricing.included.title')}
          </h2>
        </div>
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {included.map((item) => (
            <div
              key={item}
              className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-4 text-sm font-medium leading-7 text-slate-700"
            >
              {item}
            </div>
          ))}
        </div>
      </div>
    </RevealSection>
  );
}

export function PricingNotIncludedSection({
  paidPlansOpen = PAID_PLANS_OPEN,
}: {
  paidPlansOpen?: boolean;
} = {}) {
  const t = useClassroomPathT();
  const notIncluded = getNotIncludedBasePlan(t);
  return (
    <RevealSection className="border-b border-slate-200 bg-slate-50">
      <div className="mx-auto max-w-7xl px-6 py-16 lg:px-8">
        <div className="max-w-3xl">
          <div className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-500">
            {t('pricing.notIncluded.label')}
          </div>
          <h2 className="mt-4 text-2xl font-semibold tracking-tight text-slate-900">
            {t(paidPlansOpen ? 'pricing.notIncluded.title' : 'pricing.notIncluded.title.freeOnly')}
          </h2>
          <p className="mt-3 text-sm leading-7 text-slate-600">
            {t(paidPlansOpen ? 'pricing.notIncluded.body' : 'pricing.notIncluded.body.freeOnly')}
          </p>
        </div>
        <div className="mt-8 grid gap-3 sm:grid-cols-2 md:grid-cols-3">
          {notIncluded.map((item) => (
            <div
              key={item}
              className="rounded-xl border border-slate-200 bg-white px-5 py-4 text-sm text-slate-600"
            >
              {item}
            </div>
          ))}
        </div>
      </div>
    </RevealSection>
  );
}

export function PricingFaqSection({
  paidPlansOpen = PAID_PLANS_OPEN,
}: {
  paidPlansOpen?: boolean;
} = {}) {
  const t = useClassroomPathT();
  return (
    <FaqAccordion
      items={getPricingFaqs(t, { guideHref: '/guia-instalacion.html', paidPlansOpen })}
      sectionLabel={t('public.faq.label')}
      sectionTitle={t('public.faq.pricingTitle')}
    />
  );
}

export function PricingContactSection({
  onNavigateToLogin,
  paidPlansOpen = PAID_PLANS_OPEN,
  prefill,
}: {
  onNavigateToLogin: () => void;
  paidPlansOpen?: boolean;
  prefill?: ContactFormPrefill | null;
}) {
  const t = useClassroomPathT();
  return (
    <section id="request" className="bg-slate-50 py-20">
      <div className="mx-auto max-w-5xl px-6 lg:px-8">
        <div className="rounded-[2.25rem] border border-sky-100 bg-white px-8 py-14 shadow-lg shadow-sky-100/60">
          <div className="text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-50">
              <ShieldCheck size={32} className="text-sky-600" />
            </div>
            <div className="mt-6 text-sm font-semibold uppercase tracking-[0.18em] text-sky-700">
              {t(
                paidPlansOpen
                  ? 'public.contact.requestLabel'
                  : 'public.contact.requestLabel.freeOnly'
              )}
            </div>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
              {t(paidPlansOpen ? 'pricing.contact.title' : 'pricing.contact.title.freeOnly')}
            </h2>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-8 text-slate-600">
              {t(paidPlansOpen ? 'pricing.contact.body' : 'pricing.contact.body.freeOnly')}
            </p>
          </div>
          <div className="mx-auto mt-10 max-w-2xl">
            <ContactForm paidPlansOpen={paidPlansOpen} prefill={prefill} />
          </div>
          <p className="mt-8 text-center text-xs leading-6 text-slate-400">
            {t('public.contact.loginPrompt')}{' '}
            <a
              href="/login"
              onClick={(event) => {
                event.preventDefault();
                onNavigateToLogin();
              }}
              className="underline transition hover:text-slate-600"
            >
              {t('app.common.openDashboard')}
            </a>
          </p>
        </div>
      </div>
    </section>
  );
}

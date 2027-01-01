/**
 * OrganizationBillingCard -- settings card where an organization admin sees the current
 * plan, its status and classroom usage, and renews or expands it through the same billing
 * procedures used during onboarding.
 */
import React, { useState } from 'react';
import {
  MAX_SELF_SERVICE_CLASSROOMS,
  PAID_PLANS_OPEN,
  PUBLIC_CONTACT_EMAIL,
} from '@classroompath/contracts';
import {
  createOnboardingPolicy,
  supportsOnlineCheckout,
} from '@classroompath/contracts/onboarding-policy';
import type { OnboardingStatusDto } from '@classroompath/presenters/onboarding';

import { useClassroomPathI18n } from '../i18n/classroompath-i18n';
import { cpTrpcReact } from '../lib/dual-trpc-provider';
import { reportError } from '../lib/reportError';
import { getTrpcErrorMessage } from '../lib/trpc-error';
import {
  useCreateBillingCheckout,
  useCreateManualBillingRequest,
  useOnboardingStatus,
} from '../lib/hooks';
import { SchoolPlanPriceLine } from '../views/onboarding/OnboardingCards';
import { formatBillingDate } from './BillingStatusBanner';

type Billing = NonNullable<OnboardingStatusDto['billing']>;

function getStatusKey(billing: Billing) {
  if (billing.status === 'grace_period') return 'billing.card.status.grace';
  if (billing.status === 'canceled') return 'billing.card.status.canceled';
  if (billing.status === 'expired') return 'billing.card.status.expired';
  if (billing.cancelAtPeriodEnd) return 'billing.card.status.canceling';
  if (billing.status === 'active') return 'billing.card.status.active';
  return 'billing.card.status.none';
}

function getPlanKey(productKind: string | null) {
  if (productKind === 'annual') return 'billing.card.plan.annual';
  if (productKind === 'free_classroom') return 'billing.card.plan.free';
  if (productKind === 'pilot') return 'billing.card.plan.pilot';
  if (productKind === 'public_campaign') return 'billing.card.plan.campaign';
  if (productKind === 'custom_quote') return 'billing.card.plan.quote';
  return 'billing.card.plan.other';
}

function getRelevantDate(billing: Billing) {
  if (billing.status === 'grace_period') {
    return { labelKey: 'billing.card.date.graceEnds', value: billing.graceEndsAt } as const;
  }
  if (billing.cancelAtPeriodEnd) {
    return { labelKey: 'billing.card.date.ends', value: billing.currentPeriodEnd } as const;
  }
  if (billing.status === 'active' && billing.currentPeriodEnd) {
    return { labelKey: 'billing.card.date.renews', value: billing.currentPeriodEnd } as const;
  }
  return { labelKey: 'billing.card.date.expires', value: billing.expiresAt } as const;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-slate-900">{value}</dd>
    </div>
  );
}

function BillingDetails({
  organizationName,
  billing,
  onlineCheckout,
  paidPlansOpen,
}: {
  organizationName: string;
  billing: Billing;
  onlineCheckout: boolean;
  paidPlansOpen: boolean;
}) {
  const { locale, t } = useClassroomPathI18n();
  const classroomsQuery = cpTrpcReact.classrooms.list.useQuery();
  const checkoutMutation = useCreateBillingCheckout();
  const manualRequestMutation = useCreateManualBillingRequest();
  const [classrooms, setClassrooms] = useState(String(billing.classroomLimit ?? 1));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const used = classroomsQuery.data?.length;
  const date = getRelevantDate(billing);
  const formattedDate = formatBillingDate(date.value, locale);
  const pending = checkoutMutation.isPending || manualRequestMutation.isPending;
  const parsedCount = Number(classrooms);
  const tooManyManualClassrooms =
    !onlineCheckout && Number.isInteger(parsedCount) && parsedCount > MAX_SELF_SERVICE_CLASSROOMS;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');

    const count = Number(classrooms);
    if (!Number.isInteger(count) || count < 1) {
      setError(t('onboarding.classroomRequired'));
      return;
    }

    if (onlineCheckout) {
      checkoutMutation.mutate(
        { organizationName, classrooms: count, kind: 'annual' },
        {
          onSuccess: (data) => {
            window.location.href = data.checkoutUrl;
          },
          onError: (err) => {
            setError(
              getTrpcErrorMessage(
                err,
                {
                  BAD_REQUEST: t('onboarding.error.checkoutInvalid'),
                  PRECONDITION_FAILED: t('onboarding.error.checkoutUnavailable'),
                  TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
                },
                t('onboarding.checkoutFailed')
              )
            );
            reportError('Failed to start renewal checkout', err, {
              action: 'organization-billing-checkout',
              userRole: 'admin',
            });
          },
        }
      );
      return;
    }

    if (count > MAX_SELF_SERVICE_CLASSROOMS) {
      setError(t('onboarding.error.tooManyClassrooms', { max: MAX_SELF_SERVICE_CLASSROOMS }));
      return;
    }

    manualRequestMutation.mutate(
      {
        organizationName,
        classrooms: count,
        kind: 'annual',
        note: t('billing.card.manualNote'),
      },
      {
        onSuccess: () => setNotice(t('billing.card.manualSuccess')),
        onError: (err) => {
          setError(
            getTrpcErrorMessage(
              err,
              {
                BAD_REQUEST: t('onboarding.error.invalidData'),
                TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
              },
              t('onboarding.manualFailed')
            )
          );
          reportError('Failed to send manual renewal request', err, {
            action: 'organization-billing-manual-request',
            userRole: 'admin',
          });
        },
      }
    );
  };

  return (
    <section
      aria-labelledby="organization-billing-title"
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
    >
      <h2 id="organization-billing-title" className="text-lg font-semibold text-slate-900">
        {t('billing.card.title')}
      </h2>
      <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Fact label={t('billing.card.organization')} value={organizationName} />
        <Fact label={t('billing.card.plan')} value={t(getPlanKey(billing.productKind))} />
        <Fact label={t('billing.card.status')} value={t(getStatusKey(billing))} />
        {formattedDate ? <Fact label={t(date.labelKey)} value={formattedDate} /> : null}
        {used !== undefined && billing.classroomLimit !== null ? (
          <Fact
            label={t('billing.card.usage')}
            value={t('billing.card.usageValue', { used, limit: billing.classroomLimit })}
          />
        ) : null}
      </dl>

      {paidPlansOpen ? (
        <>
          <form
            noValidate
            onSubmit={handleSubmit}
            className="mt-5 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4"
          >
            <label className="text-sm text-slate-700">
              <span className="mb-1 block">{t('billing.card.classroomsInput')}</span>
              <input
                type="number"
                min={1}
                value={classrooms}
                onChange={(event) => setClassrooms(event.target.value)}
                className="w-32 rounded-lg border border-slate-200 px-3 py-2"
              />
            </label>
            <button
              type="submit"
              disabled={pending || tooManyManualClassrooms}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 touch:min-h-11"
            >
              {onlineCheckout ? t('billing.card.renewOnline') : t('billing.card.requestRenewal')}
            </button>
          </form>

          {!onlineCheckout ? (
            <div className="mt-2">
              <SchoolPlanPriceLine classrooms={classrooms} />
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="mt-3 text-sm text-red-600">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="mt-3 text-sm text-green-700">
              {notice}
            </p>
          ) : null}
        </>
      ) : (
        <div className="mt-5 space-y-1 border-t border-slate-100 pt-4 text-sm text-slate-700">
          <p>
            {t('billing.card.moreClassrooms.before')}
            <a
              href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
              className="font-medium text-blue-700 underline hover:text-blue-900"
            >
              {t('billing.card.moreClassrooms.link')}
            </a>
            {t('billing.card.moreClassrooms.after')}
          </p>
          <p>
            <a
              href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
              className="font-medium text-blue-700 underline hover:text-blue-900"
            >
              {PUBLIC_CONTACT_EMAIL}
            </a>
          </p>
        </div>
      )}
    </section>
  );
}

export function OrganizationBillingCard({
  paidPlansOpen = PAID_PLANS_OPEN,
}: {
  paidPlansOpen?: boolean;
} = {}) {
  const status = useOnboardingStatus().data;
  if (status?.organization?.role !== 'admin' || !status.billing) return null;

  return (
    <BillingDetails
      organizationName={status.organization.name}
      billing={status.billing}
      onlineCheckout={supportsOnlineCheckout(createOnboardingPolicy(status.policy ?? {}))}
      paidPlansOpen={paidPlansOpen}
    />
  );
}

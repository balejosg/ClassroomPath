import React from 'react';
import { useClassroomPathI18n } from '../i18n/classroompath-i18n';
import type { ProductLocale } from '../openpath/public-i18n';
export type BillingInfo = {
  status: string | null;
  productKind: string | null;
  expiresAt: string | null;
  graceEndsAt?: string | null;
  currentPeriodEnd?: string | null;
  cancelAtPeriodEnd?: boolean;
};

export function formatBillingDate(
  value: string | null | undefined,
  locale: ProductLocale
): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

function isPilotExpiringSoon(billing: BillingInfo): boolean {
  if (billing.productKind !== 'pilot' || !billing.expiresAt) return false;
  const expiresAt = new Date(billing.expiresAt).getTime();
  const now = Date.now();
  return expiresAt > now && expiresAt - now <= 14 * 24 * 60 * 60 * 1000;
}

export function shouldShowBillingStatusBanner(
  billing: BillingInfo | null | undefined
): billing is BillingInfo {
  if (!billing) return false;

  return (
    billing.status === 'grace_period' ||
    billing.cancelAtPeriodEnd === true ||
    isPilotExpiringSoon(billing)
  );
}

export function BillingStatusBanner({
  billing,
  onManageBilling,
}: {
  billing: BillingInfo | null | undefined;
  /** When provided, the banner offers to open the screen where the plan is managed. */
  onManageBilling?: () => void;
}) {
  const { locale, t } = useClassroomPathI18n();
  if (!shouldShowBillingStatusBanner(billing)) return null;

  const action = onManageBilling ? (
    <button
      type="button"
      onClick={onManageBilling}
      className="ml-3 font-semibold underline underline-offset-2 hover:no-underline touch:inline-flex touch:min-h-11 touch:items-center"
    >
      {t('billing.banner.manage')}
    </button>
  ) : null;

  if (billing.status === 'grace_period') {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        {t('billing.banner.grace')}{' '}
        <strong>{formatBillingDate(billing.graceEndsAt, locale) ?? t('app.common.pending')}</strong>
        .{action}
      </div>
    );
  }

  if (billing.cancelAtPeriodEnd === true) {
    return (
      <div className="rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900">
        {t('billing.banner.cancel')}{' '}
        <strong>
          {formatBillingDate(billing.currentPeriodEnd, locale) ?? t('app.common.pending')}
        </strong>
        .{action}
      </div>
    );
  }

  if (isPilotExpiringSoon(billing)) {
    return (
      <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
        {t('billing.banner.pilot', { date: formatBillingDate(billing.expiresAt, locale) ?? '' })}
        {action}
      </div>
    );
  }

  return null;
}

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../openpath/public-ui';
import { supportsOnlineCheckout } from '@classroompath/contracts/onboarding-policy';
import { cpTrpc } from '../lib/cp-trpc';
import { persistSession } from '../lib/auth-storage';
import { useOnboardingStatus, useRefreshSession } from '../lib/hooks';
import { reportError } from '../lib/reportError';
import { useClassroomPathT } from '../i18n/classroompath-i18n';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

type BillingSuccessProps = {
  onComplete: () => void;
  onLogout: () => void;
};

type Step = 'initial' | 'waiting' | 'manual';

/** Why the confirmation stopped; the message comes from the catalogue. */
type Failure = { key: 'missing' | 'refreshFailed' };

export function BillingSuccess({ onComplete, onLogout }: BillingSuccessProps) {
  const t = useClassroomPathT();
  // The functions keep their identity between renders; the objects holding them do not.
  const { mutateAsync: refreshSession } = useRefreshSession();
  const { refetch: refetchStatus } = useOnboardingStatus({ enabled: false, retry: 0 });
  const [step, setStep] = useState<Step>('initial');
  const [failure, setFailure] = useState<Failure | null>(null);
  const latestOnComplete = useRef(onComplete);
  const isStarted = useRef(false);
  const isMounted = useRef(false);

  useEffect(() => {
    latestOnComplete.current = onComplete;
  }, [onComplete]);

  // One confirmation per mount, which outlives the second run of effects in development.
  useEffect(() => {
    isMounted.current = true;

    const confirm = async () => {
      try {
        await refreshSession({});
        setStep('waiting');

        for (let attempt = 0; attempt < 10; attempt += 1) {
          const result = await refetchStatus();
          const status = result.data;

          if (!isMounted.current) return;

          if (status?.policy && !supportsOnlineCheckout(status.policy)) {
            setStep('manual');
            return;
          }

          if (status?.hasMembership && status.billing?.hasActiveEntitlement) {
            const me = await cpTrpc.auth.me.query();
            if (!isMounted.current) return;
            persistSession({ user: me.user });
            latestOnComplete.current();
            return;
          }

          if (attempt < 9) {
            await sleep(3000);
          }
        }

        setFailure({ key: 'missing' });
      } catch (cause) {
        reportError('Failed to confirm billing activation', cause, {
          action: 'billing-success-confirm',
          userRole: 'anonymous',
        });
        setFailure({ key: 'refreshFailed' });
      }
    };

    if (!isStarted.current) {
      isStarted.current = true;
      void confirm();
    }

    return () => {
      isMounted.current = false;
    };
  }, [refreshSession, refetchStatus]);

  const error = failure ? t(`billing.success.${failure.key}`) : '';

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">{t('billing.success.title')}</h1>
        <p className="mt-3 text-sm text-slate-600">{error || t(`billing.success.${step}`)}</p>
        <div className="mt-6 flex gap-3">
          {error ? (
            <Button type="button" onClick={() => window.location.reload()}>
              {t('app.common.retry')}
            </Button>
          ) : step === 'manual' ? (
            <Button type="button" onClick={onComplete}>
              {t('billing.cancel.back')}
            </Button>
          ) : (
            <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-blue-600" />
          )}
          <Button type="button" variant="outline" onClick={onLogout}>
            {t('app.common.logout')}
          </Button>
        </div>
      </div>
    </div>
  );
}

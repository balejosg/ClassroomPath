import React, { useEffect, useState } from 'react';
import { MAX_SELF_SERVICE_CLASSROOMS, PAID_PLANS_OPEN } from '@classroompath/contracts';
import {
  createOnboardingPolicy,
  getOnboardingAccessMode,
  resolveAutoSelectedOrganizationId,
  supportsOnlineCheckout,
} from '@classroompath/contracts/onboarding-policy';
import type { CreateOrganizationSuccessDto } from '@classroompath/presenters/onboarding';
import {
  useCreateBillingCheckout,
  useCreateManualBillingRequest,
  useListOrganizations,
  useOnboardingStatus,
  useWaitForInvitation,
} from '../lib/hooks';
import { reportError } from '../lib/reportError';
import { getTrpcErrorMessage } from '../lib/trpc-error';
import { OnboardingAlert } from './onboarding/OnboardingAlerts';
import { OnboardingFeatureStrip } from './onboarding/OnboardingFeatureStrip';
import { OnboardingBillingCard, OnboardingInvitationCard } from './onboarding/OnboardingCards';
import { OnboardingRoleChoice, type OnboardingPath } from './onboarding/OnboardingRoleChoice';
import { useClassroomPathT } from '../i18n/classroompath-i18n';

interface Props {
  onOrgCreated: (result: CreateOrganizationSuccessDto) => void;
  onWaitClick: () => void;
  onLogout?: () => void;
  initialOrgName?: string;
  paidPlansOpen?: boolean;
}

export function Onboarding({
  initialOrgName,
  onWaitClick,
  onLogout,
  paidPlansOpen = PAID_PLANS_OPEN,
}: Props) {
  const t = useClassroomPathT();
  // Someone who already belongs to an organization is renewing it, not joining one.
  const [path, setPath] = useState<OnboardingPath | null>(initialOrgName ? 'school' : null);
  const [orgName, setOrgName] = useState(initialOrgName ?? '');
  const [classrooms, setClassrooms] = useState('1');
  const [targetOrgId, setTargetOrgId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const statusQuery = useOnboardingStatus();
  const checkoutMutation = useCreateBillingCheckout();
  const manualRequestMutation = useCreateManualBillingRequest();
  const onboardingPolicy = createOnboardingPolicy(statusQuery.data?.policy ?? {});
  const allowsOnlineCheckout = supportsOnlineCheckout(onboardingPolicy);
  const allowOrgDirectory = getOnboardingAccessMode(onboardingPolicy) === 'directory';
  const orgsQuery = useListOrganizations({
    enabled: allowOrgDirectory,
  });
  const waitMutation = useWaitForInvitation();

  useEffect(() => {
    const nextTargetOrgId = resolveAutoSelectedOrganizationId(
      onboardingPolicy,
      orgsQuery.data ?? [],
      targetOrgId
    );
    if (nextTargetOrgId && nextTargetOrgId !== targetOrgId) {
      setTargetOrgId(nextTargetOrgId);
    }
  }, [onboardingPolicy, orgsQuery.data, targetOrgId]);

  const choosePath = (nextPath: OnboardingPath) => {
    setError('');
    setNotice('');
    setPath(nextPath);
  };

  const getBillingInput = () => {
    setError('');
    setNotice('');

    if (!orgName.trim()) {
      setError(t('onboarding.orgNameRequired'));
      return null;
    }

    const parsedClassrooms = paidPlansOpen ? Number.parseInt(classrooms, 10) : 1;
    if (!Number.isInteger(parsedClassrooms) || parsedClassrooms < 1) {
      setError(t('onboarding.classroomRequired'));
      return null;
    }

    return {
      organizationName: orgName.trim(),
      classrooms: parsedClassrooms,
    };
  };

  const handleCheckout = () => {
    if (!paidPlansOpen) return;
    const input = getBillingInput();
    if (!input) return;

    checkoutMutation.mutate(
      { ...input, kind: 'annual' },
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
                FORBIDDEN: t('onboarding.error.verifyEmail'),
                CONFLICT: t('onboarding.error.alreadyMember'),
                TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
              },
              t('onboarding.checkoutFailed')
            )
          );
          reportError('Failed to start billing checkout', err, {
            action: 'onboarding-checkout',
            userRole: 'anonymous',
          });
        },
      }
    );
  };

  const handleManualRequest = () => {
    const input = getBillingInput();
    if (!input) return;
    const requestedClassrooms = paidPlansOpen ? input.classrooms : 1;
    if (requestedClassrooms > MAX_SELF_SERVICE_CLASSROOMS) {
      setError(t('onboarding.error.tooManyClassrooms', { max: MAX_SELF_SERVICE_CLASSROOMS }));
      return;
    }

    manualRequestMutation.mutate(
      {
        ...input,
        classrooms: requestedClassrooms,
        kind: requestedClassrooms === 1 ? 'free_classroom' : 'annual',
        note: t('onboarding.manualNote'),
      },
      {
        onSuccess: () => {
          setNotice(t('onboarding.manualSuccess'));
        },
        onError: (err) => {
          setError(
            getTrpcErrorMessage(
              err,
              {
                BAD_REQUEST: t('onboarding.error.invalidData'),
                FORBIDDEN: t('onboarding.error.verifyEmail'),
                CONFLICT: t('onboarding.error.alreadyMember'),
                TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
              },
              t('onboarding.manualFailed')
            )
          );
          reportError('Failed to send manual onboarding request', err, {
            action: 'onboarding-manual-request',
            userRole: 'anonymous',
          });
        },
      }
    );
  };

  const handleWait = () => {
    setError('');

    if (allowOrgDirectory && !targetOrgId) {
      setError(t('onboarding.selectOrg'));
      return;
    }

    waitMutation.mutate(allowOrgDirectory ? { targetOrganizationId: targetOrgId } : undefined, {
      onSuccess: () => {
        onWaitClick();
      },
      onError: (err) => {
        setError(
          getTrpcErrorMessage(
            err,
            {
              BAD_REQUEST: t('onboarding.error.noOrganization'),
              NOT_FOUND: t('onboarding.error.noOrganization'),
              FORBIDDEN: t('onboarding.error.verifyEmail'),
              CONFLICT: t('onboarding.error.alreadyMember'),
              TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
            },
            t('onboarding.waitFailed')
          )
        );
        reportError('Failed to wait for invitation', err, {
          action: 'onboarding-wait',
          userRole: 'anonymous',
        });
      },
    });
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="w-full max-w-4xl">
        <h1 className="text-3xl font-bold text-center mb-2 text-gray-900">
          {t('onboarding.title')}
        </h1>
        <p className="text-center text-gray-600 mb-10">{t('onboarding.subtitle')}</p>

        {path === null ? <OnboardingFeatureStrip /> : null}

        {error ? <OnboardingAlert tone="error" message={error} /> : null}

        {notice ? (
          <OnboardingAlert
            tone="success"
            message={notice}
            action={
              <a
                href="/guia-instalacion.html"
                className="font-medium text-green-900 underline hover:text-green-800"
              >
                {t('pricing.guide.link')}
              </a>
            }
          />
        ) : null}

        {path === null ? (
          <OnboardingRoleChoice onChoose={choosePath} />
        ) : (
          <div className="mx-auto max-w-xl">
            {path === 'school' ? (
              <OnboardingBillingCard
                paidPlansOpen={paidPlansOpen}
                allowsOnlineCheckout={allowsOnlineCheckout}
                billingInput={{ orgName, classrooms }}
                checkoutPending={checkoutMutation.isPending}
                manualRequestPending={manualRequestMutation.isPending}
                onBillingInputChange={(field, value) => {
                  if (field === 'orgName') {
                    setOrgName(value);
                    return;
                  }

                  setClassrooms(value);
                }}
                onCheckout={handleCheckout}
                onManualRequest={handleManualRequest}
              />
            ) : (
              <OnboardingInvitationCard
                allowOrgDirectory={allowOrgDirectory}
                onboardingPolicy={onboardingPolicy}
                organizations={orgsQuery.data ?? []}
                organizationsPending={orgsQuery.isPending}
                organizationsError={orgsQuery.isError}
                targetOrgId={targetOrgId}
                waitPending={waitMutation.isPending}
                onTargetOrgChange={setTargetOrgId}
                onWait={handleWait}
              />
            )}
            <div className="mt-6 text-center">
              <button
                type="button"
                data-testid="onboarding-switch-path"
                onClick={() => choosePath(path === 'school' ? 'teacher' : 'school')}
                className="text-sm font-medium text-blue-700 underline hover:text-blue-900 touch:min-h-8"
              >
                {path === 'school'
                  ? t('onboarding.choice.switchToTeacher')
                  : t('onboarding.choice.switchToSchool')}
              </button>
            </div>
          </div>
        )}

        {onLogout && (
          <div className="mt-10 text-center">
            <button
              type="button"
              onClick={onLogout}
              className="text-sm text-slate-500 hover:text-slate-700 underline touch:min-h-8"
            >
              {t('app.common.logout')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

import React from 'react';
import { CreditCard, Users } from 'lucide-react';
import {
  MAX_SELF_SERVICE_CLASSROOMS,
  PAID_PLANS_OPEN,
  PUBLIC_CONTACT_EMAIL,
  getSchoolPlanForClassrooms,
} from '@classroompath/contracts';
import { Button, Card, Input } from '../../openpath/public-ui';
import {
  shouldShowOnboardingAccessPolicyNotice,
  type OnboardingPolicy,
} from '@classroompath/contracts/onboarding-policy';
import type { OrganizationSummaryDto } from '@classroompath/presenters/onboarding';
import { formatCurrency } from '../../data/pricing-data';
import { useClassroomPathI18n, useClassroomPathT } from '../../i18n/classroompath-i18n';

type BillingInputState = {
  orgName: string;
  classrooms: string;
};

type OrganizationOption = OrganizationSummaryDto;

export function parseClassroomsInput(value: string): number | null {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

/** The price line shared by onboarding and the subscription card. */
export function SchoolPlanPriceLine({ classrooms }: { classrooms: string }) {
  const { locale, t } = useClassroomPathI18n();
  const parsed = parseClassroomsInput(classrooms);

  if (parsed === null) {
    return null;
  }

  if (parsed > MAX_SELF_SERVICE_CLASSROOMS) {
    return (
      <p className="text-xs text-slate-600" data-testid="onboarding-plan-price">
        {t('onboarding.plan.tooMany.before', { max: MAX_SELF_SERVICE_CLASSROOMS })}{' '}
        <a
          href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
          className="font-medium text-blue-700 underline hover:text-blue-900"
        >
          {PUBLIC_CONTACT_EMAIL}
        </a>
        {t('onboarding.plan.tooMany.after')}
      </p>
    );
  }

  const plan = getSchoolPlanForClassrooms(parsed);
  if (!plan) {
    return null;
  }

  if (plan.annualPrice === 0) {
    return (
      <p className="text-xs text-slate-600" data-testid="onboarding-plan-price">
        {t('onboarding.plan.freeLine', { classrooms: plan.maxClassrooms })}
      </p>
    );
  }

  return (
    <p className="text-xs text-slate-600" data-testid="onboarding-plan-price">
      {t('onboarding.plan.paidLine', {
        classrooms: plan.maxClassrooms,
        price: formatCurrency(plan.annualPrice, locale),
      })}
    </p>
  );
}

export function OnboardingBillingCard(props: {
  allowsOnlineCheckout: boolean;
  billingInput: BillingInputState;
  checkoutPending: boolean;
  manualRequestPending: boolean;
  paidPlansOpen?: boolean;
  onBillingInputChange: (field: keyof BillingInputState, value: string) => void;
  onCheckout: () => void;
  onManualRequest: () => void;
}) {
  const t = useClassroomPathT();
  const { allowsOnlineCheckout, billingInput } = props;
  const paidPlansOpen = props.paidPlansOpen ?? PAID_PLANS_OPEN;
  const showOnlineCheckout = allowsOnlineCheckout && paidPlansOpen;
  const parsedClassrooms = parseClassroomsInput(billingInput.classrooms);
  const tooManyClassrooms =
    paidPlansOpen && parsedClassrooms !== null && parsedClassrooms > MAX_SELF_SERVICE_CLASSROOMS;

  return (
    <Card className="flex flex-col border-t-4 border-t-blue-600 p-8 shadow-md">
      <div className="mb-6 flex items-center gap-4">
        <div className="rounded-lg bg-blue-100 p-3 text-blue-600">
          <CreditCard size={32} />
        </div>
        <h2 className="text-xl font-bold text-gray-800">
          {showOnlineCheckout ? t('onboarding.billing.contract') : t('onboarding.billing.activate')}
        </h2>
      </div>
      <p className="mb-8 text-gray-600 leading-relaxed">
        {!paidPlansOpen
          ? t('onboarding.billing.freeBody')
          : allowsOnlineCheckout
            ? t('onboarding.billing.contractBody')
            : t('onboarding.billing.publicBody')}
      </p>
      <div className="mt-auto space-y-4">
        <div>
          <label className="mb-2 block text-sm font-semibold text-gray-700">
            {t('onboarding.billing.orgName')}
          </label>
          <Input
            type="text"
            name="orgName"
            data-testid="onboarding-org-name"
            value={billingInput.orgName}
            onChange={(event) => props.onBillingInputChange('orgName', event.target.value)}
            placeholder={t('onboarding.billing.orgPlaceholder')}
            maxLength={100}
            required
          />
        </div>
        {paidPlansOpen ? (
          <div>
            <label className="mb-2 block text-sm font-semibold text-gray-700">
              {t('onboarding.billing.classrooms')}
            </label>
            <Input
              type="number"
              name="classrooms"
              data-testid="onboarding-classrooms"
              value={billingInput.classrooms}
              onChange={(event) => props.onBillingInputChange('classrooms', event.target.value)}
              min="1"
              required
            />
            <div className="mt-2">
              <SchoolPlanPriceLine classrooms={billingInput.classrooms} />
            </div>
          </div>
        ) : (
          <p className="text-sm text-gray-600" data-testid="onboarding-free-classroom">
            {t('onboarding.billing.freeClassroom')}
          </p>
        )}
        <div className="grid gap-3">
          {showOnlineCheckout ? (
            <Button
              type="button"
              onClick={() => props.onCheckout()}
              data-testid="onboarding-start-annual"
              className="w-full cursor-pointer py-6"
              disabled={props.checkoutPending}
            >
              {props.checkoutPending
                ? t('onboarding.billing.preparing')
                : t('onboarding.billing.annual')}
            </Button>
          ) : null}
          <Button
            type="button"
            onClick={props.onManualRequest}
            data-testid="onboarding-request-public-center"
            variant={showOnlineCheckout ? 'ghost' : 'primary'}
            className="w-full cursor-pointer py-6"
            disabled={props.manualRequestPending || tooManyClassrooms}
          >
            {t('onboarding.billing.publicCenter')}
          </Button>
        </div>
        {!paidPlansOpen ? (
          <>
            <p className="text-sm text-gray-600">
              {t('onboarding.billing.moreClassrooms.before')}
              <a
                href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                {t('onboarding.billing.moreClassrooms.link')}
              </a>
              {t('onboarding.billing.moreClassrooms.after')}
            </p>
            <p className="text-sm text-gray-600">
              <a
                href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                {PUBLIC_CONTACT_EMAIL}
              </a>
            </p>
          </>
        ) : null}
      </div>
    </Card>
  );
}

export function OnboardingInvitationCard(props: {
  allowOrgDirectory: boolean;
  onboardingPolicy: OnboardingPolicy;
  organizations: OrganizationOption[];
  organizationsPending: boolean;
  organizationsError: boolean;
  targetOrgId: string;
  waitPending: boolean;
  onTargetOrgChange: (value: string) => void;
  onWait: () => void;
}) {
  const t = useClassroomPathT();
  return (
    <Card className="flex flex-col border-t-4 border-t-green-600 p-8 shadow-md">
      <div className="mb-6 flex items-center gap-4">
        <div className="rounded-lg bg-green-100 p-3 text-green-600">
          <Users size={32} />
        </div>
        <h2 className="text-xl font-bold text-gray-800">{t('onboarding.join.title')}</h2>
      </div>
      <ol
        data-testid="onboarding-join-steps"
        className="mb-8 list-decimal space-y-2 pl-5 text-gray-700 leading-relaxed"
      >
        <li>{t('onboarding.join.step1')}</li>
        <li>{t('onboarding.join.step2')}</li>
        <li>{t('onboarding.join.step3')}</li>
      </ol>
      <div className="mt-auto border-t border-slate-200 pt-6">
        <h3 className="font-semibold text-gray-800">{t('onboarding.join.requestTitle')}</h3>
        <p className="mb-4 mt-1 text-sm text-gray-600">{t('onboarding.invitation.body')}</p>
        {!shouldShowOnboardingAccessPolicyNotice(props.onboardingPolicy) ? (
          <div className="mb-4">
            <label className="mb-2 block text-sm font-semibold text-gray-700">
              {t('onboarding.invitation.organization')}
            </label>
            <select
              name="targetOrganization"
              data-testid="onboarding-target-org"
              value={props.targetOrgId}
              onChange={(event) => props.onTargetOrgChange(event.target.value)}
              className="flex h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm ring-offset-white transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={props.organizationsPending}
            >
              <option value="">{t('onboarding.invitation.selectOrg')}</option>
              {props.organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
            {props.organizationsError ? (
              <p className="mt-2 text-xs text-red-600">{t('onboarding.invitation.loadFailed')}</p>
            ) : null}
          </div>
        ) : (
          <div
            data-testid="onboarding-access-policy"
            className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600"
          >
            {t('onboarding.invitation.policyNotice')}
          </div>
        )}
        <Button
          onClick={props.onWait}
          data-testid="onboarding-wait-invite"
          variant="outline"
          className="w-full cursor-pointer border-2 py-6"
          disabled={props.waitPending || (props.allowOrgDirectory && props.organizationsPending)}
        >
          {props.waitPending
            ? t('app.common.processing')
            : t('onboarding.invitation.requestAccess')}
        </Button>
      </div>
    </Card>
  );
}

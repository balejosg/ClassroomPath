import React, { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Loader2 } from 'lucide-react';

import { cpTrpcReact } from '../lib/dual-trpc-provider';
import { formatMachineName } from '../lib/machine-name';
import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { getLocalAccessRule } from '../openpath/domain';
import { getCurrentUser } from '../openpath/public-auth';

type ApprovalDuration = 'permanent' | 'class' | '1h' | '2h' | 'end_of_day';

const DURATION_OPTIONS: readonly {
  value: ApprovalDuration;
  labelKey:
    | 'domainApproval.duration.permanent'
    | 'domainApproval.duration.class'
    | 'domainApproval.duration.oneHour'
    | 'domainApproval.duration.twoHours'
    | 'domainApproval.duration.endOfDay';
}[] = [
  // Shortest first; permanent stays the default selection even though it is listed last.
  { value: 'class', labelKey: 'domainApproval.duration.class' },
  { value: '1h', labelKey: 'domainApproval.duration.oneHour' },
  { value: '2h', labelKey: 'domainApproval.duration.twoHours' },
  { value: 'end_of_day', labelKey: 'domainApproval.duration.endOfDay' },
  { value: 'permanent', labelKey: 'domainApproval.duration.permanent' },
];

const DURATION_LABEL_KEY = {
  permanent: 'domainApproval.duration.permanent',
  class: 'domainApproval.duration.class',
  '1h': 'domainApproval.duration.oneHour',
  '2h': 'domainApproval.duration.twoHours',
  end_of_day: 'domainApproval.duration.endOfDay',
} as const satisfies Record<ApprovalDuration, string>;

const APPROVED_BODY_KEY = {
  permanent: 'domainApproval.approved.body',
  class: 'domainApproval.approved.body.class',
  '1h': 'domainApproval.approved.body.oneHour',
  '2h': 'domainApproval.approved.body.twoHours',
  end_of_day: 'domainApproval.approved.body.endOfDay',
} as const satisfies Record<ApprovalDuration, string>;

const LOCAL_ACCESS_KEYS = {
  'file://': {
    label: 'domainApproval.local.files',
    warning: 'domainApproval.local.filesWarning',
  },
  localhost: {
    label: 'domainApproval.local.servers',
    warning: 'domainApproval.local.serversWarning',
  },
} as const;

export function DomainRequestApprovalPage() {
  const { requestId = '' } = useParams();
  const [approved, setApproved] = useState<{ domain: string } | null>(null);
  const [selectedDuration, setSelectedDuration] = useState<ApprovalDuration | null>(null);
  const t = useClassroomPathT();
  const requestsQuery = cpTrpcReact.requests.list.useQuery({ status: 'pending' });
  const groupsQuery = cpTrpcReact.requests.listGroups.useQuery();
  const approveMutation = cpTrpcReact.requests.approve.useMutation();

  const request = useMemo(
    () => requestsQuery.data?.find((candidate) => candidate.id === requestId),
    [requestId, requestsQuery.data]
  );
  const requestGroup = useMemo(() => {
    if (!request?.groupId) return undefined;
    return groupsQuery.data?.find((candidate) => candidate.path === request.groupId);
  }, [groupsQuery.data, request?.groupId]);
  const groupName = useMemo(() => {
    if (!request?.groupId) return null;
    return requestGroup?.name ?? request.groupId;
  }, [requestGroup, request?.groupId]);
  const currentUserId = getCurrentUser()?.id ?? null;
  const isOwnGroup = Boolean(
    requestGroup?.ownerUserId && currentUserId && requestGroup.ownerUserId === currentUserId
  );

  const localRule = getLocalAccessRule(approved?.domain ?? request?.domain ?? '');
  const localKeys = localRule === null ? null : LOCAL_ACCESS_KEYS[localRule];
  // Local rules open everything of their kind, so they start limited to the class.
  const duration: ApprovalDuration =
    selectedDuration ??
    (localRule !== null && request?.classDurationAvailable === true ? 'class' : 'permanent');

  const approveRequest = async () => {
    if (!request) return;

    await approveMutation.mutateAsync({ id: request.id, duration });
    setSelectedDuration(duration);
    setApproved({ domain: request.domain });
  };

  if (requestsQuery.isLoading) {
    return (
      <section className="mx-auto flex min-h-[55vh] max-w-xl items-center justify-center text-slate-700">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden="true" />
        {t('domainApproval.loading')}
      </section>
    );
  }

  if (approved) {
    return (
      <section className="mx-auto max-w-xl rounded-lg border border-emerald-200 bg-emerald-50 p-6 text-center text-slate-900">
        <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-600" aria-hidden="true" />
        <h2 className="text-xl font-semibold">
          {t(localKeys ? 'domainApproval.local.approvedTitle' : 'domainApproval.approved.title')}
        </h2>
        <p className="mt-2 text-sm text-slate-700">
          {localKeys
            ? `${t(localKeys.label)}: ${t(DURATION_LABEL_KEY[duration])}`
            : t(APPROVED_BODY_KEY[duration])}
        </p>
        <Link
          className="mt-5 inline-flex min-h-11 items-center justify-center rounded-md border border-emerald-700 px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
          to="/domain-requests"
        >
          {t('domainApproval.backToRequests')}
        </Link>
      </section>
    );
  }

  if (requestsQuery.isError || !request) {
    return (
      <section className="mx-auto max-w-xl rounded-lg border border-slate-200 bg-white p-6 text-center text-slate-900 shadow-sm">
        <h2 className="text-xl font-semibold">{t('domainApproval.unavailable.title')}</h2>
        <p className="mt-2 text-sm text-slate-600">{t('domainApproval.unavailable.body')}</p>
        <Link
          className="mt-5 inline-flex min-h-11 items-center justify-center rounded-md bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
          to="/domain-requests"
        >
          {t('domainApproval.backToRequests')}
        </Link>
      </section>
    );
  }

  const isApproving = approveMutation.status === 'pending';
  const sourceLabel =
    request.source && request.source !== 'unknown'
      ? request.clientVersion
        ? `${request.source} (${request.clientVersion})`
        : request.source
      : request.clientVersion
        ? request.clientVersion
        : null;

  return (
    <section className="mx-auto max-w-xl rounded-lg border border-sky-200 bg-white p-6 text-slate-900 shadow-sm">
      <p className="text-sm font-semibold text-sky-700">{t('domainApproval.pending.label')}</p>
      <h2 className="mt-2 text-2xl font-semibold">
        {t(localKeys ? 'domainApproval.local.title' : 'domainApproval.pending.title')}
      </h2>
      <div className="mt-5 rounded-md bg-slate-50 p-4">
        <p className="text-sm text-slate-500">
          {t(localKeys ? 'domainApproval.local.requested' : 'domainApproval.domain.label')}
        </p>
        <p className="mt-1 break-all text-xl font-semibold">
          {localKeys ? t(localKeys.label) : request.domain}
        </p>
        {localKeys ? (
          <p className="mt-2 text-sm font-medium text-amber-700">{t(localKeys.warning)}</p>
        ) : null}
        {groupName ? (
          <>
            <p className="mt-4 text-sm text-slate-500">{t('domainApproval.group.label')}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 font-medium">
              <span>{groupName}</span>
              {isOwnGroup ? (
                <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700">
                  {t('domainApproval.group.yours')}
                </span>
              ) : null}
            </p>
            {requestGroup && !isOwnGroup ? (
              <p className="mt-1 text-xs text-slate-500">
                {requestGroup.ownerName ?? t('domainApproval.group.noAuthor')}
              </p>
            ) : null}
          </>
        ) : null}
        {request.machineHostname ? (
          <>
            <p className="mt-4 text-sm text-slate-500">{t('domainApproval.machine.label')}</p>
            <p className="mt-1 break-all font-medium">
              {formatMachineName(request.machineHostname)}
            </p>
          </>
        ) : null}
        {request.originHost ? (
          <>
            <p className="mt-4 text-sm text-slate-500">{t('domainApproval.origin.label')}</p>
            <p className="mt-1 break-all font-medium">{request.originHost}</p>
          </>
        ) : null}
        {request.reason ? (
          <>
            <p className="mt-4 text-sm text-slate-500">{t('domainApproval.reason.label')}</p>
            <p className="mt-1 break-words font-medium">{request.reason}</p>
          </>
        ) : null}
        {sourceLabel ? (
          <>
            <p className="mt-4 text-sm text-slate-500">{t('domainApproval.source.label')}</p>
            <p className="mt-1 break-all font-medium">{sourceLabel}</p>
          </>
        ) : null}
        {request.errorType ? (
          <>
            <p className="mt-4 text-sm text-slate-500">{t('domainApproval.errorType.label')}</p>
            <p className="mt-1 break-all font-medium">{request.errorType}</p>
          </>
        ) : null}
      </div>
      <fieldset className="mt-5 space-y-2">
        <legend className="text-sm font-semibold text-slate-700">
          {t('domainApproval.duration.label')}
        </legend>
        {DURATION_OPTIONS.map((option) => {
          if (option.value === 'class' && request.classDurationAvailable !== true) {
            return null;
          }
          return (
            <label key={option.value} className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="radio"
                name="approval-duration"
                value={option.value}
                checked={duration === option.value}
                onChange={() => setSelectedDuration(option.value)}
              />
              <span>{t(option.labelKey)}</span>
            </label>
          );
        })}
      </fieldset>
      <button
        className="mt-6 inline-flex min-h-12 w-full items-center justify-center rounded-md bg-emerald-700 px-5 py-3 text-base font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-400"
        disabled={isApproving}
        onClick={approveRequest}
        type="button"
      >
        {isApproving
          ? t('domainApproval.approve.pending')
          : t(localKeys ? 'domainApproval.local.title' : 'domainApproval.approve.action')}
      </button>
      <Link
        className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        to="/domain-requests"
      >
        {t('domainApproval.backToRequests')}
      </Link>
    </section>
  );
}

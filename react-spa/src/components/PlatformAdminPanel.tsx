import React, { useMemo, useState } from 'react';
import { Button, Card, Input } from '../openpath/public-ui';
import {
  useApproveManualBillingRequest,
  useBillingAuditTrail,
  usePlatformEntitlements,
  usePlatformManualBillingRequests,
  useRejectManualBillingRequest,
} from '../lib/hooks';
import { useClassroomPathI18n, type ClassroomPathT } from '../i18n/classroompath-i18n';
import { PlatformOrganizationsSection } from './PlatformOrganizationsSection';

type ResolutionNotes = Record<string, string>;

function formatDate(value: string | null, pendingLabel: string, locale: string): string {
  if (!value) return pendingLabel;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return pendingLabel;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function labelForEnum(
  prefix:
    | 'billingKind'
    | 'billingStatus'
    | 'billingSource'
    | 'auditActor'
    | 'auditTarget'
    | 'auditAction',
  value: string,
  t: ClassroomPathT
): string {
  const key = `platform.${prefix}.${value}` as Parameters<ClassroomPathT>[0];
  const translated = t(key);
  return translated === key ? value : translated;
}

/** Lower-cased and without accents, so "aguila" finds "Águila". */
function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

type PlatformAdminPanelProps = {
  onLogout?: () => void;
  /** Given when this administrator also belongs to a school and can return to its panel. */
  onBackToOrganization?: () => void;
};

export function PlatformAdminPanel({ onLogout, onBackToOrganization }: PlatformAdminPanelProps) {
  const { locale, t } = useClassroomPathI18n();
  const requestsQuery = usePlatformManualBillingRequests({ refetchInterval: 30000 });
  const entitlementsQuery = usePlatformEntitlements({ refetchInterval: 30000 });
  const auditTrailQuery = useBillingAuditTrail(undefined, { refetchInterval: 30000 });
  const approveMutation = useApproveManualBillingRequest();
  const rejectMutation = useRejectManualBillingRequest();
  const requests = requestsQuery.data ?? [];
  const entitlements = entitlementsQuery.data ?? [];
  const auditTrail = auditTrailQuery.data ?? [];
  const [resolutionNotes, setResolutionNotes] = useState<ResolutionNotes>({});
  const [requestErrors, setRequestErrors] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all'>('pending');
  const [search, setSearch] = useState('');

  const pendingRequests = useMemo(
    () => requests.filter((request) => request.status === 'pending'),
    [requests]
  );

  const query = normalizeSearch(search.trim());
  const matchesSearch = (name: string) => normalizeSearch(name).includes(query);
  const visibleRequests = (
    statusFilter === 'pending'
      ? pendingRequests
      : [...pendingRequests, ...requests.filter((request) => request.status !== 'pending')]
  ).filter((request) => matchesSearch(request.organizationName));
  const visibleEntitlements = entitlements.filter((entitlement) =>
    matchesSearch(entitlement.organizationName)
  );

  function noteFor(requestId: string): string {
    return resolutionNotes[requestId] ?? '';
  }

  function setRequestError(requestId: string, message: string) {
    setRequestErrors((current) => ({ ...current, [requestId]: message }));
  }

  function requireResolutionNote(requestId: string): string | null {
    const note = noteFor(requestId).trim();
    setRequestError(requestId, note ? '' : t('platform.noteRequired'));
    return note || null;
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="mx-auto max-w-6xl space-y-8">
        {onLogout || onBackToOrganization ? (
          <div className="flex justify-end gap-3">
            {onBackToOrganization ? (
              <Button type="button" variant="outline" onClick={onBackToOrganization}>
                {t('platform.backToOrganization')}
              </Button>
            ) : null}
            {onLogout ? (
              <Button type="button" variant="outline" onClick={onLogout}>
                {t('platform.signOut')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div>
          <h1 className="text-3xl font-bold text-slate-900">{t('platform.title')}</h1>
          <p className="mt-2 text-sm text-slate-600">{t('platform.subtitle')}</p>
        </div>

        <Input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={t('platform.searchSchools')}
          placeholder={t('platform.searchSchools')}
        />

        <PlatformOrganizationsSection />

        <Card className="p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-bold text-slate-900">{t('platform.manualRequests')}</h2>
            <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
              {(['pending', 'all'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={statusFilter === value}
                  onClick={() => setStatusFilter(value)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium touch:min-h-11 ${
                    statusFilter === value
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t(`platform.filter.${value}`)}
                </button>
              ))}
            </div>
          </div>
          {requestsQuery.isLoading ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.loadingRequests')}</p>
          ) : requests.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.noRequests')}</p>
          ) : visibleRequests.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">
              {query ? t('platform.noMatches') : t('platform.noPendingRequests')}
            </p>
          ) : (
            <div className="mt-4 grid gap-4">
              {visibleRequests.map((request) => (
                <div
                  key={request.id}
                  data-testid={`manual-request-${request.id}`}
                  className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-slate-900 [overflow-wrap:anywhere]">
                        {request.organizationName}
                      </div>
                      <div className="mt-1 text-sm text-slate-600">
                        {labelForEnum('billingKind', request.kind, t)} ·{' '}
                        {t('platform.classrooms', { count: request.classrooms })} ·{' '}
                        {labelForEnum('billingStatus', request.status, t)}
                      </div>
                      {request.note ? (
                        <div className="mt-2 text-sm text-slate-500 [overflow-wrap:anywhere]">
                          {request.note}
                        </div>
                      ) : null}
                      {request.resolutionNote ? (
                        <div className="mt-2 text-sm text-slate-700 [overflow-wrap:anywhere]">
                          {t('platform.resolution')} <strong>{request.resolutionNote}</strong>
                        </div>
                      ) : null}
                    </div>

                    {request.status === 'pending' ? (
                      <div className="w-full max-w-md space-y-3">
                        <Input
                          type="text"
                          name={`resolution-note-${request.id}`}
                          value={noteFor(request.id)}
                          onChange={(event) => {
                            setRequestError(request.id, '');
                            setResolutionNotes((current) => ({
                              ...current,
                              [request.id]: event.target.value,
                            }));
                          }}
                          placeholder={t('platform.notePlaceholder')}
                          aria-invalid={requestErrors[request.id] ? true : undefined}
                          aria-describedby={
                            requestErrors[request.id] ? `note-error-${request.id}` : undefined
                          }
                        />
                        {requestErrors[request.id] ? (
                          <p
                            id={`note-error-${request.id}`}
                            role="alert"
                            className="text-sm text-red-600"
                          >
                            {requestErrors[request.id]}
                          </p>
                        ) : null}
                        <div className="flex gap-3">
                          <Button
                            type="button"
                            onClick={() => {
                              const resolutionNote = requireResolutionNote(request.id);
                              if (!resolutionNote) return;
                              approveMutation.mutate({ requestId: request.id, resolutionNote });
                            }}
                            disabled={approveMutation.isPending || rejectMutation.isPending}
                          >
                            {t('platform.approveException')}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              const resolutionNote = requireResolutionNote(request.id);
                              if (!resolutionNote) return;
                              rejectMutation.mutate({ requestId: request.id, resolutionNote });
                            }}
                            disabled={approveMutation.isPending || rejectMutation.isPending}
                          >
                            {t('app.common.reject')}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
          {pendingRequests.length > 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              {t('platform.pendingNow', { count: pendingRequests.length })}
            </p>
          ) : null}
        </Card>

        <Card className="p-6">
          <h2 className="text-xl font-bold text-slate-900">{t('platform.entitlements')}</h2>
          {entitlementsQuery.isLoading ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.loadingSchools')}</p>
          ) : entitlements.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.noEntitlements')}</p>
          ) : visibleEntitlements.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.noMatches')}</p>
          ) : (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {visibleEntitlements.map((entitlement) => (
                <div
                  key={entitlement.organizationId}
                  className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="font-semibold text-slate-900 [overflow-wrap:anywhere]">
                    {entitlement.organizationName}
                  </div>
                  <div className="mt-1 text-sm text-slate-600">
                    {labelForEnum('billingKind', entitlement.productKind, t)} ·{' '}
                    {t('platform.classrooms', { count: entitlement.classroomLimit })} ·{' '}
                    {labelForEnum('billingStatus', entitlement.status, t)}
                  </div>
                  <div className="mt-2 text-sm text-slate-500">
                    {t('platform.source')} {labelForEnum('billingSource', entitlement.source, t)}
                    <br />
                    {t('platform.periodEnd')}{' '}
                    {formatDate(entitlement.currentPeriodEnd, t('app.common.pending'), locale)}
                    <br />
                    {t('platform.graceEnd')}{' '}
                    {formatDate(entitlement.graceEndsAt, t('app.common.pending'), locale)}
                    <br />
                    {t('platform.expires')}{' '}
                    {formatDate(entitlement.expiresAt, t('app.common.pending'), locale)}
                    <br />
                    {t('platform.updated')}{' '}
                    {formatDate(entitlement.updatedAt, t('app.common.pending'), locale)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-6">
          <h2 className="text-xl font-bold text-slate-900">{t('platform.billingTimeline')}</h2>
          {auditTrailQuery.isLoading ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.loadingActivity')}</p>
          ) : auditTrail.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">{t('platform.noBillingEvents')}</p>
          ) : (
            <div className="mt-4 space-y-3">
              {auditTrail.map((event) => (
                <div
                  key={event.id}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 text-sm font-medium text-slate-900 [overflow-wrap:anywhere]">
                      {labelForEnum('auditAction', event.action, t)}
                    </div>
                    <div className="text-xs text-slate-500">
                      {formatDate(event.createdAt, t('app.common.pending'), locale)}
                    </div>
                  </div>
                  <div className="mt-1 text-sm text-slate-600 [overflow-wrap:anywhere]">
                    {labelForEnum('auditActor', event.actorType, t)} ·{' '}
                    {labelForEnum('auditTarget', event.targetType, t)} · {event.targetId}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

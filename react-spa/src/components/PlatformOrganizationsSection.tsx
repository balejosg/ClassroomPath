import React, { useState } from 'react';

import { Button, Card, Input } from '../openpath/public-ui';
import { useClassroomPathI18n } from '../i18n/classroompath-i18n';
import {
  usePlatformDeleteOrganization,
  usePlatformExportOrganization,
  usePlatformOrganizationDeletionPreview,
  usePlatformOrganizationSearch,
} from '../lib/hooks';
import { downloadJsonFile } from './platform-admin-download';
import {
  PlatformOrganizationDeleteDialog,
  type OrganizationDeletionPreviewView,
} from './PlatformOrganizationDeleteDialog';

interface OrganizationSearchItem {
  id: string;
  name: string;
  createdAt: string | null;
}

interface StoredReceipt {
  organizationId: string;
  data: unknown;
}

export function PlatformOrganizationsSection() {
  const { t } = useClassroomPathI18n();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<OrganizationSearchItem | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [dialogError, setDialogError] = useState(false);
  const [receipt, setReceipt] = useState<StoredReceipt | null>(null);

  const query = search.trim();
  const searchEnabled = query.length >= 2;
  const searchQuery = usePlatformOrganizationSearch(query, {
    enabled: searchEnabled,
    refetchOnWindowFocus: false,
  });
  const previewQuery = usePlatformOrganizationDeletionPreview(selected?.id ?? null, {
    refetchOnWindowFocus: false,
  });
  const exportMutation = usePlatformExportOrganization();
  const deleteMutation = usePlatformDeleteOrganization();

  const organizations: OrganizationSearchItem[] = searchEnabled ? (searchQuery.data ?? []) : [];
  const preview = (previewQuery.data ?? null) as OrganizationDeletionPreviewView | null;

  async function handleDownloadData() {
    if (!selected) return;
    setActionError(false);
    try {
      const data = await exportMutation.mutateAsync({ organizationId: selected.id });
      downloadJsonFile(`${selected.id}-datos.json`, data);
    } catch {
      setActionError(true);
    }
  }

  async function handleConfirmDelete(confirmationName: string) {
    if (!selected) return;
    const organizationId = selected.id;
    setDialogError(false);
    let receiptData: unknown;
    try {
      receiptData = await deleteMutation.mutateAsync({
        organizationId,
        confirmationName,
      });
    } catch {
      try {
        await previewQuery.refetch?.();
      } catch {
        // Keep the generic error if the refreshed summary cannot be loaded.
      }
      setDialogError(true);
      return;
    }

    setDialogOpen(false);
    setSelected(null);
    setReceipt({ organizationId, data: receiptData });
    try {
      downloadJsonFile(`${organizationId}-justificante-borrado.json`, receiptData);
    } catch {
      // The receipt stays on screen so it can be downloaded again.
    }
    Promise.resolve(searchQuery.refetch?.()).catch(() => undefined);
  }

  return (
    <Card className="p-4 sm:p-6">
      <div className="space-y-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">{t('platform.organizations')}</h2>
          <p className="mt-1 text-sm text-slate-600">{t('platform.organizations.selectPrompt')}</p>
        </div>

        <div>
          <label
            htmlFor="platform-organizations-search"
            className="mb-1 block text-sm font-medium text-slate-700"
          >
            {t('platform.organizations.searchLabel')}
          </label>
          <Input
            id="platform-organizations-search"
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setSelected(null);
              setActionError(false);
            }}
            placeholder={t('platform.organizations.searchPlaceholder')}
            aria-label={t('platform.organizations.searchLabel')}
            className="w-full"
          />
        </div>

        {searchEnabled ? (
          searchQuery.isLoading ? (
            <p className="text-sm text-slate-500">{t('platform.organizations.searching')}</p>
          ) : organizations.length === 0 ? (
            <p className="text-sm text-slate-500">{t('platform.organizations.noResults')}</p>
          ) : (
            <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
              {organizations.map((organization) => {
                const isSelected = selected?.id === organization.id;
                return (
                  <li key={organization.id}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelected(organization);
                        setReceipt(null);
                        setActionError(false);
                      }}
                      className={`w-full px-3 py-2 text-left text-sm [overflow-wrap:anywhere] touch:min-h-11 ${
                        isSelected ? 'bg-slate-900 text-white' : 'text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      {organization.name}
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}

        {selected ? (
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <h3 className="text-base font-semibold text-slate-900 [overflow-wrap:anywhere]">
              {t('platform.organizations.summaryTitle')}: {selected.name}
            </h3>

            {previewQuery.isLoading ? (
              <p className="mt-2 text-sm text-slate-500">
                {t('platform.organizations.loadingSummary')}
              </p>
            ) : previewQuery.isError || !preview ? (
              <p role="alert" className="mt-2 text-sm text-red-600">
                {t('platform.organizations.loadError')}
              </p>
            ) : (
              <dl className="mt-3 grid grid-cols-1 gap-2 text-sm text-slate-700 sm:grid-cols-2">
                <div>{t('platform.organizations.people', { count: preview.counts.people })}</div>
                <div>
                  {t('platform.organizations.classroomsCount', {
                    count: preview.counts.classrooms,
                  })}
                </div>
                <div>
                  {t('platform.organizations.groupsCount', { count: preview.counts.groups })}
                </div>
                <div>{t('platform.organizations.rulesCount', { count: preview.counts.rules })}</div>
                <div>
                  {t('platform.organizations.machinesCount', { count: preview.counts.machines })}
                </div>
                <div>
                  {t('platform.organizations.requestsCount', { count: preview.counts.requests })}
                </div>
                <div>
                  {t('platform.organizations.schedulesCount', { count: preview.counts.schedules })}
                </div>
                <div>
                  {t('platform.organizations.invitationsCount', {
                    count: preview.counts.invitations,
                  })}
                </div>
              </dl>
            )}

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleDownloadData()}
                disabled={exportMutation.isPending}
                className="w-full sm:w-auto touch:min-h-11"
              >
                {exportMutation.isPending
                  ? t('platform.organizations.downloadingData')
                  : t('platform.organizations.downloadData')}
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setDialogError(false);
                  setDialogOpen(true);
                }}
                disabled={!preview || previewQuery.isLoading}
                className="w-full sm:w-auto touch:min-h-11"
              >
                {t('platform.organizations.deleteSchool')}
              </Button>
            </div>

            {actionError ? (
              <p role="alert" className="mt-3 text-sm text-red-600">
                {t('platform.organizations.actionFailed')}
              </p>
            ) : null}
          </div>
        ) : null}

        {receipt ? (
          <div
            role="status"
            className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 [overflow-wrap:anywhere]"
          >
            <p>{t('platform.organizations.receiptSaved')}</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  downloadJsonFile(
                    `${receipt.organizationId}-justificante-borrado.json`,
                    receipt.data
                  )
                }
                className="w-full sm:w-auto touch:min-h-11"
              >
                {t('platform.organizations.downloadReceiptAgain')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setReceipt(null)}
                className="w-full sm:w-auto touch:min-h-11"
              >
                {t('app.common.close')}
              </Button>
            </div>
          </div>
        ) : null}

        {selected ? (
          <PlatformOrganizationDeleteDialog
            isOpen={dialogOpen}
            organization={selected}
            preview={preview}
            isLoadingPreview={previewQuery.isLoading}
            isDeleting={deleteMutation.isPending}
            hasError={dialogError}
            onClose={() => setDialogOpen(false)}
            onConfirm={(confirmationName) => void handleConfirmDelete(confirmationName)}
          />
        ) : null}
      </div>
    </Card>
  );
}

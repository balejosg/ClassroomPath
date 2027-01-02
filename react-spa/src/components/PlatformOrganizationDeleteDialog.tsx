import React, { useEffect, useMemo, useState } from 'react';

import { Button, Input, Modal } from '../openpath/public-ui';
import { useClassroomPathI18n, type ClassroomPathT } from '../i18n/classroompath-i18n';

export interface OrganizationDeletionPreviewCounts {
  users: number;
  people: number;
  classrooms: number;
  groups: number;
  rules: number;
  machines: number;
  requests: number;
  schedules: number;
  invitations: number;
}

export interface OrganizationDeletionPreviewView {
  organizationId: string;
  name: string;
  counts: OrganizationDeletionPreviewCounts;
  reasons: string[];
  canDelete: boolean;
}

interface PlatformOrganizationDeleteDialogProps {
  isOpen: boolean;
  organization: { id: string; name: string };
  preview: OrganizationDeletionPreviewView | null;
  isLoadingPreview: boolean;
  isDeleting: boolean;
  hasError: boolean;
  onClose: () => void;
  onConfirm: (confirmationName: string) => void;
}

function reasonText(code: string, t: ClassroomPathT): string {
  const key = `platform.organizations.reason.${code}` as Parameters<ClassroomPathT>[0];
  const translated = t(key);
  if (translated === key) return t('platform.organizations.reason.unknown');
  return translated;
}

export function PlatformOrganizationDeleteDialog({
  isOpen,
  organization,
  preview,
  isLoadingPreview,
  isDeleting,
  hasError,
  onClose,
  onConfirm,
}: PlatformOrganizationDeleteDialogProps) {
  const { t } = useClassroomPathI18n();
  const [confirmation, setConfirmation] = useState('');

  useEffect(() => {
    if (!isOpen) setConfirmation('');
  }, [isOpen, organization.id]);

  useEffect(() => {
    setConfirmation('');
  }, [organization.id]);

  const counts = preview?.counts;
  const summary = useMemo(() => {
    if (!counts) return '';
    return t('platform.organizations.deleteSummary', {
      people: counts.people,
      classrooms: counts.classrooms,
      groups: counts.groups,
      rules: counts.rules,
      machines: counts.machines,
      requests: counts.requests,
      schedules: counts.schedules,
      invitations: counts.invitations,
    });
  }, [counts, t]);

  const blocked = Boolean(preview && preview.reasons.length > 0);
  const canConfirm = Boolean(preview && preview.canDelete && !blocked);
  const nameMatches = confirmation === organization.name;
  const inputId = `platform-delete-confirm-${organization.id}`;

  return (
    <Modal
      isOpen={isOpen}
      onClose={isDeleting ? () => undefined : onClose}
      title={t('platform.organizations.deleteDialogTitle')}
      className="max-w-lg"
      closeLabel={t('app.common.close')}
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 [overflow-wrap:anywhere]">
          <p className="font-semibold">{organization.name}</p>
          <p className="mt-1">{t('platform.organizations.deleteWarning')}</p>
        </div>

        {isLoadingPreview ? (
          <p className="text-sm text-slate-500">{t('platform.organizations.loadingSummary')}</p>
        ) : preview ? (
          <>
            <p className="text-sm text-slate-700 [overflow-wrap:anywhere]">{summary}</p>

            {blocked ? (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  {t('platform.organizations.blockedTitle')}
                </h3>
                <ul className="list-disc space-y-2 pl-5 text-sm text-slate-700">
                  {preview.reasons.map((reason) => (
                    <li key={reason} className="[overflow-wrap:anywhere]">
                      {reasonText(reason, t)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : canConfirm ? (
              <div className="space-y-2">
                <label
                  htmlFor={inputId}
                  className="block text-sm font-medium text-slate-700 [overflow-wrap:anywhere]"
                >
                  {t('platform.organizations.confirmLabel', { name: organization.name })}
                </label>
                <Input
                  id={inputId}
                  type="text"
                  value={confirmation}
                  autoComplete="off"
                  aria-label={t('platform.organizations.confirmInputLabel')}
                  aria-invalid={confirmation.length > 0 && !nameMatches ? true : undefined}
                  aria-describedby={`${inputId}-hint`}
                  onChange={(event) => setConfirmation(event.target.value)}
                  className="w-full"
                />
                <p id={`${inputId}-hint`} className="text-xs text-slate-500">
                  {t('platform.organizations.confirmHint')}
                </p>
              </div>
            ) : null}
          </>
        ) : null}

        {hasError ? (
          <p role="alert" className="text-sm text-red-600">
            {t('platform.organizations.actionFailed')}
          </p>
        ) : null}

        <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isDeleting}
            className="w-full sm:w-auto touch:min-h-11"
          >
            {t('app.common.cancel')}
          </Button>
          {canConfirm ? (
            <Button
              type="button"
              variant="danger"
              onClick={() => onConfirm(confirmation)}
              disabled={!nameMatches || isDeleting}
              isLoading={isDeleting}
              className="w-full sm:w-auto touch:min-h-11"
            >
              {isDeleting
                ? t('platform.organizations.deleting')
                : t('platform.organizations.deleteConfirm')}
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

import React, { useState } from 'react';
import { Search, UserPlus } from 'lucide-react';
import { Button, ConfirmDialog, DangerConfirmDialog } from '../openpath/public-ui';
import { getCurrentUser } from '../openpath/public-auth';
import { usePendingUsers } from '../lib/hooks';
import { PendingUsers } from './PendingUsers';

import { DeliveryAlert } from './organization-users/DeliveryAlert';
import { InviteUserModal } from './organization-users/InviteUserModal';
import { OrganizationUsersTable } from './organization-users/OrganizationUsersTable';
import {
  toRevokeTarget,
  useOrganizationUsersState,
} from './organization-users/useOrganizationUsersState';
import { getRoleLabel } from './organization-users-helpers';

type UsersTab = 'members' | 'requests';

export function OrganizationUsers() {
  const state = useOrganizationUsersState();
  const { t } = state;
  const [activeTab, setActiveTab] = useState<UsersTab>('members');
  const pendingCount = usePendingUsers().data?.length ?? 0;
  const tabs: { id: UsersTab; label: string; count: number }[] = [
    { id: 'members', label: t('orgUsers.tabs.members'), count: 0 },
    { id: 'requests', label: t('orgUsers.tabs.requests'), count: pendingCount },
  ];

  const selectTab = (tab: UsersTab) => {
    setActiveTab(tab);
    // Approving a request adds a member, so the list may be stale on the way back.
    if (tab === 'members' && activeTab !== 'members') void state.refetchAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">{t('orgUsers.title')}</h2>
          <p className="text-sm text-slate-500">{t('orgUsers.subtitle')}</p>
        </div>

        <Button type="button" onClick={state.openInviteModal} className="gap-2">
          <UserPlus size={16} />
          {t('orgUsers.inviteUser')}
        </Button>
      </div>

      {state.notice ? (
        <DeliveryAlert notice={state.notice} onDismiss={() => state.setNotice(null)} />
      ) : null}

      <div role="tablist" className="flex gap-2 border-b border-slate-200">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => selectTab(tab.id)}
            className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {tab.label}{' '}
            {tab.count > 0 ? (
              <span className="rounded-full bg-amber-100 px-2 text-xs font-semibold text-amber-800">
                {tab.count}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {activeTab === 'requests' ? (
        <PendingUsers />
      ) : (
        <>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <label className="relative block w-full lg:max-w-md">
                <Search
                  size={18}
                  className="pointer-events-none absolute left-3 top-2.5 text-slate-400"
                />
                <input
                  type="text"
                  value={state.searchQuery}
                  onChange={(event) => state.setSearchQuery(event.target.value)}
                  placeholder={t('orgUsers.searchPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 py-2 pl-10 pr-4 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:bg-white"
                />
              </label>

              <p data-testid="users-summary" className="text-sm text-slate-500">
                {state.summaryLabel}
              </p>
            </div>
          </div>

          <OrganizationUsersTable
            rows={state.filteredRows}
            isInitialLoading={state.isInitialLoading}
            hasQueryError={state.hasQueryError}
            queryErrorMessage={state.queryErrorMessage}
            onRetry={() => void state.refetchAll()}
            onRequestReset={(row) => {
              state.setResetError('');
              state.setResetTarget(row);
            }}
            onRequestRevoke={(row) => {
              state.setRevokeError('');
              state.setRevokeTarget(toRevokeTarget(row));
            }}
            onRequestRoleChange={state.requestRoleChange}
            onResendInvitation={(row) => void state.handleResendInvitation(row)}
            currentUserId={getCurrentUser()?.id ?? null}
            resendingInvitationId={state.resendingInvitationId}
            t={t}
            locale={state.locale}
          />
        </>
      )}

      <InviteUserModal
        isOpen={state.showInviteModal}
        inviteName={state.inviteName}
        inviteEmail={state.inviteEmail}
        inviteRole={state.inviteRole}
        inviteError={state.inviteError}
        isPending={state.createInvitationMutation.isPending}
        onInviteNameChange={state.setInviteName}
        onInviteEmailChange={state.setInviteEmail}
        onInviteRoleChange={state.setInviteRole}
        onClose={state.closeInviteModal}
        onSubmit={(event) => void state.handleInviteSubmit(event)}
        t={t}
      />

      <DangerConfirmDialog
        isOpen={state.revokeTarget !== null}
        title={
          state.revokeTarget?.kind === 'invitation'
            ? t('orgUsers.revokeInvitation')
            : t('orgUsers.deleteAccount')
        }
        confirmLabel={
          state.revokeTarget?.kind === 'invitation'
            ? t('orgUsers.revokeInvitation')
            : t('orgUsers.deleteAccount')
        }
        isLoading={state.revokeInvitationMutation.isPending || state.deleteUserMutation.isPending}
        errorMessage={state.revokeError || undefined}
        onClose={() => {
          state.setRevokeTarget(null);
          state.setRevokeError('');
        }}
        onConfirm={() => void state.handleConfirmRevoke()}
      >
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
          {state.revokeTarget?.kind === 'invitation'
            ? t('orgUsers.revokeInvitationBody', { email: state.revokeTarget?.email ?? '' })
            : t('orgUsers.deleteAccountBody', { email: state.revokeTarget?.email ?? '' })}
        </p>
      </DangerConfirmDialog>

      <ConfirmDialog
        isOpen={state.roleTarget !== null}
        title={t('orgUsers.roleChange.title')}
        confirmLabel={t('orgUsers.roleChange.title')}
        isLoading={state.assignRoleMutation.isPending}
        errorMessage={state.roleError || undefined}
        onClose={state.cancelRoleChange}
        onConfirm={() => void state.handleConfirmRoleChange()}
      >
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
          {t('orgUsers.roleChange.body', {
            name: state.roleTarget?.name ?? '',
            role: getRoleLabel(state.roleTarget?.nextRole ?? 'teacher', t),
          })}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={state.resetTarget !== null}
        title={t('orgUsers.generateRecovery')}
        confirmLabel={t('orgUsers.generateLink')}
        isLoading={state.resetPasswordMutation.isPending}
        errorMessage={state.resetError || undefined}
        onClose={() => {
          if (state.resetPasswordMutation.isPending) return;
          state.setResetTarget(null);
          state.setResetError('');
        }}
        onConfirm={() => void state.handleGenerateReset()}
      >
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
          {t('orgUsers.generateRecoveryBody', { email: state.resetTarget?.email ?? '' })}
        </p>
      </ConfirmDialog>
    </div>
  );
}

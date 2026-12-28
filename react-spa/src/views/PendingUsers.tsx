import React from 'react';
import { UserPlus, UserX, Loader2, AlertCircle, Clock, CheckCircle } from 'lucide-react';
import {
  formatPendingUserDate,
  type RoleOption,
  usePendingUsersState,
} from './pending-users-state';
import { DangerConfirmDialog } from '../openpath/public-ui';
import type { ClassroomPathT } from '../i18n/classroompath-i18n';
import { EmailAddress } from './EmailAddress';

const RoleSelector: React.FC<{
  value: RoleOption;
  onChange: (role: RoleOption) => void;
  t: ClassroomPathT;
}> = ({ value, onChange, t }) => {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as RoleOption)}
      className="text-xs border border-slate-300 rounded px-2 py-1 bg-white focus:ring-2 focus:ring-blue-500 outline-none touch:min-h-11"
    >
      <option value="teacher">{t('app.common.teacher')}</option>
      <option value="admin">{t('app.common.admin')}</option>
    </select>
  );
};

export function PendingUsers() {
  const state = usePendingUsersState();
  const { t } = state;

  if (state.isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-8 h-8 animate-spin text-slate-400" />
        <span className="ml-3 text-slate-500">{t('pendingUsers.loading')}</span>
      </div>
    );
  }

  if (state.error) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-lg p-6 text-center">
        <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
        <p className="text-red-600 font-medium">{t('pendingUsers.loadError')}</p>
        <button
          onClick={() => state.refetch()}
          className="mt-3 text-sm text-red-700 hover:text-red-900 underline touch:min-h-11"
        >
          {t('app.common.retry')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-xl font-bold text-slate-900">{t('pendingUsers.title')}</h2>
        <p className="text-slate-500 text-sm">{t('pendingUsers.subtitle')}</p>
      </div>

      {/* Content */}
      {state.users.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <CheckCircle className="w-12 h-12 text-green-400 mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-slate-700 mb-2">
            {t('pendingUsers.emptyTitle')}
          </h3>
          <p className="text-slate-500 text-sm">{t('pendingUsers.emptyBody')}</p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-clip shadow-sm">
          <div className="overflow-x-auto">
            <table role="table" className="card-table w-full text-left border-collapse">
              <thead role="rowgroup">
                <tr
                  role="row"
                  className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500 font-bold tracking-wider"
                >
                  <th role="columnheader" className="px-2 py-4 xl:px-6">
                    {t('pendingUsers.user')}
                  </th>
                  <th role="columnheader" className="px-2 py-4 xl:px-6">
                    {t('app.common.email')}
                  </th>
                  <th role="columnheader" className="px-2 py-4 xl:px-6">
                    {t('pendingUsers.requested')}
                  </th>
                  <th role="columnheader" className="px-2 py-4 xl:px-6">
                    {t('pendingUsers.roleToAssign')}
                  </th>
                  <th role="columnheader" className="px-2 py-4 text-right xl:px-6">
                    {t('pendingUsers.actions')}
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="divide-y divide-slate-100">
                {state.users.map((user) => (
                  <tr key={user.userId} role="row" className="hover:bg-slate-50 transition-colors">
                    <td
                      role="cell"
                      data-label={t('pendingUsers.user')}
                      className="md:px-2 md:py-4 xl:px-6"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 shrink-0 rounded-full bg-amber-100 flex items-center justify-center text-amber-600 md:max-xl:hidden">
                          <Clock size={20} />
                        </div>
                        <div className="min-w-0 [overflow-wrap:anywhere] md:min-w-24">
                          <p className="text-sm font-semibold text-slate-900">{user.name}</p>
                          <p className="text-xs text-slate-400 font-mono">
                            ID: {user.userId.slice(0, 12)}...
                          </p>
                        </div>
                      </div>
                    </td>
                    <td
                      role="cell"
                      data-label={t('app.common.email')}
                      className="text-sm text-slate-600 [overflow-wrap:anywhere] md:px-2 md:py-4 xl:px-6"
                    >
                      {/* A tablet column holds an everyday domain on a line; from xl an address
                          only breaks when it is longer than the column allows. */}
                      <EmailAddress
                        address={user.email}
                        className="block md:max-xl:min-w-40 xl:w-max xl:max-w-62"
                      />
                    </td>
                    <td
                      role="cell"
                      data-label={t('pendingUsers.requested')}
                      className="text-sm text-slate-500 md:px-2 md:py-4 xl:px-6"
                    >
                      {formatPendingUserDate(user.createdAt, t, state.locale)}
                    </td>
                    <td
                      role="cell"
                      data-label={t('pendingUsers.roleToAssign')}
                      className="md:px-2 md:py-4 xl:px-6"
                    >
                      <RoleSelector
                        value={state.selectedRoles[user.userId] || 'teacher'}
                        onChange={(role) =>
                          state.setSelectedRoles((prev) => ({ ...prev, [user.userId]: role }))
                        }
                        t={t}
                      />
                    </td>
                    <td role="cell" className="text-right md:px-2 md:py-4 xl:px-6">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          onClick={() => void state.handleApprove(user.userId)}
                          disabled={state.processingUser === user.userId}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors touch:min-h-11"
                        >
                          {state.processingUser === user.userId ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <UserPlus size={14} />
                          )}
                          {t('app.common.approve')}
                        </button>
                        <button
                          onClick={() => state.requestReject(user)}
                          disabled={state.processingUser === user.userId}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-red-100 text-red-700 rounded-lg text-sm font-medium hover:bg-red-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors touch:min-h-11"
                        >
                          <UserX size={14} />
                          {t('app.common.reject')}
                        </button>
                      </div>
                      {state.approveError?.userId === user.userId ? (
                        <p
                          role="alert"
                          className="mt-2 w-0 min-w-full break-words text-left text-xs text-red-600 [overflow-wrap:anywhere]"
                        >
                          {state.approveError.text}
                        </p>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Summary */}
          <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 text-xs text-slate-500">
            {state.summaryLabel}
          </div>
        </div>
      )}

      <DangerConfirmDialog
        isOpen={state.rejectTarget !== null}
        title={t('pendingUsers.rejectTitle')}
        confirmLabel={t('pendingUsers.rejectTitle')}
        isLoading={
          state.rejectTarget !== null && state.processingUser === state.rejectTarget.userId
        }
        errorMessage={state.rejectError || undefined}
        onClose={state.cancelReject}
        onConfirm={() => void state.confirmReject()}
      >
        <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
          {t('pendingUsers.rejectBody', {
            name: state.rejectTarget?.name ?? '',
            email: state.rejectTarget?.email ?? '',
          })}
        </p>
      </DangerConfirmDialog>
    </div>
  );
}

export default PendingUsers;

import { AlertCircle, KeyRound, Loader2, Mail, Send, Trash2, UserCog } from 'lucide-react';
import { Button } from '../../openpath/public-ui';

import {
  InvitationRow,
  MemberRow,
  TableRow,
  getRoleLabel,
  getRowInitials,
  getStatusClasses,
} from '../organization-users-helpers';
import { translateClassroomPathText, type ClassroomPathT } from '../../i18n/classroompath-i18n';
import { EmailAddress } from '../EmailAddress';

const defaultT: ClassroomPathT = (key, values) => translateClassroomPathText('en', key, values);

export function OrganizationUsersTable({
  rows,
  isInitialLoading,
  hasQueryError,
  queryErrorMessage,
  onRetry,
  onRequestReset,
  onRequestRevoke,
  onRequestRoleChange,
  onResendInvitation,
  currentUserId = null,
  resendingInvitationId = null,
  t = defaultT,
  locale = 'en',
}: {
  rows: TableRow[];
  isInitialLoading: boolean;
  hasQueryError: boolean;
  queryErrorMessage: string;
  onRetry: () => void;
  onRequestReset: (row: MemberRow) => void;
  onRequestRevoke: (row: TableRow) => void;
  onRequestRoleChange?: (row: MemberRow) => void;
  onResendInvitation?: (row: InvitationRow) => void;
  currentUserId?: string | null;
  resendingInvitationId?: string | null;
  t?: ClassroomPathT;
  locale?: string;
}) {
  return (
    <div className="overflow-clip rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table
          role="table"
          data-testid="users-table"
          className="card-table w-full border-collapse text-left"
        >
          <thead role="rowgroup">
            <tr
              role="row"
              className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500"
            >
              <th role="columnheader" className="px-3 py-4 xl:px-4 2xl:px-6">
                {t('orgUsers.table.user')}
              </th>
              <th role="columnheader" className="px-3 py-4 xl:px-4 2xl:px-6">
                {t('orgUsers.table.email')}
              </th>
              <th role="columnheader" className="px-3 py-4 xl:px-4 2xl:px-6">
                {t('app.common.role')}
              </th>
              <th role="columnheader" className="px-3 py-4 xl:px-4 2xl:px-6">
                {t('orgUsers.table.status')}
              </th>
              <th role="columnheader" className="px-3 py-4 text-right xl:px-4 2xl:px-6">
                {t('pendingUsers.actions')}
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="divide-y divide-slate-100">
            {isInitialLoading ? (
              <tr role="row">
                <td role="cell" colSpan={5} className="px-6 py-10 text-center">
                  <Loader2 className="mx-auto h-6 w-6 animate-spin text-slate-400" />
                  <span className="mt-2 block text-sm text-slate-500">
                    {t('orgUsers.table.loading')}
                  </span>
                </td>
              </tr>
            ) : hasQueryError ? (
              <tr role="row">
                <td role="cell" colSpan={5} className="px-6 py-10 text-center">
                  <AlertCircle className="mx-auto h-6 w-6 text-red-400" />
                  <span className="mt-2 block text-sm text-red-600">{queryErrorMessage}</span>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="mt-3 text-sm font-medium text-blue-600 hover:text-blue-800 touch:min-h-11"
                  >
                    {t('app.common.retry')}
                  </button>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr role="row">
                <td
                  role="cell"
                  colSpan={5}
                  className="px-6 py-10 text-center text-sm text-slate-500"
                >
                  {t('orgUsers.table.empty')}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={`${row.kind}-${row.id}`} role="row" className="hover:bg-slate-50">
                  <td
                    role="cell"
                    data-label={t('orgUsers.table.user')}
                    className="md:px-3 md:py-4 xl:px-4 2xl:px-6"
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-100 text-sm font-semibold text-slate-700 md:max-2xl:hidden">
                        {getRowInitials(row.name)}
                      </div>
                      <div className="min-w-0 [overflow-wrap:anywhere] md:min-w-24">
                        <p className="text-sm font-semibold text-slate-900">{row.name}</p>
                        {row.kind === 'invitation' ? (
                          <p className="text-xs text-slate-400">
                            {t('orgUsers.table.invitationValidUntil')}{' '}
                            {new Date(row.expiresAt).toLocaleString(locale)}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </td>
                  <td
                    role="cell"
                    data-label={t('orgUsers.table.email')}
                    className="text-sm text-slate-600 md:px-3 md:py-4 xl:px-4 2xl:px-6"
                  >
                    <div className="flex items-center gap-2">
                      <Mail size={14} className="shrink-0 text-slate-400 md:max-xl:hidden" />
                      {/* Below 2xl the column holds at least an everyday domain on a line, and
                          from 2xl a whole everyday address. */}
                      <EmailAddress
                        address={row.email}
                        className="min-w-0 md:max-2xl:min-w-40 2xl:min-w-60 2xl:max-w-96"
                      />
                    </div>
                  </td>
                  <td
                    role="cell"
                    data-label={t('app.common.role')}
                    className="text-sm text-slate-700 md:px-3 md:py-4 xl:px-4 2xl:px-6"
                  >
                    {getRoleLabel(row.role, t)}
                  </td>
                  <td
                    role="cell"
                    data-label={t('orgUsers.table.status')}
                    className="md:px-3 md:py-4 xl:px-4 2xl:px-6"
                  >
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${getStatusClasses(row.status)}`}
                    >
                      {row.status === 'pending'
                        ? t('orgUsers.statusPending')
                        : row.status === 'active'
                          ? t('app.common.active')
                          : t('app.common.inactive')}
                    </span>
                  </td>
                  <td role="cell" className="md:px-3 md:py-4 xl:px-4 2xl:px-6">
                    {/* At xl the actions take two lines at most, the role change on its own; from 2xl
                        they share one line. */}
                    <div className="flex flex-wrap justify-end gap-2 xl:max-2xl:grid xl:max-2xl:grid-cols-[auto_auto] xl:max-2xl:[&>button]:whitespace-nowrap 2xl:flex-nowrap">
                      {row.kind === 'member' ? (
                        <>
                          {onRequestRoleChange && row.status === 'active' && row.role !== 'user' ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="gap-2 xl:max-2xl:col-span-2 xl:max-2xl:justify-self-end"
                              disabled={row.id === currentUserId}
                              title={
                                row.id === currentUserId
                                  ? t('orgUsers.table.ownRoleHint')
                                  : undefined
                              }
                              onClick={() => onRequestRoleChange(row)}
                            >
                              <UserCog size={14} />
                              {row.role === 'admin'
                                ? t('orgUsers.table.makeTeacher')
                                : t('orgUsers.table.makeAdmin')}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="gap-2"
                            onClick={() => onRequestReset(row)}
                          >
                            <KeyRound size={14} />
                            {t('orgUsers.table.resetAccess')}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="gap-2 text-red-600 hover:bg-red-50 hover:text-red-700"
                            onClick={() => onRequestRevoke(row)}
                          >
                            <Trash2 size={14} />
                            {t('orgUsers.revokeAccess')}
                          </Button>
                        </>
                      ) : (
                        <>
                          {onResendInvitation ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="gap-2"
                              disabled={resendingInvitationId !== null}
                              isLoading={resendingInvitationId === row.id}
                              onClick={() => onResendInvitation(row)}
                            >
                              <Send size={14} />
                              {t('orgUsers.table.resend')}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="gap-2 text-red-600 hover:bg-red-50 hover:text-red-700"
                            disabled={resendingInvitationId === row.id}
                            onClick={() => onRequestRevoke(row)}
                          >
                            <Trash2 size={14} />
                            {t('orgUsers.revokeInvitation')}
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

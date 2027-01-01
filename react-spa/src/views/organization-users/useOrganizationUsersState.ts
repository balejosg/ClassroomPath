import { useMemo, useState } from 'react';

import { cpTrpcReact } from '../../lib/dual-trpc-provider';
import { reportError } from '../../lib/reportError';
import { getTrpcErrorMessage } from '../../lib/trpc-error';
import {
  type DeliveryNotice,
  type InviteRole,
  type InvitationRecord,
  type InvitationRow,
  type MemberRow,
  type MemberRecord,
  type TableRow,
  buildInvitationRows,
  buildMemberRows,
  filterOrganizationUserRows,
  getDeliveryNoticeFromInvitationResult,
  getDeliveryNoticeFromResetResult,
  getRoleLabel,
  getSummaryLabel,
} from '../organization-users-helpers';
import { useClassroomPathI18n, type ClassroomPathT } from '../../i18n/classroompath-i18n';

export type RevokeTarget =
  | {
      kind: 'member';
      id: string;
      name: string;
      email: string;
    }
  | {
      kind: 'invitation';
      id: string;
      name: string;
      email: string;
    };

export type RoleChangeTarget = {
  id: string;
  name: string;
  nextRole: InviteRole;
};

export function toRevokeTarget(row: TableRow): RevokeTarget {
  return {
    kind: row.kind,
    id: row.id,
    name: row.name,
    email: row.email,
  };
}

export function buildOrganizationUsersQueryState(args: {
  users: MemberRecord[] | undefined;
  invitations: InvitationRecord[] | undefined;
  searchQuery: string;
  usersLoading: boolean;
  invitationsLoading: boolean;
  usersErrored: boolean;
  invitationsErrored: boolean;
  t?: ClassroomPathT;
}) {
  const memberRows = buildMemberRows(args.users ?? []);
  const invitationRows = buildInvitationRows(args.invitations ?? []);
  const filteredRows = filterOrganizationUserRows({
    memberRows,
    invitationRows,
    searchQuery: args.searchQuery,
  });

  return {
    filteredRows,
    summaryLabel: getSummaryLabel(filteredRows.length, args.t),
    isInitialLoading:
      (args.usersLoading || args.invitationsLoading) && !args.users && !args.invitations,
    hasQueryError:
      (args.usersErrored && !args.users) || (args.invitationsErrored && !args.invitations),
    queryErrorMessage: args.t?.('orgUsers.loadError') ?? 'Could not load users',
  };
}

export function useOrganizationUsersState() {
  const { locale, t } = useClassroomPathI18n();
  const usersQuery = cpTrpcReact.users.list.useQuery();
  const invitationsQuery = cpTrpcReact.users.listInvitations.useQuery();

  const createInvitationMutation = cpTrpcReact.users.create.useMutation();
  const revokeInvitationMutation = cpTrpcReact.users.revokeInvitation.useMutation();
  const deleteUserMutation = cpTrpcReact.users.delete.useMutation();
  const resetPasswordMutation = cpTrpcReact.auth.generateResetToken.useMutation();
  const assignRoleMutation = cpTrpcReact.users.assignRole.useMutation();

  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('teacher');
  const [inviteError, setInviteError] = useState('');
  const [notice, setNotice] = useState<DeliveryNotice | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<RevokeTarget | null>(null);
  const [revokeError, setRevokeError] = useState('');
  const [resetTarget, setResetTarget] = useState<MemberRow | null>(null);
  const [resetError, setResetError] = useState('');
  const [roleTarget, setRoleTarget] = useState<RoleChangeTarget | null>(null);
  const [roleError, setRoleError] = useState('');
  const [resendingInvitationId, setResendingInvitationId] = useState<string | null>(null);

  const refetchAll = async () => {
    await Promise.all([usersQuery.refetch(), invitationsQuery.refetch()]);
  };

  const queryState = useMemo(
    () =>
      buildOrganizationUsersQueryState({
        users: usersQuery.data,
        invitations: invitationsQuery.data,
        searchQuery,
        usersLoading: usersQuery.isLoading,
        invitationsLoading: invitationsQuery.isLoading,
        usersErrored: usersQuery.isError,
        invitationsErrored: invitationsQuery.isError,
        t,
      }),
    [
      invitationsQuery.data,
      invitationsQuery.isError,
      invitationsQuery.isLoading,
      searchQuery,
      usersQuery.data,
      usersQuery.isError,
      usersQuery.isLoading,
      t,
    ]
  );

  const closeInviteModal = () => {
    if (createInvitationMutation.isPending) return;
    setShowInviteModal(false);
    setInviteError('');
  };

  const openInviteModal = () => {
    setInviteError('');
    setShowInviteModal(true);
  };

  const handleInviteSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setInviteError('');
    setNotice(null);

    try {
      const result = await createInvitationMutation.mutateAsync({
        name: inviteName.trim(),
        email: inviteEmail.trim(),
        role: inviteRole,
      });

      setShowInviteModal(false);
      setInviteName('');
      setInviteEmail('');
      setInviteRole('teacher');
      setNotice(getDeliveryNoticeFromInvitationResult({ ...result, t }));
      void refetchAll().catch((error) => {
        reportError('Failed to refresh organization users after invitation', error);
      });
    } catch (error) {
      reportError('Failed to create organization invitation', error);
      setInviteError(
        getTrpcErrorMessage(
          error,
          {
            CONFLICT: t('orgUsers.error.alreadyInvited'),
            SERVICE_UNAVAILABLE: t('orgUsers.error.invitationNotSent'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('orgUsers.inviteFailed')
        )
      );
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;

    try {
      setNotice(null);

      if (revokeTarget.kind === 'invitation') {
        await revokeInvitationMutation.mutateAsync({ invitationId: revokeTarget.id });
      } else {
        await deleteUserMutation.mutateAsync({ id: revokeTarget.id });
      }

      await refetchAll();
      setRevokeError('');
      setRevokeTarget(null);
    } catch (error) {
      reportError('Failed to delete organization account', error);
      setRevokeError(
        getTrpcErrorMessage(
          error,
          {
            CONFLICT: t('orgUsers.error.lastAdmin'),
            NOT_FOUND: t('orgUsers.error.noAccess'),
            FORBIDDEN: t('orgUsers.error.noAccess'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('orgUsers.revokeFailed')
        )
      );
    }
  };

  const handleGenerateReset = async () => {
    if (!resetTarget) return;

    setResetError('');
    setNotice(null);

    try {
      const result = await resetPasswordMutation.mutateAsync({ email: resetTarget.email });
      const targetEmail = resetTarget.email;

      setResetTarget(null);
      setNotice(
        getDeliveryNoticeFromResetResult({
          ...result,
          email: targetEmail,
          t,
        })
      );
    } catch (error) {
      reportError('Failed to generate tenant reset token', error);
      setResetError(
        getTrpcErrorMessage(
          error,
          {
            SERVICE_UNAVAILABLE: t('orgUsers.error.resetNotSent'),
            NOT_FOUND: t('orgUsers.error.noAccess'),
            FORBIDDEN: t('orgUsers.error.noAccess'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('orgUsers.resetFailed')
        )
      );
    }
  };

  const requestRoleChange = (row: MemberRow) => {
    setRoleError('');
    setRoleTarget({
      id: row.id,
      name: row.name,
      nextRole: row.role === 'admin' ? 'teacher' : 'admin',
    });
  };

  const cancelRoleChange = () => {
    if (assignRoleMutation.isPending) return;
    setRoleTarget(null);
    setRoleError('');
  };

  const handleConfirmRoleChange = async () => {
    if (!roleTarget) return;

    setRoleError('');
    setNotice(null);

    try {
      const user = usersQuery.data?.find((candidate) => candidate.id === roleTarget.id);
      // Keep the groups already assigned: an empty list would take them away.
      const groupIds = [
        ...new Set(user?.roles.flatMap((entry) => ('groupIds' in entry ? entry.groupIds : []))),
      ];
      await assignRoleMutation.mutateAsync({
        userId: roleTarget.id,
        role: roleTarget.nextRole,
        groupIds,
      });

      setRoleTarget(null);
      setNotice({
        tone: 'success',
        title: t('orgUsers.roleChange.successTitle'),
        description: t('orgUsers.roleChange.successBody', {
          name: roleTarget.name,
          role: getRoleLabel(roleTarget.nextRole, t),
        }),
      });
      await refetchAll();
    } catch (error) {
      reportError('Failed to change organization user role', error);
      setRoleError(
        getTrpcErrorMessage(
          error,
          {
            CONFLICT: t('orgUsers.error.lastAdmin'),
            NOT_FOUND: t('orgUsers.error.noAccess'),
            FORBIDDEN: t('orgUsers.error.noAccess'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('orgUsers.roleChange.failed')
        )
      );
    }
  };

  // Invitations are unique per email and cannot be re-sent in place, so a resend
  // revokes the old one (its link stops working) and creates a new one.
  const handleResendInvitation = async (row: InvitationRow) => {
    setResendingInvitationId(row.id);
    setNotice(null);

    try {
      await revokeInvitationMutation.mutateAsync({ invitationId: row.id });
    } catch (error) {
      reportError('Failed to revoke invitation before resending it', error);
      setNotice({
        tone: 'warning',
        title: t('orgUsers.resendFailed'),
        description: getTrpcErrorMessage(
          error,
          {
            NOT_FOUND: t('orgUsers.error.noAccess'),
            FORBIDDEN: t('orgUsers.error.noAccess'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('orgUsers.inviteFailed')
        ),
      });
      setResendingInvitationId(null);
      return;
    }

    try {
      const result = await createInvitationMutation.mutateAsync({
        name: row.name,
        email: row.email,
        role: row.role,
      });
      setNotice(getDeliveryNoticeFromInvitationResult({ ...result, t }));
    } catch (error) {
      reportError('Failed to create the replacement invitation', error);
      // The old invitation is gone: hand the data back so it is not lost.
      setInviteName(row.name);
      setInviteEmail(row.email);
      setInviteRole(row.role);
      setInviteError(
        t('orgUsers.resendRevokedRetry', {
          error: getTrpcErrorMessage(
            error,
            {
              CONFLICT: t('orgUsers.error.alreadyInvited'),
              SERVICE_UNAVAILABLE: t('orgUsers.error.invitationNotSent'),
              TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
            },
            t('orgUsers.inviteFailed')
          ),
        })
      );
      setShowInviteModal(true);
    }

    try {
      await refetchAll();
    } catch (error) {
      reportError('Failed to refresh organization users after resending', error);
    } finally {
      setResendingInvitationId(null);
    }
  };

  return {
    assignRoleMutation,
    roleTarget,
    roleError,
    resendingInvitationId,
    requestRoleChange,
    cancelRoleChange,
    handleConfirmRoleChange,
    handleResendInvitation,
    createInvitationMutation,
    revokeInvitationMutation,
    deleteUserMutation,
    resetPasswordMutation,
    showInviteModal,
    inviteName,
    inviteEmail,
    inviteRole,
    inviteError,
    notice,
    searchQuery,
    revokeTarget,
    revokeError,
    resetTarget,
    resetError,
    filteredRows: queryState.filteredRows,
    summaryLabel: queryState.summaryLabel,
    isInitialLoading: queryState.isInitialLoading,
    hasQueryError: queryState.hasQueryError,
    queryErrorMessage: queryState.queryErrorMessage,
    refetchAll,
    closeInviteModal,
    openInviteModal,
    handleInviteSubmit,
    handleConfirmRevoke,
    handleGenerateReset,
    setInviteName,
    setInviteEmail,
    setInviteRole,
    setNotice,
    setSearchQuery,
    setRevokeTarget,
    setRevokeError,
    setResetTarget,
    setResetError,
    t,
    locale,
  };
}

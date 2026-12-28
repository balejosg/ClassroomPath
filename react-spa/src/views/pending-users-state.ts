import { useState } from 'react';

import { useApproveUser, usePendingUsers, useRejectUser } from '../lib/hooks';
import { reportError } from '../lib/reportError';
import { getTrpcErrorMessage } from '../lib/trpc-error';
import { useClassroomPathI18n, type ClassroomPathT } from '../i18n/classroompath-i18n';

export interface PendingUser {
  userId: string;
  email: string;
  name: string;
  createdAt: string | null;
}

export type RoleOption = 'teacher' | 'admin';

export function formatPendingUserDate(
  dateStr: string | null,
  t?: ClassroomPathT,
  locale?: string
): string {
  if (!dateStr) return t ? t('pendingUsers.unknownDate') : 'Unknown date';

  const date = new Date(dateStr);
  return date.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getPendingUsersSummaryLabel(count: number, t?: ClassroomPathT): string {
  if (t) {
    return t(count === 1 ? 'pendingUsers.summary.one' : 'pendingUsers.summary.many', { count });
  }
  return `${count} pending request${count !== 1 ? 's' : ''}`;
}

export function usePendingUsersState() {
  const { locale, t } = useClassroomPathI18n();
  const { data: pendingUsers, isLoading, error, refetch } = usePendingUsers();
  const approveMutation = useApproveUser();
  const rejectMutation = useRejectUser();

  const [selectedRoles, setSelectedRoles] = useState<Record<string, RoleOption>>({});
  const [processingUser, setProcessingUser] = useState<string | null>(null);

  const [rejectTarget, setRejectTarget] = useState<PendingUser | null>(null);
  const [rejectError, setRejectError] = useState('');
  const [approveError, setApproveError] = useState<{ userId: string; text: string } | null>(null);

  const users = (pendingUsers as PendingUser[]) || [];

  const requestReject = (user: PendingUser) => {
    setRejectError('');
    setApproveError(null);
    setRejectTarget(user);
  };

  const cancelReject = () => {
    setRejectTarget(null);
    setRejectError('');
  };

  const handleApprove = async (userId: string) => {
    const role = selectedRoles[userId] || 'teacher';
    setProcessingUser(userId);
    setApproveError(null);

    try {
      await approveMutation.mutateAsync({ userId, role });
      refetch();
    } catch (err) {
      reportError('Error approving user', err, {
        action: 'approve-pending-user',
        userRole: 'admin',
        targetUserId: userId,
        assignedRole: role,
      });
      // The server may have saved the membership and fail later while syncing the role.
      // Refetching on failure would remove the row and its retry button, so keep it until retry.
      setApproveError({
        userId,
        text: getTrpcErrorMessage(
          err,
          {
            NOT_FOUND: t('pendingUsers.error.notWaiting'),
            CONFLICT: t('pendingUsers.error.alreadyMember'),
            FORBIDDEN: t('pendingUsers.error.adminsOnly'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('pendingUsers.approveFailed')
        ),
      });
    } finally {
      setProcessingUser(null);
    }
  };

  const confirmReject = async () => {
    if (!rejectTarget) return;
    const { userId } = rejectTarget;

    setRejectError('');
    setProcessingUser(userId);
    try {
      await rejectMutation.mutateAsync({ userId });
      setRejectTarget(null);
      refetch();
    } catch (err) {
      setRejectError(
        getTrpcErrorMessage(
          err,
          {
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('pendingUsers.rejectFailed')
        )
      );
      reportError('Error rejecting user', err, {
        action: 'reject-pending-user',
        userRole: 'admin',
        targetUserId: userId,
      });
    } finally {
      setProcessingUser(null);
    }
  };

  return {
    users,
    isLoading,
    error,
    refetch,
    processingUser,
    selectedRoles,
    setSelectedRoles,
    handleApprove,
    approveError,
    rejectTarget,
    rejectError,
    requestReject,
    cancelReject,
    confirmReject,
    summaryLabel: getPendingUsersSummaryLabel(users.length, t),
    locale,
    t,
  };
}

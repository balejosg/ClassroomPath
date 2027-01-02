import React, { useEffect, useMemo, useState } from 'react';
import { PAID_PLANS_OPEN, PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import {
  getClassroomDetailTabFromSearch,
  getClassroomIdFromPathname,
  getClassroomNavigationOptions,
  getPathForClassroom,
  getPathForTab,
  isFromClassroomList,
  normalizeShellPathname,
} from '../app/classroom-path-shell-routing';
import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { cpQueryClient, cpTrpcReact } from '../lib/dual-trpc-provider';
import { useOnboardingStatus } from '../lib/hooks';
import { Classrooms } from '../openpath/public-shell';
import EnrollmentPinPanel from './EnrollmentPinPanel';
import WindowsOfflineInstallerAction from './WindowsOfflineInstallerAction';

const OPENPATH_CLASSROOMS_QUERY_KEY = 'classrooms.list';

function ClassroomLimitNotice({
  admin,
  limit,
  paidPlansOpen,
}: {
  admin: boolean;
  limit: number;
  paidPlansOpen: boolean;
}) {
  const t = useClassroomPathT();
  const baseText =
    limit === 1 ? t('classrooms.limit.baseOne') : t('classrooms.limit.baseOther', { limit });

  return (
    <div
      role="status"
      data-testid="classroom-limit-notice"
      className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      {admin ? (
        paidPlansOpen ? (
          <>
            {baseText} {t('classrooms.limit.adminBefore')}{' '}
            <Link to="/settings" className="font-semibold underline hover:text-amber-950">
              {t('classrooms.limit.adminLink')}
            </Link>
            {t('classrooms.limit.adminAfter')}
          </>
        ) : (
          <>
            {baseText} {t('classrooms.limit.closedBefore')}{' '}
            <a
              href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
              className="font-semibold underline hover:text-amber-950"
            >
              {t('classrooms.limit.closedLink')}
            </a>{' '}
            <a
              href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
              className="font-semibold underline hover:text-amber-950"
            >
              {PUBLIC_CONTACT_EMAIL}
            </a>
            {t('classrooms.limit.closedAfter')}
          </>
        )
      ) : (
        <>
          {baseText} {t('classrooms.limit.teacherAfter')}
        </>
      )}
    </div>
  );
}

/**
 * The Classrooms view driven by `/classrooms/:classroomId?tab=`. The path names the open
 * classroom; `tab` is a one-shot request that each visit to its history entry makes again.
 */
export function ClassroomsRoute({
  admin,
  userRole,
  paidPlansOpen = PAID_PLANS_OPEN,
}: {
  admin: boolean;
  userRole?: string;
  paidPlansOpen?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const openClassroomId = getClassroomIdFromPathname(location.pathname);
  const [consumedLocationKey, setConsumedLocationKey] = useState<string | null>(null);
  const requestPending = consumedLocationKey !== location.key;
  const linkedTab = getClassroomDetailTabFromSearch(location.search);
  const unreadablePath =
    openClassroomId === null && normalizeShellPathname(location.pathname) !== '/classrooms';

  const requestedTab = requestPending ? linkedTab : null;
  // Sent with the tab, so that the view moves the focus to it.
  const requestedClassroomId = requestedTab ? openClassroomId : null;
  // The view applies a tab once per request object, so the object must change with the entry.
  const detailTabRequest = useMemo(
    () => (requestedTab ? { key: location.key, tab: requestedTab } : null),
    [location.key, requestedTab]
  );

  // On an entry without a tab nothing counts as consumed, so going forward to a tab link asks again.
  useEffect(() => {
    if (!linkedTab) setConsumedLocationKey(null);
  }, [linkedTab]);

  useEffect(() => {
    if (unreadablePath) void navigate(getPathForTab('classrooms'), { replace: true });
  }, [unreadablePath, navigate]);

  const billing = useOnboardingStatus().data?.billing;
  const classroomsQuery = cpTrpcReact.classrooms.list.useQuery();
  const classroomCount = classroomsQuery.data?.length ?? 0;
  const classroomLimit = billing?.classroomLimit ?? null;
  const limitReached =
    classroomLimit !== null &&
    classroomsQuery.data !== undefined &&
    classroomCount >= classroomLimit;

  // OpenPath's classroom view refetches its own ['classrooms.list'] entry after
  // creating or deleting a classroom. Refresh this count with it so the notice
  // follows the change without a page reload.
  const refetchClassrooms = classroomsQuery.refetch;
  useEffect(() => {
    const cache = cpQueryClient?.getQueryCache?.();
    if (!cache || typeof cache.subscribe !== 'function') return undefined;

    return cache.subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'success' &&
        Array.isArray(event.query.queryKey) &&
        event.query.queryKey[0] === OPENPATH_CLASSROOMS_QUERY_KEY
      ) {
        void refetchClassrooms();
      }
    });
  }, [refetchClassrooms]);

  const openClassroom = (classroomId: string) => {
    void navigate(getPathForClassroom(classroomId), getClassroomNavigationOptions(location));
  };

  const closeClassroom = () => {
    if (isFromClassroomList(location.state)) {
      void navigate(-1);
    } else {
      void navigate(getPathForTab('classrooms'), { replace: true });
    }
  };

  return (
    <>
      {limitReached && classroomLimit !== null ? (
        <ClassroomLimitNotice admin={admin} limit={classroomLimit} paidPlansOpen={paidPlansOpen} />
      ) : null}
      <Classrooms
        canDeleteClassroom={userRole === 'admin' || userRole === 'teacher'}
        openClassroomId={openClassroomId}
        onOpenClassroom={openClassroom}
        onCloseDetail={closeClassroom}
        initialSelectedClassroomId={requestedClassroomId}
        onInitialSelectedClassroomIdConsumed={() => setConsumedLocationKey(location.key)}
        initialDetailTab={detailTabRequest}
        renderWindowsInstallAction={
          admin
            ? (classroomId) => <WindowsOfflineInstallerAction classroomId={classroomId} />
            : undefined
        }
        renderEnrollmentPinPanel={
          admin
            ? (classroomId, variant) => (
                <EnrollmentPinPanel classroomId={classroomId} variant={variant} />
              )
            : undefined
        }
      />
    </>
  );
}

import React, { useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

import {
  getClassroomDetailTabFromSearch,
  getClassroomIdFromPathname,
} from '../app/classroom-path-shell-routing';
import { Classrooms } from '../openpath/public-shell';
import EnrollmentPinPanel from './EnrollmentPinPanel';
import WindowsOfflineInstallerAction from './WindowsOfflineInstallerAction';

/**
 * Opens the classroom and tab named by `/classrooms/:classroomId?tab=`.
 *
 * The Classrooms view takes its selection as a one-shot request and reports it as consumed.
 * Every history entry is one request, so Back/Forward re-applies it. The view does not yet
 * report selections made inside it, so those do not update the URL.
 */
export function ClassroomsRoute({ admin, userRole }: { admin: boolean; userRole?: string }) {
  const location = useLocation();
  const [consumedLocationKey, setConsumedLocationKey] = useState<string | null>(null);
  const requestPending = consumedLocationKey !== location.key;

  const requestedClassroomId = requestPending
    ? getClassroomIdFromPathname(location.pathname)
    : null;
  const requestedTab = requestPending ? getClassroomDetailTabFromSearch(location.search) : null;
  // The view applies a tab once per request object, so the object must change with the entry.
  const detailTabRequest = useMemo(
    () => (requestedTab ? { key: location.key, tab: requestedTab } : null),
    [location.key, requestedTab]
  );

  return (
    <Classrooms
      canDeleteClassroom={userRole === 'admin' || userRole === 'teacher'}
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
  );
}

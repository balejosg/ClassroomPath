import React, { useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  getClassroomDetailTabFromSearch,
  getClassroomIdFromPathname,
  getClassroomNavigationOptions,
  getPathForClassroom,
  getPathForTab,
  isFromClassroomList,
} from '../app/classroom-path-shell-routing';
import { Classrooms } from '../openpath/public-shell';
import EnrollmentPinPanel from './EnrollmentPinPanel';
import WindowsOfflineInstallerAction from './WindowsOfflineInstallerAction';

/**
 * The Classrooms view driven by `/classrooms/:classroomId?tab=`. The path names the open
 * classroom; `tab` is a one-shot request that every history entry makes again.
 */
export function ClassroomsRoute({ admin, userRole }: { admin: boolean; userRole?: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const openClassroomId = getClassroomIdFromPathname(location.pathname);
  const [consumedLocationKey, setConsumedLocationKey] = useState<string | null>(null);
  const requestPending = consumedLocationKey !== location.key;

  const requestedTab = requestPending ? getClassroomDetailTabFromSearch(location.search) : null;
  // Sent with the tab, so that the view moves the focus to it.
  const requestedClassroomId = requestedTab ? openClassroomId : null;
  // The view applies a tab once per request object, so the object must change with the entry.
  const detailTabRequest = useMemo(
    () => (requestedTab ? { key: location.key, tab: requestedTab } : null),
    [location.key, requestedTab]
  );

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
  );
}

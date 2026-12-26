/**
 * ClassroomPathShell -- authenticated application shell rendered inside ClassroomPathApp.
 *
 * Owns: the URL-based tab router (Routes/Navigate), Sidebar + Header layout sourced from
 * OpenPath via src/openpath/public-shell, and CP-only views (OrganizationUsers,
 * DomainRequestsPage, DomainRequestApprovalPage).  Routing helpers and title logic live in
 * src/app/classroom-path-shell-routing.ts and classroom-path-shell-state.ts respectively.
 * The open classroom (/classrooms/:id?tab=) and group (/policies/:id) live in the URL, so
 * reload, Back/Forward and shared links reach the same screen.
 * isAdmin() comes from src/openpath/public-auth.  The topBanner slot is injected by
 * ClassroomPathApp (BillingStatusBanner and the AdminPanel pending-users bar).  This module has no boot or auth responsibility --
 * all auth/onboarding gating is handled upstream in ClassroomPathApp via useClassroomPathBoot.
 */
import React, { useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

import {
  BrandingProvider,
  Dashboard,
  Groups,
  Header,
  RulesManager,
  Sidebar,
  TeacherDashboard,
} from './openpath/public-shell';
import { isAdmin } from './openpath/public-auth';
import { CLASSROOMPATH_BRANDING } from './brand-assets';

import { GroupLibrary } from './components/GroupLibrary';
import { ClassroomsRoute } from './components/ClassroomsRoute';
import { PolicyLibraryButton } from './components/PolicyLibraryButton';
import { OrganizationUsers } from './views/OrganizationUsers';
import { DomainRequestsPage } from './views/DomainRequestsPage';
import { DomainRequestApprovalPage } from './views/DomainRequestApprovalPage';
import { SettingsPage } from './views/SettingsPage';
import {
  getClassroomNavigationOptions,
  getGroupIdFromPathname,
  getPathForClassroom,
  getPathForGroup,
  getPathForTab,
  getTabFromPathname,
  normalizeShellPathname,
  type AppTab,
  type ClassroomDetailTab,
} from './app/classroom-path-shell-routing';
import {
  getShellTitle,
  readSelectedGroupFromHistory,
  type SelectedGroupState,
} from './app/classroom-path-shell-state';
import { useRulesGroup } from './app/use-rules-group';
import { useShellBadges } from './app/use-shell-badges';
import { useSidebarCollapsed } from './app/use-sidebar-collapsed';
import { GroupRulesPlaceholder } from './components/GroupRulesPlaceholder';
import { useClassroomPathT } from './i18n/classroompath-i18n';

type ClassroomPathShellProps = {
  topBanner?: React.ReactNode;
  userRole?: string;
  organizationName?: string;
};

function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

function ClassroomPathShellContent({
  topBanner,
  userRole,
  organizationName,
}: ClassroomPathShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const pathname = normalizeShellPathname(location.pathname);
  const activeTab = getTabFromPathname(pathname);
  const isClassroomsView = activeTab === 'classrooms';
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { collapsed: sidebarCollapsed, toggleCollapsed: toggleSidebarCollapsed } =
    useSidebarCollapsed();
  const rulesGroup = useRulesGroup(
    getGroupIdFromPathname(pathname),
    readSelectedGroupFromHistory(location.state)
  );
  const selectedGroup = rulesGroup.kind === 'ready' ? rulesGroup.group : null;

  const [libraryOpen, setLibraryOpen] = useState(false);
  const admin = isAdmin();
  const t = useClassroomPathT();
  const badges = useShellBadges(admin);

  const canUseLibrary = userRole === 'admin' || userRole === 'teacher';
  const libraryAction = canUseLibrary ? (
    <PolicyLibraryButton onClick={() => setLibraryOpen(true)} />
  ) : undefined;
  const TeacherDashboardWithClassroomNav = TeacherDashboard as React.ComponentType<
    React.ComponentProps<typeof TeacherDashboard> & {
      onNavigateToClassroom?: (classroom: { id: string; name: string }) => void;
    }
  >;
  // Optional props newer than the pinned upstream submodule; older builds ignore them.
  const DashboardWithStatNav = Dashboard as React.ComponentType<
    React.ComponentProps<typeof Dashboard> & {
      onNavigateToGroups?: () => void;
      onNavigateToDomainRequests?: () => void;
    }
  >;
  const SidebarWithBadges = Sidebar as React.ComponentType<
    React.ComponentProps<typeof Sidebar> & { badges?: Partial<Record<string, number>> }
  >;

  const HeaderWithContext = Header as React.ComponentType<
    React.ComponentProps<typeof Header> & { contextLabel?: string }
  >;

  const shellClassName = cx(
    'flex min-h-screen bg-slate-50 font-sans text-slate-900',
    isClassroomsView ? 'xl:h-screen xl:overflow-hidden' : ''
  );

  const contentShellClassName = cx(
    'flex min-h-screen min-w-0 flex-1 flex-col transition-all duration-300',
    sidebarCollapsed ? 'lg:ml-16' : 'lg:ml-64',
    isClassroomsView ? 'xl:h-full xl:min-h-0 xl:overflow-hidden' : ''
  );

  const mainClassName = cx(
    'flex-1 p-6 md:p-8',
    isClassroomsView ? 'overflow-y-auto xl:min-h-0 xl:overflow-hidden' : 'overflow-y-auto'
  );

  const contentWrapperClassName = cx(
    'mx-auto max-w-7xl',
    isClassroomsView ? 'xl:h-full xl:min-h-0' : ''
  );

  const navigateToTab = (tab: AppTab) => {
    setSidebarOpen(false);
    navigate(getPathForTab(tab));
  };

  const openPendingRequests = (requestId?: string) => {
    setSidebarOpen(false);
    navigate(
      requestId
        ? `/domain-requests/approve/${encodeURIComponent(requestId)}`
        : getPathForTab('domains')
    );
  };

  const handleNavigateToRules = (group: SelectedGroupState) => {
    navigate(getPathForGroup(group.id), { state: { selectedGroup: group } });
  };

  const handleBackFromRules = () => {
    navigate(getPathForTab('groups'));
  };

  const showClassroom = (classroomId: string, tab?: ClassroomDetailTab) => {
    navigate(getPathForClassroom(classroomId, tab), getClassroomNavigationOptions(location));
  };

  const handleNavigateToClassroom = (classroom: { id: string; name: string }) => {
    showClassroom(classroom.id);
  };

  const openAppRequest = (classroomId: string) => {
    setSidebarOpen(false);
    showClassroom(classroomId, 'apps');
  };

  const renderDashboard = () =>
    admin ? (
      <DashboardWithStatNav
        onNavigateToRules={handleNavigateToRules}
        onNavigateToClassroom={handleNavigateToClassroom}
        onNavigateToGroups={() => navigateToTab('groups')}
        onNavigateToDomainRequests={() => navigateToTab('domains')}
      />
    ) : (
      <TeacherDashboardWithClassroomNav
        onNavigateToRules={handleNavigateToRules}
        onNavigateToClassroom={handleNavigateToClassroom}
      />
    );

  const renderTeacherFallback = () => (
    <TeacherDashboardWithClassroomNav
      onNavigateToRules={handleNavigateToRules}
      onNavigateToClassroom={handleNavigateToClassroom}
    />
  );

  return (
    <div data-testid="classroompath-shell-root" className={shellClassName}>
      <SidebarWithBadges
        badges={badges}
        activeTab={activeTab}
        setActiveTab={(tab) => navigateToTab(tab as AppTab)}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={toggleSidebarCollapsed}
        allowDomainRequestsForNonAdmins
      />

      {sidebarOpen ? (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      <div data-testid="classroompath-shell-content" className={contentShellClassName}>
        <HeaderWithContext
          contextLabel={organizationName}
          onMenuClick={() => setSidebarOpen((current) => !current)}
          title={getShellTitle({ activeTab, admin, selectedGroup, t })}
          onOpenPendingRequests={openPendingRequests}
          onOpenAppRequest={openAppRequest}
        />

        {topBanner ? (
          <div
            data-testid="classroompath-shell-banner"
            className="border-b border-slate-200 bg-white px-4 py-3 has-[>div:empty]:hidden md:px-8"
          >
            <div className="mx-auto max-w-7xl space-y-2">{topBanner}</div>
          </div>
        ) : null}

        <main data-testid="classroompath-shell-main" className={mainClassName}>
          <div
            data-testid="classroompath-shell-content-wrapper"
            className={contentWrapperClassName}
          >
            <Routes>
              <Route path="/" element={renderDashboard()} />
              <Route path="/dashboard" element={<Navigate replace to="/" />} />
              <Route
                path="/classrooms/:classroomId?"
                element={<ClassroomsRoute admin={admin} userRole={userRole} />}
              />
              <Route
                path="/policies"
                element={
                  <Groups onNavigateToRules={handleNavigateToRules} headerActions={libraryAction} />
                }
              />
              <Route
                path="/policies/:groupId"
                element={
                  selectedGroup ? (
                    <RulesManager
                      key={selectedGroup.id}
                      groupId={selectedGroup.id}
                      groupName={selectedGroup.name}
                      readOnly={selectedGroup.readOnly}
                      onBack={handleBackFromRules}
                    />
                  ) : (
                    <GroupRulesPlaceholder state={rulesGroup} onBack={handleBackFromRules} />
                  )
                }
              />
              <Route path="/rules" element={<Navigate replace to="/policies" />} />
              <Route
                path="/users"
                element={admin ? <OrganizationUsers /> : renderTeacherFallback()}
              />
              <Route
                path="/domain-requests/approve/:requestId"
                element={<DomainRequestApprovalPage />}
              />
              <Route
                path="/domain-requests"
                element={<DomainRequestsPage onNavigateToRules={handleNavigateToRules} />}
              />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate replace to="/" />} />
            </Routes>
          </div>
        </main>
      </div>

      <GroupLibrary
        userRole={userRole}
        isOpen={libraryOpen}
        onClose={() => setLibraryOpen(false)}
      />
    </div>
  );
}

export default function ClassroomPathShell(props: ClassroomPathShellProps) {
  return (
    <BrandingProvider fallback={CLASSROOMPATH_BRANDING}>
      <ClassroomPathShellContent
        topBanner={props.topBanner}
        userRole={props.userRole}
        organizationName={props.organizationName}
      />
    </BrandingProvider>
  );
}

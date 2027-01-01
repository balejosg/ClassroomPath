import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';

const mockIsAdmin = vi.fn();

type GroupRow = { id: string; name: string; displayName: string };
let ownGroups: GroupRow[] = [];
let sharedGroups: GroupRow[] = [];

vi.mock('../lib/dual-trpc-provider', () => {
  const query = (rows: () => GroupRow[]) => (_input: undefined, options: { enabled: boolean }) => ({
    data: options.enabled ? rows() : undefined,
    isSuccess: options.enabled,
    isError: false,
    refetch: vi.fn(),
  });
  return {
    cpTrpcReact: {
      onboarding: {
        status: {
          useQuery: () => ({ data: { billing: null } }),
        },
      },
      classrooms: {
        list: {
          useQuery: () => ({ data: [], refetch: vi.fn() }),
        },
      },
      groups: {
        list: { useQuery: query(() => ownGroups) },
        libraryList: { useQuery: query(() => sharedGroups) },
      },
    },
    cpQueryClient: {
      getQueryCache: () => ({ subscribe: () => () => {} }),
    },
  };
});

vi.mock('../openpath/public-shell', () => ({
  BrandingProvider: ({
    children,
    fallback,
  }: {
    children: React.ReactNode;
    fallback: { name: string; logoUrl: string };
  }) => (
    <div data-testid="branding" data-name={fallback.name} data-logo={fallback.logoUrl}>
      {children}
    </div>
  ),
  Sidebar: ({
    setActiveTab,
    badges,
    isOpen,
    onClose,
  }: {
    badges?: Record<string, number>;
    activeTab: string;
    isOpen: boolean;
    onClose?: () => void;
    setActiveTab: (tab: string) => void;
  }) => (
    <nav data-badges={JSON.stringify(badges)} data-open={String(isOpen)}>
      <button onClick={onClose}>Cerrar desde el menú</button>
      <button onClick={() => setActiveTab('users')}>Users and Roles</button>
      <button onClick={() => setActiveTab('classrooms')}>Classrooms</button>
      <button onClick={() => setActiveTab('groups')}>Políticas</button>
      <button onClick={() => setActiveTab('domains')}>Domain Requests</button>
      <button onClick={() => setActiveTab('settings')}>Settings</button>
      <button onClick={() => setActiveTab('unknown')}>Tab inválida</button>
    </nav>
  ),
  Header: ({
    title,
    contextLabel,
    onMenuClick,
    onOpenPendingRequests,
    onOpenAppRequest,
  }: {
    title: string;
    contextLabel?: string;
    onMenuClick: () => void;
    onOpenPendingRequests?: (requestId?: string) => void;
    onOpenAppRequest?: (classroomId: string) => void;
  }) => (
    <header>
      <button onClick={onMenuClick}>Abrir menú</button>
      <h1>{title}</h1>
      <p data-testid="header-context">{contextLabel}</p>
      <button onClick={() => onOpenPendingRequests?.('req 7')}>Bell request</button>
      <button onClick={() => onOpenPendingRequests?.()}>Bell view all</button>
      <button onClick={() => onOpenAppRequest?.('classroom-9')}>Bell app request</button>
    </header>
  ),
  Dashboard: ({
    onNavigateToClassroom,
    onNavigateToDomainRequests,
  }: {
    onNavigateToDomainRequests?: (options?: { scope?: string }) => void;
    onNavigateToClassroom?: (
      classroom: { id: string; name: string },
      tab?: 'machines' | 'apps'
    ) => void;
  }) => (
    <div>
      <div>Dashboard View</div>
      <button onClick={() => onNavigateToClassroom?.({ id: 'classroom-1', name: 'Informática 3' })}>
        Dashboard a aula
      </button>
      <button
        onClick={() =>
          onNavigateToClassroom?.({ id: 'classroom-1', name: 'Informática 3' }, 'machines')
        }
      >
        Dashboard a aula máquinas
      </button>
      <button
        onClick={() =>
          onNavigateToClassroom?.({ id: 'classroom-1', name: 'Informática 3' }, 'apps')
        }
      >
        Dashboard a aula apps
      </button>
      <button onClick={() => onNavigateToDomainRequests?.()}>Solicitudes normales</button>
      <button onClick={() => onNavigateToDomainRequests?.({ scope: 'all' })}>
        Solicitudes todas
      </button>
    </div>
  ),
  TeacherDashboard: ({
    onNavigateToRules,
    onNavigateToClassroom,
  }: {
    onNavigateToRules: (group: { id: string; name: string; readOnly?: boolean }) => void;
    onNavigateToClassroom?: (classroom: { id: string; name: string }) => void;
  }) => (
    <div>
      <div>Teacher Dashboard View</div>
      <button onClick={() => onNavigateToRules({ id: 'grp-2', name: 'Grupo Docente' })}>
        Teacher a reglas
      </button>
      <button onClick={() => onNavigateToClassroom?.({ id: 'classroom-2', name: 'Laboratorio B' })}>
        Teacher a aula
      </button>
    </div>
  ),
  Classrooms: ({
    canDeleteClassroom,
    openClassroomId,
    onOpenClassroom,
    onCloseDetail,
    initialSelectedClassroomId,
    onInitialSelectedClassroomIdConsumed,
    initialDetailTab,
    renderWindowsInstallAction,
    renderEnrollmentPinPanel,
  }: {
    canDeleteClassroom?: boolean;
    openClassroomId?: string | null;
    onOpenClassroom?: (classroomId: string) => void;
    onCloseDetail?: () => void;
    initialSelectedClassroomId?: string | null;
    onInitialSelectedClassroomIdConsumed?: () => void;
    initialDetailTab?: { tab: string } | null;
    renderWindowsInstallAction?: (classroomId: string) => React.ReactNode;
    renderEnrollmentPinPanel?: (classroomId: string, variant: 'bar' | 'modal') => React.ReactNode;
  }) => (
    <div>
      <div>Classrooms View</div>
      <div>Open classroom: {openClassroomId ?? 'none'}</div>
      <button onClick={() => onOpenClassroom?.('classroom-4')}>Abrir aula de la lista</button>
      <button onClick={onCloseDetail}>Volver a la lista</button>
      <div>Can delete classrooms: {String(canDeleteClassroom)}</div>
      <div>Initial classroom: {initialSelectedClassroomId ?? 'none'}</div>
      <div>Initial detail tab: {initialDetailTab?.tab ?? 'none'}</div>
      {renderWindowsInstallAction?.('classroom-selected')}
      {renderEnrollmentPinPanel?.('classroom-selected', 'bar')}
      <button onClick={() => onInitialSelectedClassroomIdConsumed?.()}>
        Consumir selección inicial
      </button>
    </div>
  ),
  Groups: ({
    onNavigateToRules,
    headerActions,
  }: {
    onNavigateToRules: (group: { id: string; name: string; readOnly?: boolean }) => void;
    headerActions?: React.ReactNode;
  }) => (
    <div>
      <div>Groups View</div>
      {headerActions}
      <button onClick={() => onNavigateToRules({ id: 'grp-3', name: 'Grupo de Ciencias' })}>
        Ir a reglas del grupo
      </button>
    </div>
  ),
  Settings: () => <div>Settings View</div>,
  DomainRequests: ({
    onNavigateToRules,
    initialScope,
  }: {
    onNavigateToRules?: (group: { id: string; name: string; readOnly?: boolean }) => void;
    initialScope?: 'all';
  }) => (
    <div>
      <div>Domain Requests View</div>
      <div>Domain Requests scope: {initialScope ?? 'normal'}</div>
      <button onClick={() => onNavigateToRules?.({ id: 'grp-4', name: 'Grupo del historial' })}>
        Historial a reglas
      </button>
    </div>
  ),
  RulesManager: ({
    groupName,
    readOnly,
    onBack,
  }: {
    groupId: string;
    groupName: string;
    readOnly?: boolean;
    onBack: () => void;
  }) => (
    <div>
      <div>Rules Manager View</div>
      <div>Rules Manager for {groupName}</div>
      <div>Read only: {String(readOnly === true)}</div>
      <button onClick={onBack}>Volver al grupo</button>
    </div>
  ),
}));

vi.mock('../app/use-shell-badges', () => ({
  useShellBadges: (admin: boolean) => (admin ? { domains: 2, users: 1 } : { domains: 0, users: 0 }),
}));

vi.mock('../openpath/public-auth', () => ({
  isAdmin: () => mockIsAdmin(),
}));

vi.mock('../views/OrganizationUsers', () => ({
  OrganizationUsers: () => <div>Organization Users View</div>,
}));

vi.mock('../views/DomainRequestApprovalPage', () => ({
  DomainRequestApprovalPage: () => <div>Focused Approval View</div>,
}));

vi.mock('../views/SettingsPage', () => ({
  SettingsPage: () => <div>Settings View</div>,
}));

vi.mock('../components/GroupLibrary', () => ({
  GroupLibrary: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div>Library dialog</div> : null),
}));

vi.mock('../components/WindowsOfflineInstallerAction', () => ({
  default: ({ classroomId }: { classroomId: string }) => (
    <span data-testid="windows-install-action">Installer {classroomId}</span>
  ),
}));

vi.mock('../components/EnrollmentPinPanel', () => ({
  default: ({ classroomId, variant }: { classroomId: string; variant?: string }) => (
    <span data-testid="enrollment-pin-panel-shell">
      PIN {classroomId} {variant}
    </span>
  ),
}));

import ClassroomPathShell from '../ClassroomPathShell';

function renderShell(props?: React.ComponentProps<typeof ClassroomPathShell>) {
  return render(
    <BrowserRouter>
      <ClassroomPathShell {...props} />
    </BrowserRouter>
  );
}

describe('ClassroomPathShell', () => {
  beforeEach(() => {
    mockIsAdmin.mockReset();
    mockIsAdmin.mockReturnValue(true);
    ownGroups = [];
    sharedGroups = [];
    window.history.pushState({}, '', '/users');
  });

  it('falls back to the ClassroomPath brand when the server configures none', () => {
    renderShell();

    expect(screen.getByTestId('branding')).toHaveAttribute('data-name', 'ClassroomPath');
    expect(screen.getByTestId('branding')).toHaveAttribute(
      'data-logo',
      '/brand/classroompath-logo-mark.svg'
    );
  });

  it('renders the ClassroomPath users view for admins on the users route', () => {
    renderShell();

    expect(screen.getByRole('heading', { name: 'User administration' })).toBeInTheDocument();
    expect(screen.getByText('Organization Users View')).toBeInTheDocument();
  });

  it('tells the header which organization the user is working in', () => {
    renderShell({ organizationName: 'North School' });

    expect(screen.getByTestId('header-context')).toHaveTextContent('North School');
  });

  it('renders a top banner between the header and main content', () => {
    renderShell({ topBanner: <div>Billing alert</div> });

    expect(screen.getByTestId('classroompath-shell-banner')).toHaveTextContent('Billing alert');
    expect(screen.getByTestId('classroompath-shell-main')).toBeInTheDocument();
  });

  it('stacks banners and collapses the banner chrome while they render nothing', () => {
    renderShell({ topBanner: <div>Billing alert</div> });

    const banner = screen.getByTestId('classroompath-shell-banner');
    expect(banner).toHaveClass('has-[>div:empty]:hidden');
    expect(banner.firstElementChild).toHaveClass('space-y-2');
  });

  it('contains the classrooms route in the viewport only from xl', () => {
    window.history.pushState({}, '', '/classrooms');

    renderShell();

    expect(screen.getByTestId('classroompath-shell-root')).toHaveClass(
      'xl:h-screen',
      'xl:overflow-hidden'
    );
    expect(screen.getByTestId('classroompath-shell-content')).toHaveClass(
      'xl:h-full',
      'xl:min-h-0',
      'xl:overflow-hidden'
    );
    expect(screen.getByTestId('classroompath-shell-main')).toHaveClass(
      'overflow-y-auto',
      'xl:min-h-0',
      'xl:overflow-hidden'
    );
    expect(screen.getByTestId('classroompath-shell-content-wrapper')).toHaveClass(
      'xl:h-full',
      'xl:min-h-0'
    );
  });

  it('passes the selected classroom id to the Windows action through the public callback for admins', () => {
    window.history.pushState({}, '', '/classrooms');

    renderShell({ userRole: 'admin' });

    expect(screen.getByTestId('windows-install-action')).toHaveTextContent(
      'Installer classroom-selected'
    );
    expect(screen.getByTestId('enrollment-pin-panel-shell')).toHaveTextContent(
      'PIN classroom-selected bar'
    );
  });

  it('hides the Windows installer action and PIN panel for teachers', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/classrooms');

    renderShell({ userRole: 'teacher' });

    expect(screen.queryByTestId('windows-install-action')).not.toBeInTheDocument();
    expect(screen.queryByTestId('enrollment-pin-panel-shell')).not.toBeInTheDocument();
  });

  it('keeps non-classrooms routes outside desktop viewport containment', () => {
    window.history.pushState({}, '', '/users');

    renderShell();

    expect(screen.getByTestId('classroompath-shell-root')).not.toHaveClass(
      'xl:h-screen',
      'xl:overflow-hidden'
    );
    expect(screen.getByTestId('classroompath-shell-content')).not.toHaveClass(
      'xl:h-full',
      'xl:min-h-0',
      'xl:overflow-hidden'
    );
    expect(screen.getByTestId('classroompath-shell-main')).toHaveClass('overflow-y-auto');
    expect(screen.getByTestId('classroompath-shell-main')).not.toHaveClass(
      'xl:min-h-0',
      'xl:overflow-hidden'
    );
    expect(screen.getByTestId('classroompath-shell-content-wrapper')).not.toHaveClass(
      'xl:h-full',
      'xl:min-h-0'
    );
  });

  it('updates the active route and title when navigating through the sidebar', () => {
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText('Settings View')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings');
  });

  it('reacts to browser history changes and renders admin canonical routes', async () => {
    window.history.pushState({}, '', '/policies');

    renderShell();

    expect(screen.getByRole('heading', { name: 'Groups' })).toBeInTheDocument();
    expect(screen.getByText('Groups View')).toBeInTheDocument();

    window.history.pushState({}, '', '/classrooms');
    fireEvent.popState(window);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Classroom management' })).toBeInTheDocument();
    });
    expect(screen.getByText('Classrooms View')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Domain Requests' }));

    expect(screen.getByRole('heading', { name: 'Unblock requests' })).toBeInTheDocument();
    expect(screen.getByText('Domain Requests View')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/domain-requests');
  });

  it('lets teachers and admins open the classroom delete dialog, not other roles', () => {
    window.history.pushState({}, '', '/classrooms');

    const teacherRender = renderShell({ userRole: 'teacher' });
    expect(screen.getByText('Can delete classrooms: true')).toBeInTheDocument();
    teacherRender.unmount();

    const adminRender = renderShell({ userRole: 'admin' });
    expect(screen.getByText('Can delete classrooms: true')).toBeInTheDocument();
    adminRender.unmount();

    renderShell({ userRole: 'member' });
    expect(screen.getByText('Can delete classrooms: false')).toBeInTheDocument();
  });

  it('opens the drawer below lg and closes it from the overlay or the sidebar', () => {
    renderShell();
    const sidebar = screen.getByRole('navigation');
    const menuButton = screen.getByRole('button', { name: 'Abrir menú' });
    expect(sidebar).toHaveAttribute('data-open', 'false');

    fireEvent.click(menuButton);
    expect(sidebar).toHaveAttribute('data-open', 'true');
    const overlay = document.querySelector('.fixed.inset-0.z-30');
    expect(overlay).toHaveClass('lg:hidden');

    fireEvent.click(overlay as Element);
    expect(sidebar).toHaveAttribute('data-open', 'false');
    expect(document.querySelector('.fixed.inset-0.z-30')).toBeNull();

    fireEvent.click(menuButton);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar desde el menú' }));
    expect(sidebar).toHaveAttribute('data-open', 'false');
    expect(document.querySelector('.fixed.inset-0.z-30')).toBeNull();
  });

  it('leaves the sidebar column from lg and lets the content shrink', () => {
    renderShell();

    expect(screen.getByTestId('classroompath-shell-content')).toHaveClass('min-w-0', 'lg:ml-64');
  });

  it('navigates to rules for a selected group and can return to the groups view', () => {
    window.history.pushState({}, '', '/policies');

    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Ir a reglas del grupo' }));

    expect(screen.getByRole('heading', { name: 'Rules: Grupo de Ciencias' })).toBeInTheDocument();
    expect(screen.getByText('Rules Manager for Grupo de Ciencias')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/policies/grp-3');

    fireEvent.click(screen.getByRole('button', { name: 'Volver al grupo' }));

    expect(screen.getByRole('heading', { name: 'Groups' })).toBeInTheDocument();
    expect(screen.getByText('Groups View')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/policies');
  });

  it('navigates to classrooms for a selected classroom from the dashboard', () => {
    window.history.pushState({}, '', '/');

    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard a aula' }));

    expect(screen.getByRole('heading', { name: 'Classroom management' })).toBeInTheDocument();
    expect(screen.getByText('Classrooms View')).toBeInTheDocument();
    expect(screen.getByText('Open classroom: classroom-1')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/classrooms/classroom-1');

    fireEvent.click(screen.getByRole('button', { name: 'Users and Roles' }));
    fireEvent.click(screen.getByRole('button', { name: 'Classrooms' }));

    expect(screen.getByText('Open classroom: none')).toBeInTheDocument();
  });

  it('shows the list when the sidebar entry is pressed on a classroom', () => {
    window.history.pushState({}, '', '/classrooms/classroom-7');
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Classrooms' }));

    expect(window.location.pathname).toBe('/classrooms');
    expect(screen.getByText('Open classroom: none')).toBeInTheDocument();
  });

  it('replaces a classroom opened from the dashboard with the list on the back bar', async () => {
    window.history.pushState({}, '', '/');
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard a aula' }));

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la lista' }));

    expect(window.location.pathname).toBe('/classrooms');
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });

  it('goes back to the list entry from a classroom that the bell switched', async () => {
    window.history.pushState({}, '', '/users');
    window.history.pushState({}, '', '/classrooms');
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir aula de la lista' }));
    const entries = window.history.length;

    fireEvent.click(screen.getByRole('button', { name: 'Bell app request' }));
    expect(screen.getByText('Open classroom: classroom-9')).toBeInTheDocument();
    expect(window.history.length).toBe(entries);

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la lista' }));
    expect(await screen.findByText('Open classroom: none')).toBeInTheDocument();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/users'));
  });

  it('opens the Applications tab again for a second request of the same classroom', () => {
    window.history.pushState({}, '', '/');
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Bell app request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Consumir selección inicial' }));
    expect(screen.getByText('Initial detail tab: none')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Bell app request' }));

    expect(screen.getByText('Initial classroom: classroom-9')).toBeInTheDocument();
    expect(screen.getByText('Initial detail tab: apps')).toBeInTheDocument();
  });

  it('falls back to the dashboard when an unknown tab is requested', () => {
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Tab inválida' }));

    expect(screen.getByRole('heading', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByText('Dashboard View')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('falls back to the teacher dashboard when a non-admin reaches the users tab', () => {
    mockIsAdmin.mockReturnValue(false);

    renderShell();

    expect(screen.getByRole('heading', { name: 'My dashboard' })).toBeInTheDocument();
    expect(screen.getByText('Teacher Dashboard View')).toBeInTheDocument();
  });

  it('navigates to classrooms for a selected classroom from the teacher dashboard', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/');

    renderShell({ userRole: 'teacher' });

    fireEvent.click(screen.getByRole('button', { name: 'Teacher a aula' }));

    expect(screen.getByRole('heading', { name: 'Classrooms' })).toBeInTheDocument();
    expect(screen.getByText('Classrooms View')).toBeInTheDocument();
    expect(screen.getByText('Open classroom: classroom-2')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/classrooms/classroom-2');
  });

  it('renders domain requests when a non-admin teacher reaches the domains tab', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/domain-requests');

    renderShell();

    expect(screen.getByRole('heading', { name: 'Unblock requests' })).toBeInTheDocument();
    expect(screen.getByText('Domain Requests View')).toBeInTheDocument();
  });

  it("opens a group's rules from the request history", () => {
    window.history.pushState({}, '', '/domain-requests');

    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Historial a reglas' }));

    expect(window.location.pathname).toBe('/policies/grp-4');
    expect(screen.getByText('Rules Manager for Grupo del historial')).toBeInTheDocument();
  });

  it('renders the focused notification approval route before the general requests page', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/domain-requests/approve/req_123');

    renderShell();

    expect(screen.getByRole('heading', { name: 'Unblock requests' })).toBeInTheDocument();
    expect(screen.getByText('Focused Approval View')).toBeInTheDocument();
    expect(screen.queryByText('Domain Requests View')).not.toBeInTheDocument();
  });

  it('opens the focused approval page for a request picked from the header bell', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/');

    renderShell({ userRole: 'teacher' });
    fireEvent.click(screen.getByRole('button', { name: 'Bell request' }));

    expect(window.location.pathname).toBe('/domain-requests/approve/req%207');
    expect(screen.getByText('Focused Approval View')).toBeInTheDocument();
  });

  it("opens the classroom's Applications tab for an app request picked from the header bell", () => {
    window.history.pushState({}, '', '/');

    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Bell app request' }));

    expect(window.location.pathname).toBe('/classrooms/classroom-9');
    expect(window.location.search).toBe('?tab=apps');
    expect(screen.getByText('Initial classroom: classroom-9')).toBeInTheDocument();
    expect(screen.getByText('Initial detail tab: apps')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Consumir selección inicial' }));

    expect(screen.getByText('Initial classroom: none')).toBeInTheDocument();
    expect(screen.getByText('Initial detail tab: none')).toBeInTheDocument();
  });

  it('clears a stale requested tab when navigating to a classroom from the dashboard', async () => {
    window.history.pushState({}, '', '/');

    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Bell app request' }));
    expect(screen.getByText('Initial detail tab: apps')).toBeInTheDocument();

    window.history.pushState({}, '', '/');
    fireEvent.popState(window);
    await waitFor(() => {
      expect(screen.getByText('Dashboard View')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard a aula' }));

    expect(window.location.pathname).toBe('/classrooms/classroom-1');
    expect(screen.getByText('Open classroom: classroom-1')).toBeInTheDocument();
    expect(screen.getByText('Initial detail tab: none')).toBeInTheDocument();
  });

  it('opens a shared classroom link on the requested tab', () => {
    window.history.pushState({}, '', '/classrooms/classroom-7?tab=schedule');

    renderShell({ userRole: 'teacher' });

    expect(screen.getByText('Initial classroom: classroom-7')).toBeInTheDocument();
    expect(screen.getByText('Initial detail tab: schedule')).toBeInTheDocument();
  });

  it('selects the classroom again when Back returns to it from another section', async () => {
    window.history.pushState({}, '', '/classrooms/classroom-7?tab=machines');
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Consumir selección inicial' }));
    expect(screen.getByText('Initial classroom: none')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Users and Roles' }));
    expect(screen.getByText('Organization Users View')).toBeInTheDocument();
    window.history.back();

    expect(await screen.findByText('Initial classroom: classroom-7')).toBeInTheDocument();
    expect(screen.getByText('Initial detail tab: machines')).toBeInTheDocument();
  });

  it('opens a shared group link as editable for the groups the user manages', () => {
    ownGroups = [{ id: 'grp-5', name: 'mates', displayName: 'Matemáticas' }];
    window.history.pushState({}, '', '/policies/grp-5');

    renderShell({ userRole: 'teacher' });

    expect(screen.getByRole('heading', { name: 'Rules: Matemáticas' })).toBeInTheDocument();
    expect(screen.getByText('Read only: false')).toBeInTheDocument();
  });

  it('opens a shared group link read only for a group from the library', () => {
    sharedGroups = [{ id: 'grp-6', name: 'fisica', displayName: 'Física' }];
    window.history.pushState({}, '', '/policies/grp-6');

    renderShell({ userRole: 'teacher' });

    expect(screen.getByText('Rules Manager for Física')).toBeInTheDocument();
    expect(screen.getByText('Read only: true')).toBeInTheDocument();
  });

  it('explains a group link the user cannot open and leads back to the groups', () => {
    window.history.pushState({}, '', '/policies/grp-unknown');

    renderShell({ userRole: 'teacher' });
    expect(screen.getByRole('alert')).toHaveTextContent('This group is not available');

    fireEvent.click(screen.getByRole('button', { name: 'Back to groups' }));
    expect(screen.getByText('Groups View')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/policies');
  });

  it('sends the old rules path to the groups list', () => {
    window.history.pushState({}, '', '/rules');

    renderShell();

    expect(screen.getByText('Groups View')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/policies');
  });

  it('opens the request list from the header bell "view all"', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/');

    renderShell({ userRole: 'teacher' });
    fireEvent.click(screen.getByRole('button', { name: 'Bell view all' }));

    expect(window.location.pathname).toBe('/domain-requests');
    expect(screen.getByText('Domain Requests View')).toBeInTheDocument();
  });

  it('shows a single templates action on Políticas and opens the dialog for admins', () => {
    mockIsAdmin.mockReturnValue(true);
    window.history.pushState({}, '', '/policies');

    renderShell({ userRole: 'admin' });

    const button = screen.getByRole('button', { name: /global templates/i });
    expect(button).toHaveTextContent('Global templates');

    fireEvent.click(button);
    expect(screen.getByText('Library dialog')).toBeInTheDocument();
  });

  it('hides the policy-library action for students', () => {
    mockIsAdmin.mockReturnValue(false);
    window.history.pushState({}, '', '/policies');

    renderShell({ userRole: 'student' });

    expect(screen.queryByRole('button', { name: /global templates/i })).toBeNull();
  });

  it('wires the sidebar pending badges', () => {
    window.history.pushState({}, '', '/');
    renderShell();

    expect(screen.getByRole('navigation')).toHaveAttribute(
      'data-badges',
      '{"domains":2,"users":1}'
    );
  });

  it('opens a classroom from the dashboard with machines, apps or no tab', async () => {
    window.history.pushState({}, '', '/');
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard a aula máquinas' }));
    expect(window.location.pathname).toBe('/classrooms/classroom-1');
    expect(window.location.search).toBe('?tab=machines');
    expect(screen.getByText('Initial detail tab: machines')).toBeInTheDocument();

    window.history.pushState({}, '', '/');
    fireEvent.popState(window);
    await waitFor(() => expect(screen.getByText('Dashboard View')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard a aula apps' }));
    expect(window.location.pathname).toBe('/classrooms/classroom-1');
    expect(window.location.search).toBe('?tab=apps');
    expect(screen.getByText('Initial detail tab: apps')).toBeInTheDocument();

    window.history.pushState({}, '', '/');
    fireEvent.popState(window);
    await waitFor(() => expect(screen.getByText('Dashboard View')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard a aula' }));
    expect(window.location.pathname).toBe('/classrooms/classroom-1');
    expect(window.location.search).toBe('');
    expect(screen.getByText('Initial detail tab: none')).toBeInTheDocument();
  });

  it('opens Requests on all groups from the dashboard only with the exact scope', async () => {
    window.history.pushState({}, '', '/');
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Solicitudes todas' }));
    expect(window.location.pathname).toBe('/domain-requests');
    expect(window.location.search).toBe('?scope=all');
    expect(screen.getByText('Domain Requests scope: all')).toBeInTheDocument();

    window.history.pushState({}, '', '/');
    fireEvent.popState(window);
    await waitFor(() => expect(screen.getByText('Dashboard View')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Solicitudes normales' }));
    expect(window.location.pathname).toBe('/domain-requests');
    expect(window.location.search).toBe('');
    expect(screen.getByText('Domain Requests scope: normal')).toBeInTheDocument();
  });

  it('ignores a scope other than all and forgets it when the search goes away', () => {
    window.history.pushState({}, '', '/domain-requests?scope=all');
    renderShell();
    expect(screen.getByText('Domain Requests scope: all')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Domain Requests' }));
    expect(window.location.pathname).toBe('/domain-requests');
    expect(window.location.search).toBe('');
    expect(screen.getByText('Domain Requests scope: normal')).toBeInTheDocument();

    window.history.pushState({}, '', '/domain-requests?scope=otro');
    fireEvent.popState(window);
    expect(screen.getByText('Domain Requests scope: normal')).toBeInTheDocument();
  });
});

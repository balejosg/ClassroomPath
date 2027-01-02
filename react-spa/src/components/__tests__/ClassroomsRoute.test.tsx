import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type Location,
} from 'react-router-dom';

import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { ClassroomsRoute } from '../ClassroomsRoute';
import { setClassroomPathTestLocale } from '../../test/locale';

const routeMocks = vi.hoisted(() => ({
  listData: undefined as Array<{ id: string }> | undefined,
  billingLimit: null as number | null,
  refetch: vi.fn(),
}));

vi.mock('../../lib/hooks', () => ({
  useOnboardingStatus: () => ({
    data: {
      billing:
        routeMocks.billingLimit === null ? null : { classroomLimit: routeMocks.billingLimit },
    },
  }),
}));

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    classrooms: {
      list: {
        useQuery: () => ({
          data: routeMocks.listData,
          refetch: routeMocks.refetch,
        }),
      },
    },
  },
  cpQueryClient: {
    getQueryCache: () => ({ subscribe: () => () => {} }),
  },
}));

type ViewProps = {
  openClassroomId?: string | null;
  initialSelectedClassroomId?: string | null;
  initialDetailTab?: { tab: string } | null;
  onInitialSelectedClassroomIdConsumed?: () => void;
  onOpenClassroom?: (classroomId: string) => void;
  onCloseDetail?: () => void;
  onSelectedClassroomChange?: unknown;
  canDeleteClassroom?: boolean;
  renderEnrollmentPinPanel?: unknown;
};
const viewProps: ViewProps[] = [];
const latest = () => viewProps[viewProps.length - 1];
const LOADED_CLASSROOMS = ['room-1', 'room-2', 'room 1'];

vi.mock('../../openpath/public-shell', () => ({
  Classrooms: (props: ViewProps) => {
    viewProps.push(props);
    // Like the view, which asks to close a classroom that is not in its list.
    const { openClassroomId, onCloseDetail } = props;
    const missing = !!openClassroomId && !LOADED_CLASSROOMS.includes(openClassroomId);
    useEffect(() => {
      if (missing) onCloseDetail?.();
    }, [missing]);
    return null;
  },
}));
vi.mock('../EnrollmentPinPanel', () => ({ default: () => null }));
vi.mock('../WindowsOfflineInstallerAction', () => ({ default: () => null }));

let location: Location;

function Browser({ linkTo }: { linkTo?: string }) {
  location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => void navigate(-1)}>Back</button>
      <button onClick={() => void navigate(1)}>Forward</button>
      {linkTo ? <button onClick={() => void navigate(linkTo)}>Link</button> : null}
    </>
  );
}

/** Starts on the last of `entries`, so that Back has somewhere to go. */
function renderRoute(
  entries: string[],
  linkTo?: string,
  options: { admin?: boolean; userRole?: string; paidPlansOpen?: boolean } = {}
) {
  render(
    <MemoryRouter initialEntries={entries}>
      <Browser linkTo={linkTo} />
      <Routes>
        <Route
          path="/classrooms/:classroomId?"
          element={
            <ClassroomsRoute
              admin={options.admin ?? false}
              userRole={options.userRole}
              paidPlansOpen={options.paidPlansOpen}
            />
          }
        />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>
  );
}

const url = () => `${location.pathname}${location.search}`;
const press = (name: 'Back' | 'Forward' | 'Link') =>
  fireEvent.click(screen.getByRole('button', { name }));
const openClassroom = (id: string) => act(() => latest().onOpenClassroom?.(id));
const closeDetail = () => act(() => latest().onCloseDetail?.());

describe('ClassroomsRoute', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
    viewProps.length = 0;
    routeMocks.listData = [];
    routeMocks.billingLimit = null;
    routeMocks.refetch.mockClear();
  });

  it('takes the open classroom from the path, and null for the list', () => {
    renderRoute(['/classrooms'], '/classrooms/room%201');

    expect(latest().openClassroomId).toBeNull();
    press('Link');
    expect(latest().openClassroomId).toBe('room 1');
    // The view also reports its automatic selection, which must not reach the URL.
    expect(latest().onSelectedClassroomChange).toBeUndefined();
  });

  it('adds one entry from the list, keeps it between classrooms and goes back through it', () => {
    renderRoute(['/', '/classrooms']);

    openClassroom('room-1');
    expect(url()).toBe('/classrooms/room-1');
    openClassroom('room-2');
    expect(latest().openClassroomId).toBe('room-2');

    closeDetail();
    expect(url()).toBe('/classrooms');
    press('Back');
    expect(url()).toBe('/');
    press('Forward');
    press('Forward');
    expect(url()).toBe('/classrooms/room-2');
  });

  it('replaces a direct link with the list when its classroom is closed', () => {
    renderRoute(['/', '/classrooms/room-1']);

    closeDetail();

    expect(url()).toBe('/classrooms');
    expect(latest().openClassroomId).toBeNull();
    press('Back');
    expect(url()).toBe('/');
  });

  it('ends an unknown classroom id in the list', () => {
    renderRoute(['/', '/classrooms/gone?tab=apps']);

    expect(url()).toBe('/classrooms');
    press('Back');
    expect(url()).toBe('/');
  });

  it('hands over each tab link once, also when the same link is opened again', () => {
    const link = '/classrooms/room-1?tab=apps';
    renderRoute([link], link);

    expect(latest()).toMatchObject({
      openClassroomId: 'room-1',
      initialSelectedClassroomId: 'room-1',
      initialDetailTab: { tab: 'apps' },
    });
    const firstRequest = latest().initialDetailTab;

    act(() => latest().onInitialSelectedClassroomIdConsumed?.());
    expect(latest()).toMatchObject({
      openClassroomId: 'room-1',
      initialSelectedClassroomId: null,
      initialDetailTab: null,
    });

    press('Link');
    expect(latest()).toMatchObject({
      initialSelectedClassroomId: 'room-1',
      initialDetailTab: { tab: 'apps' },
    });
    expect(latest().initialDetailTab).not.toBe(firstRequest);
  });

  it('asks for the tab again when Forward returns to a tab link', () => {
    renderRoute(['/classrooms'], '/classrooms/room-1?tab=apps');

    press('Link');
    act(() => latest().onInitialSelectedClassroomIdConsumed?.());
    press('Back');
    press('Forward');

    expect(latest()).toMatchObject({
      initialSelectedClassroomId: 'room-1',
      initialDetailTab: { tab: 'apps' },
    });
  });

  it('replaces a path whose classroom id cannot be read with the list', () => {
    renderRoute(['/', '/classrooms/%E0%A4%A']);

    expect(url()).toBe('/classrooms');
    press('Back');
    expect(url()).toBe('/');
  });

  it('asks the view for nothing on a link without a known tab', () => {
    renderRoute(['/classrooms/room-1?tab=nope']);

    expect(latest()).toMatchObject({
      openClassroomId: 'room-1',
      initialSelectedClassroomId: null,
      initialDetailTab: null,
      canDeleteClassroom: false,
    });
    expect(latest().renderEnrollmentPinPanel).toBeUndefined();
  });

  it('lets teachers open the delete dialog', () => {
    render(
      <MemoryRouter initialEntries={['/classrooms']}>
        <ClassroomsRoute admin={false} userRole="teacher" />
      </MemoryRouter>
    );

    expect(latest().canDeleteClassroom).toBe(true);
  });

  it('shows the closed limit notice with the contact link and visible email to administrators', () => {
    routeMocks.billingLimit = 1;
    routeMocks.listData = [{ id: 'room-1' }];

    renderRoute(['/classrooms'], undefined, {
      admin: true,
      userRole: 'admin',
      paidPlansOpen: false,
    });

    const notice = screen.getByTestId('classroom-limit-notice');
    expect(notice).toHaveTextContent(
      'Tu plan incluye 1 aula y ya la estás usando. De momento no se puede ampliar en línea. Escríbenos hola@classroompath.eu si necesitas más.'
    );
    expect(screen.getByRole('link', { name: 'Escríbenos' })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.queryByRole('link', { name: 'Configuración' })).not.toBeInTheDocument();
  });

  it('shows the subscription link to administrators by default when the limit is reached', () => {
    routeMocks.billingLimit = 1;
    routeMocks.listData = [{ id: 'room-1' }];

    renderRoute(['/classrooms'], undefined, { admin: true, userRole: 'admin' });

    const notice = screen.getByTestId('classroom-limit-notice');
    expect(notice).toHaveTextContent(
      'Tu plan incluye 1 aula y ya la estás usando. Para añadir más, amplíalo en Configuración.'
    );
    expect(screen.getByRole('link', { name: 'Configuración' })).toHaveAttribute(
      'href',
      '/settings'
    );
  });

  it('tells teachers to ask the school administrator when the limit is reached', () => {
    routeMocks.billingLimit = 3;
    routeMocks.listData = [{ id: 'room-1' }, { id: 'room-2' }, { id: 'room-3' }];

    renderRoute(['/classrooms'], undefined, { admin: false, userRole: 'teacher' });

    expect(screen.getByTestId('classroom-limit-notice')).toHaveTextContent(
      'Tu plan incluye 3 aulas y ya las usas todas. Para añadir más, pide a quien administra tu centro que lo amplíe.'
    );
    expect(screen.queryByRole('link', { name: 'Configuración' })).not.toBeInTheDocument();
  });

  it('uses singular and plural limit notices in English', () => {
    setClassroomPathTestLocale('en');
    routeMocks.billingLimit = 1;
    routeMocks.listData = [{ id: 'room-1' }];

    renderRoute(['/classrooms'], undefined, { admin: true, userRole: 'admin' });
    expect(screen.getByTestId('classroom-limit-notice')).toHaveTextContent(
      'Your plan includes 1 classroom and you are already using it. To add more, expand it in Settings.'
    );

    routeMocks.billingLimit = 3;
    routeMocks.listData = [{ id: 'room-1' }, { id: 'room-2' }, { id: 'room-3' }];
    renderRoute(['/classrooms'], undefined, { admin: true, userRole: 'admin' });
    expect(screen.getAllByTestId('classroom-limit-notice')[1]).toHaveTextContent(
      'Your plan includes 3 classrooms and you are already using all of them. To add more, expand it in Settings.'
    );
  });

  it('hides the limit notice while there are classrooms left', () => {
    routeMocks.billingLimit = 3;
    routeMocks.listData = [{ id: 'room-1' }];

    renderRoute(['/classrooms'], undefined, { admin: true, userRole: 'admin' });

    expect(screen.queryByTestId('classroom-limit-notice')).not.toBeInTheDocument();
  });
});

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

import { ClassroomsRoute } from '../ClassroomsRoute';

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
function renderRoute(entries: string[], linkTo?: string) {
  render(
    <MemoryRouter initialEntries={entries}>
      <Browser linkTo={linkTo} />
      <Routes>
        <Route path="/classrooms/:classroomId?" element={<ClassroomsRoute admin={false} />} />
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
    viewProps.length = 0;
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
});

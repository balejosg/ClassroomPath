import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';

import { ClassroomsRoute } from '../ClassroomsRoute';

type ViewProps = {
  initialSelectedClassroomId?: string | null;
  initialDetailTab?: { tab: string } | null;
  onInitialSelectedClassroomIdConsumed?: () => void;
  canDeleteClassroom?: boolean;
  renderEnrollmentPinPanel?: unknown;
};
const viewProps: ViewProps[] = [];
const latest = () => viewProps[viewProps.length - 1];

vi.mock('../../openpath/public-shell', () => ({
  Classrooms: (props: ViewProps) => {
    viewProps.push(props);
    return null;
  },
}));
vi.mock('../EnrollmentPinPanel', () => ({ default: () => null }));
vi.mock('../WindowsOfflineInstallerAction', () => ({ default: () => null }));

function LinkButton({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button onClick={() => navigate(to)}>{to}</button>;
}

describe('ClassroomsRoute', () => {
  it('hands over each URL once, also when the same link is opened again', () => {
    const url = '/classrooms/room-1?tab=apps';
    render(
      <MemoryRouter initialEntries={[url]}>
        <LinkButton to={url} />
        <ClassroomsRoute admin={false} userRole="teacher" />
      </MemoryRouter>
    );

    expect(latest()).toMatchObject({
      initialSelectedClassroomId: 'room-1',
      initialDetailTab: { tab: 'apps' },
      canDeleteClassroom: true,
    });
    expect(latest().renderEnrollmentPinPanel).toBeUndefined();
    const firstRequest = latest().initialDetailTab;

    act(() => latest().onInitialSelectedClassroomIdConsumed?.());
    expect(latest()).toMatchObject({ initialSelectedClassroomId: null, initialDetailTab: null });

    fireEvent.click(screen.getByRole('button', { name: url }));
    expect(latest()).toMatchObject({
      initialSelectedClassroomId: 'room-1',
      initialDetailTab: { tab: 'apps' },
    });
    expect(latest().initialDetailTab).not.toBe(firstRequest);
  });

  it('ignores an unknown tab', () => {
    render(
      <MemoryRouter initialEntries={['/classrooms/room-1?tab=nope']}>
        <ClassroomsRoute admin />
      </MemoryRouter>
    );

    expect(latest()).toMatchObject({
      initialSelectedClassroomId: 'room-1',
      initialDetailTab: null,
      canDeleteClassroom: false,
    });
  });
});

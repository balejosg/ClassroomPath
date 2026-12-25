import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getActivePinQuery, generatePinMutate, revokePinMutate } = vi.hoisted(() => ({
  getActivePinQuery: vi.fn(),
  generatePinMutate: vi.fn(),
  revokePinMutate: vi.fn(),
}));

vi.mock('../../lib/cp-trpc', () => ({
  cpTrpc: {
    enrollmentPin: {
      getActivePin: { query: getActivePinQuery },
      generatePin: { mutate: generatePinMutate },
      revokePin: { mutate: revokePinMutate },
    },
  },
}));

vi.mock('../../i18n/classroompath-i18n', () => ({
  useClassroomPathT: () => (key: string, params?: Record<string, string>) => {
    const messages: Record<string, string> = {
      'cp.enrollmentPin.title': 'Classroom temporary PIN',
      'cp.enrollmentPin.loading': 'Loading PIN…',
      'cp.enrollmentPin.notActive': 'No active PIN',
      'cp.enrollmentPin.generate': 'Generate PIN',
      'cp.enrollmentPin.generating': 'Generating…',
      'cp.enrollmentPin.regenerate': 'Regenerate',
      'cp.enrollmentPin.revoke': 'Revoke',
      'cp.enrollmentPin.copy': 'Copy',
      'cp.enrollmentPin.copied': 'Copied',
      'cp.enrollmentPin.expiresIn': `Expires in ${params?.remaining ?? ''} (${params?.time ?? ''})`,
      'cp.enrollmentPin.instructions': 'Run the installer and enter this PIN.',
      'cp.enrollmentPin.error': 'Could not manage the classroom PIN.',
    };
    return messages[key] ?? key;
  },
}));

import EnrollmentPinPanel from '../EnrollmentPinPanel';

beforeEach(() => {
  vi.restoreAllMocks();
  getActivePinQuery.mockReset();
  generatePinMutate.mockReset();
  revokePinMutate.mockReset();
});

describe('ClassroomPath EnrollmentPinPanel', () => {
  it('shows the active PIN and lets admins regenerate or revoke it', async () => {
    const user = userEvent.setup();
    getActivePinQuery.mockResolvedValue({
      active: true,
      pin: 'A7K9-3M2P',
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      useCount: 0,
    });
    generatePinMutate.mockResolvedValue({
      active: true,
      pin: 'BBBB-BBBB',
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      useCount: 0,
    });
    revokePinMutate.mockResolvedValue({
      active: false,
      pin: null,
      expiresAt: null,
      useCount: 0,
    });

    render(<EnrollmentPinPanel classroomId="classroom-1" variant="modal" />);

    expect(await screen.findByTestId('cp-enrollment-pin-code')).toHaveTextContent('A7K9-3M2P');
    expect(screen.getByText(/Expires in (8:00:00|7:59:\d{2})/)).toBeInTheDocument();
    expect(getActivePinQuery).toHaveBeenCalledWith({ classroomId: 'classroom-1' });

    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() =>
      expect(screen.getByTestId('cp-enrollment-pin-code')).toHaveTextContent('BBBB-BBBB')
    );
    expect(generatePinMutate).toHaveBeenCalledWith({ classroomId: 'classroom-1' });

    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(screen.getByText('No active PIN')).toBeInTheDocument());
    expect(revokePinMutate).toHaveBeenCalledWith({ classroomId: 'classroom-1' });
  });

  it('hides the bar when there is no active PIN and exposes it in the modal', async () => {
    getActivePinQuery.mockResolvedValue({
      active: false,
      pin: null,
      expiresAt: null,
      useCount: 0,
    });

    const barView = render(<EnrollmentPinPanel classroomId="classroom-1" variant="bar" />);
    await waitFor(() => expect(getActivePinQuery).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('cp-enrollment-pin-bar')).toBeNull());
    barView.unmount();

    render(<EnrollmentPinPanel classroomId="classroom-1" variant="modal" />);
    expect(await screen.findByRole('button', { name: 'Generate PIN' })).toBeInTheDocument();
  });

  it('keeps the bar in sync when the modal regenerates or revokes the PIN', async () => {
    const user = userEvent.setup();
    const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    getActivePinQuery.mockResolvedValue({ active: true, pin: 'A7K9-3M2P', expiresAt, useCount: 0 });
    generatePinMutate.mockResolvedValue({ active: true, pin: 'BBBB-BBBB', expiresAt, useCount: 0 });
    revokePinMutate.mockResolvedValue({ active: false, pin: null, expiresAt: null, useCount: 0 });

    render(
      <>
        <EnrollmentPinPanel classroomId="classroom-1" variant="bar" />
        <EnrollmentPinPanel classroomId="classroom-1" variant="modal" />
        <EnrollmentPinPanel classroomId="classroom-2" variant="bar" />
      </>
    );
    await waitFor(() => expect(screen.getAllByTestId('cp-enrollment-pin-code')).toHaveLength(3));

    const modal = screen.getByTestId('cp-enrollment-pin-panel');
    await user.click(within(modal).getByRole('button', { name: 'Regenerate' }));

    // A regenerated PIN revokes the previous one: no panel of this classroom may
    // keep showing the revoked PIN, and other classrooms are untouched.
    await waitFor(() =>
      expect(screen.getAllByTestId('cp-enrollment-pin-code').map((n) => n.textContent)).toEqual([
        'BBBB-BBBB',
        'BBBB-BBBB',
        'A7K9-3M2P',
      ])
    );

    await user.click(within(modal).getByRole('button', { name: 'Revoke' }));
    await waitFor(() =>
      expect(screen.getAllByTestId('cp-enrollment-pin-code').map((n) => n.textContent)).toEqual([
        'A7K9-3M2P',
      ])
    );
  });
});

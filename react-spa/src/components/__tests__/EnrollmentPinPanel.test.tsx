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
  useClassroomPathT: () => (key: string, params?: Record<string, string | number>) => {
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
      'cp.enrollmentPin.useCount': `Used on ${params?.count ?? ''} computer(s)`,
      'cp.enrollmentPin.confirmRegenerate': 'The current PIN will stop working.',
      'cp.enrollmentPin.confirmRevoke': 'Nobody will be able to install with this PIN.',
      'cp.enrollmentPin.confirmRegenerateAction': 'Yes, regenerate',
      'cp.enrollmentPin.confirmRevokeAction': 'Yes, revoke',
      'cp.enrollmentPin.cancel': 'Cancel',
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
      useCount: 2,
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

    expect(screen.getByText('Used on 2 computer(s)')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(generatePinMutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Yes, regenerate' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await user.click(screen.getByRole('button', { name: 'Yes, regenerate' }));
    await waitFor(() =>
      expect(screen.getByTestId('cp-enrollment-pin-code')).toHaveTextContent('BBBB-BBBB')
    );
    expect(generatePinMutate).toHaveBeenCalledWith({ classroomId: 'classroom-1' });

    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(revokePinMutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(screen.getByText('No active PIN')).toBeInTheDocument());
    expect(revokePinMutate).toHaveBeenCalledWith({ classroomId: 'classroom-1' });
  });

  it('offers to generate a PIN from the bar and the modal when none is active', async () => {
    getActivePinQuery.mockResolvedValue({
      active: false,
      pin: null,
      expiresAt: null,
      useCount: 0,
    });

    const barView = render(<EnrollmentPinPanel classroomId="classroom-1" variant="bar" />);
    expect(await screen.findByRole('button', { name: 'Generate PIN' })).toBeInTheDocument();
    expect(screen.getByTestId('cp-enrollment-pin-bar')).toBeInTheDocument();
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
    await user.click(within(modal).getByRole('button', { name: 'Yes, regenerate' }));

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
    await user.click(within(modal).getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() =>
      expect(screen.getAllByTestId('cp-enrollment-pin-code').map((n) => n.textContent)).toEqual([
        'A7K9-3M2P',
      ])
    );
  });
});

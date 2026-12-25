import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const requestsMocks = vi.hoisted(() => ({
  list: vi.fn(),
  listGroups: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
}));

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    requests: {
      list: {
        useQuery: requestsMocks.list,
      },
      listGroups: {
        useQuery: requestsMocks.listGroups,
      },
      approve: {
        useMutation: () => ({
          mutateAsync: requestsMocks.approve,
          status: 'idle',
        }),
      },
      reject: {
        useMutation: () => ({
          mutateAsync: requestsMocks.reject,
          status: 'idle',
        }),
      },
    },
  },
}));

import { DomainRequestApprovalPage } from '../DomainRequestApprovalPage';

const storage = new Map<string, string>();
const localStorageMock: Storage = {
  get length() {
    return storage.size;
  },
  clear() {
    storage.clear();
  },
  getItem(key) {
    return storage.get(key) ?? null;
  },
  key(index) {
    return Array.from(storage.keys())[index] ?? null;
  },
  removeItem(key) {
    storage.delete(key);
  },
  setItem(key, value) {
    storage.set(key, value);
  },
};

function renderApprovalPage(path = '/domain-requests/approve/req_123') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/domain-requests/approve/:requestId" element={<DomainRequestApprovalPage />} />
        <Route path="/domain-requests" element={<div>Requests</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('DomainRequestApprovalPage', () => {
  afterEach(() => {
    storage.delete('openpath_user');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'localStorage', {
      value: localStorageMock,
      configurable: true,
    });
    storage.delete('openpath_user');
    requestsMocks.list.mockReturnValue({
      data: [
        {
          id: 'req_123',
          domain: 'science.example',
          reason: 'lesson',
          requesterEmail: 'student@example.test',
          groupId: 'grp-1',
          status: 'pending',
          createdAt: '2026-01-02T03:04:05.000Z',
          updatedAt: '2026-01-02T03:04:05.000Z',
          resolvedAt: null,
          resolvedBy: null,
        },
      ],
      status: 'success',
      isLoading: false,
      isError: false,
    });
    requestsMocks.listGroups.mockReturnValue({
      data: [{ name: 'Grupo A', path: 'grp-1' }],
      isLoading: false,
    });
    requestsMocks.approve.mockResolvedValue({ success: true });
    requestsMocks.reject.mockResolvedValue({ success: true });
  });

  it('approves the pending request with temporary 1h default when no class is active', async () => {
    renderApprovalPage();

    expect(screen.getByRole('heading', { name: 'Approve domain' })).toBeInTheDocument();
    expect(screen.getByText('science.example')).toBeInTheDocument();
    expect(screen.getByText('Grupo A')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '1 hour' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Approve domain' }));

    await waitFor(() => {
      expect(requestsMocks.approve).toHaveBeenCalledWith({
        id: 'req_123',
        duration: '1h',
      });
    });
    expect(await screen.findByText('Domain approved')).toBeInTheDocument();
    expect(screen.getByText('The domain is allowed for 1 hour.')).toBeInTheDocument();
  });

  it('defaults to Until class ends when a class is active and allows selecting permanent', async () => {
    requestsMocks.list.mockReturnValue({
      data: [
        {
          id: 'req_123',
          domain: 'science.example',
          reason: 'lesson',
          requesterEmail: 'student@example.test',
          groupId: 'grp-1',
          status: 'pending',
          classDurationAvailable: true,
          createdAt: '2026-01-02T03:04:05.000Z',
          updatedAt: '2026-01-02T03:04:05.000Z',
          resolvedAt: null,
          resolvedBy: null,
        },
      ],
      status: 'success',
      isLoading: false,
      isError: false,
    });

    renderApprovalPage();

    expect(screen.getByText('How long?')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Until class ends' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '1 hour' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '2 hours' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Today only' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Permanent' })).not.toBeChecked();

    const values = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="approval-duration"]')
    ).map((input) => input.value);
    expect(values).toEqual(['class', '1h', '2h', 'end_of_day', 'permanent']);

    fireEvent.click(screen.getByRole('radio', { name: 'Permanent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve domain' }));

    await waitFor(() => {
      expect(requestsMocks.approve).toHaveBeenCalledWith({
        id: 'req_123',
        duration: 'permanent',
      });
    });
    expect(
      await screen.findByText('The domain has been added to the allowlist.')
    ).toBeInTheDocument();
  });

  it('allows rejecting a pending request directly with an optional reason', async () => {
    renderApprovalPage();

    fireEvent.click(screen.getByRole('button', { name: 'Reject request' }));
    fireEvent.change(screen.getByLabelText('Rejection reason (optional)'), {
      target: { value: '  Not part of today lesson  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm rejection' }));

    await waitFor(() => {
      expect(requestsMocks.reject).toHaveBeenCalledWith({
        id: 'req_123',
        reason: 'Not part of today lesson',
      });
    });
    expect(await screen.findByText('Request rejected')).toBeInTheDocument();
    expect(
      screen.getByText('The unblock request for science.example has been rejected.')
    ).toBeInTheDocument();
  });

  it('shows inline error alerts when approve or reject fails', async () => {
    requestsMocks.approve.mockRejectedValueOnce(new Error('network error'));
    requestsMocks.reject.mockRejectedValueOnce(new Error('network error'));

    renderApprovalPage();

    fireEvent.click(screen.getByRole('button', { name: 'Approve domain' }));
    expect(
      await screen.findByText('Could not approve the request. Try again.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reject request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm rejection' }));
    expect(await screen.findByText('Could not reject the request. Try again.')).toBeInTheDocument();
  });

  it.each([
    ['file://', 'Files on the computer', /opens every file/],
    ['localhost', 'Local servers (localhost)', /opens every local server/],
  ])(
    'explains a %s request and limits it to the class by default',
    async (domain, label, warning) => {
      requestsMocks.list.mockReturnValue({
        data: [
          {
            id: 'req_123',
            domain,
            reason: 'Needed for lab',
            requesterEmail: null,
            groupId: 'grp-1',
            status: 'pending',
            classDurationAvailable: true,
            createdAt: '2026-01-02T03:04:05.000Z',
            updatedAt: '2026-01-02T03:04:05.000Z',
            resolvedAt: null,
            resolvedBy: null,
          },
        ],
        status: 'success',
        isLoading: false,
        isError: false,
      });

      renderApprovalPage();

      expect(screen.getByText(label)).toBeInTheDocument();
      expect(screen.getByText(warning)).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Until class ends' })).toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: 'Approve request' }));
      await waitFor(() => {
        expect(requestsMocks.approve).toHaveBeenCalledWith({ id: 'req_123', duration: 'class' });
      });
      expect(await screen.findByText(`${label}: Until class ends`)).toBeInTheDocument();
    }
  );

  it('hides class duration when it is not available for the request', () => {
    renderApprovalPage();

    expect(screen.queryByRole('radio', { name: 'Until class ends' })).not.toBeInTheDocument();
  });

  it('shows a resolved state when the request is no longer pending', () => {
    requestsMocks.list.mockReturnValue({
      data: [],
      status: 'success',
      isLoading: false,
      isError: false,
    });

    renderApprovalPage();

    expect(screen.getByText('Request unavailable')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to requests' })).toHaveAttribute(
      'href',
      '/domain-requests'
    );
  });

  it('renders available diagnostic metadata as plain text and omits missing fields', () => {
    requestsMocks.list.mockReturnValue({
      data: [
        {
          id: 'req_123',
          domain: 'science.example',
          reason: 'Needed for lab',
          requesterEmail: null,
          groupId: 'grp-1',
          status: 'pending',
          source: 'firefox-extension',
          machineHostname: 'lab-pc-09--0a1b2c3d4e5f',
          originHost: 'portal.science.example',
          originPage: 'javascript:alert(1)',
          clientVersion: '2.4.0',
          errorType: 'dns_blocked',
          createdAt: '2026-01-02T03:04:05.000Z',
          updatedAt: '2026-01-02T03:04:05.000Z',
          resolvedAt: null,
          resolvedBy: null,
        },
      ],
      status: 'success',
      isLoading: false,
      isError: false,
    });

    renderApprovalPage();

    expect(screen.getByText('lab-pc-09')).toBeInTheDocument();
    expect(screen.getByText('portal.science.example')).toBeInTheDocument();
    expect(screen.getByText('Needed for lab')).toBeInTheDocument();
    expect(screen.getByText('firefox-extension (2.4.0)')).toBeInTheDocument();
    expect(screen.getByText('dns_blocked')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /javascript:/i })).not.toBeInTheDocument();
  });

  it('shows the own group badge for the current admin owner', () => {
    storage.set('openpath_user', JSON.stringify({ id: 'admin-1' }));
    requestsMocks.listGroups.mockReturnValue({
      data: [
        {
          id: 'grp-1',
          name: 'Grupo A',
          path: 'grp-1',
          ownerUserId: 'admin-1',
          ownerName: 'Admin One',
        },
      ],
      isLoading: false,
    });

    renderApprovalPage();

    expect(screen.getByText('Grupo A')).toBeInTheDocument();
    expect(screen.getByText('Your group')).toBeInTheDocument();
  });

  it('shows the author name when the group belongs to another teacher', () => {
    storage.set('openpath_user', JSON.stringify({ id: 'admin-1' }));
    requestsMocks.listGroups.mockReturnValue({
      data: [
        {
          id: 'grp-1',
          name: 'Grupo A',
          path: 'grp-1',
          ownerUserId: 'teacher-2',
          ownerName: 'Teacher Two',
        },
      ],
      isLoading: false,
    });

    renderApprovalPage();

    expect(screen.getByText('Grupo A')).toBeInTheDocument();
    expect(screen.getByText('Teacher Two')).toBeInTheDocument();
    expect(screen.queryByText('Your group')).not.toBeInTheDocument();
  });

  it('shows the no-author label for a group without an author', () => {
    requestsMocks.listGroups.mockReturnValue({
      data: [
        {
          id: 'grp-1',
          name: 'Grupo A',
          path: 'grp-1',
          ownerUserId: null,
          ownerName: null,
        },
      ],
      isLoading: false,
    });

    renderApprovalPage();

    expect(screen.getByText('No owner')).toBeInTheDocument();
  });
});

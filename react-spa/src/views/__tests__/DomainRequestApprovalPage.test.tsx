import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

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

/** Stands for any query that lists requests: the list, the bell and the menu count. */
const REQUESTS_QUERY_KEY = ['domain-requests', 'requests', 'pending'];

let queryClient: QueryClient;

const withQueryClient = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

const approve = () => fireEvent.click(screen.getByRole('button', { name: 'Approve domain' }));

const reject = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Reject request' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm rejection' }));
};

function renderApprovalPage(path = '/domain-requests/approve/req_123') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/domain-requests/approve/:requestId" element={<DomainRequestApprovalPage />} />
        <Route path="/domain-requests" element={<div>Requests</div>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: withQueryClient }
  );
}

describe('DomainRequestApprovalPage', () => {
  afterEach(() => {
    storage.delete('openpath_user');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient();
    queryClient.setQueryData(REQUESTS_QUERY_KEY, []);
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
        scope: 'family',
        unblock: false,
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
        scope: 'family',
        unblock: false,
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

  it.each([
    ['approving', approve, 'Domain approved'],
    ['rejecting', reject, 'Request rejected'],
  ])('refreshes the request queries after %s', async (_, review, outcome) => {
    renderApprovalPage();

    review();

    expect(await screen.findByText(outcome)).toBeInTheDocument();
    expect(queryClient.getQueryState(REQUESTS_QUERY_KEY)?.isInvalidated).toBe(true);
  });

  it.each([
    ['approval', approve, requestsMocks.approve, 'Could not approve the request. Try again.'],
    ['rejection', reject, requestsMocks.reject, 'Could not reject the request. Try again.'],
  ])('refreshes nothing after a failed %s', async (_, review, mutation, alert) => {
    mutation.mockRejectedValueOnce(new Error('network error'));
    renderApprovalPage();

    review();

    expect(await screen.findByText(alert)).toBeInTheDocument();
    expect(queryClient.getQueryState(REQUESTS_QUERY_KEY)?.isInvalidated).toBe(false);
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
        expect(requestsMocks.approve).toHaveBeenCalledWith({
          id: 'req_123',
          duration: 'class',
          scope: 'family',
          unblock: false,
        });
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

  const withRequest = (overrides: Record<string, unknown>) => {
    requestsMocks.list.mockReturnValue({
      data: [
        {
          id: 'req_123',
          domain: 'cdn.science.example',
          groupId: 'grp-1',
          status: 'pending',
          ...overrides,
        },
      ],
      status: 'success',
      isLoading: false,
      isError: false,
    });
  };

  it('lets the teacher approve only the requested host', async () => {
    withRequest({});
    renderApprovalPage();

    expect(
      screen.getByRole('radio', { name: 'All science.example and its subdomains' })
    ).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Only cdn.science.example' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve domain' }));

    await waitFor(() => {
      expect(requestsMocks.approve).toHaveBeenCalledWith({
        id: 'req_123',
        duration: '1h',
        scope: 'host',
        unblock: false,
      });
    });
  });

  it('offers no scope choice for local access requests', () => {
    withRequest({ domain: 'localhost' });
    renderApprovalPage();

    expect(screen.queryByRole('radio', { name: /^Only / })).not.toBeInTheDocument();
  });

  it('requires removing the block rule, which makes the approval permanent', async () => {
    withRequest({ blockCause: { kind: 'blocked_by_rule', matchedRule: 'science.example' } });
    renderApprovalPage();

    const approve = screen.getByRole('button', { name: 'Approve domain' });
    expect(approve).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: /unblocks all of science\.example/ })
    ).toBeInTheDocument();

    const unblock = screen.getByRole('checkbox', { name: /Remove the blocking rule/ });
    fireEvent.click(unblock);
    expect(screen.getByRole('radio', { name: 'Permanent' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '1 hour' })).toBeDisabled();

    fireEvent.click(unblock);
    expect(screen.getByRole('radio', { name: '1 hour' })).toBeChecked();
    fireEvent.click(unblock);
    fireEvent.click(approve);

    await waitFor(() => {
      expect(requestsMocks.approve).toHaveBeenCalledWith({
        id: 'req_123',
        duration: 'permanent',
        scope: 'family',
        unblock: true,
      });
    });
  });

  it.each([
    ['already_allowed', 'Already allowed by science.example; the block comes from somewhere else'],
    [
      'disabled_in_whitelist',
      'Rule science.example is disabled in this group; approving turns it back on',
    ],
  ])('warns when the request is %s', (kind, warning) => {
    withRequest({ blockCause: { kind, matchedRule: 'science.example' } });
    renderApprovalPage();

    expect(screen.getByText(warning)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve domain' })).toBeEnabled();
  });

  it('does not carry an unblock choice over to another request', () => {
    const blockCause = { kind: 'blocked_by_rule', matchedRule: 'science.example' };
    const request = { groupId: 'grp-1', status: 'pending', blockCause };
    requestsMocks.list.mockReturnValue({
      data: [
        { ...request, id: 'req_123', domain: 'cdn.science.example' },
        { ...request, id: 'req_456', domain: 'img.science.example' },
      ],
      status: 'success',
      isLoading: false,
      isError: false,
    });
    render(
      <MemoryRouter initialEntries={['/domain-requests/approve/req_123']}>
        <Link to="/domain-requests/approve/req_456">Next request</Link>
        <Routes>
          <Route
            path="/domain-requests/approve/:requestId"
            element={<DomainRequestApprovalPage />}
          />
        </Routes>
      </MemoryRouter>,
      { wrapper: withQueryClient }
    );

    fireEvent.click(screen.getByRole('checkbox', { name: /Remove the blocking rule/ }));
    fireEvent.click(screen.getByRole('link', { name: 'Next request' }));

    expect(screen.getByText('img.science.example')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Remove the blocking rule/ })).not.toBeChecked();
  });
});

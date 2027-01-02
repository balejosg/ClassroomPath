import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { PlatformAdminPanel } from '../PlatformAdminPanel';
import { ClassroomPathI18nProvider } from '../../i18n/classroompath-i18n';

const { mockApprove, mockReject } = vi.hoisted(() => ({
  mockApprove: vi.fn(),
  mockReject: vi.fn(),
}));

let requestsState: any;
let entitlementsState: any;
let auditTrailState: any;

vi.mock('../../lib/hooks', () => ({
  usePlatformManualBillingRequests: vi.fn(() => requestsState),
  usePlatformEntitlements: vi.fn(() => entitlementsState),
  useBillingAuditTrail: vi.fn(() => auditTrailState),
  useApproveManualBillingRequest: vi.fn(() => ({
    mutate: mockApprove,
    isPending: false,
  })),
  useRejectManualBillingRequest: vi.fn(() => ({
    mutate: mockReject,
    isPending: false,
  })),
  usePlatformOrganizationSearch: vi.fn(() => ({
    data: [],
    isLoading: false,
    isError: false,
  })),
  usePlatformOrganizationDeletionPreview: vi.fn(() => ({
    data: null,
    isLoading: false,
    isError: false,
  })),
  usePlatformExportOrganization: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  usePlatformDeleteOrganization: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
}));

describe('PlatformAdminPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestsState = {
      data: [],
      isLoading: false,
    };
    entitlementsState = {
      data: [],
      isLoading: false,
    };
    auditTrailState = {
      data: [],
      isLoading: false,
    };
  });

  it('renders the empty states when there is no billing activity yet', () => {
    render(<PlatformAdminPanel />);

    expect(screen.getByText('Platform administration')).toBeInTheDocument();
    expect(screen.getByText('No requests registered.')).toBeInTheDocument();
    expect(screen.getByText('No usage rights registered yet.')).toBeInTheDocument();
    expect(screen.getByText('No billing events yet.')).toBeInTheDocument();
  });

  it('requires a resolution note before approving or rejecting manual requests', () => {
    requestsState = {
      data: [
        {
          id: 'req_1',
          userId: 'user_1',
          organizationId: null,
          organizationName: 'Centro público',
          kind: 'public_campaign',
          classrooms: 5,
          status: 'pending',
          note: 'Solicitud manual',
          resolutionNote: null,
          reviewedBy: null,
          reviewedAt: null,
          createdAt: null,
          updatedAt: null,
        },
      ],
      isLoading: false,
    };

    render(<PlatformAdminPanel />);

    fireEvent.click(screen.getByRole('button', { name: 'Approve exception' }));
    expect(mockApprove).not.toHaveBeenCalled();
    expect(screen.getByText('Every manual resolution requires a note.')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Required note for support and audit'), {
      target: { value: 'Aprobado por soporte' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve exception' }));
    expect(mockApprove).toHaveBeenCalledWith({
      requestId: 'req_1',
      resolutionNote: 'Aprobado por soporte',
    });

    fireEvent.change(screen.getByPlaceholderText('Required note for support and audit'), {
      target: { value: 'No procede' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(mockReject).toHaveBeenCalledWith({
      requestId: 'req_1',
      resolutionNote: 'No procede',
    });
  });

  it('renders entitlements, resolved requests, audit events, and loading states', () => {
    requestsState = {
      data: [
        {
          id: 'req_resolved',
          userId: 'user_2',
          organizationId: 'org_1',
          organizationName: 'Centro resuelto',
          kind: 'custom_quote',
          classrooms: 18,
          status: 'approved',
          note: 'Solicitud institucional',
          resolutionNote: 'Aprobada por soporte',
          reviewedBy: 'ops_1',
          reviewedAt: '2026-04-10T12:00:00.000Z',
          createdAt: '2026-04-10T10:00:00.000Z',
          updatedAt: '2026-04-10T12:00:00.000Z',
        },
      ],
      isLoading: false,
    };
    entitlementsState = {
      data: [
        {
          organizationId: 'org_1',
          organizationName: 'Centro resuelto',
          productKind: 'annual',
          classroomLimit: 18,
          status: 'grace_period',
          source: 'manual',
          currentPeriodEnd: '2026-05-01T00:00:00.000Z',
          graceEndsAt: '2026-04-20T00:00:00.000Z',
          expiresAt: null,
          updatedAt: '2026-04-10T12:00:00.000Z',
        },
      ],
      isLoading: false,
    };
    auditTrailState = {
      data: [
        {
          id: 'audit_1',
          action: 'manual-request.approved',
          actorType: 'platform_admin',
          targetType: 'manual_request',
          targetId: 'req_resolved',
          createdAt: '2026-04-10T12:00:00.000Z',
        },
      ],
      isLoading: false,
    };

    render(
      <ClassroomPathI18nProvider locale="es">
        <PlatformAdminPanel />
      </ClassroomPathI18nProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Todas' }));

    expect(screen.getAllByText('Centro resuelto')).toHaveLength(2);
    expect(screen.getByText(/Resolución:/)).toBeInTheDocument();
    expect(screen.getByText(/Presupuesto personalizado · 18 aulas · Aprobada/)).toBeInTheDocument();
    expect(screen.getByText(/Anual · 18 aulas · Periodo de gracia/)).toBeInTheDocument();
    expect(screen.getByText(/Fuente: Manual/)).toBeInTheDocument();
    expect(screen.getByText('Solicitud manual aprobada')).toBeInTheDocument();
    expect(
      screen.getByText(/Administrador de plataforma · Solicitud manual · req_resolved/)
    ).toBeInTheDocument();
    expect(screen.getByText(/1 may 2026/)).toBeInTheDocument();
    expect(screen.queryByText(/grace_period/)).not.toBeInTheDocument();
    expect(screen.queryByText(/platform_admin/)).not.toBeInTheDocument();
  });

  it('shows the raw value of an audit entry that has no translation', () => {
    auditTrailState = {
      data: [
        {
          id: 'audit_2',
          action: 'checkout.completed',
          actorType: 'system',
          targetType: 'organization',
          targetId: 'org_1',
          createdAt: '2026-04-10T12:00:00.000Z',
        },
      ],
      isLoading: false,
    };

    render(<PlatformAdminPanel />);

    expect(screen.getByText('checkout.completed')).toBeInTheDocument();
  });

  it('shows loading placeholders while queries are pending', () => {
    requestsState = { data: [], isLoading: true };
    entitlementsState = { data: [], isLoading: true };
    auditTrailState = { data: [], isLoading: true };

    render(<PlatformAdminPanel />);

    expect(screen.getByText('Loading requests...')).toBeInTheDocument();
    expect(screen.getByText('Loading schools...')).toBeInTheDocument();
    expect(screen.getByText('Loading activity...')).toBeInTheDocument();
  });

  function manualRequest(id: string, organizationName: string, status: string) {
    return {
      id,
      organizationName,
      kind: 'public_campaign',
      classrooms: 5,
      status,
      note: null,
      resolutionNote: null,
    };
  }

  function school(organizationId: string, organizationName: string) {
    return {
      organizationId,
      organizationName,
      productKind: 'annual',
      classroomLimit: 5,
      status: 'active',
      source: 'manual',
      currentPeriodEnd: null,
      graceEndsAt: null,
      expiresAt: null,
      updatedAt: null,
    };
  }

  it('shows pending requests by default and lists them first among all', () => {
    requestsState = {
      data: [
        manualRequest('a', 'Resolved School', 'approved'),
        manualRequest('b', 'Waiting School', 'pending'),
      ],
      isLoading: false,
    };
    render(<PlatformAdminPanel />);

    expect(screen.getByText('Waiting School')).toBeInTheDocument();
    expect(screen.queryByText('Resolved School')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));

    const names = screen.getAllByText(/(Waiting|Resolved) School/).map((n) => n.textContent);
    expect(names).toEqual(['Waiting School', 'Resolved School']);
  });

  it('says when nothing is pending', () => {
    requestsState = {
      data: [manualRequest('a', 'Resolved School', 'approved')],
      isLoading: false,
    };
    render(<PlatformAdminPanel />);

    expect(screen.getByText('No pending requests.')).toBeInTheDocument();
  });

  it('filters requests and schools by name, ignoring case and accents', () => {
    requestsState = {
      data: [
        manualRequest('a', 'Colegio Águila', 'pending'),
        manualRequest('b', 'Instituto Norte', 'pending'),
      ],
      isLoading: false,
    };
    entitlementsState = {
      data: [school('o1', 'Aguila Academy'), school('o2', 'South School')],
      isLoading: false,
    };
    render(<PlatformAdminPanel />);
    const search = screen.getByRole('searchbox', { name: 'Search schools' });

    fireEvent.change(search, { target: { value: 'aguila' } });

    expect(screen.getByText('Colegio Águila')).toBeInTheDocument();
    expect(screen.getByText('Aguila Academy')).toBeInTheDocument();
    expect(screen.queryByText('Instituto Norte')).not.toBeInTheDocument();
    expect(screen.queryByText('South School')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzz' } });

    expect(screen.getAllByText('No schools match your search.')).toHaveLength(2);
  });

  it('shows the missing note error on the card it belongs to', () => {
    requestsState = {
      data: [
        manualRequest('a', 'First School', 'pending'),
        manualRequest('b', 'Second School', 'pending'),
      ],
      isLoading: false,
    };
    render(<PlatformAdminPanel />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Approve exception' })[1]!);

    const alert = screen.getByRole('alert');
    const inputs = screen.getAllByPlaceholderText('Required note for support and audit');
    expect(inputs[1]).toHaveAccessibleDescription('Every manual resolution requires a note.');
    expect(inputs[0]).not.toHaveAccessibleDescription();
    expect(screen.getByTestId('manual-request-b')).toContainElement(alert);

    fireEvent.change(inputs[1]!, { target: { value: 'ok' } });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers to sign out and to go back to the organization when possible', () => {
    const onLogout = vi.fn();
    const onBackToOrganization = vi.fn();
    render(<PlatformAdminPanel onLogout={onLogout} onBackToOrganization={onBackToOrganization} />);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to my school' }));

    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(onBackToOrganization).toHaveBeenCalledTimes(1);
  });
});

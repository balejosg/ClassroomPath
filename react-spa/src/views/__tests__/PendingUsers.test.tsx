import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PendingUsers from '../PendingUsers';
import { setClassroomPathTestLocale } from '../../test/locale';

const mockRefetch = vi.fn();
const mockApproveMutateAsync = vi.fn();
const mockRejectMutateAsync = vi.fn();
const mockReportError = vi.fn();
const mockUsePendingUsers = vi.fn();

vi.mock('../../lib/hooks', () => ({
  usePendingUsers: (...args: unknown[]) => mockUsePendingUsers(...args),
  useApproveUser: () => ({ mutateAsync: mockApproveMutateAsync }),
  useRejectUser: () => ({ mutateAsync: mockRejectMutateAsync }),
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

describe('PendingUsers', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    mockUsePendingUsers.mockReturnValue({
      data: [
        {
          userId: 'pending-user-1',
          email: 'pending@example.com',
          name: 'Pending User',
          createdAt: '2026-03-08T12:00:00.000Z',
        },
      ],
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });
  });

  it('renders a loading state', () => {
    mockUsePendingUsers.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: mockRefetch,
    });

    render(<PendingUsers />);

    expect(screen.getByText('Cargando solicitudes pendientes...')).toBeInTheDocument();
  });

  it('can lay the rows out as cards without losing the table roles or column names', () => {
    render(<PendingUsers />);

    const table = screen.getByRole('table');
    expect(table).toHaveClass('card-table');
    expect(table).toHaveAttribute('role', 'table');
    expect(table.querySelectorAll('thead:not([role="rowgroup"])')).toHaveLength(0);
    expect(table.querySelectorAll('tbody:not([role="rowgroup"])')).toHaveLength(0);
    expect(table.querySelectorAll('tr:not([role="row"])')).toHaveLength(0);
    expect(table.querySelectorAll('th:not([role="columnheader"])')).toHaveLength(0);
    expect(table.querySelectorAll('td:not([role="cell"])')).toHaveLength(0);

    const columns = screen.getAllByRole('columnheader').map((header) => header.textContent);
    const labels = Array.from(table.querySelectorAll('tbody td'), (cell) =>
      cell.getAttribute('data-label')
    );
    expect(labels).toEqual([...columns.slice(0, -1), null]);
  });

  it('retries when the pending users query fails', () => {
    mockUsePendingUsers.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('network'),
      refetch: mockRefetch,
    });

    render(<PendingUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('approves a pending user using the selected tenant role and refreshes the list', async () => {
    mockApproveMutateAsync.mockResolvedValue({ success: true });

    render(<PendingUsers />);

    fireEvent.change(screen.getByDisplayValue('Docente'), {
      target: { value: 'admin' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));

    await waitFor(() => {
      expect(mockApproveMutateAsync).toHaveBeenCalledWith({
        userId: 'pending-user-1',
        role: 'admin',
      });
    });
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('reports an error when rejection fails', async () => {
    mockRejectMutateAsync.mockRejectedValue(new Error('reject failed'));

    render(<PendingUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Rechazar solicitud' })
    );

    await waitFor(() => {
      expect(mockRejectMutateAsync).toHaveBeenCalledWith({
        userId: 'pending-user-1',
      });
    });
    expect(mockReportError).toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('reject failed');
  });

  it('asks for confirmation naming the requester before rejecting', () => {
    render(<PendingUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Pending User');
    expect(dialog).toHaveTextContent('pending@example.com');
    expect(mockRejectMutateAsync).not.toHaveBeenCalled();
  });
});

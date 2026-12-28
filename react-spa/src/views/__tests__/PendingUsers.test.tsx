import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PendingUsers from '../PendingUsers';
import { setClassroomPathTestLocale } from '../../test/locale';

const mockRefetch = vi.fn();
const mockApproveMutateAsync = vi.fn();
const mockRejectMutateAsync = vi.fn();
const mockReportError = vi.fn();
const mockUsePendingUsers = vi.fn();

function trpcError(code: string, message: string) {
  const error = new Error(message) as Error & { data?: { code: string } };
  error.data = { code };
  return error;
}

function rejectFirstPendingUser() {
  fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Rechazar solicitud' })
  );
}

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
    const serverMessage = 'reject failed';
    mockRejectMutateAsync.mockRejectedValue(trpcError('INTERNAL_SERVER_ERROR', serverMessage));

    render(<PendingUsers />);
    rejectFirstPendingUser();

    await waitFor(() => {
      expect(mockRejectMutateAsync).toHaveBeenCalledWith({
        userId: 'pending-user-1',
      });
    });
    expect(mockReportError).toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo rechazar la solicitud');
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it.each([
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo rechazar la solicitud'],
  ])('shows the localized rejection error for %s', async (code, expected) => {
    const serverMessage = `server reject ${code}`;
    mockRejectMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<PendingUsers />);
    rejectFirstPendingUser();

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English rejection error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server reject too many';
    mockRejectMutateAsync.mockRejectedValue(trpcError('TOO_MANY_REQUESTS', serverMessage));

    render(<PendingUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject request' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a few minutes and try again.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('asks for confirmation naming the requester before rejecting', () => {
    render(<PendingUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Pending User');
    expect(dialog).toHaveTextContent('pending@example.com');
    expect(mockRejectMutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_FOUND', 'Esta solicitud ya no está pendiente. Recarga la página.'],
    ['CONFLICT', 'Esta persona ya pertenece a una organización.'],
    ['FORBIDDEN', 'Solo los administradores pueden aprobar solicitudes.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo completar la aprobación. Inténtalo de nuevo.'],
  ])('shows the localized approval error for %s', async (code, expected) => {
    const serverMessage = `server approve ${code}`;
    mockApproveMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<PendingUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('shows the general approval error when the error has no code', async () => {
    const serverMessage = 'approve failed without code';
    mockApproveMutateAsync.mockRejectedValue(new Error(serverMessage));

    render(<PendingUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo completar la aprobación. Inténtalo de nuevo.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English approval error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server approve conflict';
    mockApproveMutateAsync.mockRejectedValue(trpcError('CONFLICT', serverMessage));

    render(<PendingUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This person already belongs to an organization.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('shows the approval error only in the row that failed', async () => {
    mockUsePendingUsers.mockReturnValue({
      data: [
        {
          userId: 'pending-user-1',
          email: 'pending@example.com',
          name: 'Pending User',
          createdAt: '2026-03-08T12:00:00.000Z',
        },
        {
          userId: 'pending-user-2',
          email: 'second@example.com',
          name: 'Second Pending',
          createdAt: '2026-03-09T12:00:00.000Z',
        },
      ],
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });
    const serverMessage = 'server approve forbidden';
    mockApproveMutateAsync.mockRejectedValue(trpcError('FORBIDDEN', serverMessage));

    render(<PendingUsers />);
    const firstRow = screen.getByText('Pending User').closest('tr');
    const secondRow = screen.getByText('Second Pending').closest('tr');
    if (!firstRow || !secondRow) throw new Error('pending user rows not found');

    fireEvent.click(within(firstRow).getByRole('button', { name: 'Aprobar' }));

    expect(await within(firstRow).findByRole('alert')).toHaveTextContent(
      'Solo los administradores pueden aprobar solicitudes.'
    );
    expect(within(secondRow).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('keeps the role, does not refetch and re-enables the button after an approval failure', async () => {
    mockApproveMutateAsync.mockRejectedValue(trpcError('CONFLICT', 'server conflict'));

    render(<PendingUsers />);
    fireEvent.change(screen.getByDisplayValue('Docente'), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Aprobar' })).toBeEnabled();
    });
    expect(screen.getByDisplayValue('Administrador')).toHaveValue('admin');
    expect(mockApproveMutateAsync).toHaveBeenCalledWith({
      userId: 'pending-user-1',
      role: 'admin',
    });
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  it('clears the approval error and refetches once when retrying succeeds', async () => {
    mockApproveMutateAsync
      .mockRejectedValueOnce(trpcError('CONFLICT', 'server conflict'))
      .mockResolvedValueOnce({ success: true });

    render(<PendingUsers />);
    fireEvent.change(screen.getByDisplayValue('Docente'), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockRefetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(mockRefetch).toHaveBeenCalledTimes(1);
    });
    expect(mockApproveMutateAsync).toHaveBeenNthCalledWith(2, {
      userId: 'pending-user-1',
      role: 'admin',
    });
  });

  it('clears the approval error when opening the rejection dialog', async () => {
    mockApproveMutateAsync.mockRejectedValue(trpcError('CONFLICT', 'server conflict'));

    render(<PendingUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

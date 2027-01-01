import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { OrganizationUsersTable } from '../OrganizationUsersTable';

describe('OrganizationUsersTable', () => {
  it('renders the loading state', () => {
    render(
      <OrganizationUsersTable
        rows={[]}
        isInitialLoading
        hasQueryError={false}
        queryErrorMessage=""
        onRetry={() => {}}
        onRequestReset={() => {}}
        onRequestRevoke={() => {}}
      />
    );

    expect(screen.getByText('Loading users...')).toBeInTheDocument();
  });

  it('renders the retry state and forwards the retry action', () => {
    const onRetry = vi.fn();

    render(
      <OrganizationUsersTable
        rows={[]}
        isInitialLoading={false}
        hasQueryError
        queryErrorMessage="No se pudieron cargar los usuarios"
        onRetry={onRetry}
        onRequestReset={() => {}}
        onRequestRevoke={() => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders the empty state when there are no rows', () => {
    render(
      <OrganizationUsersTable
        rows={[]}
        isInitialLoading={false}
        hasQueryError={false}
        queryErrorMessage=""
        onRetry={() => {}}
        onRequestReset={() => {}}
        onRequestRevoke={() => {}}
      />
    );

    expect(screen.getByText('No users or invitations to show.')).toBeInTheDocument();
  });

  it('renders member and invitation rows and forwards row actions', () => {
    const onRequestReset = vi.fn();
    const onRequestRevoke = vi.fn();

    const memberRow = {
      kind: 'member' as const,
      id: 'user-1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      role: 'admin' as const,
      status: 'active' as const,
    };

    const invitationRow = {
      kind: 'invitation' as const,
      id: 'inv-1',
      name: 'Grace Hopper',
      email: 'grace@example.com',
      role: 'teacher' as const,
      status: 'pending' as const,
      expiresAt: '2026-03-12T10:00:00.000Z',
    };

    render(
      <OrganizationUsersTable
        rows={[memberRow, invitationRow]}
        isInitialLoading={false}
        hasQueryError={false}
        queryErrorMessage=""
        onRetry={() => {}}
        onRequestReset={onRequestReset}
        onRequestRevoke={onRequestRevoke}
      />
    );

    expect(screen.getByText('Administrator')).toBeInTheDocument();
    expect(screen.getByText('Teacher')).toBeInTheDocument();
    expect(screen.getByText('AL')).toBeInTheDocument();
    expect(screen.getByText('GH')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke invitation' }));

    expect(onRequestReset).toHaveBeenCalledWith(memberRow);
    expect(onRequestRevoke).toHaveBeenCalledWith(memberRow);
    expect(onRequestRevoke).toHaveBeenCalledWith(invitationRow);
  });

  it('can lay the rows out as cards without losing the table roles or column names', () => {
    render(
      <OrganizationUsersTable
        rows={[
          {
            kind: 'member',
            id: 'user-1',
            name: 'Ada Lovelace',
            email: 'ada@example.com',
            role: 'admin',
            status: 'active',
          },
        ]}
        isInitialLoading={false}
        hasQueryError={false}
        queryErrorMessage=""
        onRetry={() => {}}
        onRequestReset={() => {}}
        onRequestRevoke={() => {}}
      />
    );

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

  it('formats invitation dates with the active locale', () => {
    render(
      <OrganizationUsersTable
        rows={[
          {
            kind: 'invitation',
            id: 'inv-1',
            name: 'Grace Hopper',
            email: 'grace@example.com',
            role: 'teacher',
            status: 'pending',
            expiresAt: '2026-03-12T10:00:00.000Z',
          },
        ]}
        isInitialLoading={false}
        hasQueryError={false}
        queryErrorMessage=""
        onRetry={() => {}}
        onRequestReset={() => {}}
        onRequestRevoke={() => {}}
        locale="es"
      />
    );

    expect(screen.getByText(/12\/3\/2026|12\/3\/26/)).toBeInTheDocument();
  });
});

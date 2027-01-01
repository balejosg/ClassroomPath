import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { OrganizationUsers } from '../OrganizationUsers';
import { setClassroomPathTestLocale } from '../../test/locale';

function trpcError(code: string, message: string) {
  const error = new Error(message) as Error & { data?: { code: string } };
  error.data = { code };
  return error;
}

function fillInviteForm() {
  fireEvent.click(screen.getByRole('button', { name: 'Invitar usuario' }));
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ada Lovelace' } });
  fireEvent.change(screen.getByLabelText('Correo electrónico'), {
    target: { value: 'ada@example.com' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));
}

const mockCreateInvitationMutateAsync = vi.fn();
const mockRevokeInvitationMutateAsync = vi.fn();
const mockDeleteUserMutateAsync = vi.fn();
const mockGenerateResetTokenMutateAsync = vi.fn();
const mockUsersRefetch = vi.fn();
const mockInvitationsRefetch = vi.fn();
const mockReportError = vi.fn();
const mockAssignRoleMutateAsync = vi.fn();
const mockUsePendingUsers = vi.fn();
let currentUserId = 'someone-else';
const createInvitationMutationState = { isPending: false };
const revokeInvitationMutationState = { isPending: false };
const deleteUserMutationState = { isPending: false };
const resetPasswordMutationState = { isPending: false };

let usersQueryState: any;
let invitationsQueryState: any;

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    users: {
      list: {
        useQuery: vi.fn(() => usersQueryState),
      },
      listInvitations: {
        useQuery: vi.fn(() => invitationsQueryState),
      },
      create: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockCreateInvitationMutateAsync,
          isPending: createInvitationMutationState.isPending,
        })),
      },
      revokeInvitation: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockRevokeInvitationMutateAsync,
          isPending: revokeInvitationMutationState.isPending,
        })),
      },
      assignRole: {
        useMutation: vi.fn(() => ({ mutateAsync: mockAssignRoleMutateAsync, isPending: false })),
      },
      delete: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockDeleteUserMutateAsync,
          isPending: deleteUserMutationState.isPending,
        })),
      },
    },
    auth: {
      generateResetToken: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockGenerateResetTokenMutateAsync,
          isPending: resetPasswordMutationState.isPending,
        })),
      },
    },
  },
}));

vi.mock('../../lib/hooks', () => ({
  usePendingUsers: () => mockUsePendingUsers(),
  useApproveUser: () => ({ mutateAsync: vi.fn() }),
  useRejectUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('../../openpath/public-auth', () => ({
  getCurrentUser: () => ({ id: currentUserId }),
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

describe('OrganizationUsers', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    createInvitationMutationState.isPending = false;
    revokeInvitationMutationState.isPending = false;
    deleteUserMutationState.isPending = false;
    resetPasswordMutationState.isPending = false;

    currentUserId = 'someone-else';
    mockUsePendingUsers.mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });
    mockUsersRefetch.mockResolvedValue(undefined);
    mockInvitationsRefetch.mockResolvedValue(undefined);

    usersQueryState = {
      data: [
        {
          id: 'user-1',
          name: 'Admin One',
          email: 'admin@example.com',
          isActive: true,
          roles: [{ role: 'admin' }],
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
      refetch: mockUsersRefetch,
    };

    invitationsQueryState = {
      data: [
        {
          id: 'inv-1',
          name: 'Teacher Pending',
          email: 'teacher@example.com',
          role: 'teacher',
          status: 'Pendiente',
          expiresAt: '2026-03-12T10:00:00.000Z',
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
      refetch: mockInvitationsRefetch,
    };
  });

  it('renders invite, reset, delete account and revoke invitation actions without asking for a password', () => {
    render(<OrganizationUsers />);

    expect(screen.getByText('Gestión de usuarios')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invitar usuario' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restablecer acceso' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eliminar cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revocar invitación' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Invitar usuario' }));

    expect(screen.getByRole('heading', { name: 'Invitar usuario' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toBeInTheDocument();
    expect(screen.getByLabelText('Correo electrónico')).toBeInTheDocument();
    expect(screen.getByLabelText('Rol')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Contraseña/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'La contraseña no se define aquí. El usuario la creará al aceptar su invitación.'
      )
    ).toBeInTheDocument();
  });

  it('submits invitations with name, email, and role only', async () => {
    mockCreateInvitationMutateAsync.mockResolvedValue({
      id: 'inv-2',
      organizationId: 'org-1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      role: 'admin',
      createdAt: '2026-03-09T10:00:00.000Z',
      expiresAt: '2026-03-12T10:00:00.000Z',
      status: 'Pending',
      emailSent: true,
    });

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Invitar usuario' }));

    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));

    await waitFor(() => {
      expect(mockCreateInvitationMutateAsync).toHaveBeenCalledWith({
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        role: 'admin',
      });
    });

    expect(mockUsersRefetch).toHaveBeenCalledTimes(1);
    expect(mockInvitationsRefetch).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Invitación enviada')).toBeInTheDocument();
    expect(screen.getByText('Se ha enviado la invitación a ada@example.com.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Enlace manual')).not.toBeInTheDocument();
  });

  it('shows a retry state when the users query fails', () => {
    const serverMessage = 'server users query failed';
    usersQueryState = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: trpcError('INTERNAL_SERVER_ERROR', serverMessage),
      refetch: mockUsersRefetch,
    };

    render(<OrganizationUsers />);

    expect(screen.getByText('No se pudieron cargar los usuarios')).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(mockUsersRefetch).toHaveBeenCalledTimes(1);
    expect(mockInvitationsRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows the initial loading state while members and invitations are loading', () => {
    usersQueryState = {
      data: undefined,
      isLoading: true,
      isError: false,
      error: null,
      refetch: mockUsersRefetch,
    };
    invitationsQueryState = {
      data: undefined,
      isLoading: true,
      isError: false,
      error: null,
      refetch: mockInvitationsRefetch,
    };

    render(<OrganizationUsers />);

    expect(screen.getByText('Cargando usuarios...')).toBeInTheDocument();
  });

  it('shows an empty state and zero summary when there are no rows to display', () => {
    usersQueryState = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: mockUsersRefetch,
    };
    invitationsQueryState = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: mockInvitationsRefetch,
    };

    render(<OrganizationUsers />);

    expect(screen.getByTestId('users-summary')).toHaveTextContent('Mostrando 0-0 de 0 usuarios');
    expect(screen.getByText('No hay usuarios ni invitaciones para mostrar.')).toBeInTheDocument();
  });

  it('filters rows and renders fallback role and inactive status labels', () => {
    usersQueryState = {
      data: [
        {
          id: 'user-2',
          name: 'Alumno Inactivo',
          email: 'alumno@example.com',
          isActive: false,
          roles: [{ role: 'student' }],
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
      refetch: mockUsersRefetch,
    };
    invitationsQueryState = {
      data: [],
      isLoading: false,
      isError: false,
      error: null,
      refetch: mockInvitationsRefetch,
    };

    render(<OrganizationUsers />);

    expect(screen.getAllByText('Usuario')).toHaveLength(2);
    expect(screen.getByText('Inactivo')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Buscar por nombre o correo'), {
      target: { value: 'nomatch' },
    });

    expect(screen.getByText('No hay usuarios ni invitaciones para mostrar.')).toBeInTheDocument();
    expect(screen.getByTestId('users-summary')).toHaveTextContent('Mostrando 0-0 de 0 usuarios');
  });

  it('revokes pending invitations from the actions column', async () => {
    mockRevokeInvitationMutateAsync.mockResolvedValue({ success: true });

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Revocar invitación' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Revocar invitación' })
    );

    await waitFor(() => {
      expect(mockRevokeInvitationMutateAsync).toHaveBeenCalledWith({ invitationId: 'inv-1' });
    });

    expect(mockUsersRefetch).toHaveBeenCalledTimes(1);
    expect(mockInvitationsRefetch).toHaveBeenCalledTimes(1);
  });

  it('revokes active members from the actions column', async () => {
    mockDeleteUserMutateAsync.mockResolvedValue({ success: true });

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar cuenta' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(
      'Se borrará la cuenta de admin@example.com: su nombre, su correo y su contraseña. No se puede deshacer. Sus horarios de clase pasarán a tu nombre y sus grupos los seguirán gestionando los administradores.'
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar cuenta' }));

    await waitFor(() => {
      expect(mockDeleteUserMutateAsync).toHaveBeenCalledWith({ id: 'user-1' });
    });

    expect(mockUsersRefetch).toHaveBeenCalledTimes(1);
    expect(mockInvitationsRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows a success notice when the invitation email is delivered and allows dismissing it', async () => {
    mockCreateInvitationMutateAsync.mockResolvedValue({
      id: 'inv-2',
      organizationId: 'org-1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      role: 'teacher',
      createdAt: '2026-03-09T10:00:00.000Z',
      expiresAt: '2026-03-12T10:00:00.000Z',
      status: 'Pendiente',
      emailSent: true,
    });

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Invitar usuario' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));

    expect(await screen.findByText('Invitación enviada')).toBeInTheDocument();
    expect(screen.getByText('Se ha enviado la invitación a ada@example.com.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Enlace manual')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(screen.queryByText('Invitación enviada')).not.toBeInTheDocument();
    });
  });

  it('closes the invite modal immediately after a successful invite even if the refetch is still pending', async () => {
    let releaseUsersRefetch: () => void = () => {};
    const usersRefetchPromise = new Promise<void>((resolve) => {
      releaseUsersRefetch = () => resolve();
    });

    mockCreateInvitationMutateAsync.mockResolvedValue({
      id: 'inv-2',
      organizationId: 'org-1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      role: 'teacher',
      createdAt: '2026-03-09T10:00:00.000Z',
      expiresAt: '2026-03-12T10:00:00.000Z',
      status: 'Pendiente',
      emailSent: true,
    });
    mockUsersRefetch.mockReturnValue(usersRefetchPromise);

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Invitar usuario' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ada Lovelace' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));

    expect(await screen.findByText('Invitación enviada')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Invitar usuario' })).not.toBeInTheDocument();

    releaseUsersRefetch();
  });

  it('shows invite errors and lets the admin close the modal afterward', async () => {
    const serverMessage = 'El dominio no está permitido';
    mockCreateInvitationMutateAsync.mockRejectedValue(
      trpcError('INTERNAL_SERVER_ERROR', serverMessage)
    );

    render(<OrganizationUsers />);
    fillInviteForm();

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo crear la invitación');
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to create organization invitation',
      expect.any(Error)
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Invitar usuario' })).not.toBeInTheDocument();
    });
  });

  it.each([
    ['CONFLICT', 'Ya hay una invitación activa para este correo.'],
    [
      'SERVICE_UNAVAILABLE',
      'No se pudo enviar el correo de invitación. Comprueba la dirección e inténtalo de nuevo.',
    ],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo crear la invitación'],
  ])('shows the localized invite error for %s', async (code, expected) => {
    const serverMessage = `server invite ${code}`;
    mockCreateInvitationMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<OrganizationUsers />);
    fillInviteForm();

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English invite error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server invite conflict';
    mockCreateInvitationMutateAsync.mockRejectedValue(trpcError('CONFLICT', serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    fireEvent.change(document.getElementById('invite-name')!, {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.change(document.getElementById('invite-email')!, {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There is already an active invitation for this email.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('shows delivery failures for password resets without exposing a manual URL', async () => {
    const serverMessage = 'No se pudo enviar el correo de recuperación.';
    mockGenerateResetTokenMutateAsync.mockRejectedValue(
      trpcError('SERVICE_UNAVAILABLE', serverMessage)
    );

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Restablecer acceso' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generar enlace' }));

    await waitFor(() => {
      expect(mockGenerateResetTokenMutateAsync).toHaveBeenCalledWith({
        email: 'admin@example.com',
      });
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo enviar el correo de recuperación. Inténtalo de nuevo.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Enlace manual')).not.toBeInTheDocument();
  });

  it.each([
    ['SERVICE_UNAVAILABLE', 'No se pudo enviar el correo de recuperación. Inténtalo de nuevo.'],
    ['NOT_FOUND', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['FORBIDDEN', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo generar el enlace de recuperación'],
  ])('shows the localized recovery link error for %s', async (code, expected) => {
    const serverMessage = `server reset ${code}`;
    mockGenerateResetTokenMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer acceso' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generar enlace' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('shows a success notice when the reset email is delivered', async () => {
    mockGenerateResetTokenMutateAsync.mockResolvedValue({
      success: true,
      emailSent: true,
    });

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Restablecer acceso' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generar enlace' }));

    expect(await screen.findByText('Enlace de recuperación enviado')).toBeInTheDocument();
    expect(
      screen.getByText('Se ha enviado un correo de recuperación a admin@example.com.')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Enlace manual')).not.toBeInTheDocument();
  });

  it('shows reset generation errors and allows closing the dialog', async () => {
    const serverMessage = 'No se pudo generar el enlace';
    mockGenerateResetTokenMutateAsync.mockRejectedValue(
      trpcError('INTERNAL_SERVER_ERROR', serverMessage)
    );

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Restablecer acceso' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generar enlace' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo generar el enlace de recuperación'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to generate tenant reset token',
      expect.any(Error)
    );

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { name: 'Enviar enlace de recuperación' })
      ).not.toBeInTheDocument();
    });
  });

  it('shows revoke errors and lets the admin close the dialog', async () => {
    const serverMessage = 'No se pudo revocar la invitación';
    mockRevokeInvitationMutateAsync.mockRejectedValue(trpcError('CONFLICT', serverMessage));

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Revocar invitación' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Revocar invitación' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La organización necesita al menos un administrador.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to delete organization account',
      expect.any(Error)
    );

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Revocar invitación' })).not.toBeInTheDocument();
    });
  });

  it.each([
    ['CONFLICT', 'La organización necesita al menos un administrador.'],
    ['NOT_FOUND', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['FORBIDDEN', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo completar la acción seleccionada'],
  ])('shows the localized revoke error for %s', async (code, expected) => {
    const serverMessage = `server revoke ${code}`;
    mockRevokeInvitationMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Revocar invitación' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Revocar invitación' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('shows noAccess when the member to revoke is already gone', async () => {
    const serverMessage = 'server delete not found';
    mockDeleteUserMutateAsync.mockRejectedValue(trpcError('NOT_FOUND', serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar cuenta' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Eliminar cuenta' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ya no tienes acceso a esta persona o invitación. Recarga la página.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('offers access requests in their own tab with a pending count', () => {
    mockUsePendingUsers.mockReturnValue({
      data: [{ userId: 'p-1', email: 'new@example.com', name: 'New Person', createdAt: null }],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<OrganizationUsers />);

    expect(screen.getByRole('tab', { name: 'Miembros e invitaciones' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.queryByText('new@example.com')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Solicitudes de acceso 1' }));

    expect(screen.getByText('new@example.com')).toBeInTheDocument();
    expect(screen.queryByTestId('users-table')).not.toBeInTheDocument();
  });

  it('refreshes members when returning from the access requests tab', () => {
    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('tab', { name: 'Solicitudes de acceso' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Miembros e invitaciones' }));

    expect(mockUsersRefetch).toHaveBeenCalledTimes(1);
  });

  it('changes a member role after confirmation and keeps the assigned groups', async () => {
    usersQueryState.data = [
      {
        id: 'user-3',
        name: 'Teacher Active',
        email: 'active@example.com',
        isActive: true,
        roles: [{ role: 'teacher', groupIds: ['group-a'] }],
      },
    ];
    mockAssignRoleMutateAsync.mockResolvedValue({ success: true });

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Hacer administrador' }));
    expect(mockAssignRoleMutateAsync).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cambiar rol' })
    );

    await waitFor(() => {
      expect(mockAssignRoleMutateAsync).toHaveBeenCalledWith({
        userId: 'user-3',
        role: 'admin',
        groupIds: ['group-a'],
      });
    });
    expect(await screen.findByText('Rol actualizado')).toBeInTheDocument();
    expect(mockUsersRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows role change failures inside the confirmation', async () => {
    const serverMessage = 'No se puede quitar el último admin';
    mockAssignRoleMutateAsync.mockRejectedValue(trpcError('CONFLICT', serverMessage));

    render(<OrganizationUsers />);

    fireEvent.click(screen.getByRole('button', { name: 'Hacer docente' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cambiar rol' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La organización necesita al menos un administrador.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it.each([
    ['CONFLICT', 'La organización necesita al menos un administrador.'],
    ['NOT_FOUND', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['FORBIDDEN', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo cambiar el rol'],
  ])('shows the localized role change error for %s', async (code, expected) => {
    const serverMessage = `server role ${code}`;
    mockAssignRoleMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Hacer docente' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cambiar rol' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('does not let the signed-in admin change their own role', () => {
    currentUserId = 'user-1';

    render(<OrganizationUsers />);

    expect(screen.getByRole('button', { name: 'Hacer docente' })).toBeDisabled();
  });

  it('resends an invitation by replacing it with a new one', async () => {
    mockRevokeInvitationMutateAsync.mockResolvedValue({ success: true });
    mockCreateInvitationMutateAsync.mockResolvedValue({
      email: 'teacher@example.com',
      emailSent: true,
    });

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar' }));

    expect(await screen.findByText('Invitación enviada')).toBeInTheDocument();
    expect(mockRevokeInvitationMutateAsync).toHaveBeenCalledWith({ invitationId: 'inv-1' });
    expect(mockCreateInvitationMutateAsync).toHaveBeenCalledWith({
      name: 'Teacher Pending',
      email: 'teacher@example.com',
      role: 'teacher',
    });
    expect(mockInvitationsRefetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the invitee data for a retry when the new invitation cannot be sent', async () => {
    mockRevokeInvitationMutateAsync.mockResolvedValue({ success: true });
    const serverMessage = 'El correo no se pudo enviar';
    mockCreateInvitationMutateAsync.mockRejectedValue(
      trpcError('SERVICE_UNAVAILABLE', serverMessage)
    );

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La invitación anterior se ha revocado, pero la nueva no se pudo enviar. Vuelve a enviarla. Motivo: No se pudo enviar el correo de invitación. Comprueba la dirección e inténtalo de nuevo.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Correo electrónico')).toHaveValue('teacher@example.com');
    expect(screen.getByLabelText('Nombre')).toHaveValue('Teacher Pending');
    expect(mockInvitationsRefetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'CONFLICT',
      'La invitación anterior se ha revocado, pero la nueva no se pudo enviar. Vuelve a enviarla. Motivo: Ya hay una invitación activa para este correo.',
    ],
    [
      'TOO_MANY_REQUESTS',
      'La invitación anterior se ha revocado, pero la nueva no se pudo enviar. Vuelve a enviarla. Motivo: Demasiados intentos. Espera unos minutos e inténtalo de nuevo.',
    ],
    [
      'INTERNAL_SERVER_ERROR',
      'La invitación anterior se ha revocado, pero la nueva no se pudo enviar. Vuelve a enviarla. Motivo: No se pudo crear la invitación',
    ],
  ])('shows the localized replacement invitation error for %s', async (code, expected) => {
    mockRevokeInvitationMutateAsync.mockResolvedValue({ success: true });
    const serverMessage = `server resend create ${code}`;
    mockCreateInvitationMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('leaves the invitation alone when it cannot be revoked for a resend', async () => {
    const serverMessage = 'No disponible';
    mockRevokeInvitationMutateAsync.mockRejectedValue(trpcError('FORBIDDEN', serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar' }));

    expect(await screen.findByText('No se pudo reenviar la invitación')).toBeInTheDocument();
    expect(
      await screen.findByText('Ya no tienes acceso a esta persona o invitación. Recarga la página.')
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockCreateInvitationMutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_FOUND', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['FORBIDDEN', 'Ya no tienes acceso a esta persona o invitación. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo crear la invitación'],
  ])('shows the localized resend revoke error for %s', async (code, expected) => {
    const serverMessage = `server resend revoke ${code}`;
    mockRevokeInvitationMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<OrganizationUsers />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar' }));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockCreateInvitationMutateAsync).not.toHaveBeenCalled();
  });
});

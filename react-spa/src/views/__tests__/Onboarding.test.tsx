import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Onboarding } from '../Onboarding';
import { setClassroomPathTestLocale } from '../../test/locale';

const mockCreateOrg = vi.fn();
const mockCreateCheckout = vi.fn();
const mockCreateManualRequest = vi.fn();
const mockWaitForInv = vi.fn();
const mockLogout = vi.fn();
const mockReportError = vi.fn();

function trpcError(code: string, message: string) {
  const error = new Error(message) as Error & { data?: { code: string } };
  error.data = { code };
  return error;
}

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

let mockPolicy = {
  allowSelfServiceOrgs: true,
  allowOrgDirectory: true,
  billingMode: 'stripe',
};
let mockOrganizations = [{ id: 'org_1', name: 'Org 1' }];
let mockOrganizationsPending = false;
let mockOrganizationsError = false;
let mockCheckoutPending = false;
let mockManualRequestPending = false;
let mockWaitPending = false;

vi.mock('../../lib/hooks', () => ({
  useOnboardingStatus: () => ({
    data: {
      policy: mockPolicy,
    },
  }),
  useCreateOrganization: () => ({
    mutate: mockCreateOrg,
    isPending: false,
    error: null,
  }),
  useCreateBillingCheckout: () => ({
    mutate: mockCreateCheckout,
    isPending: mockCheckoutPending,
    error: null,
  }),
  useCreateManualBillingRequest: () => ({
    mutate: mockCreateManualRequest,
    isPending: mockManualRequestPending,
    error: null,
  }),
  useListOrganizations: () => ({
    data: mockOrganizations,
    isPending: mockOrganizationsPending,
    isError: mockOrganizationsError,
    error: null,
  }),
  useWaitForInvitation: () => ({
    mutate: mockWaitForInv,
    isPending: mockWaitPending,
    error: null,
  }),
}));

describe('Onboarding View', () => {
  const mockOnOrgCreated = vi.fn();
  const mockOnWaitClick = vi.fn();

  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    mockPolicy = {
      allowSelfServiceOrgs: true,
      allowOrgDirectory: true,
      billingMode: 'stripe',
    };
    mockOrganizations = [{ id: 'org_1', name: 'Org 1' }];
    mockOrganizationsPending = false;
    mockOrganizationsError = false;
    mockCheckoutPending = false;
    mockManualRequestPending = false;
    mockWaitPending = false;
  });

  it('asks how the person will use ClassroomPath before showing any pricing', () => {
    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);

    expect(screen.getByText(/Te damos la bienvenida a ClassroomPath/i)).toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-governance-illustration')).not.toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(
      screen.getByRole('button', { name: /Unirme a mi centro como docente/ })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dar de alta un centro nuevo/ })).toBeInTheDocument();
    expect(screen.queryByText('Contratar cuota anual')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-org-name')).not.toBeInTheDocument();
  });

  it('guides teachers to the invitation link without pricing', () => {
    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-teacher'));

    expect(screen.getByRole('heading', { name: 'Únete a tu centro' })).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-join-steps')).toHaveTextContent(
      /Abre el enlace del correo de invitación/
    );
    expect(screen.queryByText('Contratar cuota anual')).not.toBeInTheDocument();
    expect(screen.queryByText('Empezar piloto')).not.toBeInTheDocument();
    expect(screen.queryByText('Pedir alta')).not.toBeInTheDocument();
  });

  it('switches between both paths in one click and drops the previous error', () => {
    render(
      <Onboarding
        paidPlansOpen={false}
        onOrgCreated={mockOnOrgCreated}
        onWaitClick={mockOnWaitClick}
      />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.queryByText('Contratar cuota anual')).not.toBeInTheDocument();
    expect(screen.queryByText('Empezar piloto')).not.toBeInTheDocument();
    expect(screen.getByText('Pedir alta')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Pedir alta'));
    expect(screen.getByText('Introduce un nombre para la organización')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('onboarding-switch-path'));
    expect(screen.getByTestId('onboarding-join-steps')).toBeInTheDocument();
    expect(screen.queryByText('Introduce un nombre para la organización')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('onboarding-switch-path'));
    expect(screen.getByTestId('onboarding-org-name')).toBeInTheDocument();
  });

  it('goes straight to billing for an organization that has to renew', () => {
    render(
      <Onboarding
        initialOrgName="Centro Demo"
        onOrgCreated={mockOnOrgCreated}
        onWaitClick={mockOnWaitClick}
      />
    );

    expect(screen.getByTestId('onboarding-org-name')).toHaveValue('Centro Demo');
    expect(screen.queryByTestId('onboarding-choose-teacher')).not.toBeInTheDocument();
  });

  it('shows organization name and classroom count inputs by default with value 1', () => {
    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.getByPlaceholderText('Ej: Colegio San José')).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-classrooms')).toHaveValue(1);
  });

  it('hides online annual checkout in manual_only policy while keeping the classroom field', () => {
    mockPolicy = {
      allowSelfServiceOrgs: true,
      allowOrgDirectory: true,
      billingMode: 'manual_only',
    };
    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.getByTestId('onboarding-classrooms')).toHaveValue(1);
    expect(screen.queryByTestId('onboarding-start-annual')).not.toBeInTheDocument();
  });

  it('should start annual checkout with valid organization data', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    fireEvent.change(screen.getByPlaceholderText('Ej: Colegio San José'), {
      target: { value: 'Test Org' },
    });
    fireEvent.change(screen.getByTestId('onboarding-classrooms'), {
      target: { value: '12' },
    });
    fireEvent.click(screen.getByText('Contratar cuota anual'));

    expect(mockCreateCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'annual',
        organizationName: 'Test Org',
        classrooms: 12,
      }),
      expect.anything()
    );
  });

  it('does not offer a pilot checkout and keeps the annual fee button when paid plans are open', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.queryByText('Empezar piloto')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-start-pilot')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Contratar cuota anual' })).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-start-annual')).toBeInTheDocument();
    expect(mockCreateCheckout).not.toHaveBeenCalled();
  });

  it('should show error if organization name is empty', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    fireEvent.click(screen.getByText('Contratar cuota anual'));

    expect(screen.getByText('Introduce un nombre para la organización')).toBeInTheDocument();
    expect(mockCreateCheckout).not.toHaveBeenCalled();
  });

  it('validates the classroom count before starting checkout', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    fireEvent.change(screen.getByPlaceholderText('Ej: Colegio San José'), {
      target: { value: 'Invalid Classrooms Org' },
    });
    fireEvent.change(screen.getByTestId('onboarding-classrooms'), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByText('Contratar cuota anual'));

    expect(screen.getByText('Indica al menos un aula')).toBeInTheDocument();
    expect(mockCreateCheckout).not.toHaveBeenCalled();
  });

  it('submits a free classroom request with one classroom while paid plans are closed', () => {
    render(
      <Onboarding
        paidPlansOpen={false}
        onOrgCreated={mockOnOrgCreated}
        onWaitClick={mockOnWaitClick}
      />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.queryByTestId('onboarding-classrooms')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-start-annual')).not.toBeInTheDocument();
    expect(screen.getByTestId('onboarding-free-classroom')).toHaveTextContent(
      'Un aula gratis, hasta 30 equipos.'
    );
    expect(
      screen.getByText(/¿Necesitas más aulas\? Todavía no están disponibles\./)
    ).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Ej: Colegio San José'), {
      target: { value: 'Free School' },
    });
    fireEvent.click(screen.getByText('Pedir alta'));

    expect(mockCreateManualRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'free_classroom',
        organizationName: 'Free School',
        classrooms: 1,
      }),
      expect.anything()
    );
  });

  it('submits an annual request when more than one classroom is requested and paid plans are open', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));
    expect(screen.getByTestId('onboarding-classrooms')).toHaveValue(1);

    fireEvent.change(screen.getByPlaceholderText('Ej: Colegio San José'), {
      target: { value: 'Medium School' },
    });
    fireEvent.change(screen.getByTestId('onboarding-classrooms'), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByText('Pedir alta'));

    expect(mockCreateManualRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'annual',
        organizationName: 'Medium School',
        classrooms: 5,
      }),
      expect.anything()
    );
  });

  it('disables the sign-up request above 25 classrooms and offers the contact address', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));
    fireEvent.change(screen.getByTestId('onboarding-classrooms'), {
      target: { value: '26' },
    });

    expect(screen.getByTestId('onboarding-request-public-center')).toBeDisabled();
    const contact = screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL });
    expect(contact).toHaveAttribute('href', `mailto:${PUBLIC_CONTACT_EMAIL}`);
    expect(screen.getByText(/Para más de 25 aulas/)).toBeInTheDocument();
    expect(mockCreateManualRequest).not.toHaveBeenCalled();
  });

  it('shows the manual-request success notice when the mutation succeeds', async () => {
    mockCreateManualRequest.mockImplementation((_input, options) => {
      options?.onSuccess?.();
    });

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    fireEvent.change(screen.getByPlaceholderText('Ej: Colegio San José'), {
      target: { value: 'Centro publico' },
    });
    fireEvent.click(screen.getByText('Pedir alta'));

    expect(
      await screen.findByText(
        'Solicitud enviada. La revisamos a mano y te avisaremos por correo en 24–48 h laborables.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Guía de instalación' })).toHaveAttribute(
      'href',
      '/guia-instalacion.html'
    );
  });

  it('should call onWaitClick when Solicitar acceso is clicked', async () => {
    vi.mocked(mockWaitForInv).mockImplementation((_data, options) => {
      options?.onSuccess?.();
    });

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-teacher'));

    await waitFor(() => {
      const select = screen.getByTestId('onboarding-target-org') as HTMLSelectElement;
      expect(select.value).toBe('org_1');
    });

    fireEvent.click(screen.getByText('Solicitar acceso'));

    expect(mockWaitForInv).toHaveBeenCalled();
    expect(mockOnWaitClick).toHaveBeenCalled();
  });

  it('requires selecting an organization when directory access is enabled', () => {
    mockOrganizations = [
      { id: 'org_1', name: 'Org 1' },
      { id: 'org_2', name: 'Org 2' },
    ];

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-teacher'));

    fireEvent.click(screen.getByTestId('onboarding-wait-invite'));

    expect(
      screen.getByText('Selecciona una organización para solicitar acceso')
    ).toBeInTheDocument();
    expect(mockWaitForInv).not.toHaveBeenCalled();
  });

  it('shows wait errors, supports manual organization selection, and renders logout when provided', async () => {
    mockOrganizations = [
      { id: 'org_1', name: 'Org 1' },
      { id: 'org_2', name: 'Org 2' },
    ];
    mockOrganizationsError = true;
    const serverMessage = 'Error de invitación';
    mockWaitForInv.mockImplementation((_input, options) => {
      options?.onError?.(trpcError('BAD_REQUEST', serverMessage));
    });

    render(
      <Onboarding
        onOrgCreated={mockOnOrgCreated}
        onWaitClick={mockOnWaitClick}
        onLogout={mockLogout}
      />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-teacher'));

    fireEvent.change(screen.getByTestId('onboarding-target-org'), {
      target: { value: 'org_2' },
    });
    fireEvent.click(screen.getByTestId('onboarding-wait-invite'));

    expect(mockWaitForInv).toHaveBeenCalledWith(
      { targetOrganizationId: 'org_2' },
      expect.anything()
    );
    expect(
      await screen.findByText(
        'No hemos encontrado una organización a la que unirte. Pide una invitación a tu centro.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to wait for invitation',
      expect.any(Error),
      expect.objectContaining({ action: 'onboarding-wait' })
    );
    expect(screen.getByText('No se pudieron cargar las organizaciones.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['BAD_REQUEST', 'Revisa los datos. El pago en línea admite hasta 100 aulas.'],
    ['PRECONDITION_FAILED', 'El pago en línea todavía no está disponible.'],
    ['FORBIDDEN', 'Verifica tu correo antes de continuar.'],
    ['CONFLICT', 'Tu cuenta ya pertenece a un centro. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo iniciar el pago'],
  ])('shows the localized checkout error for %s', async (code, expected) => {
    const serverMessage = `server checkout ${code}`;
    const error = trpcError(code, serverMessage);
    mockCreateCheckout.mockImplementation((_input, options) => options?.onError?.(error));

    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));
    fireEvent.change(screen.getByTestId('onboarding-org-name'), {
      target: { value: 'Centro Secreto' },
    });
    fireEvent.click(screen.getByTestId('onboarding-start-annual'));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to start billing checkout',
      error,
      expect.objectContaining({ action: 'onboarding-checkout' })
    );
    expect(JSON.stringify(mockReportError.mock.calls[0])).not.toContain('Centro Secreto');
  });

  it.each([
    ['BAD_REQUEST', 'Revisa el nombre del centro y el número de aulas.'],
    ['FORBIDDEN', 'Verifica tu correo antes de continuar.'],
    ['CONFLICT', 'Tu cuenta ya pertenece a un centro. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo enviar la solicitud'],
  ])('shows the localized manual request error for %s', async (code, expected) => {
    const serverMessage = `server manual ${code}`;
    const error = trpcError(code, serverMessage);
    mockCreateManualRequest.mockImplementation((_input, options) => options?.onError?.(error));

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));
    fireEvent.change(screen.getByTestId('onboarding-org-name'), {
      target: { value: 'Centro Secreto' },
    });
    fireEvent.click(screen.getByTestId('onboarding-request-public-center'));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to send manual onboarding request',
      error,
      expect.objectContaining({ action: 'onboarding-manual-request' })
    );
    expect(JSON.stringify(mockReportError.mock.calls[0])).not.toContain('Centro Secreto');
  });

  it.each([
    [
      'BAD_REQUEST',
      'No hemos encontrado una organización a la que unirte. Pide una invitación a tu centro.',
    ],
    [
      'NOT_FOUND',
      'No hemos encontrado una organización a la que unirte. Pide una invitación a tu centro.',
    ],
    ['FORBIDDEN', 'Verifica tu correo antes de continuar.'],
    ['CONFLICT', 'Tu cuenta ya pertenece a un centro. Recarga la página.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo procesar la solicitud'],
  ])('shows the localized wait-for-invitation error for %s', async (code, expected) => {
    const serverMessage = `server wait ${code}`;
    const error = trpcError(code, serverMessage);
    mockWaitForInv.mockImplementation((_input, options) => options?.onError?.(error));

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-teacher'));
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-target-org')).toHaveValue('org_1');
    });
    fireEvent.click(screen.getByTestId('onboarding-wait-invite'));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to wait for invitation',
      error,
      expect.objectContaining({ action: 'onboarding-wait' })
    );
  });

  it('uses the English onboarding error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server checkout invalid';
    const error = trpcError('BAD_REQUEST', serverMessage);
    mockCreateCheckout.mockImplementation((_input, options) => options?.onError?.(error));

    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));
    fireEvent.change(screen.getByTestId('onboarding-org-name'), {
      target: { value: 'English School' },
    });
    fireEvent.click(screen.getByTestId('onboarding-start-annual'));

    expect(
      await screen.findByText(
        'Check the details. Online payment is available for up to 100 classrooms.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });
});

describe('Onboarding policy UI', () => {
  const mockOnOrgCreated = vi.fn();
  const mockOnWaitClick = vi.fn();

  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    mockPolicy = {
      allowSelfServiceOrgs: true,
      allowOrgDirectory: true,
      billingMode: 'stripe',
    };
    mockOrganizations = [{ id: 'org_1', name: 'Org 1' }];
    mockOrganizationsPending = false;
    mockOrganizationsError = false;
  });

  it('hides self-service organization creation when policy disables it', () => {
    mockPolicy = {
      allowSelfServiceOrgs: false,
      allowOrgDirectory: false,
      billingMode: 'manual_only',
    };
    mockOrganizations = [];

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.queryByText('Crear mi organización')).not.toBeInTheDocument();
    expect(screen.queryByText('Contratar cuota anual')).not.toBeInTheDocument();
    expect(screen.getByText('Pedir alta')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('onboarding-switch-path'));
    expect(screen.queryByTestId('onboarding-target-org')).not.toBeInTheDocument();
    expect(screen.getByTestId('onboarding-access-policy')).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-wait-invite')).toBeInTheDocument();
  });

  it('does not enumerate organizations when directory discovery is disabled', () => {
    mockPolicy = {
      allowSelfServiceOrgs: false,
      allowOrgDirectory: false,
      billingMode: 'manual_only',
    };
    mockOrganizations = [];
    vi.mocked(mockWaitForInv).mockImplementation((_input, options) => {
      options?.onSuccess?.();
    });

    render(<Onboarding onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />);
    fireEvent.click(screen.getByTestId('onboarding-choose-teacher'));

    fireEvent.click(screen.getByTestId('onboarding-wait-invite'));

    expect(mockWaitForInv).toHaveBeenCalledWith(undefined, expect.anything());
    expect(mockOnWaitClick).toHaveBeenCalled();
  });

  it('keeps checkout and invitation paths visible when the server policy enables them and paid plans are open', () => {
    render(
      <Onboarding paidPlansOpen onOrgCreated={mockOnOrgCreated} onWaitClick={mockOnWaitClick} />
    );
    fireEvent.click(screen.getByTestId('onboarding-choose-school'));

    expect(screen.getByText('Contratar cuota anual')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('onboarding-switch-path'));
    expect(screen.getByTestId('onboarding-target-org')).toBeInTheDocument();
    expect(screen.getByText('Org 1')).toBeInTheDocument();
  });
});

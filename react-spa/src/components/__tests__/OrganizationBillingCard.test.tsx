import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setClassroomPathTestLocale } from '../../test/locale';

const mockStatus = vi.fn();
const mockClassrooms = vi.fn();
const checkoutMutate = vi.fn();
const manualMutate = vi.fn();
const mockReportError = vi.fn();

function trpcError(code: string, message: string) {
  const error = new Error(message) as Error & { data?: { code: string } };
  error.data = { code };
  return error;
}

vi.mock('../../lib/hooks', () => ({
  useOnboardingStatus: () => mockStatus(),
  useCreateBillingCheckout: () => ({ mutate: checkoutMutate, isPending: false }),
  useCreateManualBillingRequest: () => ({ mutate: manualMutate, isPending: false }),
}));

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: { classrooms: { list: { useQuery: () => mockClassrooms() } } },
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

import { OrganizationBillingCard } from '../OrganizationBillingCard';

function status(overrides: {
  role?: string;
  billing?: Record<string, unknown>;
  billingMode?: string;
}) {
  return {
    data: {
      organization: { id: 'org-1', name: 'North School', role: overrides.role ?? 'admin' },
      policy: { billingMode: overrides.billingMode ?? 'manual' },
      billing: {
        hasActiveEntitlement: true,
        status: 'active',
        productKind: 'annual',
        classroomLimit: 12,
        currentPeriodEnd: '2027-03-15T12:00:00.000Z',
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        expiresAt: null,
        ...overrides.billing,
      },
    },
  };
}

describe('OrganizationBillingCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStatus.mockReturnValue(status({}));
    mockClassrooms.mockReturnValue({ data: [{ id: 'a' }, { id: 'b' }] });
  });

  it('shows organization, plan, status, renewal date and classroom usage', () => {
    render(<OrganizationBillingCard />);

    expect(screen.getByText('North School')).toBeInTheDocument();
    expect(screen.getByText('Annual subscription')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Renews on')).toBeInTheDocument();
    expect(screen.getByText('03/15/2027')).toBeInTheDocument();
    expect(screen.getByText('2 / 12 classrooms')).toBeInTheDocument();
  });

  it.each([
    [
      { status: 'grace_period', graceEndsAt: '2027-04-01T12:00:00.000Z' },
      'Grace period',
      'Grace period ends on',
    ],
    [{ cancelAtPeriodEnd: true }, 'Cancels at period end', 'Ends on'],
    [
      { productKind: 'pilot', currentPeriodEnd: null, expiresAt: '2027-02-01T12:00:00.000Z' },
      'Active',
      'Expires on',
    ],
  ])('labels the relevant date for %j', (billing, statusLabel, dateLabel) => {
    mockStatus.mockReturnValue(status({ billing }));

    render(<OrganizationBillingCard />);

    expect(screen.getByText(statusLabel)).toBeInTheDocument();
    expect(screen.getByText(dateLabel)).toBeInTheDocument();
  });

  it('renders nothing for non administrators', () => {
    mockStatus.mockReturnValue(status({ role: 'teacher' }));

    const { container } = render(<OrganizationBillingCard />);

    expect(container).toBeEmptyDOMElement();
  });

  it('sends a manual renewal request and confirms it', () => {
    manualMutate.mockImplementation((_input, options) => options.onSuccess());
    render(<OrganizationBillingCard />);

    fireEvent.change(screen.getByLabelText('Classrooms to contract'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request renewal or expansion' }));

    expect(manualMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationName: 'North School',
        classrooms: 20,
        kind: 'public_campaign',
      }),
      expect.anything()
    );
    expect(screen.getByRole('status')).toHaveTextContent('Request sent');
  });

  it('shows the localized error when the manual request fails', () => {
    const serverMessage = 'boom';
    const error = trpcError('BAD_REQUEST', serverMessage);
    manualMutate.mockImplementation((_input, options) => options.onError(error));
    render(<OrganizationBillingCard />);

    fireEvent.click(screen.getByRole('button', { name: 'Request renewal or expansion' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Check the school name and the number of classrooms.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to send manual renewal request',
      error,
      expect.objectContaining({ action: 'organization-billing-manual-request' })
    );
    expect(JSON.stringify(mockReportError.mock.calls[0])).not.toContain('North School');
  });

  it.each([
    ['BAD_REQUEST', 'Revisa el nombre del centro y el número de aulas.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo enviar la solicitud'],
  ])('shows the localized manual renewal error for %s', (code, expected) => {
    setClassroomPathTestLocale('es');
    const serverMessage = `server manual ${code}`;
    manualMutate.mockImplementation((_input, options) =>
      options.onError(trpcError(code, serverMessage))
    );
    render(<OrganizationBillingCard />);

    fireEvent.click(screen.getByRole('button', { name: 'Solicitar renovación o ampliación' }));

    expect(screen.getByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it.each([
    ['BAD_REQUEST', 'Revisa los datos. El pago en línea admite hasta 100 aulas.'],
    ['PRECONDITION_FAILED', 'El pago en línea todavía no está disponible.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo iniciar el pago'],
  ])('shows the localized online renewal error for %s', (code, expected) => {
    setClassroomPathTestLocale('es');
    mockStatus.mockReturnValue(status({ billingMode: 'stripe' }));
    const serverMessage = `server checkout ${code}`;
    checkoutMutate.mockImplementation((_input, options) =>
      options.onError(trpcError(code, serverMessage))
    );
    render(<OrganizationBillingCard />);

    fireEvent.click(screen.getByRole('button', { name: 'Renovar o ampliar en línea' }));

    expect(screen.getByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('rejects an invalid classroom count without calling the API', () => {
    render(<OrganizationBillingCard />);

    fireEvent.change(screen.getByLabelText('Classrooms to contract'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request renewal or expansion' }));

    expect(manualMutate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('starts an online checkout when the deployment supports it', () => {
    mockStatus.mockReturnValue(status({ billingMode: 'stripe' }));
    render(<OrganizationBillingCard />);

    fireEvent.click(screen.getByRole('button', { name: 'Renew or expand online' }));

    expect(checkoutMutate).toHaveBeenCalledWith(
      { organizationName: 'North School', classrooms: 12, kind: 'annual' },
      expect.anything()
    );
  });
});

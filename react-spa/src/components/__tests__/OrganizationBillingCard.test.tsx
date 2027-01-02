import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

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

  it('shows only the contact link while paid plans are closed', () => {
    render(<OrganizationBillingCard paidPlansOpen={false} />);

    expect(screen.getByText('North School')).toBeInTheDocument();
    expect(screen.getByText('2 / 12 classrooms')).toBeInTheDocument();
    const contactLink = screen.getByRole('link', { name: 'Write to us' });
    expect(contactLink).toHaveAttribute('href', 'mailto:hola@classroompath.eu');
    expect(contactLink.closest('p')).toHaveTextContent('Need more classrooms? Write to us.');
    expect(screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.queryByLabelText('Classrooms to contract')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/invoice/i)).not.toBeInTheDocument();
  });

  it('shows the closed subscription copy in Spanish', () => {
    setClassroomPathTestLocale('es');
    mockStatus.mockReturnValue(status({ billingMode: 'stripe' }));
    render(<OrganizationBillingCard paidPlansOpen={false} />);

    const contactLink = screen.getByRole('link', { name: 'Escríbenos' });
    expect(contactLink).toHaveAttribute('href', 'mailto:hola@classroompath.eu');
    expect(contactLink.closest('p')).toHaveTextContent('¿Necesitas más aulas? Escríbenos.');
    expect(screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/Pago en línea/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/factura/i)).not.toBeInTheDocument();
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

  it('shows the expansion form by default with the new price line', () => {
    manualMutate.mockImplementation((_input, options) => options.onSuccess());
    render(<OrganizationBillingCard />);

    expect(screen.getByLabelText('Classrooms to contract')).toHaveValue(12);
    expect(
      screen.getByRole('button', { name: 'Request renewal or expansion' })
    ).toBeInTheDocument();
  });

  it('sends a manual renewal request and confirms it', () => {
    manualMutate.mockImplementation((_input, options) => options.onSuccess());
    render(<OrganizationBillingCard paidPlansOpen />);

    fireEvent.change(screen.getByLabelText('Classrooms to contract'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request renewal or expansion' }));

    expect(manualMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationName: 'North School',
        classrooms: 20,
        kind: 'annual',
      }),
      expect.anything()
    );
    expect(screen.getByRole('status')).toHaveTextContent('Request sent');
    expect(
      screen.getByText(
        'Up to 25 classrooms: €590 a year (+ VAT). We review your request and email you within 24–48 business hours to confirm activation and the invoice.'
      )
    ).toBeInTheDocument();
  });

  it('uses the current limit as the initial value and rejects more than 25 classrooms', () => {
    render(<OrganizationBillingCard paidPlansOpen />);

    expect(screen.getByLabelText('Classrooms to contract')).toHaveValue(12);
    fireEvent.change(screen.getByLabelText('Classrooms to contract'), { target: { value: '26' } });

    expect(screen.getByRole('button', { name: 'Request renewal or expansion' })).toBeDisabled();
    expect(screen.getByText(/For more than 25 classrooms/)).toBeInTheDocument();
    fireEvent.submit(screen.getByLabelText('Classrooms to contract').closest('form')!);
    expect(manualMutate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Up to 25 classrooms per school. For more, request a quote.'
    );
  });

  it('shows the localized error when the manual request fails', () => {
    const serverMessage = 'boom';
    const error = trpcError('BAD_REQUEST', serverMessage);
    manualMutate.mockImplementation((_input, options) => options.onError(error));
    render(<OrganizationBillingCard paidPlansOpen />);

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
    render(<OrganizationBillingCard paidPlansOpen />);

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
    render(<OrganizationBillingCard paidPlansOpen />);

    fireEvent.click(screen.getByRole('button', { name: 'Renovar o ampliar en línea' }));

    expect(screen.getByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('rejects an invalid classroom count without calling the API', () => {
    render(<OrganizationBillingCard paidPlansOpen />);

    fireEvent.change(screen.getByLabelText('Classrooms to contract'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request renewal or expansion' }));

    expect(manualMutate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('starts an online checkout when the deployment supports it', () => {
    mockStatus.mockReturnValue(status({ billingMode: 'stripe' }));
    render(<OrganizationBillingCard paidPlansOpen />);

    fireEvent.click(screen.getByRole('button', { name: 'Renew or expand online' }));

    expect(checkoutMutate).toHaveBeenCalledWith(
      { organizationName: 'North School', classrooms: 12, kind: 'annual' },
      expect.anything()
    );
  });
});

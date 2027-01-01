import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Waiting } from '../Waiting';
import { setClassroomPathTestLocale } from '../../test/locale';

// Mock the hooks
const mockRefetch = vi.fn();
const mockCancelMutate = vi.fn();
const mockOnboardingStatus = vi.fn(() => ({
  data: null as {
    hasMembership: boolean;
    isWaiting: boolean;
    organization: null;
    platformAdmin: boolean;
    billing: null;
  } | null,
  refetch: mockRefetch,
  isFetching: false,
}));

vi.mock('../../lib/hooks', () => ({
  useOnboardingStatus: () => mockOnboardingStatus(),
  useCreateOrganization: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
  useWaitForInvitation: () => ({
    mutate: mockCancelMutate,
    isPending: false,
    error: null,
  }),
  useCancelWaiting: () => ({
    mutate: mockCancelMutate,
    isPending: false,
  }),
}));

describe('Waiting View', () => {
  const mockOnStatusChange = vi.fn();
  const mockOnCancelSuccess = vi.fn();

  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    mockOnboardingStatus.mockReturnValue({
      data: null,
      refetch: mockRefetch,
      isFetching: false,
    });
  });

  it('should render waiting message', () => {
    render(<Waiting onStatusChange={mockOnStatusChange} onCancelSuccess={mockOnCancelSuccess} />);

    expect(screen.getByText('Esperando invitación')).toBeInTheDocument();
    expect(screen.queryByTestId('waiting-room-illustration')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Un administrador de tu institución debe añadirte/)
    ).toBeInTheDocument();

    const steps = screen.getByTestId('waiting-steps');
    expect(steps.tagName).toBe('OL');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Solicitud enviada');
    expect(items[0]).not.toHaveAttribute('aria-current');
    expect(items[1]).toHaveTextContent('Tu centro te añade');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items[2]).toHaveTextContent('Entras en el panel');
    expect(items[2]).not.toHaveAttribute('aria-current');
    expect(screen.getByText('Verificar ahora')).toBeInTheDocument();
    expect(screen.getByText('Cancelar solicitud')).toBeInTheDocument();
  });

  it('renders the three waiting steps in English', () => {
    setClassroomPathTestLocale('en');
    render(<Waiting onStatusChange={mockOnStatusChange} onCancelSuccess={mockOnCancelSuccess} />);

    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Request sent');
    expect(items[1]).toHaveTextContent('Your school adds you');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items[2]).toHaveTextContent('You enter the dashboard');
  });

  it('should call refetch when "Verificar ahora" is clicked', () => {
    render(<Waiting onStatusChange={mockOnStatusChange} onCancelSuccess={mockOnCancelSuccess} />);

    fireEvent.click(screen.getByText('Verificar ahora'));

    expect(mockRefetch).toHaveBeenCalled();
  });

  it('should call cancel mutation when "Cancelar solicitud" is clicked', () => {
    render(<Waiting onStatusChange={mockOnStatusChange} onCancelSuccess={mockOnCancelSuccess} />);

    fireEvent.click(screen.getByText('Cancelar solicitud'));

    expect(mockCancelMutate).toHaveBeenCalled();
  });

  it('should call onStatusChange if data says hasMembership', () => {
    mockOnboardingStatus.mockReturnValue({
      data: {
        hasMembership: true,
        isWaiting: false,
        organization: null,
        platformAdmin: false,
        billing: null,
      },
      refetch: mockRefetch,
      isFetching: false,
    });

    render(<Waiting onStatusChange={mockOnStatusChange} onCancelSuccess={mockOnCancelSuccess} />);

    expect(mockOnStatusChange).toHaveBeenCalled();
  });
});

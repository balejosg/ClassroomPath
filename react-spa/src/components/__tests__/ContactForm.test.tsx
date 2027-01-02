import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ContactForm } from '../ContactForm';
import { setClassroomPathTestLocale } from '../../test/locale';

const CONTACT_EMAIL = 'hola@classroompath.eu';

const { mockContactSubmit } = vi.hoisted(() => ({
  mockContactSubmit: vi.fn(),
}));

vi.mock('../../lib/cp-trpc', () => ({
  cpTrpc: {
    contact: {
      submit: {
        mutate: mockContactSubmit,
      },
    },
  },
}));

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ana' } });
  fireEvent.change(screen.getByLabelText('School'), { target: { value: 'IES Test' } });
  fireEvent.change(screen.getByLabelText('Contact email'), {
    target: { value: 'ana@ies.es' },
  });
}

function submitForm() {
  const button = screen.getByRole('button', { name: /Send request/i });
  fireEvent.submit(button.closest('form')!);
}

describe('ContactForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setClassroomPathTestLocale('en');
  });

  it('renders all required fields', () => {
    render(<ContactForm />);

    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('School')).toBeInTheDocument();
    expect(screen.getByLabelText('Contact email')).toBeInTheDocument();
    expect(screen.getByLabelText('Classrooms (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Technical owner (optional)')).toBeInTheDocument();
    expect(
      screen.queryByLabelText('Do you need an implementation partner?')
    ).not.toBeInTheDocument();
  });

  it('renders only More classrooms and Demo while paid plans are closed', () => {
    render(<ContactForm paidPlansOpen={false} />);

    expect(screen.getByLabelText('What do you need?')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'More classrooms' })).toHaveValue('quote');
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Remote session' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send request/i })).toBeInTheDocument();
  });

  it('labels the closed quote option as Más aulas in Spanish', () => {
    setClassroomPathTestLocale('es');
    render(<ContactForm paidPlansOpen={false} />);

    expect(screen.getByLabelText('¿Qué necesitas?')).toBeInTheDocument();
    const option = screen.getByRole('option', { name: 'Más aulas' }) as HTMLOptionElement;
    expect(option.value).toBe('quote');
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();
  });

  it('offers school plan/quote and Demo options without remote session when paid plans are open', () => {
    render(<ContactForm paidPlansOpen />);

    expect(screen.getByRole('option', { name: 'School plan or quote' })).toHaveValue('quote');
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Remote session' })).not.toBeInTheDocument();
  });

  it('labels the plan option in Spanish without a remote session option', () => {
    setClassroomPathTestLocale('es');
    render(<ContactForm paidPlansOpen />);

    expect(screen.getByRole('option', { name: 'Plan de centro o presupuesto' })).toHaveValue(
      'quote'
    );
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();
  });

  it('applies prefill values when the sequence changes and keeps them editable', () => {
    const { rerender } = render(
      <ContactForm paidPlansOpen prefill={{ classrooms: '10', intent: 'quote', seq: 1 }} />
    );

    const classroomsInput = screen.getByLabelText('Classrooms (optional)') as HTMLInputElement;
    expect(classroomsInput).toHaveValue(10);
    expect(screen.getByLabelText('What do you need?')).toHaveValue('quote');

    fireEvent.change(classroomsInput, { target: { value: '4' } });
    expect(classroomsInput).toHaveValue(4);

    rerender(<ContactForm paidPlansOpen prefill={{ classrooms: '25', intent: 'quote', seq: 2 }} />);
    expect(screen.getByLabelText('Classrooms (optional)')).toHaveValue(25);
    expect(screen.getByLabelText('What do you need?')).toHaveValue('quote');
  });

  it('returns from the sent state to the prefilled form when the sequence changes', async () => {
    mockContactSubmit.mockResolvedValue(undefined);
    const { rerender } = render(<ContactForm paidPlansOpen />);
    fillRequiredFields();
    submitForm();
    await waitFor(() => {
      expect(screen.getByText('Request sent')).toBeInTheDocument();
    });

    rerender(<ContactForm paidPlansOpen prefill={{ classrooms: '3', intent: 'quote', seq: 1 }} />);

    expect(screen.queryByText('Request sent')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Classrooms (optional)')).toHaveValue(3);
  });

  it('updates field values when the user types', () => {
    render(<ContactForm />);

    const nameInput = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Ana García' } });
    expect(nameInput.value).toBe('Ana García');

    const emailInput = screen.getByLabelText('Contact email') as HTMLInputElement;
    fireEvent.change(emailInput, { target: { value: 'ana@ies.es' } });
    expect(emailInput.value).toBe('ana@ies.es');
  });

  it('shows the sending state and only shows sent after the mutation resolves', async () => {
    let resolveMutation!: () => void;
    mockContactSubmit.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveMutation = resolve;
        })
    );

    render(<ContactForm paidPlansOpen />);
    fillRequiredFields();
    fireEvent.change(screen.getByLabelText('Classrooms (optional)'), {
      target: { value: '12' },
    });
    fireEvent.change(screen.getByLabelText('Technical owner (optional)'), {
      target: { value: 'Equipo TIC' },
    });
    fireEvent.change(screen.getByLabelText('What do you need?'), {
      target: { value: 'demo' },
    });

    submitForm();

    expect(screen.getByRole('button', { name: /Sending/i })).toBeDisabled();
    expect(screen.queryByText('Request sent')).not.toBeInTheDocument();
    expect(mockContactSubmit).toHaveBeenCalledWith({
      name: 'Ana',
      center: 'IES Test',
      email: 'ana@ies.es',
      classrooms: 12,
      technicalOwner: 'Equipo TIC',
      intent: 'demo',
    });

    resolveMutation();

    await waitFor(() => {
      expect(screen.getByText('Request sent')).toBeInTheDocument();
    });
  });

  it('shows an English alert with the mailto address and keeps the fields when the request fails', async () => {
    mockContactSubmit.mockRejectedValue(new Error('email unavailable'));
    setClassroomPathTestLocale('en');

    render(<ContactForm />);
    fillRequiredFields();
    fireEvent.change(screen.getByLabelText('Classrooms (optional)'), {
      target: { value: '12' },
    });
    fireEvent.change(screen.getByLabelText('Technical owner (optional)'), {
      target: { value: 'Equipo TIC' },
    });

    submitForm();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'We could not send your request. Write to us at hola@classroompath.eu and we will reply.'
    );
    const link = screen.getByRole('link', { name: CONTACT_EMAIL });
    expect(link).toHaveAttribute('href', `mailto:${CONTACT_EMAIL}`);
    expect(screen.queryByText('Request sent')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Ana');
    expect(screen.getByLabelText('School')).toHaveValue('IES Test');
    expect(screen.getByLabelText('Contact email')).toHaveValue('ana@ies.es');
    expect(screen.getByLabelText('Classrooms (optional)')).toHaveValue(12);
    expect(screen.getByLabelText('Technical owner (optional)')).toHaveValue('Equipo TIC');
  });

  it('shows the Spanish alert with the mailto address when the request fails', async () => {
    mockContactSubmit.mockRejectedValue(new Error('email unavailable'));
    setClassroomPathTestLocale('es');

    render(<ContactForm />);

    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Centro educativo'), {
      target: { value: 'IES Test' },
    });
    fireEvent.change(screen.getByLabelText('Correo electrónico de contacto'), {
      target: { value: 'ana@ies.es' },
    });
    fireEvent.submit(screen.getByRole('button', { name: /Enviar solicitud/i }).closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'No hemos podido enviar tu solicitud. Escríbenos a hola@classroompath.eu y te respondemos.'
    );
    const link = screen.getByRole('link', { name: CONTACT_EMAIL });
    expect(link).toHaveAttribute('href', `mailto:${CONTACT_EMAIL}`);
  });

  it('returns to idle when "Send another request" is clicked', async () => {
    mockContactSubmit.mockResolvedValue(undefined);
    setClassroomPathTestLocale('en');

    render(<ContactForm />);
    fillRequiredFields();
    submitForm();

    await waitFor(() => {
      expect(screen.getByText('Request sent')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send another request' }));

    expect(screen.getByRole('button', { name: /Send request/i })).toBeInTheDocument();
  });
});

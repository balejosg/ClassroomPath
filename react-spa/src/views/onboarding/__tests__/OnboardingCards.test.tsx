import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

vi.mock('../../../openpath/public-ui', () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { children: React.ReactNode }) => (
    <button {...props}>{children}</button>
  ),
  Card: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
}));

import { OnboardingBillingCard, OnboardingInvitationCard } from '../OnboardingCards';
import { setClassroomPathTestLocale } from '../../../test/locale';

describe('OnboardingCards', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
  });

  it('renders billing actions and forwards callbacks', () => {
    const onBillingInputChange = vi.fn();
    const onCheckout = vi.fn();
    const onManualRequest = vi.fn();

    render(
      <OnboardingBillingCard
        paidPlansOpen
        allowsOnlineCheckout
        billingInput={{ orgName: 'Centro', classrooms: '12' }}
        checkoutPending={false}
        manualRequestPending={false}
        onBillingInputChange={onBillingInputChange}
        onCheckout={onCheckout}
        onManualRequest={onManualRequest}
      />
    );

    fireEvent.change(screen.getByTestId('onboarding-org-name'), { target: { value: 'Otro' } });
    fireEvent.click(screen.getByText('Contratar cuota anual'));
    fireEvent.click(screen.getByText('Pedir alta'));

    expect(onBillingInputChange).toHaveBeenCalledWith('orgName', 'Otro');
    expect(onCheckout).toHaveBeenCalledWith();
    expect(screen.queryByText('Empezar piloto')).not.toBeInTheDocument();
    expect(onManualRequest).toHaveBeenCalledTimes(1);
  });

  it('shows only the free classroom and contact link while paid plans are closed', () => {
    render(
      <OnboardingBillingCard
        paidPlansOpen={false}
        allowsOnlineCheckout
        billingInput={{ orgName: 'Centro', classrooms: '12' }}
        checkoutPending={false}
        manualRequestPending={false}
        onBillingInputChange={vi.fn()}
        onCheckout={vi.fn()}
        onManualRequest={vi.fn()}
      />
    );

    expect(screen.getByText('Activar centro')).toBeInTheDocument();
    expect(screen.queryByText('Contratar cuota anual')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-start-annual')).not.toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-classrooms')).not.toBeInTheDocument();
    expect(screen.getByTestId('onboarding-free-classroom')).toHaveTextContent(
      'Un aula gratis, hasta 30 equipos.'
    );
    expect(
      screen.getByText(/¿Necesitas más aulas\? Todavía no están disponibles\./)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Escríbenos' })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.queryByText(/factura/i)).not.toBeInTheDocument();
  });

  it('renders the closed onboarding card copy in English', () => {
    setClassroomPathTestLocale('en');
    render(
      <OnboardingBillingCard
        paidPlansOpen={false}
        allowsOnlineCheckout
        billingInput={{ orgName: 'School', classrooms: '12' }}
        checkoutPending={false}
        manualRequestPending={false}
        onBillingInputChange={vi.fn()}
        onCheckout={vi.fn()}
        onManualRequest={vi.fn()}
      />
    );

    expect(screen.getByTestId('onboarding-free-classroom')).toHaveTextContent(
      'One free classroom, up to 30 computers.'
    );
    expect(
      screen.getByText(/Need more classrooms\? They are not available yet\./)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Write to us' })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.queryByText(/invoice/i)).not.toBeInTheDocument();
  });

  it.each([
    ['1', '1 aula: gratis, para siempre.'],
    [
      '2',
      'Hasta 3 aulas: 190 € al año (+ IVA). Revisamos tu solicitud y te escribimos en 24–48 h laborables para confirmar el alta y la factura.',
    ],
    [
      '5',
      'Hasta 10 aulas: 350 € al año (+ IVA). Revisamos tu solicitud y te escribimos en 24–48 h laborables para confirmar el alta y la factura.',
    ],
    [
      '11',
      'Hasta 25 aulas: 590 € al año (+ IVA). Revisamos tu solicitud y te escribimos en 24–48 h laborables para confirmar el alta y la factura.',
    ],
  ])('shows the plan price line for %s classrooms', (classrooms, expected) => {
    render(
      <OnboardingBillingCard
        paidPlansOpen
        allowsOnlineCheckout={false}
        billingInput={{ orgName: 'Centro', classrooms }}
        checkoutPending={false}
        manualRequestPending={false}
        onBillingInputChange={vi.fn()}
        onCheckout={vi.fn()}
        onManualRequest={vi.fn()}
      />
    );

    const line = screen.getByTestId('onboarding-plan-price');
    expect(line.textContent?.replace(/\u00a0/g, ' ')).toBe(expected);
  });

  it('disables the manual request above 25 classrooms and offers the contact address', () => {
    render(
      <OnboardingBillingCard
        paidPlansOpen
        allowsOnlineCheckout={false}
        billingInput={{ orgName: 'Centro', classrooms: '26' }}
        checkoutPending={false}
        manualRequestPending={false}
        onBillingInputChange={vi.fn()}
        onCheckout={vi.fn()}
        onManualRequest={vi.fn()}
      />
    );

    expect(screen.getByTestId('onboarding-request-public-center')).toBeDisabled();
    expect(screen.getByRole('link', { name: PUBLIC_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${PUBLIC_CONTACT_EMAIL}`
    );
    expect(screen.getByText(/Para más de 25 aulas/)).toBeInTheDocument();
  });

  it('renders the invitation flow and organization selector', () => {
    const onTargetOrgChange = vi.fn();
    const onWait = vi.fn();

    render(
      <OnboardingInvitationCard
        allowOrgDirectory
        onboardingPolicy={{
          allowSelfServiceOrgs: true,
          allowOrgDirectory: true,
          billingMode: 'stripe',
        }}
        organizations={[{ id: 'org-1', name: 'Org 1' }]}
        organizationsPending={false}
        organizationsError={false}
        targetOrgId=""
        waitPending={false}
        onTargetOrgChange={onTargetOrgChange}
        onWait={onWait}
      />
    );

    fireEvent.change(screen.getByTestId('onboarding-target-org'), { target: { value: 'org-1' } });
    fireEvent.click(screen.getByText('Solicitar acceso'));

    expect(onTargetOrgChange).toHaveBeenCalledWith('org-1');
    expect(onWait).toHaveBeenCalledTimes(1);
  });
});

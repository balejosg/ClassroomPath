import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../openpath/public-shell', async () => {
  const { useState } = await import('react');
  return {
    DomainRequests: ({
      canDeleteRequests,
      onNavigateToRules,
      initialScope,
    }: {
      canDeleteRequests?: boolean;
      onNavigateToRules?: (group: { id: string; name: string }) => void;
      initialScope?: 'all';
    }) => {
      const [mountedScope] = useState(initialScope);
      return (
        <div>
          <div>DomainRequests delete={String(canDeleteRequests)}</div>
          <div>DomainRequests scope={mountedScope ?? 'normal'}</div>
          <button type="button" onClick={() => onNavigateToRules?.({ id: 'grp-1', name: 'Grupo' })}>
            Ver reglas
          </button>
        </div>
      );
    },
  };
});

vi.mock('../../pwa/PushNotificationControl', () => ({
  PushNotificationControl: () => <button type="button">Activar notificaciones</button>,
}));

import { DomainRequestsPage } from '../DomainRequestsPage';

describe('DomainRequestsPage', () => {
  it('renders notification opt-in above domain requests without delete access', () => {
    render(<DomainRequestsPage onNavigateToRules={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Activar notificaciones' })).toBeInTheDocument();
    expect(screen.getByText('DomainRequests delete=false')).toBeInTheDocument();
  });

  it('passes the initial scope and remounts the screen when only the scope changes', () => {
    const onNavigateToRules = vi.fn();
    const { rerender } = render(
      <DomainRequestsPage onNavigateToRules={onNavigateToRules} initialScope="all" />
    );

    expect(screen.getByText('DomainRequests scope=all')).toBeInTheDocument();

    rerender(<DomainRequestsPage onNavigateToRules={onNavigateToRules} />);
    expect(screen.getByText('DomainRequests scope=normal')).toBeInTheDocument();
  });

  it('lets the history open the rules of a group', () => {
    const onNavigateToRules = vi.fn();
    render(<DomainRequestsPage onNavigateToRules={onNavigateToRules} />);

    fireEvent.click(screen.getByRole('button', { name: 'Ver reglas' }));

    expect(onNavigateToRules).toHaveBeenCalledWith({ id: 'grp-1', name: 'Grupo' });
  });
});

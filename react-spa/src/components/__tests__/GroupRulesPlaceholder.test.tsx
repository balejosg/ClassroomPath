import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { GroupRulesPlaceholder } from '../GroupRulesPlaceholder';

describe('GroupRulesPlaceholder', () => {
  it('shows progress while the group is looked up', () => {
    render(<GroupRulesPlaceholder state={{ kind: 'loading' }} onBack={vi.fn()} />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('explains an unavailable group and offers the way back', () => {
    const onBack = vi.fn();
    render(<GroupRulesPlaceholder state={{ kind: 'missing' }} onBack={onBack} />);

    expect(screen.getByRole('alert')).toHaveTextContent('This group is not available');
    fireEvent.click(screen.getByRole('button', { name: 'Back to groups' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('lets the user retry after a load failure', () => {
    const retry = vi.fn();
    render(<GroupRulesPlaceholder state={{ kind: 'error', retry }} onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

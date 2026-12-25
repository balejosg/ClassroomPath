import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { OnboardingRoleChoice } from '../OnboardingRoleChoice';

describe('OnboardingRoleChoice', () => {
  it('reports which path the person picks', () => {
    const onChoose = vi.fn();
    render(<OnboardingRoleChoice onChoose={onChoose} />);

    fireEvent.click(screen.getByRole('button', { name: /Join my school as a teacher/ }));
    fireEvent.click(screen.getByRole('button', { name: /Set up a new school/ }));

    expect(onChoose.mock.calls).toEqual([['teacher'], ['school']]);
  });
});

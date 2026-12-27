import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EmailAddress } from '../EmailAddress';

describe('EmailAddress', () => {
  it('offers a line break right after the @ and keeps the address as text', () => {
    render(<EmailAddress address="luis.gil@school.example.org" className="block" />);

    const address = screen.getByText('luis.gil@school.example.org');
    const [local, lineBreak, domain] = address.childNodes;
    expect(local?.textContent).toBe('luis.gil@');
    expect(lineBreak?.nodeName).toBe('WBR');
    expect(domain?.textContent).toBe('school.example.org');
    expect(address).toHaveClass('block');
  });
});

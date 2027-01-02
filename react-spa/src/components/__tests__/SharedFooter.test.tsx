import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SharedFooter } from '../SharedFooter';

const CONTACT_EMAIL = 'hola@classroompath.eu';

describe('SharedFooter', () => {
  it('renders brand name without legal or privacy links', () => {
    render(<SharedFooter />);

    expect(screen.getByText('ClassroomPath')).toBeInTheDocument();
    expect(document.querySelector('a[href="/pricing"]')).not.toBeNull();
    expect(document.querySelector('a[href="/guias"]')).not.toBeNull();
    expect(document.querySelector('a[href="/guia-instalacion.html"]')).not.toBeNull();
    expect(document.querySelector('a[href="/legal"]')).toBeNull();
    expect(document.querySelector('a[href="/privacidad"]')).toBeNull();
    expect(screen.queryByText('Legal notice')).not.toBeInTheDocument();
    expect(screen.queryByText('Privacy policy')).not.toBeInTheDocument();
  });

  it('renders the OpenPath link pointing to GitHub', () => {
    render(<SharedFooter />);

    const link = screen.getByRole('link', { name: 'OpenPath ↗' });
    expect(link).toHaveAttribute('href', 'https://github.com/balejosg/openpath');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('renders the contact email', () => {
    render(<SharedFooter />);

    const link = screen.getByRole('link', { name: CONTACT_EMAIL });
    expect(link).toHaveAttribute('href', `mailto:${CONTACT_EMAIL}`);
  });

  it('renders the brand mark logo instead of the blue shield box', () => {
    const { container } = render(<SharedFooter />);

    const logo = container.querySelector('footer img[src="/brand/classroompath-logo-mark.svg"]');
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute('alt', '');
    expect(logo).toHaveAttribute('width');
    expect(logo).toHaveAttribute('height');
    expect(container.querySelector('footer svg.lucide-shield-check')).toBeNull();
  });
});

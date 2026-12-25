import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../openpath/public-shell', () => ({
  Settings: () => <div>OpenPath Settings View</div>,
}));

vi.mock('../../pwa/PushNotificationControl', () => ({
  PushNotificationControl: () => <div>Push Notification Control</div>,
}));

import { SettingsPage } from '../SettingsPage';

describe('SettingsPage', () => {
  it('renders push notification controls alongside OpenPath settings', () => {
    render(<SettingsPage />);

    expect(screen.getByText('Push Notification Control')).toBeInTheDocument();
    expect(screen.getByText('OpenPath Settings View')).toBeInTheDocument();
  });
});

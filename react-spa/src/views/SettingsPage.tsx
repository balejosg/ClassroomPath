import React from 'react';

import { OrganizationBillingCard } from '../components/OrganizationBillingCard';
import { Settings } from '../openpath/public-shell';
import { PushNotificationControl } from '../pwa/PushNotificationControl';

export function SettingsPage() {
  return (
    <div className="space-y-6">
      <OrganizationBillingCard />
      <PushNotificationControl />
      <Settings />
    </div>
  );
}

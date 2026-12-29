import React from 'react';

import { DomainRequests } from '../openpath/public-shell';
import { PushNotificationControl } from '../pwa/PushNotificationControl';

type RulesGroupTarget = { id: string; name: string; readOnly?: boolean };

export function DomainRequestsPage({
  onNavigateToRules,
  initialScope,
}: {
  onNavigateToRules: (group: RulesGroupTarget) => void;
  initialScope?: 'all';
}) {
  return (
    <>
      <PushNotificationControl />
      <DomainRequests
        key={initialScope ?? 'normal'}
        canDeleteRequests={false}
        onNavigateToRules={onNavigateToRules}
        initialScope={initialScope}
      />
    </>
  );
}

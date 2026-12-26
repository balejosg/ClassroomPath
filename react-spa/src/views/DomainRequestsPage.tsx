import React from 'react';

import { DomainRequests } from '../openpath/public-shell';
import { PushNotificationControl } from '../pwa/PushNotificationControl';

type RulesGroupTarget = { id: string; name: string; readOnly?: boolean };

export function DomainRequestsPage({
  onNavigateToRules,
}: {
  onNavigateToRules: (group: RulesGroupTarget) => void;
}) {
  return (
    <>
      <PushNotificationControl />
      <DomainRequests canDeleteRequests={false} onNavigateToRules={onNavigateToRules} />
    </>
  );
}

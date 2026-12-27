import { useQuery } from '@tanstack/react-query';

import { DOMAIN_REQUESTS_QUERY_KEY } from '../lib/domain-requests-query-key';
import { cpTrpcReact } from '../lib/dual-trpc-provider';
import { usePendingUsers } from '../lib/hooks';

export function useShellBadges(admin: boolean): Partial<Record<string, number>> {
  // This client sends the request together with the one for the users below.
  const { client } = cpTrpcReact.useUtils();
  const domainRequests = useQuery({
    // The header bell's key ends at 'own'; it holds the answer of another endpoint.
    queryKey: [...DOMAIN_REQUESTS_QUERY_KEY, 'pending', 'own', 'menu-badge'],
    queryFn: () => client.requests.list.query({ status: 'pending', scope: 'own' }),
    refetchInterval: import.meta.env.MODE !== 'test' ? 30000 : false,
  });
  // Same query key as AdminPanel, so react-query serves both from one request.
  const pendingUsers = usePendingUsers({ enabled: admin, refetchInterval: 30000 });

  return {
    domains: domainRequests.data?.length ?? 0,
    users: admin ? (pendingUsers.data?.length ?? 0) : 0,
  };
}

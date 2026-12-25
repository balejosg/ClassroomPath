import { cpTrpcReact } from '../lib/dual-trpc-provider';
import { usePendingUsers } from '../lib/hooks';

export function useShellBadges(admin: boolean): Partial<Record<string, number>> {
  const domainRequests = cpTrpcReact.requests.list.useQuery(
    { status: 'pending', scope: 'own' },
    { refetchInterval: import.meta.env.MODE !== 'test' ? 30000 : false }
  );
  // Same query key as AdminPanel, so react-query serves both from one request.
  const pendingUsers = usePendingUsers({ enabled: admin, refetchInterval: 30000 });

  return {
    domains: domainRequests.data?.length ?? 0,
    users: admin ? (pendingUsers.data?.length ?? 0) : 0,
  };
}

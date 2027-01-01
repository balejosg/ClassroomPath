import { createTRPCClient, httpBatchLink } from '@trpc/client';
import type { AppRouter } from '@classroompath/trpc-contract';

import { resolveClassroomPathLocale } from '../i18n/classroompath-i18n';

export const cpTrpc = createTRPCClient<AppRouter>({
  links: [
    httpBatchLink({
      url: '/cp/trpc',
      headers: () => ({
        'Accept-Language': resolveClassroomPathLocale(),
      }),
      fetch(url, options) {
        return fetch(url, {
          ...options,
          credentials: 'include',
        });
      },
    }),
  ],
});

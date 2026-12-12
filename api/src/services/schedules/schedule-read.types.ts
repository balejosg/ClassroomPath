import type { isOrgAdmin } from '../../lib/tenant-access.js';

export type ScheduleReadContext = Parameters<typeof isOrgAdmin>[0] & {
  organizationId?: string;
  user: { sub: string };
};

import { and, eq, inArray, max } from 'drizzle-orm';

import { healthReports, openpathDb } from '../openpath.js';

// Owning module for health_reports reads. ClassroomPath never writes health
// reports (agents report to OpenPath), so this repository is read-only.

export interface LatestHealthReportRow {
  hostname: string;
  status: string;
  reasonCodes: string[] | null;
  version: string | null;
  reportedAt: Date | null;
}

/** The newest health report of each requested hostname. */
export async function listLatestHealthReportsByHostname(
  hostnames: readonly string[]
): Promise<LatestHealthReportRow[]> {
  if (hostnames.length === 0) {
    return [];
  }

  const latest = openpathDb
    .select({
      hostname: healthReports.hostname,
      reportedAt: max(healthReports.reportedAt).as('latest_reported_at'),
    })
    .from(healthReports)
    .where(inArray(healthReports.hostname, [...hostnames]))
    .groupBy(healthReports.hostname)
    .as('latest_health_reports');

  return openpathDb
    .select({
      hostname: healthReports.hostname,
      status: healthReports.status,
      reasonCodes: healthReports.reasonCodes,
      version: healthReports.version,
      reportedAt: healthReports.reportedAt,
    })
    .from(healthReports)
    .innerJoin(
      latest,
      and(
        eq(healthReports.hostname, latest.hostname),
        eq(healthReports.reportedAt, latest.reportedAt)
      )
    )
    .where(inArray(healthReports.hostname, [...hostnames]));
}

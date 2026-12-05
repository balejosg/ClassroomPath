import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { inArray } from 'drizzle-orm';

import { healthReports, openpathDb } from '../src/db/openpath.js';
import { listLatestHealthReportsByHostname } from '../src/db/openpath-repos/health-reports.repo.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const HOST_A = `hrepo-a-${RUN_ID}`;
const HOST_B = `hrepo-b-${RUN_ID}`;

after(async () => {
  await openpathDb.delete(healthReports).where(inArray(healthReports.hostname, [HOST_A, HOST_B]));
});

describe('health-reports.repo', () => {
  it('returns only the newest report of each requested hostname', async () => {
    await openpathDb.insert(healthReports).values([
      {
        hostname: HOST_A,
        status: 'OK',
        reasonCodes: [],
        version: '4.1.0',
        reportedAt: new Date('2026-12-01T08:00:00.000Z'),
      },
      {
        hostname: HOST_A,
        status: 'FAIL_OPEN',
        reasonCodes: ['dns_down'],
        version: '4.2.0',
        reportedAt: new Date('2026-12-02T08:00:00.000Z'),
      },
      {
        hostname: HOST_B,
        status: 'OK',
        version: '4.2.0',
        reportedAt: new Date('2026-12-02T09:00:00.000Z'),
      },
    ]);

    const rows = await listLatestHealthReportsByHostname([HOST_A]);

    assert.deepEqual(
      rows.map((row) => [row.hostname, row.status, row.reasonCodes, row.version]),
      [[HOST_A, 'FAIL_OPEN', ['dns_down'], '4.2.0']]
    );
  });

  it('returns nothing for an empty hostname list', async () => {
    assert.deepEqual(await listLatestHealthReportsByHostname([]), []);
  });
});

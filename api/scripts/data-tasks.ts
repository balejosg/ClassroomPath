import { runGroupOwnershipBackfill, type BackfillQueryable } from './backfill-group-ownership.js';

export type DataTaskClient = BackfillQueryable;

export type DataTaskCounts = Record<string, number>;

export interface DataTask {
  name: string;
  script: string;
  run(client: DataTaskClient, options: { apply: boolean }): Promise<DataTaskCounts>;
}

function createTransactionNeutralClient(client: DataTaskClient): BackfillQueryable {
  return {
    async query(text: string, params?: unknown[]) {
      const statement = text.trim().toUpperCase();
      if (statement === 'BEGIN' || statement === 'COMMIT' || statement === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      return client.query(text, params);
    },
  };
}

export const groupOwnershipBackfillTask: DataTask = {
  name: 'backfill-group-ownership',
  script: 'backfill-group-ownership.ts',
  async run(client, { apply }) {
    // The data-task executor owns the per-task transaction. The legacy
    // backfill still issues its own transaction statements, so neutralize
    // those control statements while preserving every query it performs.
    const report = await runGroupOwnershipBackfill(createTransactionNeutralClient(client), {
      apply,
    });

    return {
      groupOwnershipUpdates: report.groupOwnershipUpdates,
      adminSubscriptionUpdates: report.adminSubscriptionUpdates,
    };
  },
};

export const DATA_TASKS: readonly DataTask[] = [groupOwnershipBackfillTask];

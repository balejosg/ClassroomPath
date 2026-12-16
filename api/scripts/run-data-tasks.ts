import { Client } from 'pg';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

import { resolveDatabaseUrl } from '../src/lib/database-url.js';
import {
  DATA_TASKS,
  type DataTask,
  type DataTaskClient,
  type DataTaskCounts,
} from './data-tasks.js';

export type DataTaskMode = 'apply' | 'check';

export interface DataTaskRunResult {
  name: string;
  counts: DataTaskCounts;
  total: number;
}

export interface DataTaskRunReport {
  mode: DataTaskMode;
  results: DataTaskRunResult[];
  pendingResults: DataTaskRunResult[];
}

export interface RunDataTasksOptions {
  mode: DataTaskMode;
  tasks?: readonly DataTask[];
  log?: (message: string) => void;
}

export function parseDataTaskRunArgs(args: readonly string[]): { mode: DataTaskMode } {
  const unknownArguments = args.filter(
    (argument) => argument !== '--apply' && argument !== '--check'
  );
  if (unknownArguments.length > 0) {
    throw new Error(`Unknown data task argument: ${unknownArguments.join(', ')}`);
  }

  const hasApply = args.includes('--apply');
  const hasCheck = args.includes('--check');
  if (hasApply && hasCheck) {
    throw new Error('Specify only one data task mode: --apply or --check');
  }
  if (!hasApply && !hasCheck) {
    throw new Error('Specify a data task mode: --apply or --check');
  }

  return { mode: hasApply ? 'apply' : 'check' };
}

function totalCount(counts: DataTaskCounts): number {
  return Object.values(counts).reduce((sum, value) => sum + value, 0);
}

export function formatDataTaskCounts(counts: DataTaskCounts): string {
  const entries = Object.entries(counts);
  if (entries.length === 0) {
    return 'changes=0';
  }
  return entries.map(([name, value]) => `${name}=${value}`).join(' ');
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runDataTasks(
  client: DataTaskClient,
  options: RunDataTasksOptions
): Promise<DataTaskRunReport> {
  const tasks = options.tasks ?? DATA_TASKS;
  const log = options.log ?? ((message: string) => console.log(message));
  const results: DataTaskRunResult[] = [];

  for (const task of tasks) {
    let counts: DataTaskCounts;

    if (options.mode === 'apply') {
      await client.query('BEGIN');
      try {
        counts = await task.run(client, { apply: true });
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`Data task ${task.name} failed: ${formatErrorMessage(error)}`);
      }
    } else {
      try {
        counts = await task.run(client, { apply: false });
      } catch (error) {
        throw new Error(`Data task ${task.name} failed: ${formatErrorMessage(error)}`);
      }
    }

    const result: DataTaskRunResult = {
      name: task.name,
      counts,
      total: totalCount(counts),
    };
    results.push(result);
    log(
      `[data-tasks] [${options.mode}] ${task.name}: ${formatDataTaskCounts(counts)} (total=${result.total})`
    );
  }

  return {
    mode: options.mode,
    results,
    pendingResults: results.filter((result) => result.total > 0),
  };
}

export interface RunDataTasksCliOptions {
  tasks?: readonly DataTask[];
  log?: (message: string) => void;
  errorLog?: (message: string) => void;
}

export async function runDataTasksCli(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
  options: RunDataTasksCliOptions = {}
): Promise<number> {
  const log = options.log ?? ((message: string) => console.log(message));
  const errorLog = options.errorLog ?? ((message: string) => console.error(message));

  let parsed: { mode: DataTaskMode };
  try {
    parsed = parseDataTaskRunArgs(args);
  } catch (error) {
    errorLog(`[data-tasks] ${formatErrorMessage(error)}`);
    return 2;
  }

  const client = new Client({ connectionString: resolveDatabaseUrl(env) });

  try {
    await client.connect();
    try {
      const report = await runDataTasks(client as unknown as DataTaskClient, {
        mode: parsed.mode,
        tasks: options.tasks,
        log,
      });

      if (parsed.mode === 'check' && report.pendingResults.length > 0) {
        const pending = report.pendingResults
          .map((result) => `${result.name} (${formatDataTaskCounts(result.counts)})`)
          .join('; ');
        errorLog(`[data-tasks] [check] pending task(s): ${pending}`);
        return 1;
      }

      return 0;
    } finally {
      await client.end();
    }
  } catch (error) {
    errorLog(`Data tasks run failed: ${formatErrorMessage(error)}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  runDataTasksCli(process.argv.slice(2))
    .then((exitCode) => {
      if (exitCode !== 0) {
        process.exitCode = exitCode;
      }
    })
    .catch((error: unknown) => {
      console.error('Data tasks failed:', error);
      process.exitCode = 1;
    });
}

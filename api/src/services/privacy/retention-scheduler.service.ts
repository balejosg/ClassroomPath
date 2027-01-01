import { logger } from '../../lib/logger.js';
import { runPrivacyRetention } from './retention.service.js';

export const PRIVACY_RETENTION_FIRST_RUN_DELAY_MS = 2 * 60 * 1000;
export const PRIVACY_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface PrivacyRetentionSchedulerOptions {
  initialDelayMs?: number;
  intervalMs?: number;
  run?: () => Promise<unknown>;
}

export interface PrivacyRetentionScheduler {
  start: () => void;
  stop: () => void;
}

export function createPrivacyRetentionScheduler(
  options: PrivacyRetentionSchedulerOptions = {}
): PrivacyRetentionScheduler {
  const initialDelayMs = options.initialDelayMs ?? PRIVACY_RETENTION_FIRST_RUN_DELAY_MS;
  const intervalMs = options.intervalMs ?? PRIVACY_RETENTION_INTERVAL_MS;
  const run = options.run ?? (() => runPrivacyRetention(new Date()));

  let stopped = true;
  let running = false;
  let firstTimeout: NodeJS.Timeout | null = null;
  let interval: NodeJS.Timeout | null = null;

  const tick = (): void => {
    if (stopped || running) return;
    running = true;
    void Promise.resolve()
      .then(() => run())
      .catch((error: unknown) => {
        logger.warn('Privacy retention run failed', {
          error: error instanceof Error ? error.name : 'UnknownError',
        });
      })
      .finally(() => {
        running = false;
      });
  };

  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      firstTimeout = setTimeout(() => {
        firstTimeout = null;
        if (stopped) return;
        tick();
        interval = setInterval(tick, intervalMs);
        interval.unref();
      }, initialDelayMs);
      firstTimeout.unref();
    },
    stop(): void {
      stopped = true;
      if (firstTimeout) {
        clearTimeout(firstTimeout);
        firstTimeout = null;
      }
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    },
  };
}

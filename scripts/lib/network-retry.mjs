/**
 * Retry helpers that survive a single dropped network connection on a self-hosted runner.
 *
 * `fetchWithConnectionRetry` is the strict default: only failures that happened before a response
 * arrived are retried, and an HTTP response of any status is always returned to the caller
 * unchanged.
 *
 * `fetchWithReadRetry` is the opt-in variant for idempotent read-only API calls (for example the
 * GitHub Actions jobs/check-runs endpoints used by promotion): it additionally retries HTTP
 * 502/503/504 with the same backoff, and refuses any method other than GET/HEAD.
 * `isTransientGitHubCliReadError` is the matching opt-in predicate for read-only gh invocations.
 * Never use either for canary or product-behavior harnesses, where a transient-looking HTTP error
 * must surface immediately instead of being hidden by retries.
 *
 * Invoked by: release/promotion scripts (actions-health, release-evidence-bundle, OpenPath
 * promotion checks). Not for canary or product-behavior harnesses.
 * Env: CLASSROOMPATH_NETWORK_RETRY_DELAY_MS (base delay in ms, default 5000, multiplied by attempt).
 */

export const NETWORK_RETRY_ATTEMPTS = 4;

export const RETRYABLE_HTTP_STATUSES = Object.freeze([502, 503, 504]);
const RETRYABLE_HTTP_STATUS_SET = new Set(RETRYABLE_HTTP_STATUSES);

// gh failures where the request never reached GitHub.
const GITHUB_CLI_CONNECTION_ERROR_PATTERN =
  /error connecting to|dial tcp|i\/o timeout|TLS handshake timeout|connection reset by peer|no such host/i;

const ALWAYS_TRANSIENT_FETCH_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const IDEMPOTENT_ONLY_FETCH_CODES = new Set(['ECONNRESET', 'UND_ERR_SOCKET']);

/**
 * @param {string} stderr
 * @returns {boolean}
 */
export function isTransientGitHubCliError(stderr) {
  return GITHUB_CLI_CONNECTION_ERROR_PATTERN.test(String(stderr ?? ''));
}

// gh reports server errors as e.g. "gh: Bad Gateway (HTTP 502)".
const GITHUB_CLI_RETRYABLE_HTTP_PATTERN = /\bHTTP (?:502|503|504)\b/;

/**
 * Opt-in variant for read-only gh invocations (run view/list, `gh api` GETs, artifact
 * downloads): also treats HTTP 502/503/504 as transient. Never use it for gh commands
 * that change state (rerun, dispatch, cancel).
 *
 * @param {string} stderr
 * @returns {boolean}
 */
export function isTransientGitHubCliReadError(stderr) {
  const text = String(stderr ?? '');
  return isTransientGitHubCliError(text) || GITHUB_CLI_RETRYABLE_HTTP_PATTERN.test(text);
}

/**
 * @param {unknown} error
 * @param {string} [method]
 * @returns {boolean}
 */
export function isTransientFetchError(error, method = 'GET') {
  if (!(error instanceof TypeError) || error.message !== 'fetch failed') {
    return false;
  }
  const code = /** @type {{cause?: {code?: unknown}}} */ (error).cause?.code;
  if (typeof code !== 'string') {
    return false;
  }
  if (ALWAYS_TRANSIENT_FETCH_CODES.has(code)) {
    return true;
  }
  const upperMethod = String(method).toUpperCase();
  return IDEMPOTENT_ONLY_FETCH_CODES.has(code) && (upperMethod === 'GET' || upperMethod === 'HEAD');
}

/**
 * @returns {number}
 */
function retryDelayMs() {
  const value = Number(process.env.CLASSROOMPATH_NETWORK_RETRY_DELAY_MS ?? 5000);
  return Number.isFinite(value) && value >= 0 ? value : 5000;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @template T
 * @param {() => Promise<T>} run
 * @param {(error: unknown) => boolean} isTransient
 * @param {string} [label]
 * @param {{describeRetry?: (error: unknown) => string; onRetry?: (error: unknown) => void}} [options]
 * @returns {Promise<T>}
 */
export async function withConnectionRetryAsync(
  run,
  isTransient,
  label = 'request',
  { describeRetry = () => 'could not connect', onRetry = () => {} } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= NETWORK_RETRY_ATTEMPTS || !isTransient(error)) {
        throw error;
      }
      onRetry(error);
      process.stderr.write(
        `${label} ${describeRetry(error)} (attempt ${String(attempt)}/${String(NETWORK_RETRY_ATTEMPTS)}); retrying\n`
      );
      await sleep(retryDelayMs() * attempt);
    }
  }
}

/**
 * fetch() that retries only thrown transient connection errors.
 *
 * @param {string | URL | Request} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function fetchWithConnectionRetry(url, init) {
  const method = init?.method ?? (url instanceof Request ? url.method : 'GET');
  return withConnectionRetryAsync(
    () => fetch(url, init),
    (error) => isTransientFetchError(error, method),
    'fetch'
  );
}

class RetryableHttpStatusError extends Error {
  /** @param {Response} response */
  constructor(response) {
    super(`HTTP ${response.status}`);
    this.name = 'RetryableHttpStatusError';
    this.response = response;
  }
}

/**
 * fetch() for idempotent read-only calls: retries connection errors and HTTP 502/503/504.
 * A persistent retryable status is returned to the caller after the bounded attempts so the
 * caller still produces its normal, visible error message.
 *
 * @param {string | URL | Request} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function fetchWithReadRetry(url, init) {
  const method = String(
    init?.method ?? (url instanceof Request ? url.method : 'GET')
  ).toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return Promise.reject(
      new TypeError(
        `fetchWithReadRetry only retries idempotent GET/HEAD requests (got ${method}); use fetchWithConnectionRetry`
      )
    );
  }
  return withConnectionRetryAsync(
    async () => {
      const response = await fetch(url, init);
      if (RETRYABLE_HTTP_STATUS_SET.has(Number(response.status))) {
        throw new RetryableHttpStatusError(response);
      }
      return response;
    },
    (error) => error instanceof RetryableHttpStatusError || isTransientFetchError(error, method),
    'fetch',
    {
      describeRetry: (error) =>
        error instanceof RetryableHttpStatusError
          ? `returned HTTP ${error.response.status}`
          : 'could not connect',
      // Release the discarded 5xx response so its connection is not held until GC.
      onRetry: (error) => {
        if (error instanceof RetryableHttpStatusError) {
          void error.response.body?.cancel().catch(() => {});
        }
      },
    }
  ).catch((error) => {
    if (error instanceof RetryableHttpStatusError) {
      return error.response;
    }
    throw error;
  });
}

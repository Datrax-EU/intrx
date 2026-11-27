// One HTTP call to a model or embedding server, with IntrX's retry policy and
// abort behaviour.
//
// Retries: a network failure, a body that is not JSON, or HTTP 408 / 429 / 500 /
// 502 / 503 / 504 / 529 is tried again, by default twice, after 1 s and then
// 3 s. Nothing is retried after the caller aborted, and no other 4xx is
// retried: a request the server refused will be refused again.
//
// Abort: the caller's signal is passed to fetch, so an abort cancels the request
// in flight; a wait between retries ends at once too. Every call also has a
// ceiling (`timeoutMs`, 600 s by default).
//
// Defaults for every call can be set once with configureHttp(); each call (and
// each client that makes calls) can override them.

export const VERSION = '0.1.0';

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);

const defaults = {
  userAgent: `intrx/${VERSION}`,
  retries: [1000, 3000],
  timeoutMs: 600000,
  logger: console,
};

/**
 * Set the defaults for every HTTP call IntrX makes.
 * @param {{ userAgent?: string, retries?: number[], timeoutMs?: number, logger?: { warn(msg: string): void } }} opts
 *   retries: the waits in ms before each retry ([] turns retries off).
 */
export function configureHttp(opts = {}) {
  for (const k of Object.keys(defaults)) if (opts[k] !== undefined) defaults[k] = opts[k];
  return { ...defaults };
}

/** The current defaults (a copy). */
export const httpDefaults = () => ({ ...defaults });

export class HttpError extends Error {
  constructor(status, message, body) {
    super(`${status} ${message}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('This operation was aborted', 'AbortError');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(abortError(signal)); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const errorText = (body, fallback) =>
  body?.error?.message || (typeof body?.error === 'string' ? body.error : '') || body?.message || fallback;

/**
 * POST `body` as JSON to `url`; resolves to the parsed JSON answer.
 *
 * @param {string} url
 * @param {unknown} body
 * @param {object} [opts]
 * @param {Record<string,string>} [opts.headers]
 * @param {AbortSignal} [opts.signal]
 * @param {string} [opts.label]      names the call in retry log lines
 * @param {number} [opts.timeoutMs]
 * @param {number[]} [opts.retries]
 * @param {string} [opts.userAgent]
 * @param {{ warn(msg: string): void }} [opts.logger]
 * @param {() => void} [opts.onRetry] called before each retry
 */
export async function postJson(url, body, opts = {}) {
  const { headers = {}, signal, label = url, onRetry } = opts;
  const ceiling = Number(opts.timeoutMs ?? defaults.timeoutMs);
  const delays = opts.retries ?? defaults.retries;
  const userAgent = opts.userAgent ?? defaults.userAgent;
  const logger = opts.logger ?? defaults.logger;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortError(signal);
    let res, text;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': userAgent, ...headers },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(ceiling)]) : AbortSignal.timeout(ceiling),
      });
      // Reading the body is part of the attempt: a connection that dies halfway
      // through the answer is a network failure like any other.
      text = await res.text();
      // So is a success whose body is not the JSON the API promises (cut off, a
      // proxy's HTML page): read as {}, it would pass for an empty answer.
      if (res.ok) return JSON.parse(text);
    } catch (e) {
      if (signal?.aborted) throw abortError(signal);
      const what = e instanceof SyntaxError ? `HTTP ${res.status} with a body that is not JSON` : e?.cause?.code || e?.message || e;
      if (attempt >= delays.length) throw e instanceof SyntaxError ? new HttpError(res.status, `the answer is not JSON: ${text.slice(0, 200)}`) : e;
      logger?.warn?.(`[intrx] ${label}: ${what} — retry ${attempt + 1} of ${delays.length} in ${delays[attempt]} ms`);
      onRetry?.();
      await sleep(delays[attempt], signal);
      continue;
    }
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text.slice(0, 500) }; }
    const err = new HttpError(res.status, errorText(data, res.statusText || 'error'), data);
    if (!RETRY_STATUS.has(res.status) || attempt >= delays.length || signal?.aborted) throw err;
    logger?.warn?.(`[intrx] ${label}: HTTP ${res.status} — retry ${attempt + 1} of ${delays.length} in ${delays[attempt]} ms`);
    onRetry?.();
    await sleep(delays[attempt], signal);
  }
}

/** Options a client passes on to postJson: only the ones that were set. */
export function httpOptions(http = {}) {
  const out = {};
  for (const k of ['userAgent', 'retries', 'timeoutMs', 'logger']) if (http[k] !== undefined) out[k] = http[k];
  return out;
}

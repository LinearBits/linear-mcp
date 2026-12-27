export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

export async function raceWithSignal(promise, signal, makeAbortError) {
  if (signal.aborted) {
    throw signal.reason ?? makeAbortError();
  }
  let onAbort;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason ?? makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const tracked = Promise.resolve().then(() => promise);
  tracked.catch(() => {});
  try {
    return await Promise.race([tracked, abortPromise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

const NETWORK_ERROR_HINTS = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'the connection was closed',
  ENOTFOUND: 'the address was not found',
  EAI_AGAIN: 'the address could not be looked up',
  ETIMEDOUT: 'the connection timed out',
  UND_ERR_CONNECT_TIMEOUT: 'the connection timed out',
};

/** Node reports every network failure as "fetch failed" and hides the reason in `cause`. */
export function explainNetworkError(err, url) {
  if (!(err instanceof TypeError) || !err.cause) return err;
  const { code = '', message = '' } = err.cause;
  const reason = NETWORK_ERROR_HINTS[code] || message || err.message;
  return new Error(`Could not reach ${new URL(url).host}: ${reason}${code ? ` (${code})` : ''}`, {
    cause: err.cause,
  });
}

export async function fetchWithTimeout(
  fetchImpl,
  url,
  init = {},
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
) {
  try {
    return await fetchWithin(fetchImpl, url, init, timeoutMs);
  } catch (err) {
    if (err?.name === 'TimeoutError' && !init.signal) {
      const waited = `No answer from ${new URL(url).host} within ${Number(timeoutMs)}ms`;
      throw new DOMException(waited, 'TimeoutError');
    }
    throw explainNetworkError(err, url);
  }
}

async function fetchWithin(fetchImpl, url, init, timeoutMs) {
  if (!(Number(timeoutMs) > 0) || init.signal) {
    return fetchImpl(url, init);
  }
  const ms = Number(timeoutMs);
  const signal = AbortSignal.timeout(ms);
  const makeTimeoutError = () =>
    new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  const keepAlive = setTimeout(() => {}, ms + 50);
  try {
    return await raceWithSignal(
      Promise.resolve().then(() => fetchImpl(url, { ...init, signal })),
      signal,
      makeTimeoutError,
    );
  } finally {
    clearTimeout(keepAlive);
  }
}

export async function readJsonOrNull(res) {
  try {
    const parsed = await res.json();
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

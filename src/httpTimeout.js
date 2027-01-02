export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

// Node runs a timer above this limit after 1 ms, which would fail every request at once.
const MAX_TIMER_MS = 2_147_483_647;

export function timeoutFromEnv(env, fallbackMs) {
  const ms = Number(env?.LINEARBITS_MCP_TIMEOUT_MS);
  return ms > 0 ? Math.min(ms, MAX_TIMER_MS) : fallbackMs;
}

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
  UND_ERR_HEADERS_TIMEOUT: 'the server took too long to answer',
  UND_ERR_SOCKET: 'the connection was closed',
  EHOSTUNREACH: 'there is no route to the address',
  ENETUNREACH: 'the network is offline or unreachable',
  EPIPE: 'the connection was closed',
  CERT_HAS_EXPIRED: 'its security certificate has expired',
  DEPTH_ZERO_SELF_SIGNED_CERT:
    'its security certificate is self-signed. Set NODE_EXTRA_CA_CERTS to trust it',
  SELF_SIGNED_CERT_IN_CHAIN:
    'its security certificate comes from an unknown authority, often a company proxy. Set NODE_EXTRA_CA_CERTS to trust it',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE:
    'its security certificate could not be verified, often because of a company proxy. Set NODE_EXTRA_CA_CERTS to trust it',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY:
    'its security certificate could not be verified, often because of a company proxy. Set NODE_EXTRA_CA_CERTS to trust it',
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

function sanitizeErrorSnippet(raw) {
  let out = '';
  for (const ch of String(raw || '')) {
    const code = ch.codePointAt(0);
    const isControl = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    out += isControl ? ' ' : ch;
  }
  const cleaned = out.replace(/\s+/g, ' ').trim();
  const points = Array.from(cleaned);
  return points.length > 200 ? points.slice(0, 200).join('') : cleaned;
}

/** A short reason from an error body. A proxy's HTML page says nothing a user can act on. */
export function describeErrorBody(errText) {
  const text = String(errText || '').trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === 'string' && parsed.trim()) {
      return sanitizeErrorSnippet(parsed);
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const {
        error,
        error_description: description,
        detail,
        message,
        title,
      } = parsed;
      for (const reason of [error?.message, description, detail, error, message, title]) {
        if (typeof reason === 'string' && reason.trim()) return sanitizeErrorSnippet(reason);
      }
    }
    return '';
  } catch {
    return text.startsWith('<') ? '' : sanitizeErrorSnippet(text);
  }
}

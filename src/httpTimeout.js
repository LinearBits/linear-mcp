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

export async function fetchWithTimeout(
  fetchImpl,
  url,
  init = {},
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
) {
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

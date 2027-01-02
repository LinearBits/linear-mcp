import { PACKAGE_VERSION } from './constants.js';
import { describeErrorBody, explainNetworkError, raceWithSignal } from './httpTimeout.js';

function encodeMcpNameHeader(name) {
  return /^[\x20-\x7e]+$/.test(name)
    ? name
    : `=?base64?${Buffer.from(name, 'utf8').toString('base64')}?=`;
}

function extractMcpTargetName(parsedReq) {
  switch (parsedReq?.method) {
    case 'tools/call':
    case 'prompts/get':
      return typeof parsedReq.params?.name === 'string' ? parsedReq.params.name : '';
    case 'resources/read':
      return typeof parsedReq.params?.uri === 'string' ? parsedReq.params.uri : '';
    case 'completion/complete': {
      const ref = parsedReq.params?.ref;
      if (typeof ref?.name === 'string' && ref.name) return ref.name;
      if (typeof ref?.uri === 'string' && ref.uri) return ref.uri;
      return '';
    }
    default:
      return '';
  }
}

export function isInitializeRequest(parsedReq) {
  if (!parsedReq || typeof parsedReq !== 'object') return false;
  const msgs = Array.isArray(parsedReq) ? parsedReq : [parsedReq];
  return msgs.some((msg) => msg?.method === 'initialize');
}

export function buildMcpRequestHeaders({ token, parsedReq, protocolVersion = '', sessionId = '' }) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${token}`,
    'User-Agent': `linearbits-mcp/${PACKAGE_VERSION}`,
  };
  const metaVersion = parsedReq?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  const version = metaVersion || protocolVersion;
  if (version) {
    headers['MCP-Protocol-Version'] = version;
  }
  if (sessionId && !isInitializeRequest(parsedReq)) {
    headers['Mcp-Session-Id'] = sessionId;
  }
  if (version === '2026-07-28' && parsedReq?.method) {
    headers['Mcp-Method'] = parsedReq.method;
    const targetName = extractMcpTargetName(parsedReq);
    if (targetName) {
      headers['Mcp-Name'] = encodeMcpNameHeader(targetName);
    }
  }
  return headers;
}

function eventStreamParser(onPayload) {
  let line = '';
  let data = [];
  let endedWithCR = false;

  function finishEvent() {
    const payload = data.join('\n').trim();
    data = [];
    if (payload) onPayload(payload);
  }

  function finishLine() {
    if (line === '') finishEvent();
    else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    else if (line === 'data') data.push('');
    line = '';
  }

  return {
    write(text) {
      if (!text) return;
      // A CR is already a line ending. An LF in the next chunk may complete that same ending.
      const start = endedWithCR && text.startsWith('\n') ? 1 : 0;
      endedWithCR = text.endsWith('\r');
      const endings = /\r\n|\r|\n/g;
      endings.lastIndex = start;
      let from = start;
      for (let match; (match = endings.exec(text));) {
        line += text.slice(from, match.index);
        finishLine();
        from = endings.lastIndex;
      }
      line += text.slice(from);
    },
    finish() {
      if (line) finishLine();
      finishEvent();
    },
  };
}

export function parseSseEvents(rawText) {
  const events = [];
  const parser = eventStreamParser((payload) => events.push(payload));
  parser.write(String(rawText));
  parser.finish();
  return events;
}

function retryAfterHint(retryAfter) {
  const seconds = Number(retryAfter);
  if (!retryAfter || !Number.isFinite(seconds) || seconds <= 0) return '';
  return ` Try again in ${Math.ceil(seconds)} second${Math.ceil(seconds) === 1 ? '' : 's'}.`;
}

export function formatHttpErrorMessage(status, errText, { retryAfter = '', hint = '' } = {}) {
  const reason = describeErrorBody(errText);
  let isJsonObject = false;
  try {
    const parsed = JSON.parse(String(errText || ''));
    isJsonObject = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  } catch {
    isJsonObject = false;
  }
  const message =
    reason && isJsonObject && status < 500
      ? reason
      : `LinearBits MCP HTTP ${status}${reason ? `: ${reason}` : ''}`;
  const advice = `${retryAfterHint(retryAfter)}${hint ? ` ${hint}` : ''}`;
  return advice ? `${message.replace(/\.$/, '')}.${advice}` : message;
}

export async function dispatchMcpRequest({ fetchImpl, mcpUrl, headers, body, timeoutMs }) {
  const ms = Number(timeoutMs);
  if (!(ms > 0)) {
    let res;
    try {
      res = await fetchImpl(mcpUrl, {
        method: 'POST',
        headers,
        body,
      });
    } catch (err) {
      throw explainNetworkError(err, mcpUrl);
    }
    return {
      res,
      touchTimeout: () => {},
      clearAttemptTimeout: () => {},
      raceTimeout: (promise) => promise,
    };
  }
  const controller = new AbortController();
  let timer = null;
  const makeTimeoutError = () =>
    new DOMException(`LinearBits MCP request timed out after ${ms}ms`, 'TimeoutError');
  const touchTimeout = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      controller.abort(makeTimeoutError());
    }, ms);
  };
  const clearAttemptTimeout = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const raceTimeout = (promise) => raceWithSignal(promise, controller.signal, makeTimeoutError);
  touchTimeout();
  try {
    const res = await raceTimeout(
      fetchImpl(mcpUrl, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      }),
    );
    touchTimeout();
    return { res, touchTimeout, clearAttemptTimeout, raceTimeout };
  } catch (err) {
    clearAttemptTimeout();
    throw explainNetworkError(err, mcpUrl);
  }
}

export async function consumeSseStream({ res, raceTimeout, touchTimeout, onPayload, shouldStop }) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = eventStreamParser(onPayload);
    try {
      while (true) {
        const { value, done } = await raceTimeout(reader.read());
        if (done) break;
        touchTimeout();
        parser.write(decoder.decode(value, { stream: true }));
        if (shouldStop()) {
          reader.cancel().catch(() => {});
          return true;
        }
      }
      parser.write(decoder.decode());
      parser.finish();
    } catch (streamErr) {
      reader.cancel?.().catch(() => {});
      throw streamErr;
    } finally {
      reader.releaseLock?.();
    }
    return false;
  }
  const text = await raceTimeout(res.text());
  for (const payload of parseSseEvents(text)) {
    onPayload(payload);
  }
  return false;
}

export async function terminateMcpSession({
  fetchImpl,
  mcpUrl,
  token,
  sessionId,
  protocolVersion = '',
  timeoutMs = 5_000,
}) {
  if (!sessionId || !token) return false;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Mcp-Session-Id': sessionId,
    'User-Agent': `linearbits-mcp/${PACKAGE_VERSION}`,
  };
  if (protocolVersion) {
    headers['MCP-Protocol-Version'] = protocolVersion;
  }
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(mcpUrl, {
      method: 'DELETE',
      headers,
      signal: controller.signal,
    });
    res.body?.cancel?.().catch(() => {});
    return res.ok || res.status === 404 || res.status === 405;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

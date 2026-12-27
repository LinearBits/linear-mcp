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

export function buildMcpRequestHeaders({ token, parsedReq, protocolVersion = '' }) {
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
  if (version === '2026-07-28' && parsedReq?.method) {
    headers['Mcp-Method'] = parsedReq.method;
    const targetName = extractMcpTargetName(parsedReq);
    if (targetName) {
      headers['Mcp-Name'] = encodeMcpNameHeader(targetName);
    }
  }
  return headers;
}

/**
 * Parse a text/event-stream body into discrete JSON-RPC payloads.
 */
export function parseSseEvents(rawText) {
  const events = [];
  let dataLines = [];
  for (const line of String(rawText).split(/\r\n|\r|\n/)) {
    if (line === '') {
      if (dataLines.length > 0) {
        const joined = dataLines.join('\n').trim();
        dataLines = [];
        if (joined) events.push(joined);
      }
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      dataLines.push(line.startsWith('data: ') ? line.slice(6) : line.slice(5));
    }
  }
  if (dataLines.length > 0) {
    const joined = dataLines.join('\n').trim();
    if (joined) events.push(joined);
  }
  return events;
}

function retryAfterHint(retryAfter) {
  const seconds = Number(retryAfter);
  if (!retryAfter || !Number.isFinite(seconds) || seconds <= 0) return '';
  return ` Try again in ${Math.ceil(seconds)} second${Math.ceil(seconds) === 1 ? '' : 's'}.`;
}

export function formatHttpErrorMessage(status, errText, { retryAfter = '', hint = '' } = {}) {
  const reason = describeErrorBody(errText);
  const isJson = /^\s*\{/.test(errText);
  const message =
    reason && isJson ? reason : `LinearBits MCP HTTP ${status}${reason ? `: ${reason}` : ''}`;
  const advice = `${retryAfterHint(retryAfter)}${hint ? ` ${hint}` : ''}`;
  return advice ? `${message.replace(/\.$/, '')}.${advice}` : message;
}

export async function dispatchMcpRequest({
  fetchImpl,
  mcpUrl,
  headers,
  body,
  timeoutMs,
}) {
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

export async function consumeSseStream({
  res,
  raceTimeout,
  touchTimeout,
  onPayload,
  shouldStop,
}) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let carryCr = false;
    const appendDecoded = (decoded, flush = false) => {
      let text = (carryCr ? '\r' : '') + decoded;
      carryCr = false;
      if (!flush && text.endsWith('\r')) {
        carryCr = true;
        text = text.slice(0, -1);
      }
      buffer += text.replace(/\r\n|\r/g, '\n');
    };
    try {
      while (true) {
        const { value, done } = await raceTimeout(reader.read());
        if (done) break;
        touchTimeout();
        appendDecoded(decoder.decode(value, { stream: true }), false);
        const boundary = buffer.lastIndexOf('\n\n');
        if (boundary !== -1) {
          const chunk = buffer.slice(0, boundary + 2);
          buffer = buffer.slice(boundary + 2);
          for (const payload of parseSseEvents(chunk)) {
            onPayload(payload);
          }
          // The server may hold the stream open after its final response.
          if (shouldStop()) {
            reader.cancel().catch(() => {});
            return true;
          }
        }
      }
    } catch (streamErr) {
      reader.cancel?.().catch(() => {});
      throw streamErr;
    }
    appendDecoded(decoder.decode(), true);
    for (const payload of parseSseEvents(buffer)) {
      onPayload(payload);
    }
    return false;
  }
  const text = await raceTimeout(res.text());
  for (const payload of parseSseEvents(text)) {
    onPayload(payload);
  }
  return false;
}

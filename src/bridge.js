import readline from 'node:readline';
import {
  defaultConfigDir,
  getStoredAuth,
  loginWithOAuth,
  raceWithSignal,
  refreshAccessToken,
  resolveAccessToken,
} from './auth.js';
import { PACKAGE_VERSION, normalizeMcpUrl } from './constants.js';

export const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
export const DEFAULT_EXPIRY_SKEW_MS = 5_000;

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

export class StdioHttpBridge {
  constructor({
    mcpUrl,
    token,
    env = process.env,
    configDir = defaultConfigDir(env),
    fetchImpl = fetch,
    openUrl,
    interactive = true,
    timeoutMs = Number(env.LINEARBITS_MCP_TIMEOUT_MS) || DEFAULT_BRIDGE_TIMEOUT_MS,
    expirySkewMs = DEFAULT_EXPIRY_SKEW_MS,
    onOutput = (line) => process.stdout.write(`${line}\n`),
    logger = (msg) => process.stderr.write(`${msg}\n`),
  } = {}) {
    this.mcpUrl = normalizeMcpUrl(mcpUrl);
    this.staticToken = String(token || env.LINEARBITS_MCP_TOKEN || '').trim();
    this.env = env;
    this.configDir = configDir;
    this.fetchImpl = fetchImpl;
    this.openUrl = openUrl;
    this.interactive = interactive;
    this.timeoutMs = timeoutMs;
    this.expirySkewMs = expirySkewMs;
    this.onOutput = onOutput;
    this.logger = logger;
    this.protocolVersion = '';
    this.cachedAuth = null;
    this.authPromise = null;
    this.refreshPromise = null;
    this.authGeneration = 0;
  }

  isFreshAuth(entry) {
    const tok = entry?.token || entry?.accessToken;
    if (!tok) return false;
    const expiresAt = entry?.expiresAt;
    return !expiresAt || Date.now() + this.expirySkewMs < expiresAt;
  }

  cacheRecord(record, fallbackToken = '') {
    const tok = record?.accessToken || fallbackToken;
    if (!tok) return null;
    this.cachedAuth = {
      token: tok,
      expiresAt: record?.expiresAt ?? null,
      record: record ?? null,
    };
    return tok;
  }

  async ensureToken({ forceRefresh = false, failedToken = '' } = {}) {
    if (this.staticToken) {
      return this.staticToken;
    }

    if (forceRefresh) {
      if (
        failedToken &&
        this.isFreshAuth(this.cachedAuth) &&
        this.cachedAuth.token !== failedToken
      ) {
        return this.cachedAuth.token;
      }
      if (this.refreshPromise) {
        return this.refreshPromise;
      }
      this.authGeneration += 1;
      this.refreshPromise = (async () => {
        if (
          failedToken &&
          this.isFreshAuth(this.cachedAuth) &&
          this.cachedAuth.token !== failedToken
        ) {
          return this.cachedAuth.token;
        }
        const stored = getStoredAuth(this.mcpUrl, this.configDir);
        if (failedToken && this.isFreshAuth(stored) && stored.accessToken !== failedToken) {
          return this.cacheRecord(stored);
        }
        this.cachedAuth = null;
        if (stored?.refreshToken) {
          const refreshed = await refreshAccessToken({
            mcpUrl: this.mcpUrl,
            record: stored,
            configDir: this.configDir,
            fetchImpl: this.fetchImpl,
            timeoutMs: this.timeoutMs,
          });
          if (refreshed?.accessToken) {
            return this.cacheRecord(refreshed);
          }
          if (failedToken) {
            const latest = getStoredAuth(this.mcpUrl, this.configDir);
            if (this.isFreshAuth(latest) && latest.accessToken !== failedToken) {
              return this.cacheRecord(latest);
            }
          }
        }
        if (!this.interactive) {
          throw new Error(
            'LinearBits access token expired. Run `linearbits-mcp login` or set LINEARBITS_MCP_TOKEN.',
          );
        }
        const fresh = await loginWithOAuth({
          mcpUrl: this.mcpUrl,
          configDir: this.configDir,
          fetchImpl: this.fetchImpl,
          openUrl: this.openUrl,
          logger: this.logger,
          httpTimeoutMs: this.timeoutMs,
        });
        return this.cacheRecord(fresh);
      })();
      try {
        return await this.refreshPromise;
      } finally {
        this.refreshPromise = null;
      }
    }

    if (this.isFreshAuth(this.cachedAuth)) {
      return this.cachedAuth.token;
    }
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    if (this.authPromise) {
      return this.authPromise;
    }
    const generation = this.authGeneration;
    this.authPromise = (async () => {
      const resolved = await resolveAccessToken({
        mcpUrl: this.mcpUrl,
        token: this.staticToken,
        env: this.env,
        configDir: this.configDir,
        interactive: this.interactive,
        fetchImpl: this.fetchImpl,
        openUrl: this.openUrl,
        logger: this.logger,
        timeoutMs: this.timeoutMs,
        expirySkewMs: this.expirySkewMs,
      });
      if (!resolved?.token) {
        throw new Error(
          'Not authenticated with LinearBits. Run `linearbits-mcp login` or set LINEARBITS_MCP_TOKEN.',
        );
      }
      if (generation === this.authGeneration) {
        this.cacheRecord(resolved.record, resolved.token);
        return resolved.token;
      }
      return this.isFreshAuth(this.cachedAuth) ? this.cachedAuth.token : resolved.token;
    })();
    try {
      return await this.authPromise;
    } finally {
      this.authPromise = null;
    }
  }

  buildHeaders(token, parsedReq) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      'User-Agent': `linearbits-mcp/${PACKAGE_VERSION}`,
    };
    const metaVersion = parsedReq?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
    const version = metaVersion || this.protocolVersion;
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

  async sendRequest(rawLine) {
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      this.emitError(null, -32700, 'Parse error');
      return;
    }
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      (Array.isArray(parsed) && !parsed.length)
    ) {
      this.emitError(null, -32600, 'Invalid Request');
      return;
    }
    // Ids still owed a reply. Notifications and the client's own responses owe none.
    const awaiting = new Set(
      (Array.isArray(parsed) ? parsed : [parsed])
        .filter((msg) => msg?.method !== undefined && msg.id !== undefined)
        .map((msg) => msg.id),
    );
    const expectsReply = awaiting.size > 0;
    const failAwaiting = (message) => {
      for (const id of awaiting) this.emitError(id, -32000, message);
      awaiting.clear();
    };

    const dispatchOnce = async (token) => {
      const timeoutMs = Number(this.timeoutMs);
      if (!(timeoutMs > 0)) {
        const res = await this.fetchImpl(this.mcpUrl, {
          method: 'POST',
          headers: this.buildHeaders(token, parsed),
          body: rawLine,
        });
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
        new DOMException(`LinearBits MCP request timed out after ${timeoutMs}ms`, 'TimeoutError');
      const touchTimeout = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          controller.abort(makeTimeoutError());
        }, timeoutMs);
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
          this.fetchImpl(this.mcpUrl, {
            method: 'POST',
            headers: this.buildHeaders(token, parsed),
            body: rawLine,
            signal: controller.signal,
          }),
        );
        touchTimeout();
        return { res, touchTimeout, clearAttemptTimeout, raceTimeout };
      } catch (err) {
        clearAttemptTimeout();
        throw err;
      }
    };

    let attempt = null;
    try {
      let token = await this.ensureToken();
      attempt = await dispatchOnce(token);

      if (attempt.res.status === 401 && !this.staticToken) {
        attempt.clearAttemptTimeout();
        attempt.res.body?.cancel?.().catch(() => {});
        token = await this.ensureToken({ forceRefresh: true, failedToken: token });
        attempt = await dispatchOnce(token);
      }

      const { res, touchTimeout, raceTimeout } = attempt;
      if (res.status === 202 || res.status === 204) {
        failAwaiting(`LinearBits MCP returned HTTP ${res.status} without a response`);
        return;
      }

      if (!res.ok) {
        const errText = await raceTimeout(res.text());
        if (expectsReply) {
          let message = `LinearBits MCP HTTP ${res.status}`;
          try {
            const errJson = JSON.parse(errText);
            if (errJson?.error?.message) message = errJson.error.message;
            else if (errJson?.error && typeof errJson.error === 'string') message = errJson.error;
          } catch {
            if (errText.trim()) message = `${message}: ${errText.trim().slice(0, 200)}`;
          }
          failAwaiting(message);
        }
        return;
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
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
                  this.relay(parsed, payload, awaiting);
                }
                // The server may hold the stream open after its final response.
                if (expectsReply && awaiting.size === 0) {
                  reader.cancel().catch(() => {});
                  return;
                }
              }
            }
          } catch (streamErr) {
            reader.cancel?.().catch(() => {});
            throw streamErr;
          }
          appendDecoded(decoder.decode(), true);
          for (const payload of parseSseEvents(buffer)) {
            this.relay(parsed, payload, awaiting);
          }
        } else {
          const text = await raceTimeout(res.text());
          for (const payload of parseSseEvents(text)) {
            this.relay(parsed, payload, awaiting);
          }
        }
        failAwaiting('LinearBits MCP closed the stream without a response');
        return;
      }

      const text = await raceTimeout(res.text());
      const trimmed = text.trim();
      if (trimmed) {
        this.relay(parsed, trimmed, awaiting);
      }
      failAwaiting('LinearBits MCP returned no response to this request');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (awaiting.size > 0) {
        failAwaiting(message);
      } else {
        this.logger(
          `[linearbits-mcp] ${expectsReply ? 'stream' : 'notification'} error: ${message}`,
        );
      }
    } finally {
      attempt?.clearAttemptTimeout();
    }
  }

  emitError(id, code, message) {
    this.onOutput(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
  }

  /**
   * Write one server payload as one stdio line (stdio framing is newline
   * delimited, HTTP bodies may be pretty-printed) and mark what it answers.
   */
  relay(req, payloadText, awaiting) {
    let payload;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      this.logger('[linearbits-mcp] dropped a server payload that is not JSON');
      return;
    }
    for (const msg of Array.isArray(payload) ? payload : [payload]) {
      if (msg?.method === undefined) awaiting.delete(msg?.id);
    }
    if (req?.method === 'initialize' && payload?.result?.protocolVersion) {
      this.protocolVersion = String(payload.result.protocolVersion);
    }
    this.onOutput(JSON.stringify(payload));
  }

  start(input = process.stdin) {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    const pending = new Set();
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const task = this.sendRequest(trimmed)
        .catch((err) => {
          this.logger(`[linearbits-mcp] ${err instanceof Error ? err.message : err}`);
        })
        .finally(() => pending.delete(task));
      pending.add(task);
    });
    return new Promise((resolve) => {
      rl.on('close', () => {
        Promise.allSettled(pending).then(() => resolve());
      });
    });
  }
}

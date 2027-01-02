import readline from 'node:readline';
import {
  defaultConfigDir,
  getStoredAuth,
  loginWithOAuth,
  refreshAccessToken,
  resolveAccessToken,
} from './auth.js';
import { envSetting, isLoopbackHost, normalizeMcpUrl } from './constants.js';
import { timeoutFromEnv } from './httpTimeout.js';
import { writeStderrLog } from './logger.js';
import {
  buildMcpRequestHeaders,
  consumeSseStream,
  dispatchMcpRequest,
  formatHttpErrorMessage,
  isInitializeRequest,
  parseSseEvents,
  terminateMcpSession,
} from './streamableHttp.js';

export { parseSseEvents };

export const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
export const DEFAULT_EXPIRY_SKEW_MS = 5_000;
const MAX_IN_FLIGHT = 32;

export class StdioHttpBridge {
  constructor({
    mcpUrl,
    token,
    env = process.env,
    configDir = defaultConfigDir(env),
    fetchImpl = fetch,
    openUrl,
    interactive = true,
    timeoutMs = timeoutFromEnv(env, DEFAULT_BRIDGE_TIMEOUT_MS),
    expirySkewMs = DEFAULT_EXPIRY_SKEW_MS,
    onOutput = (line) => process.stdout.write(`${line}\n`),
    logger = (msg) => writeStderrLog('warn', msg),
  } = {}) {
    this.mcpUrl = normalizeMcpUrl(mcpUrl);
    this.staticToken = envSetting(token) || envSetting(env.LINEARBITS_MCP_TOKEN);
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
    this.sessionId = '';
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
      // Adopt a sibling process's already-rotated token before waiting on an in-flight lookup.
      const preStored = getStoredAuth(this.mcpUrl, this.configDir);
      if (failedToken && this.isFreshAuth(preStored) && preStored.accessToken !== failedToken) {
        this.authGeneration += 1;
        return this.cacheRecord(preStored);
      }
      // Wait for an in-flight non-forced lookup so single-use refresh tokens are not spent twice.
      if (this.authPromise) {
        await this.authPromise;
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
      if (this.refreshPromise) {
        return await this.refreshPromise;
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
    return buildMcpRequestHeaders({
      token,
      parsedReq,
      protocolVersion: this.protocolVersion,
      sessionId: this.sessionId,
    });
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

    const dispatch = (token) =>
      dispatchMcpRequest({
        fetchImpl: this.fetchImpl,
        mcpUrl: this.mcpUrl,
        headers: this.buildHeaders(token, parsed),
        body: rawLine,
        timeoutMs: this.timeoutMs,
      });

    let attempt = null;
    try {
      let token = await this.ensureToken();
      attempt = await dispatch(token);

      if (attempt.res.status === 401 && !this.staticToken) {
        attempt.clearAttemptTimeout();
        attempt.res.body?.cancel?.().catch(() => {});
        token = await this.ensureToken({ forceRefresh: true, failedToken: token });
        attempt = await dispatch(token);
      }

      const { res, touchTimeout, raceTimeout } = attempt;
      if (res.status === 202 || res.status === 204) {
        res.body?.cancel?.().catch(() => {});
        failAwaiting(`LinearBits MCP returned HTTP ${res.status} without a response`);
        return;
      }

      if (!res.ok) {
        if (res.status === 401) {
          this.cachedAuth = null;
        }
        if (res.status === 404 && this.sessionId) {
          this.sessionId = '';
        }
        const errText = await raceTimeout(res.text());
        const message = formatHttpErrorMessage(res.status, errText, {
          retryAfter: res.headers.get('retry-after') || '',
          hint: res.status === 401 ? this.signInHint() : '',
        });
        if (!expectsReply) {
          this.logger(`[linearbits-mcp] the server refused a notification: ${message}`);
          return;
        }
        if (res.status !== 401) this.relayErrorBody(errText, awaiting);
        failAwaiting(message);
        return;
      }

      if (isInitializeRequest(parsed)) {
        const sid = res.headers.get('mcp-session-id');
        this.sessionId = sid ? sid.trim() : '';
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        const stoppedEarly = await consumeSseStream({
          res,
          raceTimeout,
          touchTimeout,
          onPayload: (payload) => this.relay(parsed, payload, awaiting),
          shouldStop: () => expectsReply && awaiting.size === 0,
        });
        if (!stoppedEarly) {
          failAwaiting('LinearBits MCP closed the stream without a response');
        }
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

  signInHint() {
    return this.staticToken
      ? 'Check the token in LINEARBITS_MCP_TOKEN or --token, or create a new one under Profile -> Integrations.'
      : 'Run `linearbits-mcp login` to sign in again.';
  }

  /** Pass on a JSON-RPC error the server sent with a failed status, so its code and data survive. */
  relayErrorBody(errText, awaiting) {
    let payload;
    try {
      payload = JSON.parse(errText);
    } catch {
      return;
    }
    if (!Number.isInteger(payload?.error?.code) || typeof payload.error.message !== 'string')
      return;
    const id = awaiting.has(payload.id)
      ? payload.id
      : awaiting.size === 1
        ? [...awaiting][0]
        : null;
    if (id === null) return;
    awaiting.delete(id);
    this.onOutput(JSON.stringify({ jsonrpc: '2.0', id, error: payload.error }));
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
    if (payload === null || typeof payload !== 'object') {
      this.logger('[linearbits-mcp] dropped a server payload that is not a JSON object or array');
      return;
    }
    const initIds = new Set(
      (Array.isArray(req) ? req : [req])
        .filter((msg) => msg?.method === 'initialize' && msg.id !== undefined)
        .map((msg) => msg.id),
    );
    for (const msg of Array.isArray(payload) ? payload : [payload]) {
      if (msg?.method === undefined) awaiting.delete(msg?.id);
      if (initIds.has(msg?.id) && msg?.result?.protocolVersion) {
        this.protocolVersion = String(msg.result.protocolVersion);
      }
    }
    this.onOutput(JSON.stringify(payload));
  }

  async close() {
    const sid = this.sessionId;
    if (!sid) return false;
    this.sessionId = '';
    let storedToken = '';
    if (!this.staticToken && !this.isFreshAuth(this.cachedAuth)) {
      try {
        storedToken = getStoredAuth(this.mcpUrl, this.configDir)?.accessToken || '';
      } catch {
        storedToken = '';
      }
    }
    const token =
      this.staticToken ||
      (this.isFreshAuth(this.cachedAuth) ? this.cachedAuth.token : '') ||
      storedToken;
    if (!token) return false;
    return terminateMcpSession({
      fetchImpl: this.fetchImpl,
      mcpUrl: this.mcpUrl,
      token,
      sessionId: sid,
      protocolVersion: this.protocolVersion,
      timeoutMs: Math.min(this.timeoutMs > 0 ? this.timeoutMs : 5_000, 5_000),
    });
  }

  async start(input = process.stdin) {
    const { protocol, hostname } = new URL(this.mcpUrl);
    if (protocol === 'http:' && !isLoopbackHost(hostname)) {
      this.logger(
        `[linearbits-mcp] warning: ${this.mcpUrl} is not encrypted, so others on the network can read your token. Use https://.`,
      );
    }
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    const pending = new Set();
    let resume;
    try {
      for await (const line of rl) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const task = this.sendRequest(trimmed)
          .catch((err) => {
            this.logger(`[linearbits-mcp] ${err instanceof Error ? err.message : err}`);
          })
          .finally(() => {
            pending.delete(task);
            resume?.();
            resume = undefined;
          });
        pending.add(task);
        if (pending.size === MAX_IN_FLIGHT) {
          await new Promise((resolve) => { resume = resolve; });
        }
      }
    } finally {
      await Promise.allSettled(pending);
      await this.close();
    }
  }
}

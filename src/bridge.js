import readline from 'node:readline';
import {
  defaultConfigDir,
  getStoredAuth,
  loginWithOAuth,
  refreshAccessToken,
  resolveAccessToken,
} from './auth.js';
import { PACKAGE_VERSION, normalizeMcpUrl } from './constants.js';

/**
 * Parse a text/event-stream body into discrete JSON-RPC payloads.
 */
export function parseSseEvents(rawText) {
  const events = [];
  let dataLines = [];
  for (const line of String(rawText).split(/\r?\n/)) {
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
      dataLines.push(line.slice(5).trimStart());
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
    this.onOutput = onOutput;
    this.logger = logger;
    this.protocolVersion = '';
    this.authPromise = null;
  }

  async ensureToken({ forceRefresh = false } = {}) {
    if (this.staticToken) {
      return this.staticToken;
    }
    if (this.authPromise) {
      return this.authPromise;
    }
    this.authPromise = (async () => {
      if (forceRefresh) {
        const stored = getStoredAuth(this.mcpUrl, this.configDir);
        if (stored?.refreshToken) {
          const refreshed = await refreshAccessToken({
            mcpUrl: this.mcpUrl,
            record: stored,
            configDir: this.configDir,
            fetchImpl: this.fetchImpl,
          });
          if (refreshed?.accessToken) {
            return refreshed.accessToken;
          }
        }
        if (!this.interactive) {
          throw new Error(
            'LinearBits access token expired. Run `npx @linearbits/mcp login` or set LINEARBITS_MCP_TOKEN.',
          );
        }
        const fresh = await loginWithOAuth({
          mcpUrl: this.mcpUrl,
          configDir: this.configDir,
          fetchImpl: this.fetchImpl,
          openUrl: this.openUrl,
          logger: this.logger,
        });
        return fresh.accessToken;
      }

      const resolved = await resolveAccessToken({
        mcpUrl: this.mcpUrl,
        token: this.staticToken,
        env: this.env,
        configDir: this.configDir,
        interactive: this.interactive,
        fetchImpl: this.fetchImpl,
        openUrl: this.openUrl,
        logger: this.logger,
      });
      if (!resolved?.token) {
        throw new Error(
          'Not authenticated with LinearBits. Run `npx @linearbits/mcp login` or set LINEARBITS_MCP_TOKEN.',
        );
      }
      return resolved.token;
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
      const targetName =
        parsedReq.method === 'tools/call' || parsedReq.method === 'prompts/get'
          ? parsedReq.params?.name
          : parsedReq.method === 'resources/read'
            ? parsedReq.params?.uri
            : '';
      if (targetName) {
        headers['Mcp-Name'] = targetName;
      }
    }
    return headers;
  }

  async sendRequest(rawLine) {
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      return;
    }
    const isNotification = parsed.id === undefined;

    const dispatchOnce = async (token) => {
      return this.fetchImpl(this.mcpUrl, {
        method: 'POST',
        headers: this.buildHeaders(token, parsed),
        body: rawLine,
      });
    };

    try {
      let token = await this.ensureToken();
      let res = await dispatchOnce(token);

      if (res.status === 401 && !this.staticToken) {
        token = await this.ensureToken({ forceRefresh: true });
        res = await dispatchOnce(token);
      }

      if (res.status === 202 || res.status === 204) {
        return;
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const boundary = buffer.lastIndexOf('\n\n');
            if (boundary !== -1) {
              const chunk = buffer.slice(0, boundary + 2);
              buffer = buffer.slice(boundary + 2);
              for (const payload of parseSseEvents(chunk)) {
                this.observeResponse(parsed, payload);
                this.onOutput(payload);
              }
            }
          }
          buffer += decoder.decode();
          for (const payload of parseSseEvents(buffer)) {
            this.observeResponse(parsed, payload);
            this.onOutput(payload);
          }
          return;
        }
        const text = await res.text();
        for (const payload of parseSseEvents(text)) {
          this.observeResponse(parsed, payload);
          this.onOutput(payload);
        }
        return;
      }

      const text = await res.text();
      if (!res.ok) {
        if (!isNotification) {
          let message = `LinearBits MCP HTTP ${res.status}`;
          try {
            const errJson = JSON.parse(text);
            if (errJson?.error?.message) message = errJson.error.message;
            else if (errJson?.error && typeof errJson.error === 'string') message = errJson.error;
          } catch {
            if (text.trim()) message = `${message}: ${text.trim().slice(0, 200)}`;
          }
          this.onOutput(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id,
              error: { code: -32000, message },
            }),
          );
        }
        return;
      }

      const trimmed = text.trim();
      if (trimmed) {
        this.observeResponse(parsed, trimmed);
        this.onOutput(trimmed);
      }
    } catch (err) {
      if (!isNotification) {
        this.onOutput(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            error: {
              code: -32000,
              message: err instanceof Error ? err.message : String(err),
            },
          }),
        );
      } else {
        this.logger(`[linearbits-mcp] notification error: ${err instanceof Error ? err.message : err}`);
      }
    }
  }

  observeResponse(req, payloadText) {
    if (req?.method !== 'initialize') return;
    try {
      const msg = JSON.parse(payloadText);
      if (msg?.result?.protocolVersion) {
        this.protocolVersion = String(msg.result.protocolVersion);
      }
    } catch {
      // Ignore non-JSON payloads.
    }
  }

  start(input = process.stdin) {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    const pending = new Set();
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const task = this.sendRequest(trimmed).finally(() => pending.delete(task));
      pending.add(task);
    });
    return new Promise((resolve) => {
      rl.on('close', () => {
        Promise.allSettled([...pending]).then(() => resolve());
      });
    });
  }
}

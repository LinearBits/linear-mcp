import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFileAtomic } from './atomicFile.js';
import { DEFAULT_OAUTH_SCOPES, PACKAGE_VERSION, normalizeMcpUrl } from './constants.js';

export function defaultConfigDir(env = process.env) {
  if (env.LINEARBITS_MCP_CONFIG_DIR) {
    return path.resolve(env.LINEARBITS_MCP_CONFIG_DIR);
  }
  if (process.platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, 'linearbits-mcp');
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'linearbits-mcp');
}

export function tokenStorePath(configDir = defaultConfigDir()) {
  return path.join(configDir, 'tokens.json');
}

export function readTokenStore(configDir = defaultConfigDir()) {
  const file = tokenStorePath(configDir);
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeTokenStore(data, configDir = defaultConfigDir()) {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileAtomic(tokenStorePath(configDir), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
}

export function clearStoredAuth(mcpUrl, configDir = defaultConfigDir()) {
  const key = normalizeMcpUrl(mcpUrl);
  const store = readTokenStore(configDir);
  if (!Object.hasOwn(store, key)) {
    return false;
  }
  delete store[key];
  writeTokenStore(store, configDir);
  return true;
}

export async function revokeStoredAuth(
  mcpUrl,
  { configDir = defaultConfigDir(), fetchImpl = fetch, timeoutMs = 5_000, localOnly = false } = {},
) {
  const endpoint = normalizeMcpUrl(mcpUrl);
  const record = getStoredAuth(endpoint, configDir);
  if (!record) {
    return { cleared: false, revoked: false, revokeError: '' };
  }
  let revoked = false;
  let revokeError = '';
  const tokenToRevoke = record.refreshToken || record.accessToken || '';
  if (!localOnly && record.revocationEndpoint && tokenToRevoke) {
    try {
      const body = new URLSearchParams({ token: tokenToRevoke });
      if (record.refreshToken) {
        body.set('token_type_hint', 'refresh_token');
      }
      if (record.clientId) {
        body.set('client_id', record.clientId);
      }
      const res = await fetchWithTimeout(
        fetchImpl,
        record.revocationEndpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        },
        timeoutMs,
      );
      if (res.ok) {
        revoked = true;
      } else {
        revokeError = `HTTP ${res.status}`;
      }
    } catch (err) {
      revokeError = err instanceof Error ? err.message : String(err);
    }
  }
  clearStoredAuth(endpoint, configDir);
  return { cleared: true, revoked, revokeError };
}

export function getStoredAuth(mcpUrl, configDir = defaultConfigDir()) {
  const key = normalizeMcpUrl(mcpUrl);
  const store = readTokenStore(configDir);
  return store[key] || null;
}

function saveStoredAuth(mcpUrl, record, configDir = defaultConfigDir()) {
  const key = normalizeMcpUrl(mcpUrl);
  const store = readTokenStore(configDir);
  store[key] = record;
  writeTokenStore(store, configDir);
}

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

export function createPkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function readJsonOrNull(res) {
  try {
    const parsed = await res.json();
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function discoverOAuthMetadata(
  mcpUrl,
  fetchImpl = fetch,
  { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {},
) {
  const endpoint = normalizeMcpUrl(mcpUrl);
  const u = new URL(endpoint);
  const origin = u.origin;

  let protectedResource = null;
  for (const candidate of [
    `${origin}/.well-known/oauth-protected-resource${u.pathname}`,
    `${origin}/.well-known/oauth-protected-resource`,
  ]) {
    const res = await fetchWithTimeout(
      fetchImpl,
      candidate,
      { headers: { Accept: 'application/json' } },
      timeoutMs,
    );
    if (res.ok) {
      const data = await readJsonOrNull(res);
      if (data) {
        protectedResource = data;
        break;
      }
    }
  }

  const authIssuer = protectedResource?.authorization_servers?.[0]?.replace(/\/+$/, '') || origin;
  const authCandidates = [];
  if (authIssuer === origin && u.pathname && u.pathname !== '/') {
    authCandidates.push(`${authIssuer}/.well-known/oauth-authorization-server${u.pathname}`);
  }
  authCandidates.push(
    `${authIssuer}/.well-known/oauth-authorization-server`,
    `${authIssuer}/.well-known/openid-configuration`,
  );

  let authServer = null;
  for (const candidate of authCandidates) {
    const res = await fetchWithTimeout(
      fetchImpl,
      candidate,
      { headers: { Accept: 'application/json' } },
      timeoutMs,
    );
    if (res.ok) {
      const data = await readJsonOrNull(res);
      if (data?.authorization_endpoint && data?.token_endpoint) {
        authServer = data;
        break;
      }
    }
  }

  if (!authServer?.authorization_endpoint || !authServer?.token_endpoint) {
    throw new Error(`Could not discover OAuth 2.1 metadata for ${endpoint}`);
  }

  return {
    resource: protectedResource?.resource || endpoint,
    protectedResource,
    authServer,
  };
}

/** The program that opens a URL. Never a shell: `cmd /c start` splits the URL at its first `&`. */
export function openerCommand(platform, targetUrl) {
  if (platform === 'darwin') return { command: 'open', args: [targetUrl] };
  if (platform === 'win32') {
    return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', targetUrl] };
  }
  return { command: 'xdg-open', args: [targetUrl] };
}

export function openBrowser(targetUrl, platform = process.platform) {
  const { command, args } = openerCommand(platform, targetUrl);
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    // A missing opener (headless Linux, containers) is reported here, not thrown.
    // The URL is already printed, so the user can still open it by hand.
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function refreshAccessToken({
  mcpUrl,
  record,
  configDir = defaultConfigDir(),
  fetchImpl = fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
}) {
  if (!record?.refreshToken || !record?.clientId || !record?.tokenEndpoint) {
    return null;
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: record.refreshToken,
    client_id: record.clientId,
    resource: record.resource || normalizeMcpUrl(mcpUrl),
  });
  const res = await fetchWithTimeout(
    fetchImpl,
    record.tokenEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    },
    timeoutMs,
  );
  if (res.status === 408 || res.status === 429 || res.status >= 500) {
    throw new Error(
      `LinearBits token refresh is temporarily unavailable (HTTP ${res.status}). Try again shortly.`,
    );
  }
  if (!res.ok) {
    return null;
  }
  const data = await readJsonOrNull(res);
  if (!data?.access_token) {
    return null;
  }
  const expiresIn = Number(data.expires_in) || 3600;
  const next = {
    ...record,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || record.refreshToken,
    scope: data.scope || record.scope,
    expiresAt: Date.now() + Math.max(60, expiresIn - 30) * 1000,
    updatedAt: new Date().toISOString(),
  };
  saveStoredAuth(mcpUrl, next, configDir);
  return next;
}

const CALLBACK_CLOSE_GRACE_MS = 250;

// A browser can hold a preconnected socket open without sending a request,
// which would keep close() waiting after the tokens are already saved.
async function closeCallbackServer(server) {
  const force = setTimeout(() => server.closeAllConnections(), CALLBACK_CLOSE_GRACE_MS);
  try {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });
  } finally {
    clearTimeout(force);
  }
}

export async function loginWithOAuth({
  mcpUrl,
  scopes = DEFAULT_OAUTH_SCOPES,
  configDir = defaultConfigDir(),
  fetchImpl = fetch,
  openUrl = openBrowser,
  logger = (msg) => process.stderr.write(`${msg}\n`),
  timeoutMs = 5 * 60 * 1000,
  httpTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  clientName = `LinearBits MCP CLI (${PACKAGE_VERSION})`,
} = {}) {
  const endpoint = normalizeMcpUrl(mcpUrl);
  const { resource, authServer } = await discoverOAuthMetadata(endpoint, fetchImpl, {
    timeoutMs: httpTimeoutMs,
  });
  if (!authServer.registration_endpoint) {
    throw new Error(
      'Authorization server does not advertise a Dynamic Client Registration endpoint',
    );
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const { verifier, challenge } = createPkcePair();

  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const callbackServer = http.createServer((req, res) => {
    res.setHeader('Connection', 'close');
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const gotState = reqUrl.searchParams.get('state');
    const errCode = reqUrl.searchParams.get('error');
    const code = reqUrl.searchParams.get('code');
    if (gotState !== state) {
      // Ignore stray or mismatched callbacks so they cannot abort an in-flight login.
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>Invalid OAuth callback</h1><p>State mismatch. You can close this tab.</p>');
      return;
    }
    if (errCode) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>LinearBits connection cancelled</h1><p>You can close this tab.</p>');
      rejectCode(new Error(`OAuth authorization failed: ${errCode}`));
      return;
    }
    if (!code) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>Invalid OAuth callback</h1><p>Missing authorization code.</p>');
      rejectCode(new Error('OAuth callback missing authorization code'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:34rem;margin:auto">' +
        '<h1>Connected to LinearBits</h1>' +
        '<p>Authorization succeeded. You can close this window and return to your AI assistant.</p>' +
        '</body></html>',
    );
    resolveCode(code);
  });

  await new Promise((resolve, reject) => {
    callbackServer.once('error', reject);
    callbackServer.listen(0, '127.0.0.1', resolve);
  });

  const addr = callbackServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  const timer = setTimeout(() => {
    rejectCode(new Error('Timed out waiting for OAuth approval in browser'));
  }, timeoutMs);
  timer.unref?.();

  try {
    const existing = getStoredAuth(endpoint, configDir);
    let clientId = existing?.clientId;
    if (!clientId) {
      const regRes = await fetchWithTimeout(
        fetchImpl,
        authServer.registration_endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            client_name: clientName,
            redirect_uris: [redirectUri],
            token_endpoint_auth_method: 'none',
          }),
        },
        httpTimeoutMs,
      );
      if (!regRes.ok) {
        const text = await regRes.text().catch(() => '');
        throw new Error(`Dynamic client registration failed (${regRes.status}): ${text}`);
      }
      const regData = await readJsonOrNull(regRes);
      if (typeof regData?.client_id !== 'string' || !regData.client_id.trim()) {
        throw new Error('Dynamic client registration returned an invalid client_id');
      }
      clientId = regData.client_id.trim();
    }

    const authorizeUrl = new URL(authServer.authorization_endpoint);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('client_id', clientId);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('code_challenge', challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('resource', resource);
    if (scopes) {
      authorizeUrl.searchParams.set('scope', scopes);
    }

    logger(`[linearbits-mcp] Opening browser to approve access:\n${authorizeUrl.toString()}`);
    if (openUrl) {
      openUrl(authorizeUrl.toString());
    }

    const code = await codePromise;

    const tokenForm = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource,
    });
    const tokRes = await fetchWithTimeout(
      fetchImpl,
      authServer.token_endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: tokenForm.toString(),
      },
      httpTimeoutMs,
    );
    if (!tokRes.ok) {
      const text = await tokRes.text().catch(() => '');
      throw new Error(`OAuth token exchange failed (${tokRes.status}): ${text}`);
    }
    const tok = await readJsonOrNull(tokRes);
    if (typeof tok?.access_token !== 'string' || !tok.access_token.trim()) {
      throw new Error('OAuth token endpoint returned an invalid access_token');
    }
    const expiresIn = Number(tok.expires_in) || 3600;
    const record = {
      mcpUrl: endpoint,
      resource,
      clientId,
      tokenEndpoint: authServer.token_endpoint,
      revocationEndpoint: authServer.revocation_endpoint || '',
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || '',
      scope: tok.scope || scopes,
      expiresAt: Date.now() + Math.max(60, expiresIn - 30) * 1000,
      updatedAt: new Date().toISOString(),
    };
    saveStoredAuth(endpoint, record, configDir);
    return record;
  } finally {
    clearTimeout(timer);
    await closeCallbackServer(callbackServer);
  }
}

export async function resolveAccessToken({
  mcpUrl,
  token,
  env = process.env,
  configDir = defaultConfigDir(env),
  interactive = true,
  fetchImpl = fetch,
  openUrl = openBrowser,
  logger = (msg) => process.stderr.write(`${msg}\n`),
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  expirySkewMs = 0,
} = {}) {
  const staticToken = String(token || env.LINEARBITS_MCP_TOKEN || '').trim();
  if (staticToken) {
    return { token: staticToken, kind: 'static' };
  }

  const endpoint = normalizeMcpUrl(mcpUrl);
  const stored = getStoredAuth(endpoint, configDir);
  if (stored?.accessToken) {
    if (!stored.expiresAt || Date.now() + expirySkewMs < stored.expiresAt) {
      return { token: stored.accessToken, kind: 'oauth', record: stored };
    }
    const refreshed = await refreshAccessToken({
      mcpUrl: endpoint,
      record: stored,
      configDir,
      fetchImpl,
      timeoutMs,
    });
    if (refreshed?.accessToken) {
      return { token: refreshed.accessToken, kind: 'oauth', record: refreshed };
    }
    // Refresh tokens rotate: another bridge process may have spent this one and
    // saved its successor while our request was in flight.
    const latest = getStoredAuth(endpoint, configDir);
    if (
      latest?.accessToken &&
      latest.accessToken !== stored.accessToken &&
      (!latest.expiresAt || Date.now() + expirySkewMs < latest.expiresAt)
    ) {
      return { token: latest.accessToken, kind: 'oauth', record: latest };
    }
  }

  if (!interactive) {
    return null;
  }
  const fresh = await loginWithOAuth({
    mcpUrl: endpoint,
    configDir,
    fetchImpl,
    openUrl,
    logger,
    httpTimeoutMs: timeoutMs,
  });
  return { token: fresh.accessToken, kind: 'oauth', record: fresh };
}

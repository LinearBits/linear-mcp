import crypto from 'node:crypto';
import {
  DEFAULT_OAUTH_SCOPES,
  PACKAGE_VERSION,
  envSetting,
  isLoopbackHost,
  normalizeMcpUrl,
} from './constants.js';
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  describeErrorBody,
  fetchWithTimeout,
  raceWithSignal,
  readJsonOrNull,
} from './httpTimeout.js';
import {
  createPkcePair,
  openBrowser,
  openerCommand,
  startOAuthCallbackServer,
} from './oauthCallback.js';
import {
  clearStoredAuth,
  defaultConfigDir,
  getStoredAuth,
  readTokenStore,
  saveStoredAuth,
  tokenStorePath,
  writeTokenStore,
} from './tokenStore.js';

export {
  DEFAULT_FETCH_TIMEOUT_MS,
  clearStoredAuth,
  createPkcePair,
  defaultConfigDir,
  fetchWithTimeout,
  getStoredAuth,
  openBrowser,
  openerCommand,
  raceWithSignal,
  readTokenStore,
  tokenStorePath,
  writeTokenStore,
};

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
      const revocationUrl = validateOAuthEndpointUrl(
        record.revocationEndpoint,
        endpoint,
        'revocation_endpoint',
      );
      const body = new URLSearchParams({ token: tokenToRevoke });
      if (record.refreshToken) {
        body.set('token_type_hint', 'refresh_token');
      }
      if (record.clientId) {
        body.set('client_id', record.clientId);
      }
      const res = await fetchWithTimeout(
        fetchImpl,
        revocationUrl,
        {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        },
        timeoutMs,
      );
      if (res.ok) {
        revoked = true;
      } else {
        const errText = await res.text().catch(() => '');
        const reason = describeErrorBody(errText);
        revokeError = reason ? `HTTP ${res.status}: ${reason}` : `HTTP ${res.status}`;
      }
    } catch (err) {
      revokeError = err instanceof Error ? err.message : String(err);
    }
  }
  clearStoredAuth(endpoint, configDir);
  return { cleared: true, revoked, revokeError };
}

function validateOAuthEndpointUrl(rawUrl, mcpUrl, label) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error(`Invalid OAuth ${label}: URL must be a non-empty string`);
  }
  let parsed;
  let mcpParsed;
  try {
    parsed = new URL(rawUrl.trim());
    mcpParsed = new URL(mcpUrl);
  } catch {
    throw new Error(`Invalid OAuth ${label}: malformed URL`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid OAuth ${label}: credentials in URL are not allowed`);
  }
  if (parsed.protocol === 'https:') {
    return parsed.toString();
  }
  if (
    parsed.protocol === 'http:' &&
    isLoopbackHost(mcpParsed.hostname) &&
    isLoopbackHost(parsed.hostname)
  ) {
    return parsed.toString();
  }
  throw new Error(`Invalid OAuth ${label}: insecure scheme ${parsed.protocol}`);
}

// The server forgets a client once its last refresh token has expired (30 days).
// Its sign-in page then never calls back, so an old client id must not be reused.
const CLIENT_REUSE_MS = 25 * 24 * 60 * 60 * 1000;

function isClientStillRegistered(record) {
  return Date.now() - Date.parse(record.updatedAt) < CLIENT_REUSE_MS;
}

function httpReason(status, text) {
  const reason = describeErrorBody(text);
  return `(HTTP ${status})${reason ? `: ${reason}` : ''}`;
}

function computeExpiresAt(rawExpiresIn) {
  const parsed = Number(rawExpiresIn);
  const expiresIn = Number.isFinite(parsed) && parsed > 0 ? parsed : 3600;
  const skew = Math.min(30, Math.floor(expiresIn / 2));
  return Date.now() + Math.max(0, expiresIn - skew) * 1000;
}

export async function discoverOAuthMetadata(
  mcpUrl,
  fetchImpl = fetch,
  { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {},
) {
  const endpoint = normalizeMcpUrl(mcpUrl);
  const u = new URL(endpoint);
  const origin = u.origin;

  const prmCandidates = [];
  if (u.pathname && u.pathname !== '/') {
    prmCandidates.push(`${origin}/.well-known/oauth-protected-resource${u.pathname}`);
  }
  prmCandidates.push(`${origin}/.well-known/oauth-protected-resource`);

  let protectedResource = null;
  for (const candidate of prmCandidates) {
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
    } else {
      res.body?.cancel?.().catch(() => {});
    }
  }

  const rawIssuer = Array.isArray(protectedResource?.authorization_servers)
    ? protectedResource.authorization_servers[0]
    : undefined;
  const authIssuer =
    typeof rawIssuer === 'string' && rawIssuer.trim()
      ? validateOAuthEndpointUrl(rawIssuer, endpoint, 'authorization_servers[0]').replace(
          /\/+$/,
          '',
        )
      : origin;
  const authIssuerUrl = new URL(authIssuer);
  const authIssuerPath = authIssuerUrl.pathname.replace(/\/+$/, '');
  const authCandidates = [];
  if (authIssuerPath) {
    // RFC 8414 §3 inserts /.well-known/oauth-authorization-server before the issuer path.
    authCandidates.push(
      `${authIssuerUrl.origin}/.well-known/oauth-authorization-server${authIssuerPath}`,
      `${authIssuer}/.well-known/openid-configuration`,
    );
  } else {
    if (authIssuer === origin && u.pathname && u.pathname !== '/') {
      authCandidates.push(`${authIssuer}/.well-known/oauth-authorization-server${u.pathname}`);
    }
    authCandidates.push(
      `${authIssuer}/.well-known/oauth-authorization-server`,
      `${authIssuer}/.well-known/openid-configuration`,
    );
  }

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
        if (
          typeof data.issuer === 'string' &&
          data.issuer.trim() &&
          data.issuer.replace(/\/+$/, '') !== authIssuer
        ) {
          throw new Error(
            `OAuth authorization server issuer mismatch: expected ${authIssuer}, got ${data.issuer}`,
          );
        }
        authServer = data;
        break;
      }
    } else {
      res.body?.cancel?.().catch(() => {});
    }
  }

  if (!authServer?.authorization_endpoint || !authServer?.token_endpoint) {
    throw new Error(`Could not discover OAuth 2.1 metadata for ${endpoint}`);
  }
  authServer.authorization_endpoint = validateOAuthEndpointUrl(
    authServer.authorization_endpoint,
    endpoint,
    'authorization_endpoint',
  );
  authServer.token_endpoint = validateOAuthEndpointUrl(
    authServer.token_endpoint,
    endpoint,
    'token_endpoint',
  );
  if (authServer.registration_endpoint) {
    authServer.registration_endpoint = validateOAuthEndpointUrl(
      authServer.registration_endpoint,
      endpoint,
      'registration_endpoint',
    );
  }
  if (authServer.revocation_endpoint) {
    authServer.revocation_endpoint = validateOAuthEndpointUrl(
      authServer.revocation_endpoint,
      endpoint,
      'revocation_endpoint',
    );
  }

  return {
    resource: protectedResource?.resource || endpoint,
    protectedResource,
    authServer,
  };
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
  const endpoint = normalizeMcpUrl(mcpUrl);
  const tokenEndpoint = validateOAuthEndpointUrl(record.tokenEndpoint, endpoint, 'token_endpoint');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: record.refreshToken,
    client_id: record.clientId,
    resource: record.resource || endpoint,
  });
  const res = await fetchWithTimeout(
    fetchImpl,
    tokenEndpoint,
    {
      method: 'POST',
      redirect: 'error',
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
    const failure = await readJsonOrNull(res);
    const latest = getStoredAuth(endpoint, configDir);
    if (
      (failure?.error === 'invalid_client' || failure?.code === 'invalid_client') &&
      latest?.refreshToken === record.refreshToken
    ) {
      saveStoredAuth(endpoint, { ...latest, clientId: '' }, configDir);
    }
    return null;
  }
  const data = await readJsonOrNull(res);
  if (!data?.access_token) {
    return null;
  }
  const next = {
    ...record,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || record.refreshToken,
    scope: data.scope || record.scope,
    expiresAt: computeExpiresAt(data.expires_in),
    updatedAt: new Date().toISOString(),
  };
  saveStoredAuth(mcpUrl, next, configDir);
  return next;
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
  const callback = await startOAuthCallbackServer({ state, timeoutMs });
  const { redirectUri, codePromise } = callback;

  try {
    const existing = getStoredAuth(endpoint, configDir);
    let clientId =
      existing?.tokenEndpoint === authServer.token_endpoint && isClientStillRegistered(existing)
        ? existing.clientId
        : undefined;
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
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          }),
        },
        httpTimeoutMs,
      );
      if (!regRes.ok) {
        const text = await regRes.text().catch(() => '');
        throw new Error(`Dynamic client registration failed ${httpReason(regRes.status, text)}`);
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
        redirect: 'error',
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
      throw new Error(`OAuth token exchange failed ${httpReason(tokRes.status, text)}`);
    }
    const tok = await readJsonOrNull(tokRes);
    if (typeof tok?.access_token !== 'string' || !tok.access_token.trim()) {
      throw new Error('OAuth token endpoint returned an invalid access_token');
    }
    const record = {
      mcpUrl: endpoint,
      resource,
      clientId,
      tokenEndpoint: authServer.token_endpoint,
      revocationEndpoint: authServer.revocation_endpoint || '',
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token || '',
      scope: tok.scope || scopes,
      expiresAt: computeExpiresAt(tok.expires_in),
      updatedAt: new Date().toISOString(),
    };
    saveStoredAuth(endpoint, record, configDir);
    return record;
  } finally {
    await callback.close();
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
  const staticToken = envSetting(token) || envSetting(env.LINEARBITS_MCP_TOKEN);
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

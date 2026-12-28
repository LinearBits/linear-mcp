import {
  DEFAULT_FETCH_TIMEOUT_MS,
  defaultConfigDir,
  fetchWithTimeout,
  resolveAccessToken,
} from './auth.js';
import { DEFAULT_MCP_URL, PACKAGE_VERSION, normalizeMcpUrl } from './constants.js';
import { describeErrorBody, timeoutFromEnv } from './httpTimeout.js';

const CORS_TEST_ORIGIN = 'https://claude.ai';
const MAX_TOOL_LIST_PAGES = 10;

export async function runDoctor({
  mcpUrl = DEFAULT_MCP_URL,
  token = '',
  env = process.env,
  configDir = defaultConfigDir(env),
  fetchImpl = fetch,
  timeoutMs = timeoutFromEnv(env, DEFAULT_FETCH_TIMEOUT_MS),
  loginCommand = 'linearbits-mcp login',
} = {}) {
  const endpoint = normalizeMcpUrl(mcpUrl);
  const parsedEndpoint = new URL(endpoint);
  const origin = parsedEndpoint.origin;

  const probeJson = async (name, url) => {
    try {
      const res = await fetchWithTimeout(
        fetchImpl,
        url,
        { headers: { Accept: 'application/json' } },
        timeoutMs,
      );
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        // Non-JSON response
      }
      const dupIssues = name === 'MCP Server Card' && data ? cardDuplicateIssues(data) : [];
      return {
        check: {
          name,
          url,
          ok: res.ok && data !== null && dupIssues.length === 0,
          status: res.status,
          cors: res.headers.get('access-control-allow-origin') || '',
          summary: !res.ok
            ? `HTTP ${res.status}`
            : !data
              ? `HTTP ${res.status}, but the answer is not JSON`
              : dupIssues.length > 0
                ? `${summarizeProbe(name, data)} — ${dupIssues.join('; ')}`
                : summarizeProbe(name, data),
        },
        data,
      };
    } catch (err) {
      return {
        check: {
          name,
          url,
          ok: false,
          status: 0,
          summary: err instanceof Error ? err.message : String(err),
        },
        data: null,
      };
    }
  };

  const probeChallenge = async () => {
    try {
      const res = await fetchWithTimeout(
        fetchImpl,
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-11-25' },
          }),
        },
        timeoutMs,
      );
      const wwwAuth = res.headers.get('www-authenticate') || '';
      const hasMeta = wwwAuth.includes('resource_metadata=');
      return {
        name: 'Unauthenticated OAuth Challenge',
        url: endpoint,
        ok: res.status === 401 && hasMeta,
        status: res.status,
        summary: hasMeta
          ? '401 with resource_metadata challenge'
          : `status=${res.status} www-authenticate=${wwwAuth}`,
      };
    } catch (err) {
      return {
        name: 'Unauthenticated OAuth Challenge',
        url: endpoint,
        ok: false,
        status: 0,
        summary: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const probeCors = async () => {
    try {
      const res = await fetchWithTimeout(
        fetchImpl,
        endpoint,
        {
          method: 'OPTIONS',
          headers: {
            Origin: CORS_TEST_ORIGIN,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
          },
        },
        timeoutMs,
      );
      const allowOrigin = res.headers.get('access-control-allow-origin') || '';
      const allowedHeaderList = (res.headers.get('access-control-allow-headers') || '')
        .toLowerCase()
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean);
      const originOk = allowOrigin === '*' || allowOrigin === CORS_TEST_ORIGIN;
      const headersOk =
        allowedHeaderList.includes('*') || allowedHeaderList.includes('authorization');
      const ok = (res.status === 200 || res.status === 204) && originOk && headersOk;
      const allowHeaders = allowedHeaderList.join(', ');
      return {
        name: 'CORS Preflight',
        url: endpoint,
        ok,
        status: res.status,
        cors: allowOrigin,
        summary: ok
          ? `status=${res.status} allow-origin=${allowOrigin}`
          : `status=${res.status} allow-origin=${allowOrigin || '(missing)'} allow-headers=${allowHeaders || '(missing)'}`,
      };
    } catch (err) {
      return {
        name: 'CORS Preflight',
        url: endpoint,
        ok: false,
        status: 0,
        summary: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const [prm, asm, oidc, card, challengeCheck, corsCheck] = await Promise.all([
    probeJson(
      'OAuth Protected Resource',
      `${origin}/.well-known/oauth-protected-resource${parsedEndpoint.pathname}`,
    ),
    probeJson('OAuth Authorization Server', `${origin}/.well-known/oauth-authorization-server`),
    probeJson('OpenID Discovery Alias', `${origin}/.well-known/openid-configuration`),
    probeJson('MCP Server Card', `${origin}/.well-known/mcp/server-card.json`),
    probeChallenge(),
    probeCors(),
  ]);

  const rawAdvertisedAuth = prm.data?.authorization_servers?.[0];
  const rawIssuer = asm.data?.issuer;
  const advertisedAuth =
    typeof rawAdvertisedAuth === 'string' ? rawAdvertisedAuth.replace(/\/+$/, '') : '';
  const issuer = typeof rawIssuer === 'string' ? rawIssuer.replace(/\/+$/, '') : '';
  if (prm.check.ok && asm.check.ok && advertisedAuth && issuer && advertisedAuth !== issuer) {
    prm.check.ok = false;
    prm.check.summary += ` — issuer mismatch (${advertisedAuth} != ${issuer})`;
  }

  const checks = [prm.check, asm.check, oidc.check, card.check, challengeCheck, corsCheck];

  // Optional authenticated handshake + paginated tools/list if a token is available locally
  let auth = null;
  let authError = '';
  try {
    auth = await resolveAccessToken({
      mcpUrl: endpoint,
      token,
      env,
      configDir,
      interactive: false,
      fetchImpl,
      timeoutMs,
    });
  } catch (err) {
    authError = err instanceof Error ? err.message : String(err);
  }

  if (authError) {
    checks.push({
      name: 'Local Credentials',
      url: endpoint,
      ok: false,
      status: 0,
      summary: authError,
    });
  } else if (auth?.token) {
    try {
      const initRes = await fetchWithTimeout(
        fetchImpl,
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${auth.token}`,
            'User-Agent': `linearbits-mcp/${PACKAGE_VERSION}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-11-25',
              capabilities: {},
              clientInfo: { name: 'linearbits-mcp-doctor', version: PACKAGE_VERSION },
            },
          }),
        },
        timeoutMs,
      );
      const initText = await initRes.text().catch(() => '');
      let initJson = null;
      try {
        initJson = initText ? JSON.parse(initText) : null;
      } catch {
        initJson = null;
      }
      const initReason = describeErrorBody(initText);
      const initOk = initRes.ok && Boolean(initJson?.result?.serverInfo?.name);
      checks.push({
        name: 'Authenticated initialize',
        url: endpoint,
        ok: initOk,
        status: initRes.status,
        summary: initJson?.result?.serverInfo
          ? `${initJson.result.serverInfo.name} v${initJson.result.serverInfo.version} (${initJson.result.protocolVersion})`
          : initRes.status === 401
            ? `HTTP 401 (token invalid, expired, or revoked — run \`${loginCommand}\` or check LINEARBITS_MCP_TOKEN)`
            : `HTTP ${initRes.status}${initReason ? `: ${initReason}` : ''}`,
      });

      if (initOk) {
        const { tools, status, ok, error } = await fetchAllTools({
          endpoint,
          token: auth.token,
          protocolVersion: String(initJson.result.protocolVersion || ''),
          fetchImpl,
          timeoutMs,
        });
        const count = tools.length;
        const dupes = findDuplicateNames(tools, 'name');
        checks.push({
          name: 'Authenticated tools/list',
          url: endpoint,
          ok: ok && count > 0 && dupes.length === 0,
          status,
          summary:
            dupes.length > 0
              ? `${count} tool(s) available — duplicate tool(s): ${dupes.join(', ')}`
              : ok
                ? `${count} tool(s) available`
                : `The tool list could not be read (${error || `HTTP ${status}`})`,
        });
      }
    } catch (err) {
      checks.push({
        name: 'Authenticated MCP Handshake',
        url: endpoint,
        ok: false,
        status: 0,
        summary: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    checks.push({
      name: 'Local Credentials',
      url: endpoint,
      ok: true,
      status: 0,
      skipped: true,
      summary: `No stored OAuth token or LINEARBITS_MCP_TOKEN (run \`${loginCommand}\` to test authenticated calls)`,
    });
  }

  return {
    endpoint,
    ok: checks.every((c) => c.ok),
    checks,
  };
}

async function fetchAllTools({ endpoint, token, protocolVersion, fetchImpl, timeoutMs }) {
  const tools = [];
  const seenCursors = new Set();
  let cursor = '';
  let status = 0;

  for (let page = 0; page < MAX_TOOL_LIST_PAGES; page++) {
    const params = cursor ? { cursor } : {};
    const res = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': `linearbits-mcp/${PACKAGE_VERSION}`,
          ...(protocolVersion ? { 'MCP-Protocol-Version': protocolVersion } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: page + 2, method: 'tools/list', params }),
      },
      timeoutMs,
    );
    status = res.status;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { tools, status, ok: false, error: describeErrorBody(errText) };
    }
    const text = await res.text().catch(() => '');
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!Array.isArray(json?.result?.tools)) {
      return { tools, status, ok: false, error: describeErrorBody(text) };
    }
    tools.push(...json.result.tools);
    const nextCursor = json.result.nextCursor;
    if (!nextCursor || typeof nextCursor !== 'string' || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return { tools, status, ok: true };
}

function findDuplicateNames(items, key = 'name') {
  const seen = new Set();
  const dupes = new Set();
  for (const item of items) {
    const value = item?.[key];
    if (!value) continue;
    if (seen.has(value)) dupes.add(value);
    else seen.add(value);
  }
  return [...dupes];
}

function cardDuplicateIssues(data) {
  const issues = [];
  const dupTools = findDuplicateNames(Array.isArray(data.tools) ? data.tools : [], 'name');
  if (dupTools.length > 0) issues.push(`duplicate tool(s): ${dupTools.join(', ')}`);
  const dupRes = findDuplicateNames(Array.isArray(data.resources) ? data.resources : [], 'uri');
  if (dupRes.length > 0) issues.push(`duplicate resource(s): ${dupRes.join(', ')}`);
  const dupPrompts = findDuplicateNames(Array.isArray(data.prompts) ? data.prompts : [], 'name');
  if (dupPrompts.length > 0) issues.push(`duplicate prompt(s): ${dupPrompts.join(', ')}`);
  return issues;
}

function summarizeProbe(name, data) {
  if (name === 'MCP Server Card') {
    const tools = Array.isArray(data.tools) ? data.tools.length : 0;
    const resources = Array.isArray(data.resources) ? data.resources.length : 0;
    const prompts = Array.isArray(data.prompts) ? data.prompts.length : 0;
    const parts = [`${tools} tools`, `${resources} resources`];
    if (prompts > 0) parts.push(`${prompts} prompts`);
    return `${data.name || 'unknown'} v${data.version || '?'} (${parts.join(', ')})`;
  }
  if (data.authorization_endpoint) {
    return `issuer=${data.issuer} auth=${data.authorization_endpoint}`;
  }
  if (data.resource) {
    return `resource=${data.resource} scopes=${[data.scopes_supported ?? []].flat().join(',')}`;
  }
  return 'OK';
}

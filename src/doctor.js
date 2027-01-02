import {
  DEFAULT_FETCH_TIMEOUT_MS,
  defaultConfigDir,
  fetchWithTimeout,
  resolveAccessToken,
} from './auth.js';
import { DEFAULT_MCP_URL, PACKAGE_VERSION, normalizeMcpUrl } from './constants.js';
import { describeErrorBody, timeoutFromEnv } from './httpTimeout.js';
import { parseSseEvents } from './streamableHttp.js';

const CORS_TEST_ORIGINS = ['https://chatgpt.com', 'https://claude.ai'];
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
      const isObject = data !== null && typeof data === 'object' && !Array.isArray(data);
      const dupIssues = name === 'MCP Server Card' && isObject ? cardDuplicateIssues(data) : [];
      return {
        check: {
          name,
          url,
          ok: res.ok && isObject && dupIssues.length === 0,
          status: res.status,
          cors: res.headers.get('access-control-allow-origin') || '',
          summary: !res.ok
            ? `HTTP ${res.status}`
            : !isObject
              ? `HTTP ${res.status}, but the answer is not JSON`
              : dupIssues.length > 0
                ? `${summarizeProbe(name, data)} — ${dupIssues.join('; ')}`
                : summarizeProbe(name, data),
        },
        data: isObject ? data : null,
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
      res.body?.cancel?.().catch(() => {});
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

  const probeCorsForOrigin = async (testOrigin) => {
    const res = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: 'OPTIONS',
        headers: {
          Origin: testOrigin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
        },
      },
      timeoutMs,
    );
    const allowOrigin = res.headers.get('access-control-allow-origin') || '';
    const allowHeadersRaw = res.headers.get('access-control-allow-headers') || '';
    res.body?.cancel?.().catch(() => {});
    const allowedHeaderList = allowHeadersRaw
      .toLowerCase()
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const originOk = allowOrigin === '*' || allowOrigin === testOrigin;
    const headersOk =
      allowedHeaderList.includes('*') ||
      (allowedHeaderList.includes('authorization') && allowedHeaderList.includes('content-type'));
    const ok = (res.status === 200 || res.status === 204) && originOk && headersOk;
    return {
      origin: testOrigin,
      ok,
      status: res.status,
      allowOrigin,
      allowHeaders: allowedHeaderList.join(', '),
    };
  };

  const probeCors = async () => {
    try {
      const results = await Promise.all(CORS_TEST_ORIGINS.map(probeCorsForOrigin));
      const failed = results.filter((r) => !r.ok);
      const primary = failed[0] || results[0];
      const ok = failed.length === 0;
      return {
        name: 'CORS Preflight',
        url: endpoint,
        ok,
        status: primary.status,
        cors: primary.allowOrigin,
        summary: ok
          ? `status=${primary.status} allow-origin=${CORS_TEST_ORIGINS.join(', ')}`
          : `status=${primary.status} origin=${primary.origin} allow-origin=${primary.allowOrigin || '(missing)'} allow-headers=${primary.allowHeaders || '(missing)'}`,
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

  const prmPath =
    parsedEndpoint.pathname && parsedEndpoint.pathname !== '/' ? parsedEndpoint.pathname : '';
  const [prm, asm, oidc, card, challengeCheck, corsCheck] = await Promise.all([
    probeJson(
      'OAuth Protected Resource',
      `${origin}/.well-known/oauth-protected-resource${prmPath}`,
    ),
    probeJson('OAuth Authorization Server', `${origin}/.well-known/oauth-authorization-server`),
    probeJson('OpenID Discovery Alias', `${origin}/.well-known/openid-configuration`),
    probeJson('MCP Server Card', `${origin}/.well-known/mcp/server-card.json`),
    probeChallenge(),
    probeCors(),
  ]);

  const rawAdvertisedAuth = Array.isArray(prm.data?.authorization_servers)
    ? prm.data.authorization_servers[0]
    : undefined;
  const rawIssuer = asm.data?.issuer;
  const advertisedAuth =
    typeof rawAdvertisedAuth === 'string' ? rawAdvertisedAuth.replace(/\/+$/, '') : '';
  const issuer = typeof rawIssuer === 'string' ? rawIssuer.replace(/\/+$/, '') : '';
  if (prm.check.ok && asm.check.ok && advertisedAuth && issuer && advertisedAuth !== issuer) {
    prm.check.ok = false;
    prm.check.summary += ` — issuer mismatch (${advertisedAuth} != ${issuer})`;
  }

  const readinessCheck = evaluatePluginReadiness(endpoint, asm.data, card.data);
  const checks = [
    prm.check,
    asm.check,
    oidc.check,
    card.check,
    challengeCheck,
    corsCheck,
    readinessCheck,
  ];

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
            Accept: 'application/json, text/event-stream',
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
      const initJson = parseRpcResponseText(initRes, initText, 1);
      const sessionId = (initRes.headers.get('mcp-session-id') || '').trim();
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
          sessionId,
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
          summary: !ok
            ? `The tool list could not be read (${error || `HTTP ${status}`})${dupes.length > 0 ? ` — duplicate tool(s): ${dupes.join(', ')}` : ''}`
            : dupes.length > 0
              ? `${count} tool(s) available — duplicate tool(s): ${dupes.join(', ')}`
              : `${count} tool(s) available`,
        });

        const caps = initJson.result.capabilities || {};
        const proto = String(initJson.result.protocolVersion || '');
        const extraChecks = [];
        if (caps.resources) {
          extraChecks.push(
            probeAuthenticatedList({
              name: 'Authenticated resources/list',
              method: 'resources/list',
              resultKey: 'resources',
              requestId: 100,
              endpoint,
              token: auth.token,
              protocolVersion: proto,
              sessionId,
              fetchImpl,
              timeoutMs,
            }),
          );
        }
        if (caps.prompts) {
          extraChecks.push(
            probeAuthenticatedList({
              name: 'Authenticated prompts/list',
              method: 'prompts/list',
              resultKey: 'prompts',
              requestId: 101,
              endpoint,
              token: auth.token,
              protocolVersion: proto,
              sessionId,
              fetchImpl,
              timeoutMs,
            }),
          );
        }
        if (extraChecks.length > 0) {
          checks.push(...(await Promise.all(extraChecks)));
        }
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

function parseRpcResponseText(res, text, requestId) {
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream')) {
    let fallback = null;
    for (const payload of parseSseEvents(text)) {
      try {
        const msg = JSON.parse(payload);
        if (!msg || typeof msg !== 'object') continue;
        if (msg.id === requestId) return msg;
        if (!fallback && msg.method === undefined) fallback = msg;
      } catch {
        // Ignore non-JSON SSE events.
      }
    }
    return fallback;
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function doctorRpcHeaders(token, protocolVersion = '', sessionId = '') {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${token}`,
    'User-Agent': `linearbits-mcp/${PACKAGE_VERSION}`,
    ...(protocolVersion ? { 'MCP-Protocol-Version': protocolVersion } : {}),
    ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
  };
}

async function fetchAllTools({
  endpoint,
  token,
  protocolVersion,
  sessionId = '',
  fetchImpl,
  timeoutMs,
}) {
  const tools = [];
  const seenCursors = new Set();
  let cursor = '';
  let status = 0;

  for (let page = 0; page < MAX_TOOL_LIST_PAGES; page++) {
    const params = cursor ? { cursor } : {};
    const requestId = page + 2;
    const res = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: doctorRpcHeaders(token, protocolVersion, sessionId),
        body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'tools/list', params }),
      },
      timeoutMs,
    );
    status = res.status;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { tools, status, ok: false, error: describeErrorBody(errText) };
    }
    const text = await res.text().catch(() => '');
    const json = parseRpcResponseText(res, text, requestId);
    if (!Array.isArray(json?.result?.tools)) {
      return { tools, status, ok: false, error: describeErrorBody(text) };
    }
    tools.push(...json.result.tools);
    const nextCursor = json.result.nextCursor;
    if (!nextCursor || typeof nextCursor !== 'string') {
      return { tools, status, ok: true };
    }
    if (seenCursors.has(nextCursor)) {
      return {
        tools,
        status,
        ok: false,
        error: 'Server returned a repeated pagination cursor',
      };
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    tools,
    status,
    ok: false,
    error: `Tool list exceeded ${MAX_TOOL_LIST_PAGES} pages`,
  };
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

function evaluatePluginReadiness(endpoint, authData, cardData) {
  const issues = [];
  const highlights = [];
  const pkce = Array.isArray(authData?.code_challenge_methods_supported)
    ? authData.code_challenge_methods_supported
    : [];
  if (pkce.includes('S256')) highlights.push('PKCE S256');
  else issues.push('OAuth metadata missing PKCE S256');

  const hasDcr = Boolean(authData?.registration_endpoint);
  const hasCimd = Boolean(authData?.client_id_metadata_document_supported);
  if (hasDcr && hasCimd) highlights.push('DCR + CIMD');
  else if (hasDcr) highlights.push('DCR');
  else if (hasCimd) highlights.push('CIMD');
  else issues.push('OAuth metadata advertises neither DCR nor CIMD');

  const tools = Array.isArray(cardData?.tools) ? cardData.tools : [];
  const searchTool = tools.find((t) => t?.name === 'search');
  const fetchTool = tools.find((t) => t?.name === 'fetch');
  if (searchTool && fetchTool) {
    if (searchTool.annotations?.readOnlyHint && fetchTool.annotations?.readOnlyHint) {
      highlights.push('ChatGPT search/fetch');
    } else {
      issues.push('search/fetch tools must set readOnlyHint: true');
    }
  } else {
    issues.push('missing ChatGPT search/fetch tools');
  }
  const missingHints = tools.filter((t) => typeof t?.annotations?.readOnlyHint !== 'boolean');
  if (tools.length > 0 && missingHints.length === 0) {
    highlights.push(`${tools.length} annotated tools`);
  } else if (missingHints.length > 0) {
    issues.push(`${missingHints.length} tool(s) missing readOnlyHint annotation`);
  }

  return {
    name: 'ChatGPT & LLM Plugin Readiness',
    url: endpoint,
    ok: issues.length === 0,
    status: issues.length === 0 ? 200 : 0,
    summary: issues.length === 0 ? highlights.join(', ') : issues.join('; '),
  };
}

async function probeAuthenticatedList({
  name,
  method,
  resultKey,
  requestId,
  endpoint,
  token,
  protocolVersion,
  sessionId = '',
  fetchImpl,
  timeoutMs,
}) {
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: doctorRpcHeaders(token, protocolVersion, sessionId),
        body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params: {} }),
      },
      timeoutMs,
    );
    const text = await res.text().catch(() => '');
    const json = parseRpcResponseText(res, text, requestId);
    const items = json?.result?.[resultKey];
    const ok = res.ok && Array.isArray(items);
    return {
      name,
      url: endpoint,
      ok,
      status: res.status,
      summary: ok
        ? `${items.length} ${resultKey} available`
        : `Could not read ${method} (${describeErrorBody(text) || `HTTP ${res.status}`})`,
    };
  } catch (err) {
    return {
      name,
      url: endpoint,
      ok: false,
      status: 0,
      summary: err instanceof Error ? err.message : String(err),
    };
  }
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

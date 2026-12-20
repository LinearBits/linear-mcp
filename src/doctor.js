import {
  DEFAULT_FETCH_TIMEOUT_MS,
  defaultConfigDir,
  fetchWithTimeout,
  resolveAccessToken,
} from './auth.js';
import { DEFAULT_MCP_URL, PACKAGE_VERSION, normalizeMcpUrl } from './constants.js';

export async function runDoctor({
  mcpUrl = DEFAULT_MCP_URL,
  token = '',
  env = process.env,
  configDir = defaultConfigDir(env),
  fetchImpl = fetch,
  timeoutMs = Number(env.LINEARBITS_MCP_TIMEOUT_MS) || DEFAULT_FETCH_TIMEOUT_MS,
} = {}) {
  const endpoint = normalizeMcpUrl(mcpUrl);
  const origin = new URL(endpoint).origin;
  const checks = [];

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
      const list = Array.isArray(data?.tools) ? data.tools : [];
      const dupes = findDuplicateNames(list);
      checks.push({
        name,
        url,
        ok: res.ok && data !== null && (name !== 'MCP Server Card' || dupes.length === 0),
        status: res.status,
        cors: res.headers.get('access-control-allow-origin') || '',
        summary: data
          ? dupes.length > 0 && name === 'MCP Server Card'
            ? `${summarizeProbe(name, data)} — duplicate tool(s): ${dupes.join(', ')}`
            : summarizeProbe(name, data)
          : text.slice(0, 120),
      });
      return data;
    } catch (err) {
      checks.push({
        name,
        url,
        ok: false,
        status: 0,
        summary: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  await probeJson('OAuth Protected Resource', `${origin}/.well-known/oauth-protected-resource${new URL(endpoint).pathname}`);
  await probeJson('OAuth Authorization Server', `${origin}/.well-known/oauth-authorization-server`);
  await probeJson('OpenID Discovery Alias', `${origin}/.well-known/openid-configuration`);
  await probeJson('MCP Server Card', `${origin}/.well-known/mcp/server-card.json`);

  // Check unauthenticated 401 challenge (must advertise resource_metadata)
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
      },
      timeoutMs,
    );
    const wwwAuth = res.headers.get('www-authenticate') || '';
    const hasMeta = wwwAuth.includes('resource_metadata=');
    checks.push({
      name: 'Unauthenticated OAuth Challenge',
      url: endpoint,
      ok: res.status === 401 && hasMeta,
      status: res.status,
      summary: hasMeta ? '401 with resource_metadata challenge' : `status=${res.status} www-authenticate=${wwwAuth}`,
    });
  } catch (err) {
    checks.push({
      name: 'Unauthenticated OAuth Challenge',
      url: endpoint,
      ok: false,
      status: 0,
      summary: err instanceof Error ? err.message : String(err),
    });
  }

  // Optional authenticated handshake + tools/list if a token is available locally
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
      const initJson = await initRes.json().catch(() => null);
      checks.push({
        name: 'Authenticated initialize',
        url: endpoint,
        ok: initRes.ok && Boolean(initJson?.result?.serverInfo?.name),
        status: initRes.status,
        summary: initJson?.result?.serverInfo
          ? `${initJson.result.serverInfo.name} v${initJson.result.serverInfo.version} (${initJson.result.protocolVersion})`
          : `HTTP ${initRes.status}`,
      });

      const listRes = await fetchWithTimeout(
        fetchImpl,
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        },
        timeoutMs,
      );
      const listJson = await listRes.json().catch(() => null);
      const toolList = Array.isArray(listJson?.result?.tools) ? listJson.result.tools : [];
      const count = toolList.length;
      const dupes = findDuplicateNames(toolList);
      checks.push({
        name: 'Authenticated tools/list',
        url: endpoint,
        ok: listRes.ok && count > 0 && dupes.length === 0,
        status: listRes.status,
        summary:
          dupes.length > 0
            ? `${count} tool(s) available — duplicate tool(s): ${dupes.join(', ')}`
            : `${count} tool(s) available`,
      });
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
      summary: 'No stored OAuth token or LINEARBITS_MCP_TOKEN (run `npx @linearbits/mcp login` to test authenticated calls)',
    });
  }

  return {
    endpoint,
    ok: checks.every((c) => c.ok),
    checks,
  };
}

function findDuplicateNames(items) {
  const seen = new Set();
  const dupes = new Set();
  for (const item of items) {
    const name = item?.name;
    if (!name) continue;
    if (seen.has(name)) dupes.add(name);
    else seen.add(name);
  }
  return [...dupes];
}

function summarizeProbe(name, data) {
  if (name === 'MCP Server Card') {
    const tools = Array.isArray(data.tools) ? data.tools.length : 0;
    const resources = Array.isArray(data.resources) ? data.resources.length : 0;
    return `${data.name || 'unknown'} v${data.version || '?'} (${tools} tools, ${resources} resources)`;
  }
  if (data.authorization_endpoint) {
    return `issuer=${data.issuer} auth=${data.authorization_endpoint}`;
  }
  if (data.resource) {
    return `resource=${data.resource} scopes=${(data.scopes_supported || []).join(',')}`;
  }
  return 'OK';
}


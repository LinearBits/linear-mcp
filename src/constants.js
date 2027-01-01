import { readFileSync } from 'node:fs';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const PACKAGE_NAME = PKG.name;
export const PACKAGE_VERSION = PKG.version;
export const SERVER_REGISTRY_NAME = 'com.linearbits/linearbits';
export const DEFAULT_MCP_URL = 'https://linearbits.com/api/mcp';
export const DEFAULT_APP_URL = 'https://linearbits.com';
export const DOCS_URL = 'https://linearbits.com/mcp';
export const REPO_URL = 'https://github.com/LinearBits/linear-mcp';
export const MCPB_DOWNLOAD_URL = `${REPO_URL}/releases/latest/download/linearbits.mcpb`;
export const CHATGPT_PLUGINS_URL = 'https://chatgpt.com/plugins';
export const DEFAULT_OAUTH_SCOPES = 'profile:read learn:read workspace:read jobs:read erp:read';
export const ALL_OAUTH_SCOPES =
  'profile:read learn:read learn:write workspace:read workspace:write jobs:read jobs:write erp:read erp:write';

export function resolveScopePreset(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return DEFAULT_OAUTH_SCOPES;
  if (value.toLowerCase() === 'all' || value.toLowerCase() === 'read-write') {
    return ALL_OAUTH_SCOPES;
  }
  return value;
}
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

/**
 * A setting from the environment. Desktop hosts can pass an optional setting the user left
 * blank as its literal `${user_config.…}` placeholder, which must count as not set.
 */
export function envSetting(value) {
  const text = String(value ?? '').trim();
  return /^\$\{[^}]*\}$/.test(text) ? '' : text;
}

export function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

export function normalizeMcpUrl(raw) {
  const value = envSetting(raw) || envSetting(process.env.LINEARBITS_MCP_URL) || DEFAULT_MCP_URL;
  if (!URL.canParse(value)) {
    throw new Error(`Invalid MCP URL "${value}". Use a full address such as ${DEFAULT_MCP_URL}`);
  }
  if (value.includes('#')) {
    throw new Error(`The MCP URL must not contain "#": ${value}`);
  }
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported MCP URL scheme: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('The MCP URL must not contain a user name or password. Use --token instead.');
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  return parsed.pathname === '/' && !parsed.search ? parsed.origin : parsed.toString();
}

export function buildCursorDeeplink(mcpUrl = DEFAULT_MCP_URL) {
  const b64 = Buffer.from(JSON.stringify({ url: mcpUrl }), 'utf8').toString('base64');
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=linearbits&config=${encodeURIComponent(b64)}`;
}

export function buildVSCodeDeeplink(mcpUrl = DEFAULT_MCP_URL, insiders = false) {
  const scheme = insiders ? 'vscode-insiders' : 'vscode';
  const payload = JSON.stringify({ name: 'linearbits', type: 'http', url: mcpUrl });
  return `${scheme}:mcp/install?${encodeURIComponent(payload)}`;
}

export function buildClaudeConnectorLink(mcpUrl = DEFAULT_MCP_URL) {
  const params = new URLSearchParams({
    modal: 'add-custom-connector',
    connectorName: 'LinearBits',
    connectorUrl: mcpUrl,
  });
  return `https://claude.ai/customize/connectors?${params.toString()}`;
}

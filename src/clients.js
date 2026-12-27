import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.js';
import { DEFAULT_MCP_URL, REPO_URL, normalizeMcpUrl } from './constants.js';

const README_CLIENTS_URL = `${REPO_URL}#install-by-client`;

function platformConfigBase(platform, home, env) {
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support');
  }
  if (platform === 'win32') {
    return env.APPDATA || path.join(home, 'AppData', 'Roaming');
  }
  return env.XDG_CONFIG_HOME || path.join(home, '.config');
}

function zedConfigPath(platform, home, env) {
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Zed', 'settings.json');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'zed', 'settings.json');
}

function bridgeCommandEntry({ mcpUrl, token, localBridge }) {
  const command = localBridge ? localBridge.command : 'npx';
  const args = localBridge ? [...localBridge.args] : ['-y', '@linearbits/mcp'];
  const env = {
    ...(mcpUrl !== DEFAULT_MCP_URL ? { LINEARBITS_MCP_URL: mcpUrl } : {}),
    ...(token ? { LINEARBITS_MCP_TOKEN: token } : {}),
  };
  return { command, args, env };
}

export function getClientDefinitions({
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const appConfigBase = platformConfigBase(platform, home, env);
  const claudeDesktopPath = path.join(appConfigBase, 'Claude', 'claude_desktop_config.json');
  const vscodePath = path.join(appConfigBase, 'Code', 'User', 'mcp.json');
  const zedPath = zedConfigPath(platform, home, env);
  const clinePath = path.join(
    appConfigBase,
    'Code',
    'User',
    'globalStorage',
    'saoudrizwan.claude-dev',
    'settings',
    'cline_mcp_settings.json',
  );
  const rooCodePath = path.join(
    appConfigBase,
    'Code',
    'User',
    'globalStorage',
    'rooveterinaryinc.roo-cline',
    'settings',
    'mcp_settings.json',
  );

  return [
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      format: 'json',
      configPath: claudeDesktopPath,
      detectDir: path.dirname(claudeDesktopPath),
      rootKey: 'mcpServers',
      usesBridge: true,
      buildEntry: bridgeCommandEntry,
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      format: 'json',
      configPath: path.join(home, '.claude.json'),
      detectDir: path.join(home, '.claude'),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        type: 'http',
        url: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'cursor',
      label: 'Cursor',
      format: 'json',
      configPath: path.join(home, '.cursor', 'mcp.json'),
      detectDir: path.join(home, '.cursor'),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        url: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'vscode',
      label: 'VS Code',
      format: 'json',
      configPath: vscodePath,
      detectDir: path.dirname(vscodePath),
      rootKey: 'servers',
      buildEntry: ({ mcpUrl, token }) => ({
        type: 'http',
        url: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      format: 'json',
      configPath: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      detectDir: path.join(home, '.codeium', 'windsurf'),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        serverUrl: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'codex',
      label: 'OpenAI Codex CLI',
      format: 'toml',
      configPath: path.join(home, '.codex', 'config.toml'),
      detectDir: path.join(home, '.codex'),
      buildTomlSection: ({ mcpUrl, token }) => {
        const lines = [
          '[mcp_servers.linearbits]',
          `url = "${mcpUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`,
        ];
        if (token) {
          lines.push('bearer_token_env_var = "LINEARBITS_MCP_TOKEN"');
        }
        return lines.join('\n');
      },
    },
    {
      id: 'gemini-cli',
      label: 'Google Gemini CLI',
      format: 'json',
      configPath: path.join(home, '.gemini', 'settings.json'),
      detectDir: path.join(home, '.gemini'),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        httpUrl: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      format: 'json',
      configPath: path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
      detectDir: path.join(home, '.gemini', 'antigravity'),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        serverUrl: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'zed',
      label: 'Zed',
      format: 'json',
      configPath: zedPath,
      detectDir: path.dirname(zedPath),
      rootKey: 'context_servers',
      usesBridge: true,
      buildEntry: bridgeCommandEntry,
    },
    {
      id: 'cline',
      label: 'Cline',
      format: 'json',
      configPath: clinePath,
      detectDir: path.dirname(clinePath),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        type: 'streamableHttp',
        url: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
    {
      id: 'roo-code',
      label: 'Roo Code',
      format: 'json',
      configPath: rooCodePath,
      detectDir: path.dirname(rooCodePath),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        type: 'streamable-http',
        url: mcpUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      }),
    },
  ];
}

function cleanEmptyEnv(entry) {
  if (entry?.env && Object.keys(entry.env).length === 0) {
    const { env: _drop, ...rest } = entry;
    return rest;
  }
  return entry;
}

function isLinearbitsTomlHeader(trimmed) {
  return /^\[\s*mcp_servers\s*\.\s*(?:linearbits|"linearbits"|'linearbits')\s*(?:\.[^\]]+)?\]\s*(?:#.*)?$/.test(
    trimmed,
  );
}

/** Comments set apart by a blank line introduce the next table, so they are not ours to drop. */
function commentsAboveNextTable(skippedLines) {
  let start = skippedLines.length;
  while (start > 0 && skippedLines[start - 1].trim().startsWith('#')) start -= 1;
  return start > 0 && skippedLines[start - 1].trim() === '' ? skippedLines.slice(start) : [];
}

function rewriteTomlServerSection(existingText, replacement = null) {
  const lines = String(existingText || '').split(/\r?\n/);
  const out = [];
  let skipping = false;
  let found = false;
  let skipped = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (isLinearbitsTomlHeader(trimmed)) {
      if (!found && replacement !== null) {
        out.push(replacement);
      }
      found = true;
      skipping = true;
      skipped = [];
      continue;
    }
    if (skipping && trimmed.startsWith('[')) {
      if (replacement !== null && out.length > 0 && out[out.length - 1].trim() !== '') {
        out.push('');
      }
      out.push(...commentsAboveNextTable(skipped));
      skipping = false;
    }
    if (skipping) {
      skipped.push(line);
    } else {
      out.push(line);
    }
  }

  if (replacement !== null && !found) {
    if (out.length > 0 && out[out.length - 1].trim() !== '') {
      out.push('');
    }
    out.push(replacement);
  }

  const collapsed = out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\n*$/, '');
  return { text: collapsed ? `${collapsed}\n` : '', found };
}

export function upsertTomlServerSection(existingText, sectionText) {
  return rewriteTomlServerSection(existingText, sectionText).text;
}

export function removeTomlServerSection(existingText) {
  return rewriteTomlServerSection(existingText, null);
}

function readJsonObject(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return {};
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Could not parse existing JSON at ${filePath}: ${err.message}. ` +
        'Comments and trailing commas are not supported. The file was not changed. ' +
        `Edit the linearbits entry by hand: ${README_CLIENTS_URL}`,
    );
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return doc;
}

export function installForClient(
  client,
  { mcpUrl = DEFAULT_MCP_URL, token = '', dryRun = false, localBridge = null } = {},
) {
  const normalizedUrl = normalizeMcpUrl(mcpUrl);
  const filePath = client.configPath;

  const trimmedToken = String(token || '').trim();
  if (client.format === 'toml') {
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    const section = client.buildTomlSection({ mcpUrl: normalizedUrl, token: trimmedToken });
    const next = upsertTomlServerSection(existing, section);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileAtomic(filePath, next, trimmedToken ? { mode: 0o600 } : undefined);
    }
    return { client: client.id, label: client.label, path: filePath, updated: true, dryRun };
  }

  const doc = fs.existsSync(filePath) ? readJsonObject(filePath) : {};
  const rootKey = client.rootKey || 'mcpServers';
  if (!doc[rootKey] || typeof doc[rootKey] !== 'object' || Array.isArray(doc[rootKey])) {
    doc[rootKey] = {};
  }
  doc[rootKey].linearbits = cleanEmptyEnv(
    client.buildEntry({
      mcpUrl: normalizedUrl,
      token: trimmedToken,
      localBridge,
    }),
  );

  if (!dryRun) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileAtomic(
      filePath,
      JSON.stringify(doc, null, 2) + '\n',
      trimmedToken ? { mode: 0o600 } : undefined,
    );
  }

  return { client: client.id, label: client.label, path: filePath, updated: true, dryRun };
}

export function uninstallForClient(client, { dryRun = false } = {}) {
  const filePath = client.configPath;
  if (!fs.existsSync(filePath)) {
    return { client: client.id, label: client.label, path: filePath, removed: false, dryRun };
  }

  if (client.format === 'toml') {
    const existing = fs.readFileSync(filePath, 'utf8');
    const { text, found } = removeTomlServerSection(existing);
    if (!found) {
      return { client: client.id, label: client.label, path: filePath, removed: false, dryRun };
    }
    if (!dryRun) {
      writeFileAtomic(filePath, text);
    }
    return { client: client.id, label: client.label, path: filePath, removed: true, dryRun };
  }

  const doc = readJsonObject(filePath);
  const rootKey = client.rootKey || 'mcpServers';
  if (
    !doc[rootKey] ||
    typeof doc[rootKey] !== 'object' ||
    !Object.hasOwn(doc[rootKey], 'linearbits')
  ) {
    return { client: client.id, label: client.label, path: filePath, removed: false, dryRun };
  }
  delete doc[rootKey].linearbits;
  if (!dryRun) {
    writeFileAtomic(filePath, JSON.stringify(doc, null, 2) + '\n');
  }
  return { client: client.id, label: client.label, path: filePath, removed: true, dryRun };
}

function selectClients({
  targets = [],
  all = false,
  platform,
  home,
  env,
  requireExistingFile = false,
}) {
  const defs = getClientDefinitions({ platform, home, env });
  const byId = new Map(defs.map((d) => [d.id, d]));

  if (targets.length > 0) {
    return [...new Set(targets)].map((t) => {
      const def = byId.get(t);
      if (!def) {
        throw new Error(`Unknown client "${t}". Supported clients: ${[...byId.keys()].join(', ')}`);
      }
      return def;
    });
  }
  if (all) return defs;
  return defs.filter((d) =>
    requireExistingFile
      ? fs.existsSync(d.configPath)
      : fs.existsSync(d.configPath) || fs.existsSync(d.detectDir),
  );
}

export function installClients({
  targets = [],
  all = false,
  mcpUrl = DEFAULT_MCP_URL,
  token = '',
  dryRun = false,
  localBridge = null,
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const selected = selectClients({ targets, all, platform, home, env });
  // One unreadable config must not stop the others or hide what was already written.
  return selected.map((client) => {
    try {
      return installForClient(client, { mcpUrl, token, dryRun, localBridge });
    } catch (err) {
      return {
        client: client.id,
        label: client.label,
        path: client.configPath,
        updated: false,
        dryRun,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

export function uninstallClients({
  targets = [],
  all = false,
  dryRun = false,
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const selected = selectClients({ targets, all, platform, home, env, requireExistingFile: true });
  return selected.map((client) => {
    try {
      return uninstallForClient(client, { dryRun });
    } catch (err) {
      return {
        client: client.id,
        label: client.label,
        path: client.configPath,
        removed: false,
        dryRun,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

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
  const vscodeInsidersPath = path.join(appConfigBase, 'Code - Insiders', 'User', 'mcp.json');
  const zedPath = zedConfigPath(platform, home, env);
  // Both tools let the user move their whole configuration folder.
  const claudeCodeDir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexDir = env.CODEX_HOME || path.join(home, '.codex');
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
      configPath: path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json'),
      detectDir: claudeCodeDir,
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
      id: 'vscode-insiders',
      label: 'VS Code Insiders',
      format: 'json',
      configPath: vscodeInsidersPath,
      detectDir: path.dirname(vscodeInsidersPath),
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
      configPath: path.join(codexDir, 'config.toml'),
      detectDir: codexDir,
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

const CONNECTION_KEYS = new Set([
  'type',
  'url',
  'serverUrl',
  'httpUrl',
  'headers',
  'command',
  'args',
  'env',
]);

/** Clients keep the user's own choices, such as always-allowed tools, beside the connection. */
function clientChoices(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return {};
  return Object.fromEntries(Object.entries(entry).filter(([key]) => !CONNECTION_KEYS.has(key)));
}

function cleanEmptyEnv(entry) {
  if (entry?.env && Object.keys(entry.env).length === 0) {
    const { env: _drop, ...rest } = entry;
    return rest;
  }
  return entry;
}

const TOML_ROOT = String.raw`(?:mcp_servers|"mcp_servers"|'mcp_servers')`;
const TOML_NAME = String.raw`(?:linearbits|"linearbits"|'linearbits')`;
const LINEARBITS_TOML_HEADER_RE = new RegExp(
  `^\\[\\s*${TOML_ROOT}\\s*\\.\\s*${TOML_NAME}\\s*(?:\\.[^\\]]+)?\\]\\s*(?:#.*)?$`,
);
const MCP_SERVERS_TABLE_RE = new RegExp(`^\\[\\s*${TOML_ROOT}\\s*\\]\\s*(?:#.*)?$`);
const INLINE_IN_ROOT = new RegExp(`^${TOML_ROOT}\\s*(?:=|\\.\\s*${TOML_NAME}\\s*[.=])`);
const INLINE_IN_TABLE = new RegExp(`^${TOML_NAME}\\s*[.=]`);

function isLinearbitsTomlHeader(trimmed) {
  return LINEARBITS_TOML_HEADER_RE.test(trimmed);
}

/** Comments set apart by a blank line introduce the next table, so they are not ours to drop. */
function commentsAboveNextTable(skippedLines) {
  let start = skippedLines.length;
  while (start > 0 && skippedLines[start - 1].trim().startsWith('#')) start -= 1;
  return start > 0 && skippedLines[start - 1].trim() === '' ? skippedLines.slice(start) : [];
}

/**
 * Scan one TOML line for an unclosed multi-line string delimiter and the net
 * square-bracket depth change outside strings and comments.
 */
function scanTomlLine(line, open) {
  let rest = line;
  let bracketDelta = 0;
  if (open) {
    const close = open === '"""' ? /^(?:\\.|[^\\])*?"""/.exec(rest) : /^.*?'''/.exec(rest);
    if (!close) return { openString: open, bracketDelta: 0 };
    rest = rest.slice(close[0].length);
  }
  for (const { 0: token, index } of rest.matchAll(/"""|'''|"(?:\\.|[^"\\])*"|'[^']*'|#|\[|\]/g)) {
    if (token === '#') return { openString: '', bracketDelta };
    if (token === '[') bracketDelta += 1;
    else if (token === ']') bracketDelta -= 1;
    else if (token === '"""' || token === "'''") {
      const nested = scanTomlLine(rest.slice(index + 3), token);
      return { openString: nested.openString, bracketDelta: bracketDelta + nested.bracketDelta };
    }
  }
  return { openString: '', bracketDelta };
}

/** Adding a table for a server the file already defines inline would make the TOML invalid. */
function assertNoInlineServer(trimmed, table) {
  const inline =
    (table === '' && INLINE_IN_ROOT.test(trimmed)) ||
    (MCP_SERVERS_TABLE_RE.test(table) && INLINE_IN_TABLE.test(trimmed));
  if (!inline) return;
  throw new Error(
    'The file defines its MCP servers inline, which this tool cannot edit. The file was not changed. ' +
      `Edit the linearbits entry by hand: ${README_CLIENTS_URL}`,
  );
}

function dropTrailingBlankLines(lines) {
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
}

function rewriteTomlServerSection(existingText, replacement = null) {
  const source = String(existingText || '');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const out = [];
  let table = '';
  let openString = '';
  let bracketDepth = 0;
  let skipping = false;
  let found = false;
  let skipped = [];

  for (const line of lines) {
    const inString = openString !== '';
    const inArray = bracketDepth > 0;
    const scan = scanTomlLine(line, openString);
    openString = scan.openString;
    if (inString || inArray) {
      bracketDepth = Math.max(0, bracketDepth + scan.bracketDelta);
      (skipping ? skipped : out).push(line);
      continue;
    }
    const trimmed = line.trim();
    if (isLinearbitsTomlHeader(trimmed)) {
      if (!found && replacement !== null) {
        out.push(...replacement.split('\n'));
      }
      found = true;
      skipping = true;
      skipped = [];
      table = trimmed;
      continue;
    }
    if (trimmed.startsWith('[') && /^\[.*\]\s*(?:#.*)?$/.test(trimmed)) {
      table = trimmed;
      if (skipping) {
        dropTrailingBlankLines(out);
        if (out.length > 0) out.push('');
        out.push(...commentsAboveNextTable(skipped));
        skipping = false;
      }
    }
    bracketDepth = Math.max(0, bracketDepth + scan.bracketDelta);
    if (skipping) {
      skipped.push(line);
    } else {
      assertNoInlineServer(trimmed, table);
      out.push(line);
    }
  }

  if (replacement !== null && !found) {
    dropTrailingBlankLines(out);
    if (out.length > 0) out.push('');
    out.push(...replacement.split('\n'));
  }

  dropTrailingBlankLines(out);
  while (out.length > 0 && out[0].trim() === '') out.shift();
  return { text: out.length > 0 ? `${out.join(eol)}${eol}` : '', found };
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
  if (
    Object.hasOwn(doc, rootKey) &&
    doc[rootKey] !== null &&
    (typeof doc[rootKey] !== 'object' || Array.isArray(doc[rootKey]))
  ) {
    throw new Error(
      `Expected JSON object for "${rootKey}" in ${filePath}. The file was not changed.`,
    );
  }
  if (!doc[rootKey]) {
    doc[rootKey] = {};
  }
  const current = Object.hasOwn(doc[rootKey], 'linearbits') ? doc[rootKey].linearbits : null;
  doc[rootKey].linearbits = {
    ...cleanEmptyEnv(
      client.buildEntry({
        mcpUrl: normalizedUrl,
        token: trimmedToken,
        localBridge,
      }),
    ),
    ...clientChoices(current),
  };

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

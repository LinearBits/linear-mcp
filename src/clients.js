import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.js';
import { DEFAULT_MCP_URL, normalizeMcpUrl } from './constants.js';

function claudeDesktopConfigPath(platform, home, env) {
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude_desktop_config.json');
}

function vscodeConfigPath(platform, home, env) {
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Code', 'User', 'mcp.json');
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Code', 'User', 'mcp.json');
}

function clineConfigPath(platform, home, env, extensionId) {
  if (platform === 'darwin') {
    return path.join(
      home,
      'Library',
      'Application Support',
      'Code',
      'User',
      'globalStorage',
      extensionId,
      'settings',
      'cline_mcp_settings.json',
    );
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Code', 'User', 'globalStorage', extensionId, 'settings', 'cline_mcp_settings.json');
  }
  return path.join(
    env.XDG_CONFIG_HOME || path.join(home, '.config'),
    'Code',
    'User',
    'globalStorage',
    extensionId,
    'settings',
    'cline_mcp_settings.json',
  );
}

export function getClientDefinitions({
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
} = {}) {
  return [
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      format: 'json',
      configPath: claudeDesktopConfigPath(platform, home, env),
      detectDir: path.dirname(claudeDesktopConfigPath(platform, home, env)),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        command: 'npx',
        args: ['-y', '@linearbits/mcp'],
        env: {
          ...(mcpUrl !== DEFAULT_MCP_URL ? { LINEARBITS_MCP_URL: mcpUrl } : {}),
          ...(token ? { LINEARBITS_MCP_TOKEN: token } : {}),
        },
      }),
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
      configPath: vscodeConfigPath(platform, home, env),
      detectDir: path.dirname(vscodeConfigPath(platform, home, env)),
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
      configPath: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'zed', 'settings.json'),
      detectDir: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'zed'),
      rootKey: 'context_servers',
      buildEntry: ({ mcpUrl, token }) => ({
        command: {
          path: 'npx',
          args: ['-y', '@linearbits/mcp'],
          env: {
            ...(mcpUrl !== DEFAULT_MCP_URL ? { LINEARBITS_MCP_URL: mcpUrl } : {}),
            ...(token ? { LINEARBITS_MCP_TOKEN: token } : {}),
          },
        },
      }),
    },
    {
      id: 'cline',
      label: 'Cline',
      format: 'json',
      configPath: clineConfigPath(platform, home, env, 'saoudrizwan.claude-dev'),
      detectDir: path.dirname(clineConfigPath(platform, home, env, 'saoudrizwan.claude-dev')),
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
      configPath: clineConfigPath(platform, home, env, 'rooveterinaryinc.roo-cline'),
      detectDir: path.dirname(clineConfigPath(platform, home, env, 'rooveterinaryinc.roo-cline')),
      rootKey: 'mcpServers',
      buildEntry: ({ mcpUrl, token }) => ({
        type: 'streamableHttp',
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
  if (entry?.command?.env && Object.keys(entry.command.env).length === 0) {
    const { env: _drop, ...cmdRest } = entry.command;
    return { ...entry, command: cmdRest };
  }
  return entry;
}

export function upsertTomlServerSection(existingText, sectionText) {
  const lines = String(existingText || '').split(/\r?\n/);
  const out = [];
  let skipping = false;
  let replaced = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[mcp_servers\.linearbits\]$/.test(trimmed)) {
      if (!replaced) {
        out.push(sectionText);
        replaced = true;
      }
      skipping = true;
      continue;
    }
    if (skipping && /^\[/.test(trimmed)) {
      skipping = false;
    }
    if (!skipping) {
      out.push(line);
    }
  }

  if (!replaced) {
    if (out.length > 0 && out[out.length - 1].trim() !== '') {
      out.push('');
    }
    out.push(sectionText);
  }
  return out.join('\n').replace(/\n*$/, '\n');
}

export function installForClient(
  client,
  { mcpUrl = DEFAULT_MCP_URL, token = '', dryRun = false } = {},
) {
  const normalizedUrl = normalizeMcpUrl(mcpUrl);
  const filePath = client.configPath;

  if (client.format === 'toml') {
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    const section = client.buildTomlSection({ mcpUrl: normalizedUrl, token });
    const next = upsertTomlServerSection(existing, section);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileAtomic(filePath, next);
    }
    return { client: client.id, label: client.label, path: filePath, updated: true, dryRun };
  }

  let doc = {};
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (raw) {
      try {
        doc = JSON.parse(raw);
      } catch (err) {
        throw new Error(`Could not parse existing JSON at ${filePath}: ${err.message}`);
      }
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        throw new Error(`Expected JSON object in ${filePath}`);
      }
    }
  }

  const rootKey = client.rootKey || 'mcpServers';
  if (!doc[rootKey] || typeof doc[rootKey] !== 'object' || Array.isArray(doc[rootKey])) {
    doc[rootKey] = {};
  }
  doc[rootKey].linearbits = cleanEmptyEnv(
    client.buildEntry({ mcpUrl: normalizedUrl, token: String(token || '').trim() }),
  );

  if (!dryRun) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileAtomic(filePath, JSON.stringify(doc, null, 2) + '\n');
  }

  return { client: client.id, label: client.label, path: filePath, updated: true, dryRun };
}

export function installClients({
  targets = [],
  all = false,
  mcpUrl = DEFAULT_MCP_URL,
  token = '',
  dryRun = false,
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const defs = getClientDefinitions({ platform, home, env });
  const byId = new Map(defs.map((d) => [d.id, d]));

  let selected;
  if (targets.length > 0) {
    selected = targets.map((t) => {
      const def = byId.get(t);
      if (!def) {
        throw new Error(`Unknown client "${t}". Supported clients: ${[...byId.keys()].join(', ')}`);
      }
      return def;
    });
  } else if (all) {
    selected = defs;
  } else {
    selected = defs.filter((d) => fs.existsSync(d.configPath) || fs.existsSync(d.detectDir));
  }

  // One unreadable config must not stop the others or hide what was already written.
  return selected.map((client) => {
    try {
      return installForClient(client, { mcpUrl, token, dryRun });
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


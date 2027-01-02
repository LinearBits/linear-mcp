#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { defaultConfigDir, getStoredAuth, loginWithOAuth, revokeStoredAuth } from '../src/auth.js';
import { StdioHttpBridge } from '../src/bridge.js';
import { getClientDefinitions, installClients, uninstallClients } from '../src/clients.js';
import {
  ALL_OAUTH_SCOPES,
  CHATGPT_PLUGINS_URL,
  DEFAULT_MCP_URL,
  DEFAULT_OAUTH_SCOPES,
  DOCS_URL,
  MCPB_DOWNLOAD_URL,
  PACKAGE_VERSION,
  buildClaudeConnectorLink,
  buildCursorDeeplink,
  buildVSCodeDeeplink,
  envSetting,
  normalizeMcpUrl,
  resolveScopePreset,
} from '../src/constants.js';
import { runDoctor } from '../src/doctor.js';

const BIN_PATH = fileURLToPath(import.meta.url);
const VALUE_FLAGS = new Set(['url', 'token', 'scopes', 'client', 'config-dir']);
const NO_ARGUMENT_COMMANDS = new Set(['serve', 'login', 'logout', 'status', 'doctor', 'deeplinks']);
const BOOL_FLAGS = new Set([
  'all',
  'all-scopes',
  'dry-run',
  'json',
  'local',
  'local-only',
  'help',
  'version',
]);

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item === '--') {
      args.push(...argv.slice(i + 1));
      break;
    }
    if (item.startsWith('--')) {
      const eq = item.indexOf('=');
      const name = eq !== -1 ? item.slice(2, eq) : item.slice(2);
      if (VALUE_FLAGS.has(name)) {
        let value;
        if (eq !== -1) {
          value = item.slice(eq + 1);
        } else {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith('-')) {
            throw new Error(`Option --${name} requires a value`);
          }
          value = next;
          i += 1;
        }
        if (name === 'client') {
          flags.client = flags.client ? [...flags.client, value] : [value];
        } else {
          flags[name] = value;
        }
      } else if (BOOL_FLAGS.has(name)) {
        if (eq !== -1) {
          throw new Error(`Option --${name} does not accept a value`);
        }
        flags[name] = true;
      } else {
        throw new Error(`Unknown option: --${name}`);
      }
    } else if (item === '-h') {
      flags.help = true;
    } else if (item === '-v') {
      flags.version = true;
    } else if (item.startsWith('-') && item.length > 1) {
      throw new Error(`Unknown option: ${item}`);
    } else {
      args.push(item);
    }
  }
  return { args, flags };
}

function cliHint() {
  if (BIN_PATH.includes('_npx') || BIN_PATH.includes('node_modules')) {
    return 'npx -y @linearbits/mcp';
  }
  return `node ${BIN_PATH}`;
}

function parseClientTargets(args, flags) {
  const targets = args.slice(1);
  if (Array.isArray(flags.client)) {
    for (const raw of flags.client) {
      const named = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      // No name would mean "every detected client", which an empty shell variable must not trigger.
      if (named.length === 0) throw new Error('Option --client requires at least one client name');
      targets.push(...named);
    }
  }
  return targets;
}

const MAX_DATE_MS = 8.64e15;

function formatExpiry({ expiresAt, refreshToken } = {}) {
  if (!Number.isFinite(expiresAt) || expiresAt <= 0 || Math.abs(expiresAt) > MAX_DATE_MS) return '';
  const ms = expiresAt - Date.now();
  if (ms <= 0) {
    return refreshToken
      ? ' (expired — will refresh automatically)'
      : ` (expired — run \`${cliHint()} login\`)`;
  }
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return ` (expires in ${mins}m)`;
  return ` (expires at ${new Date(expiresAt).toISOString()})`;
}

function printHelp() {
  const clients = getClientDefinitions()
    .map((c) => c.id)
    .join(', ');
  process.stdout.write(`LinearBits MCP CLI v${PACKAGE_VERSION}

Usage:
  linearbits-mcp [serve]               Run stdio <-> Streamable HTTP MCP bridge (default)
  linearbits-mcp install [client...]   Configure detected or named LLM clients (or --all)
  linearbits-mcp uninstall [client...] Remove the linearbits entry from client configs
  linearbits-mcp login                 Sign in via OAuth 2.1 + PKCE in your browser
  linearbits-mcp logout                Revoke on server and clear stored credentials
  linearbits-mcp status                Show stored OAuth / PAT credential status
  linearbits-mcp doctor                Verify discovery, OAuth, CORS, and live MCP calls
  linearbits-mcp deeplinks             Print ChatGPT, Claude, Cursor, and VS Code setup links

Options:
  --url <endpoint>       MCP server URL (default: ${DEFAULT_MCP_URL})
  --token <pat>          Personal Access Token (or set LINEARBITS_MCP_TOKEN)
  --scopes <scopes>      Space-separated OAuth scopes, or "all" for full read/write control
                         (default: "${DEFAULT_OAUTH_SCOPES}")
  --all-scopes           Request all read and write scopes during login (full system control)
  --config-dir <path>    Directory for tokens.json (or set LINEARBITS_MCP_CONFIG_DIR)
  --client <a,b>         Comma-separated client IDs for install / uninstall
  --all                  Target all supported client config paths
  --local                Use this local CLI binary for Claude Desktop and Zed bridge entries
  --local-only           Skip server-side revocation during logout
  --dry-run              Preview config changes without writing files
  --json                 Output machine-readable JSON (doctor / status)
  -v, --version          Print version
  -h, --help             Show this help

Environment variables:
  LINEARBITS_MCP_URL         Default endpoint override (--url wins)
  LINEARBITS_MCP_TOKEN       Personal Access Token (--token wins)
  LINEARBITS_MCP_CONFIG_DIR  Token storage directory (--config-dir wins)
  LINEARBITS_MCP_TIMEOUT_MS  Request timeout in ms (default: 30000 bridge, 15000 doctor)

Supported clients:
  ${clients}

Docs: ${DOCS_URL}
`);
}

async function main() {
  const { args, flags } = parseArgs(process.argv.slice(2));
  if (flags.version) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return;
  }
  if (flags.help || args[0] === 'help') {
    printHelp();
    return;
  }

  const command = args[0] || 'serve';
  if (NO_ARGUMENT_COMMANDS.has(command) && args.length > 1) {
    const hint = URL.canParse(args[1]) ? ` To use another endpoint, pass --url ${args[1]}.` : '';
    throw new Error(`Command "${command}" does not take the argument "${args[1]}".${hint}`);
  }
  const token = envSetting(flags.token) || envSetting(process.env.LINEARBITS_MCP_TOKEN);
  if (flags['config-dir'] !== undefined && !String(flags['config-dir']).trim()) {
    throw new Error('Option --config-dir requires a non-empty path');
  }
  const configDir =
    flags['config-dir'] !== undefined ? String(flags['config-dir']) : defaultConfigDir();
  const mcpUrl = command === 'uninstall' ? '' : normalizeMcpUrl(flags.url);

  switch (command) {
    case 'serve': {
      process.stdout.on('error', (err) => {
        if (err?.code === 'EPIPE') process.exit(0);
        throw err;
      });
      if (process.stdin.isTTY) {
        process.stderr.write(
          'LinearBits MCP bridge is waiting for JSON-RPC messages from an MCP client.\n' +
            `To set up a client, press Ctrl+C and run \`${cliHint()} install\`. For all commands, run \`${cliHint()} help\`.\n`,
        );
      }
      const bridge = new StdioHttpBridge({
        mcpUrl,
        token,
        configDir,
      });
      let closing = false;
      const onSignal = () => {
        if (closing) return;
        closing = true;
        bridge.close().catch(() => {}).finally(() => process.exit(0));
      };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      await bridge.start(process.stdin);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      return;
    }

    case 'login': {
      const scopes = flags['all-scopes']
        ? ALL_OAUTH_SCOPES
        : resolveScopePreset(
            typeof flags.scopes === 'string' ? flags.scopes : DEFAULT_OAUTH_SCOPES,
          );
      const record = await loginWithOAuth({ mcpUrl, scopes, configDir });
      process.stdout.write(
        `Connected to ${record.mcpUrl}\nScopes: ${record.scope}\nClient ID: ${record.clientId}\n`,
      );
      return;
    }

    case 'logout': {
      const { cleared, revoked, revokeError } = await revokeStoredAuth(mcpUrl, {
        configDir,
        localOnly: Boolean(flags['local-only']),
      });
      if (!cleared) {
        process.stdout.write(`No stored credentials for ${mcpUrl}\n`);
      } else if (revoked) {
        process.stdout.write(`Revoked server grant and cleared stored credentials for ${mcpUrl}\n`);
      } else if (revokeError) {
        process.stdout.write(
          `Cleared stored credentials for ${mcpUrl} (server revocation skipped: ${revokeError}; revoke under Profile -> Integrations if needed)\n`,
        );
      } else {
        process.stdout.write(`Cleared stored LinearBits credentials for ${mcpUrl}\n`);
      }
      if (token) {
        process.stdout.write(
          'LINEARBITS_MCP_TOKEN or --token is still set, so commands keep using that token until you unset it.\n',
        );
      }
      return;
    }

    case 'status': {
      const stored = getStoredAuth(mcpUrl, configDir);
      const status = {
        mcpUrl,
        hasEnvToken: Boolean(token),
        oauthConnected: Boolean(stored?.accessToken),
        scopes: stored?.scope || null,
        expiresAt:
          Number.isFinite(stored?.expiresAt) &&
          stored.expiresAt > 0 &&
          Math.abs(stored.expiresAt) <= MAX_DATE_MS
            ? new Date(stored.expiresAt).toISOString()
            : null,
      };
      if (flags.json) {
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      } else {
        const oauthLine = status.oauthConnected
          ? `connected (${status.scopes || 'default'})${formatExpiry(stored)}`
          : 'not connected';
        process.stdout.write(
          `Endpoint: ${status.mcpUrl}\n` +
            `Token env/flag: ${status.hasEnvToken ? 'configured' : 'not set'}\n` +
            `OAuth session: ${oauthLine}\n`,
        );
      }
      return;
    }

    case 'install': {
      const targets = parseClientTargets(args, flags);
      const localBridge = flags.local ? { command: process.execPath, args: [BIN_PATH] } : null;
      const results = installClients({
        targets,
        all: Boolean(flags.all),
        mcpUrl,
        token,
        dryRun: Boolean(flags['dry-run']),
        localBridge,
      });
      if (results.length === 0) {
        process.stdout.write(
          'No supported LLM client directories were auto-detected on this machine.\n' +
            `Pass a client name (e.g. \`${cliHint()} install cursor claude-desktop\`) or \`--all\`.\n`,
        );
        return;
      }
      for (const r of results) {
        if (r.error) {
          process.stderr.write(`Skipped ${r.label} -> ${r.path}: ${r.error}\n`);
          process.exitCode = 1;
          continue;
        }
        const prefix = r.dryRun ? '[dry-run] Would configure' : 'Configured';
        process.stdout.write(`${prefix} ${r.label} -> ${r.path}\n`);
      }
      const updated = results.filter((r) => r.updated);
      if (updated.length === 0) return;
      if (!flags['dry-run'] && token && updated.some((r) => r.client !== 'codex')) {
        process.stderr.write(
          'Warning: the token was written in plain text to non-Codex client config files.\n',
        );
      }
      const codexNote =
        token && updated.some((r) => r.client === 'codex')
          ? '  • Codex reads the token from LINEARBITS_MCP_TOKEN. Export it before you start Codex.\n'
          : '';
      const bridgeNote =
        !flags.local && updated.some((r) => r.client === 'claude-desktop' || r.client === 'zed')
          ? '  • Claude Desktop / Zed entries use `npx -y @linearbits/mcp`; pass `--local` to point at this checkout instead.\n'
          : '';
      process.stdout.write(
        `\nNext steps:\n` +
          `  • Restart your editor/assistant to load the LinearBits MCP server.\n` +
          `  • OAuth-capable clients will open ${new URL(mcpUrl).origin}/connect on first use.\n` +
          bridgeNote +
          codexNote +
          `  • For Claude Desktop / Zed stdio bridge, run \`${cliHint()} login\` if you prefer pre-authenticating.\n`,
      );
      return;
    }

    case 'uninstall': {
      const targets = parseClientTargets(args, flags);
      const results = uninstallClients({
        targets,
        all: Boolean(flags.all),
        dryRun: Boolean(flags['dry-run']),
      });
      if (results.length === 0) {
        process.stdout.write('No matching client configuration files found.\n');
        return;
      }
      let anyRemoved = false;
      for (const r of results) {
        if (r.error) {
          process.stderr.write(`Skipped ${r.label} -> ${r.path}: ${r.error}\n`);
          process.exitCode = 1;
          continue;
        }
        if (r.removed) {
          anyRemoved = true;
          const prefix = r.dryRun ? '[dry-run] Would remove from' : 'Removed from';
          process.stdout.write(`${prefix} ${r.label} -> ${r.path}\n`);
        }
      }
      if (!anyRemoved && !process.exitCode) {
        process.stdout.write('No LinearBits entries were configured.\n');
      }
      return;
    }

    case 'doctor': {
      const report = await runDoctor({
        mcpUrl,
        token,
        configDir,
        loginCommand: `${cliHint()} login`,
      });
      if (flags.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`LinearBits MCP Doctor (${report.endpoint})\n`);
        for (const c of report.checks) {
          const icon = c.skipped ? '○' : c.ok ? '✓' : '✗';
          process.stdout.write(`  ${icon} ${c.name}: ${c.summary}\n`);
        }
      }
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }

    case 'deeplinks': {
      process.stdout.write(
        `Server URL:      ${mcpUrl}\n` +
          `ChatGPT Plugins: ${CHATGPT_PLUGINS_URL}\n` +
          `Claude.ai:       ${buildClaudeConnectorLink(mcpUrl)}\n` +
          `Claude Desktop:  ${MCPB_DOWNLOAD_URL}\n` +
          `Cursor:          ${buildCursorDeeplink(mcpUrl)}\n` +
          `VS Code:         ${buildVSCodeDeeplink(mcpUrl, false)}\n` +
          `VS Code Insiders:${buildVSCodeDeeplink(mcpUrl, true)}\n`,
      );
      return;
    }

    default:
      process.stderr.write(
        `Unknown command: ${command}\nRun \`linearbits-mcp --help\` for usage.\n`,
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(
    `linearbits-mcp error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});

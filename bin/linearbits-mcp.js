#!/usr/bin/env node
import {
  clearStoredAuth,
  defaultConfigDir,
  getStoredAuth,
  loginWithOAuth,
} from '../src/auth.js';
import { StdioHttpBridge } from '../src/bridge.js';
import { getClientDefinitions, installClients } from '../src/clients.js';
import {
  DEFAULT_MCP_URL,
  DEFAULT_OAUTH_SCOPES,
  DOCS_URL,
  PACKAGE_VERSION,
  buildCursorDeeplink,
  buildVSCodeDeeplink,
  normalizeMcpUrl,
} from '../src/constants.js';
import { runDoctor } from '../src/doctor.js';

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
      if (eq !== -1) {
        flags[item.slice(2, eq)] = item.slice(eq + 1);
      } else if (
        argv[i + 1] &&
        !argv[i + 1].startsWith('-') &&
        ['url', 'token', 'scopes', 'client', 'config-dir'].includes(item.slice(2))
      ) {
        flags[item.slice(2)] = argv[++i];
      } else {
        flags[item.slice(2)] = true;
      }
    } else if (item === '-h') {
      flags.help = true;
    } else if (item === '-v') {
      flags.version = true;
    } else {
      args.push(item);
    }
  }
  return { args, flags };
}

function printHelp() {
  const clients = getClientDefinitions()
    .map((c) => c.id)
    .join(', ');
  process.stdout.write(`LinearBits MCP CLI v${PACKAGE_VERSION}

Usage:
  linearbits-mcp [serve]               Run stdio <-> Streamable HTTP MCP bridge (default)
  linearbits-mcp install [client...]   Configure installed LLM clients (or pass --all)
  linearbits-mcp login                 Sign in via OAuth 2.1 + PKCE in your browser
  linearbits-mcp logout                Clear stored OAuth credentials
  linearbits-mcp status                Show stored OAuth / PAT credential status
  linearbits-mcp doctor                Verify discovery, OAuth, CORS, and live MCP calls
  linearbits-mcp deeplinks             Print Cursor and VS Code one-click install URLs

Options:
  --url <endpoint>       MCP server URL (default: ${DEFAULT_MCP_URL})
  --token <pat>          Personal Access Token (or set LINEARBITS_MCP_TOKEN)
  --scopes <scopes>      Space-separated OAuth scopes (default: "${DEFAULT_OAUTH_SCOPES}")
  --all                  Install into all supported client config paths
  --dry-run              Preview config changes without writing files
  --json                 Output machine-readable JSON (doctor / status)
  -v, --version          Print version
  -h, --help             Show this help

Supported install clients:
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
  const mcpUrl = normalizeMcpUrl(flags.url);
  const token = String(flags.token || process.env.LINEARBITS_MCP_TOKEN || '').trim();
  const configDir = flags['config-dir'] ? String(flags['config-dir']) : defaultConfigDir();

  switch (command) {
    case 'serve': {
      const bridge = new StdioHttpBridge({
        mcpUrl,
        token,
        configDir,
      });
      await bridge.start(process.stdin);
      return;
    }

    case 'login': {
      const scopes = typeof flags.scopes === 'string' ? flags.scopes : DEFAULT_OAUTH_SCOPES;
      const record = await loginWithOAuth({ mcpUrl, scopes, configDir });
      process.stdout.write(
        `Connected to ${record.mcpUrl}\nScopes: ${record.scope}\nClient ID: ${record.clientId}\n`,
      );
      return;
    }

    case 'logout': {
      const cleared = clearStoredAuth(mcpUrl, configDir);
      process.stdout.write(
        cleared ? `Cleared stored LinearBits credentials for ${mcpUrl}\n` : `No stored credentials for ${mcpUrl}\n`,
      );
      return;
    }

    case 'status': {
      const stored = getStoredAuth(mcpUrl, configDir);
      const status = {
        mcpUrl,
        hasEnvToken: Boolean(token),
        oauthConnected: Boolean(stored?.accessToken),
        scopes: stored?.scope || null,
        expiresAt: stored?.expiresAt ? new Date(stored.expiresAt).toISOString() : null,
      };
      if (flags.json) {
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      } else {
        process.stdout.write(
          `Endpoint: ${status.mcpUrl}\n` +
            `Token env/flag: ${status.hasEnvToken ? 'configured' : 'not set'}\n` +
            `OAuth session: ${status.oauthConnected ? `connected (${status.scopes || 'default'})` : 'not connected'}\n`,
        );
      }
      return;
    }

    case 'install': {
      const targets = args.slice(1);
      if (typeof flags.client === 'string') {
        targets.push(...flags.client.split(',').map((s) => s.trim()).filter(Boolean));
      }
      const results = installClients({
        targets,
        all: Boolean(flags.all),
        mcpUrl,
        token,
        dryRun: Boolean(flags['dry-run']),
      });
      if (results.length === 0) {
        process.stdout.write(
          'No supported LLM client directories were auto-detected on this machine.\n' +
            'Pass a client name (e.g. `linearbits-mcp install cursor claude-desktop`) or `--all`.\n',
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
      if (!results.some((r) => r.updated)) return;
      process.stdout.write(
        `\nNext steps:\n` +
          `  • Restart your editor/assistant to load the LinearBits MCP server.\n` +
          `  • OAuth-capable clients will open ${new URL(mcpUrl).origin}/connect on first use.\n` +
          `  • For Claude Desktop / Zed stdio bridge, run \`npx -y @linearbits/mcp login\` if you prefer pre-authenticating.\n`,
      );
      return;
    }

    case 'doctor': {
      const report = await runDoctor({ mcpUrl, token, configDir });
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
        `Cursor:          ${buildCursorDeeplink(mcpUrl)}\n` +
          `VS Code:         ${buildVSCodeDeeplink(mcpUrl, false)}\n` +
          `VS Code Insiders:${buildVSCodeDeeplink(mcpUrl, true)}\n`,
      );
      return;
    }

    default:
      process.stderr.write(`Unknown command: ${command}\nRun \`linearbits-mcp --help\` for usage.\n`);
      process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`linearbits-mcp error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});


import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeTokenStore } from '../src/auth.js';
import { PACKAGE_VERSION } from '../src/constants.js';

const BIN = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'bin',
  'linearbits-mcp.js',
);

const execFileAsync = promisify(execFile);

function runCli(args, { env = {} } = {}) {
  return execFileSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

async function runCliAsync(args, { env = {} } = {}) {
  const { stdout } = await execFileAsync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return stdout;
}

function runCliExpectFail(args, { env = {} } = {}) {
  try {
    execFileSync(process.execPath, [BIN, ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, ...env },
    });
    assert.fail(`Expected CLI to fail for args: ${args.join(' ')}`);
  } catch (err) {
    return { status: err.status, stderr: String(err.stderr || '') };
  }
}

describe('linearbits-mcp CLI', () => {
  it('prints version, help, and multi-LLM deeplinks accurately', () => {
    assert.equal(runCli(['--version']).trim(), PACKAGE_VERSION);
    const help = runCli(['--help']);
    assert.match(help, /uninstall/);
    assert.match(help, /--local/);
    assert.match(help, /--local-only/);
    assert.match(help, /--all-scopes/);
    assert.match(help, /--config-dir/);
    assert.match(help, /--client/);
    assert.match(help, /vscode-insiders/);

    const links = runCli(['deeplinks']);
    assert.match(links, /ChatGPT Plugins:\s+https:\/\/chatgpt\.com\/plugins/);
    assert.match(links, /Claude\.ai:\s+https:\/\/claude\.ai\/customize\/connectors\?/);
    assert.match(links, /Claude Desktop:\s+https:\/\/github\.com\/LinearBits\/linear-mcp/);
    assert.match(links, /Cursor:\s+cursor:\/\//);
    assert.match(links, /VS Code:\s+vscode:mcp\/install\?/);
    assert.match(links, /VS Code Insiders:vscode-insiders:mcp\/install\?/);
  });

  it('rejects unknown options and missing flag values', () => {
    const unknown = runCliExpectFail(['install', '--dryrun']);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown option: --dryrun/);

    const missing = runCliExpectFail(['--url']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Option --url requires a value/);

    const badUrl = runCliExpectFail(['status', '--url', 'linearbits.com/api/mcp']);
    assert.equal(badUrl.status, 1);
    assert.match(badUrl.stderr, /Invalid MCP URL "linearbits\.com\/api\/mcp"/);

    for (const command of ['install', 'uninstall']) {
      const noNames = runCliExpectFail([command, '--client', ' , ', '--dry-run']);
      assert.equal(noNames.status, 1);
      assert.match(noNames.stderr, /--client requires at least one client name/);
    }
  });

  it('rejects an argument a command would ignore, and points a stray address at --url', () => {
    const stray = runCliExpectFail(['login', 'https://lb.example/api/mcp']);
    assert.equal(stray.status, 1);
    assert.match(stray.stderr, /pass --url https:\/\/lb\.example\/api\/mcp/);
    const strayServe = runCliExpectFail(['serve', 'https://lb.example/api/mcp']);
    assert.equal(strayServe.status, 1);
    assert.match(strayServe.stderr, /pass --url https:\/\/lb\.example\/api\/mcp/);
    assert.match(runCliExpectFail(['status', 'now']).stderr, /does not take the argument "now"/);
    assert.match(
      runCliExpectFail(['status', '--url', 'https://me:secret@lb.example/mcp']).stderr,
      /must not contain a user name or password/,
    );
  });

  it('says that a token in the environment outlives logout', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-logout-'));
    try {
      const out = runCli(['logout', '--config-dir', dir], { env: { LINEARBITS_MCP_TOKEN: 'pat' } });
      assert.match(out, /LINEARBITS_MCP_TOKEN or --token is still set/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops the registry scripts on an unknown option before they publish or create a key', () => {
    for (const script of ['publish-registry.mjs', 'setup-registry-auth.mjs']) {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-registry-'));
      try {
        const res = spawnSync(
          process.execPath,
          [path.join(path.dirname(BIN), '..', 'scripts', script), '--dry-run'],
          { encoding: 'utf8', env: { ...process.env, XDG_CONFIG_HOME: home, PATH: '' } },
        );
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /Unknown option: --dry-run/);
        assert.deepEqual(fs.readdirSync(home), []);
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    }
  });

  it('says why the server could not be reached, and marks a stored sign-in that cannot refresh', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-cli-net-'));
    const server = http.createServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const host = `127.0.0.1:${server.address().port}`;
    await new Promise((r) => server.close(r));
    const args = ['--url', `http://${host}/api/mcp`, '--config-dir', configDir];
    try {
      const login = runCliExpectFail(['login', ...args]);
      assert.equal(login.status, 1);
      assert.ok(login.stderr.includes(`Could not reach ${host}: connection refused`), login.stderr);

      const record = { accessToken: 'a', scope: 'learn:read', expiresAt: Date.now() - 1000 };
      writeTokenStore({ [args[1]]: record }, configDir);
      assert.match(runCli(['status', ...args]), /expired — run `.* login`/);
      writeTokenStore({ [args[1]]: { ...record, refreshToken: 'r' } }, configDir);
      assert.match(runCli(['status', ...args]), /expired — will refresh automatically/);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('supports status --json, logout --local-only, and remote revoke on logout', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-cli-auth-'));
    const revoked = [];
    const server = http.createServer(async (req, res) => {
      if (req.url === '/api/oauth/revoke' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        revoked.push(body);
        res.writeHead(200);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const mcpUrl = `http://127.0.0.1:${server.address().port}/api/mcp`;

    try {
      const expiresAt = Date.now() + 30 * 60_000;
      writeTokenStore(
        {
          [mcpUrl]: {
            clientId: 'c_cli',
            revocationEndpoint: `http://127.0.0.1:${server.address().port}/api/oauth/revoke`,
            accessToken: 'a_cli',
            refreshToken: 'r_cli',
            scope: 'learn:read',
            expiresAt,
          },
        },
        configDir,
      );

      const statusJson = JSON.parse(
        runCli(['status', '--json', '--url', mcpUrl, '--config-dir', configDir]),
      );
      assert.equal(statusJson.oauthConnected, true);
      assert.equal(statusJson.scopes, 'learn:read');
      assert.equal(statusJson.expiresAt, new Date(expiresAt).toISOString());

      const statusText = runCli(['status', '--url', mcpUrl, '--config-dir', configDir]);
      assert.match(statusText, /expires in/);

      const logoutOut = await runCliAsync(['logout', '--url', mcpUrl, '--config-dir', configDir]);
      assert.match(logoutOut, /Revoked server grant/);
      assert.equal(revoked.length, 1);
      assert.match(revoked[0], /token=r_cli/);

      writeTokenStore(
        {
          [mcpUrl]: {
            clientId: 'c_cli',
            revocationEndpoint: `http://127.0.0.1:${server.address().port}/api/oauth/revoke`,
            accessToken: 'a_cli2',
            refreshToken: 'r_cli2',
            scope: 'learn:read',
          },
        },
        configDir,
      );
      const localLogout = await runCliAsync([
        'logout',
        '--local-only',
        '--url',
        mcpUrl,
        '--config-dir',
        configDir,
      ]);
      assert.match(localLogout, /Cleared stored/);
      assert.equal(revoked.length, 1);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('installs with --local and uninstalls cleanly in an isolated HOME', () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-cli-home-'));
    try {
      const env = { HOME: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config') };
      const installOut = runCli(['install', 'claude-desktop', 'cursor', '--local'], { env });
      assert.match(installOut, /Configured Claude Desktop/);
      assert.match(installOut, /Configured Cursor/);

      const desktopPath =
        process.platform === 'darwin'
          ? path.join(
              fakeHome,
              'Library',
              'Application Support',
              'Claude',
              'claude_desktop_config.json',
            )
          : process.platform === 'win32'
            ? path.join(
                process.env.APPDATA || path.join(fakeHome, 'AppData', 'Roaming'),
                'Claude',
                'claude_desktop_config.json',
              )
            : path.join(fakeHome, '.config', 'Claude', 'claude_desktop_config.json');
      if (process.platform !== 'win32') {
        const cfg = JSON.parse(fs.readFileSync(desktopPath, 'utf8'));
        assert.equal(cfg.mcpServers.linearbits.command, process.execPath);
        assert.deepEqual(cfg.mcpServers.linearbits.args, [BIN]);
      }

      const uninstallOut = runCli(['uninstall', 'claude-desktop', 'cursor'], { env });
      assert.match(uninstallOut, /Removed from Cursor/);

      const multiClient = runCli(
        ['install', '--client', 'cursor', '--client', 'vscode', '--dry-run'],
        { env },
      );
      assert.match(multiClient, /Would configure Cursor/);
      assert.match(multiClient, /Would configure VS Code/);
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('relays stdio JSON-RPC messages in serve mode', async () => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      assert.equal(req.headers.authorization, 'Bearer pat_stdio');
      const rpc = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { ok: true } }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const mcpUrl = `http://127.0.0.1:${server.address().port}/api/mcp`;

    try {
      const reply = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [BIN, 'serve', '--url', mcpUrl, '--token', 'pat_stdio'],
          {
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => {
          stdout += d.toString();
        });
        child.stderr.on('data', (d) => {
          stderr += d.toString();
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code !== 0) reject(new Error(`exit ${code}: ${stderr}`));
          else resolve(stdout.trim());
        });
        child.stdin.end('{"jsonrpc":"2.0","id":9,"method":"ping"}\n');
      });
      assert.deepEqual(JSON.parse(reply), { jsonrpc: '2.0', id: 9, result: { ok: true } });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

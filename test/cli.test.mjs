import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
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
  it('prints version and help accurately', () => {
    assert.equal(runCli(['--version']).trim(), PACKAGE_VERSION);
    const help = runCli(['--help']);
    assert.match(help, /uninstall/);
    assert.match(help, /--local/);
    assert.match(help, /--local-only/);
    assert.match(help, /--config-dir/);
    assert.match(help, /--client/);
  });

  it('rejects unknown options and missing flag values', () => {
    const unknown = runCliExpectFail(['install', '--dryrun']);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown option: --dryrun/);

    const missing = runCliExpectFail(['--url']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Option --url requires a value/);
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

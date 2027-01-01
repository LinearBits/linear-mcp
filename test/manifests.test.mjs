import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildMcpbBundle } from '../scripts/build-mcpb.mjs';
import { generateRegistryAuthProof } from '../scripts/setup-registry-auth.mjs';
import { validateAllManifests } from '../scripts/validate-manifests.mjs';
import {
  ALL_OAUTH_SCOPES,
  DEFAULT_OAUTH_SCOPES,
  buildClaudeConnectorLink,
  buildCursorDeeplink,
  buildVSCodeDeeplink,
  resolveScopePreset,
} from '../src/constants.js';
import { runDoctor } from '../src/doctor.js';

describe('Ecosystem manifests, deeplinks, and .mcpb bundle', () => {
  it('validates every LLM registry and plugin manifest', () => {
    const res = validateAllManifests();
    assert.equal(res.validated, 8);
  });

  it('generates a valid Ed25519 HTTP domain verification record for com.linearbits/linearbits', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-reg-auth-'));
    const keyFile = path.join(tmpDir, 'key.pem');
    try {
      const first = generateRegistryAuthProof(keyFile);
      assert.match(first.record, /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/=]{43,45}$/);
      const second = generateRegistryAuthProof(keyFile);
      assert.equal(second.record, first.record, 'existing key must be reused idempotently');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('generates valid Cursor, VS Code, and Claude one-click deeplinks and scope presets', () => {
    const cursor = buildCursorDeeplink('https://linearbits.com/api/mcp');
    const cursorUrl = new URL(cursor);
    assert.equal(cursorUrl.searchParams.get('name'), 'linearbits');
    const decoded = JSON.parse(
      Buffer.from(cursorUrl.searchParams.get('config'), 'base64').toString('utf8'),
    );
    assert.deepEqual(decoded, { url: 'https://linearbits.com/api/mcp' });

    const vscode = buildVSCodeDeeplink('https://linearbits.com/api/mcp');
    assert.ok(vscode.startsWith('vscode:mcp/install?'));
    const vsPayload = JSON.parse(decodeURIComponent(vscode.split('?')[1]));
    assert.deepEqual(vsPayload, {
      name: 'linearbits',
      type: 'http',
      url: 'https://linearbits.com/api/mcp',
    });

    const claude = new URL(buildClaudeConnectorLink('https://linearbits.com/api/mcp'));
    assert.equal(claude.origin, 'https://claude.ai');
    assert.equal(claude.searchParams.get('connectorName'), 'LinearBits');
    assert.equal(claude.searchParams.get('connectorUrl'), 'https://linearbits.com/api/mcp');

    assert.equal(resolveScopePreset(''), DEFAULT_OAUTH_SCOPES);
    assert.equal(resolveScopePreset('all'), ALL_OAUTH_SCOPES);
    assert.equal(resolveScopePreset('read-write'), ALL_OAUTH_SCOPES);
    assert.equal(resolveScopePreset('learn:read erp:write'), 'learn:read erp:write');
  });

  it('builds a self-contained runnable .mcpb ZIP bundle with manifest, icon, and runtime', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcpb-test-'));
    const out = path.join(tmpDir, 'linearbits.mcpb');
    const unpackDir = path.join(tmpDir, 'unpacked');
    try {
      const { size } = buildMcpbBundle(out);
      assert.ok(size > 1000);
      const listing = execFileSync('unzip', ['-l', out], { encoding: 'utf8' });
      for (const expected of [
        'manifest.json',
        'icon.svg',
        'bin/linearbits-mcp.js',
        'src/bridge.js',
        'src/auth.js',
      ]) {
        assert.ok(listing.includes(expected), `missing ${expected} in .mcpb archive`);
      }
      fs.mkdirSync(unpackDir, { recursive: true });
      execFileSync('unzip', ['-q', out, '-d', unpackDir]);
      const ver = execFileSync(
        process.execPath,
        [path.join(unpackDir, 'bin', 'linearbits-mcp.js'), '--version'],
        {
          encoding: 'utf8',
        },
      ).trim();
      assert.match(ver, /^\d+\.\d+\.\d+/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('flags duplicate tool names in doctor checks', async () => {
    const fakeFetch = async (url, init = {}) => {
      if (init.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': 'Authorization, Content-Type',
          },
        });
      }
      if (url.endsWith('/server-card.json')) {
        return new Response(
          JSON.stringify({
            name: 'com.linearbits/linearbits',
            version: '2.2.0',
            tools: [{ name: 'get_problem' }, { name: 'get_problem' }],
            resources: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/mcp')) {
        return new Response('', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer resource_metadata="https://example.test/.well-known/oauth-protected-resource/api/mcp"',
          },
        });
      }
      return new Response(
        JSON.stringify({
          resource: 'https://example.test/api/mcp',
          issuer: 'https://example.test',
          authorization_endpoint: 'https://example.test/connect',
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    };
    const report = await runDoctor({
      mcpUrl: 'https://example.test/api/mcp',
      fetchImpl: fakeFetch,
      configDir: path.join(os.tmpdir(), 'lb-no-creds-doctor-test'),
    });
    assert.equal(report.ok, false);
    const cardCheck = report.checks.find((c) => c.name === 'MCP Server Card');
    assert.equal(cardCheck.ok, false);
    assert.match(cardCheck.summary, /duplicate tool\(s\): get_problem/);
  });
});

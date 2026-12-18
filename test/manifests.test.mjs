import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildMcpbBundle } from '../scripts/build-mcpb.mjs';
import { generateRegistryAuthProof } from '../scripts/setup-registry-auth.mjs';
import { validateAllManifests } from '../scripts/validate-manifests.mjs';
import { buildCursorDeeplink, buildVSCodeDeeplink } from '../src/constants.js';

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

  it('generates valid Cursor and VS Code one-click deeplinks', () => {
    const cursor = buildCursorDeeplink('https://linearbits.com/api/mcp');
    const cursorUrl = new URL(cursor);
    assert.equal(cursorUrl.searchParams.get('name'), 'linearbits');
    const decoded = JSON.parse(Buffer.from(cursorUrl.searchParams.get('config'), 'base64').toString('utf8'));
    assert.deepEqual(decoded, { url: 'https://linearbits.com/api/mcp' });

    const vscode = buildVSCodeDeeplink('https://linearbits.com/api/mcp');
    assert.ok(vscode.startsWith('vscode:mcp/install?'));
    const vsPayload = JSON.parse(decodeURIComponent(vscode.split('?')[1]));
    assert.deepEqual(vsPayload, {
      name: 'linearbits',
      type: 'http',
      url: 'https://linearbits.com/api/mcp',
    });
  });

  it('builds a self-contained .mcpb ZIP bundle with manifest, icon, and runtime', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcpb-test-'));
    const out = path.join(tmpDir, 'linearbits.mcpb');
    try {
      const { size } = buildMcpbBundle(out);
      assert.ok(size > 1000);
      const listing = execFileSync('unzip', ['-l', out], { encoding: 'utf8' });
      for (const expected of ['manifest.json', 'icon.svg', 'bin/linearbits-mcp.js', 'src/bridge.js', 'src/auth.js']) {
        assert.ok(listing.includes(expected), `missing ${expected} in .mcpb archive`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

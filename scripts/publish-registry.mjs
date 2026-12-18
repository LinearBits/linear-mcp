#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function defaultKeyPath() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'linearbits-mcp', 'registry-ed25519.pem');
}

function readRawPrivateHex(keyPath) {
  const pem = fs.readFileSync(keyPath, 'utf8');
  const key = crypto.createPrivateKey(pem);
  const der = key.export({ type: 'pkcs8', format: 'der' });
  return der.subarray(der.length - 32).toString('hex');
}

function main() {
  const remoteOnly = process.argv.includes('--remote-only');
  const keyIdx = process.argv.indexOf('--key-file');
  const keyPath = keyIdx !== -1 && process.argv[keyIdx + 1] ? process.argv[keyIdx + 1] : defaultKeyPath();
  const domain = 'linearbits.com';

  if (!fs.existsSync(keyPath)) {
    throw new Error(`Missing Ed25519 key at ${keyPath}. Run \`node scripts/setup-registry-auth.mjs\` first.`);
  }

  const privHex = readRawPrivateHex(keyPath);
  execFileSync('mcp-publisher', ['login', 'http', `--domain=${domain}`, `--private-key=${privHex}`], {
    cwd: ROOT,
    stdio: 'inherit',
  });

  if (!remoteOnly) {
    execFileSync('mcp-publisher', ['publish'], { cwd: ROOT, stdio: 'inherit' });
    return;
  }

  // Publish only the remote Streamable HTTP entry when @linearbits/mcp is not yet on npm.
  const full = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
  const { packages: _omit, ...remoteManifest } = full;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-pub-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'server.json'), JSON.stringify(remoteManifest, null, 2) + '\n');
    execFileSync('mcp-publisher', ['publish'], { cwd: tmpDir, stdio: 'inherit' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();

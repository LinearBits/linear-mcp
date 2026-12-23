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
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected an Ed25519 private key at ${keyPath}, got ${key.asymmetricKeyType}`);
  }
  const der = key.export({ type: 'pkcs8', format: 'der' });
  return der.subarray(der.length - 32).toString('hex');
}

function main() {
  const remoteOnly = process.argv.includes('--remote-only');
  const keyIdx = process.argv.indexOf('--key-file');
  if (keyIdx !== -1 && (!process.argv[keyIdx + 1] || process.argv[keyIdx + 1].startsWith('-'))) {
    throw new Error('--key-file requires a path argument.');
  }
  const keyPath = keyIdx !== -1 ? process.argv[keyIdx + 1] : defaultKeyPath();
  const domain = 'linearbits.com';

  if (!fs.existsSync(keyPath)) {
    throw new Error(
      `Missing Ed25519 key at ${keyPath}. Run \`node scripts/setup-registry-auth.mjs\` first.`,
    );
  }

  const privHex = readRawPrivateHex(keyPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-pub-'));
  try {
    fs.chmodSync(tmpDir, 0o700);
    const hexKeyPath = path.join(tmpDir, 'key.hex');
    fs.writeFileSync(hexKeyPath, privHex, { mode: 0o600 });
    execFileSync(
      'mcp-publisher',
      ['login', 'http', `-domain=${domain}`, `-private-key-file=${hexKeyPath}`],
      {
        cwd: ROOT,
        stdio: 'inherit',
      },
    );

    const publishArgs = ['publish'];
    if (process.argv.includes('--skip-existing')) publishArgs.push('--skip-existing');

    if (!remoteOnly) {
      execFileSync('mcp-publisher', publishArgs, { cwd: ROOT, stdio: 'inherit' });
      return;
    }

    // Publish only the remote Streamable HTTP entry when @linearbits/mcp is not yet on npm.
    const full = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
    const { packages: _omit, ...remoteManifest } = full;
    const remoteFile = path.join(tmpDir, 'server.json');
    fs.writeFileSync(remoteFile, JSON.stringify(remoteManifest, null, 2) + '\n');
    execFileSync('mcp-publisher', [...publishArgs, remoteFile], { cwd: ROOT, stdio: 'inherit' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();

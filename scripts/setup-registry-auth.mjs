#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function defaultKeyPath() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'linearbits-mcp', 'registry-ed25519.pem');
}

export function generateRegistryAuthProof(keyPath = defaultKeyPath(), { overwrite = false } = {}) {
  let privateKey;
  if (fs.existsSync(keyPath) && !overwrite) {
    privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
    if (privateKey.asymmetricKeyType !== 'ed25519') {
      throw new Error(
        `Expected an Ed25519 private key at ${keyPath}, got ${privateKey.asymmetricKeyType}`,
      );
    }
  } else {
    const pair = crypto.generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      // Ignore on filesystems without POSIX chmod.
    }
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const rawPub32 = spkiDer.subarray(spkiDer.length - 32);
  const pubBase64 = rawPub32.toString('base64');
  return {
    keyPath,
    record: `v=MCPv1; k=ed25519; p=${pubBase64}`,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const keyArgIdx = process.argv.indexOf('--key-file');
  // A run without a key creates one, so `--help` or a typo must not get that far.
  const unknown = process.argv
    .slice(2)
    .find((arg, i) => arg !== '--force' && arg !== '--key-file' && i + 2 !== keyArgIdx + 1);
  if (unknown !== undefined) {
    throw new Error(`Unknown option: ${unknown}. Supported options: --key-file <path>, --force.`);
  }
  if (
    keyArgIdx !== -1 &&
    (!process.argv[keyArgIdx + 1] || process.argv[keyArgIdx + 1].startsWith('-'))
  ) {
    throw new Error('--key-file requires a path argument.');
  }
  const keyPath = keyArgIdx !== -1 ? process.argv[keyArgIdx + 1] : defaultKeyPath();
  const overwrite = process.argv.includes('--force');
  const { keyPath: savedPath, record } = generateRegistryAuthProof(keyPath, { overwrite });
  process.stdout.write(
    `Ed25519 private key stored at: ${savedPath} (mode 0600 — keep secret)\n\n` +
      `Set this Railway env var on linearbits-app so https://linearbits.com/.well-known/mcp-registry-auth serves it:\n` +
      `  MCP_REGISTRY_AUTH="${record}"\n`,
  );
}

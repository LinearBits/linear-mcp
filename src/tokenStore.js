import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.js';
import { normalizeMcpUrl } from './constants.js';

export function defaultConfigDir(env = process.env) {
  if (env.LINEARBITS_MCP_CONFIG_DIR) {
    return path.resolve(env.LINEARBITS_MCP_CONFIG_DIR);
  }
  if (process.platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, 'linearbits-mcp');
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'linearbits-mcp');
}

export function tokenStorePath(configDir = defaultConfigDir()) {
  return path.join(configDir, 'tokens.json');
}

export function readTokenStore(configDir = defaultConfigDir()) {
  const file = tokenStorePath(configDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`The saved sign-in file is damaged: ${file}. Delete it and sign in again.`);
  }
  return parsed;
}

export function writeTokenStore(data, configDir = defaultConfigDir()) {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileAtomic(tokenStorePath(configDir), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
}

export function clearStoredAuth(mcpUrl, configDir = defaultConfigDir()) {
  const key = normalizeMcpUrl(mcpUrl);
  const store = readTokenStore(configDir);
  if (!Object.hasOwn(store, key)) {
    return false;
  }
  delete store[key];
  writeTokenStore(store, configDir);
  return true;
}

export function getStoredAuth(mcpUrl, configDir = defaultConfigDir()) {
  const key = normalizeMcpUrl(mcpUrl);
  const store = readTokenStore(configDir);
  return Object.hasOwn(store, key) ? store[key] : null;
}

export function saveStoredAuth(mcpUrl, record, configDir = defaultConfigDir()) {
  const key = normalizeMcpUrl(mcpUrl);
  const store = readTokenStore(configDir);
  store[key] = record;
  writeTokenStore(store, configDir);
}

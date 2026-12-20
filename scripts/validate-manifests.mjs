#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_VERSION } from '../src/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(relPath) {
  const full = path.join(ROOT, relPath);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

export function validateAllManifests() {
  const pkg = readJson('package.json');
  const version = pkg.version;
  assert.match(version, /^\d+\.\d+\.\d+/);
  assert.equal(PACKAGE_VERSION, version, 'src/constants.js PACKAGE_VERSION must match package.json');
  assert.equal(pkg.name, '@linearbits/mcp');
  assert.equal(pkg.mcpName, 'com.linearbits/linearbits');

  // 1. Official MCP Registry server.json
  const server = readJson('server.json');
  assert.equal(server.name, 'com.linearbits/linearbits');
  assert.equal(server.version, version);
  assert.ok(server.description.length <= 100, `server.json description must be <= 100 chars (got ${server.description.length})`);
  assert.equal(server.remotes[0].type, 'streamable-http');
  assert.equal(server.remotes[0].url, 'https://linearbits.com/api/mcp');
  assert.equal(server.packages[0].registryType, 'npm');
  assert.equal(server.packages[0].identifier, '@linearbits/mcp');
  assert.equal(server.packages[0].version, version);

  // 2. .mcp.json
  const dotMcp = readJson('.mcp.json');
  assert.equal(dotMcp.mcpServers.linearbits.type, 'http');
  assert.equal(dotMcp.mcpServers.linearbits.url, 'https://linearbits.com/api/mcp');

  // 3. Claude Code plugin + marketplace
  const claudePlugin = readJson('.claude-plugin/plugin.json');
  const claudeMarket = readJson('.claude-plugin/marketplace.json');
  assert.equal(claudePlugin.name, 'linearbits');
  assert.equal(claudePlugin.version, version);
  assert.equal(claudePlugin.mcpServers.linearbits.url, 'https://linearbits.com/api/mcp');
  assert.equal(claudeMarket.plugins[0].name, 'linearbits');
  assert.equal(claudeMarket.plugins[0].version, version);

  // 4. Gemini CLI extension (MUST use httpUrl!)
  const gemini = readJson('gemini-extension.json');
  assert.equal(gemini.name, 'linearbits');
  assert.equal(gemini.version, version);
  assert.equal(gemini.mcpServers.linearbits.httpUrl, 'https://linearbits.com/api/mcp');
  assert.equal(gemini.mcpServers.linearbits.url, undefined, 'Gemini CLI requires httpUrl, not url');
  assert.ok(fs.existsSync(path.join(ROOT, gemini.contextFileName)));

  // 5. Claude Desktop MCPB manifest
  const mcpb = readJson('mcpb/manifest.json');
  assert.equal(mcpb.manifest_version, '0.3');
  assert.equal(mcpb.name, 'linearbits');
  assert.equal(mcpb.version, version);
  assert.equal(mcpb.server.type, 'node');
  assert.equal(mcpb.server.entry_point, 'bin/linearbits-mcp.js');
  assert.ok(fs.existsSync(path.join(ROOT, 'mcpb', mcpb.icon)));

  // 6. Antigravity plugin (strict top-level key allowlist)
  const agyAllowed = new Set([
    'name',
    'displayName',
    'version',
    'description',
    'author',
    'homepage',
    'repository',
    'logo',
    'suggestedPrompts',
    'disabled',
  ]);
  const agyPlugin = readJson('plugins/antigravity/plugin.json');
  for (const key of Object.keys(agyPlugin)) {
    assert.ok(agyAllowed.has(key), `Unexpected top-level field in Antigravity plugin.json: ${key}`);
  }
  assert.equal(agyPlugin.version, version);
  assert.ok(Array.isArray(agyPlugin.suggestedPrompts) && agyPlugin.suggestedPrompts.length === 3);
  assert.ok(fs.existsSync(path.join(ROOT, 'plugins/antigravity', agyPlugin.logo)));
  const agyMcp = readJson('plugins/antigravity/mcp_config.json');
  assert.equal(agyMcp.mcpServers.linearbits.serverUrl, 'https://linearbits.com/api/mcp');

  // 7. Glama & Smithery
  const glama = readJson('glama.json');
  assert.ok(Array.isArray(glama.maintainers) && glama.maintainers.length > 0);
  const smithery = fs.readFileSync(path.join(ROOT, 'smithery.yaml'), 'utf8');
  assert.ok(smithery.includes('https://linearbits.com/api/mcp'));

  // 8. Skills present
  assert.ok(fs.existsSync(path.join(ROOT, 'skills/linearbits/SKILL.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'plugins/antigravity/skills/linearbits/SKILL.md')));

  return { version, validated: 8 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = validateAllManifests();
  process.stdout.write(`Validated all ${res.validated} ecosystem manifests (v${res.version})\n`);
}


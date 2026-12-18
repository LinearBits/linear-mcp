#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_FILE = path.join(DIST_DIR, 'linearbits.mcpb');

export function buildMcpbBundle(outPath = OUT_FILE) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'linearbits-mcpb-'));
  try {
    fs.copyFileSync(path.join(ROOT, 'mcpb', 'manifest.json'), path.join(stage, 'manifest.json'));
    fs.copyFileSync(path.join(ROOT, 'mcpb', 'icon.svg'), path.join(stage, 'icon.svg'));
    fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(stage, 'LICENSE'));

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    fs.writeFileSync(
      path.join(stage, 'package.json'),
      JSON.stringify(
        {
          name: pkg.name,
          version: pkg.version,
          type: 'module',
          private: true,
        },
        null,
        2,
      ) + '\n',
    );

    fs.mkdirSync(path.join(stage, 'bin'), { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, 'bin', 'linearbits-mcp.js'),
      path.join(stage, 'bin', 'linearbits-mcp.js'),
    );
    fs.chmodSync(path.join(stage, 'bin', 'linearbits-mcp.js'), 0o755);

    fs.mkdirSync(path.join(stage, 'src'), { recursive: true });
    for (const file of fs.readdirSync(path.join(ROOT, 'src'))) {
      if (!file.endsWith('.js')) continue;
      fs.copyFileSync(path.join(ROOT, 'src', file), path.join(stage, 'src', file));
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (fs.existsSync(outPath)) {
      fs.unlinkSync(outPath);
    }

    execFileSync('zip', ['-X', '-q', '-r', outPath, '.'], { cwd: stage });
    const size = fs.statSync(outPath).size;
    return { outPath, size };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outPath, size } = buildMcpbBundle();
  process.stdout.write(`Built ${path.relative(ROOT, outPath)} (${size} bytes)\n`);
}


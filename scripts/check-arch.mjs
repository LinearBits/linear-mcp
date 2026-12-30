#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILE_SIZE_RATCHET, MAX_PRODUCTION_FILE_LINES } from './fileSizeRatchet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIRS = ['src', 'bin', 'scripts'];
const PRODUCTION_DIRS = ['src', 'bin'];
const SOURCE_EXT_RE = /\.(?:js|mjs|cjs)$/;

/**
 * Strict downward dependency layers:
 *   0: foundation (constants, atomicFile)
 *   1: low-level auth/http helpers (httpTimeout, tokenStore, oauthCallback)
 *   2: core capabilities (auth, clients, streamableHttp)
 *   3: diagnostics (doctor; uses auth.resolveAccessToken)
 *   4: transport bridge (bridge; uses auth, streamableHttp)
 *   5: CLI entrypoint (bin/linearbits-mcp.js)
 *   6: repository tooling (scripts/*; may import src/* and acyclic sibling scripts/*)
 */
const MODULE_LAYERS = {
  'src/constants.js': 0,
  'src/atomicFile.js': 0,
  'src/logger.js': 0,
  'src/httpTimeout.js': 1,
  'src/tokenStore.js': 1,
  'src/oauthCallback.js': 1,
  'src/auth.js': 2,
  'src/clients.js': 2,
  'src/streamableHttp.js': 2,
  'src/doctor.js': 3,
  'src/bridge.js': 4,
};

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function walkFiles(dirAbs, filterFn) {
  if (!fs.existsSync(dirAbs)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, filterFn));
    } else if (entry.isFile() && filterFn(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

function collectSourceFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    files.push(...walkFiles(path.join(ROOT, dir), (full) => SOURCE_EXT_RE.test(full)));
  }
  return files;
}

function getLayer(relPath) {
  if (Object.hasOwn(MODULE_LAYERS, relPath)) {
    return MODULE_LAYERS[relPath];
  }
  if (relPath.startsWith('bin/')) return 5;
  if (relPath.startsWith('scripts/')) return 6;
  return null;
}

/**
 * Remove JS comments while preserving line structure and quoted string contents.
 */
function stripComments(source) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line-comment';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block-comment';
        i += 2;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        state = ch;
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
    } else if (state === 'line-comment') {
      if (ch === '\n') {
        out += '\n';
        state = 'code';
      }
      i += 1;
    } else if (state === 'block-comment') {
      if (ch === '\n') out += '\n';
      if (ch === '*' && next === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      i += 1;
    } else {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === state) {
        state = 'code';
      }
      i += 1;
    }
  }
  return out;
}

/**
 * Replace string and template literal contents with empty quotes so regex scans
 * never trigger on text inside string literals.
 */
function maskStringLiterals(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      out += `${ch}${ch}`;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\' && i + 1 < source.length) {
          if (source[i + 1] === '\n') out += '\n';
          i += 2;
          continue;
        }
        if (source[i] === '\n') out += '\n';
        if (source[i] === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractRelativeSpecifiers(codeNoComments) {
  const specifiers = new Set();
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of codeNoComments.matchAll(re)) {
      const spec = match[1];
      if (spec.startsWith('./') || spec.startsWith('../')) {
        specifiers.add(spec);
      }
    }
  }
  return [...specifiers];
}

function resolveImportTarget(fromAbs, spec) {
  const base = path.resolve(path.dirname(fromAbs), spec);
  const candidates = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return toPosix(path.relative(ROOT, candidate));
    }
  }
  return null;
}

function countLines(text) {
  if (!text) return 0;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.length;
}

function findCycles(graph) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  const stack = [];
  const cycles = [];
  const seenKeys = new Set();

  function dfs(node) {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of graph.get(node) || []) {
      const state = color.get(next) ?? WHITE;
      if (state === GRAY) {
        const start = stack.indexOf(next);
        const cycle = [...stack.slice(start), next];
        const key = cycle.join(' -> ');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          cycles.push(cycle);
        }
      } else if (state === WHITE && graph.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    color.set(node, BLACK);
  }

  for (const node of [...graph.keys()].sort()) {
    if ((color.get(node) ?? WHITE) === WHITE) {
      dfs(node);
    }
  }
  return cycles;
}

function collectMarkdownFiles() {
  const files = [];
  for (const top of ['README.md', 'AGENTS.md']) {
    const abs = path.join(ROOT, top);
    if (fs.existsSync(abs)) files.push(abs);
  }
  files.push(...walkFiles(path.join(ROOT, 'docs'), (full) => full.endsWith('.md')));
  return [...new Set(files)].sort();
}

function stripMarkdownCode(markdown) {
  const lines = markdown.split(/\r?\n/);
  const kept = [];
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (!fenceChar) {
      kept.push(line.replace(/`+[^`]*`+/g, ''));
    }
  }
  return kept.join('\n');
}

function checkMarkdownLinks() {
  const violations = [];
  const mdFiles = collectMarkdownFiles();
  const linkRe = /!?\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/g;

  for (const fileAbs of mdFiles) {
    const relFile = toPosix(path.relative(ROOT, fileAbs));
    const text = stripMarkdownCode(fs.readFileSync(fileAbs, 'utf8'));
    for (const match of text.matchAll(linkRe)) {
      let rawTarget = match[1];
      if (rawTarget.startsWith('<') && rawTarget.endsWith('>')) {
        rawTarget = rawTarget.slice(1, -1);
      }
      if (!rawTarget || rawTarget.startsWith('#')) continue;
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)) continue;

      const cleanTarget = rawTarget.split('#')[0].split('?')[0];
      if (!cleanTarget) continue;
      let decoded = cleanTarget;
      try {
        decoded = decodeURIComponent(cleanTarget);
      } catch {
        // Leave target as-is if not valid percent-encoding.
      }
      const resolved = decoded.startsWith('/')
        ? path.join(ROOT, decoded.slice(1))
        : path.resolve(path.dirname(fileAbs), decoded);
      if (!fs.existsSync(resolved)) {
        violations.push(`broken markdown link in ${relFile}: ${rawTarget}`);
      }
    }
  }
  return violations;
}

function checkFileSizes(productionFiles) {
  const violations = [];
  const seen = new Set();

  for (const fileAbs of productionFiles) {
    const relPath = toPosix(path.relative(ROOT, fileAbs));
    seen.add(relPath);
    const lines = countLines(fs.readFileSync(fileAbs, 'utf8'));
    const hasRatchet = Object.hasOwn(FILE_SIZE_RATCHET, relPath);
    const limit = hasRatchet ? FILE_SIZE_RATCHET[relPath] : MAX_PRODUCTION_FILE_LINES;
    if (lines > limit) {
      violations.push(
        `file size ratchet exceeded: ${relPath} has ${lines} lines (limit ${limit})`,
      );
    }
    if (hasRatchet && lines <= MAX_PRODUCTION_FILE_LINES) {
      violations.push(
        `stale file size ratchet entry: ${relPath} has ${lines} lines (<= ${MAX_PRODUCTION_FILE_LINES}); remove it from FILE_SIZE_RATCHET`,
      );
    }
  }

  for (const relPath of Object.keys(FILE_SIZE_RATCHET)) {
    if (!seen.has(relPath)) {
      violations.push(
        `stale file size ratchet entry: ${relPath} no longer exists; remove it from FILE_SIZE_RATCHET`,
      );
    }
  }

  return violations;
}

export function runArchChecks() {
  const violations = [];
  const sourceFiles = collectSourceFiles(SOURCE_DIRS);
  const productionFiles = collectSourceFiles(PRODUCTION_DIRS);
  const graph = new Map();

  for (const fileAbs of sourceFiles) {
    const relPath = toPosix(path.relative(ROOT, fileAbs));
    const sourceLayer = getLayer(relPath);
    if (sourceLayer === null) {
      violations.push(`unregistered module layer: add ${relPath} to MODULE_LAYERS`);
    }

    const raw = fs.readFileSync(fileAbs, 'utf8');
    const codeNoComments = stripComments(raw);
    const codeNoStrings = maskStringLiterals(codeNoComments);

    if (/\bexport\s*\*\s*(?:as\s+[A-Za-z_$][\w$]*\s+)?from\b/.test(codeNoStrings)) {
      violations.push(`forbidden wildcard re-export (export *) in ${relPath}`);
    }

    const deps = [];
    for (const spec of extractRelativeSpecifiers(codeNoComments)) {
      const targetRel = resolveImportTarget(fileAbs, spec);
      if (!targetRel) {
        violations.push(`unresolved relative import in ${relPath}: ${spec}`);
        continue;
      }
      deps.push(targetRel);

      const targetLayer = getLayer(targetRel);
      if (sourceLayer !== null && targetLayer !== null) {
        if (relPath.startsWith('scripts/')) {
          if (targetLayer > sourceLayer) {
            violations.push(
              `DAG violation: ${relPath} (layer ${sourceLayer}) must not import ${targetRel} (layer ${targetLayer})`,
            );
          }
        } else if (targetLayer >= sourceLayer) {
          violations.push(
            `DAG violation: ${relPath} (layer ${sourceLayer}) must not import ${targetRel} (layer ${targetLayer})`,
          );
        }
      }
    }
    graph.set(relPath, deps);
  }

  for (const cycle of findCycles(graph)) {
    violations.push(`circular import detected: ${cycle.join(' -> ')}`);
  }

  violations.push(...checkMarkdownLinks());
  violations.push(...checkFileSizes(productionFiles));

  return {
    checkedFiles: sourceFiles.length,
    productionFiles: productionFiles.length,
    violations,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = runArchChecks();
  if (result.violations.length > 0) {
    for (const v of result.violations) {
      process.stderr.write(`✗ ${v}\n`);
    }
    process.stderr.write(`Architecture check failed (${result.violations.length} violation(s))\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `Architecture check passed (${result.checkedFiles} JS modules, ${result.productionFiles} production files, 0 violations)\n`,
    );
  }
}

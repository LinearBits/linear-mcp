import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { writeFileAtomic } from '../src/atomicFile.js';
import {
  getClientDefinitions,
  installClients,
  removeTomlServerSection,
  uninstallClients,
  upsertTomlServerSection,
} from '../src/clients.js';

describe('Universal LLM client config installer', () => {
  it('installs non-destructively across all 11 supported clients (JSON & TOML)', () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-home-'));
    try {
      // Seed pre-existing user entries in Cursor & Codex to ensure preservation.
      fs.mkdirSync(path.join(fakeHome, '.cursor'), { recursive: true });
      fs.writeFileSync(
        path.join(fakeHome, '.cursor', 'mcp.json'),
        JSON.stringify({ mcpServers: { existing: { url: 'https://other.example/mcp' } } }, null, 2),
      );
      fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
      fs.writeFileSync(
        path.join(fakeHome, '.codex', 'config.toml'),
        'model = "gpt-5"\n\n[mcp_servers.other]\nurl = "https://other.example/mcp"\n',
      );

      const defs = getClientDefinitions({ platform: 'darwin', home: fakeHome, env: {} });
      assert.equal(defs.length, 11);

      const results = installClients({
        all: true,
        platform: 'darwin',
        home: fakeHome,
        env: {},
      });
      assert.equal(results.length, 11);

      // Cursor preserved existing server and added linearbits
      const cursorCfg = JSON.parse(
        fs.readFileSync(path.join(fakeHome, '.cursor', 'mcp.json'), 'utf8'),
      );
      assert.equal(cursorCfg.mcpServers.existing.url, 'https://other.example/mcp');
      assert.equal(cursorCfg.mcpServers.linearbits.url, 'https://linearbits.com/api/mcp');

      // Gemini CLI uses httpUrl
      const geminiCfg = JSON.parse(
        fs.readFileSync(path.join(fakeHome, '.gemini', 'settings.json'), 'utf8'),
      );
      assert.equal(geminiCfg.mcpServers.linearbits.httpUrl, 'https://linearbits.com/api/mcp');

      // Antigravity & Windsurf use serverUrl
      const agyCfg = JSON.parse(
        fs.readFileSync(path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8'),
      );
      assert.equal(agyCfg.mcpServers.linearbits.serverUrl, 'https://linearbits.com/api/mcp');
      const windsurfCfg = JSON.parse(
        fs.readFileSync(path.join(fakeHome, '.codeium', 'windsurf', 'mcp_config.json'), 'utf8'),
      );
      assert.equal(windsurfCfg.mcpServers.linearbits.serverUrl, 'https://linearbits.com/api/mcp');

      // VS Code uses `servers` root key with `type: "http"`
      const vscodeCfg = JSON.parse(
        fs.readFileSync(
          path.join(fakeHome, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'),
          'utf8',
        ),
      );
      assert.equal(vscodeCfg.servers.linearbits.type, 'http');

      // Roo Code reads mcp_settings.json and refuses any other spelling of the type
      const rooCfg = JSON.parse(
        fs.readFileSync(
          path.join(
            fakeHome,
            'Library/Application Support/Code/User/globalStorage',
            'rooveterinaryinc.roo-cline/settings/mcp_settings.json',
          ),
          'utf8',
        ),
      );
      assert.equal(rooCfg.mcpServers.linearbits.type, 'streamable-http');

      // Codex TOML preserved existing sections and is idempotent on re-run
      const codexPath = path.join(fakeHome, '.codex', 'config.toml');
      const codexFirst = fs.readFileSync(codexPath, 'utf8');
      assert.ok(codexFirst.includes('model = "gpt-5"'));
      assert.ok(codexFirst.includes('[mcp_servers.other]'));
      assert.ok(codexFirst.includes('[mcp_servers.linearbits]'));

      const codexSecond = upsertTomlServerSection(
        codexFirst,
        '[mcp_servers.linearbits]\nurl = "https://linearbits.com/api/mcp"',
      );
      assert.equal(codexSecond.match(/\[mcp_servers\.linearbits\]/g).length, 1);
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

describe('Codex TOML section', () => {
  const section = '[mcp_servers.linearbits]\nurl = "https://linearbits.com/api/mcp"';

  it('keeps the comments that introduce the next table', () => {
    const before = [
      '[mcp_servers.linearbits]',
      'url = "https://old.example/mcp"',
      '# bearer_token_env_var = "LINEARBITS_MCP_TOKEN"',
      '',
      '# My own server, do not touch',
      '[mcp_servers.own]',
      'url = "https://own.example/mcp"',
      '',
    ].join('\n');
    const own =
      '# My own server, do not touch\n[mcp_servers.own]\nurl = "https://own.example/mcp"\n';
    assert.equal(upsertTomlServerSection(before, section), `${section}\n\n${own}`);
    assert.equal(removeTomlServerSection(before).text, own);
  });

  it('replaces a quoted table name instead of adding a second table', () => {
    const before = '[mcp_servers."linearbits"]\nurl = "https://old.example/mcp"\n';
    assert.equal(upsertTomlServerSection(before, section), `${section}\n`);
  });

  it('leaves multi-line strings alone, even when they look like a table', () => {
    const note = [
      'developer_instructions = """',
      'First.',
      '',
      '',
      '[mcp_servers.linearbits]',
      'Last "quoted" # line."""',
      '',
    ].join('\n');
    assert.equal(upsertTomlServerSection(note, section), `${note}\n${section}\n`);
    assert.deepEqual(removeTomlServerSection(note), { text: note, found: false });
    const both = `${note}\n${section}\n\n[profiles.x]\nmodel = "a"\n`;
    assert.equal(removeTomlServerSection(both).text, `${note}\n[profiles.x]\nmodel = "a"\n`);
  });

  it('keeps Windows line endings', () => {
    const before = 'model = "a"\r\n\r\n[mcp_servers.linearbits]\r\nurl = "https://old.example"\r\n';
    const after = upsertTomlServerSection(before, section);
    assert.equal(after, `model = "a"\n\n${section}\n`.replaceAll('\n', '\r\n'));
  });

  it('refuses a file that defines the server inline instead of writing a duplicate', () => {
    for (const before of [
      'mcp_servers = { linearbits = { url = "https://old.example" } }\n',
      'mcp_servers.linearbits.url = "https://old.example"\n',
      '"mcp_servers".linearbits.url = "https://old.example"\n',
      '[mcp_servers]\nlinearbits = { url = "https://old.example" }\n',
      '["mcp_servers"]\nlinearbits = { url = "https://old.example" }\n',
    ]) {
      assert.throws(() => upsertTomlServerSection(before, section), /inline.*not changed/);
      assert.throws(() => removeTomlServerSection(before), /inline/);
    }
    assert.doesNotThrow(() =>
      upsertTomlServerSection(
        '[other]\nlinearbits = "x"\n[mcp_servers]\nown = { url = "y" }\n',
        section,
      ),
    );
  });

  it('replaces quoted root tables and preserves multi-line nested arrays without corrupting TOML', () => {
    const quoted = '["mcp_servers".linearbits]\nurl = "https://old.example/mcp"\n';
    assert.equal(upsertTomlServerSection(quoted, section), `${section}\n`);

    const nested = [
      '[mcp_servers.linearbits]',
      'url = "https://old.example/mcp"',
      'args = [',
      '  ["--flag", "value"],',
      ']',
      '',
      '[mcp_servers.other]',
      'url = "https://other.example/mcp"',
      '',
    ].join('\n');
    const updated = upsertTomlServerSection(nested, section);
    assert.equal(
      updated,
      `${section}\n\n[mcp_servers.other]\nurl = "https://other.example/mcp"\n`,
    );
    const removed = removeTomlServerSection(nested);
    assert.equal(removed.found, true);
    assert.equal(removed.text, '[mcp_servers.other]\nurl = "https://other.example/mcp"\n');
  });

  it('refuses to overwrite a non-object rootKey value in an existing JSON config', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-badroot-'));
    try {
      const opts = { platform: 'darwin', home, env: {}, targets: ['cursor'] };
      const cursorDef = getClientDefinitions(opts).find((d) => d.id === 'cursor');
      fs.mkdirSync(path.dirname(cursorDef.configPath), { recursive: true });
      fs.writeFileSync(cursorDef.configPath, JSON.stringify({ mcpServers: ['broken'] }));
      const [res] = installClients(opts);
      assert.equal(res.updated, false);
      assert.match(res.error, /Expected JSON object for "mcpServers".*not changed/);
      assert.deepEqual(JSON.parse(fs.readFileSync(cursorDef.configPath, 'utf8')), {
        mcpServers: ['broken'],
      });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('client config writes', () => {
  it('keeps the choices a user made in an existing entry when it is configured again', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-choices-'));
    try {
      const options = { platform: 'darwin', home, env: {}, targets: ['roo-code'] };
      const [{ path: file }] = installClients({ ...options, token: 'old-token' });
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      doc.mcpServers.linearbits.alwaysAllow = ['get_problem'];
      fs.writeFileSync(file, JSON.stringify(doc));
      installClients(options);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.linearbits, {
        type: 'streamable-http',
        url: 'https://linearbits.com/api/mcp',
        alwaysAllow: ['get_problem'],
      });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('follows CODEX_HOME and CLAUDE_CONFIG_DIR', () => {
    const defs = getClientDefinitions({
      platform: 'linux',
      home: '/home/me',
      env: { CODEX_HOME: '/data/codex', CLAUDE_CONFIG_DIR: '/data/claude' },
    });
    const pathOf = (id) => defs.find((d) => d.id === id).configPath;
    assert.equal(pathOf('codex'), path.join('/data/codex', 'config.toml'));
    assert.equal(pathOf('claude-code'), path.join('/data/claude', '.claude.json'));
  });

  it('configures the remaining clients when one config cannot be parsed', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-partial-'));
    try {
      const options = { platform: 'darwin', home, env: {} };
      const broken = getClientDefinitions(options).filter((d) => d.format !== 'toml')[1];
      fs.mkdirSync(path.dirname(broken.configPath), { recursive: true });
      fs.writeFileSync(broken.configPath, '{ // comment\n}');
      const results = installClients({ ...options, all: true });
      assert.deepEqual(
        results.filter((r) => r.error).map((r) => r.client),
        [broken.id],
      );
      assert.match(results.find((r) => r.error).error, /not changed.*by hand: https:/);
      assert.ok(results.filter((r) => r.updated).every((r) => fs.existsSync(r.path)));
      assert.equal(fs.readFileSync(broken.configPath, 'utf8'), '{ // comment\n}');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it(
    'creates private files, keeps an existing mode, and writes through symlinks',
    {
      skip: process.platform === 'win32' && 'POSIX modes only',
    },
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-atomic-'));
      try {
        const mode = (f) => fs.statSync(f).mode & 0o777;
        const fresh = path.join(dir, 'fresh.json');
        writeFileAtomic(fresh, 'a');
        assert.equal(mode(fresh), 0o600);
        const real = path.join(dir, 'real.json');
        fs.writeFileSync(real, 'old');
        fs.chmodSync(real, 0o644);
        const link = path.join(dir, 'link.json');
        fs.symlinkSync(real, link);
        writeFileAtomic(link, 'new');
        assert.ok(fs.lstatSync(link).isSymbolicLink());
        assert.equal(fs.readFileSync(real, 'utf8'), 'new');
        assert.equal(mode(real), 0o644);
        assert.deepEqual(fs.readdirSync(dir).sort(), ['fresh.json', 'link.json', 'real.json']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('uses Windows APPDATA for Zed, supports local bridge entries, deduplicates targets, and uninstalls cleanly', () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-uninstall-'));
    try {
      const winZed = getClientDefinitions({
        platform: 'win32',
        home: fakeHome,
        env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' },
      }).find((d) => d.id === 'zed');
      assert.ok(winZed.configPath.includes('Zed'));
      assert.ok(winZed.configPath.includes('AppData'));

      const opts = { platform: 'darwin', home: fakeHome, env: {} };
      const localBridge = {
        command: '/usr/local/bin/node',
        args: ['/opt/linear-mcp/bin/linearbits-mcp.js'],
      };
      const installed = installClients({
        ...opts,
        targets: ['claude-desktop', 'cursor', 'cursor', 'zed', 'codex'],
        localBridge,
      });
      assert.equal(installed.length, 4);

      const desktopCfg = JSON.parse(
        fs.readFileSync(
          path.join(
            fakeHome,
            'Library',
            'Application Support',
            'Claude',
            'claude_desktop_config.json',
          ),
          'utf8',
        ),
      );
      assert.equal(desktopCfg.mcpServers.linearbits.command, '/usr/local/bin/node');
      assert.deepEqual(desktopCfg.mcpServers.linearbits.args, [
        '/opt/linear-mcp/bin/linearbits-mcp.js',
      ]);

      const zedCfg = JSON.parse(
        fs.readFileSync(path.join(fakeHome, '.config', 'zed', 'settings.json'), 'utf8'),
      );
      // Zed reads `command` as the program itself, next to `args`.
      assert.deepEqual(zedCfg.context_servers.linearbits, localBridge);

      // Seed sibling entry in Cursor and subtable in Codex before uninstalling.
      const cursorPath = path.join(fakeHome, '.cursor', 'mcp.json');
      const cursorDoc = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
      cursorDoc.mcpServers.keep = { url: 'https://keep.example/mcp' };
      fs.writeFileSync(cursorPath, JSON.stringify(cursorDoc, null, 2));

      const codexPath = path.join(fakeHome, '.codex', 'config.toml');
      fs.writeFileSync(
        codexPath,
        'model = "gpt-5"\n\n[mcp_servers.linearbits] # comment\nurl = "https://linearbits.com/api/mcp"\n\n[mcp_servers.linearbits.http_headers]\nAuthorization = "Bearer old"\n\n[mcp_servers.keep]\nurl = "https://keep.example/mcp"\n',
      );
      const replaced = upsertTomlServerSection(
        fs.readFileSync(codexPath, 'utf8'),
        '[mcp_servers.linearbits]\nurl = "https://new.example/api/mcp"',
      );
      assert.equal(replaced.match(/\[mcp_servers\.linearbits/g).length, 1);
      assert.ok(replaced.includes('[mcp_servers.keep]'));
      assert.ok(!replaced.includes('http_headers'));

      const removed = removeTomlServerSection(replaced);
      assert.equal(removed.found, true);
      assert.ok(removed.text.includes('model = "gpt-5"'));
      assert.ok(removed.text.includes('[mcp_servers.keep]'));
      assert.ok(!removed.text.includes('linearbits'));

      const uninstallResults = uninstallClients({
        ...opts,
        targets: ['claude-desktop', 'cursor', 'zed', 'codex'],
      });
      assert.ok(uninstallResults.every((r) => r.removed));
      assert.equal(
        JSON.parse(fs.readFileSync(cursorPath, 'utf8')).mcpServers.linearbits,
        undefined,
      );
      assert.equal(
        JSON.parse(fs.readFileSync(cursorPath, 'utf8')).mcpServers.keep.url,
        'https://keep.example/mcp',
      );
      assert.ok(!fs.readFileSync(codexPath, 'utf8').includes('linearbits'));

      installClients({ ...opts, targets: ['codex'], token: '   ' });
      assert.ok(!fs.readFileSync(codexPath, 'utf8').includes('bearer_token_env_var'));
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it(
    'writes 0600 permissions for client configs when storing a PAT token',
    { skip: process.platform === 'win32' && 'POSIX modes only' },
    () => {
      const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-pat-mode-'));
      try {
        const opts = { platform: 'darwin', home: fakeHome, env: {} };
        const res = installClients({
          ...opts,
          targets: ['cursor', 'codex'],
          token: 'lbpat_secret_123',
        });
        assert.equal(res.length, 2);
        for (const entry of res) {
          assert.equal(entry.updated, true);
          assert.equal(fs.statSync(entry.path).mode & 0o777, 0o600, entry.path);
        }
      } finally {
        fs.rmSync(fakeHome, { recursive: true, force: true });
      }
    },
  );
});

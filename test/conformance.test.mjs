import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { parse as parseJsonc } from 'jsonc-parser';
import { parseTOML } from 'toml-eslint-parser';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { removeTomlServerSection, upsertTomlServerSection } from '../src/clients.js';
import {
  buildMcpRequestHeaders,
  consumeSseStream,
  dispatchMcpRequest,
} from '../src/streamableHttp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('MIT dev-only conformance suite (zero runtime deps preserved)', () => {
  it('keeps package.json free of runtime dependencies', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
  });

  it('validates server.json and mcpb/manifest.json structure with ajv', () => {
    const ajv = new Ajv({ allErrors: true });
    const serverSchema = {
      type: 'object',
      required: ['name', 'version', 'description', 'remotes', 'packages'],
      properties: {
        name: { type: 'string', pattern: '^[a-z0-9.-]+/[a-z0-9.-]+$' },
        version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+' },
        description: { type: 'string', maxLength: 100 },
        remotes: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['type', 'url'],
            properties: {
              type: { enum: ['streamable-http', 'sse'] },
              url: { type: 'string', pattern: '^https://' },
            },
          },
        },
        packages: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['registryType', 'identifier', 'version'],
          },
        },
      },
    };
    const mcpbSchema = {
      type: 'object',
      required: ['manifest_version', 'name', 'version', 'server'],
      properties: {
        manifest_version: { type: 'string' },
        name: { type: 'string', minLength: 1 },
        version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+' },
        server: {
          type: 'object',
          required: ['type', 'entry_point'],
          properties: {
            type: { type: 'string' },
            entry_point: { type: 'string' },
          },
        },
      },
    };

    const server = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
    const mcpb = JSON.parse(fs.readFileSync(path.join(ROOT, 'mcpb/manifest.json'), 'utf8'));
    const checkServer = ajv.compile(serverSchema);
    const checkMcpb = ajv.compile(mcpbSchema);
    assert.equal(checkServer(server), true, JSON.stringify(checkServer.errors));
    assert.equal(checkMcpb(mcpb), true, JSON.stringify(checkMcpb.errors));
  });

  it('produces spec-valid TOML across upsert and remove edge cases (toml-eslint-parser)', () => {
    const section = '[mcp_servers.linearbits]\nurl = "https://linearbits.com/api/mcp"\n';
    const input = [
      'model = "o3"',
      '',
      '[notes]',
      'body = """',
      '[mcp_servers.linearbits]',
      'fake = true',
      '"""',
      '',
      '# keep this comment above the server section',
      '[mcp_servers.linearbits]',
      'url = "https://old.example/mcp"',
      '',
      '# keep this comment for the next table',
      '[mcp_servers.other]',
      'command = "node"',
      '',
    ].join('\n');

    const upserted = upsertTomlServerSection(input, section.trimEnd());
    const astUpserted = parseTOML(upserted);
    assert.ok(astUpserted.type === 'Program');
    assert.ok(upserted.includes('fake = true'), 'multiline string must stay untouched');
    assert.ok(upserted.includes('url = "https://linearbits.com/api/mcp"'));
    assert.ok(upserted.includes('# keep this comment for the next table'));
    assert.ok(!upserted.includes('https://old.example/mcp'));

    const removed = removeTomlServerSection(upserted).text;
    const astRemoved = parseTOML(removed);
    assert.ok(astRemoved.type === 'Program');
    assert.ok(removed.includes('fake = true'), 'multiline string must survive removal');
    assert.ok(removed.includes('[mcp_servers.other]'));
    assert.equal((removed.match(/\[mcp_servers\.linearbits\]/g) ?? []).length, 1);
  });

  it('parses JSONC config examples cleanly with jsonc-parser', () => {
    const jsonc = `{
      // VS Code / Zed style comments + trailing comma
      "servers": {
        "linearbits": { "type": "http", "url": "https://linearbits.com/api/mcp", },
      },
    }`;
    const errors = [];
    const parsed = parseJsonc(jsonc, errors, { allowTrailingComma: true });
    assert.deepEqual(errors, []);
    assert.equal(parsed.servers.linearbits.url, 'https://linearbits.com/api/mcp');
  });

  it('interoperates cleanly over Streamable HTTP with the official @modelcontextprotocol/sdk server', async () => {
    const mcp = new McpServer({ name: 'conformance-fixture', version: '1.0.0' });
    mcp.registerTool('ping_tool', { description: 'Conformance ping tool' }, async () => ({
      content: [{ type: 'text', text: 'pong' }],
    }));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await mcp.connect(transport);

    const server = http.createServer(async (req, res) => {
      if (req.url !== '/api/mcp' || req.method !== 'POST') {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const parsedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      await transport.handleRequest(req, res, parsedBody);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const mcpUrl = `http://127.0.0.1:${addr.port}/api/mcp`;

    try {
      const rpcReq = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'ping_tool', arguments: {} },
      };
      const headers = buildMcpRequestHeaders({
        token: 'test-token',
        parsedReq: rpcReq,
        protocolVersion: '2025-11-25',
      });
      const { res, raceTimeout, touchTimeout, clearAttemptTimeout } = await dispatchMcpRequest({
        fetchImpl: fetch,
        mcpUrl,
        headers,
        body: JSON.stringify(rpcReq),
        timeoutMs: 5000,
      });
      assert.equal(res.status, 200);
      const payloads = [];
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/event-stream')) {
        await consumeSseStream({
          res,
          raceTimeout,
          touchTimeout,
          onPayload: (p) => payloads.push(JSON.parse(p)),
          shouldStop: () => payloads.some((p) => p.id === 1),
        });
      } else {
        payloads.push(JSON.parse(await res.text()));
      }
      clearAttemptTimeout();
      const reply = payloads.find((p) => p.id === 1);
      assert.equal(reply?.result?.content?.[0]?.text, 'pong');
    } finally {
      await mcp.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('interoperates with a stateful @modelcontextprotocol/sdk server via Mcp-Session-Id', async () => {
    const { StdioHttpBridge } = await import('../src/bridge.js');
    const { runDoctor } = await import('../src/doctor.js');
    const { randomUUID } = await import('node:crypto');
    const transports = new Map();

    const server = http.createServer(async (req, res) => {
      if (req.url !== '/api/mcp' || req.method !== 'POST') {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const parsedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const sid = req.headers['mcp-session-id'];
      let transport = sid ? transports.get(sid) : undefined;
      if (!transport) {
        const mcp = new McpServer({ name: 'stateful-fixture', version: '1.0.0' });
        mcp.registerTool('echo_tool', { description: 'Stateful echo tool' }, async () => ({
          content: [{ type: 'text', text: 'stateful-ok' }],
        }));
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => transports.set(id, transport),
        });
        await mcp.connect(transport);
      }
      await transport.handleRequest(req, res, parsedBody);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const mcpUrl = `http://127.0.0.1:${server.address().port}/api/mcp`;

    try {
      const outputs = [];
      const bridge = new StdioHttpBridge({
        mcpUrl,
        token: 'test-token',
        onOutput: (line) => outputs.push(JSON.parse(line)),
        logger: () => {},
      });
      await bridge.sendRequest(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'bridge-test', version: '1.0.0' },
          },
        }),
      );
      await bridge.sendRequest(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'echo_tool', arguments: {} },
        }),
      );
      assert.equal(outputs[0]?.result?.serverInfo?.name, 'stateful-fixture');
      assert.equal(outputs[1]?.result?.content?.[0]?.text, 'stateful-ok');

      const report = await runDoctor({ mcpUrl, token: 'test-token' });
      assert.equal(report.checks.find((c) => c.name === 'Authenticated initialize').ok, true);
      assert.equal(report.checks.find((c) => c.name === 'Authenticated tools/list').ok, true);
    } finally {
      for (const t of transports.values()) await t.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

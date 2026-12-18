import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { writeTokenStore } from '../src/auth.js';
import { StdioHttpBridge, parseSseEvents } from '../src/bridge.js';
import { runDoctor } from '../src/doctor.js';

describe('StdioHttpBridge and doctor', () => {
  it('parses SSE data frames into discrete JSON-RPC payloads', () => {
    const sse = [
      'event: message',
      'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
      '',
      'event: message',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
      '',
    ].join('\n');
    const events = parseSseEvents(sse);
    assert.equal(events.length, 2);
    assert.equal(JSON.parse(events[0]).method, 'notifications/progress');
    assert.equal(JSON.parse(events[1]).id, 1);
  });

  it('forwards JSON, notifications, SSE streams, and auto-refreshes expired OAuth tokens on 401', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-bridge-'));
    let activeToken = 'lbj_fresh_2';

    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const origin = `http://${req.headers.host}`;
      let body = '';
      for await (const chunk of req) body += chunk;

      if (u.pathname === '/.well-known/oauth-protected-resource/api/mcp') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ resource: `${origin}/api/mcp`, authorization_servers: [origin], scopes_supported: ['learn:read'] }));
        return;
      }
      if (u.pathname === '/.well-known/oauth-authorization-server' || u.pathname === '/.well-known/openid-configuration') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ issuer: origin, authorization_endpoint: `${origin}/connect`, token_endpoint: `${origin}/api/oauth/token` }));
        return;
      }
      if (u.pathname === '/.well-known/mcp/server-card.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: 'com.linearbits/linearbits', version: '2.2.0', tools: [{ name: 'search' }], resources: [] }));
        return;
      }
      if (u.pathname === '/api/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: activeToken, refresh_token: 'lbr_2', expires_in: 3600, scope: 'learn:read' }));
        return;
      }
      if (u.pathname === '/api/mcp') {
        if (req.headers.authorization !== `Bearer ${activeToken}`) {
          res.writeHead(401, {
            'Content-Type': 'application/json',
            'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`,
          });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        const rpc = JSON.parse(body);
        if (rpc.id === undefined) {
          res.writeHead(202);
          res.end();
          return;
        }
        if (rpc.method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { protocolVersion: '2025-11-25', serverInfo: { name: 'linearbits', version: '2.2.0' } },
            }),
          );
          return;
        }
        if (rpc.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'search' }] } }));
          return;
        }
        if (rpc.method === 'tools/call') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1,"total":1}}\n\n');
          res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { isError: false, content: [{ type: 'text', text: 'ok' }] } })}\n\n`);
          res.end();
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const mcpUrl = `http://127.0.0.1:${port}/api/mcp`;

    try {
      // Seed a stale access token with a valid refresh token to prove automatic 401 rotation.
      writeTokenStore(
        {
          [mcpUrl]: {
            mcpUrl,
            resource: mcpUrl,
            clientId: 'lbc_1',
            tokenEndpoint: `http://127.0.0.1:${port}/api/oauth/token`,
            accessToken: 'lbj_stale_1',
            refreshToken: 'lbr_1',
            scope: 'learn:read',
            expiresAt: Date.now() + 60_000,
          },
        },
        tmpDir,
      );

      const outputs = [];
      const bridge = new StdioHttpBridge({
        mcpUrl,
        configDir: tmpDir,
        interactive: false,
        onOutput: (line) => outputs.push(JSON.parse(line)),
        logger: () => {},
      });

      const input = new PassThrough();
      const done = bridge.start(input);
      input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n');
      input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      input.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search","arguments":{"query":"dp"}}}\n');
      input.end();
      await done;

      assert.equal(outputs.length, 3);
      assert.equal(outputs[0].id, 1);
      assert.equal(outputs[0].result.serverInfo.name, 'linearbits');
      assert.equal(outputs[1].method, 'notifications/progress');
      assert.equal(outputs[2].id, 2);
      assert.equal(outputs[2].result.content[0].text, 'ok');

      // Doctor passes with stored refreshed token
      const report = await runDoctor({ mcpUrl, configDir: tmpDir });
      assert.equal(report.ok, true, JSON.stringify(report, null, 2));
      assert.ok(report.checks.some((c) => c.name === 'Authenticated tools/list' && c.ok));
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

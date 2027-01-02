import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { writeTokenStore } from '../src/auth.js';
import { StdioHttpBridge, parseSseEvents } from '../src/bridge.js';
import { normalizeMcpUrl } from '../src/constants.js';
import { runDoctor } from '../src/doctor.js';
import { timeoutFromEnv } from '../src/httpTimeout.js';
import { redactLogText } from '../src/logger.js';

describe('StdioHttpBridge and doctor', () => {
  it('parses SSE data frames into discrete JSON-RPC payloads across LF, CRLF, and mixed delimiters', () => {
    const sse = [
      'event: message\r\n',
      'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}\r\n',
      '\r\n',
      'event: message\n',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\r\n',
      '\n',
    ].join('');
    const events = parseSseEvents(sse);
    assert.equal(events.length, 2);
    assert.equal(JSON.parse(events[0]).method, 'notifications/progress');
    assert.equal(JSON.parse(events[1]).id, 1);
  });

  it('flushes CRLF SSE events incrementally across split \\r | \\n\\r\\n and split UTF-8 chunks before stream close', async () => {
    const outputs = [];
    let streamController;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });

    const bridge = new StdioHttpBridge({
      mcpUrl: 'https://linearbits.com/api/mcp',
      token: 'pat_static_1',
      timeoutMs: 80,
      onOutput: (line) => outputs.push(JSON.parse(line)),
      logger: () => {},
    });
    bridge.fetchImpl = async (_url, init) => {
      assert.ok(init?.signal instanceof AbortSignal, 'expected AbortSignal on bridge fetch');
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    };

    const reqDone = bridge.sendRequest(
      JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'search' } }),
    );
    const enc = new TextEncoder();

    // Event 1: split right between `\r` and `\n\r\n`, plus split 4-byte UTF-8 emoji 🚀 across chunks!
    const ev1 =
      'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"note":"launch 🚀"}}\r\n\r\n';
    const ev1Bytes = enc.encode(ev1);
    const rocketIdx = ev1Bytes.indexOf(0xf0);
    assert.ok(rocketIdx > 0, 'found 4-byte UTF-8 lead byte');

    streamController.enqueue(ev1Bytes.subarray(0, rocketIdx + 2)); // splits 🚀 mid-sequence
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(outputs.length, 0);

    // Enqueue up to and including the first `\r` of the trailing `\r\n\r\n`
    streamController.enqueue(ev1Bytes.subarray(rocketIdx + 2, ev1Bytes.length - 3));
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(outputs.length, 0);

    // Enqueue `\n\r\n` — Event 1 MUST flush immediately while stream remains open!
    streamController.enqueue(ev1Bytes.subarray(ev1Bytes.length - 3));
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(outputs.length, 1, 'first CRLF event flushed incrementally before stream close');
    assert.equal(outputs[0].params.note, 'launch 🚀');

    // A single line ending leaves the event incomplete. The next CR dispatches it.
    const ev2 = 'event: message\r\ndata: {"jsonrpc":"2.0","id":42,"result":{"ok":true}}\r\n\r';
    const ev2Bytes = enc.encode(ev2);
    streamController.enqueue(ev2Bytes.subarray(0, -1));
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(outputs.length, 1);

    streamController.enqueue(ev2Bytes.subarray(-1));
    await reqDone;
    assert.equal(outputs.length, 2);
    assert.equal(outputs[1].id, 42);
    assert.equal(outputs.length, 2);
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
        res.end(
          JSON.stringify({
            resource: `${origin}/api/mcp`,
            authorization_servers: [origin],
            scopes_supported: ['learn:read'],
          }),
        );
        return;
      }
      if (
        u.pathname === '/.well-known/oauth-authorization-server' ||
        u.pathname === '/.well-known/openid-configuration'
      ) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            issuer: origin,
            authorization_endpoint: `${origin}/connect`,
            token_endpoint: `${origin}/api/oauth/token`,
            registration_endpoint: `${origin}/api/oauth/register`,
            code_challenge_methods_supported: ['S256'],
            client_id_metadata_document_supported: true,
          }),
        );
        return;
      }
      if (u.pathname === '/.well-known/mcp/server-card.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            name: 'com.linearbits/linearbits',
            version: '2.3.0',
            tools: [
              { name: 'search', annotations: { readOnlyHint: true } },
              { name: 'fetch', annotations: { readOnlyHint: true } },
            ],
            resources: [],
          }),
        );
        return;
      }
      if (u.pathname === '/api/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: activeToken,
            refresh_token: 'lbr_2',
            expires_in: 3600,
            scope: 'learn:read',
          }),
        );
        return;
      }
      if (req.method === 'OPTIONS' && u.pathname === '/api/mcp') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': req.headers.origin || '*',
          'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
          'Access-Control-Allow-Headers':
            'Accept, Authorization, Content-Type, MCP-Protocol-Version',
        });
        res.end();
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
              result: {
                protocolVersion: '2025-11-25',
                serverInfo: { name: 'linearbits', version: '2.2.0' },
              },
            }),
          );
          return;
        }
        if (rpc.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'search' }] } }),
          );
          return;
        }
        if (rpc.method === 'tools/call') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1,"total":1}}\n\n',
          );
          res.write(
            `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { isError: false, content: [{ type: 'text', text: 'ok' }] } })}\n\n`,
          );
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
      input.write(
        '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n',
      );
      input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      input.write(
        '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search","arguments":{"query":"dp"}}}\n',
      );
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

  it('coalesces 5 concurrent 401 refreshes against a strict single-use refresh-token server, caches warm tokens in memory, adopts sibling disk rotation, and enforces timeouts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-race-'));
    const mcpUrl = 'https://linearbits.com/api/mcp';
    const tokenEndpoint = 'https://linearbits.com/api/oauth/token';

    let validAccessToken = 'lbj_fresh_gen2';
    const validRefreshTokens = new Set(['lbr_single_use_1']);
    let refreshCalls = 0;

    writeTokenStore(
      {
        [mcpUrl]: {
          mcpUrl,
          resource: mcpUrl,
          clientId: 'lbc_concurrent',
          tokenEndpoint,
          accessToken: 'lbj_stale_gen1',
          refreshToken: 'lbr_single_use_1',
          scope: 'learn:read',
          expiresAt: Date.now() + 60_000,
        },
      },
      tmpDir,
    );

    const origReadFileSync = fs.readFileSync;
    let tokenFileReads = 0;
    fs.readFileSync = function patchedReadFileSync(target, ...rest) {
      if (String(target).endsWith('tokens.json')) {
        tokenFileReads += 1;
      }
      return origReadFileSync.call(this, target, ...rest);
    };

    try {
      const outputs = [];
      const bridge = new StdioHttpBridge({
        mcpUrl,
        configDir: tmpDir,
        interactive: false,
        onOutput: (line) => outputs.push(JSON.parse(line)),
        logger: () => {},
        fetchImpl: async (url, init = {}) => {
          const target = String(url);
          if (target === tokenEndpoint) {
            refreshCalls += 1;
            const form = new URLSearchParams(init.body);
            const presented = form.get('refresh_token');
            // Simulate network latency so concurrent callers overlap AND staggered callers arrive post-rotation.
            await new Promise((r) => setTimeout(r, 25));
            if (!validRefreshTokens.has(presented)) {
              return new Response(JSON.stringify({ error: 'invalid_grant' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            validRefreshTokens.delete(presented);
            validRefreshTokens.add('lbr_single_use_2');
            return new Response(
              JSON.stringify({
                access_token: validAccessToken,
                refresh_token: 'lbr_single_use_2',
                expires_in: 3600,
                scope: 'learn:read',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }

          const rpc = JSON.parse(init.body);
          // Stagger RPC #4 and #5 401 responses so they arrive AFTER refreshPromise finished!
          if (init.headers.Authorization !== `Bearer ${validAccessToken}`) {
            if (rpc.id >= 4) {
              await new Promise((r) => setTimeout(r, 45));
            }
            return new Response(JSON.stringify({ error: 'unauthorized' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { ok: true, id: rpc.id } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      });

      // 1. Fire 5 concurrent RPCs with a stale cached/stored token against strict single-use refresh server.
      await Promise.all(
        [1, 2, 3, 4, 5].map((id) =>
          bridge.sendRequest(
            JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }),
          ),
        ),
      );

      assert.equal(refreshCalls, 1, 'strict single-use refresh_token must be exchanged ONCE');
      assert.equal(outputs.length, 5);
      assert.deepEqual(
        outputs.map((o) => o.result?.id).sort((a, b) => a - b),
        [1, 2, 3, 4, 5],
      );

      // 2. Subsequent warm RPC requests must serve from in-memory cache with ZERO synchronous disk reads.
      const readsBeforeWarm = tokenFileReads;
      for (const id of [6, 7, 8]) {
        await bridge.sendRequest(
          JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }),
        );
      }
      assert.equal(
        tokenFileReads,
        readsBeforeWarm,
        'warm RPC calls must not read tokens.json from disk',
      );
      assert.equal(outputs.length, 8);

      // 3. Sibling IDE process rotates tokens.json on disk: 401 adopts the sibling's token with 0 refresh HTTP calls!
      validAccessToken = 'lbj_sibling_gen3';
      writeTokenStore(
        {
          [mcpUrl]: {
            mcpUrl,
            resource: mcpUrl,
            clientId: 'lbc_concurrent',
            tokenEndpoint,
            accessToken: 'lbj_sibling_gen3',
            refreshToken: 'lbr_sibling_3',
            scope: 'learn:read',
            expiresAt: Date.now() + 60_000,
          },
        },
        tmpDir,
      );
      await bridge.sendRequest(
        JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }),
      );
      assert.equal(
        refreshCalls,
        1,
        'adopted sibling process rotated token without burning refresh token',
      );
      assert.equal(outputs.at(-1).result?.id, 9);

      // 4. Separate refreshPromise vs authPromise: forceRefresh never piggybacks on in-flight non-forced authPromise.
      bridge.cachedAuth = null;
      let releaseSlowRead;
      const slowGate = new Promise((r) => {
        releaseSlowRead = r;
      });
      // Temporarily delay initial non-forced read via custom ensureToken interleaving:
      validAccessToken = 'lbj_fresh_gen4';
      validRefreshTokens.add('lbr_sibling_3');
      writeTokenStore(
        {
          [mcpUrl]: {
            mcpUrl,
            resource: mcpUrl,
            clientId: 'lbc_concurrent',
            tokenEndpoint,
            accessToken: 'lbj_expired_soon',
            refreshToken: 'lbr_sibling_3',
            scope: 'learn:read',
            expiresAt: Date.now() - 1_000, // expired so non-forced resolveAccessToken hits network
          },
        },
        tmpDir,
      );
      let firstRefreshDelayed = false;
      const origFetch = bridge.fetchImpl;
      bridge.fetchImpl = async (url, init = {}) => {
        if (String(url) === tokenEndpoint && !firstRefreshDelayed) {
          firstRefreshDelayed = true;
          await slowGate;
        }
        return origFetch(url, init);
      };
      const nonForcedPromise = bridge.ensureToken({ forceRefresh: false });
      // Update disk with fresh token rotated externally while nonForcedPromise is blocked
      writeTokenStore(
        {
          [mcpUrl]: {
            mcpUrl,
            resource: mcpUrl,
            clientId: 'lbc_concurrent',
            tokenEndpoint,
            accessToken: 'lbj_fresh_gen4',
            refreshToken: 'lbr_gen4',
            scope: 'learn:read',
            expiresAt: Date.now() + 60_000,
          },
        },
        tmpDir,
      );
      const forcedToken = await bridge.ensureToken({
        forceRefresh: true,
        failedToken: 'lbj_expired_soon',
      });
      assert.equal(forcedToken, 'lbj_fresh_gen4');
      releaseSlowRead();
      await nonForcedPromise;
      assert.equal(
        bridge.cachedAuth.token,
        'lbj_fresh_gen4',
        'older authPromise did not clobber cachedAuth',
      );

      // 5. Hung fetch times out cleanly with JSON-RPC error instead of stalling forever.
      const timeoutOutputs = [];
      const hungBridge = new StdioHttpBridge({
        mcpUrl,
        token: 'pat_1',
        timeoutMs: 35,
        onOutput: (line) => timeoutOutputs.push(JSON.parse(line)),
        logger: () => {},
        fetchImpl: () => new Promise(() => {}),
      });
      await hungBridge.sendRequest(
        JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' }),
      );
      assert.equal(timeoutOutputs.length, 1);
      assert.equal(timeoutOutputs[0].id, 99);
      assert.match(timeoutOutputs[0].error.message, /timed out/i);

      // 6. Doctor respects timeoutMs on hung endpoints.
      const hungDoctor = await runDoctor({
        mcpUrl,
        token: 'pat_1',
        timeoutMs: 30,
        fetchImpl: () => new Promise(() => {}),
      });
      assert.equal(hungDoctor.ok, false);
      assert.ok(hungDoctor.checks.every((c) => !c.ok));
    } finally {
      fs.readFileSync = origReadFileSync;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('waits for an in-flight non-forced refresh before spending a single-use refresh_token again', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-double-refresh-'));
    const mcpUrl = 'https://linearbits.com/api/mcp';
    const tokenEndpoint = 'https://linearbits.com/api/oauth/token';
    writeTokenStore(
      {
        [mcpUrl]: {
          mcpUrl,
          resource: mcpUrl,
          clientId: 'lbc_single',
          tokenEndpoint,
          accessToken: 'lbj_expired_0',
          refreshToken: 'lbr_single_1',
          scope: 'learn:read',
          expiresAt: Date.now() - 1_000,
        },
      },
      tmpDir,
    );
    let refreshCalls = 0;
    const validRefresh = new Set(['lbr_single_1']);
    try {
      const bridge = new StdioHttpBridge({
        mcpUrl,
        configDir: tmpDir,
        interactive: false,
        logger: () => {},
        fetchImpl: async (url, init = {}) => {
          assert.equal(String(url), tokenEndpoint);
          refreshCalls += 1;
          const rt = new URLSearchParams(init.body).get('refresh_token');
          await new Promise((r) => setTimeout(r, 30));
          if (!validRefresh.has(rt)) {
            return Response.json({ error: 'invalid_grant' }, { status: 400 });
          }
          validRefresh.delete(rt);
          validRefresh.add('lbr_single_2');
          return Response.json({
            access_token: 'lbj_rotated_2',
            refresh_token: 'lbr_single_2',
            expires_in: 3600,
          });
        },
      });
      const [t1, t2] = await Promise.all([
        bridge.ensureToken({ forceRefresh: false }),
        bridge.ensureToken({ forceRefresh: true, failedToken: 'lbj_old_401' }),
      ]);
      assert.equal(refreshCalls, 1, 'must not double-spend single-use refresh_token');
      assert.equal(t1, 'lbj_rotated_2');
      assert.equal(t2, 'lbj_rotated_2');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('captures and forwards Mcp-Session-Id, handles batch initialize, and drops non-object JSON replies', async () => {
    const seen = [];
    const outputs = [];
    const logs = [];
    const bridge = new StdioHttpBridge({
      mcpUrl: 'https://linearbits.com/api/mcp',
      token: 'pat',
      timeoutMs: 200,
      onOutput: (line) => outputs.push(JSON.parse(line)),
      logger: (msg) => logs.push(msg),
      fetchImpl: async (_url, init) => {
        seen.push(init.headers);
        const body = JSON.parse(init.body);
        if (Array.isArray(body)) {
          return new Response(
            JSON.stringify([
              {
                jsonrpc: '2.0',
                id: 1,
                result: { protocolVersion: '2025-11-25', serverInfo: { name: 'lb', version: '1' } },
              },
            ]),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-abc' },
            },
          );
        }
        if (body.id === 2) {
          return Response.json({ jsonrpc: '2.0', id: 2, result: { ok: true } });
        }
        if (body.id === 3) {
          return new Response('null', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { protocolVersion: '2025-06-18', serverInfo: { name: 'lb', version: '1' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    await bridge.sendRequest(
      JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }]),
    );
    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'initialize' }));
    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }));

    assert.equal(seen[0]['Mcp-Session-Id'], undefined);
    assert.equal(seen[1]['Mcp-Session-Id'], 'sess-abc');
    assert.equal(seen[1]['MCP-Protocol-Version'], '2025-11-25');
    assert.equal(seen[3]['Mcp-Session-Id'], undefined, 're-initialize must not send stale session');
    assert.equal(
      seen[4]['Mcp-Session-Id'],
      undefined,
      'session resets when new initialize omits it',
    );
    assert.equal(seen[4]['MCP-Protocol-Version'], '2025-06-18');
    assert.equal(outputs.find((o) => o.id === 3)?.error?.code, -32000);
    assert.ok(logs.some((l) => l.includes('not a JSON object or array')));
  });

  it('clears stale Mcp-Session-Id on 404 and sends DELETE on close', async () => {
    const calls = [];
    const bridge = new StdioHttpBridge({
      mcpUrl: 'https://linearbits.com/api/mcp',
      token: 'pat',
      onOutput: () => {},
      logger: () => {},
      fetchImpl: async (_url, init) => {
        calls.push({ method: init.method, headers: init.headers });
        if (init.method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        const rpc = JSON.parse(init.body);
        if (rpc.method === 'initialize') {
          return Response.json(
            {
              jsonrpc: '2.0',
              id: rpc.id,
              result: { protocolVersion: '2025-11-25', serverInfo: { name: 'lb', version: '1' } },
            },
            { headers: { 'Mcp-Session-Id': 'sess-live' } },
          );
        }
        if (rpc.id === 2) {
          return new Response(JSON.stringify({ error: 'session expired' }), { status: 404 });
        }
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { ok: true } });
      },
    });

    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }));
    assert.equal(bridge.sessionId, 'sess-live');
    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    assert.equal(bridge.sessionId, '', '404 must clear stale sessionId');

    await bridge.sendRequest(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize' }));
    assert.equal(bridge.sessionId, 'sess-live');
    const closed = await bridge.close();
    assert.equal(closed, true);
    assert.equal(bridge.sessionId, '');
    const del = calls.find((c) => c.method === 'DELETE');
    assert.ok(del, 'close() must send DELETE for active Mcp-Session-Id');
    assert.equal(del.headers['Mcp-Session-Id'], 'sess-live');
    assert.equal(del.headers.Authorization, 'Bearer pat');
  });
});

function bridgeReturning(makeResponse, options = {}) {
  const lines = [];
  const bridge = new StdioHttpBridge({
    mcpUrl: 'https://linearbits.com/api/mcp',
    token: 'pat',
    timeoutMs: 200,
    fetchImpl: async () => makeResponse(),
    onOutput: (line) => lines.push(line),
    logger: () => {},
    ...options,
  });
  return { bridge, lines };
}

const SSE = { headers: { 'Content-Type': 'text/event-stream' } };
const REQUEST = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' });

describe('every stdio request gets exactly one reply', () => {
  it('reports an error when the server ends without answering', async () => {
    for (const makeResponse of [
      () => new Response(': ping\n\n', SSE),
      () => new Response(null, { status: 202 }),
      () => new Response('', { status: 200 }),
    ]) {
      const { bridge, lines } = bridgeReturning(makeResponse);
      await bridge.sendRequest(REQUEST);
      assert.equal(lines.length, 1);
      const reply = JSON.parse(lines[0]);
      assert.equal(reply.id, 7);
      assert.equal(reply.error.code, -32000);
    }
  });

  it('stops at the answer when the server holds the stream open', async () => {
    const { bridge, lines } = bridgeReturning(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('data: {"jsonrpc":"2.0","id":7,"result":{}}\n\n'));
            },
          }),
          SSE,
        ),
    );
    await bridge.sendRequest(REQUEST);
    assert.deepEqual(lines.map(JSON.parse), [{ jsonrpc: '2.0', id: 7, result: {} }]);
  });

  it('delivers a CR-terminated response while the stream is still open', async () => {
    const { bridge, lines } = bridgeReturning(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('data: {"jsonrpc":"2.0","id":7,"result":{}}\r\r'),
              );
            },
          }),
          SSE,
        ),
    );
    await bridge.sendRequest(REQUEST);
    assert.deepEqual(lines.map(JSON.parse), [{ jsonrpc: '2.0', id: 7, result: {} }]);
  });

  it('stays silent for notifications and for client responses', async () => {
    const { bridge, lines } = bridgeReturning(() => new Response(null, { status: 202 }));
    await bridge.sendRequest('{"jsonrpc":"2.0","method":"notifications/initialized"}');
    await bridge.sendRequest('{"jsonrpc":"2.0","id":3,"result":{}}');
    assert.deepEqual(lines, []);
  });

  it('answers each request of a batch', async () => {
    const { bridge, lines } = bridgeReturning(() =>
      Response.json([{ jsonrpc: '2.0', id: 1, result: {} }]),
    );
    await bridge.sendRequest(
      '[{"jsonrpc":"2.0","id":1,"method":"a"},{"jsonrpc":"2.0","id":2,"method":"b"}]',
    );
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[1]).id, 2);
  });
});

describe('server errors reach the user', () => {
  const ask = async (makeResponse, options) => {
    const { bridge, lines } = bridgeReturning(makeResponse, options);
    await bridge.sendRequest(REQUEST);
    return JSON.parse(lines[0]);
  };

  it('keeps the code and data of a JSON-RPC error sent with a failed status', async () => {
    const error = { code: -32602, message: 'Unknown tool', data: { tool: 'x' } };
    for (const id of [7, null]) {
      const reply = await ask(() => Response.json({ jsonrpc: '2.0', id, error }, { status: 400 }));
      assert.deepEqual(reply, { jsonrpc: '2.0', id: 7, error });
    }
  });

  it('says what to do about a refused token, a rate limit and a proxy page', async () => {
    const refused = await ask(() =>
      Response.json({ error: 'the token is expired or revoked' }, { status: 401 }),
    );
    assert.match(refused.error.message, /^the token is expired or revoked\. Check the token in/);
    const limited = await ask(() =>
      Response.json(
        { error: 'too many requests' },
        { status: 429, headers: { 'Retry-After': '12' } },
      ),
    );
    assert.equal(limited.error.message, 'too many requests. Try again in 12 seconds.');
    const page = await ask(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    assert.equal(page.error.message, 'LinearBits MCP HTTP 502');
  });

  it('logs a refused notification', async () => {
    const logs = [];
    const { bridge, lines } = bridgeReturning(() => new Response('no', { status: 400 }), {
      logger: (msg) => logs.push(msg),
    });
    await bridge.sendRequest('{"jsonrpc":"2.0","method":"notifications/initialized"}');
    assert.deepEqual(lines, []);
    assert.match(logs[0], /refused a notification: LinearBits MCP HTTP 400: no/);
  });

  it('explains a network failure when no timeout is set', async () => {
    const reply = await ask(
      () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED', message: 'x' } });
      },
      { timeoutMs: 0 },
    );
    assert.equal(
      reply.error.message,
      'Could not reach linearbits.com: connection refused (ECONNREFUSED)',
    );
  });
});

describe('settings from the environment', () => {
  it('ignores unusable timeouts and caps ones Node cannot hold', () => {
    const of = (value) => timeoutFromEnv({ LINEARBITS_MCP_TIMEOUT_MS: value }, 30_000);
    for (const value of [undefined, '', 'soon', '0', '-5']) assert.equal(of(value), 30_000);
    assert.equal(of('5000'), 5000);
    assert.equal(of('9999999999'), 2_147_483_647);
  });

  it('treats an unfilled desktop setting as not set', () => {
    const bridge = new StdioHttpBridge({
      mcpUrl: '${user_config.mcp_url}',
      env: { LINEARBITS_MCP_TOKEN: '${user_config.personal_access_token}' },
      configDir: '/nowhere',
    });
    assert.equal(bridge.staticToken, '');
    assert.equal(bridge.mcpUrl, 'https://linearbits.com/api/mcp');
  });

  it('warns before a token crosses the network unencrypted', async () => {
    for (const [mcpUrl, warned] of [
      ['http://lb.example/api/mcp', true],
      ['http://localhost:8080/api/mcp', false],
    ]) {
      const logs = [];
      const { bridge } = bridgeReturning(() => null, { mcpUrl, logger: (msg) => logs.push(msg) });
      const input = new PassThrough();
      input.end();
      await bridge.start(input);
      assert.equal(
        logs.some((msg) => msg.includes('not encrypted')),
        warned,
      );
    }
  });
});

describe('stdio framing', () => {
  it('bounds a single input burst, keeps dispatch concurrent and drains before closing', async () => {
    const { bridge } = bridgeReturning(() => Response.json({}));
    const input = new PassThrough();
    const completed = new Set();
    let active = 0;
    let peak = 0;
    let closedAt;
    bridge.sendRequest = async (line) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      completed.add(JSON.parse(line).id);
      active--;
    };
    bridge.close = async () => { closedAt = completed.size; };
    const done = bridge.start(input);
    input.end(Array.from({ length: 1024 }, (_, id) => JSON.stringify({ id })).join('\n'));
    await done;
    assert.equal(peak, 32);
    assert.equal(closedAt, 1024);
    assert.equal(active, 0);
  });

  it('rejects malformed input without stopping the bridge', async () => {
    const { bridge, lines } = bridgeReturning(() =>
      Response.json({ jsonrpc: '2.0', id: 7, result: {} }),
    );
    const input = new PassThrough();
    const done = bridge.start(input);
    input.end(`{oops\nnull\n[]\n${REQUEST}\n`);
    await done;
    const codes = lines.map((l) => JSON.parse(l).error?.code);
    assert.deepEqual(codes, [-32700, -32600, -32600, undefined]);
  });

  it('handles 2026-07-28 completion/complete and non-ASCII base64 Mcp-Name headers and non-ok SSE error bodies', async () => {
    const seenHeaders = [];
    const outputs = [];
    const bridge = new StdioHttpBridge({
      mcpUrl: 'https://linearbits.com/api/mcp',
      token: 'pat',
      timeoutMs: 200,
      onOutput: (line) => outputs.push(JSON.parse(line)),
      logger: () => {},
      fetchImpl: async (_url, init) => {
        seenHeaders.push(init.headers);
        const req = JSON.parse(init.body);
        if (req.id === 3) {
          return new Response(JSON.stringify({ error: 'bad request' }), {
            status: 400,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        return Response.json({ jsonrpc: '2.0', id: req.id, result: { ok: true } });
      },
    });
    bridge.protocolVersion = '2026-07-28';

    await bridge.sendRequest(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'completion/complete',
        params: {
          ref: { type: 'ref/prompt', name: 'continue_learning' },
          argument: { name: 'courseId', value: '' },
        },
      }),
    );
    await bridge.sendRequest(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: 'linearbits://learn/course/café' },
      }),
    );
    await bridge.sendRequest(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'x' } }),
    );

    assert.equal(seenHeaders[0]['Mcp-Method'], 'completion/complete');
    assert.equal(seenHeaders[0]['Mcp-Name'], 'continue_learning');
    assert.equal(
      seenHeaders[1]['Mcp-Name'],
      `=?base64?${Buffer.from('linearbits://learn/course/café', 'utf8').toString('base64')}?=`,
    );
    assert.equal(outputs[2].error.code, -32000);
    assert.equal(outputs[2].error.message, 'bad request');
  });

  it('writes a pretty-printed body as one line', async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 7, result: { a: 1 } }, null, 2);
    const { bridge, lines } = bridgeReturning(
      () => new Response(body, { headers: { 'Content-Type': 'application/json' } }),
    );
    await bridge.sendRequest(REQUEST);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes('\n'));
  });
});

describe('doctor', () => {
  it('verifies CORS preflight, issuer consistency, paginated tools/list, and skips tools/list after failed initialize', async () => {
    let toolListCalls = 0;
    const report = await runDoctor({
      mcpUrl: 'https://example.test/api/mcp',
      token: 'pat_ok',
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (init.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'Access-Control-Allow-Origin': init.headers?.Origin || '*',
              'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            },
          });
        }
        if (u.includes('oauth-protected-resource')) {
          return Response.json({
            resource: 'https://example.test/api/mcp',
            authorization_servers: ['https://example.test'],
            scopes_supported: ['learn:read'],
          });
        }
        if (u.includes('oauth-authorization-server') || u.includes('openid-configuration')) {
          return Response.json({
            issuer: 'https://example.test',
            authorization_endpoint: 'https://example.test/connect',
            registration_endpoint: 'https://example.test/api/oauth/register',
            code_challenge_methods_supported: ['S256'],
            client_id_metadata_document_supported: true,
          });
        }
        if (u.endsWith('/server-card.json')) {
          return Response.json({
            name: 'com.linearbits/linearbits',
            version: '2.3.0',
            tools: [
              { name: 'search', annotations: { readOnlyHint: true } },
              { name: 'fetch', annotations: { readOnlyHint: true } },
            ],
            resources: [{ uri: 'r://1' }],
            prompts: [{ name: 'p1' }],
          });
        }
        if (!init.headers?.Authorization) {
          return new Response('', {
            status: 401,
            headers: {
              'WWW-Authenticate':
                'Bearer resource_metadata="https://example.test/.well-known/oauth-protected-resource/api/mcp"',
            },
          });
        }
        const rpc = JSON.parse(init.body);
        if (rpc.method === 'initialize') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-11-25',
              capabilities: { tools: {}, resources: {}, prompts: {} },
              serverInfo: { name: 'linearbits', version: '2.3.0' },
            },
          });
        }
        if (rpc.method === 'resources/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { resources: [{ uri: 'r://1' }] },
          });
        }
        if (rpc.method === 'prompts/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { prompts: [{ name: 'p1' }] },
          });
        }
        toolListCalls += 1;
        if (!rpc.params?.cursor) {
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { tools: [{ name: 'tool_a' }], nextCursor: 'page2' },
          });
        }
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { tools: [{ name: 'tool_b' }] },
        });
      },
    });
    assert.equal(report.ok, true, JSON.stringify(report, null, 2));
    assert.equal(toolListCalls, 2);
    assert.match(
      report.checks.find((c) => c.name === 'Authenticated tools/list').summary,
      /^2 tool\(s\) available/,
    );
    assert.match(
      report.checks.find((c) => c.name === 'Authenticated resources/list').summary,
      /^1 resources available/,
    );
    assert.match(
      report.checks.find((c) => c.name === 'Authenticated prompts/list').summary,
      /^1 prompts available/,
    );
    assert.equal(report.checks.find((c) => c.name === 'ChatGPT & LLM Plugin Readiness').ok, true);
    assert.match(report.checks.find((c) => c.name === 'MCP Server Card').summary, /1 prompts/);

    let failedListCalls = 0;
    const badAuthReport = await runDoctor({
      mcpUrl: 'https://example.test/api/mcp',
      token: 'pat_bad',
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (init.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            },
          });
        }
        if (u.includes('oauth-protected-resource')) {
          return Response.json({
            resource: 'https://example.test/api/mcp',
            authorization_servers: ['https://wrong.example'],
            scopes_supported: ['learn:read'],
          });
        }
        if (u.includes('oauth-authorization-server') || u.includes('openid-configuration')) {
          return Response.json({
            issuer: 'https://example.test',
            authorization_endpoint: 'https://example.test/connect',
          });
        }
        if (u.endsWith('/server-card.json')) {
          return Response.json({
            name: 'com.linearbits/linearbits',
            version: '2.2.0',
            tools: [],
            resources: [{ uri: 'r://dup' }, { uri: 'r://dup' }],
            prompts: [],
          });
        }
        if (!init.headers?.Authorization) {
          return new Response('', {
            status: 401,
            headers: {
              'WWW-Authenticate':
                'Bearer resource_metadata="https://example.test/.well-known/oauth-protected-resource/api/mcp"',
            },
          });
        }
        const rpc = JSON.parse(init.body);
        if (rpc.method === 'tools/list') failedListCalls += 1;
        return new Response('', { status: 401 });
      },
    });
    assert.equal(failedListCalls, 0);
    assert.equal(badAuthReport.checks.find((c) => c.name === 'OAuth Protected Resource').ok, false);
    assert.match(
      badAuthReport.checks.find((c) => c.name === 'OAuth Protected Resource').summary,
      /issuer mismatch/,
    );
    assert.match(
      badAuthReport.checks.find((c) => c.name === 'MCP Server Card').summary,
      /duplicate resource\(s\): r:\/\/dup/,
    );
    assert.match(
      badAuthReport.checks.find((c) => c.name === 'Authenticated initialize').summary,
      /HTTP 401/,
    );
  });

  it('reports a failed refresh as a check and keeps the others', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-doctor-'));
    try {
      writeTokenStore(
        {
          'https://linearbits.com/api/mcp': {
            clientId: 'c',
            tokenEndpoint: 'https://linearbits.com/token',
            accessToken: 'old',
            refreshToken: 'r',
            expiresAt: 1,
          },
        },
        configDir,
      );
      const report = await runDoctor({
        mcpUrl: 'https://linearbits.com/api/mcp',
        env: {},
        configDir,
        fetchImpl: async () => new Response('down', { status: 503 }),
      });
      const local = report.checks.find((c) => c.name === 'Local Credentials');
      assert.equal(local.ok, false);
      assert.match(local.summary, /HTTP 503/);
      assert.ok(report.checks.length > 1);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('names the HTTP status of a failed check instead of printing OK or page markup', async () => {
    const report = await runDoctor({
      mcpUrl: 'https://example.test/api/mcp',
      token: 'pat_1',
      env: {},
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (u.endsWith('/openid-configuration')) {
          return Response.json({ error: 'not found' }, { status: 404 });
        }
        if (u.endsWith('/server-card.json')) return new Response('<!doctype html><title>x</title>');
        if (!init.headers?.Authorization) return new Response('', { status: 404 });
        const rpc = JSON.parse(init.body);
        return rpc.method === 'initialize'
          ? Response.json({ result: { serverInfo: { name: 'lb', version: '1' } } })
          : new Response('', { status: 500 });
      },
    });
    const summary = (name) => report.checks.find((c) => c.name === name).summary;
    assert.equal(summary('OpenID Discovery Alias'), 'HTTP 404');
    assert.equal(summary('MCP Server Card'), 'HTTP 200, but the answer is not JSON');
    assert.equal(summary('Authenticated tools/list'), 'The tool list could not be read (HTTP 500)');
    assert.equal(report.ok, false);
  });

  it('matches Access-Control-Allow-Headers entries strictly instead of substrings', async () => {
    const report = await runDoctor({
      mcpUrl: 'https://example.test/api/mcp',
      env: {},
      fetchImpl: async (url, init = {}) => {
        if (init.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'Access-Control-Allow-Origin': 'https://claude.ai',
              'Access-Control-Allow-Headers': 'X-Authorization-Hint, Content-Type',
            },
          });
        }
        return new Response('', { status: 404 });
      },
    });
    assert.equal(report.checks.find((c) => c.name === 'CORS Preflight').ok, false);
  });

  it('surfaces RFC 7807 Problem detail and title from failed responses', async () => {
    const problemBody = JSON.stringify({
      type: 'https://linearbits.com/problems/rate-limit',
      title: 'Too Many Requests',
      status: 429,
      detail: 'Rate limit exceeded for token.',
      code: 'rate_limit',
      request_id: 'req-123',
    });
    const report = await runDoctor({
      mcpUrl: 'https://example.test/api/mcp',
      token: 'pat_1',
      env: {},
      fetchImpl: async (url, init = {}) => {
        if (!init.headers?.Authorization) return new Response('', { status: 404 });
        return new Response(problemBody, {
          status: 429,
          headers: { 'Content-Type': 'application/problem+json' },
        });
      },
    });
    const initCheck = report.checks.find((c) => c.name === 'Authenticated initialize');
    assert.equal(initCheck.ok, false);
    assert.equal(initCheck.summary, 'HTTP 429: Rate limit exceeded for token.');
  });

  it('sends Accept for JSON+SSE, parses SSE replies, forwards Mcp-Session-Id, and fails on pagination loops', async () => {
    const seen = [];
    const report = await runDoctor({
      mcpUrl: 'https://example.test/',
      token: 'pat_ok',
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (init.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'Access-Control-Allow-Origin': 'https://claude.ai',
              'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            },
          });
        }
        if (u === 'https://example.test/.well-known/oauth-protected-resource') {
          return Response.json({
            resource: 'https://example.test',
            authorization_servers: ['https://example.test'],
          });
        }
        if (u.includes('oauth-authorization-server') || u.includes('openid-configuration')) {
          return Response.json({
            issuer: 'https://example.test',
            authorization_endpoint: 'https://example.test/connect',
          });
        }
        if (u.endsWith('/server-card.json')) {
          return Response.json({ name: 'com.linearbits/linearbits', version: '2.2.0', tools: [] });
        }
        if (!init.headers?.Authorization) {
          return new Response('', {
            status: 401,
            headers: {
              'WWW-Authenticate':
                'Bearer resource_metadata="https://example.test/.well-known/oauth-protected-resource"',
            },
          });
        }
        seen.push(init.headers);
        assert.match(init.headers.Accept, /application\/json/);
        assert.match(init.headers.Accept, /text\/event-stream/);
        const rpc = JSON.parse(init.body);
        if (rpc.method === 'initialize') {
          return new Response(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                protocolVersion: '2025-11-25',
                serverInfo: { name: 'linearbits', version: '2.2.0' },
              },
            })}\n\n`,
            {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'doc-sess-1' },
            },
          );
        }
        assert.equal(init.headers['Mcp-Session-Id'], 'doc-sess-1');
        return new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { tools: [{ name: `t_${rpc.id}` }], nextCursor: 'loop' },
          })}\n\n`,
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        );
      },
    });
    assert.equal(seen.length, 3);
    assert.equal(report.checks.find((c) => c.name === 'OAuth Protected Resource').ok, true);
    assert.equal(report.checks.find((c) => c.name === 'Authenticated initialize').ok, true);
    const toolsCheck = report.checks.find((c) => c.name === 'Authenticated tools/list');
    assert.equal(toolsCheck.ok, false);
    assert.match(toolsCheck.summary, /repeated pagination cursor/);
  });

  it('canonicalizes MCP URLs and redacts LinearBits MCP tokens and OAuth query secrets', () => {
    assert.equal(
      normalizeMcpUrl('https://LinearBits.COM:443/api/mcp/'),
      'https://linearbits.com/api/mcp',
    );
    assert.equal(normalizeMcpUrl('https://linearbits.com/'), 'https://linearbits.com');
    assert.equal(
      normalizeMcpUrl('https://linearbits.com/api/mcp/?x=1'),
      'https://linearbits.com/api/mcp?x=1',
    );
    assert.throws(() => normalizeMcpUrl('https://linearbits.com/api/mcp#'), /must not contain "#"/);

    const redacted = redactLogText(
      'pat=lb_pat_secret123 acc=lbj_abc ref=lbr_xyz code=lbo_123 https://x.test/cb?code=c1&refresh_token=r2&client_secret=s3',
    );
    for (const secret of [
      'lb_pat_secret123',
      'lbj_abc',
      'lbr_xyz',
      'lbo_123',
      '=c1',
      '=r2',
      '=s3',
    ]) {
      assert.ok(!redacted.includes(secret), `leaked ${secret} in ${redacted}`);
    }
  });
});

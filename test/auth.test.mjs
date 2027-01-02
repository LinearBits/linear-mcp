import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  clearStoredAuth,
  createPkcePair,
  discoverOAuthMetadata,
  getStoredAuth,
  loginWithOAuth,
  openerCommand,
  refreshAccessToken,
  resolveAccessToken,
  revokeStoredAuth,
  tokenStorePath,
  writeTokenStore,
} from '../src/auth.js';

describe('OAuth 2.1 PKCE + DCR client flow', () => {
  it('completes discovery, DCR, browser loopback callback, token exchange, and refresh rotation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-auth-'));
    const issuedCodes = new Map();
    const refreshTokens = new Map();

    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const origin = `http://${req.headers.host}`;
      if (u.pathname === '/.well-known/oauth-protected-resource/api/mcp') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            resource: `${origin}/api/mcp`,
            authorization_servers: [origin],
            scopes_supported: ['learn:read', 'workspace:read'],
          }),
        );
        return;
      }
      if (u.pathname === '/.well-known/oauth-authorization-server') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            issuer: origin,
            authorization_endpoint: `${origin}/connect`,
            token_endpoint: `${origin}/api/oauth/token`,
            registration_endpoint: `${origin}/api/oauth/register`,
          }),
        );
        return;
      }
      if (u.pathname === '/api/oauth/register' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const parsed = JSON.parse(body);
        assert.deepEqual(parsed.grant_types, ['authorization_code', 'refresh_token']);
        assert.deepEqual(parsed.response_types, ['code']);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            client_id: 'lbc_test_1',
            client_name: parsed.client_name,
            redirect_uris: parsed.redirect_uris,
            token_endpoint_auth_method: 'none',
          }),
        );
        return;
      }
      if (u.pathname === '/api/oauth/token' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const form = new URLSearchParams(body);
        const grantType = form.get('grant_type');
        if (grantType === 'authorization_code') {
          const rec = issuedCodes.get(form.get('code'));
          assert.ok(rec, 'expected valid code');
          const expected = crypto
            .createHash('sha256')
            .update(form.get('code_verifier'))
            .digest('base64url');
          assert.equal(expected, rec.challenge);
          refreshTokens.set('lbr_1', { scope: rec.scope });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'lbj_access_1',
              refresh_token: 'lbr_1',
              expires_in: 3600,
              scope: rec.scope,
            }),
          );
          return;
        }
        if (grantType === 'refresh_token') {
          const rec = refreshTokens.get(form.get('refresh_token'));
          assert.ok(rec, 'expected valid refresh token');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'lbj_access_2',
              refresh_token: 'lbr_2',
              expires_in: 3600,
              scope: rec.scope,
            }),
          );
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
      const { verifier, challenge } = createPkcePair();
      assert.ok(verifier.length >= 43 && challenge.length >= 43);

      let callbackHeaders = null;
      const record = await loginWithOAuth({
        mcpUrl,
        scopes: 'learn:read workspace:read',
        configDir: tmpDir,
        logger: () => {},
        openUrl: (authUrl) => {
          const parsed = new URL(authUrl);
          const redirectUri = parsed.searchParams.get('redirect_uri');
          const state = parsed.searchParams.get('state');
          const codeChallenge = parsed.searchParams.get('code_challenge');
          const scope = parsed.searchParams.get('scope');
          const code = 'lbo_code_1';
          issuedCodes.set(code, { challenge: codeChallenge, scope });
          const cb = new URL(redirectUri);
          cb.searchParams.set('code', code);
          cb.searchParams.set('state', state);
          void fetch(cb.toString()).then((r) => {
            callbackHeaders = r.headers;
          });
        },
      });

      assert.equal(callbackHeaders?.get('cache-control'), 'no-store');
      assert.equal(callbackHeaders?.get('x-content-type-options'), 'nosniff');
      assert.equal(callbackHeaders?.get('referrer-policy'), 'no-referrer');

      assert.equal(record.accessToken, 'lbj_access_1');
      assert.equal(record.refreshToken, 'lbr_1');
      assert.equal(record.clientId, 'lbc_test_1');

      const stored = getStoredAuth(mcpUrl, tmpDir);
      assert.equal(stored.accessToken, 'lbj_access_1');

      const refreshed = await refreshAccessToken({ mcpUrl, record: stored, configDir: tmpDir });
      assert.equal(refreshed.accessToken, 'lbj_access_2');
      assert.equal(refreshed.refreshToken, 'lbr_2');

      assert.equal(clearStoredAuth(mcpUrl, tmpDir), true);
      assert.equal(getStoredAuth(mcpUrl, tmpDir), null);
    } finally {
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('guards against invalid expires_in, non-string authorization_servers, and changed tokenEndpoint', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-auth-guards-'));
    const mcpUrl = 'https://linearbits.com/api/mcp';
    try {
      const meta = await discoverOAuthMetadata(mcpUrl, async (url) => {
        const u = String(url);
        if (u.includes('oauth-protected-resource')) {
          return Response.json({ resource: mcpUrl, authorization_servers: [123] });
        }
        return Response.json({
          authorization_endpoint: 'https://linearbits.com/connect',
          token_endpoint: 'https://linearbits.com/token',
        });
      });
      assert.equal(meta.authServer.token_endpoint, 'https://linearbits.com/token');

      const refreshed = await refreshAccessToken({
        mcpUrl,
        record: {
          clientId: 'c1',
          refreshToken: 'r1',
          tokenEndpoint: 'https://linearbits.com/token',
        },
        configDir: tmpDir,
        fetchImpl: async () => Response.json({ access_token: 'a1', expires_in: -50 }),
      });
      assert.ok(refreshed.expiresAt > Date.now() + 3_000_000);

      writeTokenStore(
        {
          [mcpUrl]: {
            clientId: 'stale_client',
            tokenEndpoint: 'https://old.example/token',
            accessToken: 'old_tok',
          },
        },
        tmpDir,
      );
      let registered = 0;
      const loginRecord = await loginWithOAuth({
        mcpUrl,
        configDir: tmpDir,
        logger: () => {},
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('oauth-protected-resource')) return new Response('', { status: 404 });
          if (u.includes('/.well-known/')) {
            return Response.json({
              authorization_endpoint: 'https://linearbits.com/connect',
              token_endpoint: 'https://new.example/token',
              registration_endpoint: 'https://new.example/register',
            });
          }
          if (u.endsWith('/register')) {
            registered += 1;
            return Response.json({ client_id: 'new_client' });
          }
          return Response.json({ access_token: 'new_tok', expires_in: 'not-a-number' });
        },
        openUrl: (target) => {
          const authorize = new URL(target);
          assert.equal(authorize.searchParams.get('client_id'), 'new_client');
          const cb = new URL(authorize.searchParams.get('redirect_uri'));
          cb.searchParams.set('state', authorize.searchParams.get('state'));
          cb.searchParams.set('code', 'ok');
          void fetch(cb);
        },
      });
      assert.equal(registered, 1);
      assert.equal(loginRecord.clientId, 'new_client');
      assert.ok(loginRecord.expiresAt > Date.now() + 3_000_000);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('registers again when the server no longer knows the stored client', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-auth-client-'));
    const mcpUrl = 'https://linearbits.com/api/mcp';
    const tokenEndpoint = 'https://linearbits.com/token';
    const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
    const stored = { clientId: 'kept', tokenEndpoint, accessToken: 'a', refreshToken: 'r' };
    const signIn = async () => {
      const record = await loginWithOAuth({
        mcpUrl,
        configDir: tmpDir,
        logger: () => {},
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('/.well-known/')) {
            return Response.json({
              authorization_endpoint: 'https://linearbits.com/connect',
              token_endpoint: tokenEndpoint,
              registration_endpoint: 'https://linearbits.com/register',
            });
          }
          if (u.endsWith('/register')) return Response.json({ client_id: 'registered' });
          return Response.json({ access_token: 'new' });
        },
        openUrl: (target) => {
          const authorize = new URL(target);
          const cb = new URL(authorize.searchParams.get('redirect_uri'));
          cb.searchParams.set('state', authorize.searchParams.get('state'));
          cb.searchParams.set('code', 'ok');
          void fetch(cb);
        },
      });
      return record.clientId;
    };
    try {
      writeTokenStore({ [mcpUrl]: { ...stored, updatedAt: daysAgo(2) } }, tmpDir);
      assert.equal(await signIn(), 'kept');

      writeTokenStore({ [mcpUrl]: { ...stored, updatedAt: daysAgo(40) } }, tmpDir);
      assert.equal(await signIn(), 'registered');

      const recent = { ...stored, updatedAt: daysAgo(2) };
      writeTokenStore({ [mcpUrl]: recent }, tmpDir);
      const refreshed = await refreshAccessToken({
        mcpUrl,
        record: recent,
        configDir: tmpDir,
        fetchImpl: async () => Response.json({ error: 'invalid_client' }, { status: 401 }),
      });
      assert.equal(refreshed, null);
      assert.equal(await signIn(), 'registered');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes AbortSignal.timeout to OAuth metadata/token fetches and proactively refreshes within expirySkewMs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-auth-timeout-'));
    const mcpUrl = 'https://linearbits.com/api/mcp';
    try {
      const seenSignals = [];
      await assert.rejects(
        () =>
          discoverOAuthMetadata(
            mcpUrl,
            (_url, init = {}) => {
              seenSignals.push(init.signal);
              return new Promise(() => {});
            },
            { timeoutMs: 30 },
          ),
        /timeout|aborted/i,
      );
      assert.equal(seenSignals.length, 1);
      assert.ok(seenSignals[0] instanceof AbortSignal);

      await assert.rejects(
        () =>
          refreshAccessToken({
            mcpUrl,
            record: {
              refreshToken: 'lbr_1',
              clientId: 'lbc_1',
              tokenEndpoint: 'https://linearbits.com/api/oauth/token',
            },
            configDir: tmpDir,
            timeoutMs: 30,
            fetchImpl: () => new Promise(() => {}),
          }),
        /timeout|aborted/i,
      );

      // Token expiring within expirySkewMs triggers proactive refresh in resolveAccessToken.
      writeTokenStore(
        {
          [mcpUrl]: {
            mcpUrl,
            resource: mcpUrl,
            clientId: 'lbc_skew',
            tokenEndpoint: 'https://linearbits.com/api/oauth/token',
            accessToken: 'lbj_nearly_expired',
            refreshToken: 'lbr_skew_1',
            scope: 'learn:read',
            expiresAt: Date.now() + 2_000,
          },
        },
        tmpDir,
      );
      let refreshedCount = 0;
      const resolved = await resolveAccessToken({
        mcpUrl,
        configDir: tmpDir,
        interactive: false,
        expirySkewMs: 5_000,
        fetchImpl: async (_url, init = {}) => {
          assert.ok(init.signal instanceof AbortSignal);
          refreshedCount += 1;
          return new Response(
            JSON.stringify({
              access_token: 'lbj_proactively_refreshed',
              refresh_token: 'lbr_skew_2',
              expires_in: 3600,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      });
      assert.equal(refreshedCount, 1);
      assert.equal(resolved.token, 'lbj_proactively_refreshed');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps short-lived token TTLs below expires_in instead of clamping up to 60s', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-auth-short-ttl-'));
    const mcpUrl = 'https://linearbits.com/api/mcp';
    try {
      const before = Date.now();
      const refreshed = await refreshAccessToken({
        mcpUrl,
        record: {
          clientId: 'c1',
          refreshToken: 'r1',
          tokenEndpoint: 'https://linearbits.com/api/oauth/token',
        },
        configDir: tmpDir,
        fetchImpl: async () => Response.json({ access_token: 'short_tok', expires_in: 30 }),
      });
      const ttlMs = refreshed.expiresAt - before;
      assert.ok(ttlMs > 10_000 && ttlMs < 20_000, `expected ~15s effective TTL, got ${ttlMs}ms`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses RFC 8414 path-inserted discovery, omits root PRM trailing slash, and rejects issuer mismatches', async () => {
    const seen = [];
    const meta = await discoverOAuthMetadata('https://mcp.example.com/', async (url) => {
      const u = String(url);
      seen.push(u);
      if (u === 'https://mcp.example.com/.well-known/oauth-protected-resource') {
        return Response.json({
          resource: 'https://mcp.example.com',
          authorization_servers: ['https://auth.example.com/tenant1/'],
        });
      }
      if (u === 'https://auth.example.com/.well-known/oauth-authorization-server/tenant1') {
        return Response.json({
          issuer: 'https://auth.example.com/tenant1',
          authorization_endpoint: 'https://auth.example.com/tenant1/authorize',
          token_endpoint: 'https://auth.example.com/tenant1/token',
        });
      }
      return new Response('', { status: 404 });
    });
    assert.deepEqual(seen, [
      'https://mcp.example.com/.well-known/oauth-protected-resource',
      'https://auth.example.com/.well-known/oauth-authorization-server/tenant1',
    ]);
    assert.equal(meta.authServer.token_endpoint, 'https://auth.example.com/tenant1/token');

    await assert.rejects(
      () =>
        discoverOAuthMetadata('https://mcp.example.com/api/mcp', async (url) => {
          const u = String(url);
          if (u.includes('oauth-protected-resource')) {
            return Response.json({
              resource: 'https://mcp.example.com/api/mcp',
              authorization_servers: ['https://auth.example.com/tenant1'],
            });
          }
          return Response.json({
            issuer: 'https://evil.example.com/tenant1',
            authorization_endpoint: 'https://auth.example.com/tenant1/authorize',
            token_endpoint: 'https://auth.example.com/tenant1/token',
          });
        }),
      /issuer mismatch/i,
    );
  });
});

function storedRecord(overrides = {}) {
  return {
    clientId: 'c1',
    tokenEndpoint: 'https://linearbits.com/api/oauth/token',
    accessToken: 'stale',
    refreshToken: 'r1',
    expiresAt: Date.now() - 1000,
    ...overrides,
  };
}

async function withStore(record, run) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-store-'));
  const mcpUrl = 'https://linearbits.com/api/mcp';
  try {
    writeTokenStore({ [mcpUrl]: record }, configDir);
    await run({ configDir, mcpUrl });
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
}

describe('token refresh failures', () => {
  it('reports an unavailable token endpoint instead of opening a browser login', async () => {
    await withStore(storedRecord(), async ({ configDir, mcpUrl }) => {
      for (const status of [429, 503]) {
        await assert.rejects(
          resolveAccessToken({
            mcpUrl,
            env: {},
            configDir,
            fetchImpl: async () => new Response('busy', { status }),
            openUrl: () => assert.fail('must not open a browser'),
          }),
          new RegExp(`HTTP ${status}`),
        );
      }
      assert.equal(getStoredAuth(mcpUrl, configDir).refreshToken, 'r1');
    });
  });

  it('adopts the token a sibling process saved while this refresh lost the rotation race', async () => {
    await withStore(storedRecord(), async ({ configDir, mcpUrl }) => {
      const resolved = await resolveAccessToken({
        mcpUrl,
        env: {},
        configDir,
        fetchImpl: async () => {
          const winner = storedRecord({ accessToken: 'fresh', expiresAt: Date.now() + 60_000 });
          writeTokenStore({ [mcpUrl]: winner }, configDir);
          return new Response('{"error":"invalid_grant"}', { status: 400 });
        },
        openUrl: () => assert.fail('must not open a browser'),
      });
      assert.equal(resolved.token, 'fresh');
    });
  });
});

describe('browser opener', () => {
  it('passes the URL as one argument and never through a shell', () => {
    const url = 'https://linearbits.com/connect?client_id=a&state=b&code_challenge=c';
    for (const platform of ['darwin', 'win32', 'linux']) {
      const { command, args } = openerCommand(platform, url);
      assert.notEqual(command, 'cmd');
      assert.equal(args.at(-1), url);
    }
  });

  it('survives a machine with no browser opener', () => {
    const authUrl = new URL('../src/auth.js', import.meta.url).href;
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { openBrowser } from ${JSON.stringify(authUrl)};
         openBrowser('https://example.com', 'linux');
         setTimeout(() => console.log('alive'), 200);`,
      ],
      { env: { PATH: '/nonexistent' }, encoding: 'utf8' },
    );
    assert.equal(out.trim(), 'alive');
  });
});

describe('login callback server', () => {
  it('finishes login while a browser holds a preconnected idle socket open', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-idle-'));
    let idle;
    try {
      const started = Date.now();
      const record = await loginWithOAuth({
        mcpUrl: 'https://linearbits.com/api/mcp',
        configDir,
        logger: () => {},
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('/.well-known/oauth-protected-resource'))
            return new Response('', { status: 404 });
          if (u.includes('/.well-known/')) {
            return Response.json({
              authorization_endpoint: 'https://linearbits.com/connect',
              token_endpoint: 'https://linearbits.com/token',
              registration_endpoint: 'https://linearbits.com/register',
            });
          }
          if (u.endsWith('/register')) return Response.json({ client_id: 'c1' });
          return Response.json({ access_token: 'a1', expires_in: 3600 });
        },
        openUrl: (target) => {
          const authorize = new URL(target);
          const redirect = new URL(authorize.searchParams.get('redirect_uri'));
          idle = net.connect(Number(redirect.port), '127.0.0.1', () => {
            redirect.searchParams.set('state', authorize.searchParams.get('state'));
            redirect.searchParams.set('code', 'x');
            fetch(redirect).catch(() => {});
          });
          idle.on('error', () => {});
        },
      });
      assert.equal(record.accessToken, 'a1');
      assert.ok(Date.now() - started < 3000);
    } finally {
      idle?.destroy();
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('ignores stray mismatched-state callbacks and rejects invalid DCR/token responses', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-state-'));
    try {
      const record = await loginWithOAuth({
        mcpUrl: 'https://linearbits.com/api/mcp',
        configDir,
        logger: () => {},
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('/.well-known/oauth-protected-resource')) {
            return new Response('<html>spa</html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html' },
            });
          }
          if (u.includes('/.well-known/')) {
            return Response.json({
              authorization_endpoint: 'https://linearbits.com/connect',
              token_endpoint: 'https://linearbits.com/token',
              registration_endpoint: 'https://linearbits.com/register',
            });
          }
          if (u.endsWith('/register')) return Response.json({ client_id: 'c_state' });
          return Response.json({ access_token: 'a_state', expires_in: 3600 });
        },
        openUrl: async (target) => {
          const authorize = new URL(target);
          const bad = new URL(authorize.searchParams.get('redirect_uri'));
          bad.searchParams.set('state', 'wrong-state');
          bad.searchParams.set('error', 'access_denied');
          const badRes = await fetch(bad);
          assert.equal(badRes.status, 400);

          const good = new URL(authorize.searchParams.get('redirect_uri'));
          good.searchParams.set('state', authorize.searchParams.get('state'));
          good.searchParams.set('code', 'ok');
          const goodRes = await fetch(good);
          assert.equal(goodRes.status, 200);
        },
      });
      assert.equal(record.accessToken, 'a_state');

      await assert.rejects(
        loginWithOAuth({
          mcpUrl: 'https://other.example/api/mcp',
          configDir,
          logger: () => {},
          fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('/.well-known/oauth-protected-resource')) {
              return new Response('', { status: 404 });
            }
            if (u.includes('/.well-known/')) {
              return Response.json({
                authorization_endpoint: 'https://other.example/connect',
                token_endpoint: 'https://other.example/token',
                registration_endpoint: 'https://other.example/register',
              });
            }
            return Response.json({});
          },
          openUrl: () => assert.fail('must not open browser'),
        }),
        /invalid client_id/i,
      );

      const loginWithTokenResponse = (respond, callbackParams) =>
        loginWithOAuth({
          mcpUrl: 'https://third.example/api/mcp',
          configDir,
          logger: () => {},
          fetchImpl: async (url, init) => {
            const u = String(url);
            if (u.includes('/.well-known/oauth-protected-resource')) {
              return new Response('', { status: 404 });
            }
            if (u.includes('/.well-known/')) {
              return Response.json({
                authorization_endpoint: 'https://third.example/connect',
                token_endpoint: 'https://third.example/token',
                registration_endpoint: 'https://third.example/register',
              });
            }
            if (u.endsWith('/register')) return Response.json({ client_id: 'c3' });
            return respond(init);
          },
          openUrl: async (target) => {
            const authorize = new URL(target);
            const back = new URL(authorize.searchParams.get('redirect_uri'));
            back.searchParams.set('state', authorize.searchParams.get('state'));
            for (const [key, value] of Object.entries(callbackParams)) {
              back.searchParams.set(key, value);
            }
            await fetch(back).catch(() => {});
          },
        });
      await assert.rejects(
        loginWithTokenResponse(() => assert.fail('no token request'), {
          error: 'invalid_scope',
          error_description: 'jobs:read is not available',
        }),
        /OAuth authorization failed: invalid_scope \(jobs:read is not available\)$/,
      );
      await assert.rejects(
        loginWithTokenResponse(
          (init) => {
            assert.equal(init.redirect, 'error', 'a redirect would hand the code to another host');
            return Response.json(
              { error: 'invalid_grant', error_description: 'the code was already used' },
              { status: 400 },
            );
          },
          { code: 'ok' },
        ),
        /token exchange failed \(HTTP 400\): the code was already used$/,
      );
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});

describe('logout and revocation', () => {
  it('does not create tokens.json when clearing a missing entry', () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-mcp-empty-'));
    try {
      assert.equal(clearStoredAuth('https://linearbits.com/api/mcp', configDir), false);
      assert.equal(fs.existsSync(tokenStorePath(configDir)), false);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('revokes on the server via RFC 7009 and clears locally even when revocation fails or is skipped', async () => {
    const record = storedRecord({ revocationEndpoint: 'https://linearbits.com/api/oauth/revoke' });
    await withStore(record, async ({ configDir, mcpUrl }) => {
      let seenBody = '';
      const res = await revokeStoredAuth(mcpUrl, {
        configDir,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'https://linearbits.com/api/oauth/revoke');
          seenBody = init.body;
          return new Response('', { status: 200 });
        },
      });
      assert.equal(res.cleared, true);
      assert.equal(res.revoked, true);
      assert.match(seenBody, /token=r1/);
      assert.match(seenBody, /client_id=c1/);
      assert.equal(getStoredAuth(mcpUrl, configDir), null);
    });

    await withStore(record, async ({ configDir, mcpUrl }) => {
      const res = await revokeStoredAuth(mcpUrl, {
        configDir,
        fetchImpl: async () => new Response('down', { status: 503 }),
      });
      assert.equal(res.cleared, true);
      assert.equal(res.revoked, false);
      assert.equal(res.revokeError, 'HTTP 503: down');
      assert.equal(getStoredAuth(mcpUrl, configDir), null);
    });

    await withStore(record, async ({ configDir, mcpUrl }) => {
      const res = await revokeStoredAuth(mcpUrl, {
        configDir,
        localOnly: true,
        fetchImpl: () => assert.fail('must not call revoke when localOnly is true'),
      });
      assert.equal(res.cleared, true);
      assert.equal(res.revoked, false);
      assert.equal(getStoredAuth(mcpUrl, configDir), null);
    });
  });

  it('rejects insecure or credential-bearing OAuth discovery URLs', async () => {
    const mcpUrl = 'https://mcp.example.com/api/mcp';
    const makeFetch = (protectedResource, authServer) => async (url) => {
      if (String(url).includes('oauth-protected-resource')) {
        return new Response(JSON.stringify(protectedResource), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(authServer), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    await assert.rejects(
      () =>
        discoverOAuthMetadata(
          mcpUrl,
          makeFetch({ resource: mcpUrl, authorization_servers: ['http://evil.example.com'] }, {}),
        ),
      /insecure scheme http:/,
    );

    await assert.rejects(
      () =>
        discoverOAuthMetadata(
          mcpUrl,
          makeFetch(
            { resource: mcpUrl, authorization_servers: ['https://auth.example.com'] },
            {
              authorization_endpoint: 'javascript:alert(1)',
              token_endpoint: 'https://auth.example.com/token',
            },
          ),
        ),
      /insecure scheme javascript:/,
    );

    await assert.rejects(
      () =>
        discoverOAuthMetadata(
          mcpUrl,
          makeFetch(
            { resource: mcpUrl, authorization_servers: ['https://auth.example.com'] },
            {
              authorization_endpoint: 'https://auth.example.com/authorize',
              token_endpoint: 'https://user:pass@auth.example.com/token',
            },
          ),
        ),
      /credentials in URL are not allowed/,
    );

    const record = {
      mcpUrl,
      resource: mcpUrl,
      clientId: 'c1',
      tokenEndpoint: 'http://evil.example.com/token',
      refreshToken: 'r1',
    };
    await assert.rejects(
      () =>
        refreshAccessToken({
          mcpUrl,
          record,
          fetchImpl: () => assert.fail('must not fetch insecure token endpoint'),
        }),
      /insecure scheme http:/,
    );
  });
});

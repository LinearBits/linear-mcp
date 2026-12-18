import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  clearStoredAuth,
  createPkcePair,
  discoverOAuthMetadata,
  getStoredAuth,
  loginWithOAuth,
  refreshAccessToken,
  resolveAccessToken,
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
          void fetch(cb.toString());
        },
      });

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
});


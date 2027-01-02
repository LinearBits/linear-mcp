import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';

const CALLBACK_CLOSE_GRACE_MS = 250;

export function createPkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** The program that opens a URL. Never a shell: `cmd /c start` splits the URL at its first `&`. */
export function openerCommand(platform, targetUrl) {
  if (platform === 'darwin') return { command: 'open', args: [targetUrl] };
  if (platform === 'win32') {
    return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', targetUrl] };
  }
  return { command: 'xdg-open', args: [targetUrl] };
}

export function openBrowser(targetUrl, platform = process.platform) {
  const { command, args } = openerCommand(platform, targetUrl);
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    // A missing opener (headless Linux, containers) is reported here, not thrown.
    // The URL is already printed, so the user can still open it by hand.
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// A browser can hold a preconnected socket open without sending a request,
// which would keep close() waiting after the tokens are already saved.
async function closeCallbackServer(server) {
  const force = setTimeout(() => server.closeAllConnections(), CALLBACK_CLOSE_GRACE_MS);
  try {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });
  } finally {
    clearTimeout(force);
  }
}

export async function startOAuthCallbackServer({ state, timeoutMs }) {
  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // Prevent unhandled rejection crashes if timeout or callback fires before caller awaits.
  codePromise.catch(() => {});

  const server = http.createServer((req, res) => {
    res.setHeader('Connection', 'close');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const gotState = reqUrl.searchParams.get('state');
    const errCode = reqUrl.searchParams.get('error');
    const code = reqUrl.searchParams.get('code');
    if (gotState !== state) {
      // Ignore stray or mismatched callbacks so they cannot abort an in-flight login.
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>Invalid OAuth callback</h1><p>State mismatch. You can close this tab.</p>');
      return;
    }
    if (errCode) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>LinearBits connection cancelled</h1><p>You can close this tab.</p>');
      const detail = String(reqUrl.searchParams.get('error_description') || '')
        .replace(/[^\x20-\x7e]+/g, ' ')
        .trim()
        .slice(0, 200);
      rejectCode(
        new Error(`OAuth authorization failed: ${errCode}${detail ? ` (${detail})` : ''}`),
      );
      return;
    }
    if (!code) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>Invalid OAuth callback</h1><p>Missing authorization code.</p>');
      rejectCode(new Error('OAuth callback missing authorization code'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:34rem;margin:auto">' +
        '<h1>Connected to LinearBits</h1>' +
        '<p>Authorization succeeded. You can close this window and return to your AI assistant.</p>' +
        '</body></html>',
    );
    resolveCode(code);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  const timer = setTimeout(() => {
    rejectCode(new Error('Timed out waiting for OAuth approval in browser'));
  }, timeoutMs);
  timer.unref?.();

  return {
    redirectUri,
    codePromise,
    async close() {
      clearTimeout(timer);
      await closeCallbackServer(server);
    },
  };
}

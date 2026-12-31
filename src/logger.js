const TOKEN_RE =
  /(bearer\s+[A-Za-z0-9._\-+/=]+|basic\s+[A-Za-z0-9+/=]{8,}|lb_pat_[A-Za-z0-9._-]+|lb[jro]_[A-Za-z0-9._-]+|ljx_[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/gi;
const QUERY_SECRET_RE =
  /([?&](?:token|key|api_key|access_token|refresh_token|client_secret|code|secret|sig|signature)=)[^&\s"'<>#]+/gi;

export function redactLogText(input) {
  let text = String(input ?? '');
  if (!text) return text;
  if ((text.includes('?') || text.includes('&')) && text.includes('=')) {
    text = text.replace(QUERY_SECRET_RE, '$1[redacted]');
  }
  TOKEN_RE.lastIndex = 0;
  if (TOKEN_RE.test(text)) {
    TOKEN_RE.lastIndex = 0;
    text = text.replace(TOKEN_RE, '[redacted]');
  }
  return text;
}

export function writeStderrLog(level, msg, fields = {}, stream = process.stderr) {
  const payload = {
    ts: new Date().toISOString(),
    level: String(level || 'info').toLowerCase(),
    service: 'linearbits-mcp',
    msg: redactLogText(msg),
    ...fields,
  };
  stream.write(`${JSON.stringify(payload)}\n`);
}

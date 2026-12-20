import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function existingTarget(file) {
  try {
    const target = fs.realpathSync(file);
    return { target, mode: fs.statSync(target).mode & 0o777 };
  } catch (err) {
    if (err?.code === 'ENOENT') return { target: file, mode: null };
    throw err;
  }
}

/**
 * Replace a file in one rename, so a crash never leaves it half written.
 * Follows symlinks, keeps an existing file's mode unless `mode` is given, and
 * creates new files as 0600 because they may hold a token.
 */
export function writeFileAtomic(file, content, { mode } = {}) {
  const { target, mode: currentMode } = existingTarget(file);
  const finalMode = mode ?? currentMode ?? 0o600;
  const tmp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    if (process.platform !== 'win32') fs.chmodSync(tmp, finalMode);
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

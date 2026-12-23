import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readTokenStore, saveStoredAuth, tokenStorePath } from '../src/tokenStore.js';

function withDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linearbits-token-store-'));
  try {
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('reads a missing token store as empty', () => {
  withDir((dir) => assert.deepEqual(readTokenStore(dir), {}));
});

test('says how to recover from a damaged token store, and leaves the file alone', () => {
  for (const content of ['', '{"https://a.example/mcp": {', '[]', 'null']) {
    withDir((dir) => {
      const file = tokenStorePath(dir);
      fs.writeFileSync(file, content);
      const damaged = /damaged: .*tokens\.json\. Delete it and sign in again\./;
      assert.throws(() => readTokenStore(dir), damaged);
      assert.throws(() => saveStoredAuth('https://a.example/mcp', { x: 1 }, dir), damaged);
      assert.equal(fs.readFileSync(file, 'utf8'), content);
    });
  }
});

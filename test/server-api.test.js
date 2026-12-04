import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createServer } from '../server.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-api-')); }

async function withServer(root, fn) {
  const server = createServer(root);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('POST /api/sync/mode writes the mode; 写 API 的 DNS-rebind guard 对任意 POST 生效', async () => {
  const root = tmp();
  try {
    mkdirSync(join(root, '.state'), { recursive: true });
    await withServer(root, async base => {
      const ok = await fetch(base + '/api/sync/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'notify' }),
      });
      assert.equal(ok.status, 200);
      assert.equal(JSON.parse(readFileSync(join(root, '.state', 'sync.json'), 'utf8')).mode, 'notify');
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('POST 写 API rejects a non-loopback Host header (DNS-rebind guard)', async () => {
  const root = tmp();
  try {
    mkdirSync(join(root, 'site'), { recursive: true });
    await withServer(root, async base => {
      const port = Number(new URL(base).port);
      const status = await new Promise((resolve, reject) => {
        const r = http.request(
          { host: '127.0.0.1', port, path: '/api/sync/mode', method: 'POST',
            headers: { 'content-type': 'application/json', host: 'evil.example' } },
          res => { res.resume(); resolve(res.statusCode); });
        r.on('error', reject);
        r.end(JSON.stringify({ mode: 'notify' }));
      });
      assert.equal(status, 403);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createLoraDropServer, sanitizeFilename } from '../server.mjs';
import { generateQrMatrix, generateQrSvg } from '../lib/qr.mjs';

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.addEventListener('message', (ev) => {
      const parsed = JSON.parse(ev.data);
      if (waiters.length > 0) {
        const next = waiters.shift();
        if (next.predicate(parsed)) {
          next.resolve(parsed);
          return;
        }
        waiters.unshift(next);
      }
      messages.push(parsed);
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        nextMessage(predicate = () => true, timeoutMs = 3000) {
          const idx = messages.findIndex(predicate);
          if (idx !== -1) {
            return Promise.resolve(messages.splice(idx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS message timeout')), timeoutMs);
            waiters.push({
              predicate,
              resolve(val) {
                clearTimeout(timer);
                res(val);
              },
            });
          });
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

test('sanitizeFilename strips dangerous path characters', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('my photo?.png'), 'my photo_.png');
  assert.ok(sanitizeFilename('..').startsWith('drop-'));
});

test('QR generator builds valid matrix with finder patterns and SVG', () => {
  const url = 'http://192.168.0.226:7474/';
  const { grid, size } = generateQrMatrix(url);
  assert.ok(size >= 21 && size <= 41);
  // Top-left finder pattern center (3,3) must be dark (1)
  assert.equal(grid[3][3], 1);
  // Dark module at (size - 8, 8)
  assert.equal(grid[size - 8][8], 1);

  const svg = generateQrSvg(url);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('<path d="M'));
});

test('LoraDrop server serves PWA assets, blocks traversal, and relays targeted files', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'loradrop-test-'));
  const inboxDir = path.join(tmpDir, 'host-inbox');
  const app = await createLoraDropServer({
    port: 0,
    host: '127.0.0.1',
    dataDir: path.join(tmpDir, 'data'),
    hostInboxDir: inboxDir,
  });

  const baseUrl = `http://127.0.0.1:${app.port}`;
  const wsUrl = `ws://127.0.0.1:${app.port}/ws`;

  try {
    // 1. Info & PWA endpoints
    const info = await fetch(`${baseUrl}/api/info`).then((r) => r.json());
    assert.equal(info.name, 'LoraDrop');
    assert.equal(info.vendor, 'Lorapok Labs');
    assert.equal(info.port, app.port);

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.equal(manifest.short_name, 'LoraDrop');

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers.get('service-worker-allowed'), '/');

    const qrRes = await fetch(`${baseUrl}/api/qr?text=${encodeURIComponent(baseUrl)}`);
    assert.equal(qrRes.status, 200);
    assert.match(qrRes.headers.get('content-type') || '', /image\/svg\+xml/);

    // 2. Traversal protection
    const travRes = await fetch(`${baseUrl}/..%2Fpackage.json`);
    assert.ok(travRes.status === 403 || travRes.status === 404);

    // 3. Connect two devices over WebSocket
    const linuxDev = await connectWs(wsUrl);
    linuxDev.send({ type: 'hello', id: 'dev-linux', name: 'Linux Laptop', os: 'Linux', avatar: '🐛' });
    const linuxWelcome = await linuxDev.nextMessage((m) => m.type === 'welcome');
    assert.equal(linuxWelcome.deviceId, 'dev-linux');

    const androidDev = await connectWs(wsUrl);
    androidDev.send({ type: 'hello', id: 'dev-android', name: 'Android Phone', os: 'Android', avatar: '🐰' });
    const androidWelcome = await androidDev.nextMessage((m) => m.type === 'welcome');
    assert.equal(androidWelcome.devices.length, 2);

    // 4. Upload a binary payload from Linux -> Android
    const payload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);
    const uploadRes = await fetch(
      `${baseUrl}/api/upload?filename=${encodeURIComponent('app-release.apk')}&targetDeviceId=dev-android&senderId=dev-linux&mimeType=application/vnd.android.package-archive`,
      { method: 'POST', body: payload }
    );
    assert.equal(uploadRes.status, 201);
    const { transfer } = await uploadRes.json();
    assert.equal(transfer.filename, 'app-release.apk');
    assert.equal(transfer.size, payload.length);
    assert.equal(transfer.targetDeviceId, 'dev-android');

    const incoming = await androidDev.nextMessage((m) => m.type === 'transfer:new');
    assert.equal(incoming.transfer.id, transfer.id);

    // 5. Download full file & Range request
    const dlRes = await fetch(`${baseUrl}${transfer.downloadUrl}`);
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.deepEqual(dlBuf, payload);

    const rangeRes = await fetch(`${baseUrl}${transfer.downloadUrl}`, {
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(rangeRes.status, 206);
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.deepEqual(rangeBuf, payload.subarray(0, 4));

    // 6. Upload targeted to Linux host -> mirrors into hostInboxDir
    const photoBuf = Buffer.from('hello-from-android');
    const toHostRes = await fetch(
      `${baseUrl}/api/upload?filename=note.txt&targetDeviceId=dev-linux&senderId=dev-android&mimeType=text/plain`,
      { method: 'POST', body: photoBuf }
    );
    assert.equal(toHostRes.status, 201);
    const { transfer: hostTransfer } = await toHostRes.json();
    assert.ok(hostTransfer.hostSavedPath);
    assert.equal(fs.readFileSync(hostTransfer.hostSavedPath, 'utf8'), 'hello-from-android');

    // 7. Snippet drop
    const snipRes = await fetch(`${baseUrl}/api/snippet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'https://lorapok.tech', senderId: 'dev-linux', targetDeviceId: 'dev-android' }),
    });
    assert.equal(snipRes.status, 201);
    const snipMsg = await androidDev.nextMessage((m) => m.type === 'transfer:new' && m.transfer.kind === 'snippet');
    assert.equal(snipMsg.transfer.text, 'https://lorapok.tech');

    // 8. Delete file
    const delRes = await fetch(`${baseUrl}/api/files/${transfer.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const afterDel = await fetch(`${baseUrl}${transfer.downloadUrl}`);
    assert.equal(afterDel.status, 404);

    linuxDev.close();
    androidDev.close();
  } finally {
    await app.close();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('PIN protection blocks unauthorized requests and accepts matching PIN', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'loradrop-pin-'));
  const app = await createLoraDropServer({
    port: 0,
    host: '127.0.0.1',
    pin: '2468',
    dataDir: path.join(tmpDir, 'data'),
  });
  const baseUrl = `http://127.0.0.1:${app.port}`;
  const wsUrl = `ws://127.0.0.1:${app.port}/ws`;

  try {
    const unauth = await fetch(`${baseUrl}/api/devices`);
    assert.equal(unauth.status, 401);

    const auth = await fetch(`${baseUrl}/api/devices`, {
      headers: { 'x-loradrop-pin': '2468' },
    });
    assert.equal(auth.status, 200);

    const client = await connectWs(wsUrl);
    client.send({ type: 'hello', id: 'bad-pin-dev', pin: '0000' });
    const errMsg = await client.nextMessage((m) => m.type === 'auth:error');
    assert.equal(errMsg.message, 'Incorrect PIN');
  } finally {
    await app.close();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

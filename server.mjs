#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attachWebSocketServer } from './lib/ws.mjs';
import { generateQrSvg } from './lib/qr.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const VIRTUAL_IFACE_RE = /^(lo|docker|br-|veth|virbr|mpqemubr|tun|tap|ppp|wg|tailscale|zt)/i;

export function getLanAddresses() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      list.push({
        iface: name,
        address: entry.address,
        virtual: VIRTUAL_IFACE_RE.test(name),
      });
    }
  }
  list.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  return list;
}

export function sanitizeFilename(rawName) {
  const base = path.basename(String(rawName || 'file')).replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').trim();
  if (!base || base === '.' || base === '..') return `drop-${Date.now()}`;
  return base.slice(0, 180);
}

function isLoopbackAddr(addr = '') {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function parseArgs(argv) {
  const opts = {
    port: Number(process.env.PORT || 7474),
    host: process.env.HOST || '0.0.0.0',
    pin: process.env.LORADROP_PIN || '',
    dataDir: process.env.LORADROP_DIR || path.join(__dirname, 'data'),
    hostInboxDir: process.env.LORADROP_INBOX ?? path.join(os.homedir(), 'Downloads', 'LoraDrop'),
    https: false,
    openApp: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '-p' || a === '--port') && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a === '--pin' && argv[i + 1]) opts.pin = String(argv[++i]);
    else if (a === '--dir' && argv[i + 1]) opts.dataDir = path.resolve(argv[++i]);
    else if (a === '--inbox' && argv[i + 1]) opts.hostInboxDir = path.resolve(argv[++i]);
    else if (a === '--no-host-save') opts.hostInboxDir = '';
    else if (a === '--https') opts.https = true;
    else if (a === '--app' || a === '--open') opts.openApp = true;
  }
  return opts;
}

function ensureSelfSignedCert(certDir) {
  fs.mkdirSync(certDir, { recursive: true });
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    const lanIps = getLanAddresses().map((x) => `IP:${x.address}`).join(',');
    const san = ['DNS:localhost', 'IP:127.0.0.1', lanIps].filter(Boolean).join(',');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath,
      '-days', '365', '-subj', '/CN=LoraDrop Local',
      '-addext', `subjectAltName=${san}`,
    ], { stdio: 'ignore' });
  }
  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function readRawBuffer(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Share payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Minimal multipart/form-data parser for PWA Web Share Target files.
 */
function parseMultipart(buffer, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  if (!match) return [];
  const boundary = `--${match[1] || match[2]}`;
  const boundaryBuf = Buffer.from(boundary, 'latin1');
  const parts = [];
  let pos = buffer.indexOf(boundaryBuf);
  while (pos !== -1) {
    const start = pos + boundaryBuf.length;
    if (buffer.subarray(start, start + 2).toString('latin1') === '--') break;
    const headerStart = start + 2; // skip \r\n
    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), headerStart);
    if (headerEnd === -1) break;
    const rawHeaders = buffer.subarray(headerStart, headerEnd).toString('utf8');
    const bodyStart = headerEnd + 4;
    const nextBoundary = buffer.indexOf(boundaryBuf, bodyStart);
    if (nextBoundary === -1) break;
    const bodyEnd = nextBoundary - 2; // strip trailing \r\n
    const dispMatch = /name="([^"]+)"(?:;\s*filename="([^"]*)")?/i.exec(rawHeaders);
    const typeMatch = /Content-Type:\s*([^\r\n]+)/i.exec(rawHeaders);
    if (dispMatch) {
      parts.push({
        field: dispMatch[1],
        filename: dispMatch[2] || null,
        contentType: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
        data: buffer.subarray(bodyStart, Math.max(bodyStart, bodyEnd)),
      });
    }
    pos = nextBoundary;
  }
  return parts;
}

async function copyUniqueToInbox(srcPath, inboxDir, originalName) {
  if (!inboxDir) return null;
  await fsp.mkdir(inboxDir, { recursive: true });
  const safe = sanitizeFilename(originalName);
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = path.join(inboxDir, safe);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(inboxDir, `${stem}-${counter++}${ext}`);
  }
  await fsp.copyFile(srcPath, candidate);
  return candidate;
}

export async function createLoraDropServer(userOptions = {}) {
  const options = {
    port: 7474,
    host: '0.0.0.0',
    pin: '',
    dataDir: path.join(__dirname, 'data'),
    hostInboxDir: '',
    https: false,
    publicDir: path.join(__dirname, 'public'),
    ...userOptions,
  };

  const transfersDir = path.join(options.dataDir, 'transfers');
  await fsp.mkdir(transfersDir, { recursive: true });

  /** @type {Map<string, { id: string, name: string, os: string, avatar: string, isHost: boolean, ip: string, connectedAt: number, clients: Set<any> }>} */
  const devices = new Map();
  /** @type {Map<string, any>} */
  const transfers = new Map();

  const checkPin = (req, urlObj) => {
    if (!options.pin) return true;
    const supplied = req.headers['x-loradrop-pin'] || urlObj.searchParams.get('pin') || '';
    return String(supplied) === String(options.pin);
  };

  const publicDeviceList = () =>
    Array.from(devices.values())
      .map((d) => ({
        id: d.id,
        name: d.name,
        os: d.os,
        avatar: d.avatar,
        isHost: d.isHost,
        connectedAt: d.connectedAt,
      }))
      .sort((a, b) => Number(b.isHost) - Number(a.isHost) || a.connectedAt - b.connectedAt);

  const broadcast = (payload, filterFn = null) => {
    for (const device of devices.values()) {
      if (filterFn && !filterFn(device)) continue;
      for (const client of device.clients) {
        client.send(payload);
      }
    }
  };

  const notifyTransfer = (record) => {
    const payload = { type: 'transfer:new', transfer: record };
    if (record.targetDeviceId === 'all') {
      broadcast(payload);
      return;
    }
    broadcast(payload, (d) => d.id === record.targetDeviceId || d.id === record.senderId);
  };

  const isVisibleToDevice = (record, deviceId) => {
    if (!deviceId) return true;
    return (
      record.targetDeviceId === 'all' ||
      record.targetDeviceId === deviceId ||
      record.senderId === deviceId
    );
  };

  const maybeMirrorToHostInbox = async (record) => {
    if (!options.hostInboxDir || record.kind !== 'file' || !record.storedPath) return null;
    const targetDevice = devices.get(record.targetDeviceId);
    const shouldSave =
      record.targetDeviceId === 'host-folder' ||
      record.targetDeviceId === 'all' ||
      Boolean(targetDevice?.isHost);
    if (!shouldSave) return null;
    try {
      const savedPath = await copyUniqueToInbox(record.storedPath, options.hostInboxDir, record.filename);
      record.hostSavedPath = savedPath;
      return savedPath;
    } catch {
      return null;
    }
  };

  const requestHandler = async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/info') {
        const lan = getLanAddresses();
        return sendJson(res, 200, {
          name: 'LoraDrop',
          vendor: 'Lorapok Labs',
          version: '1.0.0',
          hostname: os.hostname(),
          protocol: options.https ? 'https' : 'http',
          port: actualPort(),
          pinRequired: Boolean(options.pin),
          hostInboxDir: options.hostInboxDir || null,
          addresses: lan,
          deviceCount: devices.size,
        });
      }

      if (req.method === 'GET' && pathname === '/api/qr') {
        const text = reqUrl.searchParams.get('text') || `http://localhost:${actualPort()}/`;
        const svg = generateQrSvg(text.slice(0, 100));
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(svg);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/devices') {
        if (!checkPin(req, reqUrl)) return sendJson(res, 401, { error: 'Invalid PIN' });
        return sendJson(res, 200, { devices: publicDeviceList() });
      }

      if (req.method === 'GET' && pathname === '/api/transfers') {
        if (!checkPin(req, reqUrl)) return sendJson(res, 401, { error: 'Invalid PIN' });
        const deviceId = reqUrl.searchParams.get('deviceId') || '';
        const list = Array.from(transfers.values())
          .filter((t) => isVisibleToDevice(t, deviceId))
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 100)
          .map(publicTransfer);
        return sendJson(res, 200, { transfers: list });
      }

      if (req.method === 'POST' && pathname === '/api/upload') {
        if (!checkPin(req, reqUrl)) return sendJson(res, 401, { error: 'Invalid PIN' });
        const rawFilename = reqUrl.searchParams.get('filename') || req.headers['x-file-name'] || 'drop.bin';
        const filename = sanitizeFilename(decodeURIComponentSafe(rawFilename));
        const targetDeviceId = String(reqUrl.searchParams.get('targetDeviceId') || 'all');
        const senderId = String(reqUrl.searchParams.get('senderId') || 'unknown');
        const senderName = String(reqUrl.searchParams.get('senderName') || devices.get(senderId)?.name || 'Peer Device').slice(0, 64);
        const mimeType = String(reqUrl.searchParams.get('mimeType') || req.headers['content-type'] || 'application/octet-stream').slice(0, 128);

        const id = crypto.randomUUID();
        const storedPath = path.join(transfersDir, `${id}-${filename}`);
        let byteCount = 0;

        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(storedPath);
          req.on('data', (chunk) => {
            byteCount += chunk.length;
          });
          req.on('aborted', () => {
            out.destroy();
            fsp.rm(storedPath, { force: true }).catch(() => {});
            reject(new Error('Upload aborted'));
          });
          out.on('error', reject);
          out.on('finish', resolve);
          req.pipe(out);
        });

        const targetName =
          targetDeviceId === 'all'
            ? 'All Devices'
            : targetDeviceId === 'host-folder'
              ? 'Linux Host Inbox'
              : devices.get(targetDeviceId)?.name || 'Selected Device';

        const record = {
          id,
          kind: 'file',
          filename,
          size: byteCount,
          mimeType,
          senderId,
          senderName,
          targetDeviceId,
          targetName,
          storedPath,
          hostSavedPath: null,
          createdAt: Date.now(),
        };

        await maybeMirrorToHostInbox(record);
        transfers.set(id, record);
        const dto = publicTransfer(record);
        notifyTransfer(dto);
        return sendJson(res, 201, { transfer: dto });
      }

      if (req.method === 'POST' && pathname === '/api/snippet') {
        if (!checkPin(req, reqUrl)) return sendJson(res, 401, { error: 'Invalid PIN' });
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        if (!text) return sendJson(res, 400, { error: 'Snippet text is required' });
        const senderId = String(body.senderId || 'unknown');
        const targetDeviceId = String(body.targetDeviceId || 'all');
        const id = crypto.randomUUID();
        const record = {
          id,
          kind: 'snippet',
          filename: 'Note / Link',
          text: text.slice(0, 32768),
          size: Buffer.byteLength(text, 'utf8'),
          mimeType: 'text/plain; charset=utf-8',
          senderId,
          senderName: String(body.senderName || devices.get(senderId)?.name || 'Peer Device').slice(0, 64),
          targetDeviceId,
          targetName:
            targetDeviceId === 'all'
              ? 'All Devices'
              : devices.get(targetDeviceId)?.name || 'Selected Device',
          createdAt: Date.now(),
        };
        transfers.set(id, record);
        const dto = publicTransfer(record);
        notifyTransfer(dto);
        return sendJson(res, 201, { transfer: dto });
      }

      if (req.method === 'POST' && pathname === '/share-target') {
        const raw = await readRawBuffer(req);
        const parts = parseMultipart(raw, req.headers['content-type']);
        for (const part of parts) {
          if (part.filename && part.data.length > 0) {
            const id = crypto.randomUUID();
            const filename = sanitizeFilename(part.filename);
            const storedPath = path.join(transfersDir, `${id}-${filename}`);
            await fsp.writeFile(storedPath, part.data);
            const record = {
              id,
              kind: 'file',
              filename,
              size: part.data.length,
              mimeType: part.contentType || 'application/octet-stream',
              senderId: 'android-share',
              senderName: 'Android Share Sheet',
              targetDeviceId: 'all',
              targetName: 'All Devices',
              storedPath,
              hostSavedPath: null,
              createdAt: Date.now(),
            };
            await maybeMirrorToHostInbox(record);
            transfers.set(id, record);
            notifyTransfer(publicTransfer(record));
          }
        }
        res.writeHead(303, { Location: '/?shared=1' });
        res.end();
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/files/')) {
        if (!checkPin(req, reqUrl)) return sendJson(res, 401, { error: 'Invalid PIN' });
        const id = pathname.slice('/api/files/'.length);
        const record = transfers.get(id);
        if (!record || record.kind !== 'file' || !record.storedPath || !fs.existsSync(record.storedPath)) {
          return sendJson(res, 404, { error: 'File not found' });
        }

        const stat = await fsp.stat(record.storedPath);
        const inline = reqUrl.searchParams.get('inline') === '1';
        const dispType = inline ? 'inline' : 'attachment';
        const encodedName = encodeURIComponent(record.filename).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
        const range = req.headers.range;

        if (range) {
          const match = /bytes=(\d*)-(\d*)/.exec(range);
          if (match) {
            const start = match[1] ? Number(match[1]) : 0;
            const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
            if (start <= end && start < stat.size) {
              res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': end - start + 1,
                'Content-Type': record.mimeType || 'application/octet-stream',
                'Content-Disposition': `${dispType}; filename*=UTF-8''${encodedName}`,
              });
              fs.createReadStream(record.storedPath, { start, end }).pipe(res);
              return;
            }
          }
        }

        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': stat.size,
          'Content-Type': record.mimeType || 'application/octet-stream',
          'Content-Disposition': `${dispType}; filename*=UTF-8''${encodedName}`,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(record.storedPath).pipe(res);
        return;
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/files/')) {
        if (!checkPin(req, reqUrl)) return sendJson(res, 401, { error: 'Invalid PIN' });
        const id = pathname.slice('/api/files/'.length);
        const record = transfers.get(id);
        if (!record) return sendJson(res, 404, { error: 'Transfer not found' });
        if (record.storedPath) {
          await fsp.rm(record.storedPath, { force: true }).catch(() => {});
        }
        transfers.delete(id);
        broadcast({ type: 'transfer:deleted', id });
        return sendJson(res, 200, { ok: true, id });
      }

      // Serve static files from public/
      if (req.method === 'GET' || req.method === 'HEAD') {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(options.publicDir, rel);
        const publicRoot = path.resolve(options.publicDir);
        if (resolved !== publicRoot && !resolved.startsWith(publicRoot + path.sep)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          const ext = path.extname(resolved).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          const stat = await fsp.stat(resolved);
          const headers = {
            'Content-Type': mime,
            'Content-Length': stat.size,
            'Cache-Control': ext === '.html' || resolved.endsWith('sw.js') ? 'no-cache' : 'public, max-age=300',
          };
          if (resolved.endsWith('sw.js')) headers['Service-Worker-Allowed'] = '/';
          res.writeHead(200, headers);
          if (req.method === 'HEAD') return res.end();
          fs.createReadStream(resolved).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'Internal error' });
      } else {
        res.destroy();
      }
    }
  };

  let server;
  if (options.https) {
    const tls = ensureSelfSignedCert(path.join(options.dataDir, 'certs'));
    server = https.createServer(tls, requestHandler);
  } else {
    server = http.createServer(requestHandler);
  }

  const actualPort = () => {
    const addr = server.address();
    return addr && typeof addr === 'object' ? addr.port : options.port;
  };

  attachWebSocketServer(server, {
    path: '/ws',
    onConnection(client, req, reqUrl) {
      let registeredId = null;

      client.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (msg.type === 'hello') {
          if (options.pin && String(msg.pin || reqUrl.searchParams.get('pin') || '') !== String(options.pin)) {
            client.send({ type: 'auth:error', message: 'Incorrect PIN' });
            client.close(4001, 'Invalid PIN');
            return;
          }

          const deviceId = String(msg.id || crypto.randomUUID()).slice(0, 64);
          const remoteIp = req.socket.remoteAddress || '';
          const isHost = isLoopbackAddr(remoteIp);
          const existing = devices.get(deviceId);

          if (existing) {
            existing.name = String(msg.name || existing.name).slice(0, 40);
            existing.os = String(msg.os || existing.os).slice(0, 20);
            existing.avatar = String(msg.avatar || existing.avatar).slice(0, 16);
            existing.isHost = existing.isHost || isHost;
            existing.clients.add(client);
          } else {
            devices.set(deviceId, {
              id: deviceId,
              name: String(msg.name || (isHost ? `Linux · ${os.hostname()}` : 'Peer Device')).slice(0, 40),
              os: String(msg.os || 'other').slice(0, 20),
              avatar: String(msg.avatar || 'firefly').slice(0, 16),
              isHost,
              ip: remoteIp,
              connectedAt: Date.now(),
              clients: new Set([client]),
            });
          }
          registeredId = deviceId;

          const visibleTransfers = Array.from(transfers.values())
            .filter((t) => isVisibleToDevice(t, deviceId))
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 100)
            .map(publicTransfer);

          client.send({
            type: 'welcome',
            deviceId,
            devices: publicDeviceList(),
            transfers: visibleTransfers,
          });
          broadcast({ type: 'devices:update', devices: publicDeviceList() });
          return;
        }

        if (!registeredId) return;

        if (msg.type === 'rename') {
          const dev = devices.get(registeredId);
          if (!dev) return;
          if (msg.name) dev.name = String(msg.name).trim().slice(0, 40) || dev.name;
          if (msg.avatar) dev.avatar = String(msg.avatar).slice(0, 16);
          broadcast({ type: 'devices:update', devices: publicDeviceList() });
        } else if (msg.type === 'ping') {
          client.send({ type: 'pong', ts: msg.ts || Date.now() });
        }
      });

      client.on('close', () => {
        if (!registeredId) return;
        const dev = devices.get(registeredId);
        if (!dev) return;
        dev.clients.delete(client);
        if (dev.clients.size === 0) {
          devices.delete(registeredId);
          broadcast({ type: 'devices:update', devices: publicDeviceList() });
        }
      });
    },
  });

  // Periodic keepalive ping
  const keepalive = setInterval(() => {
    for (const dev of devices.values()) {
      for (const client of dev.clients) client.ping();
    }
  }, 25000);
  keepalive.unref();

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, resolve);
  });

  return {
    server,
    port: actualPort(),
    options,
    devices,
    transfers,
    async close() {
      clearInterval(keepalive);
      for (const dev of devices.values()) {
        for (const c of dev.clients) c.close(1001, 'Server shutting down');
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function publicTransfer(t) {
  return {
    id: t.id,
    kind: t.kind,
    filename: t.filename,
    text: t.text || null,
    size: t.size,
    mimeType: t.mimeType,
    senderId: t.senderId,
    senderName: t.senderName,
    targetDeviceId: t.targetDeviceId,
    targetName: t.targetName,
    hostSavedPath: t.hostSavedPath || null,
    createdAt: t.createdAt,
    downloadUrl: t.kind === 'file' ? `/api/files/${t.id}` : null,
  };
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const app = await createLoraDropServer(opts);
  const proto = opts.https ? 'https' : 'http';
  const lan = getLanAddresses();
  const primaryLan = lan.find((x) => !x.virtual) || lan[0];

  console.log('');
  console.log('  ✦ LoraDrop by Lorapok Labs ✦');
  console.log(`  Local:   ${proto}://localhost:${app.port}`);
  if (primaryLan) {
    console.log(`  Android: ${proto}://${primaryLan.address}:${app.port}  (${primaryLan.iface})`);
  }
  if (opts.hostInboxDir) {
    console.log(`  Inbox:   ${opts.hostInboxDir}`);
  }
  if (opts.pin) {
    console.log(`  PIN:     ${opts.pin}`);
  }
  console.log('');

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isEntrypoint = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  main().catch((err) => {
    console.error('LoraDrop failed to start:', err);
    process.exit(1);
  });
}

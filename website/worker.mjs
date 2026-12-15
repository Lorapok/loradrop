import { DurableObject } from 'cloudflare:workers';
import { generateQrSvg } from '../lib/qr.mjs';

const MAX_RELAY_BYTES = 25 * 1024 * 1024; // 25 MB per file in hosted cloud relay
const CHUNK_SIZE = 512 * 1024; // 512 KB chunks for Durable Object SQLite row safety
const TTL_MS = 60 * 60 * 1000; // 1 hour ephemeral retention

function sanitizeFilename(rawName) {
  const base = String(rawName || 'file')
    .split(/[\\/]/)
    .pop()
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .trim();
  if (!base || base === '.' || base === '..') return `drop-${Date.now()}`;
  return base.slice(0, 180);
}

function sanitizeRoomCode(raw) {
  const clean = String(raw || 'DEFAULT')
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
  return clean || 'DEFAULT';
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export class LoraDropRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.devices = new Map(); // connectionId -> { id, name, os, avatar, connectedAt, ws }
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS transfers (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          filename TEXT NOT NULL,
          text_body TEXT,
          size INTEGER NOT NULL,
          mime_type TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          sender_name TEXT NOT NULL,
          target_device_id TEXT NOT NULL,
          target_name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chunks (
          transfer_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          data BLOB NOT NULL,
          PRIMARY KEY (transfer_id, seq)
        );
      `);
      // Rehydrate connected WebSockets if waking from hibernation
      for (const ws of this.ctx.getWebSockets()) {
        const meta = ws.deserializeAttachment();
        if (meta && meta.id) {
          this.devices.set(meta.connId, { ...meta, ws });
        }
      }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/api/ws') {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const connId = crypto.randomUUID();
      server.serializeAttachment({ connId, id: null });
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === 'POST' && pathname === '/api/upload') {
      const contentLen = Number(request.headers.get('content-length') || 0);
      if (contentLen > MAX_RELAY_BYTES) {
        return jsonResponse({
          error: 'File exceeds 25 MB hosted relay limit. Use local LoraDrop desktop CLI for unlimited LAN transfers.',
        }, 413);
      }

      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.byteLength > MAX_RELAY_BYTES) {
        return jsonResponse({ error: 'File exceeds 25 MB hosted relay limit.' }, 413);
      }

      const filename = sanitizeFilename(decodeSafe(url.searchParams.get('filename') || 'drop.bin'));
      const targetDeviceId = String(url.searchParams.get('targetDeviceId') || 'all').slice(0, 64);
      const senderId = String(url.searchParams.get('senderId') || 'unknown').slice(0, 64);
      const senderName = String(url.searchParams.get('senderName') || 'Peer Device').slice(0, 64);
      const mimeType = String(url.searchParams.get('mimeType') || 'application/octet-stream').slice(0, 128);
      const targetName = this.resolveTargetName(targetDeviceId);

      const id = crypto.randomUUID();
      const now = Date.now();
      const expiresAt = now + TTL_MS;

      this.ctx.storage.sql.exec(
        `INSERT INTO transfers (id, kind, filename, text_body, size, mime_type, sender_id, sender_name, target_device_id, target_name, created_at, expires_at)
         VALUES (?, 'file', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, filename, buf.byteLength, mimeType, senderId, senderName, targetDeviceId, targetName, now, expiresAt
      );

      let seq = 0;
      for (let off = 0; off < buf.byteLength; off += CHUNK_SIZE) {
        const slice = buf.subarray(off, Math.min(off + CHUNK_SIZE, buf.byteLength));
        this.ctx.storage.sql.exec(
          `INSERT INTO chunks (transfer_id, seq, data) VALUES (?, ?, ?)`,
          id, seq++, slice
        );
      }

      await this.scheduleNextAlarm();

      const dto = {
        id,
        kind: 'file',
        filename,
        text: null,
        size: buf.byteLength,
        mimeType,
        senderId,
        senderName,
        targetDeviceId,
        targetName,
        createdAt: now,
        downloadUrl: `/api/files/${id}?room=${encodeURIComponent(url.searchParams.get('room') || 'DEFAULT')}`,
      };
      this.notifyTransfer(dto);
      return jsonResponse({ transfer: dto }, 201);
    }

    if (request.method === 'POST' && pathname === '/api/snippet') {
      const body = await request.json().catch(() => ({}));
      const text = String(body.text || '').trim();
      if (!text) return jsonResponse({ error: 'Snippet text is required' }, 400);

      const id = crypto.randomUUID();
      const senderId = String(body.senderId || 'unknown').slice(0, 64);
      const senderName = String(body.senderName || 'Peer Device').slice(0, 64);
      const targetDeviceId = String(body.targetDeviceId || 'all').slice(0, 64);
      const targetName = this.resolveTargetName(targetDeviceId);
      const now = Date.now();
      const expiresAt = now + TTL_MS;
      const clipped = text.slice(0, 32768);
      const size = new TextEncoder().encode(clipped).byteLength;

      this.ctx.storage.sql.exec(
        `INSERT INTO transfers (id, kind, filename, text_body, size, mime_type, sender_id, sender_name, target_device_id, target_name, created_at, expires_at)
         VALUES (?, 'snippet', 'Note / Link', ?, ?, 'text/plain; charset=utf-8', ?, ?, ?, ?, ?, ?)`,
        id, clipped, size, senderId, senderName, targetDeviceId, targetName, now, expiresAt
      );
      await this.scheduleNextAlarm();

      const dto = {
        id,
        kind: 'snippet',
        filename: 'Note / Link',
        text: clipped,
        size,
        mimeType: 'text/plain; charset=utf-8',
        senderId,
        senderName,
        targetDeviceId,
        targetName,
        createdAt: now,
        downloadUrl: null,
      };
      this.notifyTransfer(dto);
      return jsonResponse({ transfer: dto }, 201);
    }

    if (request.method === 'GET' && pathname.startsWith('/api/files/')) {
      const id = pathname.slice('/api/files/'.length);
      const row = this.ctx.storage.sql
        .exec(`SELECT * FROM transfers WHERE id = ? AND expires_at > ?`, id, Date.now())
        .toArray()[0];
      if (!row || row.kind !== 'file') {
        return jsonResponse({ error: 'File not found or expired' }, 404);
      }

      const chunkRows = this.ctx.storage.sql
        .exec(`SELECT data FROM chunks WHERE transfer_id = ? ORDER BY seq ASC`, id)
        .toArray();
      const out = new Uint8Array(row.size);
      let offset = 0;
      for (const c of chunkRows) {
        const bytes = new Uint8Array(c.data);
        out.set(bytes, offset);
        offset += bytes.byteLength;
      }

      const inline = url.searchParams.get('inline') === '1';
      const disp = inline ? 'inline' : 'attachment';
      const encodedName = encodeURIComponent(row.filename).replace(/['()*!]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
      return new Response(out, {
        status: 200,
        headers: {
          'Content-Type': row.mime_type || 'application/octet-stream',
          'Content-Length': String(row.size),
          'Content-Disposition': `${disp}; filename*=UTF-8''${encodedName}`,
          'Cache-Control': 'no-store',
        },
      });
    }

    if (request.method === 'DELETE' && pathname.startsWith('/api/files/')) {
      const id = pathname.slice('/api/files/'.length);
      this.ctx.storage.sql.exec(`DELETE FROM chunks WHERE transfer_id = ?`, id);
      this.ctx.storage.sql.exec(`DELETE FROM transfers WHERE id = ?`, id);
      this.broadcast({ type: 'transfer:deleted', id });
      return jsonResponse({ ok: true, id });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  }

  async webSocketMessage(ws, rawMessage) {
    let msg;
    try {
      msg = JSON.parse(typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch {
      return;
    }

    const att = ws.deserializeAttachment() || {};
    if (msg.type === 'hello') {
      const deviceId = String(msg.id || crypto.randomUUID()).slice(0, 64);
      const room = sanitizeRoomCode(msg.room || 'DEFAULT');
      const info = {
        connId: att.connId || crypto.randomUUID(),
        id: deviceId,
        room,
        name: String(msg.name || 'Browser Device').slice(0, 40),
        os: String(msg.os || 'Browser').slice(0, 20),
        avatar: String(msg.avatar || '🐛').slice(0, 16),
        connectedAt: Date.now(),
      };
      ws.serializeAttachment(info);
      this.devices.set(info.connId, { ...info, ws });

      ws.send(JSON.stringify({
        type: 'welcome',
        deviceId,
        devices: this.publicDevices(),
        transfers: this.listTransfersForDevice(deviceId, room),
      }));
      this.broadcast({ type: 'devices:update', devices: this.publicDevices() });
      return;
    }

    if (!att.id) return;

    if (msg.type === 'rename') {
      const entry = this.devices.get(att.connId);
      if (!entry) return;
      if (msg.name) entry.name = String(msg.name).trim().slice(0, 40) || entry.name;
      if (msg.avatar) entry.avatar = String(msg.avatar).slice(0, 16);
      ws.serializeAttachment({
        connId: entry.connId,
        id: entry.id,
        room: entry.room,
        name: entry.name,
        os: entry.os,
        avatar: entry.avatar,
        connectedAt: entry.connectedAt,
      });
      this.broadcast({ type: 'devices:update', devices: this.publicDevices() });
    } else if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: msg.ts || Date.now() }));
    } else if (msg.type === 'rtc:signal' && msg.to && msg.signal) {
      const payload = JSON.stringify({
        type: 'rtc:signal',
        from: att.id,
        signal: msg.signal,
      });
      for (const d of this.devices.values()) {
        if (d.id === msg.to) {
          try {
            d.ws.send(payload);
          } catch {
            // ignore closed peer sockets
          }
        }
      }
    }
  }

  async webSocketClose(ws) {
    const att = ws.deserializeAttachment();
    if (att?.connId) {
      this.devices.delete(att.connId);
      this.broadcast({ type: 'devices:update', devices: this.publicDevices() });
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  async alarm() {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `DELETE FROM chunks WHERE transfer_id IN (SELECT id FROM transfers WHERE expires_at <= ?)`,
      now
    );
    this.ctx.storage.sql.exec(`DELETE FROM transfers WHERE expires_at <= ?`, now);
    await this.scheduleNextAlarm();
  }

  async scheduleNextAlarm() {
    const next = this.ctx.storage.sql
      .exec(`SELECT MIN(expires_at) AS next_exp FROM transfers`)
      .toArray()[0]?.next_exp;
    if (next) {
      await this.ctx.storage.setAlarm(Number(next));
    }
  }

  publicDevices() {
    const byId = new Map();
    for (const d of this.devices.values()) {
      byId.set(d.id, {
        id: d.id,
        name: d.name,
        os: d.os,
        avatar: d.avatar,
        isHost: false,
        connectedAt: d.connectedAt,
      });
    }
    return Array.from(byId.values()).sort((a, b) => a.connectedAt - b.connectedAt);
  }

  resolveTargetName(targetDeviceId) {
    if (targetDeviceId === 'all') return 'All Devices';
    for (const d of this.devices.values()) {
      if (d.id === targetDeviceId) return d.name;
    }
    return 'Selected Device';
  }

  listTransfersForDevice(deviceId, room) {
    const now = Date.now();
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT * FROM transfers WHERE expires_at > ? AND (target_device_id = 'all' OR target_device_id = ? OR sender_id = ?) ORDER BY created_at DESC LIMIT 60`,
        now, deviceId, deviceId
      )
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      filename: r.filename,
      text: r.text_body,
      size: r.size,
      mimeType: r.mime_type,
      senderId: r.sender_id,
      senderName: r.sender_name,
      targetDeviceId: r.target_device_id,
      targetName: r.target_name,
      createdAt: r.created_at,
      downloadUrl: r.kind === 'file' ? `/api/files/${r.id}?room=${encodeURIComponent(room)}` : null,
    }));
  }

  broadcast(payload, filterFn = null) {
    const text = JSON.stringify(payload);
    for (const d of this.devices.values()) {
      if (filterFn && !filterFn(d)) continue;
      try {
        d.ws.send(text);
      } catch {
        // ignore closed sockets
      }
    }
  }

  notifyTransfer(dto) {
    const payload = { type: 'transfer:new', transfer: dto };
    if (dto.targetDeviceId === 'all') {
      this.broadcast(payload);
      return;
    }
    this.broadcast(payload, (d) => d.id === dto.targetDeviceId || d.id === dto.senderId);
  }
}

function decodeSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

const CLEAN_HTML_ROUTES = new Map([
  ['/', '/index.html'],
  ['/app', '/app/index.html'],
  ['/downloads', '/downloads.html'],
  ['/about', '/about.html'],
  ['/terms', '/terms.html'],
  ['/privacy', '/privacy.html'],
  ['/license', '/license.html'],
  ['/security', '/security.html'],
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'GET' && pathname === '/api/info') {
      return jsonResponse({
        name: 'LoraDrop',
        vendor: 'Lorapok Labs',
        mode: 'cloud-relay',
        maxRelayBytes: MAX_RELAY_BYTES,
        ttlSeconds: TTL_MS / 1000,
      });
    }

    if (request.method === 'GET' && pathname === '/api/qr') {
      const text = url.searchParams.get('text') || 'https://loradrop.lorapok.tech/app';
      const svg = generateQrSvg(text.slice(0, 100));
      return new Response(svg, {
        status: 200,
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (request.method === 'POST' && pathname === '/app/share-target') {
      const cookieHeader = request.headers.get('cookie') || '';
      const cookieMatch = /loradrop_room=([A-Z0-9_-]{1,20})/i.exec(cookieHeader);
      const room = sanitizeRoomCode(url.searchParams.get('room') || cookieMatch?.[1] || 'DEFAULT');
      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(room));
      const form = await request.formData().catch(() => null);
      if (form) {
        for (const entry of form.getAll('files')) {
          if (entry && typeof entry !== 'string' && entry.size > 0 && entry.size <= MAX_RELAY_BYTES) {
            const upUrl = new URL(`/api/upload`, url.origin);
            upUrl.searchParams.set('room', room);
            upUrl.searchParams.set('filename', entry.name || 'shared-file');
            upUrl.searchParams.set('senderId', 'android-share');
            upUrl.searchParams.set('senderName', 'Android Share Sheet');
            upUrl.searchParams.set('targetDeviceId', 'all');
            upUrl.searchParams.set('mimeType', entry.type || 'application/octet-stream');
            await stub.fetch(new Request(upUrl.toString(), {
              method: 'POST',
              body: await entry.arrayBuffer(),
            }));
          }
        }
      }
      return Response.redirect(`${url.origin}/app?room=${encodeURIComponent(room)}&shared=1`, 303);
    }

    if (pathname === '/api/ws' || pathname === '/api/upload' || pathname === '/api/snippet' || pathname.startsWith('/api/files/')) {
      const room = sanitizeRoomCode(url.searchParams.get('room') || 'DEFAULT');
      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(room));
      return stub.fetch(request);
    }

    // Download artifacts with attachment disposition
    if (request.method === 'GET' && pathname.startsWith('/downloads/') && pathname !== '/downloads/') {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.ok) {
        const headers = new Headers(assetRes.headers);
        const filename = pathname.split('/').pop();
        if (filename && !filename.endsWith('.txt')) {
          headers.set('Content-Disposition', `attachment; filename="${filename}"`);
        }
        return new Response(assetRes.body, { status: assetRes.status, headers });
      }
    }

    // Clean URL rewrites for HTML pages (no redirect loops)
    const normalizedPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
    const cleanTarget = CLEAN_HTML_ROUTES.get(normalizedPath);
    if (cleanTarget) {
      const rewritten = new URL(cleanTarget, url.origin);
      return env.ASSETS.fetch(new Request(rewritten.toString(), request));
    }

    if (pathname === '/sw.js' || pathname === '/app/sw.js') {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.ok) {
        const headers = new Headers(assetRes.headers);
        headers.set('Service-Worker-Allowed', '/');
        headers.set('Cache-Control', 'no-cache');
        return new Response(assetRes.body, { status: assetRes.status, headers });
      }
    }

    return env.ASSETS.fetch(request);
  },
};

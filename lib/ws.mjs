import crypto from 'node:crypto';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Encode a UTF-8 string or Buffer into a single unmasked server->client WebSocket frame.
 */
export function encodeFrame(payload, opcode = 0x01) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

/**
 * Attach a lightweight RFC 6455 WebSocket upgrade handler to a Node HTTP server.
 */
export function attachWebSocketServer(httpServer, { path = '/ws', onConnection }) {
  httpServer.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    if (reqUrl.pathname !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    if (!key || upgradeHeader !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    const client = createClient(socket, req);
    if (head && head.length > 0) {
      client._ingest(head);
    }
    onConnection(client, req, reqUrl);
  });
}

function createClient(socket, req) {
  let buffer = Buffer.alloc(0);
  let fragmentedChunks = [];
  let fragmentedOpcode = 0;
  let closed = false;
  const listeners = { message: [], close: [], error: [] };

  const emit = (event, arg) => {
    for (const fn of listeners[event]) {
      try {
        fn(arg);
      } catch {
        // Keep socket loop isolated from handler errors
      }
    }
  };

  const client = {
    req,
    socket,
    get isOpen() {
      return !closed && !socket.destroyed;
    },
    on(event, fn) {
      if (listeners[event]) listeners[event].push(fn);
      return client;
    },
    send(data) {
      if (closed || socket.destroyed) return false;
      const text = typeof data === 'string' ? data : JSON.stringify(data);
      try {
        socket.write(encodeFrame(text, 0x01));
        return true;
      } catch {
        return false;
      }
    },
    ping() {
      if (!closed && !socket.destroyed) {
        try {
          socket.write(encodeFrame(Buffer.alloc(0), 0x09));
        } catch {
          // ignore
        }
      }
    },
    close(code = 1000, reason = '') {
      if (closed) return;
      closed = true;
      try {
        const reasonBuf = Buffer.from(reason, 'utf8');
        const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
        payload.writeUInt16BE(code, 0);
        reasonBuf.copy(payload, 2);
        socket.end(encodeFrame(payload, 0x08));
      } catch {
        socket.destroy();
      }
    },
    _ingest(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const b0 = buffer[0];
        const b1 = buffer[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < offset + 2) return;
          payloadLen = buffer.readUInt16BE(offset);
          offset += 2;
        } else if (payloadLen === 127) {
          if (buffer.length < offset + 8) return;
          const bigLen = buffer.readBigUInt64BE(offset);
          if (bigLen > 16n * 1024n * 1024n) {
            client.close(1009, 'Frame too large');
            return;
          }
          payloadLen = Number(bigLen);
          offset += 8;
        }

        const maskBytes = masked ? 4 : 0;
        if (buffer.length < offset + maskBytes + payloadLen) return;

        let payload = buffer.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i] ^ mask[i % 4];
          }
          payload = unmasked;
        }

        buffer = buffer.subarray(offset + maskBytes + payloadLen);

        if (opcode === 0x08) {
          closed = true;
          socket.end(encodeFrame(Buffer.alloc(0), 0x08));
          emit('close');
          return;
        }
        if (opcode === 0x09) {
          if (!closed && !socket.destroyed) {
            socket.write(encodeFrame(payload, 0x0a));
          }
          continue;
        }
        if (opcode === 0x0a) {
          continue;
        }

        if (opcode === 0x00) {
          fragmentedChunks.push(payload);
          if (fin) {
            const full = Buffer.concat(fragmentedChunks);
            fragmentedChunks = [];
            if (fragmentedOpcode === 0x01) emit('message', full.toString('utf8'));
            else emit('message', full);
          }
        } else if (!fin) {
          fragmentedOpcode = opcode;
          fragmentedChunks = [payload];
        } else {
          if (opcode === 0x01) emit('message', payload.toString('utf8'));
          else emit('message', payload);
        }
      }
    },
  };

  socket.on('data', (chunk) => client._ingest(chunk));
  socket.on('close', () => {
    if (!closed) {
      closed = true;
      emit('close');
    }
  });
  socket.on('error', (err) => emit('error', err));

  return client;
}

import crypto from 'node:crypto';
import https from 'node:https';
import EventEmitter from 'node:events';

const WS_HOST = 'smartapisocket.angelone.in';
const WS_PATH = '/smart-stream';

function encodeClientFrame(opcode, payloadBuf) {
  const maskKey = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

/**
 * Parses Angel One SmartWebSocket v2 binary LTP packet (Mode 1, 51 bytes, Little Endian).
 */
export function parseSmartStreamLtp(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 51) return null;
  const mode = buf.readInt8(0);
  if (mode !== 1 && mode !== 2 && mode !== 3) return null;
  const exchangeType = buf.readInt8(1);
  const token = buf.subarray(2, 27).toString('ascii').replace(/\0+$/g, '').trim();
  const seq = Number(buf.readBigInt64LE(27));
  const exchangeTs = Number(buf.readBigInt64LE(35));
  // Price at offset 43 is scaled by 100 for NSE/BSE cash & index segments
  const ltpRaw = Number(buf.readBigInt64LE(43));
  const ltp = ltpRaw / 100;
  if (!token || !Number.isFinite(ltp) || ltp <= 0) return null;
  return { mode, exchangeType, token, seq, exchangeTs, ltp };
}

/**
 * Zero-dependency RFC 6455 WebSocket client with custom HTTP headers
 * tailored for Angel One SmartWebSocket v2 (wss://smartapisocket.angelone.in/smart-stream).
 */
export class AngelSmartWebSocket extends EventEmitter {
  constructor() {
    super();
    this.socket = null;
    this.connected = false;
    this.destroyed = false;
    this.buffer = Buffer.alloc(0);
    this.heartbeatTimer = null;
    this.lastTickAt = 0;
  }

  connect({ jwtToken, apiKey, clientCode, feedToken }) {
    this.close();
    this.destroyed = false;

    const wsKey = crypto.randomBytes(16).toString('base64');
    const authHeader = String(jwtToken || '').startsWith('Bearer ') ? jwtToken : `Bearer ${jwtToken}`;

    const req = https.request({
      host: WS_HOST,
      port: 443,
      path: WS_PATH,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': wsKey,
        'Sec-WebSocket-Version': '13',
        Authorization: authHeader,
        'x-api-key': apiKey,
        'x-client-code': clientCode,
        'x-feed-token': feedToken,
      },
      timeout: 15000,
    });

    req.on('upgrade', (_res, socket, head) => {
      this.socket = socket;
      this.connected = true;
      this.buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);

      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('error', (err) => this.emit('error', err));
      socket.on('close', () => {
        this._cleanup();
        this.emit('close');
      });

      this.heartbeatTimer = setInterval(() => {
        this.sendText('ping');
      }, 25_000);

      this.emit('open');
      if (this.buffer.length) this._parseFrames();
    });

    req.on('response', (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        this.emit('error', new Error(`SmartStream HTTP ${res.statusCode}: ${body.slice(0, 120)}`));
        this.emit('close');
      });
    });

    req.on('error', (err) => {
      this.emit('error', err);
      this.emit('close');
    });

    req.end();
  }

  sendText(text) {
    if (!this.socket || !this.connected) return false;
    try {
      this.socket.write(encodeClientFrame(0x1, Buffer.from(text, 'utf8')));
      return true;
    } catch {
      return false;
    }
  }

  subscribe(tokenList, mode = 1, correlationID = 'bt_live_01') {
    if (!Array.isArray(tokenList) || !tokenList.length) return false;
    return this.sendText(
      JSON.stringify({
        correlationID,
        action: 1,
        params: {
          mode,
          tokenList,
        },
      })
    );
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this._parseFrames();
  }

  _parseFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (isMasked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i & 3];
        payload = unmasked;
      }

      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x2) {
        // Binary market tick
        const tick = parseSmartStreamLtp(payload);
        if (tick) {
          this.lastTickAt = Date.now();
          this.emit('tick', tick);
        }
      } else if (opcode === 0x1) {
        const txt = payload.toString('utf8');
        if (txt !== 'pong') this.emit('message', txt);
      } else if (opcode === 0x9) {
        // Respond to WS Ping with Pong
        if (this.socket && this.connected) {
          try { this.socket.write(encodeClientFrame(0xA, payload)); } catch { /* ignore */ }
        }
      } else if (opcode === 0x8) {
        this.close();
        return;
      }
    }
  }

  _cleanup() {
    this.connected = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.socket) {
      try { this.socket.destroy(); } catch { /* ignore */ }
      this.socket = null;
    }
  }

  close() {
    this.destroyed = true;
    this._cleanup();
  }
}

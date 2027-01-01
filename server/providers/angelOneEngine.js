import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INDICES, SECTORS, STOCKS, OPTION_CHAIN_SYMBOLS } from '../marketUniverse.js';
import { AngelSmartWebSocket } from './angelWebSocket.js';

const ANGEL_BASE = 'https://apiconnect.angelone.in';
const SCRIP_MASTER_URL = 'https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json';
const SCRIP_CACHE_FILE = process.env.VERCEL
  ? '/tmp/angel_scrip_master.json'
  : path.resolve(process.cwd(), 'data', 'angel_scrip_master.json');
const MAX_CACHE_AGE_MS = 18 * 60 * 60 * 1000; // 18 hours

// Known current Angel One SmartAPI index symbol tokens (fallback if scrip master lookup misses)
const DEFAULT_INDEX_TOKENS = {
  'NIFTY 50': { exchange: 'NSE', token: '99926000', tradingsymbol: 'Nifty 50' },
  'BANKNIFTY': { exchange: 'NSE', token: '99926009', tradingsymbol: 'Nifty Bank' },
  'FINNIFTY': { exchange: 'NSE', token: '99926037', tradingsymbol: 'Nifty Fin Service' },
  'SENSEX': { exchange: 'BSE', token: '99919000', tradingsymbol: 'SENSEX' },
  'INDIA VIX': { exchange: 'NSE', token: '99926017', tradingsymbol: 'India VIX' },
};

// Verified Angel One NSE equity tokens — enables instant sub-2s cold starts on Vercel without downloading 35MB Scrip Master
const DEFAULT_EQUITY_TOKENS = {
  RELIANCE: { token: '2885', tradingsymbol: 'RELIANCE-EQ' },
  HDFCBANK: { token: '1333', tradingsymbol: 'HDFCBANK-EQ' },
  ICICIBANK: { token: '4963', tradingsymbol: 'ICICIBANK-EQ' },
  INFY: { token: '1594', tradingsymbol: 'INFY-EQ' },
  TCS: { token: '11536', tradingsymbol: 'TCS-EQ' },
  SBIN: { token: '3045', tradingsymbol: 'SBIN-EQ' },
  AXISBANK: { token: '5900', tradingsymbol: 'AXISBANK-EQ' },
  KOTAKBANK: { token: '1922', tradingsymbol: 'KOTAKBANK-EQ' },
  LT: { token: '11483', tradingsymbol: 'LT-EQ' },
  BHARTIARTL: { token: '10604', tradingsymbol: 'BHARTIARTL-EQ' },
  TATAMOTORS: { token: '3456', tradingsymbol: 'TMPV-EQ' },
  MARUTI: { token: '10999', tradingsymbol: 'MARUTI-EQ' },
  SUNPHARMA: { token: '3351', tradingsymbol: 'SUNPHARMA-EQ' },
  ITC: { token: '1660', tradingsymbol: 'ITC-EQ' },
  HINDUNILVR: { token: '1394', tradingsymbol: 'HINDUNILVR-EQ' },
  BAJFINANCE: { token: '317', tradingsymbol: 'BAJFINANCE-EQ' },
  TATASTEEL: { token: '3499', tradingsymbol: 'TATASTEEL-EQ' },
  ADANIENT: { token: '25', tradingsymbol: 'ADANIENT-EQ' },
  WIPRO: { token: '3787', tradingsymbol: 'WIPRO-EQ' },
  HCLTECH: { token: '7229', tradingsymbol: 'HCLTECH-EQ' },
  TECHM: { token: '13538', tradingsymbol: 'TECHM-EQ' },
  NTPC: { token: '11630', tradingsymbol: 'NTPC-EQ' },
  POWERGRID: { token: '14977', tradingsymbol: 'POWERGRID-EQ' },
  ONGC: { token: '2475', tradingsymbol: 'ONGC-EQ' },
  COALINDIA: { token: '20374', tradingsymbol: 'COALINDIA-EQ' },
  TITAN: { token: '3506', tradingsymbol: 'TITAN-EQ' },
  ASIANPAINT: { token: '236', tradingsymbol: 'ASIANPAINT-EQ' },
  NESTLEIND: { token: '17963', tradingsymbol: 'NESTLEIND-EQ' },
  JSWSTEEL: { token: '11723', tradingsymbol: 'JSWSTEEL-EQ' },
  ULTRACEMCO: { token: '11532', tradingsymbol: 'ULTRACEMCO-EQ' },
  DRREDDY: { token: '881', tradingsymbol: 'DRREDDY-EQ' },
  CIPLA: { token: '694', tradingsymbol: 'CIPLA-EQ' },
  BAJAJFINSV: { token: '16675', tradingsymbol: 'BAJAJFINSV-EQ' },
};

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function base32ToBuffer(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(base32 || '')
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) {
    const val = alphabet.indexOf(ch);
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/**
 * Pure Node.js RFC 6238 TOTP generator (6-digit, 30s period, HMAC-SHA1).
 */
export function generateTOTP(base32Secret, timeMs = Date.now()) {
  const key = base32ToBuffer(base32Secret);
  if (!key.length) throw new Error('Invalid ANGEL_TOTP_SECRET (must be Base32).');
  const counter = Math.floor(timeMs / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function calcEMA(series, period) {
  if (!series.length) return 0;
  const k = 2 / (period + 1);
  let ema = series[0];
  for (let i = 1; i < series.length; i++) ema = series[i] * k + ema * (1 - k);
  return round(ema);
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  if (losses === 0) return 99;
  return round(100 - 100 / (1 + gains / losses), 1);
}

function classifyBuildup(priceChangePct, oiChangePct) {
  if (priceChangePct >= 0 && oiChangePct >= 0) return 'Long Buildup';
  if (priceChangePct < 0 && oiChangePct >= 0) return 'Short Buildup';
  if (priceChangePct >= 0 && oiChangePct < 0) return 'Short Covering';
  return 'Long Unwinding';
}

function parseExpiryDate(expiryStr) {
  // Angel One format examples: "26DEC2026" or "31DEC2026"
  if (!expiryStr) return null;
  const m = /^(\d{2})([A-Z]{3})(\d{4})$/i.exec(String(expiryStr).trim());
  if (!m) return null;
  const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const mon = months[m[2].toUpperCase()];
  if (mon === undefined) return null;
  return new Date(Number(m[3]), mon, Number(m[1]), 15, 30, 0);
}

function formatTimeLabel(date = new Date()) {
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
}

function chunk(arr, size = 45) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export class AngelOneEngine {
  constructor() {
    this.jwtToken = null;
    this.refreshToken = null;
    this.feedToken = null;
    this.ws = new AngelSmartWebSocket();
    this.wsConnected = false;
    this.wsTicks = 0;
    this.wsReconnectTimer = null;
    this.wsOnTick = null;
    this.wsTokenMap = new Map(); // `${exchangeType}:${token}` -> { kind, symbol }
    this.connected = false;
    this.lastError = null;
    this.lastUpdated = 0;
    this.tickCount = 0;
    this.loginInFlight = null;

    this.scripLoaded = false;
    this.eqTokens = new Map(Object.entries(DEFAULT_EQUITY_TOKENS)); // symbol -> { token, tradingsymbol }
    this.idxTokens = new Map(Object.entries(DEFAULT_INDEX_TOKENS));
    this.futTokens = new Map(); // underlying -> { token, tradingsymbol, expiry, lotSize }
    this.optMeta = new Map(); // underlying -> { expiry, lotSize, strikes: Map<strike, { CE, PE }> }

    this.indices = new Map();
    this.stocks = new Map();
    this.sectors = SECTORS.map((s) => ({ name: s.name, changePct: 0 }));
    this.candles = new Map();
    this.optionChains = new Map();
    this.baselineFutOI = new Map();
    this.baselineOptOI = new Map();
    this.histCache = new Map(); // `${symbol}|${tf}` -> { fetchedAt, candles }
    this.optTokenCache = new Map(); // tradingsymbol -> { token, tradingsymbol, expiryLabel } | { missing: true }
    this.optQuoteCache = new Map(); // tradingsymbol -> { fetchedAt, quote }
    this.pcrCache = { fetchedAt: 0, pcr: null, rawSymbol: '' };
    this.greeksCache = new Map(); // `${underlying}:${expiry}` -> { fetchedAt, byKey }
    this.cooldownUntil = 0;

    this._initEmptyState();
  }

  _initEmptyState() {
    for (const idx of INDICES) {
      this.indices.set(idx.symbol, {
        ...idx,
        prevClose: idx.basePrice,
        open: idx.basePrice,
        ltp: 0,
        high: 0,
        low: 0,
        change: 0,
        changePct: 0,
        vwap: 0,
        ema9: 0,
        ema20: 0,
        rsi: 50,
        atr: 0,
        futPrice: null,
        futOI: 0,
        futOIChangePct: 0,
        buildup: 'Long Buildup',
        volume: 0,
        avgVol: 1000000,
      });
      this.candles.set(idx.symbol, []);
    }
    for (const stk of STOCKS) {
      this.stocks.set(stk.symbol, {
        ...stk,
        prevClose: stk.basePrice,
        open: stk.basePrice,
        ltp: 0,
        high: 0,
        low: 0,
        change: 0,
        changePct: 0,
        vwap: 0,
        ema9: 0,
        ema20: 0,
        rsi: 50,
        atr: 0,
        volume: 0,
        volRatio: 1,
        futPrice: 0,
        futOI: 0,
        futOIChangePct: 0,
        buildup: 'Long Buildup',
        trend: 'Neutral',
      });
      this.candles.set(stk.symbol, []);
    }
  }

  _detectLocalIp() {
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const i of list || []) {
        if (i.family === 'IPv4' && !i.internal) return i.address;
      }
    }
    return '192.168.1.1';
  }

  async _resolvePublicIp() {
    if (process.env.ANGEL_PUBLIC_IP && process.env.ANGEL_PUBLIC_IP !== '127.0.0.1') {
      return process.env.ANGEL_PUBLIC_IP.trim();
    }
    if (this._cachedPublicIp) return this._cachedPublicIp;
    try {
      const r = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5000) });
      const ip = (await r.text()).trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
        this._cachedPublicIp = ip;
        return ip;
      }
    } catch {
      // fallback
    }
    return this._detectLocalIp();
  }

  _getCreds(override = null) {
    const apiKey = (override?.apiKey ?? process.env.ANGEL_API_KEY ?? '').trim();
    const clientCode = (override?.clientCode ?? process.env.ANGEL_CLIENT_CODE ?? '').trim();
    const mpin = (override?.mpin ?? process.env.ANGEL_MPIN ?? '').trim();
    const totpSecret = (override?.totpSecret ?? process.env.ANGEL_TOTP_SECRET ?? '').trim();
    const envLocal = (override?.localIp ?? process.env.ANGEL_LOCAL_IP ?? '').trim();
    const localIp = envLocal && envLocal !== '127.0.0.1' ? envLocal : this._detectLocalIp();
    const envPub = (override?.publicIp ?? process.env.ANGEL_PUBLIC_IP ?? '').trim();
    const publicIp = envPub && envPub !== '127.0.0.1' ? envPub : this._cachedPublicIp || localIp;
    const envMac = (override?.mac ?? process.env.ANGEL_MAC_ADDRESS ?? '').trim();
    const mac = envMac && envMac !== '00:00:00:00:00:00' ? envMac : 'fe:ed:fa:ce:10:01';
    return { apiKey, clientCode, mpin, totpSecret, localIp, publicIp, mac };
  }

  _baseHeaders(creds, withAuth = false) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': creds.localIp,
      'X-ClientPublicIP': creds.publicIp,
      'X-MACAddress': creds.mac,
      'X-PrivateKey': creds.apiKey,
    };
    if (withAuth && this.jwtToken) {
      headers.Authorization = `Bearer ${this.jwtToken}`;
    }
    return headers;
  }

  isConfigured() {
    const c = this._getCreds();
    return Boolean(c.apiKey && c.clientCode && c.mpin && c.totpSecret);
  }

  async login(overrideCreds = null) {
    if (this.loginInFlight && !overrideCreds) return this.loginInFlight;

    const task = (async () => {
      await this._resolvePublicIp();
      const creds = this._getCreds(overrideCreds);
      const missing = [];
      if (!creds.apiKey) missing.push('ANGEL_API_KEY');
      if (!creds.clientCode) missing.push('ANGEL_CLIENT_CODE');
      if (!creds.mpin) missing.push('ANGEL_MPIN');
      if (!creds.totpSecret) missing.push('ANGEL_TOTP_SECRET');
      if (missing.length) {
        const msg = `Missing Angel One credentials: ${missing.join(', ')}`;
        this.lastError = msg;
        this.connected = false;
        throw new Error(msg);
      }

      const totp = generateTOTP(creds.totpSecret);
      const res = await fetch(`${ANGEL_BASE}/rest/auth/angelbroking/user/v1/loginByPassword`, {
        method: 'POST',
        headers: this._baseHeaders(creds, false),
        body: JSON.stringify({
          clientcode: creds.clientCode,
          password: creds.mpin,
          totp,
        }),
        signal: AbortSignal.timeout(12000),
      });

      const rawText = await res.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        data = {};
      }
      if (!res.ok || !data?.status || !data?.data?.jwtToken) {
        const snippet = rawText ? rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180) : '';
        const errMsg = data?.message || data?.errorcode || data?.errorCode || `HTTP ${res.status} ${snippet || 'login failed'}`;
        this.lastError = `Angel One login failed: ${errMsg}`;
        this.connected = false;
        throw new Error(this.lastError);
      }

      if (!overrideCreds || overrideCreds._persistSession) {
        this.jwtToken = data.data.jwtToken;
        this.refreshToken = data.data.refreshToken || null;
        this.feedToken = data.data.feedToken || null;
        this.connected = true;
        this.lastError = null;
      }

      return {
        ok: true,
        clientCode: creds.clientCode,
        name: data.data.name || creds.clientCode,
        message: `Connected to Angel One SmartAPI (${creds.clientCode}).`,
      };
    })();

    if (!overrideCreds) {
      this.loginInFlight = task.finally(() => {
        this.loginInFlight = null;
      });
    }
    return task;
  }

  async ensureScripMaster() {
    if (this.scripLoaded) return;

    let rawList = null;
    try {
      const dir = path.dirname(SCRIP_CACHE_FILE);
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(SCRIP_CACHE_FILE)) {
        const stat = fs.statSync(SCRIP_CACHE_FILE);
        if (Date.now() - stat.mtimeMs < MAX_CACHE_AGE_MS) {
          rawList = JSON.parse(fs.readFileSync(SCRIP_CACHE_FILE, 'utf8'));
        }
      }
    } catch {
      rawList = null;
    }

    if (!Array.isArray(rawList)) {
      const res = await fetch(SCRIP_MASTER_URL, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`Failed to fetch Angel One Scrip Master (HTTP ${res.status})`);
      rawList = await res.json();
      try {
        fs.mkdirSync(path.dirname(SCRIP_CACHE_FILE), { recursive: true });
        fs.writeFileSync(SCRIP_CACHE_FILE, JSON.stringify(rawList));
      } catch {
        // non-fatal cache write failure
      }
    }

    const wantedStocks = new Set(STOCKS.map((s) => s.symbol));
    const wantedFno = new Set(OPTION_CHAIN_SYMBOLS.map((c) => c.key));
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    const futCandidates = new Map();
    const optCandidates = new Map();

    for (const item of rawList) {
      const exch = item.exch_seg;
      const sym = String(item.symbol || '');
      const name = String(item.name || '').toUpperCase();
      const inst = String(item.instrumenttype || '');

      // Equities (-EQ on NSE)
      if (exch === 'NSE' && sym.endsWith('-EQ')) {
        const base = sym.slice(0, -3).toUpperCase();
        if (wantedStocks.has(base)) {
          this.eqTokens.set(base, { token: String(item.token), tradingsymbol: sym });
        }
      }

      // Futures (nearest non-expired)
      if (exch === 'NFO' && (inst === 'FUTIDX' || inst === 'FUTSTK')) {
        if (wantedFno.has(name) || wantedStocks.has(name)) {
          const expDate = parseExpiryDate(item.expiry);
          if (expDate && expDate >= now) {
            const list = futCandidates.get(name) || [];
            list.push({
              token: String(item.token),
              tradingsymbol: sym,
              expiry: item.expiry,
              expDate,
              lotSize: Number(item.lotsize) || 1,
            });
            futCandidates.set(name, list);
          }
        }
      }

      // Options (nearest non-expired for supported OPTION_CHAIN_SYMBOLS)
      if (exch === 'NFO' && (inst === 'OPTIDX' || inst === 'OPTSTK') && wantedFno.has(name)) {
        const expDate = parseExpiryDate(item.expiry);
        if (expDate && expDate >= now) {
          const rawStrike = Number(item.strike);
          // Angel One scrip master stores strikes multiplied by 100
          const strike = round(rawStrike / 100, 2);
          const optType = sym.endsWith('CE') ? 'CE' : sym.endsWith('PE') ? 'PE' : null;
          if (!optType || !Number.isFinite(strike)) continue;
          const key = `${name}|${item.expiry}`;
          if (!optCandidates.has(key)) {
            optCandidates.set(key, {
              name,
              expiry: item.expiry,
              expDate,
              lotSize: Number(item.lotsize) || 1,
              strikes: new Map(),
            });
          }
          const bucket = optCandidates.get(key);
          const sEntry = bucket.strikes.get(strike) || {};
          sEntry[optType] = { token: String(item.token), tradingsymbol: sym };
          bucket.strikes.set(strike, sEntry);
        }
      }
    }

    // Pick nearest expiry futures
    for (const [name, list] of futCandidates.entries()) {
      list.sort((a, b) => a.expDate - b.expDate);
      this.futTokens.set(name, list[0]);
    }

    // Pick nearest expiry option chain per symbol
    const nearestOptBySym = new Map();
    for (const bucket of optCandidates.values()) {
      const existing = nearestOptBySym.get(bucket.name);
      if (!existing || bucket.expDate < existing.expDate) {
        nearestOptBySym.set(bucket.name, bucket);
      }
    }
    this.optMeta = nearestOptBySym;
    this.scripLoaded = true;
  }

  async _fetchQuotes(exchangeTokens, retry = true) {
    if (!this.jwtToken) await this.login();
    const creds = this._getCreds();

    const cleanTokens = {};
    for (const [ex, list] of Object.entries(exchangeTokens)) {
      if (list && list.length) cleanTokens[ex] = [...new Set(list.map(String))];
    }
    if (!Object.keys(cleanTokens).length) return [];

    const results = [];
    // Angel One allows up to 50 tokens per request across exchanges
    const flat = [];
    for (const [ex, tokens] of Object.entries(cleanTokens)) {
      for (const tok of tokens) flat.push({ ex, tok });
    }

    const chunks = chunk(flat, 50);
    for (let ci = 0; ci < chunks.length; ci++) {
      if (ci > 0) await new Promise((r) => setTimeout(r, 1100));
      const part = chunks[ci];
      const bodyMap = {};
      for (const { ex, tok } of part) {
        if (!bodyMap[ex]) bodyMap[ex] = [];
        bodyMap[ex].push(tok);
      }
      const res = await fetch(`${ANGEL_BASE}/rest/secure/angelbroking/market/v1/quote/`, {
        method: 'POST',
        headers: this._baseHeaders(creds, true),
        body: JSON.stringify({ mode: 'FULL', exchangeTokens: bodyMap }),
        signal: AbortSignal.timeout(12000),
      });
      const data = await res.json().catch(() => ({}));
      const errCode = String(data?.errorcode || data?.errorCode || '');
      const errMsg = String(data?.message || '');
      const isAuthErr =
        res.status === 401 ||
        errCode === 'AG8001' ||
        errCode === 'AB1010' ||
        errCode === 'AB1007' ||
        /invalid token|token expired|session expired|unauthorized/i.test(errMsg);
      if (isAuthErr && retry) {
        this.jwtToken = null;
        await new Promise((r) => setTimeout(r, 1200));
        await this.login();
        return this._fetchQuotes(exchangeTokens, false);
      }
      if (!res.ok || !data?.status) {
        const msg = errMsg || errCode || `Quote API HTTP ${res.status}`;
        if (res.status === 403 || res.status === 429 || /rate|exceed/i.test(msg)) {
          this.cooldownUntil = Date.now() + 60_000;
        }
        throw new Error(msg);
      }
      if (Array.isArray(data?.data?.fetched)) {
        results.push(...data.data.fetched);
      }
    }
    return results;
  }

  _appendCandle(symbol, price, vwap, volume, ts) {
    const series = this.candles.get(symbol);
    if (!series) return;
    const label = formatTimeLabel(ts);
    const prev = series.length ? series[series.length - 1] : null;
    const open = round(prev ? prev.close : price);
    const close = round(price);
    series.push({
      t: ts.getTime(),
      time: label,
      open,
      high: round(Math.max(open, close)),
      low: round(Math.min(open, close)),
      close,
      price: close,
      vwap: round(vwap || close),
      volume: Number(volume) || 0,
      ema9: close,
      ema20: close,
    });
    if (series.length > 160) series.shift();
    const closes = series.map((p) => p.close);
    const ema9 = calcEMA(closes, 9);
    const ema20 = calcEMA(closes, 20);
    series[series.length - 1].ema9 = ema9;
    series[series.length - 1].ema20 = ema20;
    const rsi = calcRSI(closes, 14);
    return { ema9, ema20, rsi };
  }

  /**
   * Fetches real Angel One historical OHLCV candles via /historical/v1/getCandleData
   * for timeframes: 1m | 5m | 15m | 1D.
   */
  async getHistoricalCandles(symbol = 'NIFTY 50', tf = '5m', daysBackOverride = null) {
    if (!this.idxTokens.has(symbol) && !this.eqTokens.has(symbol)) {
      await this.ensureScripMaster();
    }
    if (!this.jwtToken) await this.login();
    const creds = this._getCreds();

    const normTf = String(tf || '5m').toUpperCase();
    const intervalMap = {
      '1M': { interval: 'ONE_MINUTE', daysBack: 2, ttl: 10_000, stepMs: 60_000 },
      '5M': { interval: 'FIVE_MINUTE', daysBack: 3, ttl: 15_000, stepMs: 300_000 },
      '15M': { interval: 'FIFTEEN_MINUTE', daysBack: 7, ttl: 30_000, stepMs: 900_000 },
      '1D': { interval: 'ONE_DAY', daysBack: 120, ttl: 300_000, stepMs: 86_400_000 },
    };
    const baseCfg = intervalMap[normTf] || intervalMap['5M'];
    const isBacktest = Boolean(daysBackOverride && daysBackOverride > baseCfg.daysBack);
    const cfg = {
      interval: baseCfg.interval,
      daysBack: isBacktest ? Math.min(35, Number(daysBackOverride)) : baseCfg.daysBack,
      ttl: isBacktest ? 180_000 : baseCfg.ttl,
    };
    const cacheKey = isBacktest ? `${symbol}|${normTf}|BT${cfg.daysBack}` : `${symbol}|${normTf}`;
    const cached = this.histCache.get(cacheKey);
    const liveObj = this.indices.get(symbol) || this.stocks.get(symbol);
    const liveLtp = liveObj?.ltp > 0 ? liveObj.ltp : 0;

    // Overlay real-time LTP onto the rightmost candle AND roll a fresh IST bucket when crossing 1m/5m/15m boundaries!
    const applyLiveTip = (bars) => {
      if (!bars || !bars.length || !liveLtp) return bars;
      const cloned = bars.map((b, i) => (i === bars.length - 1 ? { ...b } : b));
      let last = cloned[cloned.length - 1];
      if (!isBacktest && normTf !== '1D' && baseCfg.stepMs) {
        const nowMs = Date.now();
        const istParts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).formatToParts(new Date(nowMs));
        const hm = {};
        for (const p of istParts) hm[p.type] = p.value;
        const minsNow = Number(hm.hour || 0) * 60 + Number(hm.minute || 0);
        const bucketMs = Math.floor(nowMs / baseCfg.stepMs) * baseCfg.stepMs;
        if (minsNow >= 9 * 60 + 15 && minsNow <= 15 * 60 + 30 && bucketMs > last.t && bucketMs - last.t <= baseCfg.stepMs * 3) {
          const tsLabel = new Date(bucketMs).toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
            timeZone: 'Asia/Kolkata',
          });
          last = {
            t: bucketMs,
            time: tsLabel,
            open: round(last.close),
            high: round(Math.max(last.close, liveLtp)),
            low: round(Math.min(last.close, liveLtp)),
            close: round(liveLtp),
            price: round(liveLtp),
            vwap: last.vwap || round(liveLtp),
            ema9: last.ema9 || round(liveLtp),
            ema20: last.ema20 || round(liveLtp),
            volume: 0,
          };
          cloned.push(last);
        }
      }
      last.close = round(liveLtp);
      last.price = round(liveLtp);
      last.high = round(Math.max(last.high, liveLtp));
      last.low = round(Math.min(last.low, liveLtp));
      const closes = cloned.map((b) => b.close);
      last.ema9 = calcEMA(closes, 9);
      last.ema20 = calcEMA(closes, 20);
      return cloned;
    };

    if (cached && Date.now() - cached.fetchedAt < cfg.ttl) {
      return applyLiveTip(cached.candles);
    }

    const idxInfo = this.idxTokens.get(symbol);
    const eqInfo = this.eqTokens.get(symbol);
    const exchange = idxInfo ? idxInfo.exchange : 'NSE';
    const symboltoken = idxInfo ? idxInfo.token : eqInfo?.token;
    if (!symboltoken) return this.getCandles(symbol);

    const fmtDate = (d) => {
      const p = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(d);
      const m = {};
      for (const x of p) m[x.type] = x.value;
      return `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute}`;
    };

    const now = new Date();
    const from = new Date(now.getTime() - cfg.daysBack * 24 * 60 * 60 * 1000);

    const res = await fetch(`${ANGEL_BASE}/rest/secure/angelbroking/historical/v1/getCandleData`, {
      method: 'POST',
      headers: this._baseHeaders(creds, true),
      body: JSON.stringify({
        exchange,
        symboltoken,
        interval: cfg.interval,
        fromdate: fmtDate(from),
        todate: fmtDate(now),
      }),
      signal: AbortSignal.timeout(12000),
    });

    const data = await res.json().catch(() => ({}));
    const hErrCode = String(data?.errorcode || data?.errorCode || '');
    const hErrMsg = String(data?.message || '');
    if (
      res.status === 401 ||
      hErrCode === 'AG8001' ||
      hErrCode === 'AB1010' ||
      /invalid token|token expired|session expired/i.test(hErrMsg)
    ) {
      this.jwtToken = null;
    }
    if (!res.ok || !data?.status || !Array.isArray(data?.data) || !data.data.length) {
      // NEVER replace real historical candles with 3-second poll ticks! Return stale cache + live LTP tip instead.
      if (cached?.candles?.length) return applyLiveTip(cached.candles);
      return [];
    }

    // Filter out bogus Angel One post-close prints (e.g., 15:35 settlement ticks outside 09:15–15:30 IST)
    const getIstMeta = (ts) => {
      const ps = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(ts);
      const m = {};
      for (const p of ps) m[p.type] = p.value;
      return { dateKey: `${m.year}-${m.month}-${m.day}`, mins: Number(m.hour || 0) * 60 + Number(m.minute || 0) };
    };

    const cleanedRaw =
      normTf === '1D'
        ? data.data
        : data.data.filter((row) => {
            const { mins } = getIstMeta(new Date(row[0]));
            return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
          });

    // For live intraday chart (not backtest), keep ONLY today's clean session when enough bars exist (removes ugly overnight gap!)
    let selectedRaw = isBacktest ? cleanedRaw.slice(-2200) : cleanedRaw.slice(-120);
    if (!isBacktest && (normTf === '1M' || normTf === '5M' || normTf === '15M') && cleanedRaw.length) {
      const todayKey = getIstMeta(new Date()).dateKey;
      const todayOnly = cleanedRaw.filter((row) => getIstMeta(new Date(row[0])).dateKey === todayKey);
      const minBars = normTf === '15M' ? 5 : 8;
      if (todayOnly.length >= minBars) {
        selectedRaw = normTf === '1M' ? todayOnly.slice(-120) : todayOnly;
      }
    }

    // Parse [timestamp, open, high, low, close, volume]
    let cumPV = 0;
    let cumV = 0;
    const raw = selectedRaw;
    const closes = [];
    const out = raw.map((row) => {
      const ts = new Date(row[0]);
      const open = round(row[1]);
      const high = round(row[2]);
      const low = round(row[3]);
      const close = round(row[4]);
      const volume = Number(row[5]) || 0;
      const typ = (high + low + close) / 3;
      const effVol = Math.max(volume, 1);
      cumPV += typ * effVol;
      cumV += effVol;
      closes.push(close);
      const timeLabel = normTf === '1D'
        ? ts.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
        : ts.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
      return {
        t: ts.getTime(),
        time: timeLabel,
        open,
        high,
        low,
        close,
        price: close,
        vwap: round(cumPV / cumV),
        ema9: calcEMA(closes, 9),
        ema20: calcEMA(closes, 20),
        volume,
      };
    });

    this.histCache.set(cacheKey, { fetchedAt: Date.now(), candles: out });

    // Sync real intraday indicators (VWAP, EMA9, EMA20, RSI) onto the live index/stock object
    if (!isBacktest && normTf === '5M' && liveObj && out.length >= 15) {
      const lastBar = out[out.length - 1];
      const allCloses = out.map((b) => b.close);
      if (lastBar.vwap > 0) liveObj.vwap = lastBar.vwap;
      liveObj.ema9 = calcEMA(allCloses, 9);
      liveObj.ema20 = calcEMA(allCloses, 20);
      liveObj.rsi = calcRSI(allCloses, 14);
      liveObj._histSynced = true;
    }

    return applyLiveTip(out);
  }

  async poll(opts = {}) {
    const fastMode = Boolean(opts.fast);
    if (Date.now() < this.cooldownUntil && this.tickCount > 0) {
      return { ok: true, throttled: true };
    }
    try {
      if (!fastMode) await this.ensureScripMaster();
      if (!this.jwtToken) await this.login();

      const nseTokens = [];
      const bseTokens = [];
      const nfoTokens = [];
      const tokenToTarget = new Map();

      for (const [sym, info] of this.idxTokens.entries()) {
        if (info.exchange === 'BSE') bseTokens.push(info.token);
        else nseTokens.push(info.token);
        tokenToTarget.set(`${info.exchange}:${info.token}`, { kind: 'INDEX', symbol: sym });
      }
      for (const [sym, info] of this.eqTokens.entries()) {
        nseTokens.push(info.token);
        tokenToTarget.set(`NSE:${info.token}`, { kind: 'STOCK', symbol: sym });
      }
      for (const [sym, info] of this.futTokens.entries()) {
        nfoTokens.push(info.token);
        tokenToTarget.set(`NFO:${info.token}`, { kind: 'FUT', symbol: sym });
      }

      const fetched = await this._fetchQuotes({ NSE: nseTokens, BSE: bseTokens, NFO: nfoTokens });
      const now = new Date();
      this.tickCount += 1;

      for (const q of fetched) {
        const key = `${q.exchange}:${q.symbolToken}`;
        const target = tokenToTarget.get(key);
        if (!target) continue;

        const ltp = round(q.ltp);
        const close = round(q.close || ltp);
        const change = round(q.netChange ?? ltp - close);
        const changePct = round(q.percentChange ?? (close ? ((ltp - close) / close) * 100 : 0), 2);
        const vwap = round(q.avgPrice || ltp);
        const high = round(q.high || ltp);
        const low = round(q.low || ltp);
        const open = round(q.open || ltp);
        const vol = Number(q.tradeVolume) || 0;

        if (target.kind === 'INDEX') {
          const idx = this.indices.get(target.symbol);
          if (!idx) continue;
          const prevVol = idx.volume || vol;
          idx.ltp = ltp;
          idx.open = open;
          idx.high = high;
          idx.low = low;
          idx.prevClose = close;
          idx.change = change;
          idx.changePct = changePct;
          idx.volume = vol;
          const ind = this._appendCandle(idx.symbol, ltp, vwap, Math.max(0, vol - prevVol), now);
          // Only overwrite indicators from tick buffer if real 5m historical candles haven't synced yet
          if (!idx._histSynced) {
            idx.vwap = vwap;
            if (ind) {
              idx.ema9 = ind.ema9;
              idx.ema20 = ind.ema20;
              idx.rsi = ind.rsi;
            }
          }
          idx.atr = round(Math.max(ltp * 0.004, (high - low) / 2.2));
        } else if (target.kind === 'STOCK') {
          const stk = this.stocks.get(target.symbol);
          if (!stk) continue;
          const prevVol = stk.volume || vol;
          stk.ltp = ltp;
          stk.open = open;
          stk.high = high;
          stk.low = low;
          stk.prevClose = close;
          stk.change = change;
          stk.changePct = changePct;
          stk.vwap = vwap;
          stk.volume = vol;
          stk.volRatio = stk.avgVol ? round(vol / Math.max(1, stk.avgVol * 0.5), 2) : 1;
          const ind = this._appendCandle(stk.symbol, ltp, vwap, Math.max(0, vol - prevVol), now);
          if (ind) {
            stk.ema9 = ind.ema9;
            stk.ema20 = ind.ema20;
            stk.rsi = ind.rsi;
          }
          stk.atr = round(Math.max(ltp * 0.008, (high - low) / 2.2));
          if (stk.ltp > stk.vwap && stk.ema9 >= stk.ema20 && stk.rsi >= 55) stk.trend = 'Strong Bull';
          else if (stk.ltp > stk.vwap && stk.changePct >= 0) stk.trend = 'Bullish';
          else if (stk.ltp < stk.vwap && stk.ema9 <= stk.ema20 && stk.rsi <= 45) stk.trend = 'Strong Bear';
          else if (stk.ltp < stk.vwap && stk.changePct < 0) stk.trend = 'Bearish';
          else stk.trend = 'Consolidation';
        } else if (target.kind === 'FUT') {
          const oi = Number(q.opnInterest) || 0;
          if (!this.baselineFutOI.has(target.symbol) && oi > 0) {
            this.baselineFutOI.set(target.symbol, oi);
          }
          const baseOI = this.baselineFutOI.get(target.symbol) || oi || 1;
          const oiChgPct = oi > 0 ? round(((oi - baseOI) / baseOI) * 100, 2) : 0;

          const idxObj = this.indices.get(target.symbol === 'NIFTY' ? 'NIFTY 50' : target.symbol);
          if (idxObj) {
            idxObj.futPrice = ltp;
            idxObj.futOI = oi;
            idxObj.futOIChangePct = oiChgPct;
            idxObj.buildup = classifyBuildup(changePct, oiChgPct);
          }
          const stkObj = this.stocks.get(target.symbol);
          if (stkObj) {
            stkObj.futPrice = ltp;
            stkObj.futOI = oi;
            stkObj.futOIChangePct = oiChgPct;
            stkObj.buildup = classifyBuildup(changePct, oiChgPct);
          }
        }
      }

      // Recompute sectors
      const sectorBuckets = new Map();
      for (const s of this.stocks.values()) {
        if (!s.ltp) continue;
        const secKey =
          s.sector === 'Banking' ? 'NIFTY BANK'
          : s.sector === 'IT' ? 'NIFTY IT'
          : s.sector === 'Auto' ? 'NIFTY AUTO'
          : s.sector === 'Pharma' ? 'NIFTY PHARMA'
          : s.sector === 'Energy' ? 'NIFTY ENERGY'
          : s.sector === 'FMCG' ? 'NIFTY FMCG'
          : s.sector === 'Metal' ? 'NIFTY METAL'
          : 'NIFTY REALTY';
        if (!sectorBuckets.has(secKey)) sectorBuckets.set(secKey, []);
        sectorBuckets.get(secKey).push(s.changePct);
      }
      this.sectors = SECTORS.map((sec) => {
        const vals = sectorBuckets.get(sec.name);
        if (vals?.length) return { name: sec.name, changePct: round(vals.reduce((a, b) => a + b, 0) / vals.length, 2) };
        return { name: sec.name, changePct: 0 };
      });

      // Refresh 1 option chain alternately after a polite 1.2s pause (Angel One allows ~1 req/sec on /quote/)
      if (!fastMode) {
        await new Promise((r) => setTimeout(r, 1200));
        const ocSym = this.tickCount % 2 === 1 ? 'NIFTY' : 'BANKNIFTY';
        await this.fetchOptionChain(ocSym).catch(() => {});

        // Keep NIFTY 50 & BANKNIFTY real 5m VWAP/EMA/RSI synced (avoids flat RSI=50 on fresh restarts!)
        if (this.tickCount % 3 === 1) {
          await new Promise((r) => setTimeout(r, 400));
          await this.getHistoricalCandles('NIFTY 50', '5m').catch(() => {});
        } else if (this.tickCount % 3 === 2) {
          await new Promise((r) => setTimeout(r, 400));
          await this.getHistoricalCandles('BANKNIFTY', '5m').catch(() => {});
        }
      }

      this.connected = true;
      this.lastError = null;
      this.lastUpdated = now.getTime();
      return { ok: true };
    } catch (err) {
      const msg = err.message || 'Angel One polling error';
      if (/invalid token|token expired|session expired|AG8001|AB1010/i.test(msg)) {
        this.jwtToken = null;
      }
      const isRateLimit = /403|429|rate|exceed/i.test(msg);
      if (isRateLimit) {
        this.cooldownUntil = Date.now() + 60_000;
      }
      // Keep showing real cached quotes instead of flashing red during brief rate-limit backoff
      if (isRateLimit && this.tickCount > 0) {
        this.lastError = null;
        this.connected = true;
        return { ok: true, throttled: true };
      }
      this.wsConnected = false;
      this.lastError = msg;
      return { ok: false, error: this.lastError };
    }
  }

  /**
   * Starts real-time tick-by-tick Angel One SmartWebSocket v2 stream (zero polling delay).
   */
  async startWebSocket(onTick) {
    if (onTick) this.wsOnTick = onTick;
    if (process.env.VERCEL) return false;
    if (!this.jwtToken || !this.feedToken) {
      await this.login().catch(() => {});
    }
    if (!this.jwtToken || !this.feedToken) return false;

    const creds = this._getCreds();
    this.wsTokenMap.clear();
    const nseTokens = [];
    const bseTokens = [];
    const nfoTokens = [];

    for (const [sym, info] of this.idxTokens.entries()) {
      const exType = info.exchange === 'BSE' ? 3 : 1;
      if (exType === 3) bseTokens.push(info.token);
      else nseTokens.push(info.token);
      this.wsTokenMap.set(`${exType}:${info.token}`, { kind: 'INDEX', symbol: sym });
    }
    for (const [sym, info] of this.eqTokens.entries()) {
      nseTokens.push(info.token);
      this.wsTokenMap.set(`1:${info.token}`, { kind: 'STOCK', symbol: sym });
    }
    for (const [sym, info] of this.futTokens.entries()) {
      nfoTokens.push(info.token);
      this.wsTokenMap.set(`2:${info.token}`, { kind: 'FUT', symbol: sym });
    }

    this.ws.removeAllListeners();
    this.ws.on('open', () => {
      this.wsConnected = true;
      const tokenList = [];
      if (nseTokens.length) tokenList.push({ exchangeType: 1, tokens: nseTokens });
      if (bseTokens.length) tokenList.push({ exchangeType: 3, tokens: bseTokens });
      if (nfoTokens.length) tokenList.push({ exchangeType: 2, tokens: nfoTokens });
      this.ws.subscribe(tokenList, 1, 'bt_stream_v2');
    });

    this.ws.on('tick', (t) => {
      const target = this.wsTokenMap.get(`${t.exchangeType}:${t.token}`);
      if (!target) return;
      const ltp = round(t.ltp);
      this.wsTicks += 1;
      this.lastUpdated = Date.now();
      this.connected = true;

      if (target.kind === 'INDEX') {
        const idx = this.indices.get(target.symbol);
        if (!idx) return;
        idx.ltp = ltp;
        if (idx.high > 0) idx.high = Math.max(idx.high, ltp);
        if (idx.low > 0) idx.low = Math.min(idx.low, ltp);
        if (idx.prevClose > 0) {
          idx.change = round(ltp - idx.prevClose);
          idx.changePct = round(((ltp - idx.prevClose) / idx.prevClose) * 100, 2);
        }
      } else if (target.kind === 'STOCK') {
        const stk = this.stocks.get(target.symbol);
        if (!stk) return;
        stk.ltp = ltp;
        if (stk.high > 0) stk.high = Math.max(stk.high, ltp);
        if (stk.low > 0) stk.low = Math.min(stk.low, ltp);
        if (stk.prevClose > 0) {
          stk.change = round(ltp - stk.prevClose);
          stk.changePct = round(((ltp - stk.prevClose) / stk.prevClose) * 100, 2);
        }
      } else if (target.kind === 'FUT') {
        const idxObj = this.indices.get(target.symbol === 'NIFTY' ? 'NIFTY 50' : target.symbol);
        if (idxObj) idxObj.futPrice = ltp;
        const stkObj = this.stocks.get(target.symbol);
        if (stkObj) stkObj.futPrice = ltp;
      }

      if (this.wsOnTick) this.wsOnTick(target.symbol, ltp);
    });

    this.ws.on('error', () => {
      this.wsConnected = false;
    });

    this.ws.on('close', () => {
      this.wsConnected = false;
      if (this.wsReconnectTimer) clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = setTimeout(() => {
        if (this.wsOnTick) this.startWebSocket().catch(() => {});
      }, 5000);
    });

    this.ws.connect({
      jwtToken: this.jwtToken,
      apiKey: creds.apiKey,
      clientCode: creds.clientCode,
      feedToken: this.feedToken,
    });
    return true;
  }

  stopWebSocket() {
    this.wsOnTick = null;
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    this.ws.close();
    this.wsConnected = false;
  }

  async fetchOptionChain(symbolKey = 'NIFTY') {
    const key = symbolKey.toUpperCase();
    const cfg = OPTION_CHAIN_SYMBOLS.find((c) => c.key === key);
    if (!cfg) return null;
    await this.ensureScripMaster();
    const meta = this.optMeta.get(key);
    const spotObj = this.indices.get(cfg.spotSymbol) || this.stocks.get(cfg.spotSymbol);
    if (!meta || !spotObj || !spotObj.ltp) return this.optionChains.get(key) || null;

    const spot = spotObj.ltp;
    const allStrikes = Array.from(meta.strikes.keys()).sort((a, b) => a - b);
    if (!allStrikes.length) return null;

    // Pick closest ATM strike and take ±7 strikes around it
    let atmIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < allStrikes.length; i++) {
      const diff = Math.abs(allStrikes[i] - spot);
      if (diff < bestDiff) {
        bestDiff = diff;
        atmIdx = i;
      }
    }
    const start = Math.max(0, atmIdx - 7);
    const end = Math.min(allStrikes.length, atmIdx + 8);
    const selectedStrikes = allStrikes.slice(start, end);
    const atmStrike = allStrikes[atmIdx];

    const tokens = [];
    const lookup = new Map();
    for (const st of selectedStrikes) {
      const pair = meta.strikes.get(st);
      if (pair?.CE) {
        tokens.push(pair.CE.token);
        lookup.set(pair.CE.token, { strike: st, side: 'ce' });
      }
      if (pair?.PE) {
        tokens.push(pair.PE.token);
        lookup.set(pair.PE.token, { strike: st, side: 'pe' });
      }
    }

    const fetched = await this._fetchQuotes({ NFO: tokens });
    const rowMap = new Map();
    for (const st of selectedStrikes) {
      rowMap.set(st, {
        strike: st,
        isATM: st === atmStrike,
        ce: { ltp: 0, changePct: 0, delta: 0, iv: 0, oi: 0, oiChangePct: 0, buildup: 'Neutral' },
        pe: { ltp: 0, changePct: 0, delta: 0, iv: 0, oi: 0, oiChangePct: 0, buildup: 'Neutral' },
      });
    }

    let totalCallOI = 0;
    let totalPutOI = 0;

    for (const q of fetched) {
      const info = lookup.get(String(q.symbolToken));
      if (!info) continue;
      const row = rowMap.get(info.strike);
      if (!row) continue;
      const oi = Number(q.opnInterest) || 0;
      const baseKey = `${key}:${info.strike}:${info.side}`;
      if (!this.baselineOptOI.has(baseKey) && oi > 0) this.baselineOptOI.set(baseKey, oi);
      const baseOI = this.baselineOptOI.get(baseKey) || oi || 1;
      const oiChgPct = oi > 0 ? round(((oi - baseOI) / baseOI) * 100, 1) : 0;
      const chgPct = round(q.percentChange || 0, 1);

      row[info.side] = {
        ltp: round(q.ltp),
        changePct: chgPct,
        delta: info.side === 'ce' ? round(Math.max(0.05, Math.min(0.95, 0.5 + (spot - info.strike) / Math.max(spot * 0.04, 1))), 2)
          : round(Math.max(-0.95, Math.min(-0.05, -0.5 + (spot - info.strike) / Math.max(spot * 0.04, 1))), 2),
        iv: 0, // SmartAPI quote endpoint doesn't provide IV; wire Greeks endpoint if desired
        oi,
        oiChangePct: oiChgPct,
        buildup: classifyBuildup(chgPct, oiChgPct),
      };
      if (info.side === 'ce') totalCallOI += oi;
      else totalPutOI += oi;
    }

    const rows = Array.from(rowMap.values()).sort((a, b) => a.strike - b.strike);
    let maxPain = atmStrike;
    let minPain = Infinity;
    for (const cand of rows) {
      let pain = 0;
      for (const r of rows) {
        if (cand.strike > r.strike) pain += (cand.strike - r.strike) * r.ce.oi;
        if (cand.strike < r.strike) pain += (r.strike - cand.strike) * r.pe.oi;
      }
      if (pain < minPain) {
        minPain = pain;
        maxPain = cand.strike;
      }
    }

    const maxCallRow = rows.reduce((a, b) => (b.ce.oi > a.ce.oi ? b : a), rows[0]);
    const maxPutRow = rows.reduce((a, b) => (b.pe.oi > a.pe.oi ? b : a), rows[0]);
    const pcr = totalCallOI > 0 ? round(totalPutOI / totalCallOI, 2) : 0;

    const chain = {
      symbol: key,
      label: cfg.label,
      expiry: meta.expiry,
      lotSize: meta.lotSize,
      strikeStep: cfg.strikeStep,
      spot,
      spotChangePct: spotObj.changePct,
      futPrice: spotObj.futPrice,
      basis: spotObj.futPrice ? round(spotObj.futPrice - spot, 2) : 0,
      atmStrike,
      atmIv: 0,
      pcr,
      maxPain,
      resistanceStrike: maxCallRow?.strike || atmStrike,
      supportStrike: maxPutRow?.strike || atmStrike,
      totalCallOI,
      totalPutOI,
      sentiment: pcr >= 1.15 ? 'Bullish' : pcr > 0 && pcr <= 0.85 ? 'Bearish' : 'Neutral',
      rows,
    };
    this.optionChains.set(key, chain);
    return chain;
  }

  getOptionChain(symbolKey = 'NIFTY') {
    const key = symbolKey.toUpperCase();
    return this.optionChains.get(key) || null;
  }

  getCandles(symbol = 'NIFTY 50') {
    return this.candles.get(symbol) || [];
  }

  getLivePrice(symbol, optionStrike = null, optionType = null) {
    if (optionStrike && optionType) {
      const chain = this.optionChains.get(symbol.toUpperCase());
      const row = chain?.rows?.find((r) => r.strike === Number(optionStrike));
      if (row) return optionType === 'CE' ? row.ce.ltp : row.pe.ltp;
    }
    if (this.indices.has(symbol)) return this.indices.get(symbol).ltp || null;
    if (this.stocks.has(symbol)) return this.stocks.get(symbol).ltp || null;
    return null;
  }

  getFuturesScreener() {
    const list = [];
    for (const idx of this.indices.values()) {
      if (!idx.fno || !idx.futPrice) continue;
      list.push({
        symbol: idx.short,
        type: 'Index Fut',
        spot: idx.ltp,
        futPrice: idx.futPrice,
        basis: round(idx.futPrice - idx.ltp, 2),
        changePct: idx.changePct,
        oi: idx.futOI,
        oiChangePct: idx.futOIChangePct,
        buildup: idx.buildup,
        lotSize: this.futTokens.get(idx.short)?.lotSize || idx.lotSize,
      });
    }
    for (const s of this.stocks.values()) {
      if (!s.futPrice) continue;
      list.push({
        symbol: s.symbol,
        type: 'Stock Fut',
        spot: s.ltp,
        futPrice: s.futPrice,
        basis: round(s.futPrice - s.ltp, 2),
        changePct: s.changePct,
        oi: s.futOI,
        oiChangePct: s.futOIChangePct,
        buildup: s.buildup,
        lotSize: this.futTokens.get(s.symbol)?.lotSize || s.lotSize,
      });
    }
    return list.sort((a, b) => Math.abs(b.oiChangePct) - Math.abs(a.oiChangePct));
  }

  getNextWeeklyExpiryIST(nowMs = Date.now(), daysShift = 0) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(nowMs));
    const m = {};
    for (const p of parts) m[p.type] = p.value;
    const istMidnightUtc = Date.UTC(Number(m.year), Number(m.month) - 1, Number(m.day));
    const istDay = new Date(istMidnightUtc).getUTCDay(); // 0=Sun, 2=Tue
    const istMins = Number(m.hour || 0) * 60 + Number(m.minute || 0);
    // NSE NIFTY 50 weekly expiry is every Tuesday (shifted from Thursday in Sep 2025)
    let daysAhead = (2 - istDay + 7) % 7;
    if (daysAhead === 0 && istMins >= 15 * 60 + 30) daysAhead = 7;
    const targetMs = istMidnightUtc + (daysAhead + daysShift) * 86_400_000;
    const dt = new Date(targetMs);
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const mon = months[dt.getUTCMonth()];
    const yy = String(dt.getUTCFullYear()).slice(-2);
    const exactDays = Math.max(0.35, daysAhead + daysShift + Math.max(0, (15 * 60 + 30 - istMins) / 1440));
    return {
      code: `${dd}${mon}${yy}`,
      label: `${dd} ${mon} ${dt.getUTCFullYear()}`,
      daysToExpiry: round(exactDays, 2),
    };
  }

  async getLiveOptionQuote(underlying = 'NIFTY', strike, optionType = 'CE') {
    if (!this.jwtToken) return null;
    const normStrike = Math.round(Number(strike));
    const normType = String(optionType || 'CE').toUpperCase() === 'PE' ? 'PE' : 'CE';
    if (!Number.isFinite(normStrike) || normStrike <= 0) return null;

    const exp = this.getNextWeeklyExpiryIST(Date.now(), 0);
    const cacheKey = `${underlying}:${exp.code}:${normStrike}:${normType}`;
    const cachedQ = this.optQuoteCache.get(cacheKey);
    if (cachedQ && Date.now() - cachedQ.fetchedAt < 18_000) return cachedQ.quote;

    try {
      // Check loaded Scrip Master first (Docker mode)
      let tokenInfo = null;
      const meta = this.optMeta.get(underlying);
      const fromMeta = meta?.strikes?.get(normStrike)?.[normType];
      if (fromMeta?.token) {
        tokenInfo = {
          token: fromMeta.token,
          tradingsymbol: fromMeta.tradingsymbol || `${underlying}${exp.code}${normStrike}${normType}`,
          expiryLabel: meta.expiry || exp.label,
        };
      }

      // Fast Vercel mode: resolve exact option token via Angel One searchScrip (zero 35MB download)
      if (!tokenInfo) {
        const creds = this._getCreds();
        const trySymbols = [
          { sym: `${underlying}${exp.code}${normStrike}${normType}`, label: exp.label },
          // Fallback to Monday if Tuesday is a trading holiday
          { sym: `${underlying}${this.getNextWeeklyExpiryIST(Date.now(), -1).code}${normStrike}${normType}`, label: this.getNextWeeklyExpiryIST(Date.now(), -1).label },
        ];
        for (const cand of trySymbols) {
          const hit = this.optTokenCache.get(cand.sym);
          if (hit?.token) {
            tokenInfo = hit;
            break;
          }
          if (hit?.missing) continue;
          const r = await fetch(`${ANGEL_BASE}/rest/secure/angelbroking/order/v1/searchScrip`, {
            method: 'POST',
            headers: this._baseHeaders(creds, true),
            body: JSON.stringify({ exchange: 'NFO', searchscrip: cand.sym }),
            signal: AbortSignal.timeout(7000),
          });
          if (!r.ok) continue;
          const j = await r.json();
          const row = Array.isArray(j?.data)
            ? j.data.find((x) => x.tradingsymbol === cand.sym) || j.data[0]
            : null;
          if (row?.symboltoken) {
            tokenInfo = {
              token: String(row.symboltoken),
              tradingsymbol: row.tradingsymbol || cand.sym,
              expiryLabel: cand.label,
            };
            this.optTokenCache.set(cand.sym, tokenInfo);
            break;
          }
          this.optTokenCache.set(cand.sym, { missing: true });
        }
      }

      if (!tokenInfo?.token) return null;
      const quotes = await this._fetchQuotes({ NSE: [], BSE: [], NFO: [tokenInfo.token] });
      const q = quotes.find((x) => String(x.symbolToken) === String(tokenInfo.token));
      if (!q || !Number(q.ltp)) return null;

      const out = {
        ltp: round(q.ltp),
        open: round(q.open || q.ltp),
        high: round(q.high || q.ltp),
        low: round(q.low || q.ltp),
        close: round(q.close || q.ltp),
        oi: Number(q.opnInterest) || 0,
        tradingsymbol: tokenInfo.tradingsymbol,
        expiryLabel: tokenInfo.expiryLabel,
        token: tokenInfo.token,
        isLive: true,
      };
      this.optQuoteCache.set(cacheKey, { fetchedAt: Date.now(), quote: out });
      return out;
    } catch {
      return null;
    }
  }

  async getLiveNiftyPCR() {
    if (!this.jwtToken) return null;
    if (Date.now() - this.pcrCache.fetchedAt < 45_000 && this.pcrCache.pcr !== null) {
      return this.pcrCache;
    }
    try {
      const creds = this._getCreds();
      const r = await fetch(`${ANGEL_BASE}/rest/secure/angelbroking/marketData/v1/putCallRatio`, {
        method: 'GET',
        headers: this._baseHeaders(creds, true),
        signal: AbortSignal.timeout(7000),
      });
      if (!r.ok) return this.pcrCache.pcr !== null ? this.pcrCache : null;
      const j = await r.json();
      if (j?.status && Array.isArray(j.data)) {
        const hit = j.data.find((x) => String(x.tradingSymbol || '').toUpperCase().startsWith('NIFTY') && !String(x.tradingSymbol || '').toUpperCase().startsWith('NIFTYNXT'));
        if (hit && Number.isFinite(Number(hit.pcr))) {
          this.pcrCache = {
            fetchedAt: Date.now(),
            pcr: round(Number(hit.pcr), 2),
            rawSymbol: String(hit.tradingSymbol || ''),
            source: 'Angel One NFO PCR',
          };
          return this.pcrCache;
        }
      }
      return this.pcrCache.pcr !== null ? this.pcrCache : null;
    } catch {
      return this.pcrCache.pcr !== null ? this.pcrCache : null;
    }
  }

  async getLiveOptionGreeks(underlying = 'NIFTY', strike = null, optionType = 'CE') {
    if (!this.jwtToken) return null;
    const exp = this.getNextWeeklyExpiryIST(Date.now(), 0);
    // Angel One optionGreek expects DDMMMYYYY (e.g. 05JAN2027)
    const expFull = exp.label.replace(/\s+/g, '');
    const cacheKey = `${underlying}:${expFull}`;
    let cached = this.greeksCache.get(cacheKey);
    if (!cached || Date.now() - cached.fetchedAt >= 45_000) {
      try {
        const creds = this._getCreds();
        const r = await fetch(`${ANGEL_BASE}/rest/secure/angelbroking/marketData/v1/optionGreek`, {
          method: 'POST',
          headers: this._baseHeaders(creds, true),
          body: JSON.stringify({ name: underlying, expirydate: expFull }),
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) {
          const j = await r.json();
          if (j?.status && Array.isArray(j.data) && j.data.length) {
            const byKey = new Map();
            for (const row of j.data) {
              const s = Math.round(Number(row.strikePrice));
              const t = String(row.optionType || '').toUpperCase();
              byKey.set(`${s}:${t}`, {
                strike: s,
                optionType: t,
                delta: round(Number(row.delta), 4),
                gamma: round(Number(row.gamma), 5),
                theta: round(Number(row.theta), 2),
                vega: round(Number(row.vega), 2),
                iv: round(Number(row.impliedVolatility), 2),
                tradeVolume: Number(row.tradeVolume) || 0,
                expiry: row.expiry || expFull,
              });
            }
            cached = { fetchedAt: Date.now(), byKey, expiry: expFull };
            this.greeksCache.set(cacheKey, cached);
          }
        }
      } catch {
        // keep stale cache if present
      }
    }
    if (!cached?.byKey) return null;
    if (strike === null) return cached;
    return cached.byKey.get(`${Math.round(Number(strike))}:${String(optionType).toUpperCase()}`) || null;
  }

  getLiveOptionGreeksFromCache(underlying = 'NIFTY', strike, optionType = 'CE') {
    const exp = this.getNextWeeklyExpiryIST(Date.now(), 0);
    const expFull = exp.label.replace(/\s+/g, '');
    const cached = this.greeksCache.get(`${underlying}:${expFull}`);
    if (!cached?.byKey) return null;
    return cached.byKey.get(`${Math.round(Number(strike))}:${String(optionType).toUpperCase()}`) || null;
  }

  getSnapshot() {
    const indices = Array.from(this.indices.values());
    const stocks = Array.from(this.stocks.values()).filter((s) => s.ltp > 0);
    const allStocks = stocks.length ? stocks : Array.from(this.stocks.values());
    const advancers = stocks.filter((s) => s.changePct > 0).length;
    const decliners = stocks.filter((s) => s.changePct < 0).length;
    const unchanged = stocks.length - advancers - decliners;
    const topGainers = [...stocks].sort((a, b) => b.changePct - a.changePct).slice(0, 10);
    const topLosers = [...stocks].sort((a, b) => a.changePct - b.changePct).slice(0, 10);
    const niftyChain = this.optionChains.get('NIFTY');

    return {
      timestamp: this.lastUpdated || Date.now(),
      tickCount: this.tickCount,
      indices,
      stocks: allStocks,
      topGainers,
      topLosers,
      sectors: this.sectors,
      breadth: {
        advancers,
        decliners,
        unchanged,
        total: stocks.length || allStocks.length,
        ratio: round(advancers / Math.max(decliners, 1), 2),
      },
      niftySummary: {
        pcr: niftyChain?.pcr ?? 0,
        maxPain: niftyChain?.maxPain ?? 0,
        support: niftyChain?.supportStrike ?? 0,
        resistance: niftyChain?.resistanceStrike ?? 0,
        atmIv: niftyChain?.atmIv ?? 0,
        sentiment: niftyChain?.sentiment ?? 'Neutral',
      },
      optionSymbols: OPTION_CHAIN_SYMBOLS.map((c) => ({ key: c.key, label: c.label })),
      futuresScreener: this.getFuturesScreener(),
    };
  }
}

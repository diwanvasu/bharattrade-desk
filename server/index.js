import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './env.js';
import { MockMarketEngine } from './providers/mockMarketEngine.js';
import { YahooLiveEngine } from './providers/yahooLiveEngine.js';
import { AngelOneEngine } from './providers/angelOneEngine.js';
import { getProviderStatuses } from './providers/baseProvider.js';
import { testBrokerConnection } from './providers/brokerAdapters.js';
import { SignalAndPaperEngine } from './signalEngine.js';
import { FOAlertEngine } from './foAlertEngine.js';
import { getIndianMarketStatus, computePivots, aggregateCandles } from './marketClock.js';
import { getLiveIpos } from './liveIpoService.js';
import { analyzeStockPerformance } from './stockAnalyzer.js';
import { runOrbVwapStrategy } from './strategyEngine.js';
import { analyzeProNifty } from './proNiftyEngine.js';

loadEnv();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const DATA_DIR = path.resolve(process.cwd(), 'data');
const BROKER_CONFIG_FILE = path.join(DATA_DIR, 'broker-config.json');
const PORT = Number(process.env.PORT || 4000);

function loadSavedBrokerConfig() {
  try {
    if (!fs.existsSync(BROKER_CONFIG_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(BROKER_CONFIG_FILE, 'utf8'));
    if (saved.ANGEL_API_KEY && !process.env.ANGEL_API_KEY) process.env.ANGEL_API_KEY = saved.ANGEL_API_KEY;
    if (saved.ANGEL_CLIENT_CODE && !process.env.ANGEL_CLIENT_CODE) process.env.ANGEL_CLIENT_CODE = saved.ANGEL_CLIENT_CODE;
    if (saved.ANGEL_MPIN && !process.env.ANGEL_MPIN) process.env.ANGEL_MPIN = saved.ANGEL_MPIN;
    if (saved.ANGEL_TOTP_SECRET && !process.env.ANGEL_TOTP_SECRET) process.env.ANGEL_TOTP_SECRET = saved.ANGEL_TOTP_SECRET;
    if (saved.ANGEL_LOCAL_IP && !process.env.ANGEL_LOCAL_IP) process.env.ANGEL_LOCAL_IP = saved.ANGEL_LOCAL_IP;
    if (saved.ANGEL_PUBLIC_IP && !process.env.ANGEL_PUBLIC_IP) process.env.ANGEL_PUBLIC_IP = saved.ANGEL_PUBLIC_IP;
    if (saved.ANGEL_MAC_ADDRESS && !process.env.ANGEL_MAC_ADDRESS) process.env.ANGEL_MAC_ADDRESS = saved.ANGEL_MAC_ADDRESS;
    if (saved.TELEGRAM_BOT_TOKEN && !process.env.TELEGRAM_BOT_TOKEN) process.env.TELEGRAM_BOT_TOKEN = saved.TELEGRAM_BOT_TOKEN;
    if (saved.TELEGRAM_CHAT_ID && !process.env.TELEGRAM_CHAT_ID) process.env.TELEGRAM_CHAT_ID = saved.TELEGRAM_CHAT_ID;
    if (saved.DATA_PROVIDER && !process.env.DATA_PROVIDER_LOCKED) process.env.DATA_PROVIDER = saved.DATA_PROVIDER;
  } catch {
    // ignore corrupt config file
  }
}

function saveBrokerConfig(patch) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let existing = {};
  try {
    if (fs.existsSync(BROKER_CONFIG_FILE)) {
      existing = JSON.parse(fs.readFileSync(BROKER_CONFIG_FILE, 'utf8'));
    }
  } catch {
    existing = {};
  }
  const merged = { ...existing, ...patch };
  fs.writeFileSync(BROKER_CONFIG_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
}

loadSavedBrokerConfig();

const mockEngine = new MockMarketEngine();
const yahooEngine = new YahooLiveEngine();
const angelEngine = new AngelOneEngine();
const signalEngine = new SignalAndPaperEngine();
const foAlertEngine = new FOAlertEngine();

let activeProvider = (process.env.DATA_PROVIDER || 'yahoo').toLowerCase();
if (!['yahoo', 'mock', 'delayed', 'angelone'].includes(activeProvider)) {
  activeProvider = 'yahoo';
}
if (activeProvider === 'angelone' && !angelEngine.isConfigured()) {
  activeProvider = 'yahoo';
}
// Upgrade existing mock default automatically to real NSE/BSE feed unless user explicitly locked mock
if (activeProvider === 'mock' && !process.env.FORCE_MOCK) {
  activeProvider = 'yahoo';
}

let simRunning = true;
let tickIntervalMs =
  activeProvider === 'angelone' ? 10000 : activeProvider === 'yahoo' ? 10000 : activeProvider === 'delayed' ? 5000 : 1500;
let timer = null;
let brokerPollInFlight = false;

const getActiveEngine = () => {
  if (activeProvider === 'angelone' && angelEngine.tickCount > 0) return angelEngine;
  if (activeProvider === 'yahoo' && yahooEngine.tickCount > 0) return yahooEngine;
  return mockEngine;
};

let latestFoAlerts = foAlertEngine.evaluate(mockEngine, signalEngine);
let latestProNifty = null;

signalEngine._pushAlert(
  'INFO',
  'BharatTrade Desk online',
  activeProvider === 'angelone'
    ? 'Angel One SmartAPI configured — connecting for real-time broker quotes...'
    : activeProvider === 'yahoo'
    ? 'Fetching REAL Indian NSE/BSE market quotes & OHLCV candles (no key needed). Add Angel One keys anytime for official NFO OI.'
    : 'Mock feed active.'
);

const sseClients = new Set();

function buildPayload() {
  const engine = getActiveEngine();
  const isAngel = activeProvider === 'angelone';
  const isYahoo = activeProvider === 'yahoo';
  const snapshot = engine.getSnapshot();
  const signals = signalEngine.generateSignals(engine);
  const stockPicks = analyzeStockPerformance(engine, signalEngine.getPortfolioState().riskPerTradeAmount);
  const portfolio = signalEngine.getPortfolioState();
  return {
    provider: activeProvider,
    isLiveBroker: (isAngel && angelEngine.connected) || (isYahoo && yahooEngine.connected),
    wsConnected: isAngel && angelEngine.wsConnected,
    wsTicks: isAngel ? angelEngine.wsTicks : 0,
    providerError: isAngel ? angelEngine.lastError : isYahoo ? yahooEngine.lastError : null,
    simRunning,
    tickIntervalMs,
    marketStatus: getIndianMarketStatus(),
    snapshot,
    signals,
    stockPicks,
    foAlerts: latestFoAlerts,
    proNifty: latestProNifty,
    portfolio,
  };
}

function broadcastTick() {
  if (!sseClients.size) return;
  const data = `data: ${JSON.stringify(buildPayload())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

let lastAngelPollMs = 0;

async function runTick() {
  if (!simRunning) return;
  if (activeProvider === 'angelone') {
    const mkt = getIndianMarketStatus();
    const minGap = mkt.isOpen || mkt.state === 'PRE_OPEN' ? 10_000 : 60_000;
    if (angelEngine.tickCount > 0 && Date.now() - lastAngelPollMs < minGap) return;
    if (brokerPollInFlight) return;
    brokerPollInFlight = true;
    lastAngelPollMs = Date.now();
    try {
      const res = await angelEngine.poll();
      if (res.ok && !res.throttled) {
        signalEngine.updatePositions(angelEngine);
        latestFoAlerts = foAlertEngine.evaluate(angelEngine, signalEngine);
        if (!latestProNifty || angelEngine.tickCount % 3 === 1) {
          const bars = await angelEngine.getHistoricalCandles('NIFTY 50', '5m', 5).catch(() => []);
          const computed = analyzeProNifty(bars, angelEngine.indices.get('NIFTY 50')?.ltp, angelEngine.getOptionChain('NIFTY'), 75);
          if (computed) latestProNifty = computed;
        }
      }
    } finally {
      brokerPollInFlight = false;
      broadcastTick();
    }
    return;
  }
  if (activeProvider === 'yahoo') {
    if (brokerPollInFlight) return;
    brokerPollInFlight = true;
    try {
      const res = await yahooEngine.poll();
      if (res.ok) {
        signalEngine.updatePositions(yahooEngine);
        latestFoAlerts = foAlertEngine.evaluate(yahooEngine, signalEngine);
      }
    } finally {
      brokerPollInFlight = false;
      broadcastTick();
    }
    return;
  }
  mockEngine.step();
  signalEngine.updatePositions(mockEngine);
  latestFoAlerts = foAlertEngine.evaluate(mockEngine, signalEngine);
  broadcastTick();
}

let wsBroadcastTimer = null;
function scheduleWsBroadcast() {
  if (!sseClients.size || wsBroadcastTimer) return;
  wsBroadcastTimer = setTimeout(() => {
    wsBroadcastTimer = null;
    if (activeProvider === 'angelone') {
      signalEngine.updatePositions(angelEngine);
      broadcastTick();
    }
  }, 250); // Smooth 4 updates/sec — zero perceptible delay!
}

function restartTimer() {
  if (timer) clearInterval(timer);
  timer = setInterval(runTick, tickIntervalMs);
}

restartTimer();
if (activeProvider === 'angelone' || activeProvider === 'yahoo') {
  runTick()
    .then(() => {
      if (activeProvider === 'angelone') {
        angelEngine.startWebSocket(scheduleWsBroadcast).catch(() => {});
      }
    })
    .catch(() => {});
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = parsed.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        provider: activeProvider,
        liveConnected:
          activeProvider === 'angelone' ? angelEngine.connected : activeProvider === 'yahoo' ? yahooEngine.connected : true,
        wsConnected: activeProvider === 'angelone' ? angelEngine.wsConnected : false,
        wsTicks: activeProvider === 'angelone' ? angelEngine.wsTicks : 0,
        uptime: process.uptime(),
      });
    }

    if (req.method === 'GET' && pathname === '/api/snapshot') {
      return sendJson(res, 200, buildPayload());
    }

    if (req.method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(buildPayload())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/option-chain') {
      const symbol = parsed.searchParams.get('symbol') || 'NIFTY';
      if (activeProvider === 'angelone' && angelEngine.connected) {
        let chain = angelEngine.getOptionChain(symbol);
        if (!chain) {
          chain = await angelEngine.fetchOptionChain(symbol).catch(() => null);
        }
        return sendJson(res, 200, chain || mockEngine.getOptionChain(symbol));
      }
      if (activeProvider === 'yahoo' && yahooEngine.tickCount > 0) {
        return sendJson(res, 200, yahooEngine.getOptionChain(symbol) || mockEngine.getOptionChain(symbol));
      }
      return sendJson(res, 200, mockEngine.getOptionChain(symbol));
    }

    if (req.method === 'GET' && pathname === '/api/candles') {
      const symbol = parsed.searchParams.get('symbol') || 'NIFTY 50';
      const tf = (parsed.searchParams.get('tf') || '5m').toUpperCase();
      const useAngel = activeProvider === 'angelone' && angelEngine.connected;
      const useYahoo = activeProvider === 'yahoo';
      const engine = getActiveEngine();
      const obj = engine.indices.get(symbol) || engine.stocks.get(symbol);

      let candles;
      let source = 'mock';
      if (useAngel) {
        candles = await angelEngine.getHistoricalCandles(symbol, tf).catch(() => angelEngine.getCandles(symbol));
        source = 'angelone';
      } else if (useYahoo) {
        candles = await yahooEngine.getHistoricalCandles(symbol, tf).catch(() => yahooEngine.getCandles(symbol, tf));
        source = candles?.length ? 'yahoo' : 'mock';
      } else {
        candles = aggregateCandles(mockEngine.getCandles(symbol), tf);
      }

      const pivots = obj ? computePivots(obj.high, obj.low, obj.prevClose) : { p: 0, r1: 0, s1: 0 };
      return sendJson(res, 200, {
        symbol,
        timeframe: tf,
        source,
        marketStatus: getIndianMarketStatus(),
        pivots,
        candles,
      });
    }

    if (req.method === 'GET' && pathname === '/api/ipos') {
      const refresh = parsed.searchParams.get('refresh') === '1';
      const data = await getLiveIpos(refresh);
      return sendJson(res, 200, data);
    }

    if (req.method === 'GET' && pathname === '/api/stock-picks') {
      const engine = getActiveEngine();
      return sendJson(res, 200, analyzeStockPerformance(engine, signalEngine.getPortfolioState().riskPerTradeAmount));
    }

    if (req.method === 'GET' && pathname === '/api/strategy') {
      const symbol = parsed.searchParams.get('symbol') || 'NIFTY 50';
      const days = Math.max(5, Math.min(30, Number(parsed.searchParams.get('days')) || 15));
      const capital = Math.max(10000, Number(parsed.searchParams.get('capital')) || signalEngine.getPortfolioState().capital);
      const riskPct = Math.max(0.25, Math.min(5, Number(parsed.searchParams.get('risk')) || 1.0));
      const rrTarget = Math.max(1.2, Math.min(4, Number(parsed.searchParams.get('rr')) || 2.0));
      const maxTradesPerDay = Math.max(1, Math.min(5, Number(parsed.searchParams.get('maxTrades')) || 2));

      let bars = [];
      let source = 'mock';
      if (activeProvider === 'angelone') {
        bars = await angelEngine.getHistoricalCandles(symbol, '5m', days).catch(() => []);
        if (bars.length) source = 'angelone';
      }
      if (!bars.length && activeProvider !== 'mock') {
        bars = await yahooEngine.getHistoricalCandles(symbol, '15m').catch(() => []);
        if (bars.length) source = 'yahoo';
      }
      if (!bars.length) {
        bars = mockEngine.getCandles(symbol);
        source = 'mock';
      }
      const report = runOrbVwapStrategy(bars, { symbol, capital, riskPct, rrTarget, maxTradesPerDay });
      return sendJson(res, 200, { ...report, source });
    }

    if (req.method === 'GET' && pathname === '/api/fo-alerts') {
      return sendJson(res, 200, {
        ...latestFoAlerts,
        alertWindowOpen: foAlertEngine.isTelegramWindowOpen(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/fo-alerts/nifty-now') {
      const result = await foAlertEngine.sendNiftySnapshot(getActiveEngine(), signalEngine);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/fo-alerts/test') {
      const testAlert = foAlertEngine.triggerTestAlert(signalEngine);
      latestFoAlerts = { ...latestFoAlerts, history: foAlertEngine.history, newAlerts: [testAlert] };
      broadcastTick();
      return sendJson(res, 200, { ok: true, alert: testAlert });
    }

    if (req.method === 'GET' && pathname === '/api/providers') {
      return sendJson(res, 200, {
        activeProvider,
        liveConnected:
          (activeProvider === 'angelone' && angelEngine.connected) ||
          (activeProvider === 'yahoo' && yahooEngine.connected),
        providerError:
          activeProvider === 'angelone' ? angelEngine.lastError : activeProvider === 'yahoo' ? yahooEngine.lastError : null,
        angelOneStatus: {
          configured: angelEngine.isConfigured(),
          connected: angelEngine.connected,
          wsConnected: angelEngine.wsConnected,
          wsTicks: angelEngine.wsTicks,
          clientCode: process.env.ANGEL_CLIENT_CODE || '',
          hasApiKey: Boolean(process.env.ANGEL_API_KEY),
          hasMpin: Boolean(process.env.ANGEL_MPIN),
          hasTotp: Boolean(process.env.ANGEL_TOTP_SECRET),
          localIp: process.env.ANGEL_LOCAL_IP || '127.0.0.1',
          publicIp: process.env.ANGEL_PUBLIC_IP || '127.0.0.1',
          mac: process.env.ANGEL_MAC_ADDRESS || '00:00:00:00:00:00',
          lastError: angelEngine.lastError,
        },
        telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
        providers: getProviderStatuses(),
      });
    }

    // Save + test + activate Angel One SmartAPI credentials directly from UI
    if (req.method === 'POST' && pathname === '/api/angelone/config') {
      const body = await readBody(req);
      const apiKey = String(body.apiKey || process.env.ANGEL_API_KEY || '').trim();
      const clientCode = String(body.clientCode || process.env.ANGEL_CLIENT_CODE || '').trim();
      const mpin = String(body.mpin || process.env.ANGEL_MPIN || '').trim();
      const totpSecret = String(body.totpSecret || process.env.ANGEL_TOTP_SECRET || '').trim();
      const localIp = String(body.localIp || process.env.ANGEL_LOCAL_IP || '127.0.0.1').trim();
      const publicIp = String(body.publicIp || process.env.ANGEL_PUBLIC_IP || '127.0.0.1').trim();
      const mac = String(body.mac || process.env.ANGEL_MAC_ADDRESS || '00:00:00:00:00:00').trim();

      if (!apiKey || !clientCode || !mpin || !totpSecret) {
        return sendJson(res, 400, {
          ok: false,
          message: 'Please fill API Key, Client Code, MPIN, and Base32 TOTP Secret.',
        });
      }

      // Verify credentials ONCE with Angel One (avoid hitting 1 req/sec login rate limit)
      const check = await angelEngine.login({
        apiKey,
        clientCode,
        mpin,
        totpSecret,
        localIp,
        publicIp,
        mac,
        _persistSession: true,
      });

      process.env.ANGEL_API_KEY = apiKey;
      process.env.ANGEL_CLIENT_CODE = clientCode;
      process.env.ANGEL_MPIN = mpin;
      process.env.ANGEL_TOTP_SECRET = totpSecret;
      process.env.ANGEL_LOCAL_IP = localIp;
      process.env.ANGEL_PUBLIC_IP = publicIp;
      process.env.ANGEL_MAC_ADDRESS = mac;
      process.env.DATA_PROVIDER = 'angelone';

      saveBrokerConfig({
        DATA_PROVIDER: 'angelone',
        ANGEL_API_KEY: apiKey,
        ANGEL_CLIENT_CODE: clientCode,
        ANGEL_MPIN: mpin,
        ANGEL_TOTP_SECRET: totpSecret,
        ANGEL_LOCAL_IP: localIp,
        ANGEL_PUBLIC_IP: publicIp,
        ANGEL_MAC_ADDRESS: mac,
      });

      activeProvider = 'angelone';
      tickIntervalMs = 4000;
      simRunning = true;
      restartTimer();

      signalEngine._pushAlert('INFO', 'Angel One Live Connected', `Authenticated as ${clientCode}. Fetching real NSE & NFO quotes.`);
      await runTick();

      return sendJson(res, 200, {
        ok: true,
        activeProvider,
        message: `${check.message} Live NSE/NFO feed is now active.`,
      });
    }

    if (req.method === 'POST' && pathname === '/api/provider') {
      const body = await readBody(req);
      const id = String(body.provider || '').toLowerCase();
      if (body.action === 'test') {
        const result = await testBrokerConnection(id, angelEngine);
        return sendJson(res, 200, result);
      }
      if (id === 'mock' || id === 'delayed' || id === 'yahoo') {
        activeProvider = id;
        tickIntervalMs = id === 'yahoo' ? 10000 : id === 'delayed' ? 5000 : 1500;
        saveBrokerConfig({ DATA_PROVIDER: id });
        restartTimer();
        if (id === 'yahoo') await runTick();
        else broadcastTick();
        return sendJson(res, 200, { ok: true, activeProvider, tickIntervalMs });
      }
      if (id === 'angelone') {
        const check = await testBrokerConnection('angelone', angelEngine);
        if (!check.ok) return sendJson(res, 200, { ...check, activeProvider });
        activeProvider = 'angelone';
        tickIntervalMs = 4000;
        simRunning = true;
        saveBrokerConfig({ DATA_PROVIDER: 'angelone' });
        restartTimer();
        await runTick();
        return sendJson(res, 200, { ok: true, activeProvider, message: check.message });
      }
      const check = await testBrokerConnection(id, angelEngine);
      return sendJson(res, 200, { ...check, activeProvider });
    }

    if (req.method === 'POST' && pathname === '/api/sim') {
      const body = await readBody(req);
      if (typeof body.running === 'boolean') simRunning = body.running;
      if (body.intervalMs) {
        const ms = Number(body.intervalMs);
        if ([1000, 1500, 2000, 4000, 5000, 10000].includes(ms)) {
          tickIntervalMs = ms;
          restartTimer();
        }
      }
      if (body.stepNow) await runTick();
      else broadcastTick();
      return sendJson(res, 200, { ok: true, simRunning, tickIntervalMs });
    }

    if (req.method === 'POST' && pathname === '/api/paper/trade') {
      const body = await readBody(req);
      const position = signalEngine.openPaperTrade(body, getActiveEngine());
      broadcastTick();
      return sendJson(res, 201, { ok: true, position, portfolio: signalEngine.getPortfolioState() });
    }

    if (req.method === 'POST' && pathname === '/api/paper/close') {
      const body = await readBody(req);
      const closed = signalEngine.closePosition(body.id, body.reason || 'Manual Exit');
      if (!closed) return sendJson(res, 404, { ok: false, error: 'Position not found' });
      broadcastTick();
      return sendJson(res, 200, { ok: true, closed, portfolio: signalEngine.getPortfolioState() });
    }

    if (req.method === 'POST' && pathname === '/api/paper/settings') {
      const body = await readBody(req);
      signalEngine.updateSettings(body);
      broadcastTick();
      return sendJson(res, 200, { ok: true, portfolio: signalEngine.getPortfolioState() });
    }

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      return serveStatic(pathname, res);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 400, { error: err.message || 'Server error' });
  }
});

server.listen(PORT, () => {
  console.log(`BharatTrade Desk running at http://localhost:${PORT} (provider: ${activeProvider})`);
});

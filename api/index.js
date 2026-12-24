import { YahooLiveEngine } from '../server/providers/yahooLiveEngine.js';
import { AngelOneEngine } from '../server/providers/angelOneEngine.js';
import { MockMarketEngine } from '../server/providers/mockMarketEngine.js';
import { getProviderStatuses } from '../server/providers/baseProvider.js';
import { testBrokerConnection } from '../server/providers/brokerAdapters.js';
import { SignalAndPaperEngine } from '../server/signalEngine.js';
import { FOAlertEngine } from '../server/foAlertEngine.js';
import { getLiveIpos } from '../server/liveIpoService.js';
import { analyzeStockPerformance } from '../server/stockAnalyzer.js';
import { getIndianMarketStatus, computePivots, aggregateCandles } from '../server/marketClock.js';

const mockEngine = new MockMarketEngine();
const yahooEngine = new YahooLiveEngine();
const angelEngine = new AngelOneEngine();
const signalEngine = new SignalAndPaperEngine();
const foAlertEngine = new FOAlertEngine();

let lastPollAt = 0;
const MIN_POLL_GAP_MS = 8000;

function getProvider() {
  const pref = String(process.env.DATA_PROVIDER || '').toLowerCase();
  if (pref === 'angelone' && angelEngine.isConfigured()) return 'angelone';
  if (pref === 'mock') return 'mock';
  if (pref === 'delayed') return 'delayed';
  if (angelEngine.isConfigured()) return 'angelone';
  return 'yahoo';
}

function getActiveEngine(provider) {
  if (provider === 'angelone' && angelEngine.tickCount > 0) return angelEngine;
  if (provider === 'yahoo' && yahooEngine.tickCount > 0) return yahooEngine;
  return mockEngine;
}

async function ensureFreshData(provider) {
  const now = Date.now();
  const mkt = getIndianMarketStatus();
  const gap =
    provider === 'angelone'
      ? mkt.isOpen || mkt.state === 'PRE_OPEN'
        ? 2_500
        : 60_000
      : 5_000;
  if (lastPollAt && now - lastPollAt < gap) return;
  lastPollAt = now;

  if (provider === 'angelone') {
    const res = await angelEngine.poll({ fast: true });
    if (res.ok) {
      signalEngine.updatePositions(angelEngine);
      foAlertEngine.evaluate(angelEngine, signalEngine);
      return;
    }
    await yahooEngine.poll().catch(() => { });
    return;
  }
  if (provider === 'yahoo') {
    await yahooEngine.poll().catch(() => { });
    if (yahooEngine.tickCount > 0) {
      signalEngine.updatePositions(yahooEngine);
      foAlertEngine.evaluate(yahooEngine, signalEngine);
    }
    return;
  }
  mockEngine.step();
  signalEngine.updatePositions(mockEngine);
  foAlertEngine.evaluate(mockEngine, signalEngine);
}

function buildPayload(provider) {
  const engine = getActiveEngine(provider);
  const snapshot = engine.getSnapshot();
  const signals = signalEngine.generateSignals(engine);
  const portfolio = signalEngine.getPortfolioState();
  const stockPicks = analyzeStockPerformance(engine, portfolio.riskPerTradeAmount);
  const foAlerts = foAlertEngine.evaluate(engine, signalEngine);

  return {
    provider,
    serverless: true,
    isLiveBroker:
      (provider === 'angelone' && angelEngine.connected) ||
      (provider === 'yahoo' && yahooEngine.connected),
    providerError:
      provider === 'angelone' ? angelEngine.lastError : provider === 'yahoo' ? yahooEngine.lastError : null,
    simRunning: true,
    tickIntervalMs: 3000,
    marketStatus: getIndianMarketStatus(),
    snapshot,
    signals,
    stockPicks,
    foAlerts,
    portfolio,
  };
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

export default async function handler(req, res) {
  const parsed = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const pathname = parsed.pathname;
  const provider = getProvider();

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        runtime: 'vercel-serverless',
        provider,
        liveConnected:
          (provider === 'angelone' && angelEngine.connected) ||
          (provider === 'yahoo' && yahooEngine.connected),
      });
    }

    if (req.method === 'GET' && pathname === '/api/snapshot') {
      await ensureFreshData(provider);
      return sendJson(res, 200, buildPayload(provider));
    }

    if (req.method === 'GET' && pathname === '/api/stream') {
      await ensureFreshData(provider);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(`data: ${JSON.stringify(buildPayload(provider))}\n\n`);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/option-chain') {
      await ensureFreshData(provider);
      const symbol = parsed.searchParams.get('symbol') || 'NIFTY';
      if (provider === 'angelone' && angelEngine.connected) {
        const chain =
          angelEngine.getOptionChain(symbol) ||
          (await angelEngine.fetchOptionChain(symbol).catch(() => null));
        return sendJson(res, 200, chain || yahooEngine.getOptionChain(symbol) || mockEngine.getOptionChain(symbol));
      }
      if (provider === 'yahoo' && yahooEngine.tickCount > 0) {
        return sendJson(res, 200, yahooEngine.getOptionChain(symbol) || mockEngine.getOptionChain(symbol));
      }
      return sendJson(res, 200, mockEngine.getOptionChain(symbol));
    }

    if (req.method === 'GET' && pathname === '/api/candles') {
      await ensureFreshData(provider);
      const symbol = parsed.searchParams.get('symbol') || 'NIFTY 50';
      const tf = (parsed.searchParams.get('tf') || '5m').toUpperCase();
      const engine = getActiveEngine(provider);
      const obj = engine.indices.get(symbol) || engine.stocks.get(symbol);

      let candles = [];
      let source = 'mock';
      if (provider === 'angelone' && angelEngine.connected) {
        candles = await angelEngine.getHistoricalCandles(symbol, tf).catch(() => angelEngine.getCandles(symbol));
        source = 'angelone';
      } else if (provider === 'yahoo') {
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
      return sendJson(res, 200, await getLiveIpos(refresh));
    }

    if (req.method === 'GET' && pathname === '/api/stock-picks') {
      await ensureFreshData(provider);
      const engine = getActiveEngine(provider);
      return sendJson(res, 200, analyzeStockPerformance(engine, signalEngine.getPortfolioState().riskPerTradeAmount));
    }

    if (req.method === 'GET' && pathname === '/api/fo-alerts') {
      await ensureFreshData(provider);
      return sendJson(res, 200, foAlertEngine.evaluate(getActiveEngine(provider), signalEngine));
    }

    if (req.method === 'POST' && pathname === '/api/fo-alerts/test') {
      const testAlert = foAlertEngine.triggerTestAlert(signalEngine);
      return sendJson(res, 200, { ok: true, alert: testAlert });
    }

    if (req.method === 'GET' && pathname === '/api/providers') {
      return sendJson(res, 200, {
        activeProvider: provider,
        serverless: true,
        liveConnected:
          (provider === 'angelone' && angelEngine.connected) ||
          (provider === 'yahoo' && yahooEngine.connected),
        providerError: provider === 'angelone' ? angelEngine.lastError : null,
        angelOneStatus: {
          configured: angelEngine.isConfigured(),
          connected: angelEngine.connected,
          clientCode: process.env.ANGEL_CLIENT_CODE || '',
          hasApiKey: Boolean(process.env.ANGEL_API_KEY),
          hasMpin: Boolean(process.env.ANGEL_MPIN),
          hasTotp: Boolean(process.env.ANGEL_TOTP_SECRET),
          lastError: angelEngine.lastError,
        },
        telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
        providers: getProviderStatuses(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/angelone/config') {
      const msg = 'On Vercel, set DATA_PROVIDER=angelone, ANGEL_API_KEY, ANGEL_CLIENT_CODE, ANGEL_MPIN, and ANGEL_TOTP_SECRET in Project Settings → Environment Variables, then Redeploy.';
      return sendJson(res, 400, { ok: false, error: msg, message: msg });
    }

    if (req.method === 'POST' && pathname === '/api/provider') {
      const body = await readBody(req);
      if (body.action === 'test') {
        const result = await testBrokerConnection(String(body.provider || ''), angelEngine);
        return sendJson(res, 200, result);
      }
      return sendJson(res, 200, {
        ok: false,
        message: 'On Vercel, change DATA_PROVIDER in Project Settings → Environment Variables (yahoo | angelone | mock).',
      });
    }

    if (req.method === 'POST' && pathname === '/api/sim') {
      return sendJson(res, 200, { ok: true, simRunning: true, tickIntervalMs: 10000 });
    }

    if (req.method === 'POST' && pathname === '/api/paper/trade') {
      await ensureFreshData(provider);
      const body = await readBody(req);
      const position = signalEngine.openPaperTrade(body, getActiveEngine(provider));
      return sendJson(res, 201, { ok: true, position, portfolio: signalEngine.getPortfolioState() });
    }

    if (req.method === 'POST' && pathname === '/api/paper/close') {
      const body = await readBody(req);
      const closed = signalEngine.closePosition(body.id, body.reason || 'Manual Exit');
      if (!closed) return sendJson(res, 404, { ok: false, error: 'Position not found' });
      return sendJson(res, 200, { ok: true, closed, portfolio: signalEngine.getPortfolioState() });
    }

    if (req.method === 'POST' && pathname === '/api/paper/settings') {
      const body = await readBody(req);
      signalEngine.updateSettings(body);
      return sendJson(res, 200, { ok: true, portfolio: signalEngine.getPortfolioState() });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Serverless error' });
  }
}


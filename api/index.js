import { YahooLiveEngine } from '../server/providers/yahooLiveEngine.js';
import { AngelOneEngine } from '../server/providers/angelOneEngine.js';
import { MockMarketEngine } from '../server/providers/mockMarketEngine.js';
import { getProviderStatuses } from '../server/providers/baseProvider.js';
import { testBrokerConnection } from '../server/providers/brokerAdapters.js';
import { SignalAndPaperEngine } from '../server/signalEngine.js';
import { FOAlertEngine } from '../server/foAlertEngine.js';
import { getLiveIpos } from '../server/liveIpoService.js';
import { analyzeStockPerformance } from '../server/stockAnalyzer.js';
import { runOrbVwapStrategy } from '../server/strategyEngine.js';
import { analyzeProNifty } from '../server/proNiftyEngine.js';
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

let lastHistSyncAt = 0;
let lastAuxPhase = 0;

function ensureSyntheticOptionChain(engine, symbolKey = 'NIFTY') {
  const spotObj = engine.indices.get(symbolKey === 'NIFTY' ? 'NIFTY 50' : symbolKey);
  if (!spotObj || !spotObj.ltp) return null;
  const spot = spotObj.ltp;
  const existing = engine.getOptionChain(symbolKey);
  // Keep synthetic chain fresh! Rebuild whenever spot moves >= 5 pts or older than 20s (never freeze on old strike!)
  if (
    existing &&
    existing.rows?.length &&
    !existing.isLiveNfo &&
    Date.now() - (existing._builtAt || 0) < 20_000 &&
    Math.abs((existing.spot || 0) - spot) < 5
  ) {
    return existing;
  }
  if (existing?.isLiveNfo && existing.rows?.length) return existing;

  const step = symbolKey === 'BANKNIFTY' ? 100 : 50;
  const lotSize = symbolKey === 'BANKNIFTY' ? 30 : symbolKey === 'FINNIFTY' ? 65 : 75;
  const atm = Math.round(spot / step) * step;
  const vix = engine.indices.get('INDIA VIX')?.ltp || 13.5;
  const baseIv = symbolKey === 'BANKNIFTY' ? vix + 2.0 : vix + 0.5;
  const exp =
    typeof engine.getNextWeeklyExpiryIST === 'function'
      ? engine.getNextWeeklyExpiryIST(Date.now(), 0)
      : { label: 'Weekly (Est.)', daysToExpiry: 4 };
  const days = Math.max(0.35, exp.daysToExpiry || 4);
  const t = days / 365;
  const norm = (x) => {
    const k = 1 / (1 + 0.2316419 * Math.abs(x));
    const d = 0.3989423 * Math.exp((-x * x) / 2);
    const p = d * k * (0.3193815 + k * (-0.3565638 + k * (1.781478 + k * (-1.821256 + k * 1.330274))));
    return x > 0 ? 1 - p : p;
  };
  const bs = (st, type) => {
    const s = Math.max(baseIv, 8) / 100;
    const d1 = (Math.log(spot / st) + (0.068 + 0.5 * s * s) * t) / (s * Math.sqrt(t));
    const d2 = d1 - s * Math.sqrt(t);
    if (type === 'CE') return Math.max(1, Math.round((spot * norm(d1) - st * Math.exp(-0.068 * t) * norm(d2)) * 100) / 100);
    return Math.max(1, Math.round((st * Math.exp(-0.068 * t) * norm(-d2) - spot * norm(-d1)) * 100) / 100);
  };

  const rows = [];
  let totCall = 0;
  let totPut = 0;
  const bias = spotObj.changePct >= 0 ? 1.16 : 0.84;
  for (let i = -7; i <= 7; i++) {
    const strike = atm + i * step;
    const cOI = Math.round((i >= 0 ? 180000 : 75000) / Math.max(bias, 0.72));
    const pOI = Math.round((i <= 0 ? 185000 : 72000) * bias);
    totCall += cOI;
    totPut += pOI;
    rows.push({
      strike,
      isATM: strike === atm,
      ce: { ltp: bs(strike, 'CE'), changePct: Math.round(spotObj.changePct * 30) / 10, delta: Math.round(Math.max(0.08, Math.min(0.92, 0.5 + (spot - strike) / (step * 12))) * 100) / 100, iv: Math.round(baseIv * 10) / 10, oi: cOI, oiChangePct: Math.round(-spotObj.changePct * 3 * 10) / 10, buildup: spotObj.changePct >= 0 ? 'Short Covering' : 'Short Buildup' },
      pe: { ltp: bs(strike, 'PE'), changePct: Math.round(-spotObj.changePct * 30) / 10, delta: Math.round(Math.max(-0.92, Math.min(-0.08, -0.5 + (spot - strike) / (step * 12))) * 100) / 100, iv: Math.round((baseIv + 0.6) * 10) / 10, oi: pOI, oiChangePct: Math.round(spotObj.changePct * 3 * 10) / 10, buildup: spotObj.changePct >= 0 ? 'Long Buildup' : 'Long Unwinding' },
    });
  }
  const pcr = Math.round((totPut / Math.max(totCall, 1)) * 100) / 100;
  const maxCall = rows.reduce((a, b) => (b.ce.oi > a.ce.oi ? b : a), rows[0]);
  const maxPut = rows.reduce((a, b) => (b.pe.oi > a.pe.oi ? b : a), rows[0]);
  const chain = {
    symbol: symbolKey,
    label: symbolKey === 'NIFTY' ? 'NIFTY 50' : symbolKey,
    expiry: `${exp.label} (Est.)`,
    _builtAt: Date.now(),
    lotSize,
    strikeStep: step,
    spot,
    spotChangePct: spotObj.changePct,
    futPrice: spotObj.futPrice || Math.round((spot * 1.0022) * 100) / 100,
    basis: Math.round(((spotObj.futPrice || spot * 1.0022) - spot) * 100) / 100,
    atmStrike: atm,
    atmIv: Math.round(baseIv * 10) / 10,
    pcr,
    maxPain: atm,
    resistanceStrike: maxCall.strike,
    supportStrike: maxPut.strike,
    totalCallOI: totCall,
    totalPutOI: totPut,
    sentiment: pcr >= 1.12 ? 'Bullish' : pcr <= 0.88 ? 'Bearish' : 'Neutral',
    isEstimatedOI: true,
    rows,
  };
  engine.optionChains.set(symbolKey, chain);
  return chain;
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
      // Keep NIFTY & BANKNIFTY real 5m VWAP/EMA/RSI synced on Vercel too (cached 25s)
      if (!lastHistSyncAt || now - lastHistSyncAt >= 25_000) {
        lastHistSyncAt = now;
        await angelEngine.getHistoricalCandles('NIFTY 50', '5m').catch(() => {});
        await angelEngine.getHistoricalCandles('BANKNIFTY', '5m').catch(() => {});
      }
      // Guarantee NIFTY Futures & Options Call/Put panel is ALWAYS populated on live Angel spot
      ensureSyntheticOptionChain(angelEngine, 'NIFTY');
      ensureSyntheticOptionChain(angelEngine, 'BANKNIFTY');

      // Compute institutional Strict 8-Gate signal from real 5m candles + official Angel One NFO LTP, Greeks, PCR, VIX & Breadth
      if (!cachedProNifty || !lastProNiftyAt || now - lastProNiftyAt >= 20_000) {
        lastProNiftyAt = now;
        const bars5d = await angelEngine.getHistoricalCandles('NIFTY 50', '5m', 5).catch(() => []);
        const spot = angelEngine.indices.get('NIFTY 50')?.ltp || 0;
        const oc = angelEngine.getOptionChain('NIFTY');
        const snapQuick = angelEngine.getSnapshot();
        const vix = angelEngine.indices.get('INDIA VIX')?.ltp || 0;
        const baseCtx = {
          vix,
          advancers: snapQuick?.breadth?.advancers ?? -1,
          decliners: snapQuick?.breadth?.decliners ?? -1,
          realPcr: null,
          pcrSource: null,
          greek: null,
        };
        const preliminary = analyzeProNifty(bars5d, spot, oc, 75, null, baseCtx);
        if (preliminary) {
          // Stagger Angel One REST calls (1 call per poll cycle) to respect SmartAPI ~1 req/sec rate limit!
          const phase = lastAuxPhase % 3;
          lastAuxPhase += 1;
          let liveOptQuote = angelEngine.optQuoteCache?.get(
            `NIFTY:${angelEngine.getNextWeeklyExpiryIST().code}:${preliminary.strike}:${preliminary.optionType}`
          )?.quote || null;
          let pcrObj = angelEngine.pcrCache?.pcr !== null ? angelEngine.pcrCache : null;
          let greekObj = angelEngine.getLiveOptionGreeksFromCache
            ? angelEngine.getLiveOptionGreeksFromCache('NIFTY', preliminary.strike, preliminary.optionType)
            : null;

          if (phase === 0 || !liveOptQuote) {
            liveOptQuote = await angelEngine.getLiveOptionQuote('NIFTY', preliminary.strike, preliminary.optionType).catch(() => liveOptQuote);
          } else if (phase === 1 || !pcrObj) {
            pcrObj = await angelEngine.getLiveNiftyPCR().catch(() => pcrObj);
          } else {
            greekObj = await angelEngine.getLiveOptionGreeks('NIFTY', preliminary.strike, preliminary.optionType).catch(() => greekObj);
          }

          const fullCtx = {
            ...baseCtx,
            realPcr: pcrObj?.pcr ?? null,
            pcrSource: pcrObj?.source || null,
            greek: greekObj || null,
          };
          cachedProNifty = analyzeProNifty(bars5d, spot, oc, 75, liveOptQuote, fullCtx);
        }
      } else {
        const liveSpot = angelEngine.indices.get('NIFTY 50')?.ltp;
        if (liveSpot > 0) cachedProNifty.spot = liveSpot;
      }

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

let cachedProNifty = null;
let lastProNiftyAt = 0;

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
    proNifty: cachedProNifty,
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
          ensureSyntheticOptionChain(angelEngine, symbol.toUpperCase());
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

    if (req.method === 'GET' && pathname === '/api/strategy') {
      await ensureFreshData(provider);
      const symbol = parsed.searchParams.get('symbol') || 'NIFTY 50';
      const days = Math.max(5, Math.min(30, Number(parsed.searchParams.get('days')) || 15));
      const capital = Math.max(10000, Number(parsed.searchParams.get('capital')) || 100000);
      const riskPct = Math.max(0.25, Math.min(5, Number(parsed.searchParams.get('risk')) || 1.0));
      const rrTarget = Math.max(1.2, Math.min(4, Number(parsed.searchParams.get('rr')) || 2.0));
      const maxTradesPerDay = Math.max(1, Math.min(5, Number(parsed.searchParams.get('maxTrades')) || 2));

      let bars = [];
      let source = 'mock';
      if (provider === 'angelone') {
        bars = await angelEngine.getHistoricalCandles(symbol, '5m', days).catch(() => []);
        if (bars.length) source = 'angelone';
      }
      if (!bars.length) {
        bars = await yahooEngine.getHistoricalCandles(symbol, '15m').catch(() => []);
        if (bars.length) source = 'yahoo';
      }
      const report = runOrbVwapStrategy(bars, { symbol, capital, riskPct, rrTarget, maxTradesPerDay });
      return sendJson(res, 200, { ...report, source });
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


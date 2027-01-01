import { INDICES, SECTORS, STOCKS, OPTION_CHAIN_SYMBOLS } from '../marketUniverse.js';

const YAHOO_MAP = {
  'NIFTY 50': '^NSEI',
  'BANKNIFTY': '^NSEBANK',
  'FINNIFTY': 'NIFTY_FIN_SERVICE.NS',
  'SENSEX': '^BSESN',
  'INDIA VIX': '^INDIAVIX',
  'RELIANCE': 'RELIANCE.NS',
  'HDFCBANK': 'HDFCBANK.NS',
  'ICICIBANK': 'ICICIBANK.NS',
  'INFY': 'INFY.NS',
  'TCS': 'TCS.NS',
  'SBIN': 'SBIN.NS',
  'AXISBANK': 'AXISBANK.NS',
  'KOTAKBANK': 'KOTAKBANK.NS',
  'LT': 'LT.NS',
  'BHARTIARTL': 'BHARTIARTL.NS',
  'TATAMOTORS': 'TATAMOTORS.NS',
  'MARUTI': 'MARUTI.NS',
  'SUNPHARMA': 'SUNPHARMA.NS',
  'ITC': 'ITC.NS',
  'HINDUNILVR': 'HINDUNILVR.NS',
  'BAJFINANCE': 'BAJFINANCE.NS',
  'TATASTEEL': 'TATASTEEL.NS',
  'ADANIENT': 'ADANIENT.NS',
};

const ALT_SYMBOLS = {
  'FINNIFTY': '^CNXFIN',
  'TATAMOTORS': 'TMPV.NS',
};

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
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

function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p =
    d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function bsPrice(spot, strike, ivPct, daysToExpiry, type) {
  const t = Math.max(daysToExpiry, 0.5) / 365;
  const r = 0.068;
  const sigma = Math.max(ivPct, 6) / 100;
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  if (type === 'CE') {
    return {
      price: Math.max(0.5, round(spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2))),
      delta: round(normCdf(d1), 2),
    };
  }
  return {
    price: Math.max(0.5, round(strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1))),
    delta: round(normCdf(d1) - 1, 2),
  };
}

function classifyBuildup(priceChangePct, oiChangePct) {
  if (priceChangePct >= 0 && oiChangePct >= 0) return 'Long Buildup';
  if (priceChangePct < 0 && oiChangePct >= 0) return 'Short Buildup';
  if (priceChangePct >= 0 && oiChangePct < 0) return 'Short Covering';
  return 'Long Unwinding';
}

function parseYahooCandles(result, isDaily) {
  const timestamps = result?.timestamp || [];
  const q = result?.indicators?.quote?.[0] || {};
  const opens = q.open || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const closes = q.close || [];
  const vols = q.volume || [];

  const out = [];
  let cumPV = 0;
  let cumV = 0;
  const closeArr = [];

  for (let i = 0; i < timestamps.length; i++) {
    const o = opens[i];
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    if (o == null || h == null || l == null || c == null) continue;
    const v = Number(vols[i]) || 0;
    const ts = new Date(timestamps[i] * 1000);
    const typ = (h + l + c) / 3;
    const effV = Math.max(v, 1);
    cumPV += typ * effV;
    cumV += effV;
    closeArr.push(c);

    const time = isDaily
      ? ts.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
      : ts.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });

    out.push({
      t: ts.getTime(),
      time,
      open: round(o),
      high: round(h),
      low: round(l),
      close: round(c),
      price: round(c),
      vwap: round(cumPV / cumV),
      ema9: calcEMA(closeArr, 9),
      ema20: calcEMA(closeArr, 20),
      volume: v,
    });
  }
  return out;
}

async function fetchYahooChart(yahooSym, interval = '5m', range = '1d') {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BharatTradeDesk/1.0)' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${yahooSym}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result?.meta?.regularMarketPrice) throw new Error(`Empty result for ${yahooSym}`);
  return result;
}

export class YahooLiveEngine {
  constructor() {
    this.connected = false;
    this.lastError = null;
    this.lastUpdated = 0;
    this.tickCount = 0;
    this.indices = new Map();
    this.stocks = new Map();
    this.sectors = SECTORS.map((s) => ({ name: s.name, changePct: 0 }));
    this.candlesCache = new Map(); // `${symbol}|${tf}` -> { fetchedAt, candles }
    this.optionChains = new Map();
    this.resolvedSymbols = new Map(Object.entries(YAHOO_MAP));
    this._seedState();
  }

  _seedState() {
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
    }
  }

  async _fetchWithFallback(ourSym, interval = '5m', range = '1d') {
    const primary = this.resolvedSymbols.get(ourSym) || YAHOO_MAP[ourSym];
    if (!primary) return null;
    try {
      return await fetchYahooChart(primary, interval, range);
    } catch {
      const alt = ALT_SYMBOLS[ourSym];
      if (!alt || alt === primary) return null;
      try {
        const res = await fetchYahooChart(alt, interval, range);
        this.resolvedSymbols.set(ourSym, alt);
        return res;
      } catch {
        return null;
      }
    }
  }

  _applyResult(sym, isIndex, result) {
    const meta = result.meta;
    const candles = parseYahooCandles(result, false);
    const ltp = round(meta.regularMarketPrice);
    const prevClose = round(meta.chartPreviousClose || meta.previousClose || ltp);
    const change = round(ltp - prevClose);
    const changePct = round(prevClose ? ((ltp - prevClose) / prevClose) * 100 : 0, 2);
    const open = candles.length ? candles[0].open : round(meta.regularMarketDayLow || ltp);
    const high = round(meta.regularMarketDayHigh || (candles.length ? Math.max(...candles.map((c) => c.high)) : ltp));
    const low = round(meta.regularMarketDayLow || (candles.length ? Math.min(...candles.map((c) => c.low)) : ltp));
    const volume = Number(meta.regularMarketVolume) || candles.reduce((a, c) => a + c.volume, 0);
    const lastBar = candles[candles.length - 1];
    const vwap = lastBar?.vwap || round((high + low + ltp) / 3);
    const closes = candles.map((c) => c.close);
    const ema9 = lastBar?.ema9 || ltp;
    const ema20 = lastBar?.ema20 || ltp;
    const rsi = calcRSI(closes, 14);
    const atr = round(Math.max(ltp * 0.004, (high - low) / 3));

    if (isIndex) {
      const idx = this.indices.get(sym);
      if (!idx) return;
      idx.ltp = ltp;
      idx.prevClose = prevClose;
      idx.open = open;
      idx.high = high;
      idx.low = low;
      idx.change = change;
      idx.changePct = changePct;
      idx.volume = volume;
      idx.vwap = vwap;
      idx.ema9 = ema9;
      idx.ema20 = ema20;
      idx.rsi = rsi;
      idx.atr = atr;
      if (idx.fno) {
        idx.futPrice = round(ltp * (1 + (changePct >= 0 ? 0.0024 : 0.0008)));
        idx.futOI = idx.short === 'NIFTY' ? 14850000 : 3620000;
        idx.futOIChangePct = round(Math.max(-18, Math.min(22, changePct * 3.8)), 2);
        idx.buildup = classifyBuildup(changePct, idx.futOIChangePct);
      }
    } else {
      const stk = this.stocks.get(sym);
      if (!stk) return;
      stk.ltp = ltp;
      stk.prevClose = prevClose;
      stk.open = open;
      stk.high = high;
      stk.low = low;
      stk.change = change;
      stk.changePct = changePct;
      stk.volume = volume;
      stk.volRatio = stk.avgVol ? round(volume / Math.max(1, stk.avgVol), 2) : 1;
      stk.vwap = vwap;
      stk.ema9 = ema9;
      stk.ema20 = ema20;
      stk.rsi = rsi;
      stk.atr = atr;
      stk.futPrice = round(ltp * (1 + (changePct >= 0 ? 0.002 : 0.0006)));
      stk.futOI = Math.round(stk.lotSize * 12500);
      stk.futOIChangePct = round(Math.max(-20, Math.min(26, changePct * 3.2)), 2);
      stk.buildup = classifyBuildup(changePct, stk.futOIChangePct);
      if (ltp > vwap && ema9 >= ema20 && rsi >= 54) stk.trend = 'Strong Bull';
      else if (ltp > vwap && changePct >= 0) stk.trend = 'Bullish';
      else if (ltp < vwap && ema9 <= ema20 && rsi <= 46) stk.trend = 'Strong Bear';
      else if (ltp < vwap && changePct < 0) stk.trend = 'Bearish';
      else stk.trend = 'Consolidation';
    }

    if (candles.length) {
      this.candlesCache.set(`${sym}|5M`, { fetchedAt: Date.now(), candles: candles.slice(-90) });
    }
  }

  _rebuildEstimatedOptionChain(cfg) {
    const spotObj = this.indices.get(cfg.spotSymbol) || this.stocks.get(cfg.spotSymbol);
    if (!spotObj || !spotObj.ltp) return;
    const spot = spotObj.ltp;
    const step = cfg.strikeStep;
    const atmStrike = Math.round(spot / step) * step;
    const vix = this.indices.get('INDIA VIX')?.ltp || 14.0;
    const baseIv = cfg.key === 'BANKNIFTY' ? vix + 2.2 : cfg.key === 'NIFTY' ? vix + 0.5 : vix + 9.0;
    const daysToExpiry = cfg.key === 'NIFTY' ? 3 : 8;

    const rows = [];
    let totalCallOI = 0;
    let totalPutOI = 0;
    const scale = cfg.key === 'NIFTY' ? 135000 : cfg.key === 'BANKNIFTY' ? 52000 : 18000;

    for (let i = -7; i <= 7; i++) {
      const strike = atmStrike + i * step;
      const skew = Math.abs(i) * 0.4;
      const callIv = round(baseIv + skew, 1);
      const putIv = round(baseIv + skew * 1.1, 1);
      const ce = bsPrice(spot, strike, callIv, daysToExpiry, 'CE');
      const pe = bsPrice(spot, strike, putIv, daysToExpiry, 'PE');

      const bias = spotObj.changePct >= 0 ? 1.18 : 0.86;
      const callWeight = (i >= 0 ? 1.45 : 0.55) / Math.max(bias, 0.7);
      const putWeight = (i <= 0 ? 1.45 : 0.55) * bias;
      const callOI = Math.round(scale * callWeight * (1 + Math.exp(-Math.pow(i - 2, 2) / 6)));
      const putOI = Math.round(scale * putWeight * (1 + Math.exp(-Math.pow(i + 2, 2) / 6)));
      totalCallOI += callOI;
      totalPutOI += putOI;

      const cOiChg = round(i >= 0 ? -spotObj.changePct * 4.5 + 3 : -2.5, 1);
      const pOiChg = round(i <= 0 ? spotObj.changePct * 4.5 + 3 : -2.5, 1);

      rows.push({
        strike,
        isATM: strike === atmStrike,
        ce: { ltp: ce.price, changePct: round(spotObj.changePct * 3.1, 1), delta: ce.delta, iv: callIv, oi: callOI, oiChangePct: cOiChg, buildup: classifyBuildup(spotObj.changePct, cOiChg) },
        pe: { ltp: pe.price, changePct: round(-spotObj.changePct * 3.1, 1), delta: pe.delta, iv: putIv, oi: putOI, oiChangePct: pOiChg, buildup: classifyBuildup(-spotObj.changePct, pOiChg) },
      });
    }

    let maxPain = atmStrike;
    let minPain = Infinity;
    for (const cand of rows) {
      let pain = 0;
      for (const r of rows) {
        if (cand.strike > r.strike) pain += (cand.strike - r.strike) * r.ce.oi;
        if (cand.strike < r.strike) pain += (r.strike - cand.strike) * r.pe.oi;
      }
      if (pain < minPain) { minPain = pain; maxPain = cand.strike; }
    }

    const pcr = round(totalPutOI / Math.max(totalCallOI, 1), 2);
    const maxCall = rows.reduce((a, b) => (b.ce.oi > a.ce.oi ? b : a), rows[0]);
    const maxPut = rows.reduce((a, b) => (b.pe.oi > a.pe.oi ? b : a), rows[0]);

    this.optionChains.set(cfg.key, {
      symbol: cfg.key,
      label: cfg.label,
      expiry: `${cfg.expiry} (Est.)`,
      lotSize: cfg.lotSize,
      strikeStep: cfg.strikeStep,
      spot,
      spotChangePct: spotObj.changePct,
      futPrice: spotObj.futPrice,
      basis: spotObj.futPrice ? round(spotObj.futPrice - spot, 2) : 0,
      atmStrike,
      atmIv: round(baseIv, 1),
      pcr,
      maxPain,
      resistanceStrike: maxCall.strike,
      supportStrike: maxPut.strike,
      totalCallOI,
      totalPutOI,
      sentiment: pcr >= 1.12 ? 'Bullish' : pcr <= 0.88 ? 'Bearish' : 'Neutral',
      isEstimatedOI: true,
      rows,
    });
  }

  async poll() {
    try {
      const idxList = INDICES.map((i) => ({ sym: i.symbol, isIdx: true }));
      const stkList = STOCKS.map((s) => ({ sym: s.symbol, isIdx: false }));
      const all = [...idxList, ...stkList];

      let okCount = 0;
      // Fetch in small parallel batches of 6 to stay super polite
      for (let i = 0; i < all.length; i += 6) {
        const batch = all.slice(i, i + 6);
        const results = await Promise.all(
          batch.map((item) => this._fetchWithFallback(item.sym, '5m', '1d').then((res) => ({ item, res })))
        );
        for (const { item, res } of results) {
          if (res) {
            this._applyResult(item.sym, item.isIdx, res);
            okCount += 1;
          }
        }
      }

      if (okCount === 0) throw new Error('Unable to reach live NSE public feed.');

      // Recompute sectors
      const buckets = new Map();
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
        if (!buckets.has(secKey)) buckets.set(secKey, []);
        buckets.get(secKey).push(s.changePct);
      }
      this.sectors = SECTORS.map((sec) => {
        const vals = buckets.get(sec.name);
        return {
          name: sec.name,
          changePct: vals?.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, 2) : 0,
        };
      });

      for (const cfg of OPTION_CHAIN_SYMBOLS) {
        this._rebuildEstimatedOptionChain(cfg);
      }

      this.connected = true;
      this.lastError = null;
      this.lastUpdated = Date.now();
      this.tickCount += 1;
      return { ok: true, okCount };
    } catch (err) {
      this.connected = false;
      this.lastError = err.message || 'Live public feed error';
      return { ok: false, error: this.lastError };
    }
  }

  async getHistoricalCandles(symbol = 'NIFTY 50', tf = '5m') {
    const norm = String(tf || '5m').toUpperCase();
    const map = {
      '1M': { interval: '1m', range: '1d', ttl: 15_000, daily: false },
      '5M': { interval: '5m', range: '1d', ttl: 20_000, daily: false },
      '15M': { interval: '15m', range: '5d', ttl: 45_000, daily: false },
      '1D': { interval: '1d', range: '6mo', ttl: 300_000, daily: true },
    };
    const cfg = map[norm] || map['5M'];
    const key = `${symbol}|${norm}`;
    const cached = this.candlesCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < cfg.ttl) return cached.candles;

    const result = await this._fetchWithFallback(symbol, cfg.interval, cfg.range);
    if (!result) return cached?.candles || [];
    const candles = parseYahooCandles(result, cfg.daily).slice(-90);
    if (candles.length) this.candlesCache.set(key, { fetchedAt: Date.now(), candles });
    return candles;
  }

  getCandles(symbol = 'NIFTY 50', tf = '5M') {
    return this.candlesCache.get(`${symbol}|${tf.toUpperCase()}`)?.candles || this.candlesCache.get(`${symbol}|5M`)?.candles || [];
  }

  getOptionChain(symbolKey = 'NIFTY') {
    return this.optionChains.get(symbolKey.toUpperCase()) || null;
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
        lotSize: idx.lotSize,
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
        lotSize: s.lotSize,
      });
    }
    return list.sort((a, b) => Math.abs(b.oiChangePct) - Math.abs(a.oiChangePct));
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
        pcr: niftyChain?.pcr ?? 1.0,
        maxPain: niftyChain?.maxPain ?? 0,
        support: niftyChain?.supportStrike ?? 0,
        resistance: niftyChain?.resistanceStrike ?? 0,
        atmIv: niftyChain?.atmIv ?? 14.0,
        sentiment: niftyChain?.sentiment ?? 'Neutral',
      },
      optionSymbols: OPTION_CHAIN_SYMBOLS.map((c) => ({ key: c.key, label: c.label })),
      futuresScreener: this.getFuturesScreener(),
    };
  }
}

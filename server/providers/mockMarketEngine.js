import { INDICES, SECTORS, STOCKS, OPTION_CHAIN_SYMBOLS } from '../marketUniverse.js';

function randNormal() {
  // Box-Muller transform for realistic price shocks
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

function round(val, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

function calcEMA(series, period) {
  if (!series.length) return 0;
  const k = 2 / (period + 1);
  let ema = series[0];
  for (let i = 1; i < series.length; i++) {
    ema = series[i] * k + ema * (1 - k);
  }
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
  const rs = gains / losses;
  return round(100 - 100 / (1 + rs), 1);
}

function classifyBuildup(priceChangePct, oiChangePct) {
  if (priceChangePct >= 0 && oiChangePct >= 0) return 'Long Buildup';
  if (priceChangePct < 0 && oiChangePct >= 0) return 'Short Buildup';
  if (priceChangePct >= 0 && oiChangePct < 0) return 'Short Covering';
  return 'Long Unwinding';
}

function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p =
    d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function priceOption(spot, strike, ivPct, daysToExpiry, type) {
  const t = Math.max(daysToExpiry, 0.5) / 365;
  const r = 0.068;
  const sigma = Math.max(ivPct, 6) / 100;
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  if (type === 'CE') {
    const price = spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2);
    const delta = normCdf(d1);
    return { price: Math.max(0.5, round(price)), delta: round(delta, 2) };
  }
  const price = strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1);
  const delta = normCdf(d1) - 1;
  return { price: Math.max(0.5, round(price)), delta: round(delta, 2) };
}

function formatTimeLabel(date) {
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
}

export class MockMarketEngine {
  constructor() {
    this.tickCount = 0;
    this.lastUpdated = Date.now();
    this.indices = new Map();
    this.stocks = new Map();
    this.sectors = [];
    this.candles = new Map();
    this.optionChains = new Map();
    this.marketRegime = 0.00012; // subtle intraday drift
    this._seed();
  }

  _seed() {
    const now = Date.now();
    for (const idx of INDICES) {
      const prevClose = idx.basePrice;
      const startOffset = idx.isVix ? (Math.random() - 0.48) * 0.45 : (Math.random() - 0.42) * 0.009;
      const open = round(prevClose * (1 + startOffset * 0.35));
      const state = {
        ...idx,
        prevClose,
        open,
        ltp: open,
        high: open,
        low: open,
        change: 0,
        changePct: 0,
        vwap: open,
        ema9: open,
        ema20: open,
        rsi: 50,
        atr: round(prevClose * idx.vol * 2.2),
        futPrice: idx.fno ? round(open * (1 + 0.0022 + Math.random() * 0.0018)) : null,
        futOI: idx.fno ? Math.round((idx.short === 'NIFTY' ? 14200000 : 3400000) * (0.85 + Math.random() * 0.3)) : 0,
        futOIChangePct: round((Math.random() - 0.44) * 9, 2),
        buildup: 'Long Buildup',
        volume: 0,
        avgVol: 1000000,
        _cumPV: 0,
        _cumV: 0,
      };
      this.indices.set(idx.symbol, state);
      this.candles.set(idx.symbol, []);
    }

    for (const stk of STOCKS) {
      const prevClose = stk.basePrice;
      const initialDrift = (Math.random() - 0.46) * 0.014;
      const open = round(prevClose * (1 + initialDrift * 0.45));
      const state = {
        ...stk,
        prevClose,
        open,
        ltp: open,
        high: open,
        low: open,
        change: 0,
        changePct: 0,
        vwap: open,
        ema9: open,
        ema20: open,
        rsi: 50,
        atr: round(prevClose * stk.vol * 2.4),
        volume: Math.round(stk.avgVol * 0.22),
        volRatio: 1.0,
        futPrice: round(open * (1 + 0.0015 + Math.random() * 0.003)),
        futOI: Math.round((stk.lotSize * 12000) * (0.7 + Math.random() * 0.6)),
        futOIChangePct: round((Math.random() - 0.45) * 14, 2),
        buildup: 'Long Buildup',
        trend: 'Neutral',
        _cumPV: 0,
        _cumV: 0,
      };
      this.stocks.set(stk.symbol, state);
      this.candles.set(stk.symbol, []);
    }

    this.sectors = SECTORS.map((s) => ({
      name: s.name,
      changePct: round(s.baseChange + (Math.random() - 0.5) * 0.6, 2),
    }));

    // Build initial 75 intraday candles aligned to NSE session feel (09:15 IST onward)
    for (let i = 75; i >= 1; i--) {
      const t = new Date(now - i * 60 * 1000);
      this._stepInternal(t, true);
    }

    // Seed option chains
    for (const cfg of OPTION_CHAIN_SYMBOLS) {
      this._rebuildOptionChain(cfg);
    }
  }

  step() {
    this.tickCount += 1;
    // Slowly evolve market regime every 20 ticks
    if (this.tickCount % 20 === 0) {
      this.marketRegime = (Math.random() - 0.47) * 0.0005;
    }
    const now = new Date();
    this._stepInternal(now, false);
    for (const cfg of OPTION_CHAIN_SYMBOLS) {
      this._rebuildOptionChain(cfg);
    }
    this.lastUpdated = now.getTime();
  }

  _stepInternal(timestamp, isSeed) {
    const label = formatTimeLabel(timestamp);
    const broadFactor = randNormal() * 0.0008 + this.marketRegime;

    // 1. Update indices
    for (const idx of this.indices.values()) {
      const shock = idx.isVix
        ? -broadFactor * 2.2 + randNormal() * idx.vol
        : broadFactor * (idx.short === 'BANKNIFTY' ? 1.18 : 1.0) + randNormal() * idx.vol * 0.65;
      const next = Math.max(idx.isVix ? 9.5 : idx.prevClose * 0.94, idx.ltp * (1 + shock));
      idx.ltp = round(next, idx.isVix ? 2 : 2);
      idx.high = Math.max(idx.high, idx.ltp);
      idx.low = Math.min(idx.low, idx.ltp);
      idx.change = round(idx.ltp - idx.prevClose);
      idx.changePct = round(((idx.ltp - idx.prevClose) / idx.prevClose) * 100, 2);

      const tickVol = Math.max(1000, Math.round(18000 + Math.abs(shock) * 9000000));
      idx.volume += tickVol;
      idx._cumPV += idx.ltp * tickVol;
      idx._cumV += tickVol;
      idx.vwap = round(idx._cumPV / idx._cumV);

      const series = this.candles.get(idx.symbol);
      const prevCloseBar = series.length ? (series[series.length - 1].close ?? series[series.length - 1].price) : idx.open;
      const barOpen = round(prevCloseBar);
      const barClose = idx.ltp;
      const wickScale = idx.prevClose * idx.vol * (isSeed ? 0.55 : 0.42);
      const barHigh = round(Math.max(barOpen, barClose) + Math.abs(randNormal()) * wickScale);
      const barLow = round(Math.min(barOpen, barClose) - Math.abs(randNormal()) * wickScale);
      series.push({
        t: timestamp.getTime(),
        time: label,
        open: barOpen,
        high: barHigh,
        low: barLow,
        close: barClose,
        price: barClose,
        vwap: idx.vwap,
        volume: tickVol,
        ema9: idx.ema9,
        ema20: idx.ema20,
      });
      if (series.length > 160) series.shift();
      const closes = series.map((p) => p.close);
      idx.ema9 = calcEMA(closes, 9);
      idx.ema20 = calcEMA(closes, 20);
      series[series.length - 1].ema9 = idx.ema9;
      series[series.length - 1].ema20 = idx.ema20;
      idx.rsi = calcRSI(closes, 14);

      if (idx.fno) {
        const basisPct = 0.0018 + Math.sin(this.tickCount * 0.06) * 0.0008 + (idx.changePct > 0 ? 0.0007 : -0.0004);
        idx.futPrice = round(idx.ltp * (1 + basisPct));
        const oiDrift = (shock * 110) + randNormal() * 0.08;
        idx.futOIChangePct = round(Math.max(-22, Math.min(28, idx.futOIChangePct + oiDrift)), 2);
        idx.futOI = Math.max(100000, Math.round(idx.futOI * (1 + oiDrift * 0.0015)));
        idx.buildup = classifyBuildup(idx.changePct, idx.futOIChangePct);
      }
    }

    // 2. Update stocks
    for (const stk of this.stocks.values()) {
      const idio = randNormal() * stk.vol * 0.65;
      const shock = broadFactor * stk.beta + idio;
      const next = Math.max(stk.prevClose * 0.92, Math.min(stk.prevClose * 1.08, stk.ltp * (1 + shock)));
      stk.ltp = round(next, 2);
      stk.high = Math.max(stk.high, stk.ltp);
      stk.low = Math.min(stk.low, stk.ltp);
      stk.change = round(stk.ltp - stk.prevClose);
      stk.changePct = round(((stk.ltp - stk.prevClose) / stk.prevClose) * 100, 2);

      const tickVol = Math.max(
        500,
        Math.round((stk.avgVol / 375) * (0.65 + Math.abs(shock) * 420 + Math.random() * 0.8))
      );
      stk.volume += tickVol;
      stk._cumPV += stk.ltp * tickVol;
      stk._cumV += tickVol;
      stk.vwap = round(stk._cumPV / stk._cumV);
      stk.volRatio = round((stk.volume / (stk.avgVol * 0.45)), 2);

      const series = this.candles.get(stk.symbol);
      const prevCloseBar = series.length ? (series[series.length - 1].close ?? series[series.length - 1].price) : stk.open;
      const barOpen = round(prevCloseBar);
      const barClose = stk.ltp;
      const wickScale = stk.prevClose * stk.vol * (isSeed ? 0.55 : 0.42);
      const barHigh = round(Math.max(barOpen, barClose) + Math.abs(randNormal()) * wickScale);
      const barLow = round(Math.min(barOpen, barClose) - Math.abs(randNormal()) * wickScale);
      series.push({
        t: timestamp.getTime(),
        time: label,
        open: barOpen,
        high: barHigh,
        low: barLow,
        close: barClose,
        price: barClose,
        vwap: stk.vwap,
        volume: tickVol,
        ema9: stk.ema9,
        ema20: stk.ema20,
      });
      if (series.length > 160) series.shift();
      const closes = series.map((p) => p.close);
      stk.ema9 = calcEMA(closes, 9);
      stk.ema20 = calcEMA(closes, 20);
      series[series.length - 1].ema9 = stk.ema9;
      series[series.length - 1].ema20 = stk.ema20;
      stk.rsi = calcRSI(closes, 14);

      const basisPct = 0.0014 + (stk.changePct * 0.0004) + randNormal() * 0.0002;
      stk.futPrice = round(stk.ltp * (1 + basisPct));
      const oiDelta = (stk.changePct >= 0 ? 0.04 : 0.02) + randNormal() * 0.12 + Math.abs(shock) * 80 * (Math.random() > 0.42 ? 1 : -1);
      stk.futOIChangePct = round(Math.max(-24, Math.min(32, stk.futOIChangePct + (isSeed ? oiDelta * 0.4 : oiDelta))), 2);
      stk.futOI = Math.max(50000, Math.round(stk.futOI * (1 + oiDelta * 0.0012)));
      stk.buildup = classifyBuildup(stk.changePct, stk.futOIChangePct);

      if (stk.ltp > stk.vwap && stk.ema9 >= stk.ema20 && stk.rsi >= 56) stk.trend = 'Strong Bull';
      else if (stk.ltp > stk.vwap && stk.changePct >= 0) stk.trend = 'Bullish';
      else if (stk.ltp < stk.vwap && stk.ema9 <= stk.ema20 && stk.rsi <= 44) stk.trend = 'Strong Bear';
      else if (stk.ltp < stk.vwap && stk.changePct < 0) stk.trend = 'Bearish';
      else stk.trend = 'Consolidation';
    }

    // 3. Recompute sector performance from constituent stocks + slight drift
    const sectorBuckets = new Map();
    for (const s of this.stocks.values()) {
      const key =
        s.sector === 'Banking' ? 'NIFTY BANK'
        : s.sector === 'IT' ? 'NIFTY IT'
        : s.sector === 'Auto' ? 'NIFTY AUTO'
        : s.sector === 'Pharma' ? 'NIFTY PHARMA'
        : s.sector === 'Energy' ? 'NIFTY ENERGY'
        : s.sector === 'FMCG' ? 'NIFTY FMCG'
        : s.sector === 'Metal' ? 'NIFTY METAL'
        : 'NIFTY REALTY';
      if (!sectorBuckets.has(key)) sectorBuckets.set(key, []);
      sectorBuckets.get(key).push(s.changePct);
    }
    this.sectors = this.sectors.map((sec) => {
      const vals = sectorBuckets.get(sec.name);
      if (vals && vals.length) {
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
        return { name: sec.name, changePct: round(avg, 2) };
      }
      return { name: sec.name, changePct: round(sec.changePct + broadFactor * 85 + randNormal() * 0.04, 2) };
    });
  }

  _rebuildOptionChain(cfg) {
    const spotObj = this.indices.get(cfg.spotSymbol) || this.stocks.get(cfg.spotSymbol);
    if (!spotObj) return;
    const spot = spotObj.ltp;
    const step = cfg.strikeStep;
    const atmStrike = Math.round(spot / step) * step;
    const vix = this.indices.get('INDIA VIX')?.ltp || 13.8;
    const baseIv = spotObj.symbol.includes('BANK') ? vix + 2.1 : spotObj.symbol.includes('NIFTY') ? vix + 0.4 : vix + 9.5;
    const daysToExpiry = cfg.key === 'NIFTY' ? 3 : 8;

    const existing = this.optionChains.get(cfg.key);
    const oldMap = new Map();
    if (existing) {
      for (const r of existing.rows) oldMap.set(r.strike, r);
    }

    const rows = [];
    let totalCallOI = 0;
    let totalPutOI = 0;

    for (let i = -7; i <= 7; i++) {
      const strike = atmStrike + i * step;
      const dist = Math.abs(i);
      const skew = i < 0 ? Math.abs(i) * 0.45 : i * 0.3;
      const callIv = round(baseIv + skew * 0.8 + (Math.random() - 0.5) * 0.35, 1);
      const putIv = round(baseIv + skew * 1.05 + (Math.random() - 0.5) * 0.35, 1);

      const ceOpt = priceOption(spot, strike, callIv, daysToExpiry, 'CE');
      const peOpt = priceOption(spot, strike, putIv, daysToExpiry, 'PE');

      const prev = oldMap.get(strike);
      const scale = cfg.key === 'NIFTY' ? 120000 : cfg.key === 'BANKNIFTY' ? 48000 : 18000;

      // Higher Call OI above spot (resistance), higher Put OI below spot (support)
      const callWeight = i >= 0 ? 1.35 + Math.exp(-Math.pow(i - 2, 2) / 5) * 1.6 : 0.45 + Math.exp(-dist / 4) * 0.5;
      const putWeight = i <= 0 ? 1.45 + Math.exp(-Math.pow(i + 2, 2) / 5) * 1.7 : 0.42 + Math.exp(-dist / 4) * 0.45;

      const callOI = prev
        ? Math.max(5000, Math.round(prev.ce.oi + randNormal() * scale * 0.04 + (spotObj.changePct < 0 ? scale * 0.015 : -scale * 0.008)))
        : Math.round(scale * callWeight * (0.85 + Math.random() * 0.35));
      const putOI = prev
        ? Math.max(5000, Math.round(prev.pe.oi + randNormal() * scale * 0.04 + (spotObj.changePct >= 0 ? scale * 0.016 : -scale * 0.007)))
        : Math.round(scale * putWeight * (0.85 + Math.random() * 0.35));

      const callOIChgPct = prev
        ? round(Math.max(-25, Math.min(45, prev.ce.oiChangePct + randNormal() * 0.35)), 1)
        : round((i >= 0 ? 6 : -3) + (Math.random() - 0.35) * 16, 1);
      const putOIChgPct = prev
        ? round(Math.max(-25, Math.min(45, prev.pe.oiChangePct + randNormal() * 0.35)), 1)
        : round((i <= 0 ? 8 : -2) + (Math.random() - 0.35) * 18, 1);

      const ceChangePct = prev ? round(((ceOpt.price - prev.ce.ltp) / Math.max(prev.ce.ltp, 1)) * 100, 1) : round(spotObj.changePct * 3.2, 1);
      const peChangePct = prev ? round(((peOpt.price - prev.pe.ltp) / Math.max(prev.pe.ltp, 1)) * 100, 1) : round(-spotObj.changePct * 3.1, 1);

      totalCallOI += callOI;
      totalPutOI += putOI;

      rows.push({
        strike,
        isATM: strike === atmStrike,
        ce: {
          ltp: ceOpt.price,
          changePct: ceChangePct,
          delta: ceOpt.delta,
          iv: callIv,
          oi: callOI,
          oiChangePct: callOIChgPct,
          buildup: classifyBuildup(spotObj.changePct, callOIChgPct),
        },
        pe: {
          ltp: peOpt.price,
          changePct: peChangePct,
          delta: peOpt.delta,
          iv: putIv,
          oi: putOI,
          oiChangePct: putOIChgPct,
          buildup: classifyBuildup(-spotObj.changePct, putOIChgPct),
        },
      });
    }

    // Calculate Max Pain strike (strike minimizing total intrinsic payout to option buyers)
    let maxPain = atmStrike;
    let minPainValue = Infinity;
    for (const candidate of rows) {
      let totalPain = 0;
      for (const r of rows) {
        if (candidate.strike > r.strike) {
          totalPain += (candidate.strike - r.strike) * r.ce.oi;
        }
        if (candidate.strike < r.strike) {
          totalPain += (r.strike - candidate.strike) * r.pe.oi;
        }
      }
      if (totalPain < minPainValue) {
        minPainValue = totalPain;
        maxPain = candidate.strike;
      }
    }

    const pcr = round(totalPutOI / Math.max(totalCallOI, 1), 2);
    const maxCallRow = rows.reduce((a, b) => (b.ce.oi > a.ce.oi ? b : a), rows[0]);
    const maxPutRow = rows.reduce((a, b) => (b.pe.oi > a.pe.oi ? b : a), rows[0]);
    const atmRow = rows.find((r) => r.isATM) || rows[Math.floor(rows.length / 2)];

    this.optionChains.set(cfg.key, {
      symbol: cfg.key,
      label: cfg.label,
      expiry: cfg.expiry,
      lotSize: cfg.lotSize,
      strikeStep: cfg.strikeStep,
      spot: spotObj.ltp,
      spotChangePct: spotObj.changePct,
      futPrice: spotObj.futPrice,
      basis: spotObj.futPrice ? round(spotObj.futPrice - spotObj.ltp, 2) : 0,
      atmStrike,
      atmIv: atmRow ? round((atmRow.ce.iv + atmRow.pe.iv) / 2, 1) : round(baseIv, 1),
      pcr,
      maxPain,
      resistanceStrike: maxCallRow.strike,
      supportStrike: maxPutRow.strike,
      totalCallOI,
      totalPutOI,
      sentiment: pcr >= 1.15 ? 'Bullish' : pcr <= 0.85 ? 'Bearish' : 'Neutral',
      rows,
    });
  }

  getOptionChain(symbolKey = 'NIFTY') {
    const key = symbolKey.toUpperCase();
    return this.optionChains.get(key) || this.optionChains.get('NIFTY');
  }

  getCandles(symbol = 'NIFTY 50') {
    return this.candles.get(symbol) || this.candles.get('NIFTY 50') || [];
  }

  getLivePrice(symbol, optionStrike = null, optionType = null) {
    if (optionStrike && optionType) {
      const chain = this.optionChains.get(symbol.toUpperCase());
      const row = chain?.rows?.find((r) => r.strike === Number(optionStrike));
      if (row) return optionType === 'CE' ? row.ce.ltp : row.pe.ltp;
    }
    if (this.indices.has(symbol)) return this.indices.get(symbol).ltp;
    if (this.stocks.has(symbol)) return this.stocks.get(symbol).ltp;
    return null;
  }

  getFuturesScreener() {
    const list = [];
    for (const idx of this.indices.values()) {
      if (!idx.fno) continue;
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
    const indices = Array.from(this.indices.values()).map(({ _cumPV, _cumV, ...rest }) => rest);
    const stocks = Array.from(this.stocks.values()).map(({ _cumPV, _cumV, ...rest }) => rest);
    const advancers = stocks.filter((s) => s.changePct > 0).length;
    const decliners = stocks.filter((s) => s.changePct < 0).length;
    const unchanged = stocks.length - advancers - decliners;

    const topGainers = [...stocks].sort((a, b) => b.changePct - a.changePct).slice(0, 10);
    const topLosers = [...stocks].sort((a, b) => a.changePct - b.changePct).slice(0, 10);
    const niftyChain = this.optionChains.get('NIFTY');

    return {
      timestamp: this.lastUpdated,
      tickCount: this.tickCount,
      indices,
      stocks,
      topGainers,
      topLosers,
      sectors: this.sectors,
      breadth: {
        advancers,
        decliners,
        unchanged,
        total: stocks.length,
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

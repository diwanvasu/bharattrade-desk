/**
 * Institutional NIFTY 50 Option Buying Framework
 * Based on publicly documented Indian price-action standards (Zerodha Varsity / Mark Fisher):
 *   1. CPR (Central Pivot Range: TC, P, BC + Width % Day Regime)
 *   2. PDH / PDL (Previous Day High & Low)
 *   3. Supertrend (10, 3) — direction & dynamic trailing stop loss
 *   4. ADX (14) — trend strength filter (> 20 trending, <= 20 chop/no-trade)
 *   5. VWAP — institutional intraday bias
 */

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function toISTDateKey(tsMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(tsMs));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  return `${m.year}-${m.month}-${m.day}`;
}

function calcATR(bars, period = 10) {
  const tr = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) {
      tr.push(bars[i].high - bars[i].low);
    } else {
      const prevClose = bars[i - 1].close;
      tr.push(Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - prevClose),
        Math.abs(bars[i].low - prevClose)
      ));
    }
  }
  const atr = new Array(bars.length).fill(0);
  if (bars.length < period) return atr;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  atr[period - 1] = sum / period;
  for (let i = period; i < bars.length; i++) {
    atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  }
  return atr;
}

export function calcSupertrend(bars, period = 10, multiplier = 3) {
  if (bars.length < period + 2) return { trend: 'NEUTRAL', value: 0 };
  const atr = calcATR(bars, period);
  const finalUpper = new Array(bars.length).fill(0);
  const finalLower = new Array(bars.length).fill(0);
  const dir = new Array(bars.length).fill(1); // 1 = Green/Bullish, -1 = Red/Bearish

  for (let i = period - 1; i < bars.length; i++) {
    const hl2 = (bars[i].high + bars[i].low) / 2;
    const basicUpper = hl2 + multiplier * atr[i];
    const basicLower = hl2 - multiplier * atr[i];

    if (i === period - 1) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      dir[i] = bars[i].close >= hl2 ? 1 : -1;
      continue;
    }

    finalUpper[i] =
      basicUpper < finalUpper[i - 1] || bars[i - 1].close > finalUpper[i - 1]
        ? basicUpper
        : finalUpper[i - 1];
    finalLower[i] =
      basicLower > finalLower[i - 1] || bars[i - 1].close < finalLower[i - 1]
        ? basicLower
        : finalLower[i - 1];

    if (dir[i - 1] === 1) {
      dir[i] = bars[i].close < finalLower[i] ? -1 : 1;
    } else {
      dir[i] = bars[i].close > finalUpper[i] ? 1 : -1;
    }
  }

  const last = bars.length - 1;
  return {
    trend: dir[last] === 1 ? 'GREEN' : 'RED',
    value: round(dir[last] === 1 ? finalLower[last] : finalUpper[last]),
  };
}

export function calcADX(bars, period = 14) {
  if (bars.length < period * 2) return { adx: 18, plusDI: 0, minusDI: 0 };
  const tr = [0];
  const plusDM = [0];
  const minusDM = [0];

  for (let i = 1; i < bars.length; i++) {
    const upMove = bars[i].high - bars[i - 1].high;
    const downMove = bars[i - 1].low - bars[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    tr.push(Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close)
    ));
  }

  let sTR = 0, sPlus = 0, sMinus = 0;
  for (let i = 1; i <= period; i++) {
    sTR += tr[i]; sPlus += plusDM[i]; sMinus += minusDM[i];
  }

  const dxArr = [];
  let lastPlusDI = 0, lastMinusDI = 0;
  for (let i = period; i < bars.length; i++) {
    if (i > period) {
      sTR = sTR - sTR / period + tr[i];
      sPlus = sPlus - sPlus / period + plusDM[i];
      sMinus = sMinus - sMinus / period + minusDM[i];
    }
    const pDI = sTR > 0 ? (100 * sPlus) / sTR : 0;
    const mDI = sTR > 0 ? (100 * sMinus) / sTR : 0;
    lastPlusDI = pDI;
    lastMinusDI = mDI;
    const diSum = pDI + mDI;
    dxArr.push(diSum > 0 ? (100 * Math.abs(pDI - mDI)) / diSum : 0);
  }

  let adx = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(period, dxArr.length));
  for (let i = period; i < dxArr.length; i++) {
    adx = (adx * (period - 1) + dxArr[i]) / period;
  }
  return { adx: round(adx, 1), plusDI: round(lastPlusDI, 1), minusDI: round(lastMinusDI, 1) };
}

export function analyzeProNifty(rawBars, liveSpot, optionChain = null, lotSize = 75) {
  if (!Array.isArray(rawBars) || rawBars.length < 25) return null;

  const bars = rawBars
    .map((b) => ({
      t: b.t || Date.now(),
      open: Number(b.open ?? b.price ?? b.close),
      high: Number(b.high ?? b.price ?? b.close),
      low: Number(b.low ?? b.price ?? b.close),
      close: Number(b.close ?? b.price),
      volume: Number(b.volume) || 0,
      vwap: Number(b.vwap) || 0,
    }))
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.t - b.t);

  if (bars.length < 25) return null;

  const spot = round(liveSpot || bars[bars.length - 1].close);

  // Group by IST trading day to compute exact Previous Day High/Low & CPR
  const byDay = new Map();
  for (const b of bars) {
    const k = toISTDateKey(b.t);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(b);
  }
  const days = Array.from(byDay.keys()).sort();
  const todayBars = byDay.get(days[days.length - 1]) || bars.slice(-20);
  const prevBars = days.length >= 2 ? byDay.get(days[days.length - 2]) : bars.slice(0, Math.floor(bars.length / 2));

  const pdh = round(Math.max(...prevBars.map((b) => b.high)));
  const pdl = round(Math.min(...prevBars.map((b) => b.low)));
  const pdc = round(prevBars[prevBars.length - 1].close);

  const pivot = (pdh + pdl + pdc) / 3;
  const bcRaw = (pdh + pdl) / 2;
  const tcRaw = pivot - bcRaw + pivot;
  const tc = round(Math.max(tcRaw, bcRaw));
  const bc = round(Math.min(tcRaw, bcRaw));
  const p = round(pivot);
  const r1 = round(2 * pivot - pdl);
  const s1 = round(2 * pivot - pdh);
  const cprWidthPct = round(((tc - bc) / Math.max(p, 1)) * 100, 2);
  const cprRegime = cprWidthPct <= 0.25 ? 'NARROW (Trending Day)' : cprWidthPct >= 0.55 ? 'WIDE (Sideways — Caution)' : 'MEDIUM (Normal Day)';

  // Today VWAP (fallback to typical price average if index volume is 0)
  let cumPV = 0, cumV = 0;
  for (const b of todayBars) {
    const typ = (b.high + b.low + b.close) / 3;
    const effV = Math.max(b.volume, 1);
    cumPV += typ * effV;
    cumV += effV;
  }
  const vwap = round(cumPV / Math.max(cumV, 1));

  // Supertrend (10, 3) & ADX (14)
  const st = calcSupertrend(bars, 10, 3);
  const adxInfo = calcADX(bars, 14);
  const isTrending = adxInfo.adx >= 20;
  const isWideChop = cprWidthPct >= 0.55 && spot >= bc && spot <= tc;

  // 5-Rule Institutional Checklist
  const ceSt = st.trend === 'GREEN';
  const peSt = st.trend === 'RED';
  const aboveVwap = spot > vwap;
  const ceBreak = spot > tc || spot > pdh;
  const peBreak = spot < bc || spot < pdl;

  const ceScore =
    (ceSt ? 25 : 0) +
    (aboveVwap ? 20 : 0) +
    (isTrending && adxInfo.plusDI >= adxInfo.minusDI ? 20 : isTrending ? 10 : 0) +
    (ceBreak ? 20 : 0) +
    (!isWideChop ? 15 : 0);

  const peScore =
    (peSt ? 25 : 0) +
    (!aboveVwap ? 20 : 0) +
    (isTrending && adxInfo.minusDI > adxInfo.plusDI ? 20 : isTrending ? 10 : 0) +
    (peBreak ? 20 : 0) +
    (!isWideChop ? 15 : 0);

  let verdict = 'WAIT';
  let verdictLabel = 'WAIT / NO TRADE (Protect Capital)';
  let optionType = ceScore >= peScore ? 'CE' : 'PE';
  let score = Math.max(ceScore, peScore);

  if (ceScore >= 80 && !isWideChop && isTrending) {
    verdict = 'BUY_CE';
    verdictLabel = 'BUY CALL (CE)';
    optionType = 'CE';
    score = ceScore;
  } else if (peScore >= 80 && !isWideChop && isTrending) {
    verdict = 'BUY_PE';
    verdictLabel = 'BUY PUT (PE)';
    optionType = 'PE';
    score = peScore;
  }

  // Tighten index SL: use tighter of Supertrend OR recent 3-candle swing (capped at ~28 pts for NIFTY — no giant SL gap!)
  const recent3 = todayBars.slice(-3);
  const swingLow = recent3.length ? round(Math.min(...recent3.map((b) => b.low))) : spot - 22;
  const swingHigh = recent3.length ? round(Math.max(...recent3.map((b) => b.high))) : spot + 22;
  const maxIndexRisk = Math.max(20, Math.round(spot * 0.0011)); // ~28 pts on NIFTY 25,300
  const rawIdxSl = optionType === 'CE' ? Math.max(st.value || swingLow, swingLow) : Math.min(st.value || swingHigh, swingHigh);
  const tightIndexSl =
    optionType === 'CE'
      ? round(Math.max(rawIdxSl, spot - maxIndexRisk))
      : round(Math.min(rawIdxSl, spot + maxIndexRisk));
  const indexRiskPts = round(Math.abs(spot - tightIndexSl), 1);

  // Recommend ATM or 1-strike ITM option (reduces theta decay trap vs deep OTM!)
  const step = 50;
  const atm = Math.round(spot / step) * step;
  const strike = optionType === 'CE' ? atm - step : atm + step; // 1-strike ITM!
  const row = optionChain?.rows?.find((r) => r.strike === atm) || optionChain?.rows?.find((r) => r.strike === strike);
  const optLtp = row ? (optionType === 'CE' ? row.ce.ltp : row.pe.ltp) : 145;
  const entry = round(optLtp);
  // Tighter realistic intraday SL: 12% of option premium (or ~14–22 pts, ~₹1,100–₹1,700/lot instead of wide 20%!)
  const optRisk = Math.max(8, Math.min(22, round(entry * 0.12)));
  const stopLoss = round(Math.max(1, entry - optRisk));
  const target1 = round(entry + optRisk * 1.5); // 1:1.5 R:R
  const target2 = round(entry + optRisk * 2.2); // 1:2.2 R:R
  const riskPerLot = round((entry - stopLoss) * lotSize, 0);

  // Overextended / chase protection: if spot ran far from VWAP (>0.45%), warn to wait for pullback!
  const vwapGapPct = round((Math.abs(spot - vwap) / Math.max(vwap, 1)) * 100, 2);
  const chaseWarning = vwapGapPct > 0.45 ? `Price ${vwapGapPct}% away from VWAP — wait for pullback near ₹${round(vwap, 0)}` : null;

  return {
    framework: 'CPR + Supertrend(10,3) + ADX(14) + VWAP + PDH/PDL',
    spot,
    verdict,
    verdictLabel,
    optionType,
    strike: atm,
    itmTip: chaseWarning || `Prefer ATM ${atm} ${optionType} or 1-ITM ${strike} ${optionType} (tight 12% SL, verify exact LTP in Angel One)`,
    contract: `NIFTY ${atm} ${optionType}`,
    entry,
    stopLoss,
    target1,
    target2,
    indexSl: tightIndexSl,
    indexRiskPts,
    indexTarget: optionType === 'CE' ? r1 : s1,
    optRiskPts: optRisk,
    riskPerLot,
    lotSize,
    isEstimatedOpt: Boolean(optionChain?.isEstimatedOI),
    score,
    bullScore: ceScore,
    bearScore: peScore,
    strength: score >= 85 ? 'STRONG' : score >= 65 ? 'MODERATE' : 'WEAK / CHOP',
    levels: { pdh, pdl, pdc, tc, p, bc, r1, s1, cprWidthPct, cprRegime, vwap },
    supertrend: st,
    adx: adxInfo,
    checks: [
      { label: 'Supertrend (10,3)', status: ceSt ? 'CALL' : peSt ? 'PUT' : 'WAIT', detail: `${st.trend} @ ₹${st.value} (Dynamic SL)` },
      { label: 'VWAP Filter', status: aboveVwap ? 'CALL' : 'PUT', detail: `Spot ₹${spot} ${aboveVwap ? '>' : '<'} VWAP ₹${vwap}` },
      { label: 'ADX (14) Strength', status: isTrending ? (adxInfo.plusDI >= adxInfo.minusDI ? 'CALL' : 'PUT') : 'WAIT', detail: `ADX ${adxInfo.adx} (${isTrending ? 'TRENDING >20' : 'CHOP ≤20 — Avoid!'})` },
      { label: 'CPR / PDH-PDL', status: ceBreak ? 'CALL' : peBreak ? 'PUT' : 'WAIT', detail: `TC ₹${tc} / BC ₹${bc} · PDH ₹${pdh} / PDL ₹${pdl}` },
      { label: 'CPR Day Regime', status: isWideChop ? 'WAIT' : 'CALL', detail: `${cprRegime} (${cprWidthPct}%)` },
    ],
    updatedAt: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }),
  };
}

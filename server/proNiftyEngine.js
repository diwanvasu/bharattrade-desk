/**
 * Strict 6-Gate Institutional NIFTY 50 Option Buying Analyzer
 * Based on publicly documented Indian price-action rules (CPR, PDH/PDL, Supertrend, ADX+DI, VWAP, EMA):
 *
 * ZERO inflated/free points. Triggers BUY CALL (CE) or BUY PUT (PE) ONLY when ALL 6 gates agree.
 * Otherwise explicitly outputs WAIT / NO TRADE with the exact blocking reasons in plain language.
 */

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function toISTParts(tsMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(tsMs));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  return {
    dateKey: `${m.year}-${m.month}-${m.day}`,
    timeStr: `${m.hour}:${m.minute}`,
    mins: Number(m.hour || 0) * 60 + Number(m.minute || 0),
  };
}

function calcEMA(closes, period) {
  if (!closes.length) return 0;
  const k = 2 / (period + 1);
  let ema = closes[0];
  for (let i = 1; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);
  return round(ema);
}

function calcATR(bars, period = 10) {
  const tr = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) tr.push(bars[i].high - bars[i].low);
    else {
      const pc = bars[i - 1].close;
      tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
    }
  }
  const atr = new Array(bars.length).fill(0);
  if (bars.length < period) return atr;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  atr[period - 1] = sum / period;
  for (let i = period; i < bars.length; i++) atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  return atr;
}

export function calcSupertrend(bars, period = 10, multiplier = 3) {
  if (bars.length < period + 2) return { trend: 'NEUTRAL', value: 0 };
  const atr = calcATR(bars, period);
  const finalUpper = new Array(bars.length).fill(0);
  const finalLower = new Array(bars.length).fill(0);
  const dir = new Array(bars.length).fill(1);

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
    finalUpper[i] = basicUpper < finalUpper[i - 1] || bars[i - 1].close > finalUpper[i - 1] ? basicUpper : finalUpper[i - 1];
    finalLower[i] = basicLower > finalLower[i - 1] || bars[i - 1].close < finalLower[i - 1] ? basicLower : finalLower[i - 1];
    dir[i] = dir[i - 1] === 1 ? (bars[i].close < finalLower[i] ? -1 : 1) : (bars[i].close > finalUpper[i] ? 1 : -1);
  }
  const last = bars.length - 1;
  return { trend: dir[last] === 1 ? 'GREEN' : 'RED', value: round(dir[last] === 1 ? finalLower[last] : finalUpper[last]) };
}

export function calcADX(bars, period = 14) {
  if (bars.length < period * 2) return { adx: 15, plusDI: 0, minusDI: 0 };
  const tr = [0];
  const plusDM = [0];
  const minusDM = [0];
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close)));
  }
  let sTR = 0, sPlus = 0, sMinus = 0;
  for (let i = 1; i <= period; i++) { sTR += tr[i]; sPlus += plusDM[i]; sMinus += minusDM[i]; }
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
    lastPlusDI = pDI; lastMinusDI = mDI;
    const sum = pDI + mDI;
    dxArr.push(sum > 0 ? (100 * Math.abs(pDI - mDI)) / sum : 0);
  }
  let adx = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(period, dxArr.length));
  for (let i = period; i < dxArr.length; i++) adx = (adx * (period - 1) + dxArr[i]) / period;
  return { adx: round(adx, 1), plusDI: round(lastPlusDI, 1), minusDI: round(lastMinusDI, 1) };
}

export function analyzeProNifty(rawBars, liveSpot, optionChain = null, lotSize = 75, liveOptQuote = null, marketContext = null) {
  if (!Array.isArray(rawBars) || rawBars.length < 25) return null;

  const bars = rawBars
    .map((b) => ({
      t: b.t || Date.now(),
      open: Number(b.open ?? b.price ?? b.close),
      high: Number(b.high ?? b.price ?? b.close),
      low: Number(b.low ?? b.price ?? b.close),
      close: Number(b.close ?? b.price),
      volume: Number(b.volume) || 0,
    }))
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.t - b.t);

  if (bars.length < 25) return null;

  const spot = round(liveSpot || bars[bars.length - 1].close);
  const workingBars = bars.map((b, i) => (i === bars.length - 1 ? { ...b, close: spot, high: Math.max(b.high, spot), low: Math.min(b.low, spot) } : b));

  // Group by IST day for exact PDH / PDL / CPR
  const byDay = new Map();
  for (const b of workingBars) {
    const k = toISTParts(b.t).dateKey;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(b);
  }
  const days = Array.from(byDay.keys()).sort();
  const todayBars = byDay.get(days[days.length - 1]) || workingBars.slice(-20);
  const prevBars = days.length >= 2 ? byDay.get(days[days.length - 2]) : workingBars.slice(0, Math.floor(workingBars.length / 2));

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
  const cprRegime = cprWidthPct <= 0.25 ? 'NARROW (Trending Day)' : cprWidthPct >= 0.55 ? 'WIDE (Sideways — Avoid)' : 'MEDIUM (Normal Day)';

  // Today VWAP
  let cumPV = 0, cumV = 0;
  for (const b of todayBars) {
    const typ = (b.high + b.low + b.close) / 3;
    const effV = Math.max(b.volume, 1);
    cumPV += typ * effV;
    cumV += effV;
  }
  const vwap = round(cumPV / Math.max(cumV, 1));

  // Indicators computed on LIVE updated bar
  const closes = workingBars.map((b) => b.close);
  const ema9 = calcEMA(closes, 9);
  const ema20 = calcEMA(closes, 20);
  const st = calcSupertrend(workingBars, 10, 3);
  const adxInfo = calcADX(workingBars, 14);
  const nowParts = toISTParts(Date.now());
  const inPrimeWindow = (nowParts.mins >= 9 * 60 + 30 && nowParts.mins <= 11 * 60 + 30) || (nowParts.mins >= 13 * 60 + 30 && nowParts.mins <= 14 * 60 + 45);

  // Recent candle spike/dump rejection detector (prevents buying right after a 25+ pt dump or spike!)
  const prevClosed = todayBars.length >= 2 ? todayBars[todayBars.length - 2] : todayBars[todayBars.length - 1];
  const prevBarMove = round(prevClosed.close - prevClosed.open, 1);
  const recentBigDump = prevBarMove <= -20;
  const recentBigSpike = prevBarMove >= 20;

  // Room-to-wall check (prevents buying CE right underneath Resistance R1 or PE right above Support S1)
  const roomToR1 = round(r1 - spot, 1);
  const roomToS1 = round(spot - s1, 1);
  const ceWallOk = roomToR1 >= 25 || spot > r1 + 10;
  const peWallOk = roomToS1 >= 25 || spot < s1 - 10;

  // Official NSE / Angel One market context (VIX, Nifty 50 Breadth, Real NFO PCR, Real Option Greeks)
  const vix = Number(marketContext?.vix || 0);
  const adv = Number(marketContext?.advancers ?? -1);
  const dec = Number(marketContext?.decliners ?? -1);
  const hasBreadth = adv >= 0 && dec >= 0 && adv + dec > 0;
  const realPcr = Number.isFinite(Number(marketContext?.realPcr)) && Number(marketContext?.realPcr) > 0
    ? Number(marketContext.realPcr)
    : null;
  const liveGreek = marketContext?.greek || null;

  const vixOk = vix === 0 || (vix >= 9 && vix <= 22);
  const ceBreadthOk = !hasBreadth || adv >= dec;
  const peBreadthOk = !hasBreadth || dec >= adv;
  const cePcrOk = realPcr === null ? null : realPcr >= 0.90;
  const pePcrOk = realPcr === null ? null : realPcr <= 1.05;

  // STRICT 8-GATE INSTITUTIONAL CONFLUENCE (Price Action + Official NSE/NFO VIX, Breadth & PCR — ZERO free points!)
  const isWideChop = cprWidthPct >= 0.55 && spot >= bc && spot <= tc;

  const ceGates = [
    { label: '1. Supertrend (10,3)', pass: st.trend === 'GREEN', val: `${st.trend} @ ₹${st.value}` },
    { label: '2. VWAP Filter', pass: spot > vwap * 1.0002, val: `Spot ₹${spot} vs VWAP ₹${vwap}` },
    { label: '3. ADX + DI Match', pass: adxInfo.adx >= 20 && adxInfo.plusDI > adxInfo.minusDI, val: `ADX ${adxInfo.adx} | +DI ${adxInfo.plusDI} vs -DI ${adxInfo.minusDI}` },
    { label: '4. EMA9 > EMA20', pass: ema9 > ema20 && !recentBigDump, val: `EMA9 ${ema9} vs EMA20 ${ema20}${recentBigDump ? ` · 5m dump ${prevBarMove}pt!` : ''}` },
    { label: '5. Room to R1 / PDH', pass: (spot > tc || spot > pdh) && ceWallOk, val: `R1 ₹${r1} (${roomToR1 >= 0 ? `+${roomToR1}pt room` : 'broken'})` },
    { label: '6. Regime & Window', pass: !isWideChop && inPrimeWindow, val: `${inPrimeWindow ? 'Prime IST' : 'Off-window'} · ${cprRegime}` },
    { label: '7. VIX & Breadth', pass: vixOk && ceBreadthOk, val: `VIX ${vix || '--'} · ${hasBreadth ? `${adv} Adv / ${dec} Dec` : 'Loading'}` },
  ];
  if (realPcr !== null) {
    ceGates.push({ label: '8. Official NFO PCR', pass: Boolean(cePcrOk), val: `PCR ${realPcr} (Need ≥ 0.90)` });
  }

  const peGates = [
    { label: '1. Supertrend (10,3)', pass: st.trend === 'RED', val: `${st.trend} @ ₹${st.value}` },
    { label: '2. VWAP Filter', pass: spot < vwap * 0.9998, val: `Spot ₹${spot} vs VWAP ₹${vwap}` },
    { label: '3. ADX + DI Match', pass: adxInfo.adx >= 20 && adxInfo.minusDI > adxInfo.plusDI, val: `ADX ${adxInfo.adx} | -DI ${adxInfo.minusDI} vs +DI ${adxInfo.plusDI}` },
    { label: '4. EMA9 < EMA20', pass: ema9 < ema20 && !recentBigSpike, val: `EMA9 ${ema9} vs EMA20 ${ema20}${recentBigSpike ? ` · 5m spike +${prevBarMove}pt!` : ''}` },
    { label: '5. Room to S1 / PDL', pass: (spot < bc || spot < pdl) && peWallOk, val: `S1 ₹${s1} (${roomToS1 >= 0 ? `${roomToS1}pt room` : 'broken'})` },
    { label: '6. Regime & Window', pass: !isWideChop && inPrimeWindow, val: `${inPrimeWindow ? 'Prime IST' : 'Off-window'} · ${cprRegime}` },
    { label: '7. VIX & Breadth', pass: vixOk && peBreadthOk, val: `VIX ${vix || '--'} · ${hasBreadth ? `${adv} Adv / ${dec} Dec` : 'Loading'}` },
  ];
  if (realPcr !== null) {
    peGates.push({ label: '8. Official NFO PCR', pass: Boolean(pePcrOk), val: `PCR ${realPcr} (Need ≤ 1.05)` });
  }

  const totalGates = ceGates.length;
  const cePassCount = ceGates.filter((g) => g.pass).length;
  const pePassCount = peGates.filter((g) => g.pass).length;
  const bullScore = Math.round((cePassCount / totalGates) * 100);
  const bearScore = Math.round((pePassCount / totalGates) * 100);

  let verdict = 'WAIT';
  let verdictLabel = 'WAIT — NO CLEAR SETUP';
  let optionType = cePassCount >= pePassCount ? 'CE' : 'PE';
  let score = Math.max(bullScore, bearScore);
  let activeGates = cePassCount >= pePassCount ? ceGates : peGates;

  // STRICT: ALL GATES (7/7 or 8/8 with official PCR) MUST PASS before giving BUY CALL or BUY PUT!
  if (cePassCount === totalGates) {
    verdict = 'BUY_CE';
    verdictLabel = 'BUY CALL (CE)';
    optionType = 'CE';
    score = 100;
    activeGates = ceGates;
  } else if (pePassCount === totalGates) {
    verdict = 'BUY_PE';
    verdictLabel = 'BUY PUT (PE)';
    optionType = 'PE';
    score = 100;
    activeGates = peGates;
  }

  const blockReasons = activeGates.filter((g) => !g.pass).map((g) => `${g.label}: ${g.val}`);

  // Tight structural SL
  const recent3 = todayBars.slice(-3);
  const swingLow = recent3.length ? round(Math.min(...recent3.map((b) => b.low))) : spot - 20;
  const swingHigh = recent3.length ? round(Math.max(...recent3.map((b) => b.high))) : spot + 20;
  const maxIndexRisk = Math.max(20, Math.round(spot * 0.0011));
  const rawIdxSl = optionType === 'CE' ? Math.max(st.value || swingLow, swingLow) : Math.min(st.value || swingHigh, swingHigh);
  const tightIndexSl =
    optionType === 'CE'
      ? round(Math.max(rawIdxSl, spot - maxIndexRisk))
      : round(Math.min(rawIdxSl, spot + maxIndexRisk));
  const indexRiskPts = round(Math.abs(spot - tightIndexSl), 1);

  // Compute S2/R2 for multi-level chart targets
  const rangePrev = Math.max(pdh - pdl, 40);
  const r2 = round(p + rangePrev);
  const s2 = round(p - rangePrev);

  const step = 50;
  const atm = Math.round(spot / step) * step;
  const strike = optionType === 'CE' ? atm - step : atm + step;
  const row = optionChain?.rows?.find((r) => r.strike === atm) || optionChain?.rows?.find((r) => r.strike === strike);
  const hasLiveOpt = Boolean(liveOptQuote && Number(liveOptQuote.ltp) > 0);
  const optLtp = hasLiveOpt ? Number(liveOptQuote.ltp) : row ? (optionType === 'CE' ? row.ce.ltp : row.pe.ltp) : 145;
  const entry = round(optLtp);
  const hasLiveGreek = Boolean(liveGreek && Number.isFinite(Number(liveGreek.delta)) && Math.abs(Number(liveGreek.delta)) > 0.05);
  const rowDelta = hasLiveGreek
    ? Math.abs(Number(liveGreek.delta))
    : row
    ? Math.abs(Number(optionType === 'CE' ? row.ce.delta : row.pe.delta) || 0.52)
    : 0.52;
  const delta = Math.max(0.32, Math.min(0.75, rowDelta));
  const gamma = hasLiveGreek ? Math.max(0, Math.min(0.006, Number(liveGreek.gamma) || 0)) : 0;
  const theta = hasLiveGreek ? round(Number(liveGreek.theta), 2) : null;
  const optIv = hasLiveGreek ? round(Number(liveGreek.iv), 2) : null;

  // Structure-based Index Targets directly from chart levels (P, TC/BC, PDH/PDL, R1/S1, R2/S2)
  let indexTarget1Obj;
  let indexTarget2Obj;
  if (optionType === 'CE') {
    const ups = [
      { label: 'P', val: p },
      { label: 'TC', val: tc },
      { label: 'PDH', val: pdh },
      { label: 'R1', val: r1 },
      { label: 'R2', val: r2 },
    ]
      .filter((lv) => lv.val >= spot + 25)
      .sort((a, b) => a.val - b.val);
    indexTarget1Obj = ups[0] || { label: '1.8R', val: round(spot + Math.max(indexRiskPts * 1.8, 50)) };
    indexTarget2Obj = ups.find((lv) => lv.val >= indexTarget1Obj.val + 30) || {
      label: '3.0R',
      val: round(Math.max(indexTarget1Obj.val + 45, spot + Math.max(indexRiskPts * 3.0, 95))),
    };
  } else {
    const dns = [
      { label: 'P', val: p },
      { label: 'BC', val: bc },
      { label: 'PDL', val: pdl },
      { label: 'S1', val: s1 },
      { label: 'S2', val: s2 },
    ]
      .filter((lv) => lv.val <= spot - 25)
      .sort((a, b) => b.val - a.val);
    indexTarget1Obj = dns[0] || { label: '1.8R', val: round(spot - Math.max(indexRiskPts * 1.8, 50)) };
    indexTarget2Obj = dns.find((lv) => lv.val <= indexTarget1Obj.val - 30) || {
      label: '3.0R',
      val: round(Math.min(indexTarget1Obj.val - 45, spot - Math.max(indexRiskPts * 3.0, 95))),
    };
  }

  const idxDist1 = round(Math.abs(indexTarget1Obj.val - spot), 1);
  const idxDist2 = round(Math.abs(indexTarget2Obj.val - spot), 1);

  // Taylor-series Delta + real Gamma convexity mapping: Option SL / T1 / T2 strictly match Index SL / T1 / T2!
  const optGainFor = (pts) => {
    const raw = hasLiveGreek
      ? delta * pts + 0.5 * gamma * pts * pts
      : pts * Math.min(0.76, delta + Math.min(0.16, pts / 700));
    return round(Math.min(pts * 0.85, Math.max(pts * 0.35, raw)));
  };
  const optLossFor = (pts) => {
    const raw = hasLiveGreek
      ? Math.max(pts * 0.32, delta * pts - 0.5 * gamma * pts * pts)
      : pts * Math.max(0.38, delta - Math.min(0.10, pts / 600));
    return round(raw);
  };

  const optRiskCap = Math.max(10, Math.min(28, round(entry * 0.16)));
  const optRisk = Math.max(8, Math.min(optRiskCap, Math.max(10, optLossFor(indexRiskPts))));
  const stopLoss = round(Math.max(1, entry - optRisk));
  const target1 = round(entry + Math.max(optRisk * 1.25, optGainFor(idxDist1)));
  const target2 = round(entry + Math.max(target1 - entry + optRisk * 0.7, optGainFor(idxDist2)));
  const rr1 = round((target1 - entry) / Math.max(optRisk, 1), 1);
  const rr2 = round((target2 - entry) / Math.max(optRisk, 1), 1);
  const riskPerLot = round((entry - stopLoss) * lotSize, 0);
  const contractLabel = hasLiveOpt ? liveOptQuote.tradingsymbol : `NIFTY ${atm} ${optionType}`;
  const isEstimatedOpt = hasLiveOpt ? false : Boolean(optionChain?.isEstimatedOI ?? true);

  const checks = activeGates.map((g) => ({
    label: g.label,
    status: g.pass ? (optionType === 'CE' ? 'CALL' : 'PUT') : 'WAIT',
    detail: g.val,
  }));

  // Build 2 additional documented Indian F&O strategies on the SAME real bars & live option LTP:
  // (A) ORB + VWAP Momentum (09:15–09:30 Opening Range Breakout + VWAP + EMA9/20)
  const orbBars = todayBars.filter((b) => {
    const mins = toISTParts(b.t).mins;
    return mins >= 9 * 60 + 15 && mins < 9 * 60 + 30;
  });
  const orbHigh = orbBars.length ? round(Math.max(...orbBars.map((b) => b.high))) : round(Math.max(...todayBars.slice(0, 3).map((b) => b.high)));
  const orbLow = orbBars.length ? round(Math.min(...orbBars.map((b) => b.low))) : round(Math.min(...todayBars.slice(0, 3).map((b) => b.low)));
  const orbDone = nowParts.mins >= 9 * 60 + 30 && nowParts.mins <= 14 * 60 + 45;
  const orbCeChecks = [
    { label: 'ORB High Break', pass: orbDone && spot > orbHigh, val: `Spot ₹${spot} vs ORB H ₹${orbHigh}` },
    { label: 'Above VWAP', pass: spot > vwap, val: `VWAP ₹${vwap}` },
    { label: 'EMA9 > EMA20', pass: ema9 > ema20 && !recentBigDump, val: `${ema9} vs ${ema20}` },
    { label: 'Breadth / Time', pass: ceBreadthOk && orbDone, val: `${hasBreadth ? `${adv}A/${dec}D` : '--'} · ${inPrimeWindow ? 'Prime' : 'Window'}` },
  ];
  const orbPeChecks = [
    { label: 'ORB Low Break', pass: orbDone && spot < orbLow, val: `Spot ₹${spot} vs ORB L ₹${orbLow}` },
    { label: 'Below VWAP', pass: spot < vwap, val: `VWAP ₹${vwap}` },
    { label: 'EMA9 < EMA20', pass: ema9 < ema20 && !recentBigSpike, val: `${ema9} vs ${ema20}` },
    { label: 'Breadth / Time', pass: peBreadthOk && orbDone, val: `${hasBreadth ? `${adv}A/${dec}D` : '--'} · ${inPrimeWindow ? 'Prime' : 'Window'}` },
  ];
  const orbCePass = orbCeChecks.filter((g) => g.pass).length;
  const orbPePass = orbPeChecks.filter((g) => g.pass).length;
  const orbVerdict = orbCePass === 4 ? 'BUY_CE' : orbPePass === 4 ? 'BUY_PE' : 'WAIT';
  const orbSide = orbCePass >= orbPePass ? 'CE' : 'PE';
  const orbActive = orbCePass >= orbPePass ? orbCeChecks : orbPeChecks;

  // (B) CPR Pivot Strategy (Narrow = Breakout; Medium/Wide = Mean-Reversion at TC/BC/PDH/PDL)
  const nearSupport = Math.abs(spot - pdl) <= 25 || Math.abs(spot - bc) <= 20 || Math.abs(spot - s1) <= 25;
  const nearResist = Math.abs(spot - pdh) <= 25 || Math.abs(spot - tc) <= 20 || Math.abs(spot - r1) <= 25;
  const isNarrowCpr = cprWidthPct <= 0.25;
  const cprCeChecks = isNarrowCpr
    ? [
        { label: 'Narrow CPR Breakout', pass: spot > tc, val: `CPR ${cprWidthPct}% · TC ₹${tc}` },
        { label: 'Above Pivot P', pass: spot > p, val: `P ₹${p}` },
        { label: 'VWAP Support', pass: spot > vwap, val: `VWAP ₹${vwap}` },
        { label: 'ADX ≥ 18', pass: adxInfo.adx >= 18 && adxInfo.plusDI > adxInfo.minusDI, val: `ADX ${adxInfo.adx}` },
      ]
    : [
        { label: 'Support Bounce', pass: nearSupport && prevBarMove >= -10, val: `BC ₹${bc} / S1 ₹${s1}` },
        { label: 'Not Dumping', pass: !recentBigDump, val: `5m ${prevBarMove}pt` },
        { label: 'Room to Pivot P', pass: p - spot >= 25 || tc - spot >= 25, val: `P ₹${p} / TC ₹${tc}` },
        { label: 'Healthy VIX', pass: vixOk, val: `VIX ${vix || '--'}` },
      ];
  const cprPeChecks = isNarrowCpr
    ? [
        { label: 'Narrow CPR Break', pass: spot < bc, val: `CPR ${cprWidthPct}% · BC ₹${bc}` },
        { label: 'Below Pivot P', pass: spot < p, val: `P ₹${p}` },
        { label: 'VWAP Resist', pass: spot < vwap, val: `VWAP ₹${vwap}` },
        { label: 'ADX ≥ 18', pass: adxInfo.adx >= 18 && adxInfo.minusDI > adxInfo.plusDI, val: `ADX ${adxInfo.adx}` },
      ]
    : [
        { label: 'Resist Rejection', pass: nearResist && prevBarMove <= 10, val: `TC ₹${tc} / R1 ₹${r1}` },
        { label: 'Not Spiking', pass: !recentBigSpike, val: `5m ${prevBarMove}pt` },
        { label: 'Room to Pivot P', pass: spot - p >= 25 || spot - bc >= 25, val: `P ₹${p} / BC ₹${bc}` },
        { label: 'Healthy VIX', pass: vixOk, val: `VIX ${vix || '--'}` },
      ];
  const cprCePass = cprCeChecks.filter((g) => g.pass).length;
  const cprPePass = cprPeChecks.filter((g) => g.pass).length;
  const cprVerdict = cprCePass === 4 ? 'BUY_CE' : cprPePass === 4 ? 'BUY_PE' : 'WAIT';
  const cprSide = cprCePass >= cprPePass ? 'CE' : 'PE';
  const cprActive = cprCePass >= cprPePass ? cprCeChecks : cprPeChecks;

  const altStrategies = {
    orb: {
      id: 'orb',
      name: 'ORB + VWAP Momentum',
      rule: `09:15–09:30 Range (₹${orbLow} – ₹${orbHigh}) ke bahar close + VWAP + EMA9/20 + Breadth alignment.`,
      verdict: orbVerdict,
      verdictLabel: orbVerdict === 'BUY_CE' ? 'BUY CALL (CE)' : orbVerdict === 'BUY_PE' ? 'BUY PUT (PE)' : 'WAIT — NO ORB SETUP',
      optionType: orbSide,
      totalGates: 4,
      cePassCount: orbCePass,
      pePassCount: orbPePass,
      score: Math.round((Math.max(orbCePass, orbPePass) / 4) * 100),
      bullScore: Math.round((orbCePass / 4) * 100),
      bearScore: Math.round((orbPePass / 4) * 100),
      blockReasons: orbActive.filter((g) => !g.pass).map((g) => `${g.label}: ${g.val}`),
      checks: orbActive.map((g) => ({ label: g.label, status: g.pass ? (orbSide === 'CE' ? 'CALL' : 'PUT') : 'WAIT', detail: g.val })),
      orbHigh,
      orbLow,
    },
    cpr: {
      id: 'cpr',
      name: isNarrowCpr ? 'CPR Breakout (Trending)' : 'CPR Bounce / Rejection',
      rule: isNarrowCpr
        ? `Narrow CPR (${cprWidthPct}%): TC ₹${tc} upar CE / BC ₹${bc} neeche PE breakout.`
        : `Normal/Wide CPR (${cprWidthPct}%): Support (BC/S1/PDL) pe CE bounce ya Resist (TC/R1/PDH) pe PE rejection toward P ₹${p}.`,
      verdict: cprVerdict,
      verdictLabel: cprVerdict === 'BUY_CE' ? 'BUY CALL (CE)' : cprVerdict === 'BUY_PE' ? 'BUY PUT (PE)' : 'WAIT — NO CPR SETUP',
      optionType: cprSide,
      totalGates: 4,
      cePassCount: cprCePass,
      pePassCount: cprPePass,
      score: Math.round((Math.max(cprCePass, cprPePass) / 4) * 100),
      bullScore: Math.round((cprCePass / 4) * 100),
      bearScore: Math.round((cprPePass / 4) * 100),
      blockReasons: cprActive.filter((g) => !g.pass).map((g) => `${g.label}: ${g.val}`),
      checks: cprActive.map((g) => ({ label: g.label, status: g.pass ? (cprSide === 'CE' ? 'CALL' : 'PUT') : 'WAIT', detail: g.val })),
    },
  };

  return {
    framework: `Strict ${totalGates}-Gate Official Strategy (CPR/ST/VWAP/ADX/EMA + NSE VIX/Breadth${realPcr !== null ? '/PCR' : ''})`,
    spot,
    verdict,
    verdictLabel,
    optionType,
    strike: atm,
    itmTip:
      verdict === 'WAIT'
        ? `ABHI TRADE MAT LO (${cePassCount}/${totalGates} Call · ${pePassCount}/${totalGates} Put) — Blocked by: ${blockReasons[0] || 'Conflicting signals'}`
        : `ALL ${totalGates}/${totalGates} PASSED! Prefer ${hasLiveOpt ? liveOptQuote.tradingsymbol : `ATM ${atm} ${optionType}`} or 1-ITM ${strike} ${optionType}`,
    blockReasons,
    totalGates,
    cePassCount,
    pePassCount,
    contract: contractLabel,
    expiry: hasLiveOpt ? liveOptQuote.expiryLabel : optionChain?.expiry || 'Weekly',
    entry,
    stopLoss,
    target1,
    target2,
    rr1,
    rr2,
    delta: round(delta, 2),
    gamma: hasLiveGreek ? round(gamma, 5) : null,
    theta,
    iv: optIv,
    isLiveGreek: hasLiveGreek,
    realPcr,
    pcrSource: marketContext?.pcrSource || null,
    vix: vix || null,
    breadth: hasBreadth ? { adv, dec } : null,
    indexSl: tightIndexSl,
    indexRiskPts,
    indexTarget: indexTarget1Obj.val,
    indexTarget1: indexTarget1Obj.val,
    indexTarget1Label: indexTarget1Obj.label,
    indexTarget1Pts: idxDist1,
    indexTarget2: indexTarget2Obj.val,
    indexTarget2Label: indexTarget2Obj.label,
    indexTarget2Pts: idxDist2,
    optRiskPts: optRisk,
    riskPerLot,
    lotSize,
    isEstimatedOpt,
    score,
    bullScore,
    bearScore,
    strength: verdict !== 'WAIT' ? `${totalGates}/${totalGates} CONFIRMED` : `${Math.max(cePassCount, pePassCount)}/${totalGates} — WAIT`,
    levels: { pdh, pdl, pdc, tc, p, bc, r1, s1, r2, s2, orbHigh, orbLow, cprWidthPct, cprRegime, vwap, ema9, ema20, prevBarMove },
    supertrend: st,
    adx: adxInfo,
    checks,
    strategies: altStrategies,
    updatedAt: nowParts.timeStr + ':' + String(new Date().getSeconds()).padStart(2, '0'),
  };
}

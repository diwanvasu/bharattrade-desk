/**
 * Institutional-style Rule-Based Intraday Strategy & Historical Backtester
 * Strategy: ORB (09:15–09:30 IST) + VWAP + EMA(9/20) + RSI(14) Confluence
 *
 * Includes realistic Indian F&O / intraday cost & slippage deduction
 * and hard daily risk controls (max 2 trades/day, time exits at 15:10 IST).
 */

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function calcEMAArr(closes, period) {
  const out = [];
  if (!closes.length) return out;
  const k = 2 / (period + 1);
  let ema = closes[0];
  out.push(ema);
  for (let i = 1; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

function calcRSIArr(closes, period = 14) {
  const out = new Array(closes.length).fill(50);
  if (closes.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 99 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 99 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function toISTParts(epochMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(epochMs));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  const dateKey = `${m.year}-${m.month}-${m.day}`;
  const hh = Number(m.hour || 0);
  const mm = Number(m.minute || 0);
  return { dateKey, timeStr: `${m.hour}:${m.minute}`, minutes: hh * 60 + mm };
}

/**
 * Normalizes OHLCV bars (from Angel One getCandleData or Yahoo Finance)
 * into ascending [{ t, dateKey, timeStr, minutes, open, high, low, close, volume }].
 */
export function normalizeBars(rawBars) {
  if (!Array.isArray(rawBars)) return [];
  return rawBars
    .map((b) => {
      const t = b.t || (typeof b.time === 'number' ? b.time : Date.now());
      const p = toISTParts(t);
      return {
        t,
        dateKey: p.dateKey,
        timeStr: p.timeStr,
        minutes: p.minutes,
        open: Number(b.open ?? b.price ?? b.close),
        high: Number(b.high ?? b.price ?? b.close),
        low: Number(b.low ?? b.price ?? b.close),
        close: Number(b.close ?? b.price),
        volume: Number(b.volume) || 0,
      };
    })
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.t - b.t);
}

/**
 * Runs ORB + VWAP + EMA(9/20) + RSI(14) backtest + evaluates today's LIVE signal.
 */
export function runOrbVwapStrategy(rawBars, options = {}) {
  const {
    symbol = 'NIFTY 50',
    capital = 100000,
    riskPct = 1.0,
    rrTarget = 2.0,
    maxTradesPerDay = 2,
    brokeragePerTradePct = 0.04, // realistic brokerage + STT + slippage estimate per round-trip
  } = options;

  const bars = normalizeBars(rawBars);
  if (bars.length < 25) {
    return {
      symbol,
      ok: false,
      error: 'Not enough 5m OHLC candles to analyze/backtest yet (need at least 25 bars).',
      trades: [],
      metrics: null,
      liveSetup: null,
    };
  }

  const closes = bars.map((b) => b.close);
  const ema9Arr = calcEMAArr(closes, 9);
  const ema20Arr = calcEMAArr(closes, 20);
  const rsiArr = calcRSIArr(closes, 14);

  // Group bars by IST trading day
  const byDay = new Map();
  for (let i = 0; i < bars.length; i++) {
    const b = { ...bars[i], ema9: ema9Arr[i], ema20: ema20Arr[i], rsi: rsiArr[i] };
    if (!byDay.has(b.dateKey)) byDay.set(b.dateKey, []);
    byDay.get(b.dateKey).push(b);
  }

  const riskAmt = Math.max(500, (Number(capital) * Number(riskPct)) / 100);
  const trades = [];
  let equity = Number(capital);
  let peakEquity = equity;
  let maxDrawdownAmt = 0;
  let maxDrawdownPct = 0;
  let latestDaySetup = null;

  const dayKeys = Array.from(byDay.keys()).sort();

  for (const dayKey of dayKeys) {
    const dayBars = byDay.get(dayKey);
    if (!dayBars || dayBars.length < 4) continue;

    // Opening Range = 09:15–09:29 IST (first 3 five-minute bars)
    const orBars = dayBars.filter((b) => b.minutes >= 555 && b.minutes < 570);
    const orSource = orBars.length ? orBars : dayBars.slice(0, 3);
    const orHigh = round(Math.max(...orSource.map((b) => b.high)));
    const orLow = round(Math.min(...orSource.map((b) => b.low)));

    // Compute intraday VWAP reset daily
    let cumPV = 0;
    let cumV = 0;
    const enriched = dayBars.map((b) => {
      const typ = (b.high + b.low + b.close) / 3;
      const effV = Math.max(b.volume, 1);
      cumPV += typ * effV;
      cumV += effV;
      return { ...b, vwap: round(cumPV / cumV) };
    });

    let openPos = null;
    let tradesToday = 0;

    for (let i = 0; i < enriched.length; i++) {
      const b = enriched[i];

      // Manage open position first
      if (openPos) {
        let exitReason = null;
        let exitPrice = b.close;

        if (openPos.side === 'LONG') {
          if (b.low <= openPos.sl) {
            exitReason = 'SL Hit';
            exitPrice = openPos.sl;
          } else if (b.high >= openPos.target) {
            exitReason = 'Target Hit';
            exitPrice = openPos.target;
          }
        } else {
          if (b.high >= openPos.sl) {
            exitReason = 'SL Hit';
            exitPrice = openPos.sl;
          } else if (b.low <= openPos.target) {
            exitReason = 'Target Hit';
            exitPrice = openPos.target;
          }
        }

        const isEod = b.minutes >= 910 || i === enriched.length - 1; // 15:10 IST hard exit
        if (!exitReason && isEod) {
          exitReason = 'EOD Exit';
          exitPrice = b.close;
        }

        if (exitReason) {
          const rawPts = openPos.side === 'LONG' ? exitPrice - openPos.entry : openPos.entry - exitPrice;
          const costPts = openPos.entry * (brokeragePerTradePct / 100);
          const netPts = round(rawPts - costPts);
          const pnl = round(netPts * openPos.qty, 0);
          equity = round(equity + pnl, 0);
          if (equity > peakEquity) peakEquity = equity;
          const ddAmt = peakEquity - equity;
          if (ddAmt > maxDrawdownAmt) {
            maxDrawdownAmt = ddAmt;
            maxDrawdownPct = round((ddAmt / Math.max(peakEquity, 1)) * 100, 2);
          }

          trades.push({
            date: dayKey,
            entryTime: openPos.entryTime,
            exitTime: b.timeStr,
            side: openPos.side,
            entry: round(openPos.entry),
            sl: round(openPos.sl),
            target: round(openPos.target),
            exitPrice: round(exitPrice),
            qty: openPos.qty,
            points: netPts,
            pnl,
            result: exitReason,
          });
          openPos = null;
        }
        continue;
      }

      // Check new entry rules only during high-probability IST windows:
      // 09:30–11:30 (570–690) and 13:30–14:45 (810–885)
      const inEntryWindow = (b.minutes >= 570 && b.minutes <= 690) || (b.minutes >= 810 && b.minutes <= 885);
      if (!inEntryWindow || tradesToday >= maxTradesPerDay) continue;

      const longOk =
        b.close > orHigh &&
        b.close > b.vwap &&
        b.ema9 > b.ema20 &&
        b.rsi >= 54 &&
        b.rsi <= 74;

      const shortOk =
        b.close < orLow &&
        b.close < b.vwap &&
        b.ema9 < b.ema20 &&
        b.rsi <= 46 &&
        b.rsi >= 26;

      if (longOk || shortOk) {
        const side = longOk ? 'LONG' : 'SHORT';
        const entry = b.close;
        // Stop loss: tight structural SL clamped between 0.2% and 0.6%
        const rawDist = side === 'LONG' ? entry - Math.min(b.low, orHigh) : Math.max(b.high, orLow) - entry;
        const minRisk = entry * 0.002;
        const maxRisk = entry * 0.006;
        const riskPts = Math.max(minRisk, Math.min(maxRisk, rawDist > 0 ? rawDist : entry * 0.0028));
        const sl = side === 'LONG' ? entry - riskPts : entry + riskPts;
        const target = side === 'LONG' ? entry + riskPts * rrTarget : entry - riskPts * rrTarget;
        const qty = Math.max(1, Math.floor(riskAmt / Math.max(1, riskPts)));

        openPos = { side, entry, sl, target, qty, entryTime: b.timeStr };
        tradesToday += 1;
      }
    }

    // Build live setup summary for the latest trading day
    if (dayKey === dayKeys[dayKeys.length - 1]) {
      const last = enriched[enriched.length - 1];
      const aboveOr = last.close > orHigh;
      const belowOr = last.close < orLow;
      const aboveVwap = last.close > last.vwap;
      const emaBull = last.ema9 > last.ema20;
      const rsiBull = last.rsi >= 54 && last.rsi <= 74;
      const rsiBear = last.rsi <= 46 && last.rsi >= 26;
      const inWindowNow = (last.minutes >= 570 && last.minutes <= 690) || (last.minutes >= 810 && last.minutes <= 885);

      const longPass = [aboveOr, aboveVwap, emaBull, rsiBull].filter(Boolean).length;
      const shortPass = [belowOr, !aboveVwap, !emaBull, rsiBear].filter(Boolean).length;

      let signal = 'WAIT / NO TRADE';
      let bias = 'NEUTRAL';
      if (longPass === 4 && inWindowNow) {
        signal = 'BUY CALL (CE) / LONG';
        bias = 'LONG';
      } else if (shortPass === 4 && inWindowNow) {
        signal = 'BUY PUT (PE) / SHORT';
        bias = 'SHORT';
      } else if (longPass >= 3) {
        signal = 'BULLISH WATCH (Wait 4/4)';
        bias = 'LONG';
      } else if (shortPass >= 3) {
        signal = 'BEARISH WATCH (Wait 4/4)';
        bias = 'SHORT';
      }

      const refRisk = Math.max(last.close * 0.0022, Math.min(last.close * 0.0055, (orHigh - orLow) * 0.4 || last.close * 0.0025));
      const isLongSide = bias !== 'SHORT';
      const sl = round(isLongSide ? last.close - refRisk : last.close + refRisk);
      const t1 = round(isLongSide ? last.close + refRisk * 1.5 : last.close - refRisk * 1.5);
      const t2 = round(isLongSide ? last.close + refRisk * rrTarget : last.close - refRisk * rrTarget);

      latestDaySetup = {
        date: dayKey,
        lastTime: last.timeStr,
        ltp: round(last.close),
        orHigh,
        orLow,
        vwap: last.vwap,
        ema9: round(last.ema9),
        ema20: round(last.ema20),
        rsi: round(last.rsi, 1),
        inWindowNow,
        signal,
        bias,
        longScore: `${longPass}/4`,
        shortScore: `${shortPass}/4`,
        entry: round(last.close),
        stopLoss: sl,
        target1: t1,
        target2: t2,
        suggestedQty: Math.max(1, Math.floor(riskAmt / Math.max(1, refRisk))),
        checklist: [
          {
            rule: '1. Opening Range (09:15–09:30)',
            status: aboveOr ? 'LONG' : belowOr ? 'SHORT' : 'WAIT',
            detail: `OR High ₹${orHigh} / OR Low ₹${orLow} (LTP ₹${round(last.close)})`,
          },
          {
            rule: '2. VWAP Confirmation',
            status: aboveVwap ? 'LONG' : 'SHORT',
            detail: `Close ₹${round(last.close)} ${aboveVwap ? '>' : '<'} VWAP ₹${last.vwap}`,
          },
          {
            rule: '3. EMA 9 / 20 Trend',
            status: emaBull ? 'LONG' : 'SHORT',
            detail: `EMA9 ₹${round(last.ema9)} ${emaBull ? '>' : '<'} EMA20 ₹${round(last.ema20)}`,
          },
          {
            rule: '4. RSI(14) Momentum Zone',
            status: rsiBull ? 'LONG' : rsiBear ? 'SHORT' : 'WAIT',
            detail: `RSI ${round(last.rsi, 1)} (Long 54–74 · Short 26–46)`,
          },
          {
            rule: '5. Active IST Window',
            status: inWindowNow ? 'PASS' : 'WAIT',
            detail: inWindowNow ? `${last.timeStr} IST (Prime session)` : `${last.timeStr} IST (Best: 09:30–11:30 & 13:30–14:45)`,
          },
        ],
      };
    }
  }

  // Compute performance metrics
  const totalTrades = trades.length;
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossProfit = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const netPnl = round(equity - Number(capital), 0);
  const winRate = totalTrades ? round((wins.length / totalTrades) * 100, 1) : 0;
  const profitFactor = grossLoss > 0 ? round(grossProfit / grossLoss, 2) : grossProfit > 0 ? 9.99 : 0;
  const avgWin = wins.length ? round(grossProfit / wins.length, 0) : 0;
  const avgLoss = losses.length ? round(grossLoss / losses.length, 0) : 0;
  const returnPct = round((netPnl / Math.max(Number(capital), 1)) * 100, 2);

  // Strict readiness verdict (never blindly tell a user to risk real money!)
  const readyChecks = [
    { label: 'Profit Factor ≥ 1.30', passed: profitFactor >= 1.3, value: String(profitFactor) },
    { label: 'Expectancy Positive (Net P&L > 0)', passed: netPnl > 0, value: `₹${netPnl.toLocaleString('en-IN')}` },
    { label: 'Max Drawdown ≤ 8%', passed: maxDrawdownPct <= 8, value: `${maxDrawdownPct}%` },
    { label: 'Sample Size ≥ 8 Trades', passed: totalTrades >= 8, value: `${totalTrades} trades` },
  ];
  const passedCount = readyChecks.filter((c) => c.passed).length;

  return {
    symbol,
    ok: true,
    strategyName: 'ORB (15m) + VWAP + EMA(9/20) + RSI(14)',
    daysAnalyzed: dayKeys.length,
    barsAnalyzed: bars.length,
    params: { capital: Number(capital), riskPct: Number(riskPct), rrTarget: Number(rrTarget), maxTradesPerDay, brokeragePerTradePct },
    liveSetup: latestDaySetup,
    metrics: {
      totalTrades,
      wins: wins.length,
      losses: losses.length,
      winRate,
      netPnl,
      returnPct,
      endingCapital: equity,
      profitFactor,
      maxDrawdownAmt: round(maxDrawdownAmt, 0),
      maxDrawdownPct,
      avgWin,
      avgLoss,
      readiness: passedCount === 4 ? 'BACKTEST PASSED — Test 20 Paper Trades Next' : passedCount >= 2 ? 'MIXED — Refine or Paper Trade Only' : 'NOT READY — Do Not Risk Real Money Yet',
      readyChecks,
    },
    trades: [...trades].reverse().slice(0, 40),
  };
}

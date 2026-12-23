function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function getSectorChange(sectors, sectorName) {
  const key =
    sectorName === 'Banking' ? 'NIFTY BANK'
    : sectorName === 'IT' ? 'NIFTY IT'
    : sectorName === 'Auto' ? 'NIFTY AUTO'
    : sectorName === 'Pharma' ? 'NIFTY PHARMA'
    : sectorName === 'Energy' ? 'NIFTY ENERGY'
    : sectorName === 'FMCG' ? 'NIFTY FMCG'
    : sectorName === 'Metal' ? 'NIFTY METAL'
    : 'NIFTY REALTY';
  return sectors.find((s) => s.name === key)?.changePct ?? 0;
}

/**
 * Multi-factor NSE stock performance analyzer:
 * Scores all tracked stocks (0–100) to highlight which shares look strong vs weak right now.
 */
export function analyzeStockPerformance(engine, riskAmount = 7500) {
  const snapshot = engine.getSnapshot();
  const sectors = snapshot.sectors || [];
  const stocks = (snapshot.stocks || []).filter((s) => s.ltp > 0);

  const scored = stocks.map((s) => {
    const ltp = s.ltp;
    const vwap = s.vwap || ltp;
    const ema9 = s.ema9 || ltp;
    const ema20 = s.ema20 || ltp;
    const rsi = s.rsi ?? 50;
    const dayRange = Math.max(0.01, (s.high || ltp) - (s.low || ltp));
    const rangePosPct = Math.max(0, Math.min(100, ((ltp - (s.low || ltp)) / dayRange) * 100));
    const secChg = getSectorChange(sectors, s.sector);

    let bull = 0;
    const reasons = [];

    // 1. Price vs VWAP (22 pts)
    if (ltp > vwap * 1.001) {
      bull += 22;
      reasons.push(`Trading above VWAP (₹${round(vwap)})`);
    } else if (ltp >= vwap * 0.998) {
      bull += 11;
    } else {
      reasons.push(`Below intraday VWAP (₹${round(vwap)})`);
    }

    // 2. EMA 9 / 20 Trend (18 pts)
    if (ema9 > ema20) {
      bull += 18;
      reasons.push('Short-term EMA9 > EMA20 (uptrend)');
    } else if (ema9 < ema20) {
      reasons.push('EMA9 below EMA20 (weak trend)');
    } else {
      bull += 9;
    }

    // 3. RSI Momentum sweet spot (16 pts)
    if (rsi >= 54 && rsi <= 72) {
      bull += 16;
      reasons.push(`Healthy bullish RSI (${rsi})`);
    } else if (rsi > 72) {
      bull += 10;
      reasons.push(`Overbought RSI (${rsi}) — wait for dip`);
    } else if (rsi >= 46) {
      bull += 8;
    } else {
      reasons.push(`Weak RSI momentum (${rsi})`);
    }

    // 4. Close Position in Day's Range (16 pts)
    if (rangePosPct >= 72) {
      bull += 16;
      reasons.push(`Holding near Day High (${Math.round(rangePosPct)}% of range)`);
    } else if (rangePosPct >= 45) {
      bull += 8;
    } else {
      reasons.push(`Trading near Day Low (${Math.round(rangePosPct)}% of range)`);
    }

    // 5. Sector Tailwind (14 pts)
    if (secChg >= 0.4) {
      bull += 14;
      reasons.push(`${s.sector} sector strong (+${secChg}%)`);
    } else if (secChg >= 0) {
      bull += 8;
    } else if (secChg <= -0.4) {
      reasons.push(`${s.sector} sector weak (${secChg}%)`);
    }

    // 6. Intraday Change & Volume (14 pts)
    if (s.changePct >= 0.5) bull += 10;
    else if (s.changePct >= 0) bull += 5;
    if ((s.volRatio || 1) >= 0.9) {
      bull += 4;
      if ((s.volRatio || 1) >= 1.2) reasons.push(`Strong volume (${s.volRatio}x)`);
    }

    const score = Math.max(0, Math.min(100, Math.round(bull)));
    const isBull = score >= 55;
    const riskUnit = Math.max(ltp * 0.01, (s.atr || ltp * 0.012) * 1.15);
    const stopLoss = round(isBull ? ltp - riskUnit : ltp + riskUnit);
    const target1 = round(isBull ? ltp + riskUnit * 1.8 : ltp - riskUnit * 1.8);
    const target2 = round(isBull ? ltp + riskUnit * 2.8 : ltp - riskUnit * 2.8);
    const suggestedQty = Math.max(1, Math.floor(riskAmount / Math.max(1, riskUnit)));

    let rating = 'HOLD / NEUTRAL';
    if (score >= 78) rating = 'STRONG BUY';
    else if (score >= 64) rating = 'BUY WATCH';
    else if (score <= 30) rating = 'AVOID / WEAK';
    else if (score <= 44) rating = 'SELL WATCH';

    return {
      symbol: s.symbol,
      name: s.name,
      sector: s.sector,
      ltp,
      changePct: s.changePct,
      vwap: round(vwap),
      rsi,
      rangePosPct: Math.round(rangePosPct),
      volRatio: s.volRatio || 1,
      sectorChangePct: secChg,
      score,
      rating,
      side: isBull ? 'BUY' : 'SELL',
      entry: ltp,
      stopLoss,
      target1,
      target2,
      suggestedQty,
      riskReward: '1:1.8',
      reasons: reasons.slice(0, 4),
    };
  });

  const ranked = scored.sort((a, b) => b.score - a.score);
  return {
    topBullish: ranked.filter((x) => x.score >= 55).slice(0, 6),
    topBearish: [...ranked].reverse().filter((x) => x.score < 50).slice(0, 6),
    all: ranked,
  };
}

/**
 * Indian stock market (NSE/BSE) session helper in Asia/Kolkata (IST).
 */
export function getIndianMarketStatus(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const weekday = map.weekday || '';
  const hh = Number(map.hour || 0);
  const mm = Number(map.minute || 0);
  const totalMin = hh * 60 + mm;

  if (weekday === 'Sat' || weekday === 'Sun') {
    return { state: 'CLOSED', label: 'NSE CLOSED (Weekend)', isOpen: false };
  }
  if (totalMin >= 9 * 60 && totalMin < 9 * 60 + 15) {
    return { state: 'PRE_OPEN', label: 'NSE PRE-OPEN (09:00–09:15 IST)', isOpen: false };
  }
  if (totalMin >= 9 * 60 + 15 && totalMin <= 15 * 60 + 30) {
    return { state: 'LIVE', label: 'NSE LIVE (09:15–15:30 IST)', isOpen: true };
  }
  return { state: 'CLOSED', label: 'NSE CLOSED (Opens 09:15 IST)', isOpen: false };
}

/**
 * Computes Classic Pivot Points (P, R1, S1) + Day High/Low/PrevClose
 * widely used by Indian intraday F&O traders.
 */
export function computePivots(dayHigh, dayLow, prevClose) {
  const h = Number(dayHigh) || 0;
  const l = Number(dayLow) || 0;
  const c = Number(prevClose) || 0;
  if (!h || !l || !c) return { p: 0, r1: 0, s1: 0, dayHigh: h, dayLow: l, prevClose: c };
  const p = (h + l + c) / 3;
  const r1 = 2 * p - l;
  const s1 = 2 * p - h;
  const rnd = (v) => Math.round(v * 100) / 100;
  return { p: rnd(p), r1: rnd(r1), s1: rnd(s1), dayHigh: rnd(h), dayLow: rnd(l), prevClose: rnd(c) };
}

/**
 * Aggregates fine OHLC candles into higher timeframes (1m, 5m, 15m, 1D).
 */
export function aggregateCandles(candles, tf = '5m') {
  if (!Array.isArray(candles) || !candles.length) return [];
  const norm = String(tf || '5m').toUpperCase();
  if (norm === '1M') return candles.slice(-80);

  const bucketSize = norm === '5M' ? 3 : norm === '15M' ? 6 : norm === '1D' ? 10 : 3;
  const out = [];
  for (let i = 0; i < candles.length; i += bucketSize) {
    const slice = candles.slice(i, i + bucketSize);
    if (!slice.length) continue;
    const first = slice[0];
    const last = slice[slice.length - 1];
    const open = first.open ?? first.price;
    const close = last.close ?? last.price;
    const high = Math.max(...slice.map((c) => c.high ?? c.price));
    const low = Math.min(...slice.map((c) => c.low ?? c.price));
    const volume = slice.reduce((acc, c) => acc + (c.volume || 0), 0);
    out.push({
      t: last.t,
      time: last.time,
      open,
      high,
      low,
      close,
      price: close,
      vwap: last.vwap ?? close,
      ema9: last.ema9 ?? close,
      ema20: last.ema20 ?? close,
      volume,
    });
  }
  return out;
}

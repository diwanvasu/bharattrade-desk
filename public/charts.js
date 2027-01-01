function fmtINR(val, decimals = 2) {
  return Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtLakhs(num) {
  const n = Number(num || 0);
  if (n >= 10000000) return `${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `${(n / 100000).toFixed(2)} L`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)} K`;
  return String(Math.round(n));
}

function formatOhlcStrip(el, symbol, c, tf) {
  if (!el || !c) return;
  const open = c.open ?? c.price;
  const high = c.high ?? c.price;
  const low = c.low ?? c.price;
  const close = c.close ?? c.price;
  const diff = close - open;
  const pct = open ? (diff / open) * 100 : 0;
  const up = diff >= 0;
  const clr = up ? '#10b981' : '#f43f5e';
  el.innerHTML = `
    <span class="ohlc-sym">${symbol} · ${tf}</span>
    <span>O <b class="mono" style="color:${clr}">${fmtINR(open)}</b></span>
    <span>H <b class="mono" style="color:${clr}">${fmtINR(high)}</b></span>
    <span>L <b class="mono" style="color:${clr}">${fmtINR(low)}</b></span>
    <span>C <b class="mono" style="color:${clr}">${fmtINR(close)}</b></span>
    <span class="mono" style="color:${clr};font-weight:700;">${up ? '+' : ''}${fmtINR(diff)} (${up ? '+' : ''}${pct.toFixed(2)}%)</span>
    <span>Vol <b class="mono text-secondary">${fmtLakhs(c.volume || 0)}</b></span>
    <span>VWAP <b class="mono" style="color:#f59e0b">${fmtINR(c.vwap || close)}</b></span>
  `;
}

/**
 * Indian-Market TradingView / Zerodha Kite style Live Candlestick & Line Chart.
 */
export function renderIntradayChart(container, candles, symbol, opts = {}) {
  if (!container || !candles || candles.length < 2) {
    if (container) container.innerHTML = '<div class="empty-state">Waiting for intraday candles...</div>';
    return;
  }

  const {
    chartType = 'candles',
    tf = '5m',
    showVwap = true,
    showEma = true,
    showPivots = false,
    showVolume = true,
    pivots = null,
    ohlcEl = null,
    liveObj = null,
    liveTimeStr = '',
  } = opts;

  const width = Math.max(container.clientWidth || 720, 340);
  const height = container.clientHeight || 365;
  const pad = { top: 42, right: 94, bottom: 26, left: 10 };
  const plotW = width - pad.left - pad.right;
  const volH = showVolume ? Math.round((height - pad.top - pad.bottom) * 0.2) : 0;
  const priceH = height - pad.top - pad.bottom - (showVolume ? volH + 10 : 0);
  const volTop = pad.top + priceH + 10;

  const vals = [];
  for (const c of candles) {
    vals.push(c.low ?? c.price, c.high ?? c.price);
    if (showVwap && c.vwap) vals.push(c.vwap);
    if (showEma && c.ema20) vals.push(c.ema20);
    if (showEma && c.ema9) vals.push(c.ema9);
  }
  if (showPivots && pivots) {
    if (pivots.r1) vals.push(pivots.r1);
    if (pivots.p) vals.push(pivots.p);
    if (pivots.s1) vals.push(pivots.s1);
  }

  let minVal = Math.min(...vals.filter((v) => Number.isFinite(v) && v > 0));
  let maxVal = Math.max(...vals.filter((v) => Number.isFinite(v) && v > 0));
  const rangePad = (maxVal - minVal) * 0.09 || minVal * 0.004 || 1;
  minVal -= rangePad;
  maxVal += rangePad;
  const span = maxVal - minVal || 1;

  const maxVol = Math.max(...candles.map((d) => d.volume || 1), 1);

  const stepX = plotW / candles.length;
  const xAt = (i) => pad.left + i * stepX + stepX / 2;
  const yAt = (v) => pad.top + ((maxVal - v) / span) * priceH;

  // Horizontal grid + right axis prices
  const gridLines = [];
  const yTicks = 5;
  for (let i = 0; i <= yTicks; i++) {
    const val = minVal + (span * i) / yTicks;
    const y = yAt(val);
    gridLines.push(`
      <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.09)" stroke-dasharray="3,4" />
      <text x="${width - pad.right + 7}" y="${(y + 3.5).toFixed(1)}" fill="#64748b" font-size="10.2" font-family="JetBrains Mono, monospace">${fmtINR(val, val >= 1000 ? 0 : 2)}</text>
    `);
  }

  // Optional Classic Indian Pivot lines (R1, P, S1)
  const pivotLines = [];
  if (showPivots && pivots) {
    for (const [key, val, clr] of [
      ['R1', pivots.r1, '#f43f5e'],
      ['P', pivots.p, '#a78bfa'],
      ['S1', pivots.s1, '#10b981'],
    ]) {
      if (!val || val < minVal || val > maxVal) continue;
      const y = yAt(val);
      pivotLines.push(`
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="${clr}" stroke-width="1" stroke-dasharray="5,4" opacity="0.65" />
        <rect x="${pad.left + 4}" y="${(y - 13).toFixed(1)}" width="66" height="13" rx="3" fill="rgba(11,15,23,0.85)" />
        <text x="${pad.left + 8}" y="${(y - 3).toFixed(1)}" fill="${clr}" font-size="9.2" font-weight="700" font-family="JetBrains Mono, monospace">${key} ${fmtINR(val, 0)}</text>
      `);
    }
  }

  // Volume panel
  const volBars = showVolume
    ? candles
        .map((d, i) => {
          const x = xAt(i);
          const bw = Math.max(2, stepX * 0.64);
          const bh = Math.max(1.5, ((d.volume || 0) / maxVol) * volH);
          const up = (d.close ?? d.price) >= (d.open ?? d.price);
          return `<rect x="${(x - bw / 2).toFixed(1)}" y="${(volTop + volH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${up ? 'rgba(16,185,129,0.34)' : 'rgba(244,63,94,0.34)'}" rx="1" />`;
        })
        .join('')
    : '';

  // Price series: Candles OR Line
  let mainSeries = '';
  const last = candles[candles.length - 1];
  const lastClose = Number(liveObj?.ltp > 0 ? liveObj.ltp : last.close ?? last.price);
  const lastOpen = last.open ?? lastClose;
  const lastUp = lastClose >= lastOpen;
  const liveColor = lastUp ? '#10b981' : '#f43f5e';
  const dayChg = Number(liveObj?.change ?? 0);
  const dayChgPct = Number(liveObj?.changePct ?? 0);
  const dayUp = dayChgPct >= 0;
  const hudColor = liveObj ? (dayUp ? '#10b981' : '#f43f5e') : liveColor;

  if (chartType === 'candles') {
    const bodyW = Math.max(3, Math.min(13, stepX * 0.66));
    mainSeries = candles
      .map((c, i) => {
        const cx = xAt(i);
        const o = c.open ?? c.price;
        const h = c.high ?? c.price;
        const l = c.low ?? c.price;
        const cl = c.close ?? c.price;
        const up = cl >= o;
        const col = up ? '#10b981' : '#f43f5e';
        const yHigh = yAt(h);
        const yLow = yAt(l);
        const yTop = yAt(Math.max(o, cl));
        const yBot = yAt(Math.min(o, cl));
        const bodyH = Math.max(1.8, yBot - yTop);
        const isLast = i === candles.length - 1;
        return `
          <g>
            <line x1="${cx.toFixed(1)}" y1="${yHigh.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yLow.toFixed(1)}" stroke="${col}" stroke-width="${isLast ? '1.6' : '1.25'}" />
            <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bodyH.toFixed(1)}" fill="${col}" rx="1" ${isLast ? 'stroke="#f8fafc" stroke-width="0.6" stroke-opacity="0.5"' : ''} />
          </g>
        `;
      })
      .join('');
  } else {
    const linePts = candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(c.close ?? c.price).toFixed(1)}`).join(' ');
    const areaPts = `${linePts} L${xAt(candles.length - 1).toFixed(1)},${(pad.top + priceH).toFixed(1)} L${xAt(0).toFixed(1)},${(pad.top + priceH).toFixed(1)} Z`;
    const gradId = `lg-${symbol.replace(/[^a-zA-Z0-9]/g, '')}`;
    const lineCol = lastClose >= (candles[0].close ?? candles[0].price) ? '#10b981' : '#f43f5e';
    mainSeries = `
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${lineCol}" stop-opacity="0.26" />
          <stop offset="100%" stop-color="${lineCol}" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      <path d="${areaPts}" fill="url(#${gradId})" />
      <path d="${linePts}" fill="none" stroke="${lineCol}" stroke-width="2" />
    `;
  }

  // Overlays
  const pathFrom = (fn) =>
    candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(fn(c)).toFixed(1)}`).join(' ');

  const vwapSvg = showVwap
    ? `<path d="${pathFrom((c) => c.vwap || c.close || c.price)}" fill="none" stroke="#f59e0b" stroke-width="1.35" stroke-dasharray="4,3" opacity="0.9" />`
    : '';
  const emaSvg = showEma
    ? `<path d="${pathFrom((c) => c.ema9 || c.close || c.price)}" fill="none" stroke="#38bdf8" stroke-width="1.25" opacity="0.88" />
       <path d="${pathFrom((c) => c.ema20 || c.close || c.price)}" fill="none" stroke="#a78bfa" stroke-width="1.25" opacity="0.85" />`
    : '';

  // Live price dashed horizontal line + pulsing candle dot + full-decimal right axis pill
  const lastX = xAt(candles.length - 1);
  const lastY = yAt(lastClose);
  const liveTag = `
    <line x1="${pad.left}" y1="${lastY.toFixed(1)}" x2="${width - pad.right}" y2="${lastY.toFixed(1)}" stroke="${liveColor}" stroke-width="1.25" stroke-dasharray="3,3" opacity="0.9" />
    <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="4" fill="${liveColor}" opacity="0.95" />
    <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="8" fill="${liveColor}" opacity="0.28">
      <animate attributeName="r" values="4;11;4" dur="1.8s" repeatCount="indefinite" />
      <animate attributeName="opacity" values="0.5;0;0.5" dur="1.8s" repeatCount="indefinite" />
    </circle>
    <rect x="${width - pad.right + 2}" y="${(lastY - 11).toFixed(1)}" width="88" height="22" rx="4" fill="${liveColor}" />
    <text x="${width - pad.right + 46}" y="${(lastY + 3.8).toFixed(1)}" fill="#041013" font-size="10.8" font-weight="800" text-anchor="middle" font-family="JetBrains Mono, monospace">${fmtINR(lastClose, 2)}</text>
  `;

  const liveHudHtml = `
    <div class="chart-live-hud ${dayUp ? 'up' : 'down'}">
      <span class="chart-live-dot" style="background:${hudColor};box-shadow:0 0 8px ${hudColor};"></span>
      <span class="chart-live-label">LIVE ${symbol}</span>
      <span class="chart-live-price mono">₹${fmtINR(lastClose, 2)}</span>
      ${
        liveObj
          ? `<span class="chart-live-chg mono" style="color:${dayUp ? '#34d399' : '#fb7185'};">${dayUp ? '+' : ''}${fmtINR(dayChg, 2)} (${dayUp ? '+' : ''}${dayChgPct.toFixed(2)}%)</span>`
          : ''
      }
      ${liveTimeStr ? `<span class="chart-live-time mono">${liveTimeStr} IST</span>` : ''}
    </div>
  `;

  // X-axis IST timestamps
  const labelCount = Math.min(6, candles.length);
  const xLabels = [];
  for (let k = 0; k < labelCount; k++) {
    const idx = Math.round((k / Math.max(1, labelCount - 1)) * (candles.length - 1));
    const d = candles[idx];
    xLabels.push(`<text x="${xAt(idx).toFixed(1)}" y="${height - 8}" fill="#64748b" font-size="9.8" text-anchor="${k === 0 ? 'start' : k === labelCount - 1 ? 'end' : 'middle'}" font-family="JetBrains Mono, monospace">${d.time}</text>`);
  }

  container.innerHTML = `
    ${liveHudHtml}
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}">
      ${gridLines.join('')}
      ${pivotLines.join('')}
      ${showVolume ? `<line x1="${pad.left}" y1="${volTop - 5}" x2="${width - pad.right}" y2="${volTop - 5}" stroke="rgba(148,163,184,0.12)" />` : ''}
      ${volBars}
      ${mainSeries}
      ${vwapSvg}
      ${emaSvg}
      ${liveTag}
      <line id="cross-v" x1="0" y1="${pad.top}" x2="0" y2="${height - pad.bottom}" stroke="rgba(241,245,249,0.28)" stroke-dasharray="3,3" visibility="hidden" />
      <line id="cross-h" x1="${pad.left}" y1="0" x2="${width - pad.right}" y2="0" stroke="rgba(241,245,249,0.25)" stroke-dasharray="3,3" visibility="hidden" />
      ${xLabels.join('')}
      <rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${height - pad.top - pad.bottom}" fill="transparent" id="chart-hit" />
    </svg>
    <div class="chart-tooltip" id="chart-tip" style="display:none;"></div>
  `;

  if (ohlcEl) formatOhlcStrip(ohlcEl, symbol, last, tf);

  const hit = container.querySelector('#chart-hit');
  const tip = container.querySelector('#chart-tip');
  const crossV = container.querySelector('#cross-v');
  const crossH = container.querySelector('#cross-h');

  hit?.addEventListener('mousemove', (e) => {
    const rect = container.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;
    const idx = Math.max(0, Math.min(candles.length - 1, Math.floor((relX - pad.left) / stepX)));
    const pt = candles[idx];
    if (!pt) return;
    const cx = xAt(idx);
    const cy = Math.max(pad.top, Math.min(pad.top + priceH, relY));
    crossV.setAttribute('x1', cx);
    crossV.setAttribute('x2', cx);
    crossV.setAttribute('visibility', 'visible');
    crossH.setAttribute('y1', cy);
    crossH.setAttribute('y2', cy);
    crossH.setAttribute('visibility', 'visible');

    if (ohlcEl) formatOhlcStrip(ohlcEl, symbol, pt, tf);

    const o = pt.open ?? pt.price;
    const h = pt.high ?? pt.price;
    const l = pt.low ?? pt.price;
    const cl = pt.close ?? pt.price;
    const up = cl >= o;

    tip.innerHTML = `
      <div style="font-weight:700;margin-bottom:3px;color:#f8fafc;">${symbol} · ${pt.time}</div>
      <div class="mono" style="color:${up ? '#34d399' : '#fb7185'};">O ${fmtINR(o)} · H ${fmtINR(h)}</div>
      <div class="mono" style="color:${up ? '#34d399' : '#fb7185'};">L ${fmtINR(l)} · C <b>${fmtINR(cl)}</b></div>
      <div class="mono" style="color:#f59e0b;">VWAP ₹${fmtINR(pt.vwap || cl)}</div>
      <div class="mono text-secondary">Vol ${fmtLakhs(pt.volume || 0)}</div>
    `;
    tip.style.display = 'block';
    const leftPos = cx + 14 + 175 > width - pad.right ? cx - 185 : cx + 14;
    tip.style.left = `${Math.max(8, leftPos)}px`;
    tip.style.top = `${Math.max(8, Math.min(height - 115, cy - 35))}px`;
  });

  hit?.addEventListener('mouseleave', () => {
    crossV.setAttribute('visibility', 'hidden');
    crossH.setAttribute('visibility', 'hidden');
    tip.style.display = 'none';
    if (ohlcEl) formatOhlcStrip(ohlcEl, symbol, last, tf);
  });
}

export function renderOIDistributionChart(container, chain) {
  if (!container || !chain || !chain.rows || !chain.rows.length) {
    if (container) container.innerHTML = '<div class="empty-state">No option chain data available.</div>';
    return;
  }

  const rows = chain.rows;
  const width = Math.max(container.clientWidth || 720, 320);
  const height = container.clientHeight || 245;
  const pad = { top: 20, right: 20, bottom: 40, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxOI = Math.max(...rows.map((r) => Math.max(r.ce.oi, r.pe.oi)), 1);
  const groupW = plotW / rows.length;
  const barW = Math.max(5, Math.min(18, groupW * 0.34));

  const yTicks = 3;
  const grid = [];
  for (let i = 0; i <= yTicks; i++) {
    const val = (maxOI * i) / yTicks;
    const y = pad.top + plotH - (val / maxOI) * plotH;
    grid.push(`
      <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.10)" stroke-dasharray="3,4" />
      <text x="${pad.left - 7}" y="${(y + 4).toFixed(1)}" fill="#64748b" font-size="10" text-anchor="end" font-family="JetBrains Mono, monospace">${fmtLakhs(val)}</text>
    `);
  }

  const bars = rows
    .map((r, i) => {
      const centerX = pad.left + i * groupW + groupW / 2;
      const callH = (r.ce.oi / maxOI) * plotH;
      const putH = (r.pe.oi / maxOI) * plotH;
      const callY = pad.top + plotH - callH;
      const putY = pad.top + plotH - putH;
      const isAtm = r.isATM;
      const isMaxPain = r.strike === chain.maxPain;

      return `
        <g class="oi-group" data-idx="${i}">
          ${isAtm ? `<rect x="${(centerX - groupW / 2 + 2).toFixed(1)}" y="${pad.top}" width="${(groupW - 4).toFixed(1)}" height="${plotH}" fill="rgba(59,130,246,0.10)" rx="4" />` : ''}
          <rect x="${(centerX - barW - 1.5).toFixed(1)}" y="${callY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, callH).toFixed(1)}" fill="#f43f5e" rx="2" opacity="0.88" />
          <rect x="${(centerX + 1.5).toFixed(1)}" y="${putY.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, putH).toFixed(1)}" fill="#10b981" rx="2" opacity="0.88" />
          <text x="${centerX.toFixed(1)}" y="${height - 20}" fill="${isAtm ? '#60a5fa' : '#94a3b8'}" font-size="10" font-weight="${isAtm ? '700' : '500'}" text-anchor="middle" font-family="JetBrains Mono, monospace">${r.strike}</text>
          ${isAtm ? `<text x="${centerX.toFixed(1)}" y="${height - 7}" fill="#60a5fa" font-size="8.5" font-weight="700" text-anchor="middle">ATM</text>` : isMaxPain ? `<text x="${centerX.toFixed(1)}" y="${height - 7}" fill="#f59e0b" font-size="8.5" font-weight="700" text-anchor="middle">MP</text>` : ''}
          <rect x="${(centerX - groupW / 2).toFixed(1)}" y="${pad.top}" width="${groupW.toFixed(1)}" height="${plotH}" fill="transparent" />
        </g>
      `;
    })
    .join('');

  container.innerHTML = `
    ${liveHudHtml}
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}">
      ${grid.join('')}
      ${bars}
    </svg>
    <div class="chart-tooltip" id="oi-tip" style="display:none;"></div>
  `;

  const tip = container.querySelector('#oi-tip');
  container.querySelectorAll('.oi-group').forEach((g) => {
    g.addEventListener('mousemove', (e) => {
      const idx = Number(g.getAttribute('data-idx'));
      const r = rows[idx];
      if (!r) return;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      tip.innerHTML = `
        <div style="font-weight:700;margin-bottom:3px;">Strike ${r.strike} ${r.isATM ? '(ATM)' : ''}</div>
        <div class="mono" style="color:#fb7185;">Call OI: ${fmtLakhs(r.ce.oi)} (${r.ce.oiChangePct > 0 ? '+' : ''}${r.ce.oiChangePct}%)</div>
        <div class="mono" style="color:#34d399;">Put OI: ${fmtLakhs(r.pe.oi)} (${r.pe.oiChangePct > 0 ? '+' : ''}${r.pe.oiChangePct}%)</div>
      `;
      tip.style.display = 'block';
      tip.style.left = `${Math.max(8, Math.min(width - 190, x + 12))}px`;
      tip.style.top = `${Math.max(8, y - 55)}px`;
    });
    g.addEventListener('mouseleave', () => {
      tip.style.display = 'none';
    });
  });
}

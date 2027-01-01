import { renderIntradayChart, renderOIDistributionChart } from './charts.js?v=20';

const state = {
  activeTab: 'overview',
  selectedChartSymbol: 'NIFTY 50',
  chartTimeframe: '5m',
  chartType: 'candles',
  showVwap: true,
  showEma: true,
  showPivots: false,
  showVolume: true,
  chartMeta: null,
  selectedFnoSymbol: 'NIFTY',
  signalSegment: 'ALL',
  signalAction: 'ALL',
  ipoBoard: 'MAINBOARD',
  ipoStatus: 'ALL',
  ipoData: { mainboard: [], sme: [], comingSoon: [] },
  payload: null,
  optionChain: null,
  candles: [],
  ipos: [],
  providersInfo: null,
  eventSource: null,
  chartSymbolsPopulated: false,
  fnoSymbolsPopulated: false,
  seenFoAlertIds: new Set(),
  soundEnabled: true,
  initialAlertHydrated: false,
};

const fmtINR = (val, d = 2) =>
  Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const fmtSigned = (val, suffix = '', prefix = '') => {
  const n = Number(val || 0);
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${prefix}${fmtINR(Math.abs(n))}${suffix}`;
};

const fmtLakhs = (num) => {
  const n = Number(num || 0);
  if (n >= 10000000) return `${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `${(n / 100000).toFixed(2)} L`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)} K`;
  return String(n);
};

function toast(msg, tone = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3600);
}

function buildupBadge(label) {
  if (label === 'Long Buildup') return '<span class="badge badge-up">Long Buildup</span>';
  if (label === 'Short Buildup') return '<span class="badge badge-down">Short Buildup</span>';
  if (label === 'Short Covering') return '<span class="badge badge-info">Short Covering</span>';
  return '<span class="badge badge-warn">Long Unwinding</span>';
}

function verdictBadge(verdict) {
  if (verdict === 'APPLY') return '<span class="badge badge-up">APPLY</span>';
  if (verdict === 'LISTING GAIN') return '<span class="badge badge-info">LISTING GAIN</span>';
  if (verdict === 'AVOID') return '<span class="badge badge-down">AVOID</span>';
  return '<span class="badge badge-warn">NEUTRAL</span>';
}

async function apiGet(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json();
}

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || data.message || `Request failed: ${res.status}`);
  return data;
}

// Clock
function updateClock() {
  const el = document.getElementById('ist-clock');
  if (!el) return;
  el.textContent = `${new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  })} IST`;
}
setInterval(updateClock, 1000);
updateClock();

// Populate dropdowns once
function populateSelectors(snapshot) {
  if (!state.chartSymbolsPopulated) {
    const sel = document.getElementById('chart-symbol-select');
    const idxOpts = snapshot.indices
      .filter((i) => !i.isVix)
      .map((i) => `<option value="${i.symbol}">${i.symbol}</option>`)
      .join('');
    const stkOpts = snapshot.stocks
      .map((s) => `<option value="${s.symbol}">${s.symbol}</option>`)
      .join('');
    sel.innerHTML = `<optgroup label="Indices">${idxOpts}</optgroup><optgroup label="F&O Stocks">${stkOpts}</optgroup>`;
    sel.value = state.selectedChartSymbol;
    state.chartSymbolsPopulated = true;
  }

  if (!state.fnoSymbolsPopulated) {
    const sel = document.getElementById('fno-symbol-select');
    sel.innerHTML = snapshot.optionSymbols
      .map((o) => `<option value="${o.key}">${o.label}</option>`)
      .join('');
    sel.value = state.selectedFnoSymbol;
    state.fnoSymbolsPopulated = true;
  }
}

// Renderers
function playAlertChime(isCall) {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isCall ? 880 : 520, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(isCall ? 1175 : 392, ctx.currentTime + 0.16);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.29);
  } catch {
    // ignore autoplay restriction
  }
}

function dispatchBrowserAlert(a) {
  const isCall = a.verdict === 'BUY_CE';
  toast(a.message || `${a.verdictLabel}: ${a.contract}`, isCall ? 'up' : 'down');
  playAlertChime(isCall);
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification(`${a.verdictLabel} — ${a.key}`, {
        body: `${a.contract} @ ₹${a.entry} | SL ₹${a.stopLoss} | T1 ₹${a.target1} | Score ${a.score}/100`,
      });
    } catch {
      // ignore notification errors on HTTP origins
    }
  }
}

function renderFoAlerts(payload) {
  const fo = payload?.foAlerts;
  if (!fo) return;
  const calls = fo.calls || [];
  const history = fo.history || [];

  const activeCount = calls.filter((c) => c.verdict === 'BUY_CE' || c.verdict === 'BUY_PE').length;
  const badge = document.getElementById('fo-alert-badge');
  if (badge) badge.textContent = String(activeCount);

  // Detect brand-new alert triggers to toast/notify/chime
  if (!state.initialAlertHydrated) {
    history.forEach((h) => state.seenFoAlertIds.add(h.id));
    state.initialAlertHydrated = true;
  } else {
    for (const h of [...history].reverse()) {
      if (!state.seenFoAlertIds.has(h.id)) {
        state.seenFoAlertIds.add(h.id);
        dispatchBrowserAlert(h);
      }
    }
  }

  const grid = document.getElementById('fo-calls-grid');
  if (grid) {
    if (!calls.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">Waiting for live option chain quotes to compute Call/Put signals...</div>';
    } else {
      grid.innerHTML = calls
        .map((c) => {
          const vBadge =
            c.verdict === 'BUY_CE' ? 'badge-up' : c.verdict === 'BUY_PE' ? 'badge-down' : 'badge-warn';
          return `
            <article class="fo-call-card ${c.verdict}">
              <div class="fo-call-head">
                <div>
                  <div style="font-weight:700;font-size:14px;">${c.label} <span class="mono text-secondary" style="font-size:11.5px;">₹${fmtINR(c.spot, 1)}</span></div>
                  <div class="fo-contract">${c.contract} <span class="text-muted" style="font-weight:500;font-size:10.5px;">${c.expiry}</span></div>
                </div>
                <span class="badge ${vBadge}">${c.verdictLabel}</span>
              </div>

              <div class="levels-grid">
                <div class="level-box">
                  <span class="level-label">Entry</span>
                  <span class="level-val">₹${fmtINR(c.entry)}</span>
                </div>
                <div class="level-box">
                  <span class="level-label">SL</span>
                  <span class="level-val text-down">₹${fmtINR(c.stopLoss)}</span>
                </div>
                <div class="level-box">
                  <span class="level-label">T1</span>
                  <span class="level-val text-up">₹${fmtINR(c.target1)}</span>
                </div>
                <div class="level-box">
                  <span class="level-label">Score</span>
                  <span class="level-val">${c.score}/100</span>
                </div>
              </div>

              <div class="fo-checks">
                ${c.checks
              .map(
                (ck) => `<div class="fo-chk" title="${ck.detail}"><span class="fo-dot ${ck.status}"></span><span>${ck.label}: <b style="color:${ck.status === 'CALL' ? '#34d399' : ck.status === 'PUT' ? '#fb7185' : '#fbbf24'};">${ck.status}</b></span></div>`
              )
              .join('')}
              </div>

              <div class="signal-foot" style="padding-top:7px;">
                <span class="text-muted mono" style="font-size:10.8px;">Lot ${c.lotSize} · Risk ₹${fmtINR(c.riskPerLot, 0)}/lot · PCR ${c.pcr}</span>
                <button class="btn btn-xs ${c.optionType === 'CE' ? 'btn-up' : 'btn-down'}" data-fo-paper="${c.key}">
                  Paper ${c.optionType}
                </button>
              </div>
            </article>
          `;
        })
        .join('');

      grid.querySelectorAll('[data-fo-paper]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const k = btn.getAttribute('data-fo-paper');
          const c = calls.find((x) => x.key === k);
          if (!c) return;
          await openPaperTrade({
            symbol: c.contract,
            underlying: c.key,
            spotSymbol: c.key,
            segment: 'OPTIONS',
            optionStrike: c.strike,
            optionType: c.optionType,
            action: 'BUY',
            entry: c.entry,
            stopLoss: c.stopLoss,
            target1: c.target1,
            qty: c.lotSize,
          });
        });
      });
    }
  }

  const hWrap = document.getElementById('fo-history-wrap');
  if (hWrap) {
    if (!history.length) {
      hWrap.innerHTML = '<div class="fo-hist-title">Recent Call / Put Notifications</div><div class="text-muted" style="font-size:11.5px;">Monitoring live market — alerts will appear here automatically whenever a strong CE or PE setup triggers.</div>';
    } else {
      hWrap.innerHTML = `
        <div class="fo-hist-title">Recent Call / Put Notifications (${history.length})</div>
        <div class="fo-hist-list">
          ${history
          .slice(0, 8)
          .map(
            (h) => `
            <div class="fo-hist-pill ${h.verdict}">
              <div style="font-weight:700;">${h.verdictLabel} · <span class="mono">${h.contract}</span></div>
              <div class="mono text-secondary" style="font-size:10.5px;">${h.time} · ₹${fmtINR(h.entry)} | SL ₹${fmtINR(h.stopLoss)} | T1 ₹${fmtINR(h.target1)}</div>
            </div>`
          )
          .join('')}
        </div>
      `;
    }
  }
}

function renderTopbar(payload) {
  const { snapshot, provider, isLiveBroker, wsConnected, providerError, simRunning, tickIntervalMs } = payload;
  const strip = document.getElementById('ticker-strip');
  strip.innerHTML = snapshot.indices
    .map((idx) => {
      const up = idx.changePct >= 0;
      const cls = idx.isVix ? (up ? 'text-warn' : 'text-up') : up ? 'text-up' : 'text-down';
      return `
        <div class="ticker-item" data-chart-sym="${idx.isVix ? 'NIFTY 50' : idx.symbol}">
          <span class="ticker-name">${idx.short}</span>
          <span class="ticker-price mono">${fmtINR(idx.ltp, idx.isVix ? 2 : 1)}</span>
          <span class="ticker-chg mono ${cls}">${up ? '+' : ''}${idx.changePct}%</span>
        </div>
      `;
    })
    .join('');

  strip.querySelectorAll('.ticker-item').forEach((el) => {
    el.addEventListener('click', () => {
      const sym = el.getAttribute('data-chart-sym');
      if (sym) selectChartSymbol(sym);
      switchTab('overview');
    });
  });

  const pill = document.getElementById('conn-pill');
  const label = document.getElementById('provider-label');
  const btnToggle = document.getElementById('btn-toggle-sim');
  const speed = document.getElementById('speed-select');
  const disc = document.getElementById('nav-disclaimer');
  if (provider === 'angelone') {
    if (isLiveBroker) {
      label.textContent = wsConnected ? 'ANGEL WS LIVE' : 'ANGEL ONE LIVE';
      pill.className = `status-pill ${simRunning ? '' : 'paused'}`;
      if (disc) {
        disc.innerHTML = wsConnected
          ? '<span class="text-up">⚡ REAL-TIME WebSocket Stream (zero delay) · NSE/NFO</span>'
          : '<span class="text-up">LIVE Angel One SmartAPI feed · Personal analytics only</span>';
      }
    } else {
      label.textContent = providerError ? 'ANGEL ERROR' : 'ANGEL CONNECTING';
      pill.className = `status-pill ${providerError ? 'offline' : 'paused'}`;
      if (disc) disc.innerHTML = '<span class="text-warn">Angel One waiting/error · Open Paper &amp; Broker API</span>';
    }
  } else if (provider === 'yahoo') {
    label.textContent = isLiveBroker ? 'NSE/BSE REAL FEED' : 'CONNECTING NSE';
    pill.className = `status-pill ${isLiveBroker && simRunning ? '' : 'paused'}`;
    if (disc) disc.innerHTML = '<span class="text-up">Real NSE/BSE prices &amp; OHLC · Connect Angel One for official NFO OI</span>';
  } else {
    label.textContent = provider === 'delayed' ? 'DELAYED SIM' : 'MOCK LIVE';
    pill.className = `status-pill ${simRunning ? '' : 'paused'}`;
    if (disc) disc.innerHTML = '<span>Simulated / Mock data · Connect Angel One in Paper &amp; Broker API</span>';
  }
  btnToggle.textContent = simRunning ? 'Pause' : 'Resume';
  if (document.activeElement !== speed) speed.value = String(tickIntervalMs);
}

function showLiveSignalBanner(verdict, contract, entry, sl, t1, score, isTest = false) {
  const banner = document.getElementById('live-signal-banner');
  if (!banner) return;
  const isCall = verdict === 'BUY_CE';
  banner.className = `live-signal-banner ${isCall ? 'BUY_CE' : 'BUY_PE'}`;
  const title = isTest
    ? `🔔 TEST ALERT — ${isCall ? 'BUY CALL (CE)' : 'BUY PUT (PE)'}`
    : isCall
    ? '▲ LIVE ALERT: BUY CALL (CE)'
    : '▼ LIVE ALERT: BUY PUT (PE)';
  banner.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
      <span>${title}</span>
      <span class="mono" style="background:rgba(0,0,0,0.28);padding:2px 8px;border-radius:6px;">${contract}</span>
      <span class="mono">Entry ₹${fmtINR(entry)} · SL ₹${fmtINR(sl)} · T1 ₹${fmtINR(t1)} · Score ${score}/100</span>
    </div>
    <button class="btn btn-xs btn-ghost" id="btn-dismiss-banner" style="color:inherit;border-color:currentColor;">Dismiss</button>
  `;
  banner.querySelector('#btn-dismiss-banner')?.addEventListener('click', () => {
    banner.classList.add('hidden');
  });
}

function fireNiftyVerdictAlert(nifty, isTest = false) {
  if (!nifty) return;
  const isCall = nifty.verdict === 'BUY_CE' || (isTest && nifty.optionType === 'CE');
  const verdict = isTest ? (isCall ? 'BUY_CE' : 'BUY_PE') : nifty.verdict;
  showLiveSignalBanner(verdict, nifty.contract, nifty.entry, nifty.stopLoss, nifty.target1, nifty.score, isTest);
  playAlertChime(isCall);
  toast(
    `${isTest ? 'TEST: ' : ''}${isCall ? 'BUY CALL (CE)' : 'BUY PUT (PE)'} — ${nifty.contract} @ ₹${fmtINR(nifty.entry)} | SL ₹${fmtINR(nifty.stopLoss)} | T1 ₹${fmtINR(nifty.target1)}`,
    isCall ? 'up' : 'down'
  );
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification(`${isTest ? 'TEST ' : ''}${isCall ? 'BUY CALL (CE)' : 'BUY PUT (PE)'} — ${nifty.contract}`, {
        body: `Entry ₹${fmtINR(nifty.entry)} | SL ₹${fmtINR(nifty.stopLoss)} | T1 ₹${fmtINR(nifty.target1)} | Score ${nifty.score}/100`,
      });
    } catch {
      // ignore on blocked origins
    }
  }
}

function renderNiftyHero(payload) {
  const el = document.getElementById('nifty-hero-panel');
  if (!el) return;
  const calls = payload?.foAlerts?.calls || [];
  const pro = payload?.proNifty || null;
  const fallback = calls.find((c) => c.key === 'NIFTY') || calls[0];
  const stratKey = state.activeNiftyStrategy || 'strict';
  const alt = pro?.strategies?.[stratKey] || null;
  const nifty = pro
    ? {
        ...pro,
        ...(alt
          ? {
              verdict: alt.verdict,
              verdictLabel: alt.verdictLabel,
              optionType: alt.optionType,
              totalGates: alt.totalGates,
              cePassCount: alt.cePassCount,
              pePassCount: alt.pePassCount,
              score: alt.score,
              bullScore: alt.bullScore,
              bearScore: alt.bearScore,
              blockReasons: alt.blockReasons,
              checks: alt.checks,
              itmTip:
                alt.verdict === 'WAIT'
                  ? `${alt.name} — ABHI WAIT (${alt.cePassCount}/${alt.totalGates} Call · ${alt.pePassCount}/${alt.totalGates} Put)`
                  : `${alt.name} — ALL ${alt.totalGates}/${alt.totalGates} PASSED!`,
            }
          : {}),
        key: 'NIFTY',
        futPrice: fallback?.futPrice || pro.spot,
        pcr: pro.realPcr ?? fallback?.pcr ?? '-',
        maxPain: fallback?.maxPain || pro.levels?.p || '-',
      }
    : fallback;
  if (!nifty) {
    el.className = 'card nifty-hero-card';
    el.innerHTML = '<div class="empty-state" style="padding:12px;">Loading live NIFTY CPR + Supertrend + ADX + VWAP analysis...</div>';
    return;
  }

  // Trigger instant flashing banner + sound + desktop alert whenever NIFTY verdict flips into CE or PE
  if (state.lastHeroVerdict === undefined) {
    state.lastHeroVerdict = nifty.verdict;
    state.sideAlertLog = state.sideAlertLog || [];
    state.sideAlertLog.unshift({
      time: nifty.updatedAt,
      verdict: nifty.verdict,
      label: nifty.verdictLabel,
      contract: nifty.contract,
      entry: nifty.entry,
    });
    if (nifty.verdict === 'BUY_CE' || nifty.verdict === 'BUY_PE') {
      showLiveSignalBanner(nifty.verdict, nifty.contract, nifty.entry, nifty.stopLoss, nifty.target1, nifty.score, false);
    }
  } else if (state.lastHeroVerdict !== nifty.verdict) {
    state.lastHeroVerdict = nifty.verdict;
    state.sideAlertLog = state.sideAlertLog || [];
    state.sideAlertLog.unshift({
      time: nifty.updatedAt,
      verdict: nifty.verdict,
      label: nifty.verdictLabel,
      contract: nifty.contract,
      entry: nifty.entry,
    });
    if (state.sideAlertLog.length > 5) state.sideAlertLog.pop();
    if (nifty.verdict === 'BUY_CE' || nifty.verdict === 'BUY_PE') {
      fireNiftyVerdictAlert(nifty, false);
    }
  }
  renderNiftySideAlert(nifty, pro);

  const totalPts = Math.max(1, (nifty.bullScore || 0) + (nifty.bearScore || 0));
  const bullPct = Math.round(((nifty.bullScore || 0) / totalPts) * 100);
  const bearPct = 100 - bullPct;
  const vClass = nifty.verdict === 'BUY_CE' ? 'text-up' : nifty.verdict === 'BUY_PE' ? 'text-down' : 'text-warn';
  const vIcon = nifty.verdict === 'BUY_CE' ? '▲' : nifty.verdict === 'BUY_PE' ? '▼' : '●';
  const notifGranted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
  const lv = nifty.levels || {};
  const totalG = nifty?.totalGates || pro?.totalGates || 7;
  const frameworkLabel = alt
    ? alt.name
    : pro
    ? `Strict ${totalG}-Gate: ST + VWAP + ADX + EMA + CPR + VIX/Breadth${pro.realPcr !== null ? ' + Official PCR' : ''}`
    : '6-Factor F&O Confluence';
  const isWait = nifty.verdict === 'WAIT';
  const bt = state.niftyBacktest || null;

  el.className = `card nifty-hero-card ${nifty.verdict}`;
  el.innerHTML = `
    <div class="hero-top">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <div class="hero-verdict ${vClass}">${vIcon} NIFTY: ${nifty.verdictLabel}</div>
        <span class="hero-contract">${nifty.contract}</span>
        <span class="badge ${pro?.adx?.adx >= 20 ? 'badge-up' : 'badge-warn'}">${pro ? `ADX ${pro.adx.adx} · ${nifty.cePassCount}/${totalG} Call · ${nifty.pePassCount}/${totalG} Put` : `${nifty.score}/100`}</span>
        <span class="badge badge-info">${frameworkLabel}</span>
        <span class="text-muted mono" style="font-size:11px;">${nifty.updatedAt} IST</span>
      </div>
      <div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;">
        <button class="btn btn-sm ${notifGranted ? 'btn-up' : 'btn-ghost'}" id="hero-notif-btn">${notifGranted ? '🔔 Alerts ON' : '🔔 Enable Alerts'}</button>
        <button class="btn btn-sm ${state.soundEnabled ? 'btn-ghost' : 'btn-down'}" id="hero-sound-btn">${state.soundEnabled ? '🔊 Sound ON' : '🔇 Muted'}</button>
        <button class="btn btn-sm btn-ghost" id="hero-test-alert-btn">Test Alert</button>
        ${isWait ? '<span class="badge badge-warn">NO ENTRY</span>' : `<button class="btn btn-sm ${nifty.optionType === 'CE' ? 'btn-up' : 'btn-down'}" id="hero-paper-btn">Paper ${nifty.optionType}</button>`}
        <button class="btn btn-sm btn-primary" id="hero-draw-btn">Draw Chart</button>
      </div>
    </div>

    <div class="strat-bar">
      <div class="strat-switch" role="group" aria-label="F&O Strategy">
        <button class="strat-btn ${stratKey === 'strict' ? 'active' : ''}" data-strat="strict">Strict Trend (${pro?.totalGates || 7}-Gate)</button>
        <button class="strat-btn ${stratKey === 'orb' ? 'active' : ''}" data-strat="orb">ORB + VWAP (4-Gate)</button>
        <button class="strat-btn ${stratKey === 'cpr' ? 'active' : ''}" data-strat="cpr">CPR Pivot (4-Gate)</button>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-xs btn-ghost" id="hero-backtest-btn">${state.btLoading ? 'Testing…' : '📊 Backtest (15d Real)'}</button>
        ${alt?.rule ? `<span class="text-muted" style="font-size:11px;">Rule: ${alt.rule}</span>` : `<span class="text-muted" style="font-size:11px;">Best for trend days · Zero free points</span>`}
      </div>
    </div>
    ${
      bt && bt.metrics
        ? `<div class="bt-strip mono">
            <span><b>Backtest (${bt.source?.toUpperCase() || 'LIVE'} · ${bt.days || 15}d):</b></span>
            <span>Trades: <b>${bt.metrics.totalTrades}</b></span>
            <span>Win Rate: <b class="${bt.metrics.winRate >= 50 ? 'text-up' : 'text-warn'}">${bt.metrics.winRate}%</b></span>
            <span>Profit Factor: <b class="${bt.metrics.profitFactor >= 1.2 ? 'text-up' : 'text-warn'}">${bt.metrics.profitFactor}</b></span>
            <span>Max DD: <b class="text-warn">${bt.metrics.maxDrawdownPct}%</b></span>
            <span>Net P&amp;L: <b class="${bt.metrics.netPnl >= 0 ? 'text-up' : 'text-down'}">₹${fmtINR(bt.metrics.netPnl, 0)}</b></span>
          </div>`
        : ''
    }

    <div class="hero-mid">
      <div class="hero-stat"><div class="level-label">Spot</div><div class="level-val">₹${fmtINR(nifty.spot)}</div></div>
      <div class="hero-stat"><div class="level-label">Supertrend (Index SL)</div><div class="level-val ${pro?.supertrend?.trend === 'GREEN' ? 'text-up' : 'text-down'}">${pro ? `${pro.supertrend.trend} ₹${fmtINR(pro.supertrend.value, 0)}` : `₹${fmtINR(nifty.futPrice || nifty.spot, 0)}`}</div></div>
      <div class="hero-stat"><div class="level-label">Entry (${pro ? (pro.isEstimatedOpt ? 'Est. Opt' : 'LIVE Opt') : 'Option'})</div><div class="level-val">₹${fmtINR(nifty.entry)}</div></div>
      <div class="hero-stat"><div class="level-label">SL (Index ${pro?.indexSl ? `₹${fmtINR(pro.indexSl, 0)}` : 'Tight'})</div><div class="level-val text-down">₹${fmtINR(nifty.stopLoss)}</div></div>
      <div class="hero-stat"><div class="level-label">T1 / T2 (${pro?.indexTarget1Label || 'Chart'})</div><div class="level-val text-up">₹${fmtINR(nifty.target1)} <span class="text-muted" style="font-size:10.5px;">/ ₹${fmtINR(nifty.target2, 0)}</span></div></div>
      <div class="hero-stat"><div class="level-label">PDH / PDL</div><div class="level-val" style="font-size:11.5px;">${lv.pdh ? `${fmtINR(lv.pdh, 0)} / ${fmtINR(lv.pdl, 0)}` : `${nifty.pcr} / ${nifty.maxPain}`}</div></div>
      <div class="hero-stat"><div class="level-label">CPR (TC / BC)</div><div class="level-val" style="font-size:11.5px;">${lv.tc ? `${fmtINR(lv.tc, 0)} / ${fmtINR(lv.bc, 0)}` : `₹${fmtINR(nifty.riskPerLot, 0)}`}</div></div>
    </div>
    ${pro?.itmTip ? `<div class="text-secondary" style="font-size:11.5px;margin-top:8px;">💡 <b>${isWait ? 'Status' : 'Option Tip'}:</b> ${pro.itmTip} · <b>${pro.isEstimatedOpt ? '<span class="text-warn">EST. OPT LTP</span>' : '<span class="text-up">LIVE ANGEL OPT LTP</span>'}</b> · <b>Chart T1:</b> ${pro.indexTarget1Label || ''} ₹${fmtINR(pro.indexTarget1, 0)} | <b>T2:</b> ${pro.indexTarget2Label || ''} ₹${fmtINR(pro.indexTarget2, 0)} · <b>Risk/Lot:</b> ₹${fmtINR(nifty.riskPerLot, 0)}</div>` : ''}
    ${
      isWait && nifty?.blockReasons?.length
        ? `<div style="background:rgba(245,158,11,0.10);border:1px solid rgba(245,158,11,0.35);border-radius:8px;padding:8px 10px;font-size:11.5px;color:#fde68a;margin-top:8px;">
            <b>Kyun WAIT hai (Blocked by ${nifty.blockReasons.length} gate${nifty.blockReasons.length > 1 ? 's' : ''}):</b> ${nifty.blockReasons.join(' · ')}
          </div>`
        : ''
    }

    <div class="hero-meter">
      <span class="text-up mono" style="font-weight:700;">CALL (CE) ${nifty.bullScore}</span>
      <div class="hero-bar">
        <div class="hero-bull" style="width:${bullPct}%"></div>
        <div class="hero-bear" style="width:${bearPct}%"></div>
      </div>
      <span class="text-down mono" style="font-weight:700;">PUT (PE) ${nifty.bearScore}</span>
    </div>

    <div class="hero-checks">
      ${(nifty.checks || [])
        .map(
          (ck) => `<div class="hero-chk-pill" title="${ck.detail}"><span class="fo-dot ${ck.status}"></span><b>${ck.label}:</b> <span style="color:${ck.status === 'CALL' ? '#34d399' : ck.status === 'PUT' ? '#fb7185' : '#fbbf24'};font-weight:600;">${ck.status}</span> <span class="text-muted">${ck.detail}</span></div>`
        )
        .join('')}
    </div>
  `;

  el.querySelector('#hero-paper-btn')?.addEventListener('click', async () => {
    await openPaperTrade({
      symbol: nifty.contract,
      underlying: nifty.key,
      spotSymbol: nifty.key,
      segment: 'OPTIONS',
      optionStrike: nifty.strike,
      optionType: nifty.optionType,
      action: 'BUY',
      entry: nifty.entry,
      stopLoss: nifty.stopLoss,
      target1: nifty.target1,
      qty: nifty.lotSize,
    });
  });
  el.querySelector('#hero-notif-btn')?.addEventListener('click', async () => {
    if (typeof Notification === 'undefined') {
      toast('Desktop alerts unavailable here — in-page banner + Sound Chime are active!', 'warn');
      return;
    }
    const perm = await Notification.requestPermission();
    toast(
      perm === 'granted' ? 'Desktop Call/Put Alerts ENABLED!' : 'Permission denied — in-page banner & sound still work!',
      perm === 'granted' ? 'up' : 'warn'
    );
    renderNiftyHero(payload);
  });
  el.querySelector('#hero-sound-btn')?.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    if (state.soundEnabled) playAlertChime(true);
    toast(state.soundEnabled ? 'Call/Put Sound Alert ON' : 'Sound Alert Muted', 'info');
    renderNiftyHero(payload);
  });
  el.querySelector('#hero-test-alert-btn')?.addEventListener('click', () => {
    fireNiftyVerdictAlert(nifty, true);
  });
  el.querySelectorAll('[data-strat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeNiftyStrategy = btn.getAttribute('data-strat') || 'strict';
      state.lastHeroVerdict = undefined;
      renderNiftyHero(payload);
    });
  });
  el.querySelector('#hero-backtest-btn')?.addEventListener('click', async () => {
    if (state.btLoading) return;
    state.btLoading = true;
    renderNiftyHero(payload);
    try {
      const res = await apiGet('/api/strategy?symbol=NIFTY%2050&days=15&capital=100000&risk=1&rr=2&maxTrades=2');
      state.niftyBacktest = { ...res, days: 15 };
      if (!res.metrics) toast(res.error || 'Not enough candles for backtest right now.', 'warn');
      else toast(`Backtest ready (${res.source}): ${res.metrics.totalTrades} trades, WR ${res.metrics.winRate}%`, 'up');
    } catch (err) {
      toast(`Backtest error: ${err.message}`, 'down');
    }
    state.btLoading = false;
    renderNiftyHero(state.payload || payload);
  });
  el.querySelector('#hero-draw-btn')?.addEventListener('click', () => {
    selectChartSymbol('NIFTY 50');
    document.querySelectorAll('#chart-type-group .seg-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-ctype') === 'tradingview'));
    state.chartType = 'tradingview';
    state.lastTvKey = '';
    drawMainChart();
    document.getElementById('tv-chart-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function renderNiftySideAlert(nifty, pro) {
  const box = document.getElementById('nifty-side-alert');
  if (!box || !nifty) return;
  const isCall = nifty.verdict === 'BUY_CE';
  const isPut = nifty.verdict === 'BUY_PE';
  const cls = isCall ? 'text-up' : isPut ? 'text-down' : 'text-warn';
  const actionTitle = isCall ? '▲ CALL LO (BUY CE)' : isPut ? '▼ PUT LO (BUY PE)' : '● WAIT — ABHI MAT LO';
  const badgeCls = isCall ? 'badge-up' : isPut ? 'badge-down' : 'badge-warn';
  const logs = state.sideAlertLog || [];

  box.className = `card side-alert-card ${nifty.verdict}`;
  box.innerHTML = `
    <div class="side-alert-top">
      <div>
        <div class="level-label">Live NIFTY Alert</div>
        <div class="side-action-big ${cls}">${actionTitle}</div>
      </div>
      <span class="badge ${badgeCls}">${isCall || isPut ? `${nifty.score}/100` : `${Math.max(nifty.cePassCount ?? 0, nifty.pePassCount ?? 0)}/${nifty?.totalGates || pro?.totalGates || 7} WAIT`}</span>
    </div>

    <div class="side-contract-box">
      <div>
        <div class="level-label">${isCall || isPut ? `Kya Lena Hai (${nifty?.totalGates || pro?.totalGates || 7}/${nifty?.totalGates || pro?.totalGates || 7} Passed)` : 'Abhi Watch Only (Wait)'}</div>
        <div class="side-contract-name">${isCall || isPut ? nifty.contract : `${nifty.cePassCount ?? 0}/${nifty?.totalGates || pro?.totalGates || 7} Call · ${nifty.pePassCount ?? 0}/${nifty?.totalGates || pro?.totalGates || 7} Put`}</div>
        <div class="text-muted" style="font-size:10.5px;">${isCall || isPut ? `Lot: ${nifty.lotSize} qty · Confirmed Setup` : `Watch: ${nifty.contract}`}</div>
      </div>
      ${
        isCall || isPut
          ? `<button class="btn btn-sm ${isCall ? 'btn-up' : 'btn-down'}" id="side-paper-btn">Paper ${nifty.optionType}</button>`
          : `<span class="badge badge-warn">NO ENTRY</span>`
      }
    </div>
    ${
      !isCall && !isPut && nifty?.blockReasons?.length
        ? `<div style="background:rgba(245,158,11,0.10);border:1px solid rgba(245,158,11,0.35);border-radius:8px;padding:8px 10px;font-size:11px;color:#fde68a;">
            <b>Kyun WAIT hai (Blocked):</b><br/>${nifty.blockReasons.slice(0, 3).map((r) => `• ${r}`).join('<br/>')}
          </div>`
        : ''
    }

    <div class="side-price-grid">
      <div class="side-price-box">
        <div class="lvl">Entry (${pro ? (pro.isEstimatedOpt ? 'Est. Opt' : 'LIVE Opt') : 'Opt'})</div>
        <div class="val">₹${fmtINR(nifty.entry)}</div>
      </div>
      <div class="side-price-box">
        <div class="lvl">SL (Idx ₹${pro?.indexSl ? fmtINR(pro.indexSl, 0) : '--'})</div>
        <div class="val text-down">₹${fmtINR(nifty.stopLoss)}</div>
      </div>
      <div class="side-price-box">
        <div class="lvl">T1 (${pro?.indexTarget1Label || 'Chart'} ₹${pro?.indexTarget1 ? fmtINR(pro.indexTarget1, 0) : '--'} · 1:${pro?.rr1 || '--'})</div>
        <div class="val text-up">₹${fmtINR(nifty.target1)}</div>
      </div>
      <div class="side-price-box">
        <div class="lvl">T2 (${pro?.indexTarget2Label || 'Chart'} ₹${pro?.indexTarget2 ? fmtINR(pro.indexTarget2, 0) : '--'} · 1:${pro?.rr2 || '--'})</div>
        <div class="val text-up">₹${fmtINR(nifty.target2)}</div>
      </div>
    </div>

    <div class="text-secondary mono" style="font-size:11px;">
      Risk/Lot: <b class="text-warn">₹${fmtINR(nifty.riskPerLot, 0)}</b> (${pro?.optRiskPts ? `${pro.optRiskPts} pts SL` : 'tight SL'})
      ${pro?.indexSl ? ` · Idx Risk: <b>${pro.indexRiskPts || '--'} pts</b> · Δ ${pro.delta || 0.52}${pro.isLiveGreek ? ` · Θ ${pro.theta}/d · IV ${pro.iv}%` : ''}` : ''}
    </div>
    ${
      pro?.isEstimatedOpt
        ? `<div class="text-warn" style="font-size:10.3px;">⚠️ Option premium EST. (Black-Scholes on live spot) — exact LTP Angel One app mein check karein.</div>`
        : `<div class="text-up" style="font-size:10.3px;">✅ Live Angel One NFO LTP${pro?.isLiveGreek ? ' + Official Greeks' : ''}${pro?.realPcr !== null ? ` · PCR ${pro.realPcr}` : ''}${pro?.vix ? ` · VIX ${pro.vix}` : ''}</div>`
    }

    <div class="side-reasons">
      ${(nifty.checks || [])
        .map(
          (c) => `<span class="badge ${c.status === 'CALL' ? 'badge-up' : c.status === 'PUT' ? 'badge-down' : 'badge-warn'}">${c.label}: ${c.status}</span>`
        )
        .join('')}
    </div>

    <div class="side-log">
      <div class="level-label">Recent Alerts (${nifty.updatedAt} IST)</div>
      ${
        logs.length
          ? logs
              .map(
                (l) => `<div class="side-log-item"><span class="${l.verdict === 'BUY_CE' ? 'text-up' : l.verdict === 'BUY_PE' ? 'text-down' : 'text-warn'}"><b>${l.label}</b> · ${l.contract}</span><span class="mono">₹${fmtINR(l.entry)} · ${l.time}</span></div>`
              )
              .join('')
          : '<div class="text-muted" style="font-size:11px;">Monitoring live ticks…</div>'
      }
    </div>
  `;

  box.querySelector('#side-paper-btn')?.addEventListener('click', async () => {
    await openPaperTrade({
      symbol: nifty.contract,
      underlying: 'NIFTY',
      spotSymbol: 'NIFTY',
      segment: 'OPTIONS',
      optionStrike: nifty.strike,
      optionType: nifty.optionType,
      action: 'BUY',
      entry: nifty.entry,
      stopLoss: nifty.stopLoss,
      target1: nifty.target1,
      qty: nifty.lotSize,
    });
  });
}

function renderChartGuide(activeObj, nifty) {
  const el = document.getElementById('chart-guide-box');
  if (!el || !activeObj) return;
  const aboveVwap = activeObj.ltp >= (activeObj.vwap || activeObj.ltp);
  const emaBull = (activeObj.ema9 || activeObj.ltp) >= (activeObj.ema20 || activeObj.ltp);
  const rsi = activeObj.rsi ?? 50;
  const mood = aboveVwap && emaBull
    ? { cls: 'text-up', text: `Buyers strong hain (${activeObj.symbol} VWAP ₹${fmtINR(activeObj.vwap)} ke upar hai & EMA9 > EMA20). Dips par Call (CE) / Buy setup dekhein.` }
    : !aboveVwap && !emaBull
    ? { cls: 'text-down', text: `Sellers strong hain (${activeObj.symbol} VWAP ₹${fmtINR(activeObj.vwap)} ke neeche hai & EMA9 < EMA20). Rallies par Put (PE) / Sell setup dekhein.` }
    : { cls: 'text-warn', text: `Market sideways / mixed hai (${activeObj.symbol} VWAP ₹${fmtINR(activeObj.vwap)} ke aas-paas). Clear breakout tak WAIT karein (theta decay se bachein).` };
  const rsiNote = rsi > 70 ? 'Overbought (70+) — chase mat karein' : rsi < 30 ? 'Oversold (30-) — panic sell mat karein' : rsi >= 54 ? 'Bullish momentum (54–70)' : rsi <= 46 ? 'Bearish momentum (30–46)' : 'Neutral zone (46–54)';

  el.innerHTML = `
    <div class="guide-live-line">
      <span class="badge ${aboveVwap && emaBull ? 'badge-up' : !aboveVwap && !emaBull ? 'badge-down' : 'badge-warn'}">LIVE READING</span>
      <span class="${mood.cls}" style="font-weight:600;">${mood.text}</span>
    </div>
    <div class="guide-pills">
      <div class="guide-mini"><b class="text-up">Green / Red Candle:</b> Green = buyers jite (Close &gt; Open), Red = sellers jite. Lambi wick = price rejection.</div>
      <div class="guide-mini"><b style="color:#f59e0b;">VWAP (₹${fmtINR(activeObj.vwap)}):</b> Iske upar = bullish bias, neeche = bearish bias.</div>
      <div class="guide-mini"><b style="color:#38bdf8;">EMA 9 / 20:</b> Blue line Purple ke upar = uptrend, neeche = downtrend.</div>
      <div class="guide-mini"><b>RSI (${rsi}):</b> ${rsiNote}.</div>
      <div class="guide-mini"><b>Draw Tools:</b> Upar <b>Draw (TradingView)</b> dabake left toolbar se Trendline, Support/Resistance &amp; Fib draw karein.</div>
      <div class="guide-mini"><b>F&amp;O Rules:</b> Prime time <b>09:30–11:30 &amp; 13:30–14:45 IST</b> · Max <b>2 trades/day</b> · Risk ≤ <b>1%</b>.</div>
    </div>
  `;
}

function renderOverview(payload) {
  renderNiftyHero(payload);
  const { snapshot, portfolio, signals } = payload;
  const nifty = snapshot.indices.find((i) => i.short === 'NIFTY');
  const vix = snapshot.indices.find((i) => i.isVix);
  const b = snapshot.breadth;
  const ns = snapshot.niftySummary;

  document.getElementById('overview-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Market Breadth</div>
      <div class="kpi-value ${b.advancers >= b.decliners ? 'text-up' : 'text-down'}">${b.advancers} / ${b.decliners}</div>
      <div class="kpi-sub">Adv / Dec · Ratio ${b.ratio}x</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Nifty PCR (OI)</div>
      <div class="kpi-value ${ns.pcr >= 1.1 ? 'text-up' : ns.pcr <= 0.85 ? 'text-down' : 'text-warn'}">${ns.pcr}</div>
      <div class="kpi-sub">Sentiment: ${ns.sentiment} · Max Pain ${ns.maxPain}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Key Nifty Range</div>
      <div class="kpi-value">${ns.support} – ${ns.resistance}</div>
      <div class="kpi-sub">Support (Put OI) · Resistance (Call OI)</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">India VIX / ATM IV</div>
      <div class="kpi-value">${vix ? fmtINR(vix.ltp) : '--'}</div>
      <div class="kpi-sub">Nifty ATM IV: ${ns.atmIv}% · ${vix && vix.ltp < 15 ? 'Low Vol' : 'Elevated Vol'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Paper Total P&amp;L</div>
      <div class="kpi-value ${portfolio.totalPnl >= 0 ? 'text-up' : 'text-down'}">${portfolio.totalPnl >= 0 ? '+' : ''}₹${fmtINR(portfolio.totalPnl, 0)}</div>
      <div class="kpi-sub">${portfolio.openCount} open · ${signals.length} active signals</div>
    </div>
  `;

  // Chart header info
  const activeObj =
    snapshot.indices.find((i) => i.symbol === state.selectedChartSymbol) ||
    snapshot.stocks.find((s) => s.symbol === state.selectedChartSymbol) ||
    nifty;
  if (activeObj) {
    document.getElementById('chart-symbol-title').textContent = activeObj.symbol;
    state.liveTickCounter = (state.liveTickCounter || 0) + 1;
    const prevP = state.prevChartPrice || activeObj.ltp;
    const tickDir = activeObj.ltp > prevP ? 'up' : activeObj.ltp < prevP ? 'down' : '';
    state.prevChartPrice = activeObj.ltp;
    const priceEl = document.getElementById('chart-symbol-price');
    priceEl.textContent = `₹${fmtINR(activeObj.ltp)}`;
    priceEl.className = `card-price mono ${tickDir === 'up' ? 'tick-flash-up' : tickDir === 'down' ? 'tick-flash-down' : ''}`;
    const tickBadge = document.getElementById('live-tick-badge');
    if (tickBadge) {
      const arrow = tickDir === 'up' ? '▲' : tickDir === 'down' ? '▼' : '●';
      const tsStr = new Date(snapshot.timestamp || Date.now()).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
      tickBadge.textContent = `${arrow} #${state.liveTickCounter} · ${tsStr}`;
      tickBadge.className = `badge mono ${tickDir === 'up' ? 'badge-up' : tickDir === 'down' ? 'badge-down' : 'badge-info'}`;
    }
    const chgEl = document.getElementById('chart-symbol-change');
    chgEl.textContent = `${activeObj.changePct >= 0 ? '+' : ''}${fmtINR(activeObj.change)} (${activeObj.changePct >= 0 ? '+' : ''}${activeObj.changePct}%)`;
    chgEl.className = `change-chip mono ${activeObj.changePct >= 0 ? 'up' : 'down'}`;
    document.getElementById('chart-symbol-meta').textContent =
      `VWAP ₹${fmtINR(activeObj.vwap)} · EMA9 ₹${fmtINR(activeObj.ema9 || activeObj.ema20)} · EMA20 ₹${fmtINR(activeObj.ema20)} · RSI(14) ${activeObj.rsi} · High ₹${fmtINR(activeObj.high)} / Low ₹${fmtINR(activeObj.low)} · Updated ${new Date(snapshot.timestamp || Date.now()).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST`;
    renderChartGuide(activeObj, payload?.foAlerts?.calls?.find((c) => c.key === 'NIFTY'));
  }

  // Sector bars
  const maxAbs = Math.max(...snapshot.sectors.map((s) => Math.abs(s.changePct)), 1.5);
  document.getElementById('sector-bars').innerHTML = [...snapshot.sectors]
    .sort((a, b) => b.changePct - a.changePct)
    .map((sec) => {
      const up = sec.changePct >= 0;
      const pct = Math.min(100, (Math.abs(sec.changePct) / maxAbs) * 100);
      return `
        <div class="sector-row">
          <span class="text-secondary" style="font-weight:500;">${sec.name}</span>
          <div class="sector-track">
            <div class="sector-fill ${up ? 'up' : 'down'}" style="width:${pct.toFixed(1)}%"></div>
          </div>
          <span class="mono text-right ${up ? 'text-up' : 'text-down'}" style="font-weight:600;">${up ? '+' : ''}${sec.changePct}%</span>
        </div>
      `;
    })
    .join('');

  const advPct = (b.advancers / Math.max(b.total, 1)) * 100;
  const decPct = (b.decliners / Math.max(b.total, 1)) * 100;
  const unchPct = Math.max(0, 100 - advPct - decPct);
  document.getElementById('breadth-box').innerHTML = `
    <div class="breadth-labels">
      <span class="text-up">Advancing: <b>${b.advancers}</b></span>
      <span class="text-muted">Unch: ${b.unchanged}</span>
      <span class="text-down">Declining: <b>${b.decliners}</b></span>
    </div>
    <div class="breadth-bar">
      <div class="breadth-adv" style="width:${advPct.toFixed(1)}%"></div>
      <div class="breadth-unch" style="width:${unchPct.toFixed(1)}%"></div>
      <div class="breadth-dec" style="width:${decPct.toFixed(1)}%"></div>
    </div>
  `;

  // Intraday Scanner (Above/Below VWAP + Volume + Sector)
  renderIntradayScanner(payload);

  // Movers tables
  document.getElementById('gainers-table').innerHTML = renderMoversTable(snapshot.topGainers);
  document.getElementById('losers-table').innerHTML = renderMoversTable(snapshot.topLosers);

  document.querySelectorAll('#gainers-table tr.clickable, #losers-table tr.clickable').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectChartSymbol(tr.getAttribute('data-sym'));
    });
  });
  document.querySelectorAll('[data-quick-trade]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sym = btn.getAttribute('data-sym');
      const action = btn.getAttribute('data-action');
      const stk = snapshot.stocks.find((s) => s.symbol === sym);
      if (!stk) return;
      const risk = stk.atr * 1.1;
      const sl = action === 'BUY' ? stk.ltp - risk : stk.ltp + risk;
      const t1 = action === 'BUY' ? stk.ltp + risk * 1.9 : stk.ltp - risk * 1.9;
      await openPaperTrade({
        symbol: `${stk.symbol} EQ`,
        underlying: stk.symbol,
        spotSymbol: stk.symbol,
        segment: 'EQUITY',
        action,
        entry: stk.ltp,
        stopLoss: sl,
        target1: t1,
        qty: Math.max(1, Math.floor((portfolio.riskPerTradeAmount || 7500) / Math.max(1, risk))),
      });
    });
  });

  if (state.activeTab === 'overview' && state.candles.length) {
    drawMainChart();
  }
}

function renderIntradayScanner(payload) {
  const grid = document.getElementById('intraday-scanner-grid');
  const badge = document.getElementById('scanner-time-badge');
  if (!grid || !payload?.snapshot?.stocks?.length) return;

  const { stocks, sectors = [] } = payload.snapshot;
  const riskAmt = payload.portfolio?.riskPerTradeAmount || 5000;

  // IST window badge
  const nowParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hm = {};
  for (const p of nowParts) hm[p.type] = p.value;
  const mins = Number(hm.hour || 0) * 60 + Number(hm.minute || 0);
  const isOpen = Boolean(payload.marketStatus?.isOpen);
  if (badge) {
    if (!isOpen) {
      badge.textContent = 'MARKET CLOSED · Watchlist';
      badge.className = 'badge badge-muted';
    } else if (mins >= 14 * 60 + 15) {
      badge.textContent = `CAUTION · MIS 15:15 (${hm.hour}:${hm.minute})`;
      badge.className = 'badge badge-warn';
    } else if ((mins >= 9 * 60 + 30 && mins <= 11 * 60 + 30) || (mins >= 13 * 60 + 30 && mins < 14 * 60 + 15)) {
      badge.textContent = `PRIME WINDOW · ${hm.hour}:${hm.minute} IST`;
      badge.className = 'badge badge-up';
    } else {
      badge.textContent = `LIVE · ${hm.hour}:${hm.minute} IST`;
      badge.className = 'badge badge-info';
    }
  }

  const sectorPctFor = (secName) => {
    const key = String(secName || '').toUpperCase();
    const hit = sectors.find((x) => String(x.name || '').toUpperCase().includes(key));
    return hit ? Number(hit.changePct || 0) : 0;
  };

  const calcPlan = (s, side) => {
    const entry = Number(s.ltp || 0);
    const vwap = Number(s.vwap || entry);
    const minRisk = entry * 0.0035;
    const maxRisk = entry * 0.009;
    let rawSl = side === 'BUY' ? vwap * 0.999 : vwap * 1.001;
    let risk = side === 'BUY' ? entry - rawSl : rawSl - entry;
    if (!Number.isFinite(risk) || risk < minRisk) risk = minRisk;
    if (risk > maxRisk) risk = maxRisk;
    const sl = side === 'BUY' ? entry - risk : entry + risk;
    const t1 = side === 'BUY' ? entry + risk * 1.5 : entry - risk * 1.5;
    const t2 = side === 'BUY' ? entry + risk * 2.2 : entry - risk * 2.2;
    const qty = Math.max(1, Math.floor(riskAmt / Math.max(0.5, risk)));
    return { entry, sl, t1, t2, risk, qty };
  };

  const enriched = stocks
    .filter((s) => s.ltp > 0 && s.vwap > 0 && s.high > s.low)
    .map((s) => {
      const rangePos = (s.ltp - s.low) / Math.max(0.01, s.high - s.low);
      const secPct = sectorPctFor(s.sector);
      const vwapGapPct = ((s.ltp - s.vwap) / s.vwap) * 100;
      const volBoost = s.volume >= 1_500_000 ? 0.6 : s.volume >= 700_000 ? 0.3 : 0;
      return { ...s, rangePos, secPct, vwapGapPct, volBoost };
    });

  const buyPicks = enriched
    .filter((s) => s.changePct >= 0.35 && s.ltp > s.vwap && s.rangePos >= 0.62 && s.secPct >= -0.15)
    .map((s) => ({
      ...s,
      score: s.changePct + s.rangePos * 1.1 + (s.secPct > 0 ? 0.6 : 0) + s.volBoost,
      plan: calcPlan(s, 'BUY'),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const sellPicks = enriched
    .filter((s) => s.changePct <= -0.35 && s.ltp < s.vwap && s.rangePos <= 0.38 && s.secPct <= 0.15)
    .map((s) => ({
      ...s,
      score: Math.abs(s.changePct) + (1 - s.rangePos) * 1.1 + (s.secPct < 0 ? 0.6 : 0) + s.volBoost,
      plan: calcPlan(s, 'SELL'),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const renderItem = (s, side) => {
    const isBuy = side === 'BUY';
    const p = s.plan;
    const rangePct = Math.round(s.rangePos * 100);
    return `
      <div class="scan-item ${isBuy ? 'buy' : 'sell'}" data-scan-sym="${s.symbol}">
        <div class="scan-head">
          <div>
            <span class="scan-sym">${s.symbol}</span>
            <span class="badge badge-muted" style="font-size:9.5px;margin-left:4px;">${s.sector} ${s.secPct >= 0 ? '+' : ''}${s.secPct.toFixed(2)}%</span>
          </div>
          <span class="mono ${isBuy ? 'text-up' : 'text-down'}" style="font-weight:800;font-size:12.5px;">
            ₹${fmtINR(s.ltp)} (${s.changePct >= 0 ? '+' : ''}${s.changePct}%)
          </span>
        </div>
        <div class="scan-levels mono">
          <span>Entry <b>₹${fmtINR(p.entry)}</b></span>
          <span class="text-down">SL <b>₹${fmtINR(p.sl)}</b></span>
          <span class="text-up">T1 <b>₹${fmtINR(p.t1)}</b></span>
          <span class="text-up">T2 <b>₹${fmtINR(p.t2)}</b></span>
        </div>
        <div class="scan-foot">
          <span class="text-muted mono" style="font-size:10.3px;">VWAP ₹${fmtINR(s.vwap)} · Vol ${fmtLakhs(s.volume)} · Range ${rangePct}%</span>
          <button class="btn btn-xs ${isBuy ? 'btn-up' : 'btn-down'}" data-scan-paper="${s.symbol}" data-scan-side="${side}">
            Paper ${side}
          </button>
        </div>
      </div>
    `;
  };

  grid.innerHTML = `
    <div class="scan-col">
      <div class="scan-col-title text-up">▲ STRONG BUY (${buyPicks.length}) — Above VWAP &amp; Near High</div>
      ${
        buyPicks.length
          ? buyPicks.map((s) => renderItem(s, 'BUY')).join('')
          : '<div class="empty-state" style="padding:14px;">Abhi koi clean BUY setup filter pass nahi hua.</div>'
      }
    </div>
    <div class="scan-col">
      <div class="scan-col-title text-down">▼ STRONG SELL / SHORT (${sellPicks.length}) — Below VWAP &amp; Near Low</div>
      ${
        sellPicks.length
          ? sellPicks.map((s) => renderItem(s, 'SELL')).join('')
          : '<div class="empty-state" style="padding:14px;">Abhi koi clean SHORT setup filter pass nahi hua.</div>'
      }
    </div>
  `;

  grid.querySelectorAll('[data-scan-sym]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const sym = card.getAttribute('data-scan-sym');
      if (sym) {
        selectChartSymbol(sym);
        document.getElementById('intraday-chart')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  });

  grid.querySelectorAll('[data-scan-paper]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sym = btn.getAttribute('data-scan-paper');
      const side = btn.getAttribute('data-scan-side');
      const item = (side === 'BUY' ? buyPicks : sellPicks).find((x) => x.symbol === sym);
      if (!item) return;
      await openPaperTrade({
        symbol: `${item.symbol} EQ`,
        underlying: item.symbol,
        spotSymbol: item.symbol,
        segment: 'EQUITY',
        action: side,
        entry: item.plan.entry,
        stopLoss: item.plan.sl,
        target1: item.plan.t1,
        qty: item.plan.qty,
      });
    });
  });
}

function renderMoversTable(rows) {
  return `
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Company</th>
          <th class="text-right">LTP (₹)</th>
          <th class="text-right">Chg %</th>
          <th class="text-right">High / Low</th>
          <th>Trend</th>
          <th class="text-right">Quick</th>
        </tr>
      </thead>
      <tbody>
        ${rows
      .map((s, i) => {
        const up = s.changePct >= 0;
        const badgeCls = s.trend.includes('Bull') ? 'badge-up' : s.trend.includes('Bear') ? 'badge-down' : 'badge-muted';
        return `
              <tr class="clickable" data-sym="${s.symbol}">
                <td class="mono text-muted" style="font-weight:700;">${i + 1}</td>
                <td><b>${s.symbol}</b><div class="text-muted" style="font-size:10.5px;">${s.name || s.sector}</div></td>
                <td class="text-right mono" style="font-weight:600;">₹${fmtINR(s.ltp)}</td>
                <td class="text-right mono ${up ? 'text-up' : 'text-down'}" style="font-weight:700;">${up ? '+' : ''}${s.changePct}%</td>
                <td class="text-right mono text-secondary" style="font-size:11px;">${fmtINR(s.high, 0)} / ${fmtINR(s.low, 0)}</td>
                <td><span class="badge ${badgeCls}">${s.trend}</span></td>
                <td class="text-right">
                  <button class="btn btn-xs ${up ? 'btn-up' : 'btn-down'}" data-quick-trade="1" data-sym="${s.symbol}" data-action="${up ? 'BUY' : 'SELL'}">${up ? 'Buy' : 'Sell'}</button>
                </td>
              </tr>
            `;
      })
      .join('')}
      </tbody>
    </table>
  `;
}

function renderFnoView() {
  const chain = state.optionChain;
  const snapshot = state.payload?.snapshot;
  if (!chain || !snapshot) return;

  document.getElementById('fno-expiry-pill').textContent = `Expiry: ${chain.expiry}`;
  document.getElementById('fno-lot-pill').textContent = `Lot Size: ${chain.lotSize}`;

  document.getElementById('fno-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Spot / Future</div>
      <div class="kpi-value">₹${fmtINR(chain.spot, 1)}</div>
      <div class="kpi-sub mono">Fut: ₹${fmtINR(chain.futPrice || chain.spot, 1)} (${chain.basis >= 0 ? '+' : ''}${chain.basis})</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">PCR (Put / Call OI)</div>
      <div class="kpi-value ${chain.pcr >= 1.1 ? 'text-up' : chain.pcr <= 0.85 ? 'text-down' : 'text-warn'}">${chain.pcr}</div>
      <div class="kpi-sub">Bias: ${chain.sentiment}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Max Pain Strike</div>
      <div class="kpi-value">${chain.maxPain}</div>
      <div class="kpi-sub">ATM Strike: ${chain.atmStrike}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Support / Resistance</div>
      <div class="kpi-value" style="font-size:17px;">${chain.supportStrike} / ${chain.resistanceStrike}</div>
      <div class="kpi-sub">Put Wall · Call Wall</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">ATM IV · Total OI</div>
      <div class="kpi-value">${chain.atmIv}%</div>
      <div class="kpi-sub mono">CE ${fmtLakhs(chain.totalCallOI)} · PE ${fmtLakhs(chain.totalPutOI)}</div>
    </div>
  `;

  document.getElementById('oi-chart-subtitle').textContent =
    `${chain.label} (${chain.expiry}) · Put Support ${chain.supportStrike} · Call Resistance ${chain.resistanceStrike} · Max Pain ${chain.maxPain}${chain.isEstimatedOI ? ' · Estimated OI around real spot (connect Angel One for official NFO OI)' : ''}`;

  if (state.activeTab === 'fno') {
    renderOIDistributionChart(document.getElementById('oi-chart'), chain);
  }

  // Option Chain Table
  const maxOI = Math.max(...chain.rows.map((r) => Math.max(r.ce.oi, r.pe.oi)), 1);
  document.getElementById('option-chain-table').innerHTML = `
    <table>
      <thead>
        <tr>
          <th class="text-center">Act</th>
          <th class="text-right">CE OI</th>
          <th class="text-right">OI Chg%</th>
          <th class="text-right">IV%</th>
          <th class="text-right">Delta</th>
          <th class="text-right">CE LTP</th>
          <th class="text-center">Strike</th>
          <th>PE LTP</th>
          <th>Delta</th>
          <th>IV%</th>
          <th>OI Chg%</th>
          <th>PE OI</th>
          <th class="text-center">Act</th>
        </tr>
      </thead>
      <tbody>
        ${chain.rows
      .map((r) => {
        const cBar = (r.ce.oi / maxOI) * 100;
        const pBar = (r.pe.oi / maxOI) * 100;
        return `
              <tr class="${r.isATM ? 'atm-row' : ''}">
                <td class="text-center"><button class="btn btn-xs btn-up" data-opt-buy="1" data-strike="${r.strike}" data-type="CE" data-ltp="${r.ce.ltp}">B</button></td>
                <td class="text-right mono oi-cell"><span class="oi-bar call" style="width:${cBar.toFixed(0)}%"></span><span class="oi-text">${fmtLakhs(r.ce.oi)}</span></td>
                <td class="text-right mono ${r.ce.oiChangePct >= 0 ? 'text-down' : 'text-up'}">${r.ce.oiChangePct > 0 ? '+' : ''}${r.ce.oiChangePct}%</td>
                <td class="text-right mono text-secondary">${r.ce.iv}</td>
                <td class="text-right mono text-secondary">${r.ce.delta}</td>
                <td class="text-right mono" style="font-weight:600;">₹${fmtINR(r.ce.ltp)}</td>
                <td class="strike-col mono">${r.strike}${r.isATM ? ' ★' : ''}</td>
                <td class="mono" style="font-weight:600;">₹${fmtINR(r.pe.ltp)}</td>
                <td class="mono text-secondary">${r.pe.delta}</td>
                <td class="mono text-secondary">${r.pe.iv}</td>
                <td class="mono ${r.pe.oiChangePct >= 0 ? 'text-up' : 'text-down'}">${r.pe.oiChangePct > 0 ? '+' : ''}${r.pe.oiChangePct}%</td>
                <td class="mono oi-cell"><span class="oi-bar put" style="width:${pBar.toFixed(0)}%"></span><span class="oi-text">${fmtLakhs(r.pe.oi)}</span></td>
                <td class="text-center"><button class="btn btn-xs btn-down" data-opt-buy="1" data-strike="${r.strike}" data-type="PE" data-ltp="${r.pe.ltp}">B</button></td>
              </tr>
            `;
      })
      .join('')}
      </tbody>
    </table>
  `;

  document.querySelectorAll('[data-opt-buy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const strike = Number(btn.getAttribute('data-strike'));
      const type = btn.getAttribute('data-type');
      const ltp = Number(btn.getAttribute('data-ltp'));
      await openPaperTrade({
        symbol: `${chain.symbol} ${strike} ${type}`,
        underlying: chain.symbol,
        spotSymbol: chain.symbol,
        segment: 'OPTIONS',
        optionStrike: strike,
        optionType: type,
        action: 'BUY',
        entry: ltp,
        stopLoss: ltp * 0.78,
        target1: ltp * 1.32,
        qty: chain.lotSize,
      });
    });
  });

  // Futures Screener
  document.getElementById('futures-table').innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Contract</th>
          <th>Type</th>
          <th class="text-right">Spot (₹)</th>
          <th class="text-right">Future (₹)</th>
          <th class="text-right">Basis</th>
          <th class="text-right">Price Chg%</th>
          <th class="text-right">OI</th>
          <th class="text-right">OI Chg%</th>
          <th>Buildup</th>
        </tr>
      </thead>
      <tbody>
        ${snapshot.futuresScreener
      .map(
        (f) => `
          <tr>
            <td><b>${f.symbol}</b> <span class="text-muted" style="font-size:10.5px;">Lot ${f.lotSize}</span></td>
            <td><span class="badge badge-muted">${f.type}</span></td>
            <td class="text-right mono">${fmtINR(f.spot)}</td>
            <td class="text-right mono">${fmtINR(f.futPrice)}</td>
            <td class="text-right mono ${f.basis >= 0 ? 'text-up' : 'text-down'}">${f.basis >= 0 ? '+' : ''}${fmtINR(f.basis)}</td>
            <td class="text-right mono ${f.changePct >= 0 ? 'text-up' : 'text-down'}" style="font-weight:600;">${f.changePct >= 0 ? '+' : ''}${f.changePct}%</td>
            <td class="text-right mono text-secondary">${fmtLakhs(f.oi)}</td>
            <td class="text-right mono ${f.oiChangePct >= 0 ? 'text-up' : 'text-down'}">${f.oiChangePct >= 0 ? '+' : ''}${f.oiChangePct}%</td>
            <td>${buildupBadge(f.buildup)}</td>
          </tr>`
      )
      .join('')}
      </tbody>
    </table>
  `;
}

function renderSignalsView(payload) {
  const { signals, portfolio } = payload;
  const sigCountEl = document.getElementById('signals-count');
  if (sigCountEl) sigCountEl.textContent = signals.length;

  const capInput = document.getElementById('risk-capital');
  const pctInput = document.getElementById('risk-pct');
  if (capInput && document.activeElement !== capInput) capInput.value = portfolio.capital;
  if (pctInput && document.activeElement !== pctInput) pctInput.value = portfolio.riskPerTradePct;
  const riskDisp = document.getElementById('risk-amt-display');
  if (riskDisp) riskDisp.textContent = `₹${fmtINR(portfolio.riskPerTradeAmount, 0)}`;

  const filtered = signals.filter((s) => {
    const segOk = state.signalSegment === 'ALL' || s.segment === state.signalSegment;
    const actOk = state.signalAction === 'ALL' || s.action === state.signalAction;
    return segOk && actOk;
  });

  const grid = document.getElementById('signals-grid');
  if (!filtered.length) {
    grid.innerHTML = '<div class="card empty-state" style="grid-column:1/-1;">No signals match your current filters.</div>';
    return;
  }

  grid.innerHTML = filtered
    .map((s) => {
      const cls = s.action === 'BUY' ? 'buy' : s.action === 'SELL' ? 'sell' : 'hold';
      const badgeCls = s.action === 'BUY' ? 'badge-up' : s.action === 'SELL' ? 'badge-down' : 'badge-warn';
      const confColor = s.confidence >= 74 ? '#10b981' : s.confidence >= 60 ? '#3b82f6' : '#f59e0b';
      const qtyLabel = s.suggestedLots
        ? `${s.suggestedQty} qty (${s.suggestedLots} lot${s.suggestedLots > 1 ? 's' : ''})`
        : `${s.suggestedQty} qty`;

      return `
        <article class="signal-card ${cls}">
          <div class="signal-head">
            <div>
              <div class="signal-symbol">${s.symbol}</div>
              <div class="signal-meta">
                <span class="badge ${badgeCls}">${s.action}</span>
                <span class="badge badge-info">${s.segment}</span>
                <span class="badge badge-muted">${s.bias}</span>
                <span class="badge badge-muted">R:R ${s.riskReward}</span>
              </div>
            </div>
            <div class="text-right">
              <div class="level-label">Live LTP</div>
              <div class="mono" style="font-size:15px;font-weight:700;">₹${fmtINR(s.ltp)}</div>
            </div>
          </div>

          <div class="levels-grid">
            <div class="level-box">
              <span class="level-label">Entry</span>
              <span class="level-val">₹${fmtINR(s.entry)}</span>
            </div>
            <div class="level-box">
              <span class="level-label">Stop Loss</span>
              <span class="level-val text-down">₹${fmtINR(s.stopLoss)}</span>
            </div>
            <div class="level-box">
              <span class="level-label">Target 1</span>
              <span class="level-val text-up">₹${fmtINR(s.target1)}</span>
            </div>
            <div class="level-box">
              <span class="level-label">Target 2</span>
              <span class="level-val text-up">₹${fmtINR(s.target2)}</span>
            </div>
          </div>

          <div class="conf-row">
            <span class="text-muted">Confidence</span>
            <div class="conf-track">
              <div class="conf-fill" style="width:${s.confidence}%;background:${confColor};"></div>
            </div>
            <span class="mono" style="font-weight:700;">${s.confidence}%</span>
          </div>

          <ul class="reason-list">
            ${s.reasons.map((r) => `<li>${r}</li>`).join('')}
          </ul>

          <div class="signal-foot">
            <span class="text-secondary" style="font-size:11.5px;">Suggested: <b class="mono">${qtyLabel}</b></span>
            <button class="btn btn-sm ${s.action === 'SELL' ? 'btn-down' : 'btn-up'}" data-signal-trade="${s.id}">
              Paper ${s.action === 'HOLD' ? 'Watch' : s.action}
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-signal-trade]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-signal-trade');
      const sig = signals.find((x) => x.id === id);
      if (!sig) return;
      await openPaperTrade({
        ...sig,
        action: sig.action === 'SELL' ? 'SELL' : 'BUY',
        qty: sig.suggestedQty,
      });
    });
  });
}

function renderPicksView(payload) {
  const banner = document.getElementById('ist-timing-banner');
  if (banner) {
    banner.innerHTML = `
      <div class="timing-slot avoid">
        <div class="timing-time text-down">09:15 – 09:30 IST · AVOID</div>
        <div class="timing-desc">Opening whipsaw &amp; gap trap — wait for first 15m candle to settle.</div>
      </div>
      <div class="timing-slot best">
        <div class="timing-time text-up">09:30 – 11:15 IST · BEST CALL/PUT</div>
        <div class="timing-desc">Opening range breakout + VWAP confirmation gives cleanest moves.</div>
      </div>
      <div class="timing-slot caution">
        <div class="timing-time text-warn">11:30 – 13:30 IST · CAUTION</div>
        <div class="timing-desc">Mid-day sideways chop — avoid option buying (high theta decay).</div>
      </div>
      <div class="timing-slot best">
        <div class="timing-time text-up">13:45 – 15:00 IST · BEST CALL/PUT</div>
        <div class="timing-desc">Institutional afternoon trend / short covering rallies.</div>
      </div>
      <div class="timing-slot avoid">
        <div class="timing-time text-down">15:00 – 15:30 IST · EXIT ONLY</div>
        <div class="timing-desc">Book intraday F&amp;O profits — avoid fresh option buying before close.</div>
      </div>
    `;
  }

  const cePeWrap = document.getElementById('ce-pe-decision-table');
  const calls = payload?.foAlerts?.calls || [];
  if (cePeWrap) {
    if (!calls.length) {
      cePeWrap.innerHTML = '<div class="empty-state">Waiting for live prices to calculate Call/Put decisions...</div>';
    } else {
      const sorted = [...calls].sort((a, b) => b.score - a.score);
      cePeWrap.innerHTML = `
        <table>
          <thead>
            <tr>
              <th>Underlying</th>
              <th>Action</th>
              <th>Suggested Contract</th>
              <th class="text-right">Score</th>
              <th class="text-right">Entry</th>
              <th class="text-right">Stop Loss</th>
              <th class="text-right">Target 1</th>
              <th class="text-right">PCR</th>
              <th>Key Reason</th>
              <th class="text-right">Trade</th>
            </tr>
          </thead>
          <tbody>
            ${sorted
          .map((c) => {
            const badgeCls =
              c.verdict === 'BUY_CE' ? 'badge-up' : c.verdict === 'BUY_PE' ? 'badge-down' : 'badge-warn';
            const topReason =
              c.checks.find((x) => x.status === (c.verdict === 'BUY_CE' ? 'CALL' : c.verdict === 'BUY_PE' ? 'PUT' : 'WAIT'))?.detail ||
              c.checks[0]?.detail ||
              '';
            return `
                  <tr>
                    <td><b>${c.label}</b><div class="mono text-muted" style="font-size:10.5px;">Spot ₹${fmtINR(c.spot, 1)}</div></td>
                    <td><span class="badge ${badgeCls}">${c.verdictLabel}</span></td>
                    <td class="mono" style="font-weight:600;">${c.contract}</td>
                    <td class="text-right mono" style="font-weight:700;">${c.score}/100</td>
                    <td class="text-right mono">₹${fmtINR(c.entry)}</td>
                    <td class="text-right mono text-down">₹${fmtINR(c.stopLoss)}</td>
                    <td class="text-right mono text-up">₹${fmtINR(c.target1)}</td>
                    <td class="text-right mono">${c.pcr}</td>
                    <td class="text-secondary" style="font-size:11.2px;max-width:220px;white-space:normal;">${topReason}</td>
                    <td class="text-right"><button class="btn btn-xs ${c.optionType === 'CE' ? 'btn-up' : 'btn-down'}" data-pick-fo="${c.key}">Paper ${c.optionType}</button></td>
                  </tr>
                `;
          })
          .join('')}
          </tbody>
        </table>
      `;
      cePeWrap.querySelectorAll('[data-pick-fo]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const c = calls.find((x) => x.key === btn.getAttribute('data-pick-fo'));
          if (!c) return;
          await openPaperTrade({
            symbol: c.contract,
            underlying: c.key,
            spotSymbol: c.key,
            segment: 'OPTIONS',
            optionStrike: c.strike,
            optionType: c.optionType,
            action: 'BUY',
            entry: c.entry,
            stopLoss: c.stopLoss,
            target1: c.target1,
            qty: c.lotSize,
          });
        });
      });
    }
  }

  const sp = payload?.stockPicks || { topBullish: [], topBearish: [] };
  const renderPickList = (elId, list, isBull) => {
    const el = document.getElementById(elId);
    if (!el) return;
    if (!list.length) {
      el.innerHTML = `<div class="empty-state">${isBull ? 'No strong bullish stocks right now — stay patient.' : 'No strongly weak stocks right now.'}</div>`;
      return;
    }
    el.innerHTML = list
      .map(
        (p, idx) => `
      <div class="pick-card ${isBull ? 'bull' : 'bear'}">
        <div class="pick-head">
          <div>
            <b>#${idx + 1} ${p.symbol}</b> <span class="text-muted" style="font-size:11px;">${p.sector}</span>
            <span class="badge ${isBull ? 'badge-up' : 'badge-down'}" style="margin-left:6px;">${p.rating}</span>
          </div>
          <div class="mono" style="font-weight:700;">
            ₹${fmtINR(p.ltp)} <span class="${p.changePct >= 0 ? 'text-up' : 'text-down'}">(${p.changePct >= 0 ? '+' : ''}${p.changePct}%)</span>
          </div>
        </div>
        <div class="levels-grid">
          <div class="level-box"><span class="level-label">Score</span><span class="level-val ${isBull ? 'text-up' : 'text-down'}">${p.score}/100</span></div>
          <div class="level-box"><span class="level-label">Stop Loss</span><span class="level-val text-down">₹${fmtINR(p.stopLoss)}</span></div>
          <div class="level-box"><span class="level-label">Target 1</span><span class="level-val text-up">₹${fmtINR(p.target1)}</span></div>
          <div class="level-box"><span class="level-label">RSI / Range</span><span class="level-val">${p.rsi} · ${p.rangePosPct}%</span></div>
        </div>
        <div class="pick-reasons">
          ${p.reasons.map((r) => `<span class="pick-tag">${r}</span>`).join('')}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:4px;">
          <button class="btn btn-xs btn-ghost" data-pick-chart="${p.symbol}">View Chart</button>
          <button class="btn btn-xs ${isBull ? 'btn-up' : 'btn-down'}" data-pick-trade="${p.symbol}">Paper ${p.side} (${p.suggestedQty} qty)</button>
        </div>
      </div>`
      )
      .join('');

    el.querySelectorAll('[data-pick-chart]').forEach((b) => {
      b.addEventListener('click', () => {
        selectChartSymbol(b.getAttribute('data-pick-chart'));
        switchTab('overview');
      });
    });
    el.querySelectorAll('[data-pick-trade]').forEach((b) => {
      b.addEventListener('click', async () => {
        const p = list.find((x) => x.symbol === b.getAttribute('data-pick-trade'));
        if (!p) return;
        await openPaperTrade({
          symbol: `${p.symbol} EQ`,
          underlying: p.symbol,
          spotSymbol: p.symbol,
          segment: 'EQUITY',
          action: p.side,
          entry: p.entry,
          stopLoss: p.stopLoss,
          target1: p.target1,
          qty: p.suggestedQty,
        });
      });
    });
  };

  renderPickList('top-bullish-picks', sp.topBullish || [], true);
  renderPickList('top-bearish-picks', sp.topBearish || [], false);
}

function renderIpos() {
  const data = state.ipoData || { mainboard: [], sme: [], comingSoon: [] };
  const mb = data.mainboard || [];
  const sme = data.sme || [];
  const cs = data.comingSoon || [];

  const mbOpen = mb.filter((i) => i.status === 'OPEN').length;
  const mbUp = mb.filter((i) => i.status === 'UPCOMING').length;
  const smeOpen = sme.filter((i) => i.status === 'OPEN').length;
  const smeUp = sme.filter((i) => i.status === 'UPCOMING').length;

  const kpiWrap = document.getElementById('ipo-summary-kpis');
  if (kpiWrap) {
    kpiWrap.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Mainboard Open / Upcoming</div>
        <div class="kpi-value text-up">${mbOpen} Open · ${mbUp} Upcoming</div>
        <div class="kpi-sub">Total shown: ${mb.length} Mainboard IPOs</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">SME Open / Upcoming</div>
        <div class="kpi-value" style="color:#60a5fa;">${smeOpen} Open · ${smeUp} Upcoming</div>
        <div class="kpi-sub">Total shown: ${sme.length} SME IPOs</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Coming Soon (DRHP Pipeline)</div>
        <div class="kpi-value">${cs.length}</div>
        <div class="kpi-sub">Dates/price bands pending</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Feed Status</div>
        <div class="kpi-value" style="font-size:15px;">${data.source === 'live' ? 'LIVE HOURLY SYNC' : data.source === 'cached' ? 'CACHED' : 'OFFLINE'}</div>
        <div class="kpi-sub">${data.sourceGeneratedAt ? new Date(data.sourceGeneratedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' IST' : '--'}</div>
      </div>
    `;
  }

  const badge = document.getElementById('ipo-live-badge');
  if (badge) {
    badge.textContent = data.source === 'live' ? 'LIVE IPO DATA' : data.source === 'cached' ? 'CACHED LIVE DATA' : 'UNAVAILABLE';
    badge.className = `badge ${data.source === 'live' ? 'badge-up' : 'badge-warn'}`;
  }

  const titleEl = document.getElementById('ipo-section-title');
  const subEl = document.getElementById('ipo-section-subtitle');
  const statusFilters = document.getElementById('ipo-status-filters');
  let sourceList = mb;
  if (state.ipoBoard === 'MAINBOARD') {
    sourceList = mb;
    if (titleEl) titleEl.textContent = 'Mainboard IPOs (NSE / BSE)';
    if (subEl) subEl.textContent = 'Standard Mainboard issues — retail min investment typically ~₹14,000–₹15,000 per lot';
    if (statusFilters) statusFilters.style.display = 'flex';
  } else if (state.ipoBoard === 'SME') {
    sourceList = sme;
    if (titleEl) titleEl.textContent = 'SME IPOs (NSE Emerge / BSE SME)';
    if (subEl) subEl.textContent = 'Small & Medium Enterprise issues — higher lot size (often ₹1L–₹2.6L) & higher liquidity risk';
    if (statusFilters) statusFilters.style.display = 'flex';
  } else {
    sourceList = cs;
    if (titleEl) titleEl.textContent = 'Coming Soon IPO Pipeline';
    if (subEl) subEl.textContent = 'Upcoming companies awaiting price band & open dates';
    if (statusFilters) statusFilters.style.display = 'none';
  }

  const filtered =
    state.ipoBoard === 'COMING_SOON'
      ? sourceList
      : sourceList.filter((ipo) => state.ipoStatus === 'ALL' || ipo.status === state.ipoStatus);

  const grid = document.getElementById('ipo-grid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="card empty-state" style="grid-column:1/-1;">No ${state.ipoBoard.toLowerCase()} IPOs match the selected status filter right now.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((ipo) => {
      const statusCls =
        ipo.status === 'OPEN' ? 'badge-up' : ipo.status === 'UPCOMING' ? 'badge-info' : ipo.status === 'CLOSED' ? 'badge-warn' : 'badge-muted';
      const vCls =
        ipo.verdict.includes('STRONG') || ipo.verdict.includes('POSITIVE')
          ? 'badge-up'
          : ipo.verdict.includes('CAUTION') || ipo.verdict.includes('DISCOUNT')
            ? 'badge-down'
            : ipo.verdict.includes('WATCH')
              ? 'badge-info'
              : 'badge-muted';
      const priceText =
        ipo.priceBandLow && ipo.priceBandHigh
          ? ipo.priceBandLow === ipo.priceBandHigh
            ? `₹${ipo.priceBandHigh}`
            : `₹${ipo.priceBandLow}–₹${ipo.priceBandHigh}`
          : 'TBA';
      const invText = ipo.minInvestment ? `₹${Number(ipo.minInvestment).toLocaleString('en-IN')}` : 'TBA';
      const thirdLabel =
        ipo.status === 'LISTED'
          ? 'Listing Gain'
          : ipo.gmp != null
            ? 'GMP (Unofficial)'
            : 'Subscribed';
      const thirdVal =
        ipo.status === 'LISTED'
          ? ipo.listingGainPct != null
            ? `${ipo.listingGainPct >= 0 ? '+' : ''}${ipo.listingGainPct}%`
            : 'N/A'
          : ipo.gmp != null
            ? `${ipo.gmp >= 0 ? '+' : ''}₹${ipo.gmp}${ipo.gmpGainPct != null ? ` (${ipo.gmpGainPct}%)` : ''}`
            : ipo.subscription != null
              ? `${ipo.subscription}x`
              : 'Pending';
      const thirdCls =
        (ipo.status === 'LISTED' && ipo.listingGainPct < 0) || (ipo.gmp != null && ipo.gmp < 0)
          ? 'text-down'
          : (ipo.status === 'LISTED' && ipo.listingGainPct > 0) || (ipo.gmp != null && ipo.gmp > 0) || (ipo.subscription || 0) >= 2
            ? 'text-up'
            : 'text-secondary';

      return `
        <article class="ipo-card">
          <div class="ipo-head">
            <div>
              <div class="ipo-name">${ipo.name}</div>
              <div class="ipo-sector">${ipo.board}${ipo.symbol ? ` · ${ipo.symbol}` : ''}${ipo.issueSize ? ` · ${ipo.issueSize}` : ''}</div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;">
              <span class="badge ${statusCls}">${ipo.status.replace('_', ' ')}</span>
              <span class="badge ${vCls}">${ipo.verdict}</span>
            </div>
          </div>

          <div class="ipo-meta-grid">
            <div class="level-box">
              <span class="level-label">Price Band</span>
              <span class="mono" style="font-weight:600;">${priceText}</span>
            </div>
            <div class="level-box">
              <span class="level-label">Min Inv${ipo.lotSize ? ` (${ipo.lotSize} sh)` : ''}</span>
              <span class="mono" style="font-weight:600;">${invText}</span>
            </div>
            <div class="level-box">
              <span class="level-label">${thirdLabel}</span>
              <span class="mono ${thirdCls}" style="font-weight:700;">${thirdVal}</span>
            </div>
          </div>

          <div class="text-secondary" style="font-size:11.5px;">
            Open: <b>${ipo.openDate}</b> · Close: <b>${ipo.closeDate}</b> · List: <b>${ipo.listingDate}</b>
            ${ipo.subscription != null ? ` · Total Sub: <b class="mono">${ipo.subscription}x</b>` : ''}
          </div>

          <div class="ipo-foot">
            <div>
              <span class="text-muted" style="font-size:11px;">Score: </span>
              <span class="score-pill ${ipo.score >= 70 ? 'text-up' : ipo.score >= 50 ? 'text-warn' : 'text-down'}">${ipo.score}/100</span>
            </div>
            <div style="display:flex;gap:6px;">
              ${ipo.url ? `<a class="btn btn-sm btn-ghost" href="${ipo.url}" target="_blank" rel="noreferrer">Source</a>` : ''}
              <button class="btn btn-sm btn-primary" data-ipo-detail="${ipo.id}">Details</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-ipo-detail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-ipo-detail');
      const ipo = [...mb, ...sme, ...cs].find((x) => x.id === id);
      if (ipo) openIpoModal(ipo);
    });
  });
}

function openIpoModal(ipo) {
  document.getElementById('ipo-modal-title').textContent = ipo.name;
  document.getElementById('ipo-modal-subtitle').textContent =
    `${ipo.board} IPO${ipo.symbol ? ` · ${ipo.symbol}` : ''} · Status: ${ipo.status.replace('_', ' ')}`;
  document.getElementById('ipo-modal-body').innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <span class="badge badge-info">${ipo.board}</span>
      <span class="badge badge-muted">${ipo.verdict}</span>
      <span class="badge badge-info">Score: ${ipo.score}/100</span>
      ${ipo.issueSize ? `<span class="badge badge-muted">Size: ${ipo.issueSize}</span>` : ''}
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Open Date</th>
            <th>Close Date</th>
            <th>Allotment</th>
            <th>Listing</th>
            <th>Price Band</th>
            <th>Lot Size</th>
          </tr>
        </thead>
        <tbody>
          <tr class="mono">
            <td>${ipo.openDate}</td>
            <td>${ipo.closeDate}</td>
            <td>${ipo.allotmentDate}</td>
            <td>${ipo.listingDate}</td>
            <td>${ipo.priceBandLow ? `₹${ipo.priceBandLow}–₹${ipo.priceBandHigh}` : 'TBA'}</td>
            <td>${ipo.lotSize || 'TBA'}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="pc-box">
      <h4>Analysis Summary</h4>
      <ul>
        ${(ipo.reasons?.length ? ipo.reasons : ['Dates / subscription updates pending from official RHP.']).map((r) => `<li>${r}</li>`).join('')}
        ${ipo.gmp != null ? `<li>Unofficial GMP median: <b>₹${ipo.gmp}</b> (Range ₹${ipo.gmpMin ?? ipo.gmp}–₹${ipo.gmpMax ?? ipo.gmp} across ${ipo.gmpSources || 1} tracker(s)) — verify official RHP before applying.</li>` : ''}
      </ul>
    </div>

    <div class="text-muted" style="font-size:11.5px;">
      Data credited to <a href="https://theipolist.in" target="_blank" rel="noreferrer" style="color:#60a5fa;">The IPO List (theipolist.in)</a> &amp; unofficial GMP sample from <a href="https://gmptoday.in" target="_blank" rel="noreferrer" style="color:#60a5fa;">gmptoday.in</a>. Always read the official SEBI-filed RHP before investing.
    </div>
  `;
  document.getElementById('ipo-modal').classList.remove('hidden');
}

function renderPaperView(payload) {
  const { portfolio } = payload;
  document.getElementById('open-pos-count').textContent = portfolio.openCount;

  document.getElementById('paper-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Equity Value</div>
      <div class="kpi-value">₹${fmtINR(portfolio.equityValue, 0)}</div>
      <div class="kpi-sub">Starting Capital: ₹${fmtINR(portfolio.capital, 0)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Unrealized P&amp;L</div>
      <div class="kpi-value ${portfolio.unrealizedPnl >= 0 ? 'text-up' : 'text-down'}">${fmtSigned(portfolio.unrealizedPnl, '', '₹')}</div>
      <div class="kpi-sub">${portfolio.openCount} active paper position(s)</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Realized P&amp;L</div>
      <div class="kpi-value ${portfolio.realizedPnl >= 0 ? 'text-up' : 'text-down'}">${fmtSigned(portfolio.realizedPnl, '', '₹')}</div>
      <div class="kpi-sub">${portfolio.closedCount} closed trade(s)</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Win Rate</div>
      <div class="kpi-value">${portfolio.winRate}%</div>
      <div class="kpi-sub">Risk / Trade: ${portfolio.riskPerTradePct}% (₹${fmtINR(portfolio.riskPerTradeAmount, 0)})</div>
    </div>
  `;

  // Open positions
  const openWrap = document.getElementById('open-positions-table');
  if (!portfolio.positions.length) {
    openWrap.innerHTML = '<div class="empty-state">No open paper positions yet. Click <b>Paper BUY/SELL</b> from Live Market, Option Chain, or Signals tab.</div>';
  } else {
    openWrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Side</th>
            <th class="text-right">Qty</th>
            <th class="text-right">Entry</th>
            <th class="text-right">LTP</th>
            <th class="text-right">SL</th>
            <th class="text-right">Target</th>
            <th class="text-right">Live P&amp;L</th>
            <th class="text-right">Action</th>
          </tr>
        </thead>
        <tbody>
          ${portfolio.positions
        .map(
          (p) => `
            <tr>
              <td><b>${p.symbol}</b><div class="text-muted" style="font-size:10.5px;">${p.segment} · ${p.openedAt}</div></td>
              <td><span class="badge ${p.action === 'BUY' ? 'badge-up' : 'badge-down'}">${p.action}</span></td>
              <td class="text-right mono">${p.qty}</td>
              <td class="text-right mono">₹${fmtINR(p.entry)}</td>
              <td class="text-right mono" style="font-weight:600;">₹${fmtINR(p.ltp)}</td>
              <td class="text-right mono text-down">₹${fmtINR(p.stopLoss)}</td>
              <td class="text-right mono text-up">₹${fmtINR(p.target)}</td>
              <td class="text-right mono ${p.pnl >= 0 ? 'text-up' : 'text-down'}" style="font-weight:700;">
                ${p.pnl >= 0 ? '+' : ''}₹${fmtINR(p.pnl)} (${p.pnlPct >= 0 ? '+' : ''}${p.pnlPct}%)
              </td>
              <td class="text-right"><button class="btn btn-xs btn-ghost-danger" data-close-pos="${p.id}">Close</button></td>
            </tr>`
        )
        .join('')}
        </tbody>
      </table>
    `;
    openWrap.querySelectorAll('[data-close-pos]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiPost('/api/paper/close', { id: btn.getAttribute('data-close-pos') });
          toast('Paper position closed.', 'info');
        } catch (err) {
          toast(err.message, 'down');
        }
      });
    });
  }

  // Alerts feed
  document.getElementById('alerts-feed').innerHTML = portfolio.alerts.length
    ? portfolio.alerts
      .map(
        (a) => `
      <div class="alert-item ${a.type}">
        <div class="alert-top">
          <span>${a.title}</span>
          <span class="alert-time">${a.time}</span>
        </div>
        <div class="alert-detail">${a.detail}</div>
      </div>`
      )
      .join('')
    : '<div class="empty-state">No alerts yet.</div>';

  // Closed trades
  const closedWrap = document.getElementById('closed-trades-table');
  if (!portfolio.closedTrades.length) {
    closedWrap.innerHTML = '<div class="empty-state">Closed trades will appear here once a position hits SL, Target, or is manually exited.</div>';
  } else {
    closedWrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Side</th>
            <th class="text-right">Qty</th>
            <th class="text-right">Entry</th>
            <th class="text-right">Exit</th>
            <th>Reason</th>
            <th class="text-right">P&amp;L</th>
            <th class="text-right">Closed</th>
          </tr>
        </thead>
        <tbody>
          ${portfolio.closedTrades
        .map(
          (t) => `
            <tr>
              <td><b>${t.symbol}</b></td>
              <td><span class="badge ${t.action === 'BUY' ? 'badge-up' : 'badge-down'}">${t.action}</span></td>
              <td class="text-right mono">${t.qty}</td>
              <td class="text-right mono">₹${fmtINR(t.entry)}</td>
              <td class="text-right mono">₹${fmtINR(t.exitPrice)}</td>
              <td><span class="badge ${t.reason === 'Target Hit' ? 'badge-up' : t.reason === 'SL Hit' ? 'badge-down' : 'badge-muted'}">${t.reason}</span></td>
              <td class="text-right mono ${t.pnl >= 0 ? 'text-up' : 'text-down'}" style="font-weight:700;">${t.pnl >= 0 ? '+' : ''}₹${fmtINR(t.pnl)} (${t.pnlPct >= 0 ? '+' : ''}${t.pnlPct}%)</td>
              <td class="text-right mono text-muted">${t.closedAt}</td>
            </tr>`
        )
        .join('')}
        </tbody>
      </table>
    `;
  }
}

function renderProviders() {
  if (!state.providersInfo) return;
  const { activeProvider, telegramConfigured, providers, angelOneStatus } = state.providersInfo;
  const tgBadge = document.getElementById('telegram-status-badge');
  tgBadge.textContent = telegramConfigured ? 'Telegram: Env Configured' : 'Telegram: Optional (Phase 2)';
  tgBadge.className = `badge ${telegramConfigured ? 'badge-up' : 'badge-info'}`;

  const angelBadge = document.getElementById('angel-status-badge');
  const angelErr = document.getElementById('angel-error-box');
  if (angelBadge && angelOneStatus) {
    if (activeProvider === 'angelone' && angelOneStatus.connected) {
      angelBadge.textContent = `LIVE (${angelOneStatus.clientCode})`;
      angelBadge.className = 'badge badge-up';
    } else if (angelOneStatus.lastError) {
      angelBadge.textContent = 'Connection Error';
      angelBadge.className = 'badge badge-down';
    } else if (angelOneStatus.configured) {
      angelBadge.textContent = 'Keys Saved (Inactive)';
      angelBadge.className = 'badge badge-info';
    } else {
      angelBadge.textContent = 'Not Configured';
      angelBadge.className = 'badge badge-warn';
    }
    const clientInput = document.getElementById('angel-client-code');
    if (clientInput && !clientInput.value && angelOneStatus.clientCode) {
      clientInput.value = angelOneStatus.clientCode;
    }
    if (angelErr) {
      angelErr.classList.remove('ok');
      if (state.providersInfo?.serverless && !angelOneStatus.configured) {
        angelErr.textContent = 'Running on Vercel: set DATA_PROVIDER=angelone, ANGEL_API_KEY, ANGEL_CLIENT_CODE, ANGEL_MPIN, and ANGEL_TOTP_SECRET in Vercel Project Settings → Environment Variables, then Redeploy.';
        angelErr.classList.remove('hidden');
      } else if (state.providersInfo?.serverless && angelOneStatus.configured && !angelOneStatus.lastError) {
        angelErr.textContent = '✅ Angel One Environment Variables active on Vercel — live market data is already connected. No need to fill this form (click "Test & Connect" anytime to re-check login).';
        angelErr.classList.add('ok');
        angelErr.classList.remove('hidden');
      } else if (angelOneStatus.lastError) {
        angelErr.textContent = angelOneStatus.lastError;
        angelErr.classList.remove('hidden');
      } else {
        angelErr.classList.add('hidden');
      }
    }
  }

  document.getElementById('providers-grid').innerHTML = providers
    .map((p) => {
      const isActive = p.id === activeProvider;
      const isBuiltIn = p.id === 'yahoo' || p.id === 'mock' || p.id === 'delayed' || p.id === 'angelone';
      return `
        <div class="provider-card ${isActive ? 'active' : ''}">
          <div class="provider-head">
            <span class="provider-title">${p.name}</span>
            <span class="badge ${isActive ? 'badge-up' : p.configured ? 'badge-info' : 'badge-warn'}">
              ${isActive ? 'ACTIVE' : p.configured ? 'KEYS READY' : 'NEEDS .ENV'}
            </span>
          </div>
          <div class="provider-desc">${p.description}</div>
          <div class="provider-meta">
            <span>Mode: <b>${p.mode}</b></span>
            <span>·</span>
            <span>${p.cost}</span>
            <span>·</span>
            <span>${p.latency}</span>
          </div>
          ${p.missingEnv?.length
          ? `<div style="font-size:10.5px;color:#f59e0b;">Missing: <code>${p.missingEnv.join('</code> <code>')}</code></div>`
          : ''
        }
          <div class="provider-actions">
            ${isBuiltIn
          ? `<button class="btn btn-sm ${isActive ? 'btn-ghost' : 'btn-primary'}" data-switch-prov="${p.id}">${isActive ? 'Running' : p.id === 'angelone' ? 'Activate Live' : 'Switch Feed'}</button>`
          : `<button class="btn btn-sm btn-ghost" data-test-prov="${p.id}">Test Config</button>`
        }
          </div>
        </div>
      `;
    })
    .join('');

  document.querySelectorAll('[data-switch-prov]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-switch-prov');
      try {
        const res = await apiPost('/api/provider', { provider: id });
        if (res.ok === false) {
          toast(res.message || 'Could not switch provider.', 'warn');
          return;
        }
        state.providersInfo = await apiGet('/api/providers');
        renderProviders();
        toast(res.message || `Switched data feed to ${id.toUpperCase()}.`, 'up');
      } catch (err) {
        toast(err.message, 'down');
      }
    });
  });

  document.querySelectorAll('[data-test-prov]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-test-prov');
      try {
        const res = await apiPost('/api/provider', { provider: id, action: 'test' });
        toast(res.message, res.ok ? 'up' : 'warn');
      } catch (err) {
        toast(err.message, 'down');
      }
    });
  });
}

// Actions
async function openPaperTrade(payload) {
  try {
    await apiPost('/api/paper/trade', payload);
    toast(`Paper ${payload.action} opened: ${payload.symbol} (${payload.qty} qty)`, payload.action === 'SELL' ? 'down' : 'up');
  } catch (err) {
    toast(err.message, 'down');
  }
}

const TV_SYMBOL_MAP = {
  'NIFTY 50': 'NSE:NIFTY',
  'BANKNIFTY': 'NSE:BANKNIFTY',
  'FINNIFTY': 'NSE:CNXFINANCE',
  'SENSEX': 'BSE:SENSEX',
  'INDIA VIX': 'NSE:INDIAVIX',
};

function renderTradingViewWidget() {
  const wrap = document.getElementById('tv-chart-wrap');
  if (!wrap) return;
  const tvSym = TV_SYMBOL_MAP[state.selectedChartSymbol] || `NSE:${state.selectedChartSymbol}`;
  const iv = state.chartTimeframe === '1m' ? '1' : state.chartTimeframe === '5m' ? '5' : state.chartTimeframe === '15m' ? '15' : 'D';
  const cfg = {
    autosize: true,
    symbol: tvSym,
    interval: iv,
    timezone: 'Asia/Kolkata',
    theme: 'dark',
    style: '1',
    locale: 'en',
    hide_side_toolbar: false,
    allow_symbol_change: true,
    save_image: true,
    calendar: false,
    studies: ['STD;VWAP', 'STD;RSI'],
    support_host: 'https://www.tradingview.com',
  };
  wrap.innerHTML = '';
  const container = document.createElement('div');
  container.className = 'tradingview-widget-container';
  container.style.cssText = 'height:100%;width:100%;';
  const inner = document.createElement('div');
  inner.className = 'tradingview-widget-container__widget';
  inner.style.cssText = 'height:calc(100% - 20px);width:100%;';
  const script = document.createElement('script');
  script.type = 'text/javascript';
  script.async = true;
  script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
  script.textContent = JSON.stringify(cfg);
  container.appendChild(inner);
  container.appendChild(script);
  wrap.appendChild(container);
}

function drawMainChart() {
  if (state.activeTab !== 'overview') return;
  const localWrap = document.getElementById('intraday-chart');
  const tvWrap = document.getElementById('tv-chart-wrap');
  const ohlcStrip = document.getElementById('ohlc-strip');
  const indToggles = document.getElementById('local-ind-toggles');

  if (state.chartType === 'tradingview') {
    if (localWrap) localWrap.style.display = 'none';
    if (ohlcStrip) ohlcStrip.style.display = 'none';
    if (indToggles) indToggles.style.display = 'none';
    if (tvWrap) tvWrap.style.display = 'block';
    const tvKey = `${state.selectedChartSymbol}|${state.chartTimeframe}`;
    if (state.lastTvKey !== tvKey) {
      state.lastTvKey = tvKey;
      renderTradingViewWidget();
    }
    updateTvLivePricePill();
    return;
  }

  if (tvWrap) tvWrap.style.display = 'none';
  const tvPill = document.getElementById('tv-live-ltp-pill');
  if (tvPill) tvPill.style.display = 'none';
  if (localWrap) localWrap.style.display = 'block';
  if (ohlcStrip) ohlcStrip.style.display = 'flex';
  if (indToggles) indToggles.style.display = 'flex';
  if (!state.candles.length) return;
  const liveObj =
    state.payload?.snapshot?.indices?.find((i) => i.symbol === state.selectedChartSymbol) ||
    state.payload?.snapshot?.stocks?.find((s) => s.symbol === state.selectedChartSymbol) ||
    null;
  const liveTimeStr = new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
  renderIntradayChart(localWrap, state.candles, state.selectedChartSymbol, {
    chartType: state.chartType,
    tf: state.chartTimeframe,
    showVwap: state.showVwap,
    showEma: state.showEma,
    showPivots: state.showPivots,
    showVolume: state.showVolume,
    pivots: state.chartMeta?.pivots || null,
    ohlcEl: ohlcStrip,
    liveObj,
    liveTimeStr,
  });
}

function updateTvLivePricePill() {
  const tvWrap = document.getElementById('tv-chart-wrap');
  if (!tvWrap) return;
  let pill = document.getElementById('tv-live-ltp-pill');
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'tv-live-ltp-pill';
    pill.className = 'tv-live-pill';
    tvWrap.appendChild(pill);
  }
  const liveObj =
    state.payload?.snapshot?.indices?.find((i) => i.symbol === state.selectedChartSymbol) ||
    state.payload?.snapshot?.stocks?.find((s) => s.symbol === state.selectedChartSymbol) ||
    null;
  if (!liveObj || !liveObj.ltp) {
    pill.style.display = 'none';
    return;
  }
  const up = Number(liveObj.changePct || 0) >= 0;
  const timeStr = new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
  pill.style.display = 'inline-flex';
  pill.className = `tv-live-pill ${up ? 'up' : 'down'}`;
  pill.innerHTML = `<span class="chart-live-dot" style="background:${up ? '#10b981' : '#f43f5e'};box-shadow:0 0 8px ${up ? '#10b981' : '#f43f5e'};"></span><span class="chart-live-label">ANGEL LIVE</span><b class="mono" style="font-size:13px;color:#fff;">₹${fmtINR(liveObj.ltp, 2)}</b><span class="mono" style="color:${up ? '#34d399' : '#fb7185'};font-size:11px;">${up ? '+' : ''}${Number(liveObj.changePct || 0).toFixed(2)}%</span><span class="chart-live-time mono">${timeStr}</span>`;
}

async function fetchCandles() {
  try {
    const reqSym = state.selectedChartSymbol;
    const reqTf = state.chartTimeframe;
    const data = await apiGet(
      `/api/candles?symbol=${encodeURIComponent(reqSym)}&tf=${encodeURIComponent(reqTf)}`
    );
    // Ignore late responses if user switched symbol/timeframe mid-flight
    if (reqSym !== state.selectedChartSymbol || reqTf !== state.chartTimeframe) return;
    const incoming = Array.isArray(data.candles) ? data.candles : [];
    const looksLikeSecondsTick =
      incoming.length > 0 && /^\d{2}:\d{2}:\d{2}$/.test(String(incoming[0]?.time || ''));
    // Guard: never overwrite clean intraday candles with empty or 3-second tick fallback arrays
    if (incoming.length > 0 && !looksLikeSecondsTick) {
      state.candles = incoming;
      state.chartMeta = data;
    } else if (!state.candles.length && incoming.length > 0) {
      state.candles = incoming;
      state.chartMeta = data;
    } else if (state.candles.length && !incoming.length) {
      // keep existing clean chart and let live tip continue ticking smoothly
    }

    const srcBadge = document.getElementById('chart-source-badge');
    if (srcBadge) {
      if (data.source === 'angelone') {
        srcBadge.textContent = 'ANGEL ONE LIVE';
        srcBadge.className = 'badge badge-up';
      } else if (data.source === 'yahoo') {
        srcBadge.textContent = 'REAL NSE/BSE OHLC';
        srcBadge.className = 'badge badge-up';
      } else {
        srcBadge.textContent = 'DEMO CANDLES';
        srcBadge.className = 'badge badge-warn';
      }
    }
    const sessBadge = document.getElementById('market-session-badge');
    if (sessBadge && data.marketStatus) {
      sessBadge.textContent = data.marketStatus.label;
      sessBadge.className = `badge ${data.marketStatus.isOpen ? 'badge-up' : data.marketStatus.state === 'PRE_OPEN' ? 'badge-warn' : 'badge-muted'}`;
    }

    drawMainChart();
  } catch {
    // ignore transient errors
  }
}

async function fetchOptionChain() {
  try {
    state.optionChain = await apiGet(`/api/option-chain?symbol=${encodeURIComponent(state.selectedFnoSymbol)}`);
    if (state.activeTab === 'fno') renderFnoView();
  } catch {
    // ignore transient errors
  }
}

function selectChartSymbol(sym) {
  state.selectedChartSymbol = sym;
  const sel = document.getElementById('chart-symbol-select');
  if (sel) sel.value = sym;
  document.querySelectorAll('#quick-chart-syms .qsym').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-qsym') === sym);
  });
  fetchCandles();
}

function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll('.nav-tab').forEach((b) => {
    const active = b.getAttribute('data-tab') === tabId;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabId}`);
  });
  if (tabId === 'overview') {
    fetchCandles();
  } else if (tabId === 'fno') {
    fetchOptionChain();
  } else if (tabId === 'strategy') {
    runStrategyBacktest();
  } else if (tabId === 'ipo') {
    renderIpos();
  } else if (tabId === 'paper') {
    renderProviders();
  }
}

// Wire Events
async function runStrategyBacktest() {
  const sym = document.getElementById('strat-symbol')?.value || 'NIFTY 50';
  const days = document.getElementById('strat-days')?.value || '15';
  const capital = document.getElementById('strat-capital')?.value || '100000';
  const risk = document.getElementById('strat-risk')?.value || '1';
  const rr = document.getElementById('strat-rr')?.value || '2';

  const liveEl = document.getElementById('strat-live-card');
  const kpiEl = document.getElementById('strat-kpis');
  const tableEl = document.getElementById('strat-trades-table');
  const btn = document.getElementById('btn-run-backtest');
  if (btn) { btn.disabled = true; btn.textContent = 'Running…'; }
  if (liveEl) liveEl.innerHTML = `<div class="empty-state">Running ORB+VWAP+EMA+RSI backtest on ${sym} (${days} days real 5m candles)…</div>`;

  try {
    const r = await apiGet(`/api/strategy?symbol=${encodeURIComponent(sym)}&days=${days}&capital=${capital}&risk=${risk}&rr=${rr}`);
    if (!r.ok || !r.metrics) {
      if (liveEl) liveEl.innerHTML = `<div class="empty-state">${r.error || 'Not enough candles yet.'}</div>`;
      return;
    }
    const ls = r.liveSetup;
    const m = r.metrics;
    const sigCls = ls?.bias === 'LONG' ? 'text-up' : ls?.bias === 'SHORT' ? 'text-down' : 'text-warn';

    if (liveEl && ls) {
      liveEl.innerHTML = `
        <div class="hero-top">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <div class="hero-verdict ${sigCls}">${ls.signal}</div>
            <span class="badge badge-info">${r.symbol} · ${r.source.toUpperCase()}</span>
            <span class="badge badge-muted">Long ${ls.longScore} · Short ${ls.shortScore}</span>
            <span class="text-muted mono" style="font-size:11px;">${ls.date} ${ls.lastTime} IST</span>
          </div>
          <span class="pill-muted mono">OR High ₹${fmtINR(ls.orHigh)} · OR Low ₹${fmtINR(ls.orLow)}</span>
        </div>
        <div class="hero-mid">
          <div class="hero-stat"><div class="level-label">Entry / LTP</div><div class="level-val">₹${fmtINR(ls.entry)}</div></div>
          <div class="hero-stat"><div class="level-label">Stop Loss</div><div class="level-val text-down">₹${fmtINR(ls.stopLoss)}</div></div>
          <div class="hero-stat"><div class="level-label">Target 1 (1:1.5)</div><div class="level-val text-up">₹${fmtINR(ls.target1)}</div></div>
          <div class="hero-stat"><div class="level-label">Target 2 (1:${r.params.rrTarget})</div><div class="level-val text-up">₹${fmtINR(ls.target2)}</div></div>
          <div class="hero-stat"><div class="level-label">VWAP / EMA9 / 20</div><div class="level-val" style="font-size:11.5px;">₹${fmtINR(ls.vwap, 0)} / ${fmtINR(ls.ema9, 0)} / ${fmtINR(ls.ema20, 0)}</div></div>
          <div class="hero-stat"><div class="level-label">RSI(14) · Qty</div><div class="level-val">${ls.rsi} <span class="text-muted" style="font-size:11px;">· ${ls.suggestedQty} eq</span></div></div>
        </div>
        <div class="hero-checks">
          ${ls.checklist
            .map(
              (c) => `<div class="hero-chk-pill"><span class="fo-dot ${c.status === 'LONG' || c.status === 'PASS' ? 'CALL' : c.status === 'SHORT' ? 'PUT' : 'WAIT'}"></span><b>${c.rule}:</b> <span class="text-muted">${c.detail}</span></div>`
            )
            .join('')}
        </div>
      `;
    }

    if (kpiEl) {
      kpiEl.innerHTML = `
        <div class="kpi-card">
          <div class="kpi-label">Net P&amp;L (After Costs)</div>
          <div class="kpi-value ${m.netPnl >= 0 ? 'text-up' : 'text-down'}">${m.netPnl >= 0 ? '+' : ''}₹${fmtINR(m.netPnl, 0)}</div>
          <div class="kpi-sub">Return: ${m.returnPct >= 0 ? '+' : ''}${m.returnPct}% over ${r.daysAnalyzed} trading days</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Win Rate</div>
          <div class="kpi-value ${m.winRate >= 42 ? 'text-up' : 'text-warn'}">${m.winRate}%</div>
          <div class="kpi-sub">${m.wins} Wins / ${m.losses} Losses (${m.totalTrades} trades)</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Profit Factor</div>
          <div class="kpi-value ${m.profitFactor >= 1.3 ? 'text-up' : m.profitFactor >= 1 ? 'text-warn' : 'text-down'}">${m.profitFactor}</div>
          <div class="kpi-sub">Target ≥ 1.30 before real trading</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Max Drawdown</div>
          <div class="kpi-value ${m.maxDrawdownPct <= 8 ? 'text-up' : 'text-down'}">${m.maxDrawdownPct}%</div>
          <div class="kpi-sub">Peak-to-trough: ₹${fmtINR(m.maxDrawdownAmt, 0)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Avg Win / Avg Loss</div>
          <div class="kpi-value" style="font-size:16px;"><span class="text-up">₹${fmtINR(m.avgWin, 0)}</span> / <span class="text-down">₹${fmtINR(m.avgLoss, 0)}</span></div>
          <div class="kpi-sub">${r.barsAnalyzed} OHLC candles analyzed</div>
        </div>
      `;
    }

    const rBadge = document.getElementById('strat-readiness-badge');
    if (rBadge) {
      rBadge.textContent = m.readiness;
      rBadge.className = `badge ${m.readiness.startsWith('BACKTEST PASSED') ? 'badge-up' : m.readiness.startsWith('MIXED') ? 'badge-warn' : 'badge-down'}`;
    }
    const rChecks = document.getElementById('strat-ready-checks');
    if (rChecks) {
      rChecks.innerHTML = m.readyChecks
        .map(
          (c) => `<div class="hero-chk-pill"><span class="fo-dot ${c.passed ? 'CALL' : 'PUT'}"></span><b>${c.label}:</b> <span class="mono">${c.value}</span></div>`
        )
        .join('');
    }

    const meta = document.getElementById('strat-log-meta');
    if (meta) {
      meta.textContent = `${r.symbol} · ${r.daysAnalyzed} trading days · ${r.barsAnalyzed} real candles · Includes 0.04% brokerage + STT + slippage estimate`;
    }

    if (tableEl) {
      tableEl.innerHTML = !r.trades.length
        ? '<div class="empty-state">No trades triggered in this window under strict 4/4 confluence rules. Try 15 or 25 days.</div>'
        : `
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Time</th>
                <th>Side</th>
                <th class="text-right">Entry</th>
                <th class="text-right">SL</th>
                <th class="text-right">Target</th>
                <th class="text-right">Exit</th>
                <th>Result</th>
                <th class="text-right">Pts</th>
                <th class="text-right">Net P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              ${r.trades
                .map(
                  (t) => `
                <tr>
                  <td class="mono">${t.date}</td>
                  <td class="mono text-secondary">${t.entryTime} → ${t.exitTime}</td>
                  <td><span class="badge ${t.side === 'LONG' ? 'badge-up' : 'badge-down'}">${t.side}</span></td>
                  <td class="text-right mono">₹${fmtINR(t.entry)}</td>
                  <td class="text-right mono text-down">₹${fmtINR(t.sl)}</td>
                  <td class="text-right mono text-up">₹${fmtINR(t.target)}</td>
                  <td class="text-right mono">₹${fmtINR(t.exitPrice)}</td>
                  <td><span class="badge ${t.result === 'Target Hit' ? 'badge-up' : t.result === 'SL Hit' ? 'badge-down' : 'badge-muted'}">${t.result}</span></td>
                  <td class="text-right mono ${t.points >= 0 ? 'text-up' : 'text-down'}">${t.points >= 0 ? '+' : ''}${t.points}</td>
                  <td class="text-right mono ${t.pnl >= 0 ? 'text-up' : 'text-down'}" style="font-weight:700;">${t.pnl >= 0 ? '+' : ''}₹${fmtINR(t.pnl, 0)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>`;
    }
  } catch (err) {
    if (liveEl) liveEl.innerHTML = `<div class="empty-state">Error running backtest: ${err.message}</div>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Run Backtest'; }
  }
}

function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  document.getElementById('chart-symbol-select').addEventListener('change', (e) => {
    selectChartSymbol(e.target.value);
  });

  document.querySelectorAll('#quick-chart-syms .qsym').forEach((btn) => {
    btn.addEventListener('click', () => selectChartSymbol(btn.getAttribute('data-qsym')));
  });

  document.querySelectorAll('#tf-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#tf-group .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.chartTimeframe = btn.getAttribute('data-tf');
      fetchCandles();
    });
  });

  document.querySelectorAll('#chart-type-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#chart-type-group .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.chartType = btn.getAttribute('data-ctype');
      drawMainChart();
    });
  });

  const bindToggle = (id, key) => {
    document.getElementById(id).addEventListener('click', (e) => {
      state[key] = !state[key];
      e.currentTarget.classList.toggle('active', state[key]);
      drawMainChart();
    });
  };
  bindToggle('tog-vwap', 'showVwap');
  bindToggle('tog-ema', 'showEma');
  bindToggle('tog-pivots', 'showPivots');
  bindToggle('tog-vol', 'showVolume');

  document.getElementById('fno-symbol-select').addEventListener('change', (e) => {
    state.selectedFnoSymbol = e.target.value;
    fetchOptionChain();
  });

  document.getElementById('btn-toggle-sim').addEventListener('click', async () => {
    const running = !state.payload?.simRunning;
    await apiPost('/api/sim', { running });
  });

  document.getElementById('speed-select').addEventListener('change', async (e) => {
    await apiPost('/api/sim', { intervalMs: Number(e.target.value) });
    toast(`Live tick interval updated to ${Number(e.target.value) / 1000}s.`, 'info');
  });

  document.getElementById('btn-apply-risk')?.addEventListener('click', async () => {
    const capital = Number(document.getElementById('risk-capital').value);
    const riskPerTradePct = Number(document.getElementById('risk-pct').value);
    await apiPost('/api/paper/settings', { capital, riskPerTradePct });
    toast(`Risk settings saved: ₹${fmtINR(capital, 0)} · ${riskPerTradePct}% / trade.`, 'up');
  });

  document.getElementById('btn-reset-paper').addEventListener('click', async () => {
    await apiPost('/api/paper/settings', { reset: true });
    toast('Paper trading account reset.', 'warn');
  });

  document.getElementById('conn-pill').style.cursor = 'pointer';
  document.getElementById('conn-pill').addEventListener('click', () => switchTab('paper'));

  document.getElementById('angelone-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-connect-angel');
    const errBox = document.getElementById('angel-error-box');
    errBox.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Connecting to Angel One...';
    try {
      if (state.providersInfo?.serverless) {
        const testRes = await apiPost('/api/provider', { provider: 'angelone', action: 'test' });
        toast(testRes.message || 'Checked Vercel Angel One configuration.', testRes.ok ? 'up' : 'warn');
        state.providersInfo = await apiGet('/api/providers');
        renderProviders();
        return;
      }
      const res = await apiPost('/api/angelone/config', {
        apiKey: document.getElementById('angel-api-key').value.trim(),
        clientCode: document.getElementById('angel-client-code').value.trim(),
        mpin: document.getElementById('angel-mpin').value.trim(),
        totpSecret: document.getElementById('angel-totp').value.trim(),
      });
      toast(res.message || 'Angel One Live Feed connected!', 'up');
      document.getElementById('angel-api-key').value = '';
      document.getElementById('angel-mpin').value = '';
      document.getElementById('angel-totp').value = '';
      state.providersInfo = await apiGet('/api/providers');
      renderProviders();
    } catch (err) {
      errBox.textContent = err.message || 'Failed to connect to Angel One SmartAPI.';
      errBox.classList.remove('hidden');
      toast(err.message, 'down');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test & Connect Angel One Live';
    }
  });

  document.getElementById('btn-switch-mock').addEventListener('click', async () => {
    await apiPost('/api/provider', { provider: 'mock' });
    state.providersInfo = await apiGet('/api/providers');
    renderProviders();
    toast('Switched back to Mock Live feed.', 'info');
  });

  document.getElementById('chk-sound-alert')?.addEventListener('change', (e) => {
    state.soundEnabled = e.target.checked;
  });

  document.getElementById('btn-enable-notifs')?.addEventListener('click', async () => {
    if (typeof Notification === 'undefined') {
      toast('Desktop popups require HTTPS or localhost — in-app toast & sound chime are active!', 'warn');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      document.getElementById('btn-enable-notifs').textContent = 'Alerts Enabled';
      toast('Browser desktop notifications enabled for Call/Put triggers!', 'up');
    } else {
      toast('Notifications blocked by browser; in-app toast & sound alerts still work.', 'warn');
    }
  });

  document.getElementById('btn-test-fo-alert')?.addEventListener('click', async () => {
    try {
      await apiPost('/api/fo-alerts/test', {});
    } catch (err) {
      toast(err.message, 'down');
    }
  });

  document.getElementById('btn-send-nifty-tg')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-send-nifty-tg');
    if (btn) btn.disabled = true;
    try {
      const res = await apiPost('/api/fo-alerts/nifty-now', {});
      toast(
        res.ok
          ? `NIFTY F&O (${res.analysis?.verdictLabel}) sent to Telegram!`
          : 'Generated NIFTY report, check Telegram token/chat ID.',
        res.ok ? 'up' : 'warn'
      );
    } catch (err) {
      toast(err.message, 'down');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.querySelectorAll('#signal-segment-filters .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#signal-segment-filters .pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.signalSegment = btn.getAttribute('data-segment');
      if (state.payload) renderSignalsView(state.payload);
    });
  });

  document.querySelectorAll('#signal-action-filters .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#signal-action-filters .pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.signalAction = btn.getAttribute('data-action');
      if (state.payload) renderSignalsView(state.payload);
    });
  });

  document.querySelectorAll('#ipo-board-filters .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#ipo-board-filters .pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.ipoBoard = btn.getAttribute('data-board');
      renderIpos();
    });
  });

  document.getElementById('btn-refresh-ipo').addEventListener('click', async () => {
    toast('Refreshing live Mainboard & SME IPO data...', 'info');
    try {
      state.ipoData = await apiGet('/api/ipos?refresh=1');
      renderIpos();
      toast('Live IPO data updated!', 'up');
    } catch (err) {
      toast(err.message, 'down');
    }
  });

  document.getElementById('btn-jump-fno')?.addEventListener('click', () => switchTab('fno'));
  document.getElementById('btn-run-backtest')?.addEventListener('click', runStrategyBacktest);

  document.querySelectorAll('#ipo-status-filters .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#ipo-status-filters .pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.ipoStatus = btn.getAttribute('data-status');
      renderIpos();
    });
  });

  document.getElementById('btn-close-modal').addEventListener('click', () => {
    document.getElementById('ipo-modal').classList.add('hidden');
  });
  document.getElementById('ipo-modal').addEventListener('click', (e) => {
    if (e.target.id === 'ipo-modal') e.target.classList.add('hidden');
  });

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.activeTab === 'overview' && state.candles.length) {
        drawMainChart();
      } else if (state.activeTab === 'fno' && state.optionChain) {
        renderOIDistributionChart(document.getElementById('oi-chart'), state.optionChain);
      }
    }, 120);
  });
}

function handleTick(payload) {
  state.payload = payload;
  populateSelectors(payload.snapshot);
  renderTopbar(payload);

  // Instant zero-delay live candlestick tip + exact IST candle-bucket rollover from 3s ticks!
  if (state.activeTab === 'overview' && state.candles.length) {
    const liveObj =
      payload.snapshot.indices.find((i) => i.symbol === state.selectedChartSymbol) ||
      payload.snapshot.stocks.find((s) => s.symbol === state.selectedChartSymbol);
    if (liveObj && liveObj.ltp > 0) {
      let last = state.candles[state.candles.length - 1];
      const tfMsMap = { '1m': 60_000, '5m': 300_000, '15m': 900_000 };
      const stepMs = tfMsMap[state.chartTimeframe];
      if (stepMs && last.t && payload.marketStatus?.isOpen) {
        const nowMs = Date.now();
        const bucketMs = Math.floor(nowMs / stepMs) * stepMs;
        if (bucketMs > last.t && bucketMs - last.t <= stepMs * 3) {
          const tsLabel = new Date(bucketMs).toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
            timeZone: 'Asia/Kolkata',
          });
          last = {
            t: bucketMs,
            time: tsLabel,
            open: last.close,
            high: Math.max(last.close, liveObj.ltp),
            low: Math.min(last.close, liveObj.ltp),
            close: liveObj.ltp,
            price: liveObj.ltp,
            vwap: last.vwap || liveObj.ltp,
            ema9: last.ema9 || liveObj.ltp,
            ema20: last.ema20 || liveObj.ltp,
            volume: 0,
          };
          state.candles.push(last);
        }
      }
      last.close = liveObj.ltp;
      last.price = liveObj.ltp;
      if (liveObj.ltp > last.high) last.high = liveObj.ltp;
      if (liveObj.ltp < last.low) last.low = liveObj.ltp;
    }
  }

  renderOverview(payload);
  renderPicksView(payload);
  renderFoAlerts(payload);
  renderSignalsView(payload);
  renderPaperView(payload);

  // Throttle heavy historical REST fetches so live WS ticks stay silky smooth
  const now = Date.now();
  if (state.activeTab === 'overview') {
    const gap = payload.wsConnected ? 15_000 : state.chartTimeframe === '1m' ? 10_000 : state.chartTimeframe === '15m' ? 25_000 : 12_000;
    if (!state.lastCandleFetchAt || now - state.lastCandleFetchAt >= gap) {
      state.lastCandleFetchAt = now;
      fetchCandles();
    }
  } else if (state.activeTab === 'fno') {
    if (!state.lastOcFetchAt || now - state.lastOcFetchAt >= 5_000) {
      state.lastOcFetchAt = now;
      fetchOptionChain();
    }
  }
}

function startPolling() {
  if (state.pollTimer) return;
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  const pollLoop = async () => {
    try {
      const snap = await apiGet('/api/snapshot');
      handleTick(snap);
    } catch {
      // ignore transient error
    }
    const isLive = Boolean(state.payload?.marketStatus?.isOpen);
    state.pollTimer = setTimeout(pollLoop, isLive ? 3000 : 25000);
  };
  state.pollTimer = setTimeout(pollLoop, 3000);
}

function connectStream() {
  if (state.payload?.serverless) {
    startPolling();
    return;
  }
  if (state.eventSource) state.eventSource.close();
  const es = new EventSource('/api/stream');
  state.eventSource = es;

  es.onmessage = (e) => {
    try {
      const payload = JSON.parse(e.data);
      if (payload.serverless) {
        handleTick(payload);
        startPolling();
        return;
      }
      handleTick(payload);
    } catch {
      // ignore malformed frames
    }
  };

  es.onerror = () => {
    const pill = document.getElementById('conn-pill');
    const label = document.getElementById('provider-label');
    if (pill && label) {
      pill.className = 'status-pill offline';
      label.textContent = 'RECONNECTING';
    }
    startPolling();
  };
}

async function init() {
  bindEvents();
  try {
    const [ipoRes, provRes, snapRes] = await Promise.all([
      apiGet('/api/ipos'),
      apiGet('/api/providers'),
      apiGet('/api/snapshot'),
    ]);
    state.ipoData = ipoRes || { mainboard: [], sme: [], comingSoon: [] };
    state.providersInfo = provRes;
    handleTick(snapRes);
    renderIpos();
    renderProviders();
    await fetchCandles();
    await fetchOptionChain();
  } catch (err) {
    toast(`Failed to load dashboard: ${err.message}`, 'down');
  }
  connectStream();
}

init();

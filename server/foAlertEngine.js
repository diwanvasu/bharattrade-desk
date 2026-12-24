import crypto from 'node:crypto';
import { OPTION_CHAIN_SYMBOLS } from './marketUniverse.js';
import { getIndianMarketStatus } from './marketClock.js';

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function nowIST() {
  return new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Multi-factor F&O Call (CE) / Put (PE) / Wait analyzer.
 * Detects state transitions and triggers in-app + browser + optional Telegram alerts.
 */
export class FOAlertEngine {
  constructor() {
    this.lastVerdicts = new Map(); // underlying -> 'BUY_CE' | 'BUY_PE' | 'WAIT'
    this.lastNotifyAt = new Map(); // underlying -> epoch ms (cooldown to avoid spam)
    this.history = []; // recent CE/PE alert events
    this.cooldownMs = 15 * 60 * 1000; // 15 min per symbol cooldown unless direction flips
    this.hasBaseline = false; // prevents startup burst alerts
  }

  isTelegramWindowOpen(now = new Date()) {
    const mkt = getIndianMarketStatus(now);
    if (!mkt.isOpen) return false;
    const parts = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const totalMin = Number(map.hour || 0) * 60 + Number(map.minute || 0);
    // Active F&O alert window: 09:20–15:15 IST Mon–Fri (no opening/closing noise)
    return totalMin >= 9 * 60 + 20 && totalMin <= 15 * 60 + 15;
  }

  async sendTelegram(text, force = false) {
    // Telegram alerts disabled by default — dashboard-only mode unless ENABLE_TELEGRAM=true
    if (process.env.ENABLE_TELEGRAM !== 'true') {
      return false;
    }
    if (!force && process.env.VERCEL && process.env.ENABLE_VERCEL_TELEGRAM !== 'true') {
      return false;
    }
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
    if (!token || !chatId) return false;
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  analyzeSymbol(cfg, engine, riskAmount = 7500) {
    const chain = engine.getOptionChain(cfg.key);
    const spotObj = engine.indices.get(cfg.spotSymbol) || engine.stocks.get(cfg.spotSymbol);
    if (!chain || !spotObj || !spotObj.ltp) return null;

    const spot = spotObj.ltp;
    const vwap = spotObj.vwap || spot;
    const ema9 = spotObj.ema9 || spot;
    const ema20 = spotObj.ema20 || spot;
    const rsi = spotObj.rsi ?? 50;
    const pcr = chain.pcr ?? 1.0;
    const buildup = spotObj.buildup || 'Long Buildup';
    const support = chain.supportStrike || spot;
    const resistance = chain.resistanceStrike || spot;

    let bullPts = 0;
    let bearPts = 0;
    const checks = [];

    // 1. VWAP check (20 pts)
    if (spot > vwap * 1.0005) {
      bullPts += 20;
      checks.push({ label: 'VWAP Trend', status: 'CALL', detail: `Spot ₹${spot} > VWAP ₹${vwap}` });
    } else if (spot < vwap * 0.9995) {
      bearPts += 20;
      checks.push({ label: 'VWAP Trend', status: 'PUT', detail: `Spot ₹${spot} < VWAP ₹${vwap}` });
    } else {
      checks.push({ label: 'VWAP Trend', status: 'WAIT', detail: `Near VWAP ₹${vwap}` });
    }

    // 2. EMA9 vs EMA20 (18 pts)
    if (ema9 > ema20) {
      bullPts += 18;
      checks.push({ label: 'EMA 9 / 20', status: 'CALL', detail: `Bullish crossover (${ema9} > ${ema20})` });
    } else if (ema9 < ema20) {
      bearPts += 18;
      checks.push({ label: 'EMA 9 / 20', status: 'PUT', detail: `Bearish crossover (${ema9} < ${ema20})` });
    } else {
      checks.push({ label: 'EMA 9 / 20', status: 'WAIT', detail: 'Flat EMAs' });
    }

    // 3. RSI Momentum (16 pts — avoids overbought/oversold traps)
    if (rsi >= 54 && rsi <= 72) {
      bullPts += 16;
      checks.push({ label: 'RSI (14)', status: 'CALL', detail: `${rsi} (Bullish momentum)` });
    } else if (rsi <= 46 && rsi >= 28) {
      bearPts += 16;
      checks.push({ label: 'RSI (14)', status: 'PUT', detail: `${rsi} (Bearish momentum)` });
    } else if (rsi > 72) {
      bearPts += 6;
      checks.push({ label: 'RSI (14)', status: 'WAIT', detail: `${rsi} (Overbought — avoid chasing CE)` });
    } else if (rsi < 28) {
      bullPts += 6;
      checks.push({ label: 'RSI (14)', status: 'WAIT', detail: `${rsi} (Oversold — avoid chasing PE)` });
    } else {
      checks.push({ label: 'RSI (14)', status: 'WAIT', detail: `${rsi} (Sideways zone 46–54)` });
    }

    // 4. Option Chain PCR (20 pts)
    if (pcr >= 1.12) {
      bullPts += 20;
      checks.push({ label: 'Option PCR', status: 'CALL', detail: `${pcr} (Put writers dominant)` });
    } else if (pcr > 0 && pcr <= 0.88) {
      bearPts += 20;
      checks.push({ label: 'Option PCR', status: 'PUT', detail: `${pcr} (Call writers dominant)` });
    } else {
      checks.push({ label: 'Option PCR', status: 'WAIT', detail: `${pcr} (Neutral range 0.89–1.11)` });
    }

    // 5. Futures OI Buildup (16 pts)
    if (buildup === 'Long Buildup') {
      bullPts += 16;
      checks.push({ label: 'Futures OI', status: 'CALL', detail: `Long Buildup (+${spotObj.futOIChangePct || 0}% OI)` });
    } else if (buildup === 'Short Covering') {
      bullPts += 11;
      checks.push({ label: 'Futures OI', status: 'CALL', detail: `Short Covering (${spotObj.futOIChangePct || 0}% OI)` });
    } else if (buildup === 'Short Buildup') {
      bearPts += 16;
      checks.push({ label: 'Futures OI', status: 'PUT', detail: `Short Buildup (+${spotObj.futOIChangePct || 0}% OI)` });
    } else {
      bearPts += 11;
      checks.push({ label: 'Futures OI', status: 'PUT', detail: `Long Unwinding (${spotObj.futOIChangePct || 0}% OI)` });
    }

    // 6. OI Wall Room Check (10 pts)
    const distToResPct = ((resistance - spot) / spot) * 100;
    const distToSupPct = ((spot - support) / spot) * 100;
    if (distToResPct >= 0.35 && bullPts >= bearPts) {
      bullPts += 10;
      checks.push({ label: 'OI Wall Room', status: 'CALL', detail: `Room to Resistance ${resistance} (+${round(distToResPct, 2)}%)` });
    } else if (distToSupPct >= 0.35 && bearPts > bullPts) {
      bearPts += 10;
      checks.push({ label: 'OI Wall Room', status: 'PUT', detail: `Room to Support ${support} (-${round(distToSupPct, 2)}%)` });
    } else {
      checks.push({ label: 'OI Wall Room', status: 'WAIT', detail: `Tight range: Sup ${support} / Res ${resistance}` });
    }

    const totalBull = Math.min(100, bullPts);
    const totalBear = Math.min(100, bearPts);
    const edge = Math.abs(totalBull - totalBear);

    let verdict = 'WAIT';
    let label = 'WAIT / NO TRADE';
    let optionType = totalBull >= totalBear ? 'CE' : 'PE';
    let score = Math.max(totalBull, totalBear);

    if (totalBull >= 62 && totalBull - totalBear >= 18) {
      verdict = 'BUY_CE';
      label = 'BUY CALL (CE)';
      optionType = 'CE';
      score = totalBull;
    } else if (totalBear >= 62 && totalBear - totalBull >= 18) {
      verdict = 'BUY_PE';
      label = 'BUY PUT (PE)';
      optionType = 'PE';
      score = totalBear;
    }

    const atmRow = chain.rows.find((r) => r.isATM) || chain.rows[Math.floor(chain.rows.length / 2)];
    if (!atmRow) return null;

    const strike = atmRow.strike;
    const optLtp = optionType === 'CE' ? atmRow.ce.ltp : atmRow.pe.ltp;
    const entry = optLtp > 0 ? round(optLtp) : 100;
    const stopLoss = round(Math.max(1, entry * 0.78));
    const target1 = round(entry * 1.28);
    const target2 = round(entry * 1.55);
    const riskPerShare = Math.max(0.5, entry - stopLoss);
    const riskPerLot = round(riskPerShare * chain.lotSize, 0);
    const suggestedLots = Math.max(1, Math.floor(riskAmount / Math.max(1, riskPerLot)));

    return {
      key: cfg.key,
      label: cfg.label,
      expiry: chain.expiry,
      spot,
      spotChangePct: spotObj.changePct,
      futPrice: spotObj.futPrice,
      pcr,
      support,
      resistance,
      maxPain: chain.maxPain,
      verdict,
      verdictLabel: label,
      optionType,
      strike,
      contract: `${cfg.key} ${strike} ${optionType}`,
      entry,
      stopLoss,
      target1,
      target2,
      riskReward: '1:1.3 / 1:2.5',
      lotSize: chain.lotSize,
      suggestedLots,
      suggestedQty: suggestedLots * chain.lotSize,
      riskPerLot,
      score,
      bullScore: totalBull,
      bearScore: totalBear,
      edge,
      strength: score >= 78 ? 'STRONG' : score >= 62 ? 'MODERATE' : 'WEAK',
      checks,
      updatedAt: nowIST(),
    };
  }

  evaluate(engine, signalEngine) {
    const riskAmt = signalEngine?.getPortfolioState?.().riskPerTradeAmount || 7500;
    const calls = [];
    const newAlerts = [];
    const nowMs = Date.now();

    const alertWindowOpen = this.isTelegramWindowOpen();

    for (const cfg of OPTION_CHAIN_SYMBOLS) {
      const analysis = this.analyzeSymbol(cfg, engine, riskAmt);
      if (!analysis) continue;
      calls.push(analysis);

      const prevVerdict = this.lastVerdicts.get(cfg.key);
      const lastTime = this.lastNotifyAt.get(cfg.key) || 0;
      const isActionable = analysis.verdict === 'BUY_CE' || analysis.verdict === 'BUY_PE';
      const directionChanged = prevVerdict && prevVerdict !== analysis.verdict;
      const cooldownPassed = nowMs - lastTime >= this.cooldownMs;

      // Only send auto Call/Put notifications DURING live NSE hours (09:20–15:15 IST) & after initial baseline
      if (this.hasBaseline && alertWindowOpen && isActionable && (directionChanged || (prevVerdict === 'WAIT' && cooldownPassed))) {
        const alertObj = {
          id: `fo-${crypto.randomUUID().slice(0, 8)}`,
          time: nowIST(),
          key: cfg.key,
          verdict: analysis.verdict,
          verdictLabel: analysis.verdictLabel,
          contract: analysis.contract,
          score: analysis.score,
          strength: analysis.strength,
          entry: analysis.entry,
          stopLoss: analysis.stopLoss,
          target1: analysis.target1,
          target2: analysis.target2,
          spot: analysis.spot,
          pcr: analysis.pcr,
          message: `${analysis.verdictLabel}: ${analysis.contract} @ ₹${analysis.entry} | SL ₹${analysis.stopLoss} | T1 ₹${analysis.target1} | Score ${analysis.score}/100`,
        };
        this.history.unshift(alertObj);
        if (this.history.length > 30) this.history.pop();
        newAlerts.push(alertObj);
        this.lastNotifyAt.set(cfg.key, nowMs);

        if (signalEngine?._pushAlert) {
          signalEngine._pushAlert(
            analysis.verdict === 'BUY_CE' ? 'BUY' : 'SELL',
            `F&O Alert: ${analysis.verdictLabel} (${analysis.key})`,
            `${analysis.contract} @ ₹${analysis.entry} | SL ₹${analysis.stopLoss} | T1 ₹${analysis.target1} | PCR ${analysis.pcr} | Score ${analysis.score}%`
          );
        }

        // Fire-and-forget Telegram alert if configured (rich Futures + Options breakdown!)
        const basis = analysis.futPrice ? round(analysis.futPrice - analysis.spot, 2) : 0;
        const futObj = engine.indices?.get(cfg.spotSymbol) || engine.stocks?.get(cfg.spotSymbol);
        const buildup = futObj?.buildup || 'N/A';
        const oiChg = futObj?.futOIChangePct ?? 0;
        const checkLines = analysis.checks
          .map((ck) => `• ${escHtml(ck.label)}: <b>${escHtml(ck.status)}</b> (${escHtml(ck.detail)})`)
          .join('\n');
        const tgText =
          `<b>${analysis.verdict === 'BUY_CE' ? '🟢' : '🔴'} ${analysis.key} — ${analysis.verdictLabel}</b>\n` +
          `━━━━━━━━━━━━━━━\n` +
          `Spot: <b>₹${analysis.spot}</b> (${analysis.spotChangePct >= 0 ? '+' : ''}${analysis.spotChangePct}%)\n` +
          `Future: <b>₹${analysis.futPrice || analysis.spot}</b> (Basis ${basis >= 0 ? '+' : ''}${basis})\n` +
          `Futures OI: <b>${buildup}</b> (${oiChg >= 0 ? '+' : ''}${oiChg}%)\n` +
          `PCR: <b>${analysis.pcr}</b> | Max Pain: <b>${analysis.maxPain}</b>\n` +
          `Sup: <b>${analysis.support}</b> | Res: <b>${analysis.resistance}</b>\n` +
          `━━━━━━━━━━━━━━━\n` +
          `Contract: <b>${analysis.contract}</b> (${analysis.expiry})\n` +
          `Entry: <b>₹${analysis.entry}</b>\n` +
          `Stop Loss: <b>₹${analysis.stopLoss}</b>\n` +
          `Target 1: <b>₹${analysis.target1}</b> | T2: <b>₹${analysis.target2}</b>\n` +
          `Risk/Lot: ₹${analysis.riskPerLot} (Lot ${analysis.lotSize})\n` +
          `Score: <b>${analysis.score}/100 (${analysis.strength})</b>\n\n` +
          `${checkLines}\n` +
          `<i>Personal analytics — verify risk before placing orders.</i>`;
        this.sendTelegram(tgText).catch(() => {});
      }

      this.lastVerdicts.set(cfg.key, analysis.verdict);
    }
    if (calls.length > 0) this.hasBaseline = true;

    return { calls, history: this.history, newAlerts, alertWindowOpen };
  }

  async sendNiftySnapshot(engine, signalEngine) {
    const cfg = OPTION_CHAIN_SYMBOLS.find((c) => c.key === 'NIFTY');
    const riskAmt = signalEngine?.getPortfolioState?.().riskPerTradeAmount || 7500;
    const analysis = this.analyzeSymbol(cfg, engine, riskAmt);
    if (!analysis) {
      throw new Error('NIFTY option chain not loaded yet. Wait a few seconds and retry.');
    }
    const idx = engine.indices.get('NIFTY 50');
    const basis = analysis.futPrice ? round(analysis.futPrice - analysis.spot, 2) : 0;
    const buildup = idx?.buildup || 'N/A';
    const oiChg = idx?.futOIChangePct ?? 0;
    const icon = analysis.verdict === 'BUY_CE' ? '🟢' : analysis.verdict === 'BUY_PE' ? '🔴' : '🟡';
    const checkLines = analysis.checks
      .map((ck) => `${ck.status === 'CALL' ? '🟢' : ck.status === 'PUT' ? '🔴' : '🟡'} ${escHtml(ck.label)}: ${escHtml(ck.detail)}`)
      .join('\n');

    const text =
      `<b>${icon} NIFTY F&amp;O Live Analysis — ${analysis.verdictLabel}</b>\n` +
      `Time: ${analysis.updatedAt} IST\n` +
      `━━━━━━━━━━━━━━━\n` +
      `<b>FUTURES</b>\n` +
      `• Spot: <b>₹${analysis.spot}</b> (${analysis.spotChangePct >= 0 ? '+' : ''}${analysis.spotChangePct}%)\n` +
      `• Future: <b>₹${analysis.futPrice || analysis.spot}</b> (Basis ${basis >= 0 ? '+' : ''}${basis})\n` +
      `• OI Trend: <b>${buildup}</b> (${oiChg >= 0 ? '+' : ''}${oiChg}%)\n\n` +
      `<b>OPTIONS (${analysis.expiry})</b>\n` +
      `• PCR: <b>${analysis.pcr}</b> | Max Pain: <b>${analysis.maxPain}</b>\n` +
      `• Support (Put Wall): <b>${analysis.support}</b>\n` +
      `• Resistance (Call Wall): <b>${analysis.resistance}</b>\n` +
      `• ATM Watch: <b>${analysis.contract}</b>\n` +
      `• Entry: <b>₹${analysis.entry}</b> | SL: <b>₹${analysis.stopLoss}</b>\n` +
      `• T1: <b>₹${analysis.target1}</b> | T2: <b>₹${analysis.target2}</b>\n` +
      `• Score: Bull <b>${analysis.bullScore}</b> vs Bear <b>${analysis.bearScore}</b>\n\n` +
      `<b>6-Factor Check:</b>\n${checkLines}\n\n` +
      `<i>${analysis.verdict === 'WAIT' ? 'Sideways/mixed — wait for clean breakout above Resistance or breakdown below Support.' : 'Verify risk & place Stop Loss before entering.'}</i>`;

    const sent = await this.sendTelegram(text, true);
    return { ok: sent, analysis, text };
  }

  triggerTestAlert(signalEngine) {
    const alertObj = {
      id: `fo-test-${crypto.randomUUID().slice(0, 6)}`,
      time: nowIST(),
      key: 'NIFTY',
      verdict: 'BUY_CE',
      verdictLabel: 'TEST ALERT (CE)',
      contract: 'NIFTY ATM CE (Test)',
      score: 82,
      strength: 'STRONG',
      entry: 145,
      stopLoss: 113,
      target1: 186,
      target2: 225,
      spot: 0,
      pcr: 1.24,
      message: 'Test F&O Notification working! Browser popup + chime + Alert Log are active.',
    };
    this.history.unshift(alertObj);
    if (this.history.length > 30) this.history.pop();
    if (signalEngine?._pushAlert) {
      signalEngine._pushAlert('INFO', 'Test F&O Alert', alertObj.message);
    }
    this.sendTelegram(`🔔 <b>BharatTrade Test Alert</b>\nTelegram F&O Call/Put notifications are working! (Auto alerts only fire Mon–Fri 09:20–15:15 IST.)`, true).catch(() => {});
    return alertObj;
  }
}

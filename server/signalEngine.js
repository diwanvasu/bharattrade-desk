import crypto from 'node:crypto';

function round(val, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

export class SignalAndPaperEngine {
  constructor() {
    this.capital = 500000; // ₹5,00,000 virtual capital
    this.riskPerTradePct = 1.5;
    this.realizedPnl = 0;
    this.positions = [];
    this.closedTrades = [];
    this.alerts = [];
    this.wins = 0;
    this.losses = 0;
  }

  _pushAlert(type, title, detail) {
    this.alerts.unshift({
      id: crypto.randomUUID().slice(0, 8),
      time: new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'Asia/Kolkata',
      }),
      type, // 'BUY' | 'SELL' | 'SL_HIT' | 'TARGET_HIT' | 'INFO'
      title,
      detail,
    });
    if (this.alerts.length > 40) this.alerts.pop();
  }

  generateSignals(engine) {
    const signals = [];
    const niftyChain = engine.getOptionChain('NIFTY');
    const bankChain = engine.getOptionChain('BANKNIFTY');

    // 1. Index Options Signals (NIFTY & BANKNIFTY)
    for (const [key, chain, idxSym] of [
      ['NIFTY', niftyChain, 'NIFTY 50'],
      ['BANKNIFTY', bankChain, 'BANKNIFTY'],
    ]) {
      const idx = engine.indices.get(idxSym);
      if (!chain || !idx) continue;

      const bullish = idx.ltp >= idx.vwap && chain.pcr >= 1.0 && idx.ema9 >= idx.ema20;
      const bearish = idx.ltp < idx.vwap && chain.pcr < 0.95 && idx.ema9 <= idx.ema20;
      const atmRow = chain.rows.find((r) => r.isATM);
      if (!atmRow) continue;

      const action = bearish ? 'SELL' : 'BUY';
      const optType = bearish ? 'PE' : 'CE';
      const contractLtp = optType === 'CE' ? atmRow.ce.ltp : atmRow.pe.ltp;
      const entry = contractLtp;
      const sl = round(Math.max(1, entry * 0.78));
      const target1 = round(entry * 1.28);
      const target2 = round(entry * 1.52);
      const risk = Math.max(0.5, entry - sl);
      const reward = target1 - entry;
      const rr = round(reward / risk, 1);

      const confidence = Math.min(
        92,
        Math.max(
          54,
          Math.round(
            62 +
              (bullish || bearish ? 14 : 2) +
              Math.abs(chain.pcr - 1) * 28 +
              (idx.buildup === 'Long Buildup' || idx.buildup === 'Short Buildup' ? 6 : 0)
          )
        )
      );

      const reasons = [];
      if (idx.ltp >= idx.vwap) reasons.push(`Spot holding above intraday VWAP (${idx.vwap.toLocaleString('en-IN')})`);
      else reasons.push(`Spot trading below intraday VWAP (${idx.vwap.toLocaleString('en-IN')})`);
      reasons.push(`Option Chain PCR at ${chain.pcr} (${chain.sentiment})`);
      reasons.push(`Key support ${chain.supportStrike} · resistance ${chain.resistanceStrike}`);
      reasons.push(`Futures showing ${idx.buildup} (${idx.futOIChangePct > 0 ? '+' : ''}${idx.futOIChangePct}% OI)`);

      const suggestedLots = Math.max(
        1,
        Math.floor(((this.capital * this.riskPerTradePct) / 100) / Math.max(1, risk * chain.lotSize))
      );

      signals.push({
        id: `sig-${key}-opt`,
        symbol: `${key} ${atmRow.strike} ${optType}`,
        underlying: key,
        spotSymbol: idxSym,
        segment: 'OPTIONS',
        optionStrike: atmRow.strike,
        optionType: optType,
        action: 'BUY',
        bias: action === 'SELL' ? 'BEARISH' : 'BULLISH',
        ltp: entry,
        entry,
        stopLoss: sl,
        target1,
        target2,
        riskReward: `1:${rr}`,
        lotSize: chain.lotSize,
        suggestedQty: suggestedLots * chain.lotSize,
        suggestedLots,
        confidence,
        tier: confidence >= 74 ? 'HIGH' : 'MEDIUM',
        reasons,
      });
    }

    // 2. Top Equity & Futures Setups
    const stocks = Array.from(engine.stocks.values());
    const ranked = stocks
      .map((s) => {
        let bullScore = 0;
        let bearScore = 0;
        if (s.ltp > s.vwap) bullScore += 20; else bearScore += 20;
        if (s.ema9 > s.ema20) bullScore += 18; else bearScore += 18;
        if (s.rsi >= 55 && s.rsi <= 74) bullScore += 18;
        else if (s.rsi <= 45 && s.rsi >= 26) bearScore += 18;
        if (s.buildup === 'Long Buildup') bullScore += 20;
        else if (s.buildup === 'Short Covering') bullScore += 12;
        else if (s.buildup === 'Short Buildup') bearScore += 20;
        else if (s.buildup === 'Long Unwinding') bearScore += 12;
        if (s.volRatio >= 1.1) {
          if (s.changePct >= 0) bullScore += 12; else bearScore += 12;
        }
        return { stock: s, bullScore, bearScore, edge: Math.max(bullScore, bearScore) };
      })
      .sort((a, b) => b.edge - a.edge)
      .slice(0, 8);

    for (let i = 0; i < ranked.length; i++) {
      const { stock: s, bullScore, bearScore, edge } = ranked[i];
      const isBuy = bullScore >= bearScore;
      const isFutures = i % 3 === 0;
      const action = edge < 48 ? 'HOLD' : isBuy ? 'BUY' : 'SELL';
      const entry = isFutures ? s.futPrice : s.ltp;
      const riskUnit = Math.max(entry * 0.008, s.atr * 1.1);
      const stopLoss = round(isBuy ? entry - riskUnit : entry + riskUnit);
      const target1 = round(isBuy ? entry + riskUnit * 1.9 : entry - riskUnit * 1.9);
      const target2 = round(isBuy ? entry + riskUnit * 2.8 : entry - riskUnit * 2.8);
      const riskAmt = (this.capital * this.riskPerTradePct) / 100;
      const rawQty = Math.max(1, Math.floor(riskAmt / Math.max(0.5, riskUnit)));
      const suggestedQty = isFutures ? s.lotSize : rawQty;

      const reasons = [
        `${isBuy ? 'Above' : 'Below'} VWAP (₹${s.vwap.toLocaleString('en-IN')}) · EMA9 ${s.ema9 >= s.ema20 ? '>' : '<'} EMA20`,
        `RSI(14) at ${s.rsi} · Vol ${s.volRatio}x avg`,
        `Futures: ${s.buildup} (${s.futOIChangePct > 0 ? '+' : ''}${s.futOIChangePct}% OI)`,
      ];

      const confidence = Math.min(91, Math.max(50, Math.round(edge + 8)));

      signals.push({
        id: `sig-${s.symbol}-${isFutures ? 'fut' : 'eq'}`,
        symbol: isFutures ? `${s.symbol} FUT` : `${s.symbol} EQ`,
        underlying: s.symbol,
        spotSymbol: s.symbol,
        segment: isFutures ? 'FUTURES' : 'EQUITY',
        action,
        bias: isBuy ? 'BULLISH' : 'BEARISH',
        ltp: entry,
        entry,
        stopLoss,
        target1,
        target2,
        riskReward: '1:1.9',
        lotSize: isFutures ? s.lotSize : 1,
        suggestedQty,
        suggestedLots: isFutures ? 1 : null,
        confidence,
        tier: confidence >= 72 ? 'HIGH' : 'MEDIUM',
        reasons,
      });
    }

    return signals;
  }

  openPaperTrade(payload, engine) {
    const {
      symbol,
      underlying,
      spotSymbol,
      segment = 'EQUITY',
      action = 'BUY',
      optionStrike = null,
      optionType = null,
      entry,
      stopLoss,
      target1,
      qty,
    } = payload;

    const livePrice =
      segment === 'OPTIONS'
        ? engine.getLivePrice(underlying, optionStrike, optionType)
        : engine.getLivePrice(spotSymbol || underlying);

    const fillPrice = round(Number(livePrice ?? entry ?? 0));
    if (!fillPrice || fillPrice <= 0) {
      throw new Error(`Invalid entry price for ${symbol}`);
    }

    const quantity = Math.max(1, Math.floor(Number(qty) || 1));
    const position = {
      id: `pos-${crypto.randomUUID().slice(0, 8)}`,
      symbol,
      underlying: underlying || spotSymbol || symbol,
      spotSymbol: spotSymbol || underlying || symbol,
      segment,
      optionStrike,
      optionType,
      action: action === 'SELL' ? 'SELL' : 'BUY',
      qty: quantity,
      entry: fillPrice,
      ltp: fillPrice,
      stopLoss: round(Number(stopLoss) || fillPrice * (action === 'SELL' ? 1.02 : 0.98)),
      target: round(Number(target1) || fillPrice * (action === 'SELL' ? 0.96 : 1.04)),
      pnl: 0,
      pnlPct: 0,
      openedAt: new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'Asia/Kolkata',
      }),
    };

    this.positions.unshift(position);
    this._pushAlert(
      position.action,
      `Paper ${position.action} opened: ${position.symbol}`,
      `${position.qty} qty @ ₹${position.entry.toLocaleString('en-IN')} | SL ₹${position.stopLoss} | T1 ₹${position.target}`
    );
    return position;
  }

  closePosition(id, reason = 'Manual Exit', exitPriceOverride = null) {
    const idx = this.positions.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const pos = this.positions[idx];
    const exitPrice = exitPriceOverride ?? pos.ltp;
    const diff = pos.action === 'BUY' ? exitPrice - pos.entry : pos.entry - exitPrice;
    const pnl = round(diff * pos.qty);
    const pnlPct = round((diff / pos.entry) * 100, 2);

    this.positions.splice(idx, 1);
    this.realizedPnl = round(this.realizedPnl + pnl);
    if (pnl >= 0) this.wins += 1;
    else this.losses += 1;

    const record = {
      ...pos,
      exitPrice: round(exitPrice),
      pnl,
      pnlPct,
      reason,
      closedAt: new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'Asia/Kolkata',
      }),
    };
    this.closedTrades.unshift(record);
    if (this.closedTrades.length > 50) this.closedTrades.pop();

    const alertType = reason === 'SL Hit' ? 'SL_HIT' : reason === 'Target Hit' ? 'TARGET_HIT' : 'INFO';
    this._pushAlert(
      alertType,
      `${reason}: ${pos.symbol}`,
      `Closed ${pos.qty} qty @ ₹${record.exitPrice.toLocaleString('en-IN')} | P&L ${pnl >= 0 ? '+' : ''}₹${pnl.toLocaleString('en-IN')}`
    );
    return record;
  }

  updatePositions(engine) {
    const toClose = [];
    for (const pos of this.positions) {
      const live =
        pos.segment === 'OPTIONS'
          ? engine.getLivePrice(pos.underlying, pos.optionStrike, pos.optionType)
          : engine.getLivePrice(pos.spotSymbol);
      if (!live) continue;
      pos.ltp = round(live);
      const diff = pos.action === 'BUY' ? pos.ltp - pos.entry : pos.entry - pos.ltp;
      pos.pnl = round(diff * pos.qty);
      pos.pnlPct = round((diff / pos.entry) * 100, 2);

      if (pos.action === 'BUY') {
        if (pos.ltp <= pos.stopLoss) toClose.push({ id: pos.id, reason: 'SL Hit', price: pos.stopLoss });
        else if (pos.ltp >= pos.target) toClose.push({ id: pos.id, reason: 'Target Hit', price: pos.target });
      } else {
        if (pos.ltp >= pos.stopLoss) toClose.push({ id: pos.id, reason: 'SL Hit', price: pos.stopLoss });
        else if (pos.ltp <= pos.target) toClose.push({ id: pos.id, reason: 'Target Hit', price: pos.target });
      }
    }
    for (const c of toClose) {
      this.closePosition(c.id, c.reason, c.price);
    }
  }

  updateSettings({ capital, riskPerTradePct, reset }) {
    if (capital !== undefined) {
      const val = Number(capital);
      if (Number.isFinite(val) && val >= 10000) this.capital = Math.round(val);
    }
    if (riskPerTradePct !== undefined) {
      const val = Number(riskPerTradePct);
      if (Number.isFinite(val) && val >= 0.25 && val <= 10) this.riskPerTradePct = round(val, 2);
    }
    if (reset) {
      this.positions = [];
      this.closedTrades = [];
      this.realizedPnl = 0;
      this.wins = 0;
      this.losses = 0;
      this._pushAlert('INFO', 'Paper portfolio reset', `Starting capital set to ₹${this.capital.toLocaleString('en-IN')}`);
    }
  }

  getPortfolioState() {
    const unrealizedPnl = round(this.positions.reduce((acc, p) => acc + p.pnl, 0));
    const totalTrades = this.wins + this.losses;
    return {
      capital: this.capital,
      riskPerTradePct: this.riskPerTradePct,
      riskPerTradeAmount: round((this.capital * this.riskPerTradePct) / 100),
      realizedPnl: this.realizedPnl,
      unrealizedPnl,
      totalPnl: round(this.realizedPnl + unrealizedPnl),
      equityValue: round(this.capital + this.realizedPnl + unrealizedPnl),
      openCount: this.positions.length,
      closedCount: totalTrades,
      winRate: totalTrades > 0 ? round((this.wins / totalTrades) * 100, 1) : 0,
      positions: this.positions,
      closedTrades: this.closedTrades,
      alerts: this.alerts,
    };
  }
}

# BharatTrade Desk — Personal Live Indian Market Dashboard

A zero-dependency personal trading analytics dashboard built with Node.js (built-in HTTP + Server-Sent Events) and vanilla ES6 + interactive SVG charts.

> **Disclaimer:** Uses simulated/mock market, F&O, and IPO data until you connect an official broker API. Built for personal analytics and paper trading only — **not SEBI-registered investment advice**.

## Quick Start

Requires Node.js 20+ (tested on Node 24). **No `npm install` needed.**

```powershell
node server/index.js
```

Then open **http://localhost:4000** in your browser.

## What's Included

1. **Live Market (Overview)**
   - Live streaming ticker strip: `NIFTY 50`, `BANKNIFTY`, `FINNIFTY`, `SENSEX`, `INDIA VIX`
   - Market Breadth (Adv/Dec), Nifty PCR, Max Pain, Support/Resistance levels, Paper P&L KPIs
   - Interactive intraday SVG chart with **VWAP**, **EMA(20)**, volume bars, and hover crosshair tooltip
   - Sector performance bars + live **Top Gainers** & **Top Losers** with one-click Chart & Paper Buy/Sell

2. **F&O Analyzer**
   - Full live **Option Chain** (`NIFTY`, `BANKNIFTY`, `FINNIFTY`, `RELIANCE`, `HDFCBANK`, `SBIN`, `TCS`) with ATM highlight, IV%, Delta, OI, OI Change %, inline magnitude bars, and one-click CE/PE paper buy
   - **OI Distribution bar chart** highlighting Support (Put wall), Resistance (Call wall), ATM, and Max Pain
   - **Futures OI Buildup Screener** (`Long Buildup`, `Short Buildup`, `Short Covering`, `Long Unwinding`)

3. **Buy / Sell & Stop-Loss Signals**
   - Multi-factor live signal engine across **Options, Futures, and Equity**
   - Entry, Stop Loss, Target 1, Target 2, Risk:Reward ratio, Confidence score, and rationale bullets
   - Editable **Risk Manager** (Capital + Risk % per trade) that auto-sizes suggested quantity

4. **IPO Analyzer** *(sample/mock dataset)*
   - Filterable by `OPEN`, `UPCOMING`, and `LISTED`
   - QIB / NII / Retail subscription bars, unofficial mock GMP, Fundamental Score (0–100), Verdict (`APPLY` / `LISTING GAIN` / `NEUTRAL` / `AVOID`), and detail modal with Financials vs Industry P/E, Pros, Risks, and timeline

5. **Paper Trading & Broker API Adapters**
   - Live MTM P&L, automatic Stop-Loss / Target hit exits, manual close, trade history, and real-time alert log
   - Switch between **Mock Live** (`1.5s`) and **Delayed Snapshot** (`5s`) feeds
   - Ready-to-wire broker adapter slots for **Zerodha Kite Connect**, **Upstox API v2**, **DhanHQ**, and **Angel One SmartAPI**

## Plugging In a Real Broker API Later

1. Copy `.env.example` to `.env`:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Fill in the credentials for **one** broker (e.g., `KITE_API_KEY`, `KITE_API_SECRET`, `KITE_ACCESS_TOKEN` or `DHAN_CLIENT_ID`, `DHAN_ACCESS_TOKEN`).
3. Click **Test Config** under the **Paper & Broker API** tab to confirm keys are detected.
4. Wire your broker's REST/WebSocket quote & option-chain calls inside `server/providers/brokerAdapters.js` (using Node 24's built-in `fetch` or WebSocket client) to feed the exact same snapshot contract into the dashboard.

## Project Structure

```text
server/
  index.js                      # Zero-dependency HTTP + SSE server
  env.js                        # Lightweight .env loader
  marketUniverse.js             # NSE indices, sectors, F&O stocks
  signalEngine.js               # Buy/Sell/SL signal & paper trading engine
  ipoData.js                    # Sample/mock IPO analyzer dataset
  providers/
    baseProvider.js             # Provider registry & contract docs
    mockMarketEngine.js         # Correlated live tick, futures & option chain engine
    brokerAdapters.js           # Broker credential checker & live adapter hooks
public/
  index.html                    # Dashboard shell
  styles.css                    # Dark terminal design system
  charts.js                     # Interactive SVG intraday & OI charts
  app.js                        # Live SSE client & 5 dashboard views
```

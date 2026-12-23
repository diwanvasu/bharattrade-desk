/**
 * MarketDataProvider Contract
 * Every live or mock feed implements:
 *   - id: string
 *   - name: string
 *   - mode: 'live' | 'delayed' | 'simulated'
 *   - isConfigured(): boolean
 *   - getSnapshot(): MarketSnapshot
 *   - getOptionChain(symbolKey): OptionChainSnapshot
 *   - getCandles(symbol): CandlePoint[]
 *   - testConnection(): Promise<{ ok: boolean, message: string, missingEnv?: string[] }>
 */

export const PROVIDER_REGISTRY = [
  {
    id: 'yahoo',
    name: 'NSE/BSE Real Feed (Public)',
    mode: 'live',
    cost: 'Free (Zero key)',
    latency: '10s real quotes + OHLC',
    requiredEnv: [],
    docsUrl: '',
    description: 'Real Indian NSE/BSE prices, intraday OHLCV candles (1m/5m/15m/1D), breadth & sector movers — no login required. F&O OI is estimated around real spot until Angel One is connected.',
  },
  {
    id: 'mock',
    name: 'Mock Live Feed',
    mode: 'simulated',
    cost: 'Free (Built-in)',
    latency: '1s–5s ticks',
    requiredEnv: [],
    docsUrl: '',
    description: 'Realistic correlated NSE, Futures, Option Chain, and OI buildup simulator. Great for validating strategies and paper trading before plugging in a broker.',
  },
  {
    id: 'delayed',
    name: 'Delayed Snapshot Feed',
    mode: 'delayed',
    cost: 'Free (Built-in)',
    latency: '15s polled batch',
    requiredEnv: [],
    docsUrl: '',
    description: 'Simulates a throttled REST-polled delayed feed (e.g., 15-minute delayed quotes) so you can verify your dashboard behaves properly without WebSockets.',
  },
  {
    id: 'kite',
    name: 'Zerodha Kite Connect',
    mode: 'live',
    cost: 'Paid API',
    latency: 'Real-time WebSocket',
    requiredEnv: ['KITE_API_KEY', 'KITE_API_SECRET', 'KITE_ACCESS_TOKEN'],
    docsUrl: 'https://kite.trade/docs/connect/v3/',
    description: 'Connects to KiteTicker WebSocket & REST quote/option endpoints once your daily access token is set in .env.',
  },
  {
    id: 'upstox',
    name: 'Upstox API v2',
    mode: 'live',
    cost: 'Free with demat',
    latency: 'Real-time Protobuf WS',
    requiredEnv: ['UPSTOX_API_KEY', 'UPSTOX_API_SECRET', 'UPSTOX_ACCESS_TOKEN'],
    docsUrl: 'https://upstox.com/developer/api-documentation/',
    description: 'Official Upstox REST option chain + full market data feed adapter.',
  },
  {
    id: 'dhan',
    name: 'DhanHQ API',
    mode: 'live',
    cost: 'Free data with account',
    latency: 'Real-time Binary WS',
    requiredEnv: ['DHAN_CLIENT_ID', 'DHAN_ACCESS_TOKEN'],
    docsUrl: 'https://dhanhq.co/docs/v2/',
    description: 'Fast REST option chain endpoint plus live market feed adapter for DhanHQ.',
  },
  {
    id: 'angelone',
    name: 'Angel One SmartAPI',
    mode: 'live',
    cost: 'Free API',
    latency: 'Real-time SmartWebSocket v2',
    requiredEnv: ['ANGEL_API_KEY', 'ANGEL_CLIENT_CODE', 'ANGEL_MPIN', 'ANGEL_TOTP_SECRET'],
    docsUrl: 'https://smartapi.angelbroking.com/docs',
    description: 'Supports TOTP-based login and streaming NSE cash + NFO derivative quotes.',
  },
];

export function getProviderStatuses() {
  return PROVIDER_REGISTRY.map((p) => {
    const missingEnv = p.requiredEnv.filter((key) => !process.env[key] || !String(process.env[key]).trim());
    return {
      ...p,
      configured: missingEnv.length === 0,
      missingEnv,
    };
  });
}

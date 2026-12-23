export const INDICES = [
  { symbol: 'NIFTY 50', short: 'NIFTY', exchange: 'NSE', basePrice: 24680, vol: 0.0011, strikeStep: 50, lotSize: 75, fno: true },
  { symbol: 'BANKNIFTY', short: 'BANKNIFTY', exchange: 'NSE', basePrice: 52840, vol: 0.0014, strikeStep: 100, lotSize: 30, fno: true },
  { symbol: 'FINNIFTY', short: 'FINNIFTY', exchange: 'NSE', basePrice: 24120, vol: 0.0013, strikeStep: 50, lotSize: 65, fno: true },
  { symbol: 'SENSEX', short: 'SENSEX', exchange: 'BSE', basePrice: 81450, vol: 0.001, strikeStep: 100, lotSize: 20, fno: false },
  { symbol: 'INDIA VIX', short: 'VIX', exchange: 'NSE', basePrice: 13.85, vol: 0.004, strikeStep: 0, lotSize: 0, fno: false, isVix: true },
];

export const SECTORS = [
  { name: 'NIFTY BANK', baseChange: 0.42 },
  { name: 'NIFTY IT', baseChange: 1.15 },
  { name: 'NIFTY AUTO', baseChange: 0.68 },
  { name: 'NIFTY PHARMA', baseChange: 0.31 },
  { name: 'NIFTY ENERGY', baseChange: -0.24 },
  { name: 'NIFTY FMCG', baseChange: -0.38 },
  { name: 'NIFTY METAL', baseChange: 1.42 },
  { name: 'NIFTY REALTY', baseChange: -0.65 },
];

export const STOCKS = [
  { symbol: 'RELIANCE', name: 'Reliance Industries', sector: 'Energy', basePrice: 1296.4, vol: 0.0018, beta: 1.05, lotSize: 500, strikeStep: 20, fno: true, avgVol: 9200000 },
  { symbol: 'HDFCBANK', name: 'HDFC Bank', sector: 'Banking', basePrice: 1762.8, vol: 0.0016, beta: 1.12, lotSize: 550, strikeStep: 20, fno: true, avgVol: 14500000 },
  { symbol: 'ICICIBANK', name: 'ICICI Bank', sector: 'Banking', basePrice: 1318.5, vol: 0.0017, beta: 1.18, lotSize: 700, strikeStep: 20, fno: true, avgVol: 11200000 },
  { symbol: 'INFY', name: 'Infosys Ltd', sector: 'IT', basePrice: 1912.2, vol: 0.0021, beta: 0.92, lotSize: 400, strikeStep: 20, fno: true, avgVol: 6800000 },
  { symbol: 'TCS', name: 'Tata Consultancy Services', sector: 'IT', basePrice: 4185.0, vol: 0.0016, beta: 0.85, lotSize: 175, strikeStep: 50, fno: true, avgVol: 2400000 },
  { symbol: 'SBIN', name: 'State Bank of India', sector: 'Banking', basePrice: 842.6, vol: 0.0022, beta: 1.28, lotSize: 750, strikeStep: 10, fno: true, avgVol: 18400000 },
  { symbol: 'AXISBANK', name: 'Axis Bank', sector: 'Banking', basePrice: 1148.3, vol: 0.002, beta: 1.21, lotSize: 625, strikeStep: 20, fno: true, avgVol: 8400000 },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank', sector: 'Banking', basePrice: 1794.0, vol: 0.0017, beta: 0.98, lotSize: 400, strikeStep: 20, fno: true, avgVol: 5100000 },
  { symbol: 'LT', name: 'Larsen & Toubro', sector: 'Infra', basePrice: 3682.5, vol: 0.0018, beta: 1.09, lotSize: 150, strikeStep: 50, fno: true, avgVol: 2100000 },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel', sector: 'Telecom', basePrice: 1628.4, vol: 0.0017, beta: 0.88, lotSize: 475, strikeStep: 20, fno: true, avgVol: 5600000 },
  { symbol: 'TATAMOTORS', name: 'Tata Motors', sector: 'Auto', basePrice: 786.2, vol: 0.0028, beta: 1.38, lotSize: 550, strikeStep: 10, fno: true, avgVol: 15200000 },
  { symbol: 'MARUTI', name: 'Maruti Suzuki', sector: 'Auto', basePrice: 11240.0, vol: 0.0015, beta: 0.91, lotSize: 50, strikeStep: 100, fno: true, avgVol: 480000 },
  { symbol: 'SUNPHARMA', name: 'Sun Pharma', sector: 'Pharma', basePrice: 1842.0, vol: 0.0016, beta: 0.72, lotSize: 350, strikeStep: 20, fno: true, avgVol: 2600000 },
  { symbol: 'ITC', name: 'ITC Ltd', sector: 'FMCG', basePrice: 468.9, vol: 0.0013, beta: 0.61, lotSize: 1600, strikeStep: 5, fno: true, avgVol: 12900000 },
  { symbol: 'HINDUNILVR', name: 'Hindustan Unilever', sector: 'FMCG', basePrice: 2386.5, vol: 0.0014, beta: 0.54, lotSize: 300, strikeStep: 20, fno: true, avgVol: 1800000 },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance', sector: 'NBFC', basePrice: 7180.0, vol: 0.0023, beta: 1.32, lotSize: 125, strikeStep: 100, fno: true, avgVol: 1400000 },
  { symbol: 'TATASTEEL', name: 'Tata Steel', sector: 'Metal', basePrice: 148.75, vol: 0.0029, beta: 1.44, lotSize: 5500, strikeStep: 2.5, fno: true, avgVol: 36000000 },
  { symbol: 'ADANIENT', name: 'Adani Enterprises', sector: 'Infra', basePrice: 2496.0, vol: 0.0031, beta: 1.56, lotSize: 300, strikeStep: 50, fno: true, avgVol: 2900000 },
];

export const OPTION_CHAIN_SYMBOLS = [
  { key: 'NIFTY', label: 'NIFTY 50', spotSymbol: 'NIFTY 50', strikeStep: 50, lotSize: 75, expiry: '26 Dec 2026' },
  { key: 'BANKNIFTY', label: 'BANKNIFTY', spotSymbol: 'BANKNIFTY', strikeStep: 100, lotSize: 30, expiry: '31 Dec 2026' },
  { key: 'FINNIFTY', label: 'FINNIFTY', spotSymbol: 'FINNIFTY', strikeStep: 50, lotSize: 65, expiry: '31 Dec 2026' },
  { key: 'RELIANCE', label: 'RELIANCE', spotSymbol: 'RELIANCE', strikeStep: 20, lotSize: 500, expiry: '31 Dec 2026' },
  { key: 'HDFCBANK', label: 'HDFCBANK', spotSymbol: 'HDFCBANK', strikeStep: 20, lotSize: 550, expiry: '31 Dec 2026' },
  { key: 'SBIN', label: 'SBIN', spotSymbol: 'SBIN', strikeStep: 10, lotSize: 750, expiry: '31 Dec 2026' },
  { key: 'TCS', label: 'TCS', spotSymbol: 'TCS', strikeStep: 50, lotSize: 175, expiry: '31 Dec 2026' },
];

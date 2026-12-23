/**
 * Live Indian IPO Data Service (Mainboard + SME separated).
 * Fetches real hourly-updated IPO data from theipolist.in
 * and merges unofficial GMP estimates from gmptoday.in (CC-BY-4.0).
 * Falls back cleanly to last cached data if temporarily unreachable.
 */

const IPOLIST_URL = 'https://theipolist.in/data/ipos.json';
const GMPTODAY_URL = 'https://gmptoday.in/api/gmp.json';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

let cache = {
  fetchedAt: 0,
  sourceGeneratedAt: null,
  gmpUpdatedAt: null,
  mainboard: [],
  sme: [],
  comingSoon: [],
  error: null,
};

function normName(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\b(limited|ltd|india|industries|technologies|tech|private|pvt)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function formatDateIN(isoDate) {
  if (!isoDate) return 'TBA';
  const d = new Date(`${isoDate}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function mapStatus(s) {
  const low = String(s || '').toLowerCase();
  if (low === 'open') return 'OPEN';
  if (low === 'upcoming') return 'UPCOMING';
  if (low === 'closed') return 'CLOSED';
  if (low === 'listed') return 'LISTED';
  return 'COMING_SOON';
}

function scoreIpo(item) {
  // Transparent heuristic score based strictly on published subscription, GMP, and listing gain
  let score = 50;
  const reasons = [];
  if (item.subscription != null) {
    if (item.subscription >= 25) { score += 24; reasons.push(`Very strong demand (${item.subscription}x subscribed)`); }
    else if (item.subscription >= 8) { score += 16; reasons.push(`Healthy demand (${item.subscription}x subscribed)`); }
    else if (item.subscription >= 2) { score += 8; reasons.push(`Moderate subscription (${item.subscription}x)`); }
    else if (item.status === 'OPEN' || item.status === 'CLOSED') { score -= 6; reasons.push(`Muted subscription (${item.subscription}x)`); }
  }
  if (item.gmpGainPct != null) {
    if (item.gmpGainPct >= 20) { score += 18; reasons.push(`High mock/unofficial GMP (+${item.gmpGainPct}%)`); }
    else if (item.gmpGainPct >= 8) { score += 10; reasons.push(`Positive GMP signal (+${item.gmpGainPct}%)`); }
    else if (item.gmpGainPct < 0) { score -= 12; reasons.push(`Negative GMP (${item.gmpGainPct}%)`); }
  }
  if (item.listingGainPct != null) {
    if (item.listingGainPct >= 20) { score += 20; reasons.push(`Listed strongly (+${item.listingGainPct}%)`); }
    else if (item.listingGainPct >= 5) { score += 10; reasons.push(`Positive listing (+${item.listingGainPct}%)`); }
    else if (item.listingGainPct < 0) { score -= 15; reasons.push(`Discount listing (${item.listingGainPct}%)`); }
  }
  if (item.board === 'SME') {
    reasons.push('SME issue — higher lot size & liquidity risk');
  }
  score = Math.max(15, Math.min(95, Math.round(score)));

  let verdict = 'WATCH';
  if (item.status === 'LISTED') {
    verdict = item.listingGainPct >= 10 ? 'STRONG LISTING' : item.listingGainPct >= 0 ? 'POSITIVE LISTING' : 'DISCOUNT LISTING';
  } else if (score >= 76) {
    verdict = 'STRONG INTEREST';
  } else if (score >= 62) {
    verdict = 'LISTING GAIN WATCH';
  } else if (score < 42) {
    verdict = 'CAUTION';
  }
  return { score, verdict, reasons };
}

function normalizeRecord(raw, gmpMap) {
  const key = normName(raw.name);
  const gmpMatch = gmpMap.get(key) || null;
  const priceLow = raw.price_band_min_inr ?? gmpMatch?.price_band ?? null;
  const priceHigh = raw.price_band_max_inr ?? gmpMatch?.price_band ?? null;
  const lotSize = raw.lot_size_shares ?? gmpMatch?.lot_size ?? null;
  const minInv =
    gmpMatch?.min_investment ??
    (priceHigh && lotSize ? Math.round(priceHigh * lotSize) : null);

  let boardRaw = String(raw.board || gmpMatch?.type || '').toLowerCase();
  let board = null;
  if (boardRaw === 'sme') board = 'SME';
  else if (boardRaw === 'mainboard' || boardRaw === 'sse') board = 'Mainboard';
  else if (minInv != null) board = minInv >= 50000 ? 'SME' : 'Mainboard';

  const status = mapStatus(raw.status || gmpMatch?.status);
  const sub = raw.subscription_times ?? gmpMatch?.subscription ?? null;
  const gmp = gmpMatch?.gmp_median ?? null;
  const gmpGainPct = gmpMatch?.est_listing_gain_pct ?? null;
  const listingGainPct = raw.listing_gain_percent ?? null;

  const base = {
    id: raw.slug || key,
    name: raw.name,
    symbol: raw.symbol || null,
    board: board || 'Unassigned',
    status,
    openDateIso: raw.open_date || gmpMatch?.open_date || null,
    openDate: formatDateIN(raw.open_date || gmpMatch?.open_date),
    closeDate: formatDateIN(raw.close_date || gmpMatch?.close_date),
    allotmentDate: formatDateIN(raw.allotment_date),
    listingDate: formatDateIN(raw.listing_date),
    priceBandLow: priceLow,
    priceBandHigh: priceHigh,
    lotSize,
    minInvestment: minInv,
    issueSize: gmpMatch?.issue_size || null,
    subscription: sub,
    gmp,
    gmpMin: gmpMatch?.gmp_min ?? null,
    gmpMax: gmpMatch?.gmp_max ?? null,
    gmpSources: gmpMatch?.gmp_sources ?? null,
    gmpGainPct,
    listingGainPct,
    url: raw.url || gmpMatch?.url || null,
    gmpUrl: gmpMatch?.url || null,
  };

  const { score, verdict, reasons } = scoreIpo(base);
  return { ...base, score, verdict, reasons };
}

function sortByRelevance(list) {
  const rank = { OPEN: 0, UPCOMING: 1, CLOSED: 2, LISTED: 3, COMING_SOON: 4 };
  return [...list].sort((a, b) => {
    const rDiff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
    if (rDiff !== 0) return rDiff;
    // Newest dates first
    const da = a.openDateIso || '0000-00-00';
    const db = b.openDateIso || '0000-00-00';
    return db.localeCompare(da);
  });
}

function trimBoard(list) {
  const active = list.filter((i) => i.status === 'OPEN' || i.status === 'UPCOMING' || i.status === 'CLOSED');
  const listed = list.filter((i) => i.status === 'LISTED').slice(0, 12);
  return sortByRelevance([...active, ...listed]);
}

export async function getLiveIpos(forceRefresh = false) {
  if (!forceRefresh && cache.fetchedAt && Date.now() - cache.fetchedAt < CACHE_TTL_MS && (cache.mainboard.length || cache.sme.length)) {
    return { ...cache, cached: true };
  }

  try {
    const [listRes, gmpRes] = await Promise.all([
      fetch(IPOLIST_URL, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BharatTradeDesk/1.0)' },
        signal: AbortSignal.timeout(12000),
      }),
      fetch(GMPTODAY_URL, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BharatTradeDesk/1.0)' },
        signal: AbortSignal.timeout(8000),
      }).catch(() => null),
    ]);

    if (!listRes.ok) throw new Error(`theipolist.in HTTP ${listRes.status}`);
    const listJson = await listRes.json();
    const gmpJson = gmpRes && gmpRes.ok ? await gmpRes.json().catch(() => null) : null;

    const gmpMap = new Map();
    const gmpList = Array.isArray(gmpJson?.ipos) ? gmpJson.ipos : [];
    for (const g of gmpList) {
      if (g?.name) gmpMap.set(normName(g.name), g);
    }

    const rawIpos = Array.isArray(listJson?.ipos) ? listJson.ipos : [];
    const seen = new Set();
    const normalized = [];

    for (const r of rawIpos) {
      const rec = normalizeRecord(r, gmpMap);
      seen.add(normName(rec.name));
      normalized.push(rec);
    }

    // Add any active GMP entries missing from theipolist.in
    for (const g of gmpList) {
      const k = normName(g.name);
      if (!seen.has(k)) {
        normalized.push(
          normalizeRecord(
            {
              name: g.name,
              slug: g.slug,
              board: g.type,
              status: g.status,
              open_date: g.open_date,
              close_date: g.close_date,
              price_band_min_inr: g.price_band,
              price_band_max_inr: g.price_band,
              lot_size_shares: g.lot_size,
              subscription_times: g.subscription,
              url: g.url,
            },
            gmpMap
          )
        );
      }
    }

    const mainboard = trimBoard(normalized.filter((i) => i.board === 'Mainboard' && i.status !== 'COMING_SOON'));
    const sme = trimBoard(normalized.filter((i) => i.board === 'SME' && i.status !== 'COMING_SOON'));
    const comingSoon = normalized.filter((i) => i.status === 'COMING_SOON').slice(0, 14);

    cache = {
      fetchedAt: Date.now(),
      sourceGeneratedAt: listJson?.generated_at || new Date().toISOString(),
      gmpUpdatedAt: gmpJson?.updated_at || null,
      totalCount: listJson?.count || rawIpos.length,
      mainboard,
      sme,
      comingSoon,
      error: null,
      source: 'live',
      attribution: 'IPO data: The IPO List (theipolist.in) · Unofficial GMP sample: gmptoday.in (CC-BY-4.0)',
    };
    return { ...cache, cached: false };
  } catch (err) {
    return {
      ...cache,
      cached: true,
      error: err.message || 'Could not reach live IPO feed',
      source: cache.mainboard.length || cache.sme.length ? 'cached' : 'unavailable',
      attribution: 'IPO data: The IPO List (theipolist.in) · Unofficial GMP sample: gmptoday.in',
    };
  }
}

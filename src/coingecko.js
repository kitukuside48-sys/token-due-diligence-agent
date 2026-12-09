// CoinGecko REST client: TTL cache, stale-on-error, Analyst endpoint
// helpers, and a DEX capability router for liquidity events.
//
// Verified against CoinGecko docs (2026-12-09): /onchain/pools/megafilter
// (Analyst+, networks/sort/reserve_in_usd_min/top_10_holders_percentage_max/
// quote_token_preset=rwa_stock), /rwas/markets, wallet pnl/balances with
// networks=solana, top_traders, trades include_anomalous/is_anomalous, and
// liquidity_events which supports ONLY PumpSwap + Meteora DAMM v2 on Solana
// (other DEXes return 400) — hence the router: unsupported DEXes fall back
// to anomalous-trade sampling instead of erroring. Counts that could not be
// fetched are null, never fabricated zeros.
import { sourceRef } from './evidence.js';

export class TtlCache {
  constructor(now = () => Date.now()) { this.store = new Map(); this.now = now; }
  get(key) {
    const hit = this.store.get(key);
    if (!hit) return null;
    return { value: hit.value, fresh: this.now() < hit.expiresAt };
  }
  set(key, value, ttlMs) { this.store.set(key, { value, expiresAt: this.now() + ttlMs }); }
}

const LIQUIDITY_DEXES = new Set(['pumpswap', 'pump-swap', 'pump_swap',
  'meteora-damm-v2', 'meteora_damm_v2', 'meteora-damm', 'meteora']);
export const normalizeDex = d => String(d || '').toLowerCase().trim().replace(/\s+/g, '-');
export const supportsLiquidityEvents = dex => LIQUIDITY_DEXES.has(normalizeDex(dex));

export class CoinGeckoClient {
  constructor({ apiKey = '', keyType = 'pro', baseUrl = null, fetchImpl = fetch, now } = {}) {
    this.key = (apiKey || '').trim();
    this.keyType = keyType;
    this.base = baseUrl || (this.key && keyType === 'pro'
      ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3');
    this.fetch = fetchImpl;
    this.cache = new TtlCache(now);
  }
  get analyst() { return Boolean(this.key) && this.keyType === 'pro'; }
  headers() {
    return this.key ? { [this.keyType === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: this.key } : {};
  }

  // GET with TTL cache; on upstream failure a stale entry beats an error.
  async get(endpoint, params = {}, ttlMs = 60_000) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) qs.set(k, String(v));
    const path = qs.size ? `${endpoint}?${qs}` : endpoint;
    const hit = ttlMs > 0 ? this.cache.get(path) : null;
    if (hit?.fresh) return hit.value;
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await this.fetch(this.base + path,
          { headers: this.headers(), signal: AbortSignal.timeout(12_000) });
        if (r.status === 429 && attempt === 0) { await new Promise(s => setTimeout(s, 1500)); continue; }
        if (!r.ok) throw new Error(`CoinGecko ${r.status} on ${endpoint}`);
        const out = { data: await r.json(), fetchedAt: new Date().toISOString(), endpoint: path };
        if (ttlMs > 0) this.cache.set(path, out, ttlMs);
        return out;
      } catch (e) { lastErr = e; }
    }
    if (hit) return hit.value;
    throw lastErr;
  }

  // Analyst-only helpers: without a pro key they report unavailable rather
  // than burning quota on a guaranteed 401.
  unavailable(what) {
    return { available: false, data: null,
      note: `${what} needs a CoinGecko Analyst/Pro key (COINGECKO_API_KEY + COINGECKO_KEY_TYPE=pro).` };
  }
  async rwaMarkets(perPage = 25) {
    if (!this.analyst) return this.unavailable('/rwas/markets');
    return { available: true, ...(await this.get('/rwas/markets', { per_page: perPage, page: 1 }, 30_000)) };
  }
  async stonksPools() {
    if (!this.analyst) return this.unavailable('megafilter quote_token_preset=rwa_stock');
    return { available: true, ...(await this.get('/onchain/pools/megafilter',
      { networks: 'solana', quote_token_preset: 'rwa_stock', sort: 'h24_volume_usd_desc',
        include: 'base_token,quote_token,dex' }, 30_000)) };
  }
  async trendingSolanaPools({ maxTop10Pct = 60, minReserveUsd = 15_000 } = {}) {
    if (!this.analyst) return this.unavailable('/onchain/pools/megafilter');
    return { available: true, ...(await this.get('/onchain/pools/megafilter',
      { networks: 'solana', sort: 'm5_trending', reserve_in_usd_min: minReserveUsd,
        top_10_holders_percentage_max: maxTop10Pct, include: 'base_token,quote_token,dex' }, 20_000)) };
  }
  async topTraders(mint) {
    if (!this.analyst) return this.unavailable('top_traders');
    return { available: true, ...(await this.get(
      `/onchain/networks/solana/tokens/${mint}/top_traders`, {}, 60_000)) };
  }
  // networks=solana is explicit: omitting it defaults to EVM chains.
  // PnL is cached 5 min — it is the quota-hungry call.
  async walletPnl(address) {
    if (!this.analyst) return this.unavailable('wallet PnL');
    return { available: true, ...(await this.get(
      `/onchain/wallets/${address}/pnl`, { networks: 'solana' }, 300_000)) };
  }
  async walletBalances(address) {
    if (!this.analyst) return this.unavailable('wallet balances');
    return { available: true, ...(await this.get(
      `/onchain/wallets/${address}/balances`, { networks: 'solana' }, 45_000)) };
  }

  // Liquidity audit with DEX routing. Always samples anomalous trades when
  // a key allows it; liquidity_events only on supported DEXes, and a 400
  // there still degrades to the fallback instead of failing the report.
  async auditPoolLiquidity(poolAddress, dexId, { minRemoveUsd = 5_000 } = {}) {
    const dex = normalizeDex(dexId);
    const base = { dex_id: dex || null, pool_address: poolAddress,
      remove_events_count: null, largest_remove_usd: null,
      anomalous_trades_count: null, total_sampled_trades: null, sources: [] };
    if (!this.analyst)
      return { ...base, strategy: 'UNAVAILABLE_NO_ANALYST_KEY',
        note: 'Pool trades / liquidity_events are Analyst endpoints; configure a pro key to enable.' };

    const trades = await this.get(`/onchain/networks/solana/pools/${poolAddress}/trades`,
      { include_anomalous: true }, 15_000);
    const list = trades.data?.data || [];
    const anomalous = list.filter(t => t?.attributes?.is_anomalous);
    base.anomalous_trades_count = anomalous.length;
    base.total_sampled_trades = list.length;
    base.sources.push(sourceRef('coingecko', trades.endpoint, {
      fetched_at_utc: trades.fetchedAt, pool_address: poolAddress,
      raw_excerpt: { sampled_trades: list.length, anomalous_trades: anomalous.length,
        sample_anomalous_tx: anomalous[0]?.attributes?.tx_hash ?? null } }));

    if (!supportsLiquidityEvents(dex))
      return { ...base, strategy: 'FALLBACK_ANOMALOUS_TRADES',
        note: `liquidity_events supports only PumpSwap/Meteora DAMM v2 on Solana; ${dex || 'unknown DEX'} routed to anomalous-trade sampling.` };

    try {
      const liq = await this.get(`/onchain/networks/solana/pools/${poolAddress}/liquidity_events`,
        { kind: 'remove', volume_in_usd_greater_than: minRemoveUsd }, 15_000);
      const events = liq.data?.data || [];
      base.remove_events_count = events.length;
      base.largest_remove_usd = events.reduce((mx, e) =>
        Math.max(mx, Number(e?.attributes?.volume_in_usd) || 0), 0);
      base.sources.push(sourceRef('coingecko', liq.endpoint, {
        fetched_at_utc: liq.fetchedAt, pool_address: poolAddress,
        tx_hash: events[0]?.attributes?.tx_hash,
        block_number: events[0]?.attributes?.block_number,
        raw_excerpt: { remove_events_count: events.length,
          largest_remove_usd: base.largest_remove_usd } }));
      return { ...base, strategy: 'LIQUIDITY_EVENTS_API' };
    } catch (e) {
      return { ...base, strategy: 'FALLBACK_ANOMALOUS_TRADES',
        note: `liquidity_events failed (${e.message}); fell back to anomalous-trade sampling.` };
    }
  }
}

// Solana Token Due-Diligence Agent — zero-dependency Node server.
// Data: CoinGecko API (keyless, Demo key, or Analyst/Pro key via env/.env),
// GeckoTerminal onchain API (CoinGecko's DEX data), Solana mainnet RPC.
// The API key is read server-side only and never sent to the browser.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { scoreCoin, memo, onchainFlags, percentile, median, sparkStats, holderFlags, compareCoins, markdownReport, priceGapFlag, poolRisk, csvScreen } from './src/score.js';
import { buildEvidencePacket, deterministicBrief, verifyGroundedBrief } from './src/evidence.js';
import { CoinGeckoClient } from './src/coingecko.js';
import { auditMint } from './src/solana-audit.js';
import { WsMultiplexer } from './src/ws-multiplexer.js';

// --- .env loader (no dependency): real env vars win over .env values ---
try {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env — keyless mode */ }

const PORT = process.env.PORT || 8787;
const KEY = (process.env.COINGECKO_API_KEY || '').trim();
const TYPE = (process.env.COINGECKO_KEY_TYPE || 'pro').toLowerCase();
const GT = 'https://api.geckoterminal.com/api/v2';
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const cache = new Map(); // url -> {t, v}; stale served on upstream failure
async function getJSON(url, headers = {}, ttl = 60_000) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
      if (r.status === 429 && attempt === 0) { await new Promise(s => setTimeout(s, 1500)); continue; }
      if (!r.ok) throw new Error(`upstream ${r.status}`);
      const v = await r.json(); cache.set(url, { t: Date.now(), v }); return v;
    } catch (e) { lastErr = e; }
  }
  if (hit) return hit.v; // stale beats broken
  throw lastErr;
}
const client = new CoinGeckoClient({ apiKey: KEY, keyType: TYPE });
const mux = new WsMultiplexer({ apiKey: KEY, keyType: TYPE });
const cg = async (p, ttl = 60_000) => (await client.get(p, {}, ttl)).data;
const gt = p => getJSON(GT + p, { accept: 'application/json' }, 120_000);

const demo = JSON.parse(fs.readFileSync('data/demo-snapshot.json', 'utf8'));
async function markets(ids) {
  try {
    return { coins: await cg(`/coins/markets?vs_currency=usd&ids=${ids}&sparkline=true&price_change_percentage=24h,7d,30d`), live: true };
  } catch {
    return { coins: demo.coins.filter(c => ids.split(',').includes(c.id)), live: false,
             note: 'Live CoinGecko unavailable/rate-limited; showing labelled snapshot ' + demo.captured_at };
  }
}
async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
}
// Mint authority audit (SPL + Token-2022 extensions) via src/solana-audit.js.
async function mintAccount(address) {
  const audit = await auditMint(address, rpc);
  if (!audit) return null;
  return { mintAuthority: audit.mint_authority, freezeAuthority: audit.freeze_authority,
           decimals: audit.decimals, supply: audit.supply, owner: audit.source.raw_excerpt.owner,
           tokenProgram: audit.token_program, transferFeeBps: audit.transfer_fee_bps,
           authorityAudit: audit };
}
// GeckoTerminal DEX picture for a mint: reserve depth, pool count, FDV.
async function dexInfo(address) {
  try {
    const j = await gt(`/networks/solana/tokens/${address}`);
    const a = j.data?.attributes; if (!a) return null;
    return { reserveUsd: Number(a.total_reserve_in_usd) || null, fdvUsd: Number(a.fdv_usd) || null,
             priceUsd: Number(a.price_usd) || null, volume24hUsd: Number(a.volume_usd?.h24) || null,
             poolCount: j.data.relationships?.top_pools?.data?.length ?? null,
             coingeckoId: a.coingecko_coin_id || null, name: a.name, symbol: a.symbol };
  } catch { return null; }
}
// Holder concentration: largest token accounts vs total supply (RPC).
const holderCache = new Map();
async function holders(address) {
  const hit = holderCache.get(address);
  if (hit && Date.now() - hit.t < 600_000) return hit.v;
  try {
    // Public RPC rate-limits getTokenLargestAccounts (429): retry with backoff.
    let largest = null;
    for (let i = 0; i < 3 && !largest; i++) {
      try { largest = await rpc('getTokenLargestAccounts', [address]); }
      catch { await new Promise(r => setTimeout(r, 2000 * (i + 1))); }
    }
    if (!largest) return hit?.v ?? null;
    const supply = await rpc('getTokenSupply', [address]);
    const total = Number(supply.value.amount); if (!total) return null;
    const amounts = largest.value.map(v => Number(v.amount)).sort((a, b) => b - a);
    const pct = n => amounts.slice(0, n).reduce((a, b) => a + b, 0) / total * 100;
    const v = { top1Pct: pct(1), top10Pct: pct(10), accountsSeen: amounts.length };
    holderCache.set(address, { t: Date.now(), v }); return v;
  } catch { return null; }
}
async function solanaMintOf(coinId) {
  try {
    const j = await cg(`/coins/${coinId}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`, 600_000);
    return j.platforms?.solana || null;
  } catch { return null; }
}
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/health')
      return send(res, 200, { ok: true, version: '0.4.0', coingeckoKey: KEY ? TYPE : 'keyless', rpc: RPC, stream: mux.status(), endpoints: ['/api/diligence','/api/screen','/api/search','/api/compare','/api/trending','/api/newpools','/api/wallet','/api/liquidity','/api/stream','/api/stream/status'] });
    if (u.pathname === '/api/search') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return send(res, 400, { error: 'empty query' });
      if (MINT_RE.test(q)) {
        const [mintInfo, dex, hold, coin] = await Promise.all([
          mintAccount(q), dexInfo(q), holders(q),
          cg(`/coins/solana/contract/${q}`).catch(() => null)]);
        const id = coin?.id || dex?.coingeckoId || null;
        const gap = priceGapFlag(coin?.market_data?.current_price?.usd, dex);
        const flags = [...onchainFlags({ mintInfo, dex }), ...holderFlags(hold), ...(gap ? [gap] : [])];
        const evidence = buildEvidencePacket({ onchain: { mint: q, mintInfo, dex, holders: hold } });
        const briefCheck = verifyGroundedBrief(deterministicBrief(evidence), evidence);
        return send(res, 200, { kind: 'mint', address: q, mintInfo, dex, holders: hold, flags,
          evidence, brief: briefCheck.final_brief, briefVerified: briefCheck.ok,
          coingecko: id ? { id, name: coin?.name || dex?.name, symbol: coin?.symbol || dex?.symbol } : null,
          note: id ? 'Matched on CoinGecko; full diligence below.'
                   : 'Not listed on CoinGecko — treat as high risk; onchain data only.' });
      }
      const s = await cg('/search?query=' + encodeURIComponent(q));
      return send(res, 200, { kind: 'search', coins: (s.coins || []).slice(0, 8)
        .map(c => ({ id: c.id, name: c.name, symbol: c.symbol, rank: c.market_cap_rank, thumb: c.thumb })) });
    }
    if (u.pathname === '/api/diligence') {
      const id = (u.searchParams.get('id') || 'solana').replace(/[^a-z0-9-]/gi, '');
      const [{ coins, live, note }, peersRaw, mint] = await Promise.all([markets(id),
        cg('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=30&page=1&sparkline=true&price_change_percentage=24h,7d,30d')
          .catch(() => demo.coins),
        id === 'solana' ? null : solanaMintOf(id)]);
      const c = coins[0]; if (!c) return send(res, 404, { error: 'coin not found / not in demo snapshot' });
      const s = scoreCoin(c);
      const peerScores = peersRaw.filter(p => p.id !== c.id).map(p => scoreCoin(p).total);
      const pct = percentile(s.total, peerScores);
      // Onchain layer when the coin has a Solana mint (skip for native SOL).
      let onchain = null;
      if (mint) {
        const [mintInfo, dex, hold] = await Promise.all([mintAccount(mint), dexInfo(mint), holders(mint)]);
        onchain = { mint, mintInfo, dex, holders: hold,
          flags: [...onchainFlags({ mintInfo, dex }), ...holderFlags(hold), ...(priceGapFlag(c.current_price, dex) ? [priceGapFlag(c.current_price, dex)] : [])] };
      }
      const sources = [`https://www.coingecko.com/en/coins/${c.id}`, 'CoinGecko API /coins/markets',
          'CoinGecko API category=solana-ecosystem',
          ...(onchain ? ['GeckoTerminal API /networks/solana/tokens/{mint}', 'Solana RPC getAccountInfo (mint account)', 'Solana RPC getTokenLargestAccounts + getTokenSupply'] : [])];
      const evidence = buildEvidencePacket({ coin: c, score: s, onchain,
        mode: live ? 'LIVE' : 'ARCHIVED_REPLAY' });
      const briefCheck = verifyGroundedBrief(deterministicBrief(evidence), evidence);
      return send(res, 200, { live, note, coin: c, score: s, percentile: pct, stats: sparkStats(c.sparkline_in_7d?.price),
        evidence, brief: briefCheck.final_brief, briefVerified: briefCheck.ok,
        markdown: markdownReport(c, s, { percentile: pct, peerMedianScore: median(peerScores),
          onchainFlags: onchain?.flags, holders: onchain?.holders, sources }),
        peerMedianScore: median(peerScores), onchain,
        memo: memo(c, s, peersRaw, { percentile: pct, onchainFlags: onchain?.flags }),
        peers: peersRaw.slice(0, 8).map(p => ({ id: p.id, name: p.name, symbol: p.symbol, market_cap: p.market_cap,
          score: scoreCoin(p).total, vol_ratio: p.market_cap ? p.total_volume / p.market_cap : null })), sources });
    }
    if (u.pathname === '/api/screen') { // agent screens many tokens at once, ranked
      const ids = (u.searchParams.get('ids') ||
        'solana,bonk,jupiter-exchange-solana,raydium,pyth-network,jito-governance-token,dogwifcoin,render-token')
        .split(',').map(x => x.replace(/[^a-z0-9-]/gi, '')).filter(Boolean).slice(0, 20).join(',');
      const { coins, live, note } = await markets(ids);
      const rows = coins.map(c => { const s = scoreCoin(c);
        return { id: c.id, name: c.name, symbol: c.symbol, price: c.current_price, market_cap: c.market_cap,
                 score: s.total, grade: s.grade, verdict: s.verdict, confidence: s.confidence,
                 topFlag: s.flags.find(f => f[0] !== 'low')?.[1] || '—' }; })
        .sort((a, b) => b.score - a.score);
      if (u.searchParams.get('format') === 'csv') {
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="screen.csv"' });
        return res.end(csvScreen(rows));
      }
      return send(res, 200, { live, note, rows });
    }
    if (u.pathname === '/api/trending') { // agent discovery: what the market is watching
      const [t, g] = await Promise.all([cg('/search/trending').catch(() => null),
        cg('/global').catch(() => null)]);
      const coins = (t?.coins || []).map(x => x.item).filter(Boolean)
        .map(c => ({ id: c.id, name: c.name, symbol: c.symbol, rank: c.market_cap_rank }));
      const mcapChange = g?.data?.market_cap_change_percentage_24h_usd ?? null;
      return send(res, 200, { coins, global: g ? { totalMarketCapUsd: g.data.total_market_cap?.usd ?? null,
        btcDominancePct: g.data.market_cap_percentage?.btc ?? null, mcapChange24hPct: mcapChange } : null,
        source: 'CoinGecko API /search/trending + /global' });
    }
    if (u.pathname === '/api/compare') {
      const ids = (u.searchParams.get('ids') || 'solana,bonk').split(',')
        .map(x => x.replace(/[^a-z0-9-]/gi, '')).filter(Boolean).slice(0, 2);
      if (ids.length < 2) return send(res, 400, { error: 'need two ids' });
      const { coins, live, note } = await markets(ids.join(','));
      const a = coins.find(c => c.id === ids[0]), b = coins.find(c => c.id === ids[1]);
      if (!a || !b) return send(res, 404, { error: 'coin not found' });
      return send(res, 200, { live, note, ...compareCoins(a, b) });
    }
    if (u.pathname === '/api/newpools') { // agent scouts fresh Solana pools, traps first
      const j = await gt('/networks/solana/new_pools?page=1');
      const pools = (j.data || []).map(x => { const a = x.attributes || {};
        const mint = (x.relationships?.base_token?.data?.id || '').replace(/^solana_/, '') || null;
        const p = { name: a.name, address: a.address, mint, createdAt: a.pool_created_at,
          priceUsd: Number(a.base_token_price_usd) || null, fdvUsd: Number(a.fdv_usd) || null,
          reserveUsd: Number(a.reserve_in_usd) || null, volume24hUsd: Number(a.volume_usd?.h24) || null };
        return { ...p, ...poolRisk(p) }; })
        .sort((a, b) => b.depthScore - a.depthScore).slice(0, 15);
      return send(res, 200, { pools, source: 'GeckoTerminal API /networks/solana/new_pools (CoinGecko onchain)',
        note: 'New pools are the highest-risk corner of Solana. Depth-ranked; click a mint for the full onchain check.' });
    }
    if (u.pathname === '/api/liquidity') { // DEX-routed liquidity audit (Analyst)
      const pool = u.searchParams.get('pool') || '';
      if (!MINT_RE.test(pool)) return send(res, 400, { error: 'invalid pool address' });
      const audit = await client.auditPoolLiquidity(pool, u.searchParams.get('dex') || '');
      const evidence = buildEvidencePacket({ liquidity: audit });
      return send(res, 200, { ...audit, evidence });
    }
    if (u.pathname === '/api/stream/status') return send(res, 200, mux.status());
    if (u.pathname === '/api/stream') { // SSE fan-out of the single upstream WS
      const pool = u.searchParams.get('pool') || '';
      if (!MINT_RE.test(pool)) return send(res, 400, { error: 'invalid pool address' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache',
        connection: 'keep-alive' });
      const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      emit('status', { pool, ...mux.status() });
      const unwatch = mux.watchPool(pool, e => emit(e.channel, e));
      const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
      req.on('close', () => { clearInterval(heartbeat); unwatch(); });
      return;
    }
    if (u.pathname === '/api/wallet') {
      const a = u.searchParams.get('address') || '';
      if (!MINT_RE.test(a)) return send(res, 400, { error: 'invalid Solana address' });
      const bal = await rpc('getBalance', [a]);
      return send(res, 200, { address: a, sol: bal.value / 1e9, slot: bal.context.slot });
    }
    const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    const file = path.join('public', path.normalize(rel));
    if (!file.startsWith('public' + path.sep) && file !== path.join('public', 'index.html'))
      return send(res, 404, { error: 'not found' });
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript'
        : file.endsWith('.css') ? 'text/css' : 'text/html' });
      return res.end(fs.readFileSync(file));
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { send(res, 502, { error: String(e.message || e) }); }
}).listen(PORT, () => console.log('http://localhost:' + PORT, KEY ? `CoinGecko ${TYPE} key configured` : 'CoinGecko keyless'));

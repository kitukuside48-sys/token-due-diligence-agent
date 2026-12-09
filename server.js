// Solana Token Due-Diligence Agent — zero-dependency Node server.
// Data: CoinGecko API (keyless, Demo key, or Analyst/Pro key via env/.env),
// GeckoTerminal onchain API (CoinGecko's DEX data), Solana mainnet RPC.
// The API key is read server-side only and never sent to the browser.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { scoreCoin, memo, onchainFlags, percentile, median } from './src/score.js';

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
const BASE = KEY && TYPE === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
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
const cg = p => getJSON(BASE + p, KEY ? { [TYPE === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: KEY } : {});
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
// Mint account parsed info: mint/freeze authority, decimals, supply.
async function mintAccount(address) {
  const info = await rpc('getAccountInfo', [address, { encoding: 'jsonParsed' }]).catch(() => null);
  const parsed = info?.value?.data?.parsed?.info;
  if (!parsed) return null;
  return { mintAuthority: parsed.mintAuthority ?? null, freezeAuthority: parsed.freezeAuthority ?? null,
           decimals: parsed.decimals, supply: parsed.supply, owner: info.value.owner };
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
async function solanaMintOf(coinId) {
  try {
    const j = await getJSON(BASE + `/coins/${coinId}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
      KEY ? { [TYPE === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: KEY } : {}, 600_000);
    return j.platforms?.solana || null;
  } catch { return null; }
}
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/health')
      return send(res, 200, { ok: true, coingeckoKey: KEY ? TYPE : 'keyless', rpc: RPC });
    if (u.pathname === '/api/search') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return send(res, 400, { error: 'empty query' });
      if (MINT_RE.test(q)) {
        const [mintInfo, dex, coin] = await Promise.all([
          mintAccount(q), dexInfo(q),
          cg(`/coins/solana/contract/${q}`).catch(() => null)]);
        const id = coin?.id || dex?.coingeckoId || null;
        const flags = onchainFlags({ mintInfo, dex });
        return send(res, 200, { kind: 'mint', address: q, mintInfo, dex, flags,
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
        const [mintInfo, dex] = await Promise.all([mintAccount(mint), dexInfo(mint)]);
        onchain = { mint, mintInfo, dex, flags: onchainFlags({ mintInfo, dex }) };
      }
      return send(res, 200, { live, note, coin: c, score: s, percentile: pct,
        peerMedianScore: median(peerScores), onchain,
        memo: memo(c, s, peersRaw, { percentile: pct, onchainFlags: onchain?.flags }),
        peers: peersRaw.slice(0, 8).map(p => ({ id: p.id, name: p.name, symbol: p.symbol, market_cap: p.market_cap,
          score: scoreCoin(p).total, vol_ratio: p.market_cap ? p.total_volume / p.market_cap : null })),
        sources: [`https://www.coingecko.com/en/coins/${c.id}`, 'CoinGecko API /coins/markets',
          'CoinGecko API category=solana-ecosystem',
          ...(onchain ? ['GeckoTerminal API /networks/solana/tokens/{mint}', 'Solana RPC getAccountInfo (mint account)'] : [])] });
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
      return send(res, 200, { live, note, rows });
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

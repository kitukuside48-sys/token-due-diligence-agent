#!/usr/bin/env node
// CLI agent: the same diligence brain, headless. Examples:
//   node agent.js bonk                  one-token memo
//   node agent.js screen solana,bonk    ranked basket
//   node agent.js newpools              scout fresh Solana pools
//   node agent.js watch solana,bonk --interval 300 --rounds 12
// Watch mode re-scores on an interval and prints an ALERT line only when a
// score moves >=5 points or a new red flag appears — the agent acts on its
// own, humans read alerts. State persists in .agent-state.json.
import fs from 'node:fs';
import { scoreCoin, memo, poolRisk, scoreDiff } from './src/score.js';

try {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* keyless */ }
const KEY = (process.env.COINGECKO_API_KEY || '').trim();
const TYPE = (process.env.COINGECKO_KEY_TYPE || 'pro').toLowerCase();
const BASE = KEY && TYPE === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
const headers = KEY ? { [TYPE === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: KEY } : {};
const demo = JSON.parse(fs.readFileSync('data/demo-snapshot.json', 'utf8'));

async function markets(ids) {
  try {
    const r = await fetch(`${BASE}/coins/markets?vs_currency=usd&ids=${ids}&sparkline=true&price_change_percentage=24h,7d,30d`,
      { headers, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error('upstream ' + r.status);
    return { coins: await r.json(), live: true };
  } catch {
    return { coins: demo.coins.filter(c => ids.split(',').includes(c.id)), live: false };
  }
}
const flagTexts = s => s.flags.filter(f => f[0] !== 'low').map(f => f[1]);

async function diligence(id) {
  const { coins, live } = await markets(id);
  const c = coins[0]; if (!c) { console.error('not found:', id); process.exitCode = 1; return; }
  const s = scoreCoin(c);
  console.log(`# ${c.name} (${c.symbol.toUpperCase()}) — ${live ? 'live CoinGecko' : '⚠ snapshot ' + demo.captured_at}`);
  for (const line of memo(c, s)) console.log(line);
}
async function screen(ids) {
  const { coins, live } = await markets(ids);
  const rows = coins.map(c => ({ c, s: scoreCoin(c) })).sort((a, b) => b.s.total - a.s.total);
  console.log(`screen (${live ? 'live' : 'snapshot'}) — ranked by due-diligence score`);
  rows.forEach(({ c, s }, i) => console.log(
    `${String(i + 1).padStart(2)}. ${c.symbol.toUpperCase().padEnd(6)} ${String(s.total).padStart(5)} ${s.grade}  ${s.flags.find(f => f[0] !== 'low')?.[1] || '—'}`));
  return rows;
}
async function newpools() {
  const r = await fetch('https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1',
    { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) { console.error('GeckoTerminal upstream', r.status); process.exitCode = 1; return; }
  const j = await r.json();
  const pools = (j.data || []).map(x => { const a = x.attributes || {};
    const p = { name: a.name, reserveUsd: Number(a.reserve_in_usd) || null,
      fdvUsd: Number(a.fdv_usd) || null, volume24hUsd: Number(a.volume_usd?.h24) || null };
    return { ...p, ...poolRisk(p) }; }).sort((a, b) => b.depthScore - a.depthScore).slice(0, 15);
  console.log('new Solana pools (GeckoTerminal) — depth-ranked, traps flagged');
  pools.forEach((p, i) => console.log(
    `${String(i + 1).padStart(2)}. ${(p.name || '?').slice(0, 34).padEnd(34)} depth ${String(p.depthScore).padStart(3)}  reserve $${Math.round(p.reserveUsd || 0).toLocaleString()}  ${p.topFlag}`));
}
async function watch(ids, intervalSec, rounds) {
  const stateFile = '.agent-state.json';
  let state = {}; try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first run */ }
  for (let round = 1; round <= rounds; round++) {
    const { coins, live } = await markets(ids);
    for (const c of coins) {
      const s = scoreCoin(c);
      const curr = { score: s.total, flags: flagTexts(s) };
      const d = scoreDiff(state[c.id], curr);
      const stamp = new Date().toISOString();
      if (!d) console.log(`${stamp} ${c.symbol.toUpperCase()} baseline ${s.total} (${s.grade})${live ? '' : ' [snapshot]'}`);
      else if (d.alert) console.log(`${stamp} ALERT ${c.symbol.toUpperCase()} score ${d.from} -> ${d.to} (${d.delta >= 0 ? '+' : ''}${d.delta})` +
        (d.newFlags.length ? ' new flags: ' + d.newFlags.join(' ') : ''));
      else console.log(`${stamp} ${c.symbol.toUpperCase()} ${s.total} (${d.delta >= 0 ? '+' : ''}${d.delta}) no alert`);
      state[c.id] = curr;
    }
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
    if (round < rounds) await new Promise(r => setTimeout(r, intervalSec * 1000));
  }
}
const [cmd, arg, ...rest] = process.argv.slice(2);
const opt = (name, dflt) => { const i = rest.indexOf(name); return i >= 0 ? Number(rest[i + 1]) : dflt; };
if (cmd === 'screen') await screen(arg || 'solana,bonk,jupiter-exchange-solana,raydium,pyth-network,dogwifcoin');
else if (cmd === 'newpools') await newpools();
else if (cmd === 'watch') await watch(arg || 'solana,bonk', opt('--interval', 300), opt('--rounds', 1));
else if (cmd && cmd !== 'help') await diligence(cmd === 'diligence' ? (arg || 'solana') : cmd);
else console.log('usage: node agent.js <coin-id> | screen [ids] | newpools | watch [ids] [--interval sec] [--rounds n]');

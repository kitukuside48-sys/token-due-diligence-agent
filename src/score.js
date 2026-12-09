// Due-diligence scoring v2. Every input is a CoinGecko / GeckoTerminal /
// Solana RPC field; every output carries the figure it came from so the
// memo can link back to source data. Pure functions, unit-tested.
const clamp = (x, a = 0, b = 100) => Math.max(a, Math.min(b, x));
const logScale = (x, lo, hi) => x > 0 ? clamp((Math.log10(x) - lo) / (hi - lo) * 100) : 0;
const num = x => (typeof x === 'number' && Number.isFinite(x)) ? x : null;

export const WEIGHTS = { liquidity: .22, size: .16, dilution: .16, supply: .12, stability: .12, momentum: .12, drawdown: .10 };

export function volatility(spark = []) {
  const p = spark.filter(x => x > 0); if (p.length < 3) return null;
  const r = []; for (let i = 1; i < p.length; i++) r.push(Math.log(p[i] / p[i - 1]));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length) * Math.sqrt(24 * 365) * 100;
}
export function maxDrawdown(spark = []) {
  const p = spark.filter(x => x > 0); if (p.length < 3) return null;
  let peak = p[0], dd = 0;
  for (const v of p) { peak = Math.max(peak, v); dd = Math.max(dd, (peak - v) / peak * 100); }
  return dd;
}
export const grade = t => t >= 85 ? 'A' : t >= 70 ? 'B' : t >= 55 ? 'C' : t >= 40 ? 'D' : 'F';
export const verdict = t => t >= 70 ? 'passes first screen — proceed to holder/security review'
  : t >= 50 ? 'watchlist — resolve flags before sizing' : 'fails first screen — avoid until structure improves';

export function scoreCoin(c) {
  const volRatio = c.market_cap ? c.total_volume / c.market_cap : 0;
  const fdvRatio = c.market_cap && c.fully_diluted_valuation ? c.fully_diluted_valuation / c.market_cap : null;
  const circRatio = c.total_supply ? c.circulating_supply / c.total_supply : null;
  const spark = c.sparkline_in_7d?.price;
  const vol = volatility(spark), dd = maxDrawdown(spark);
  const ch24 = num(c.price_change_percentage_24h), ch7 = num(c.price_change_percentage_7d_in_currency),
        ch30 = num(c.price_change_percentage_30d_in_currency);
  const mom = (ch24 ?? 0) * .2 + (ch7 ?? 0) * .5 + (ch30 ?? 0) * .3;
  const known = [c.market_cap, c.total_volume, c.fully_diluted_valuation, circRatio, vol, ch7, dd]
    .filter(v => v != null && v !== 0).length;
  const parts = {
    liquidity: { score: logScale(volRatio, -3, -0.3), weight: WEIGHTS.liquidity, figure: `24h volume / market cap = ${(volRatio * 100).toFixed(2)}%` },
    size: { score: logScale(c.market_cap, 6, 11), weight: WEIGHTS.size, figure: `market cap rank #${c.market_cap_rank ?? '—'}` },
    dilution: { score: fdvRatio ? clamp(100 - (fdvRatio - 1) * 45) : 50, weight: WEIGHTS.dilution, figure: fdvRatio ? `FDV / market cap = ${fdvRatio.toFixed(2)}×` : 'FDV unavailable (scored neutral)' },
    supply: { score: circRatio == null ? 50 : clamp(circRatio * 100), weight: WEIGHTS.supply, figure: circRatio == null ? 'supply unavailable (scored neutral)' : `${(circRatio * 100).toFixed(1)}% of supply circulating` },
    stability: { score: vol == null ? 50 : clamp(100 - vol / 2.2), weight: WEIGHTS.stability, figure: vol == null ? 'volatility unavailable (scored neutral)' : `7d sparkline annualised vol ≈ ${vol.toFixed(0)}%` },
    momentum: { score: clamp(50 + mom * 1.1), weight: WEIGHTS.momentum, figure: `blended momentum ${mom >= 0 ? '+' : ''}${mom.toFixed(1)}% (24h ${ch24?.toFixed(1) ?? '—'}% · 7d ${ch7?.toFixed(1) ?? '—'}% · 30d ${ch30?.toFixed(1) ?? '—'}%)` },
    drawdown: { score: dd == null ? 50 : clamp(100 - dd * 2.2), weight: WEIGHTS.drawdown, figure: dd == null ? 'drawdown unavailable (scored neutral)' : `worst peak-to-trough in 7d sparkline = −${dd.toFixed(1)}%` },
  };
  const total = Object.values(parts).reduce((a, v) => a + v.score * v.weight, 0);
  const flags = [];
  if (volRatio < 0.005) flags.push(['high', 'Thin trading: 24h volume under 0.5% of market cap — exits may move price.']);
  if (volRatio > 1) flags.push(['medium', `Volume exceeds market cap (${(volRatio * 100).toFixed(0)}%) — churn/wash-trading suspicion.`]);
  if (fdvRatio > 2.5) flags.push(['high', `Heavy future dilution: FDV is ${fdvRatio.toFixed(1)}× market cap.`]);
  if (circRatio != null && circRatio < 0.35) flags.push(['medium', `Only ${(circRatio * 100).toFixed(0)}% of supply circulating — unlock overhang risk.`]);
  if (vol > 180) flags.push(['medium', `Extreme volatility ≈ ${vol.toFixed(0)}% annualised (7d sparkline).`]);
  if (dd > 35) flags.push(['medium', `−${dd.toFixed(0)}% peak-to-trough inside 7 days — fragile bid.`]);
  if ((ch30 ?? 0) > 120) flags.push(['medium', 'Up over 120% in 30d — momentum entry risk.']);
  if ((c.ath_change_percentage ?? -100) > -5 && (ch30 ?? 0) > 50) flags.push(['medium', 'Within 5% of all-time high after a >50% 30d run — euphoria zone.']);
  if ((c.ath_change_percentage ?? 0) < -90) flags.push(['medium', `Down ${Math.abs(c.ath_change_percentage).toFixed(0)}% from ATH — check whether the project is still alive.`]);
  if (c.market_cap && c.market_cap < 1e6) flags.push(['high', 'Market cap under $1M — manipulation and delisting risk.']);
  if (!flags.length) flags.push(['low', 'No structural red flags in market data. Holder/security checks still required.']);
  const t = Math.round(total * 10) / 10;
  return { total: t, grade: grade(t), verdict: verdict(t), confidence: Math.round(known / 7 * 100),
           parts, flags, volRatio, fdvRatio, circRatio, vol, drawdown7d: dd };
}

// Onchain checks from Solana RPC mint account + GeckoTerminal (CoinGecko's
// onchain API): authorities that can inflate/freeze, DEX reserve depth.
export function onchainFlags({ mintInfo, dex } = {}) {
  const flags = [];
  if (mintInfo) {
    if (mintInfo.mintAuthority) flags.push(['high', 'Mint authority still active — supply can be inflated by the authority key.']);
    else flags.push(['low', 'Mint authority renounced — supply cannot be inflated.']);
    if (mintInfo.freezeAuthority) flags.push(['medium', 'Freeze authority still active — token accounts can be frozen.']);
    else flags.push(['low', 'Freeze authority renounced — accounts cannot be frozen.']);
  }
  if (dex?.reserveUsd != null) {
    if (dex.reserveUsd < 50_000) flags.push(['high', `DEX reserve only $${Math.round(dex.reserveUsd).toLocaleString()} — a small sell can crash the price.`]);
    else if (dex.reserveUsd < 250_000) flags.push(['medium', `DEX reserve $${Math.round(dex.reserveUsd).toLocaleString()} — shallow exit liquidity.`]);
    else flags.push(['low', `DEX reserve $${Math.round(dex.reserveUsd).toLocaleString()} across ${dex.poolCount ?? '—'} top pools.`]);
  }
  return flags;
}

export function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; }
export function percentile(value, population) {
  if (!population.length) return null;
  return Math.round(population.filter(v => v < value).length / population.length * 100);
}
export function memo(c, s, peers = [], extra = {}) {
  const peerVol = median(peers.map(p => p.market_cap ? p.total_volume / p.market_cap : 0).filter(Boolean));
  const lines = [
    `${c.name} (${c.symbol.toUpperCase()}) scores ${s.total}/100 (grade ${s.grade}, data confidence ${s.confidence}%) on market-structure due diligence${extra.percentile != null ? ` — better than ${extra.percentile}% of scored Solana-ecosystem peers` : ''}.`,
    `Liquidity: ${s.parts.liquidity.figure}${peerVol ? ` vs Solana-ecosystem peer median ${(peerVol * 100).toFixed(2)}%` : ''}.`,
    `Dilution: ${s.parts.dilution.figure}; ${s.parts.supply.figure}.`,
    `Risk: ${s.flags.map(f => f[1]).join(' ')}`,
  ];
  if (extra.onchainFlags?.length) lines.push(`Onchain: ${extra.onchainFlags.map(f => f[1]).join(' ')}`);
  lines.push(`Verdict: ${s.verdict}.`);
  return lines;
}

// 7d sparkline behaviour stats: how often it rises, worst/best hour, drift.
export function sparkStats(spark = []) {
  const p = spark.filter(x => x > 0); if (p.length < 3) return null;
  const r = []; for (let i = 1; i < p.length; i++) r.push((p[i] / p[i - 1] - 1) * 100);
  return { points: p.length, change7dPct: (p.at(-1) / p[0] - 1) * 100,
    upSharePct: r.filter(x => x > 0).length / r.length * 100,
    bestHourPct: Math.max(...r), worstHourPct: Math.min(...r),
    rangePct: (Math.max(...p) / Math.min(...p) - 1) * 100 };
}
// Holder concentration from Solana RPC getTokenLargestAccounts + supply.
// Top accounts include LP/vaults, so wording stays "largest accounts".
export function holderFlags(h) {
  if (!h || h.top10Pct == null) return [];
  const f = [];
  if (h.top1Pct > 25) f.push(['high', `Largest account holds ${h.top1Pct.toFixed(1)}% of supply — single-wallet dump risk (verify it is an LP/vault, not a person).`]);
  else if (h.top1Pct > 10) f.push(['medium', `Largest account holds ${h.top1Pct.toFixed(1)}% of supply — check whether it is an LP/vault.`]);
  if (h.top10Pct > 60) f.push(['high', `Top 10 accounts hold ${h.top10Pct.toFixed(1)}% of supply — extreme concentration.`]);
  else if (h.top10Pct > 40) f.push(['medium', `Top 10 accounts hold ${h.top10Pct.toFixed(1)}% of supply — concentrated.`]);
  else f.push(['low', `Top 10 accounts hold ${h.top10Pct.toFixed(1)}% of supply — reasonably distributed.`]);
  return f;
}
// Head-to-head: winner per dimension + overall, for /api/compare.
export function compareCoins(a, b) {
  const sa = scoreCoin(a), sb = scoreCoin(b);
  const dims = Object.keys(WEIGHTS).map(k => ({ dim: k,
    a: Math.round(sa.parts[k].score), b: Math.round(sb.parts[k].score),
    winner: sa.parts[k].score === sb.parts[k].score ? 'tie' : sa.parts[k].score > sb.parts[k].score ? a.symbol : b.symbol }));
  return { a: { id: a.id, name: a.name, symbol: a.symbol, score: sa.total, grade: sa.grade, verdict: sa.verdict, flags: sa.flags },
           b: { id: b.id, name: b.name, symbol: b.symbol, score: sb.total, grade: sb.grade, verdict: sb.verdict, flags: sb.flags },
           dims, winner: sa.total === sb.total ? 'tie' : sa.total > sb.total ? a.symbol : b.symbol,
           margin: Math.abs(Math.round((sa.total - sb.total) * 10) / 10) };
}
export function markdownReport(c, s, extra = {}) {
  const L = [`# Due diligence: ${c.name} (${c.symbol.toUpperCase()})`, '',
    `**Score ${s.total}/100 · grade ${s.grade} · data confidence ${s.confidence}%**`,
    extra.percentile != null ? `Better than ${extra.percentile}% of scored Solana-ecosystem peers (median ${extra.peerMedianScore}).` : '',
    `Verdict: ${s.verdict}.`, '', '## Score breakdown', '',
    '| Dimension | Score | Weight | Figure |', '|---|---|---|---|',
    ...Object.entries(s.parts).map(([k, v]) => `| ${k} | ${v.score.toFixed(0)} | ${Math.round(v.weight * 100)}% | ${v.figure} |`),
    '', '## Red flags', '', ...s.flags.map(f => `- **${f[0].toUpperCase()}** ${f[1]}`)];
  if (extra.onchainFlags?.length) L.push('', '## Onchain (Solana RPC + GeckoTerminal)', '',
    ...extra.onchainFlags.map(f => `- **${f[0].toUpperCase()}** ${f[1]}`));
  if (extra.holders) L.push('', `Largest account ${extra.holders.top1Pct?.toFixed(1)}% of supply · top 10 ${extra.holders.top10Pct?.toFixed(1)}% (Solana RPC getTokenLargestAccounts).`);
  L.push('', '## Sources', '', ...(extra.sources || []).map(x => `- ${x}`),
    '', '_First screen only, not financial advice._');
  return L.filter(x => x !== '').join('\n') + '\n';
}

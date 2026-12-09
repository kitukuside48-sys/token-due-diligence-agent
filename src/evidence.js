// Evidence packets + grounded-brief guard.
//
// Idea adapted (not copied) from an external design spec the user pasted:
// every number an LLM may repeat is pre-formatted once as `display_value`,
// cited as [cite:metric_id], and checked deterministically. Any uncited
// numeric literal fails verification and the caller falls back to a
// template brief built only from the packet. Pure functions, unit-tested.
import { createHash } from 'node:crypto';

const finite = x => (typeof x === 'number' && Number.isFinite(x)) ? x : null;

export const fmt = {
  usd(n) {
    if (finite(n) == null) return 'unknown';
    const a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
    if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(2)}K`;
    return `${s}$${a.toFixed(a < 1 ? 6 : 2)}`;
  },
  pct(n, digits = 2) { return finite(n) == null ? 'unknown' : `${n.toFixed(digits)}%`; },
  signedPct(n, digits = 2) {
    return finite(n) == null ? 'unknown' : `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`;
  },
  bps(n) { return finite(n) == null ? 'unknown' : `${n > 0 ? '+' : ''}${Math.round(n)} bps`; },
  score(n) { return finite(n) == null ? 'unknown' : `${Math.round(n * 10) / 10}/100`; },
  count(n) { return finite(n) == null ? 'unknown' : String(Math.round(n)); },
};

export function sourceRef(provider, endpoint, extra = {}) {
  return { provider, endpoint, fetched_at_utc: extra.fetched_at_utc || new Date().toISOString(),
    ...(extra.pool_address ? { pool_address: extra.pool_address } : {}),
    ...(extra.mint_address ? { mint_address: extra.mint_address } : {}),
    ...(extra.tx_hash ? { tx_hash: extra.tx_hash } : {}),
    ...(extra.block_number != null ? { block_number: extra.block_number } : {}),
    raw_excerpt: extra.raw_excerpt || {} };
}

function metric(metrics, id, label, raw, display, sources, formula) {
  if (raw == null || (typeof raw === 'number' && !Number.isFinite(raw))) return;
  metrics[id] = { metric_id: id, label, raw_value: raw, display_value: display,
    ...(formula ? { formula } : {}), sources };
}

// Build a packet from whatever layers are present (market score, onchain
// audit, DEX picture, holders, liquidity audit). Missing layers simply
// produce no metric — never a fabricated zero.
export function buildEvidencePacket({ coin = null, score = null, onchain = null,
  liquidity = null, mode = 'LIVE', fetchedAt = null } = {}) {
  const at = fetchedAt || new Date().toISOString();
  const metrics = {};
  const cgSrc = ep => [sourceRef('coingecko', ep, { fetched_at_utc: at })];
  const gtSrc = [sourceRef('geckoterminal', '/networks/solana/tokens/{mint}', { fetched_at_utc: at,
    mint_address: onchain?.mint })];
  const rpcSrc = [sourceRef('solana_rpc', 'RPC:getAccountInfo', { fetched_at_utc: at,
    mint_address: onchain?.mint })];

  if (coin) {
    metric(metrics, 'price_usd', 'Price', finite(coin.current_price), fmt.usd(coin.current_price), cgSrc('/coins/markets'));
    metric(metrics, 'market_cap_usd', 'Market cap', finite(coin.market_cap), fmt.usd(coin.market_cap), cgSrc('/coins/markets'));
    metric(metrics, 'volume_24h_usd', '24h volume', finite(coin.total_volume), fmt.usd(coin.total_volume), cgSrc('/coins/markets'));
    metric(metrics, 'change_24h_pct', '24h change', finite(coin.price_change_percentage_24h),
      fmt.signedPct(coin.price_change_percentage_24h), cgSrc('/coins/markets'));
  }
  if (score) {
    metric(metrics, 'diligence_score', 'Diligence score', finite(score.total), fmt.score(score.total),
      cgSrc('/coins/markets'), 'weighted market-structure model (src/score.js)');
    metric(metrics, 'data_confidence_pct', 'Data confidence', finite(score.confidence),
      fmt.pct(score.confidence, 0), cgSrc('/coins/markets'));
    if (finite(score.volRatio) != null)
      metric(metrics, 'volume_mcap_pct', '24h volume / market cap', score.volRatio * 100,
        fmt.pct(score.volRatio * 100), cgSrc('/coins/markets'), 'total_volume / market_cap * 100');
  }
  const dex = onchain?.dex, hold = onchain?.holders, audit = onchain?.mintInfo?.authorityAudit;
  if (dex) {
    metric(metrics, 'dex_reserve_usd', 'DEX reserve', finite(dex.reserveUsd), fmt.usd(dex.reserveUsd), gtSrc);
    metric(metrics, 'dex_pool_count', 'Top pools', finite(dex.poolCount), fmt.count(dex.poolCount), gtSrc);
    if (finite(dex.reserveUsd) != null && dex.fdvUsd > 0)
      metric(metrics, 'reserve_fdv_pct', 'Reserve / FDV', dex.reserveUsd / dex.fdvUsd * 100,
        fmt.pct(dex.reserveUsd / dex.fdvUsd * 100), gtSrc, 'reserve_usd / fdv_usd * 100');
  }
  if (hold) {
    metric(metrics, 'top1_holder_pct', 'Largest account share', finite(hold.top1Pct), fmt.pct(hold.top1Pct, 1),
      [sourceRef('solana_rpc', 'RPC:getTokenLargestAccounts+getTokenSupply', { fetched_at_utc: at, mint_address: onchain?.mint })]);
    metric(metrics, 'top10_holder_pct', 'Top 10 accounts share', finite(hold.top10Pct), fmt.pct(hold.top10Pct, 1),
      [sourceRef('solana_rpc', 'RPC:getTokenLargestAccounts+getTokenSupply', { fetched_at_utc: at, mint_address: onchain?.mint })]);
  }
  if (audit) {
    metric(metrics, 'transfer_fee_bps', 'Token-2022 transfer fee', finite(audit.transfer_fee_bps),
      fmt.bps(audit.transfer_fee_bps), rpcSrc);
  }
  if (liquidity) {
    const src = liquidity.sources?.length ? liquidity.sources : cgSrc('/onchain/networks/solana/pools/{pool}/trades');
    metric(metrics, 'anomalous_trades', 'Anomalous trades in sample', finite(liquidity.anomalous_trades_count),
      fmt.count(liquidity.anomalous_trades_count), src);
    metric(metrics, 'sampled_trades', 'Trades sampled', finite(liquidity.total_sampled_trades),
      fmt.count(liquidity.total_sampled_trades), src);
    metric(metrics, 'liquidity_remove_events', 'Liquidity remove events', finite(liquidity.remove_events_count),
      fmt.count(liquidity.remove_events_count), src);
    metric(metrics, 'largest_remove_usd', 'Largest liquidity removal', finite(liquidity.largest_remove_usd),
      fmt.usd(liquidity.largest_remove_usd), src);
  }

  // Risk is the inverse of the diligence score, escalated by authority flags.
  let risk = score ? Math.round((100 - score.total) * 10) / 10 : null;
  const authFlags = audit?.flags || [];
  if (risk != null && authFlags.includes('ACTIVE_MINT_AUTHORITY')) risk = Math.max(risk, 70);
  if (risk != null && authFlags.some(f => f.startsWith('HIGH_TRANSFER_FEE'))) risk = Math.max(risk, 60);
  const level = risk == null ? 'CAUTION' : risk >= 65 ? 'BLOCK' : risk >= 40 ? 'CAUTION' : 'SAFE';

  const body = { created_at_utc: at, mode, coin_id: coin?.id || null,
    mint_address: onchain?.mint || null, risk_score: risk, risk_level: level,
    metrics, authority_audit: audit || null, attribution: 'Powered by CoinGecko API' };
  body.packet_id = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
  return body;
}

// Structural numbers that are prose, not metrics: time windows, protocol
// names, list numbering. Stripped before the uncited-literal scan so they
// never false-positive (the spec's allowlist, extended with 15m/1h/6h/30d).
const STRUCTURAL = [
  /\bToken-2022\b/gi, /\bx402\b/gi, /\bTop\s*10\b/gi, /\bDAMM\s*v2\b/gi,
  /\b(?:5m|15m|30m|1h|6h|24h|7d|30d)\b/gi,
  /(?:^|\n)\s*\d+\.\s+/g,
];
const NUMERIC_LITERAL = /\$[\d,]+(?:\.\d+)?[KMB]?|[+-]?\d+(?:\.\d+)?\s*(?:%|bps|x\b)|[+-]?\d+\.\d+|\b\d{1,3}(?:,\d{3})+\b|\b\d+\b/gi;

export function verifyGroundedBrief(text, packet) {
  const violations = [];
  const citeRe = /\[cite:([a-z0-9_]+)\]/gi;
  const masked = [...String(text)];
  let m;
  while ((m = citeRe.exec(text)) !== null) {
    const metric = packet.metrics[m[1]];
    if (!metric) { violations.push(`unknown citation [cite:${m[1]}]`); continue; }
    // The exact display_value must appear shortly before its citation.
    const from = Math.max(0, m.index - (metric.display_value.length + 32));
    const at = text.lastIndexOf(metric.display_value, m.index);
    if (at < from) {
      violations.push(`[cite:${m[1]}] not preceded by exact display_value "${metric.display_value}"`);
      continue;
    }
    for (let i = at; i < at + metric.display_value.length; i++) masked[i] = ' ';
    for (let i = m.index; i < m.index + m[0].length; i++) masked[i] = ' ';
  }
  let residual = masked.join('');
  for (const re of STRUCTURAL) residual = residual.replace(re, s => ' '.repeat(s.length));
  const uncited = residual.match(NUMERIC_LITERAL);
  if (uncited?.length) violations.push(`uncited numeric literals: ${[...new Set(uncited)].join(', ')}`);

  if (violations.length)
    return { ok: false, violations, final_brief: deterministicBrief(packet), used_deterministic_fallback: true };
  const trimmed = String(text).trim();
  return { ok: true, violations: [], used_deterministic_fallback: false,
    final_brief: trimmed.includes(packet.attribution) ? trimmed : `${trimmed}\n\n${packet.attribution}` };
}

// Template brief: only packet display_values, each cited. Always verifies
// (labels are digit-free by construction; risk level is a word).
export function deterministicBrief(packet) {
  const lines = Object.values(packet.metrics)
    .map(x => `- ${x.label}: ${x.display_value} [cite:${x.metric_id}]`);
  const auth = packet.authority_audit
    ? (packet.authority_audit.is_safe_authorities
        ? 'Solana authority audit passed (mint and freeze revoked, no high transfer fee).'
        : `Solana authority audit flags: ${packet.authority_audit.flags.join(', ')}.`)
    : 'Solana authority audit not available for this asset.';
  return [`Verdict: ${packet.risk_level}.`, ...lines, auth, '', packet.attribution].join('\n');
}

export function constrainedPrompt(packet) {
  const allowed = Object.values(packet.metrics)
    .map(x => `- ${x.metric_id}: "${x.display_value}" (${x.label})`).join('\n');
  return [
    'You are a strictly grounded Solana token due-diligence writer.',
    'Rules:',
    '1. State only numbers from ALLOWED_METRICS. Copy each display_value verbatim,',
    '   immediately followed by its citation, e.g. "$48.21K [cite:dex_reserve_usd]".',
    '2. Never compute, re-round, or estimate a number that is not listed.',
    '3. Structural tokens (24h, 5m, Token-2022, x402, Top 10) need no citation.',
    '4. Keep it under 120 words and end with: Powered by CoinGecko API.',
    '', 'ALLOWED_METRICS:', allowed || '(none — say data is unavailable, invent nothing)',
  ].join('\n');
}

const $ = s => document.querySelector(s);
const fmt = n => n == null ? '—' : '$' + Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(n);
const fmtPrice = n => n == null ? '—' : '$' + (n >= 0.01 ? n.toLocaleString('en', { maximumFractionDigits: 4 })
  : n.toPrecision(3));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const presets = [['solana', 'SOL'], ['bonk', 'BONK'], ['jupiter-exchange-solana', 'JUP'], ['raydium', 'RAY'], ['pyth-network', 'PYTH'], ['dogwifcoin', 'WIF']];
$('#chips').innerHTML = presets.map(p => `<button data-id="${p[0]}">${p[1]}</button>`).join('')
  + '<button id="screen">⚖ Screen Solana majors</button><button id="trending">🔥 Trending on CoinGecko</button>'
  + '<button id="pools">🌱 New Solana pools</button><button id="watch">★ Watchlist</button>';
document.querySelectorAll('#chips button[data-id]').forEach(b => b.onclick = () => run(b.dataset.id));
$('#screen').onclick = screen;
$('#trending').onclick = trending;
$('#watch').onclick = watchlist;
$('#pools').onclick = newpools;
const lastScores = () => JSON.parse(localStorage.getItem('scores') || '{}');
const deltaTag = (id, score) => { const prev = lastScores()[id];
  return prev == null || prev === score ? '' : ` <span class="${score > prev ? 'up' : 'down'}">${score > prev ? '▲' : '▼'} ${Math.abs(Math.round((score - prev) * 10) / 10)} since last check</span>`; };
async function newpools() {
  $('#status').textContent = 'Agent scouting fresh Solana pools on GeckoTerminal…'; $('#results').innerHTML = '';
  const d = await (await fetch('/api/newpools')).json().catch(() => ({}));
  if (!d.pools?.length) { $('#status').textContent = d.error || 'New pools unavailable.'; return; }
  $('#status').textContent = d.note;
  $('#out').innerHTML = `<section class="card"><h3>🌱 New Solana pools — depth-ranked, traps flagged (click a mint for onchain check)</h3>
  <table><tr><th>#</th><th>Pool</th><th>Depth</th><th>Reserve</th><th>FDV</th><th>24h vol</th><th>Top flag</th></tr>
  ${d.pools.map((x, i) => `<tr class="${x.mint ? 'clickable' : ''}" data-mint="${esc(x.mint || '')}"><td>${i + 1}</td>
    <td>${esc(x.name || '?')}</td><td><b>${x.depthScore}</b></td><td>${fmt(x.reserveUsd)}</td>
    <td>${fmt(x.fdvUsd)}</td><td>${fmt(x.volume24hUsd)}</td><td class="muted">${esc(x.topFlag)}</td></tr>`).join('')}
  </table><p class="muted">Source: ${esc(d.source)}. New pool ≠ opportunity — most die; diligence decides.</p></section>`;
  document.querySelectorAll('tr[data-mint]').forEach(tr => { if (tr.dataset.mint) tr.onclick = () => mint(tr.dataset.mint); });
}
const watchIds = () => JSON.parse(localStorage.getItem('watch') || '["solana","bonk"]');
async function trending() {
  $('#status').textContent = 'Agent scanning CoinGecko trending + global market…'; $('#results').innerHTML = '';
  const d = await (await fetch('/api/trending')).json().catch(() => ({}));
  if (!d.coins?.length) { $('#status').textContent = d.error || 'Trending unavailable (rate limit?)'; return; }
  const g = d.global;
  $('#status').textContent = g ? `Global mcap ${fmt(g.totalMarketCapUsd)} (${g.mcapChange24hPct?.toFixed(2)}% 24h) · BTC dominance ${g.btcDominancePct?.toFixed(1)}%` : '';
  $('#out').innerHTML = `<section class="card"><h3>🔥 Trending searches on CoinGecko — click to run diligence</h3>
  <table><tr><th>#</th><th>Token</th><th>Rank</th></tr>
  ${d.coins.map((c, i) => `<tr class="clickable" data-id="${esc(c.id)}"><td>${i + 1}</td>
    <td>${esc(c.name)} (${esc(c.symbol.toUpperCase())})</td><td>#${c.rank ?? '—'}</td></tr>`).join('')}
  </table><p class="muted">Source: CoinGecko /search/trending + /global. Trending = attention, not quality — diligence decides.</p></section>`;
  document.querySelectorAll('tr.clickable').forEach(tr => tr.onclick = () => run(tr.dataset.id));
}
async function watchlist() {
  const ids = watchIds();
  if (!ids.length) { $('#status').textContent = 'Watchlist empty — star a token from its report.'; return; }
  $('#status').textContent = 'Screening your watchlist…';
  const d = await (await fetch('/api/screen?ids=' + ids.join(','))).json().catch(() => ({}));
  if (!d.rows) { $('#status').textContent = d.error || 'Watchlist screen failed.'; return; }
  $('#status').textContent = d.live ? 'Live CoinGecko data' : '⚠ ' + (d.note || 'demo snapshot');
  $('#out').innerHTML = `<section class="card"><h3>★ Watchlist — ranked (click a row for full report)</h3>
  <table><tr><th>#</th><th>Token</th><th>Score</th><th>Grade</th><th>Market cap</th><th>Top flag</th></tr>
  ${d.rows.map((r, i) => `<tr class="clickable" data-id="${esc(r.id)}"><td>${i + 1}</td>
    <td>${esc(r.name)} (${esc(r.symbol.toUpperCase())})</td><td><b>${r.score}</b></td>
    <td><span class="grade ${r.grade}" style="font-size:15px;margin:0">${r.grade}</span></td>
    <td>${fmt(r.market_cap)}</td><td class="muted">${esc(r.topFlag)}</td></tr>`).join('')}
  </table></section>`;
  document.querySelectorAll('tr.clickable').forEach(tr => tr.onclick = () => run(tr.dataset.id));
}
async function compare(a, b) {
  $('#status').textContent = `Head-to-head ${a} vs ${b}…`;
  const d = await (await fetch(`/api/compare?ids=${a},${b}`)).json().catch(() => ({}));
  if (d.error) { $('#status').textContent = d.error; return; }
  $('#status').textContent = d.live ? 'Live CoinGecko data' : '⚠ ' + (d.note || 'demo snapshot');
  const side = x => `<div><h3>${esc(x.name)} (${esc(x.symbol.toUpperCase())})</h3>
    <div class="big">${x.score}<span class="grade ${x.grade}">${x.grade}</span></div>
    <p class="muted">${esc(x.verdict)}</p>${x.flags.map(f => `<div class="flag ${f[0]}"><b>${f[0].toUpperCase()}</b> ${esc(f[1])}</div>`).join('')}</div>`;
  $('#out').innerHTML = `<section class="card"><h3>🥊 Head-to-head — winner: ${esc(d.winner.toUpperCase())} by ${d.margin} pts</h3>
  <div class="grid">${side(d.a)}${side(d.b)}</div>
  <table><tr><th>Dimension</th><th>${esc(d.a.symbol.toUpperCase())}</th><th>${esc(d.b.symbol.toUpperCase())}</th><th>Winner</th></tr>
  ${d.dims.map(x => `<tr><td>${x.dim}</td><td>${x.a}</td><td>${x.b}</td><td><b>${esc(x.winner.toUpperCase())}</b></td></tr>`).join('')}
  </table><div class="actions"><button class="ghost" id="backA">Full report: ${esc(d.a.symbol.toUpperCase())}</button>
  <button class="ghost" id="backB">Full report: ${esc(d.b.symbol.toUpperCase())}</button></div></section>`;
  $('#backA').onclick = () => run(d.a.id); $('#backB').onclick = () => run(d.b.id);
}
let lastReport = null;

$('#wallet').onclick = async () => {
  const p = window.solana;
  if (!p) { $('#status').textContent = 'No Solana wallet found (install Phantom). Read-only connect only.'; return; }
  try {
    const r = await p.connect(); const a = r.publicKey.toString();
    const w = await (await fetch('/api/wallet?address=' + a)).json();
    $('#wallet').textContent = a.slice(0, 4) + '…' + a.slice(-4) + ` · ${w.sol?.toFixed(4)} SOL`;
  } catch { $('#status').textContent = 'Wallet connect cancelled.'; }
};
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') $('#go').click(); });
$('#go').onclick = async () => {
  const q = $('#q').value.trim(); if (!q) return;
  $('#results').innerHTML = '';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)) return mint(q);
  $('#status').textContent = 'Searching CoinGecko…';
  const s = await (await fetch('/api/search?q=' + encodeURIComponent(q))).json().catch(() => ({}));
  if (!s.coins?.length) { $('#status').textContent = s.error || 'No CoinGecko match.'; return; }
  if (s.coins.length === 1) return run(s.coins[0].id);
  $('#status').textContent = 'Pick the right listing (same ticker ≠ same token):';
  $('#results').innerHTML = s.coins.map(c =>
    `<button data-id="${esc(c.id)}">${esc(c.name)} (${esc(c.symbol.toUpperCase())}) · rank #${c.rank ?? '—'} · <span class="muted">${esc(c.id)}</span></button>`).join('');
  document.querySelectorAll('#results button').forEach(b => b.onclick = () => { $('#results').innerHTML = ''; run(b.dataset.id); });
};
async function mint(q) {
  $('#status').textContent = 'Checking mint on Solana RPC + GeckoTerminal + CoinGecko…';
  const d = await (await fetch('/api/search?q=' + q)).json().catch(() => ({}));
  if (d.error) { $('#status').textContent = d.error; return; }
  $('#status').textContent = d.note || '';
  $('#out').innerHTML = onchainCard(q, d) + '<div id="full"></div>';
  if (d.coingecko) run(d.coingecko.id, '#full');
}
function onchainCard(address, d) {
  const m = d.mintInfo, x = d.dex;
  return `<section class="card"><h2>⛓ Onchain check</h2>
  <p class="muted">Mint <code>${esc(address)}</code></p><div class="grid">
  <div class="kv"><p>Mint authority <b>${m ? (m.mintAuthority ? 'ACTIVE ⚠' : 'renounced ✓') : 'unknown'}</b></p>
  <p>Freeze authority <b>${m ? (m.freezeAuthority ? 'ACTIVE ⚠' : 'renounced ✓') : 'unknown'}</b></p>
  <p>Decimals <b>${m?.decimals ?? '—'}</b></p></div>
  <div class="kv"><p>DEX reserve <b>${fmt(x?.reserveUsd)}</b></p>
  <p>DEX 24h volume <b>${fmt(x?.volume24hUsd)}</b></p>
  <p>Top pools <b>${x?.poolCount ?? '—'}</b> · FDV <b>${fmt(x?.fdvUsd)}</b></p>
  <p>Largest account <b>${d.holders ? d.holders.top1Pct.toFixed(1) + '% of supply' : '—'}</b></p>
  <p>Top 10 accounts <b>${d.holders ? d.holders.top10Pct.toFixed(1) + '% of supply' : '—'}</b></p></div></div>
  ${(d.flags || []).map(f => `<div class="flag ${f[0]}"><b>${f[0].toUpperCase()}</b> ${esc(f[1])}</div>`).join('')}
  <p class="muted">Sources: Solana RPC getAccountInfo + getTokenLargestAccounts · GeckoTerminal API (CoinGecko onchain)</p></section>`;
}
async function screen() {
  $('#status').textContent = 'Agent screening Solana majors on CoinGecko…'; $('#results').innerHTML = '';
  const d = await (await fetch('/api/screen')).json().catch(() => ({}));
  if (!d.rows) { $('#status').textContent = d.error || 'Screen failed.'; return; }
  $('#status').textContent = d.live ? 'Live CoinGecko data' : '⚠ ' + (d.note || 'demo snapshot');
  $('#out').innerHTML = `<section class="card"><h3>⚖ Screen — ranked by due-diligence score (click a row for full report)</h3>
  <table><tr><th>#</th><th>Token</th><th>Score</th><th>Grade</th><th>Market cap</th><th>Verdict</th><th>Top flag</th></tr>
  ${d.rows.map((r, i) => `<tr class="clickable" data-id="${esc(r.id)}"><td>${i + 1}</td>
    <td>${esc(r.name)} (${esc(r.symbol.toUpperCase())})</td><td><b>${r.score}</b></td>
    <td><span class="grade ${r.grade}" style="font-size:15px;margin:0">${r.grade}</span></td>
    <td>${fmt(r.market_cap)}</td><td>${esc(r.verdict)}</td><td class="muted">${esc(r.topFlag)}</td></tr>`).join('')}
  </table><div class="actions"><button class="ghost" id="csv">Download CSV</button></div></section>`;
  $('#csv').onclick = () => { location.href = '/api/screen?format=csv'; };
  document.querySelectorAll('tr.clickable').forEach(tr => tr.onclick = () => run(tr.dataset.id));
}
async function run(id, target = '#out') {
  $('#status').textContent = 'Agent gathering CoinGecko data…';
  const d = await (await fetch('/api/diligence?id=' + encodeURIComponent(id))).json().catch(() => ({}));
  if (d.error) { $('#status').textContent = d.error; return; }
  lastReport = d;
  $('#status').textContent = d.live ? 'Live CoinGecko data' : '⚠ ' + (d.note || 'demo snapshot');
  const c = d.coin, s = d.score;
  $(target).innerHTML = `
  <section class="card"><div class="grid"><div><h2>${esc(c.name)} (${esc(c.symbol.toUpperCase())})</h2>
  <div class="big">${s.total}<small class="muted">/100</small><span class="grade ${s.grade}">${s.grade}</span>${deltaTag(c.id, s.total)}</div>
  <p class="muted">${esc(s.verdict)} · data confidence ${s.confidence}%${d.percentile != null ? ` · better than ${d.percentile}% of Solana peers (median ${d.peerMedianScore})` : ''}</p>
  <p class="muted">Rank #${c.market_cap_rank ?? '—'} · ${fmtPrice(c.current_price)} · 24h ${c.price_change_percentage_24h?.toFixed(2) ?? '—'}%</p></div>
  <div><canvas id="spark"></canvas><p class="muted">7-day price (CoinGecko sparkline)</p></div>
  <div class="kv"><p>Market cap <b>${fmt(c.market_cap)}</b></p><p>FDV <b>${fmt(c.fully_diluted_valuation)}</b></p>
  <p>24h volume <b>${fmt(c.total_volume)}</b></p><p>ATH ${fmtPrice(c.ath)} (${c.ath_change_percentage?.toFixed(1) ?? '—'}%)</p>
  ${d.stats ? `<p>7d behaviour <b>${d.stats.change7dPct >= 0 ? '+' : ''}${d.stats.change7dPct.toFixed(1)}%</b> · up ${d.stats.upSharePct.toFixed(0)}% of hours · worst hour ${d.stats.worstHourPct.toFixed(1)}% · range ${d.stats.rangePct.toFixed(0)}%</p>` : ''}</div></div></section>
  <section class="card"><h3>Score breakdown — figure behind every point</h3><div class="grid">
  ${Object.entries(s.parts).map(([k, v]) => `<div><b>${k}</b> ${v.score.toFixed(0)}/100 <span class="muted">× ${Math.round(v.weight * 100)}%</span>
    <div class="bar"><i style="width:${v.score}%"></i></div><p class="muted">${esc(v.figure)}</p></div>`).join('')}
  </div></section>
  <section class="card"><h3>Red flags</h3>${s.flags.map(f => `<div class="flag ${f[0]}"><b>${f[0].toUpperCase()}</b> ${esc(f[1])}</div>`).join('')}</section>
  ${d.onchain ? onchainCard(d.onchain.mint, d.onchain) : ''}
  <section class="card"><h3>Agent memo</h3>${d.memo.map(m => `<p>${esc(m)}</p>`).join('')}
  <p class="muted">Sources: ${d.sources.map(x => x.startsWith('http') ? `<a href="${esc(x)}">${esc(x)}</a>` : esc(x)).join(' · ')}</p>
  <div class="actions"><button class="ghost" id="copy">Copy memo</button>
  <button class="ghost" id="dl">Download JSON report</button>
  <button class="ghost" id="md">Download Markdown report</button>
  <button class="ghost" id="star">${watchIds().includes(c.id) ? '★ Watching' : '☆ Add to watchlist'}</button>
  ${c.id !== 'solana' ? '<button class="ghost" id="vs">🥊 Compare vs SOL</button>' : ''}</div></section>
  <section class="card"><h3>Solana-ecosystem comparables (CoinGecko category, scored)</h3>
  <table><tr><th>Token</th><th>Score</th><th>Market cap</th><th>Volume/MCap</th></tr>
  ${d.peers.map(p => `<tr class="clickable" data-id="${esc(p.id)}"><td>${esc(p.name)} (${esc(p.symbol.toUpperCase())})</td>
    <td><b>${p.score}</b></td><td>${fmt(p.market_cap)}</td><td>${p.vol_ratio ? (p.vol_ratio * 100).toFixed(2) + '%' : '—'}</td></tr>`).join('')}
  </table></section>`;
  document.querySelectorAll('tr.clickable').forEach(tr => tr.onclick = () => run(tr.dataset.id));
  $('#copy').onclick = () => navigator.clipboard.writeText(d.memo.join('\n'))
    .then(() => $('#status').textContent = 'Memo copied.');
  $('#dl').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(lastReport, null, 2)], { type: 'application/json' }));
    a.download = `diligence-${c.id}.json`; a.click(); URL.revokeObjectURL(a.href);
  };
  $('#md').onclick = () => { const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([d.markdown || ''], { type: 'text/markdown' }));
    a.download = `diligence-${c.id}.md`; a.click(); URL.revokeObjectURL(a.href); };
  $('#star').onclick = () => { const w = watchIds();
    const i = w.indexOf(c.id); i >= 0 ? w.splice(i, 1) : w.push(c.id);
    localStorage.setItem('watch', JSON.stringify(w.slice(0, 20)));
    $('#star').textContent = w.includes(c.id) ? '★ Watching' : '☆ Add to watchlist'; };
  const vs = $('#vs'); if (vs) vs.onclick = () => compare(c.id, 'solana');
  const sc = lastScores(); sc[c.id] = s.total; localStorage.setItem('scores', JSON.stringify(sc));
  history.replaceState(null, '', '#' + c.id);
  draw(c.sparkline_in_7d?.price || []);
}
function draw(p) {
  const cv = $('#spark'); if (!cv || p.length < 2) return;
  const x = cv.getContext('2d'); cv.width = cv.clientWidth * 2; cv.height = 240;
  const mn = Math.min(...p), mx = Math.max(...p);
  const pt = (v, i) => [i / (p.length - 1) * cv.width, cv.height - ((v - mn) / (mx - mn || 1)) * (cv.height - 30) - 15];
  x.beginPath(); p.forEach((v, i) => { const [px, py] = pt(v, i); i ? x.lineTo(px, py) : x.moveTo(px, py); });
  x.strokeStyle = '#14f195'; x.lineWidth = 3; x.stroke();
  x.lineTo(cv.width, cv.height); x.lineTo(0, cv.height); x.closePath();
  x.fillStyle = 'rgba(20,241,149,.15)'; x.fill();
  x.fillStyle = '#9fb0d8'; x.font = '22px system-ui';
  x.fillText(fmtPrice(mx), 6, 24); x.fillText(fmtPrice(mn), 6, cv.height - 8);
}
const h = location.hash.slice(1);
if (h === 'pools') newpools(); else if (h === 'screen') screen();
else if (h === 'trending') trending(); else if (h === 'watch') watchlist();
else run(h.replace(/[^a-z0-9-]/gi, '') || 'solana');

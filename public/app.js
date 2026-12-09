const $=s=>document.querySelector(s),fmt=n=>n==null?'—':'$'+Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:2}).format(n);
const presets=[['solana','SOL'],['bonk','BONK'],['jupiter-exchange-solana','JUP'],['raydium','RAY'],['pyth-network','PYTH']];
$('#chips').innerHTML=presets.map(p=>`<button data-id="${p[0]}">${p[1]}</button>`).join('');
document.querySelectorAll('#chips button').forEach(b=>b.onclick=()=>run(b.dataset.id));
$('#wallet').onclick=async()=>{
  const p=window.solana; if(!p){$('#status').textContent='No Solana wallet found (install Phantom). Read-only connect only.';return;}
  const r=await p.connect(); const a=r.publicKey.toString();
  const w=await (await fetch('/api/wallet?address='+a)).json();
  $('#wallet').textContent=a.slice(0,4)+'…'+a.slice(-4)+` · ${w.sol?.toFixed(4)} SOL`;
};
$('#go').onclick=async()=>{
  const q=$('#q').value.trim();
  if(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)){
    $('#status').textContent='Checking mint on Solana + CoinGecko…';
    const d=await (await fetch('/api/search?q='+q)).json();
    $('#status').textContent=d.note||d.error||'';
    $('#out').innerHTML=`<section class="card"><h2>Mint ${q}</h2><pre>${JSON.stringify(d.onchain,null,2)}</pre></section>`;
    if(d.coingecko) run(d.coingecko.id); return;
  }
  const s=await (await fetch('/api/search?q='+encodeURIComponent(q))).json();
  if(s.coins?.length) run(s.coins[0].id); else $('#status').textContent='No CoinGecko match.';
};
async function run(id){
  $('#status').textContent='Agent gathering CoinGecko data…';
  const d=await (await fetch('/api/diligence?id='+id)).json();
  if(d.error){$('#status').textContent=d.error;return;}
  $('#status').textContent=d.live?'Live CoinGecko data':'⚠ '+(d.note||'demo snapshot');
  const c=d.coin,s=d.score;
  $('#out').innerHTML=`
  <section class="card"><div class="grid"><div><h2>${c.name} (${c.symbol.toUpperCase()})</h2>
  <div class="big">${s.total}<small class="muted">/100</small></div><p class="muted">Rank #${c.market_cap_rank} · ${fmt(c.current_price)} · 24h ${c.price_change_percentage_24h?.toFixed(2)}%</p></div>
  <div><canvas id="spark"></canvas><p class="muted">7-day price (CoinGecko sparkline)</p></div>
  <div><p>Market cap <b>${fmt(c.market_cap)}</b></p><p>FDV <b>${fmt(c.fully_diluted_valuation)}</b></p>
  <p>24h volume <b>${fmt(c.total_volume)}</b></p><p>ATH ${fmt(c.ath)} (${c.ath_change_percentage?.toFixed(1)}%)</p></div></div></section>
  <section class="card"><h3>Score breakdown — figure behind every point</h3><div class="grid">
  ${Object.entries(s.parts).map(([k,v])=>`<div><b>${k}</b> ${v.score.toFixed(0)}/100<div class="bar"><i style="width:${v.score}%"></i></div><p class="muted">${v.figure}</p></div>`).join('')}
  </div></section>
  <section class="card"><h3>Red flags</h3>${s.flags.map(f=>`<div class="flag ${f[0]}"><b>${f[0].toUpperCase()}</b> ${f[1]}</div>`).join('')}</section>
  <section class="card"><h3>Agent memo</h3>${d.memo.map(m=>`<p>${m}</p>`).join('')}
  <p class="muted">Sources: ${d.sources.map(x=>x.startsWith('http')?`<a href="${x}">${x}</a>`:x).join(' · ')}</p></section>
  <section class="card"><h3>Solana-ecosystem comparables (CoinGecko category)</h3><table>
  <tr><th>Token</th><th>Market cap</th><th>Volume/MCap</th></tr>
  ${d.peers.map(p=>`<tr><td>${p.name} (${p.symbol.toUpperCase()})</td><td>${fmt(p.market_cap)}</td><td>${p.vol_ratio?(p.vol_ratio*100).toFixed(2)+'%':'—'}</td></tr>`).join('')}
  </table></section>`;
  draw(c.sparkline_in_7d?.price||[]);
}
function draw(p){const cv=$('#spark');if(!cv||p.length<2)return;const x=cv.getContext('2d');cv.width=cv.clientWidth*2;cv.height=240;
 const mn=Math.min(...p),mx=Math.max(...p);x.strokeStyle='#14f195';x.lineWidth=3;x.beginPath();
 p.forEach((v,i)=>{const px=i/(p.length-1)*cv.width,py=cv.height-((v-mn)/(mx-mn||1))*(cv.height-20)-10;i?x.lineTo(px,py):x.moveTo(px,py);});x.stroke();}
run('solana');

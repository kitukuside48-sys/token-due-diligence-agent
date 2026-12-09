// Due-diligence scoring. Every input is a CoinGecko field; every output
// carries the figure it came from so the memo can link back to source data.
const clamp=(x,a=0,b=100)=>Math.max(a,Math.min(b,x));
const logScale=(x,lo,hi)=>x>0?clamp((Math.log10(x)-lo)/(hi-lo)*100):0;

export function volatility(spark=[]){
  const p=spark.filter(x=>x>0); if(p.length<3) return null;
  const r=[]; for(let i=1;i<p.length;i++) r.push(Math.log(p[i]/p[i-1]));
  const m=r.reduce((a,b)=>a+b,0)/r.length;
  return Math.sqrt(r.reduce((a,b)=>a+(b-m)**2,0)/r.length)*Math.sqrt(24*365)*100;
}
export function scoreCoin(c){
  const volRatio=c.market_cap?c.total_volume/c.market_cap:0;
  const fdvRatio=c.market_cap&&c.fully_diluted_valuation?c.fully_diluted_valuation/c.market_cap:null;
  const circRatio=c.total_supply?c.circulating_supply/c.total_supply:null;
  const vol=volatility(c.sparkline_in_7d?.price);
  const parts={
    liquidity:{score:logScale(volRatio, -3, -0.3), figure:`24h volume / market cap = ${(volRatio*100).toFixed(2)}%`},
    size:{score:logScale(c.market_cap, 6, 11), figure:`market cap rank #${c.market_cap_rank??'—'}`},
    dilution:{score:fdvRatio?clamp(100-(fdvRatio-1)*45):50, figure:fdvRatio?`FDV / market cap = ${fdvRatio.toFixed(2)}×`:'FDV unavailable'},
    supply:{score:circRatio==null?50:clamp(circRatio*100), figure:circRatio==null?'supply unavailable':`${(circRatio*100).toFixed(1)}% of supply circulating`},
    stability:{score:vol==null?50:clamp(100-vol/2.2), figure:vol==null?'volatility unavailable':`7d sparkline annualised vol ≈ ${vol.toFixed(0)}%`},
    momentum:{score:clamp(50+(c.price_change_percentage_7d_in_currency??0)*1.4), figure:`7d change ${(c.price_change_percentage_7d_in_currency??0).toFixed(2)}%`},
  };
  const w={liquidity:.24,size:.18,dilution:.18,supply:.14,stability:.14,momentum:.12};
  const total=Object.entries(parts).reduce((a,[k,v])=>a+v.score*w[k],0);
  const flags=[];
  if(volRatio<0.005) flags.push(['high','Thin trading: 24h volume under 0.5% of market cap — exits may move price.']);
  if(fdvRatio>2.5) flags.push(['high',`Heavy future dilution: FDV is ${fdvRatio.toFixed(1)}× market cap.`]);
  if(circRatio!=null&&circRatio<0.35) flags.push(['medium',`Only ${(circRatio*100).toFixed(0)}% of supply circulating — unlock overhang risk.`]);
  if(vol>180) flags.push(['medium',`Extreme volatility ≈ ${vol.toFixed(0)}% annualised (7d sparkline).`]);
  if((c.price_change_percentage_30d_in_currency??0)>120) flags.push(['medium','Up over 120% in 30d — momentum entry risk.']);
  if(!flags.length) flags.push(['low','No structural red flags in market data. Holder/security checks still required.']);
  return {total:Math.round(total*10)/10,parts,flags,volRatio,fdvRatio,circRatio,vol};
}
export function median(a){const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null;}
export function memo(c,s,peers){
  const peerVol=median(peers.map(p=>p.market_cap?p.total_volume/p.market_cap:0).filter(Boolean));
  return [
   `${c.name} (${c.symbol.toUpperCase()}) scores ${s.total}/100 on market-structure due diligence.`,
   `Liquidity: ${s.parts.liquidity.figure}${peerVol?` vs Solana-ecosystem peer median ${(peerVol*100).toFixed(2)}%`:''}.`,
   `Dilution: ${s.parts.dilution.figure}; ${s.parts.supply.figure}.`,
   `Risk: ${s.flags.map(f=>f[1]).join(' ')}`,
   `Verdict: ${s.total>=70?'passes first screen — proceed to holder/security review':s.total>=50?'watchlist — resolve flags before sizing':'fails first screen — avoid until structure improves'}.`,
  ];
}

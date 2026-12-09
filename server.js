import http from 'node:http';import fs from 'node:fs';import path from 'node:path';
import {scoreCoin,memo} from './src/score.js';
const PORT=process.env.PORT||8787, KEY=process.env.COINGECKO_API_KEY||'', TYPE=process.env.COINGECKO_KEY_TYPE||'pro';
const BASE=KEY&&TYPE==='pro'?'https://pro-api.coingecko.com/api/v3':'https://api.coingecko.com/api/v3';
const RPC=process.env.SOLANA_RPC_URL||'https://api.mainnet-beta.solana.com';
const cache=new Map();
async function cg(p){
  const hit=cache.get(p); if(hit&&Date.now()-hit.t<60000) return hit.v;
  const h=KEY?{[TYPE==='pro'?'x-cg-pro-api-key':'x-cg-demo-api-key']:KEY}:{};
  const r=await fetch(BASE+p,{headers:h}); if(!r.ok) throw new Error('CoinGecko '+r.status);
  const v=await r.json(); cache.set(p,{t:Date.now(),v}); return v;
}
const demo=JSON.parse(fs.readFileSync('data/demo-snapshot.json','utf8'));
async function markets(ids){
  try{return {coins:await cg(`/coins/markets?vs_currency=usd&ids=${ids}&sparkline=true&price_change_percentage=24h,7d,30d`),live:true};}
  catch(e){return {coins:demo.coins.filter(c=>ids.split(',').includes(c.id)),live:false,note:'Live CoinGecko unavailable/rate-limited; showing labelled snapshot '+demo.captured_at};}
}
async function rpc(method,params){
  const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const j=await r.json(); if(j.error) throw new Error(j.error.message); return j.result;
}
const send=(res,code,obj)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(obj));};
http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x');
  try{
    if(u.pathname==='/api/search'){
      const q=(u.searchParams.get('q')||'').trim();
      if(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)){ // Solana mint address
        const [info,supply]=await Promise.all([rpc('getAccountInfo',[q,{encoding:'jsonParsed'}]),rpc('getTokenSupply',[q]).catch(()=>null)]);
        let coin=null; try{coin=await cg(`/coins/solana/contract/${q}`);}catch{}
        return send(res,200,{kind:'mint',address:q,onchain:{owner:info?.value?.owner,lamports:info?.value?.lamports,supply:supply?.value},coingecko:coin?{id:coin.id,name:coin.name,symbol:coin.symbol}:null,
          note:coin?'Matched on CoinGecko; run diligence by id.':'Not listed on CoinGecko — treat as high risk; onchain data only.'});
      }
      const s=await cg('/search?query='+encodeURIComponent(q));
      return send(res,200,{kind:'search',coins:(s.coins||[]).slice(0,8).map(c=>({id:c.id,name:c.name,symbol:c.symbol,rank:c.market_cap_rank}))});
    }
    if(u.pathname==='/api/diligence'){
      const id=u.searchParams.get('id')||'solana';
      const [{coins,live,note},peers]=await Promise.all([markets(id),
        cg('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=30&page=1&sparkline=false').catch(()=>demo.coins)]);
      const c=coins[0]; if(!c) return send(res,404,{error:'coin not found / not in demo snapshot'});
      const s=scoreCoin(c);
      return send(res,200,{live,note,coin:c,score:s,memo:memo(c,s,peers),
        peers:peers.slice(0,6).map(p=>({name:p.name,symbol:p.symbol,market_cap:p.market_cap,vol_ratio:p.market_cap?p.total_volume/p.market_cap:null})),
        sources:[`https://www.coingecko.com/en/coins/${c.id}`,'CoinGecko API /coins/markets','CoinGecko API category=solana-ecosystem']});
    }
    if(u.pathname==='/api/wallet'){
      const a=u.searchParams.get('address'); const bal=await rpc('getBalance',[a]);
      return send(res,200,{address:a,sol:bal.value/1e9,slot:bal.context.slot});
    }
    const file=u.pathname==='/'?'public/index.html':'public'+u.pathname;
    if(fs.existsSync(file)&&fs.statSync(file).isFile()){
      res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
      return res.end(fs.readFileSync(file));
    }
    send(res,404,{error:'not found'});
  }catch(e){send(res,502,{error:String(e.message||e)});}
}).listen(PORT,()=>console.log('http://localhost:'+PORT, KEY?`CoinGecko ${TYPE} key`:'CoinGecko keyless'));

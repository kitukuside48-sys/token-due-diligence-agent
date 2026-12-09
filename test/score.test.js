import test from 'node:test';import assert from 'node:assert';
import {scoreCoin,memo} from '../src/score.js';import fs from 'node:fs';
const demo=JSON.parse(fs.readFileSync('data/demo-snapshot.json','utf8'));
test('scores snapshot coins 0..100 with flags+memo',()=>{
 for(const c of demo.coins){const s=scoreCoin(c);assert(s.total>=0&&s.total<=100);assert(s.flags.length);assert(memo(c,s,demo.coins).length===5);}
});
test('thin token flagged',()=>{
 const s=scoreCoin({market_cap:1e7,total_volume:1e3,fully_diluted_valuation:9e7,circulating_supply:1,total_supply:10,sparkline_in_7d:{price:[1,2,1,3]}});
 assert(s.flags.some(f=>f[0]==='high'));
});

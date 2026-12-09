import test from 'node:test'; import assert from 'node:assert';
import { scoreCoin, memo, onchainFlags, percentile, maxDrawdown, WEIGHTS } from '../src/score.js';
import fs from 'node:fs';
const demo = JSON.parse(fs.readFileSync('data/demo-snapshot.json', 'utf8'));

test('weights sum to 1', () => assert(Math.abs(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) - 1) < 1e-9));
test('scores snapshot coins 0..100 with grade, flags, memo', () => {
  for (const c of demo.coins) {
    const s = scoreCoin(c);
    assert(s.total >= 0 && s.total <= 100); assert('ABCDF'.includes(s.grade));
    assert(s.flags.length); assert(s.confidence > 0);
    assert(memo(c, s, demo.coins).length >= 5);
    for (const v of Object.values(s.parts)) assert(v.figure && v.weight > 0);
  }
});
test('thin, diluted token flagged high', () => {
  const s = scoreCoin({ name: 'X', symbol: 'x', market_cap: 1e7, total_volume: 1e3,
    fully_diluted_valuation: 9e7, circulating_supply: 1, total_supply: 10,
    sparkline_in_7d: { price: [1, 2, 1, 3] } });
  assert(s.flags.some(f => f[0] === 'high')); assert(s.total < 55);
});
test('maxDrawdown measures peak-to-trough', () => {
  assert(Math.abs(maxDrawdown([100, 120, 60, 90]) - 50) < 1e-9);
  assert.equal(maxDrawdown([1, 2]), null);
});
test('onchain flags: active authorities + shallow DEX are high risk', () => {
  const f = onchainFlags({ mintInfo: { mintAuthority: 'abc', freezeAuthority: null },
                           dex: { reserveUsd: 10_000, poolCount: 1 } });
  assert(f.filter(x => x[0] === 'high').length === 2);
  const ok = onchainFlags({ mintInfo: { mintAuthority: null, freezeAuthority: null },
                            dex: { reserveUsd: 5_000_000, poolCount: 3 } });
  assert(ok.every(x => x[0] === 'low'));
});
test('percentile ranks against peers', () => {
  assert.equal(percentile(80, [10, 50, 90]), 67);
  assert.equal(percentile(80, []), null);
});
test('missing data lowers confidence, stays in range', () => {
  const s = scoreCoin({ name: 'Y', symbol: 'y', market_cap: 5e6, total_volume: 1e5 });
  assert(s.confidence < 50); assert(s.total >= 0 && s.total <= 100);
});
import { sparkStats, holderFlags, compareCoins, markdownReport } from '../src/score.js';
test('sparkStats behaviour', () => {
  const st = sparkStats([100, 110, 99, 132]);
  assert(Math.abs(st.change7dPct - 32) < 1e-9); assert(st.worstHourPct < -9);
  assert.equal(sparkStats([1, 2]), null);
});
test('holder concentration flags', () => {
  assert(holderFlags({ top1Pct: 40, top10Pct: 80 }).every(f => f[0] === 'high'));
  assert(holderFlags({ top1Pct: 2, top10Pct: 15 }).every(f => f[0] === 'low'));
  assert.deepEqual(holderFlags(null), []);
});
test('compareCoins picks winner + dims', () => {
  const [a, b] = demo.coins; const r = compareCoins(a, b);
  assert.equal(r.dims.length, 7); assert(r.margin >= 0);
  assert(['tie', a.symbol, b.symbol].includes(r.winner));
});
test('markdownReport is complete', () => {
  const c = demo.coins[0], md = markdownReport(c, scoreCoin(c), { sources: ['CoinGecko API'] });
  assert(md.includes('# Due diligence')); assert(md.includes('| liquidity |'));
  assert(md.includes('not financial advice'));
});

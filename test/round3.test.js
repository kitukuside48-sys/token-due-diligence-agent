import test from 'node:test'; import assert from 'node:assert';
import { priceGapFlag, poolRisk, scoreDiff, csvScreen, onchainFlags } from '../src/score.js';

test('price gap flag thresholds', () => {
  assert.equal(priceGapFlag(100, { priceUsd: 100.5 })[0], 'low');
  assert.equal(priceGapFlag(100, { priceUsd: 120 })[0], 'high');
  assert.equal(priceGapFlag(null, { priceUsd: 1 }), null);
});
test('poolRisk flags fictional FDV, ranks depth', () => {
  const trap = poolRisk({ reserveUsd: 2_000, fdvUsd: 5_000_000, volume24hUsd: 100_000 });
  assert(trap.flags.some(f => f[0] === 'high')); assert(trap.depthScore < 30);
  const ok = poolRisk({ reserveUsd: 800_000, fdvUsd: 4_000_000, volume24hUsd: 200_000 });
  assert(ok.depthScore > 80);
});
test('scoreDiff alerts on move or new flag', () => {
  assert.equal(scoreDiff(null, { score: 50, flags: [] }), null);
  assert(scoreDiff({ score: 50, flags: [] }, { score: 57, flags: [] }).alert);
  assert(scoreDiff({ score: 50, flags: [] }, { score: 51, flags: ['x'] }).alert);
  assert(!scoreDiff({ score: 50, flags: ['x'] }, { score: 51, flags: ['x'] }).alert);
});
test('csvScreen escapes and ranks', () => {
  const csv = csvScreen([{ id: 'a', name: 'A "B"', symbol: 'a', score: 1, grade: 'F', market_cap: 5, topFlag: 'x,y' }]);
  assert(csv.startsWith('rank,id,')); assert(csv.includes('""B""')); assert(csv.includes('"x,y"'));
});
test('onchain reserve-vs-FDV depth flag', () => {
  const f = onchainFlags({ mintInfo: null, dex: { reserveUsd: 10_000, fdvUsd: 10_000_000, poolCount: 1 } });
  assert(f.some(x => x[0] === 'high' && x[1].includes('% of FDV')));
});

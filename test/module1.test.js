import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidencePacket, verifyGroundedBrief, deterministicBrief, constrainedPrompt, fmt } from '../src/evidence.js';
import { parseMintAccount, auditMint, TOKEN_2022_PROGRAM, SPL_TOKEN_PROGRAM } from '../src/solana-audit.js';
import { CoinGeckoClient, TtlCache, supportsLiquidityEvents } from '../src/coingecko.js';
import { WsMultiplexer } from '../src/ws-multiplexer.js';

const packet = () => buildEvidencePacket({
  coin: { id: 'bonk', current_price: 0.00001, market_cap: 900_000_000, total_volume: 40_000_000,
    price_change_percentage_24h: 3.5 },
  score: { total: 64.3, confidence: 100, volRatio: 0.044 },
  onchain: { mint: 'Mint111', dex: { reserveUsd: 1_310_000, fdvUsd: 165_000_000, poolCount: 5 },
    holders: { top1Pct: 12.3, top10Pct: 45.6 },
    mintInfo: { authorityAudit: { transfer_fee_bps: 0, flags: [], is_safe_authorities: true } } },
});

test('evidence packet: display_values, risk inversion, stable id', () => {
  const p = packet();
  assert.equal(p.metrics.dex_reserve_usd.display_value, '$1.31M');
  assert.equal(p.metrics.diligence_score.display_value, '64.3/100');
  assert.equal(p.risk_score, 35.7);
  assert.equal(p.risk_level, 'SAFE');
  assert.match(p.packet_id, /^[0-9a-f]{16}$/);
  assert.ok(p.metrics.reserve_fdv_pct.raw_value > 0);
  assert.equal(fmt.usd(48_210), '$48.21K');
});

test('guard: cited brief passes, structural tokens do not false-positive', () => {
  const p = packet();
  const text = 'Reserve is $1.31M [cite:dex_reserve_usd] over 24h; Top 10 share is 45.6% ' +
    '[cite:top10_holder_pct]. Token-2022/x402/5m noted.\n1. first\n2. second';
  const r = verifyGroundedBrief(text, p);
  assert.equal(r.ok, true, r.violations.join(';'));
  assert.ok(r.final_brief.includes('Powered by CoinGecko API'));
});

test('guard: uncited / re-rounded / unknown numbers fall back deterministically', () => {
  const p = packet();
  for (const bad of [
    'Reserve is $9.99M [cite:dex_reserve_usd].',          // invented value
    'Reserve is $1.3M [cite:dex_reserve_usd].',           // re-rounded
    'Score 64.3/100 [cite:diligence_score], up 12%.',     // uncited literal
    'Reserve $1.31M [cite:nope].',                        // unknown citation
    'It will 10x from here.',                             // bare multiplier
  ]) {
    const r = verifyGroundedBrief(bad, p);
    assert.equal(r.ok, false, bad);
    assert.equal(r.used_deterministic_fallback, true);
    assert.ok(r.final_brief.includes('[cite:dex_reserve_usd]'));
  }
});

test('deterministic brief verifies against its own packet; prompt lists metrics', () => {
  const p = packet();
  assert.equal(verifyGroundedBrief(deterministicBrief(p), p).ok, true);
  assert.ok(constrainedPrompt(p).includes('dex_reserve_usd: "$1.31M"'));
});

const mintValue = (owner, info) => ({ owner, data: { parsed: { type: 'mint', info } } });

test('solana audit: SPL renounced vs Token-2022 fee + authorities', () => {
  const spl = parseMintAccount(mintValue(SPL_TOKEN_PROGRAM,
    { mintAuthority: null, freezeAuthority: null, decimals: 5, supply: '100' }), 'M1');
  assert.equal(spl.token_program, 'SPL_TOKEN');
  assert.equal(spl.is_safe_authorities, true);
  const t22 = parseMintAccount(mintValue(TOKEN_2022_PROGRAM, {
    mintAuthority: 'Auth111', freezeAuthority: null, decimals: 6, supply: '200',
    extensions: [
      { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 250 } } },
      { extension: 'permanentDelegate', state: { delegate: 'Del111' } },
      { extension: 'defaultAccountState', state: { accountState: 'frozen' } },
    ] }), 'M2');
  assert.equal(t22.token_program, 'TOKEN_2022');
  assert.equal(t22.transfer_fee_bps, 250);
  assert.ok(t22.flags.includes('HIGH_TRANSFER_FEE_250_BPS'));
  assert.ok(t22.flags.includes('ACTIVE_MINT_AUTHORITY'));
  assert.ok(t22.flags.includes('PERMANENT_DELEGATE'));
  assert.equal(t22.is_safe_authorities, false);
  assert.equal(parseMintAccount({ owner: 'x', data: { parsed: { type: 'account', info: {} } } }, 'M'), null);
});

test('auditMint degrades to null on RPC failure', async () => {
  assert.equal(await auditMint('M', async () => { throw new Error('429'); }), null);
});

test('ttl cache freshness', () => {
  let t = 0; const c = new TtlCache(() => t);
  c.set('k', 1, 100); assert.equal(c.get('k').fresh, true);
  t = 200; assert.equal(c.get('k').fresh, false);
});

function fakeFetch(routes) {
  const calls = [];
  const impl = async url => {
    calls.push(url);
    for (const [needle, body, status = 200] of routes)
      if (url.includes(needle))
        return { ok: status < 300, status, json: async () => body };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  impl.calls = calls;
  return impl;
}

test('coingecko client: cache hit, wallet networks=solana, no-key unavailable', async () => {
  const fetchImpl = fakeFetch([['/onchain/wallets/', { data: [] }]]);
  const client = new CoinGeckoClient({ apiKey: 'k', keyType: 'pro', fetchImpl });
  await client.walletPnl('Wallet111');
  await client.walletPnl('Wallet111');
  assert.equal(fetchImpl.calls.length, 1); // 5-min TTL cache
  assert.ok(fetchImpl.calls[0].includes('networks=solana'));
  const keyless = new CoinGeckoClient({ fetchImpl });
  assert.equal((await keyless.walletPnl('W')).available, false);
  assert.equal((await keyless.auditPoolLiquidity('P', 'raydium')).strategy, 'UNAVAILABLE_NO_ANALYST_KEY');
});

test('liquidity router: unsupported DEX falls back, supported uses events, 400 degrades', async () => {
  assert.equal(supportsLiquidityEvents('PumpSwap'), true);
  assert.equal(supportsLiquidityEvents('meteora-damm-v2'), true);
  assert.equal(supportsLiquidityEvents('raydium'), false);
  const trades = { data: [{ attributes: { is_anomalous: true, tx_hash: 'tx1' } },
    { attributes: { is_anomalous: false } }] };
  const fetchImpl = fakeFetch([
    ['/trades', trades],
    ['/liquidity_events', { data: [{ attributes: { volume_in_usd: '7000', tx_hash: 'tx2', block_number: 9 } }] }],
  ]);
  const client = new CoinGeckoClient({ apiKey: 'k', keyType: 'pro', fetchImpl });
  const fb = await client.auditPoolLiquidity('Pool1', 'raydium');
  assert.equal(fb.strategy, 'FALLBACK_ANOMALOUS_TRADES');
  assert.equal(fb.anomalous_trades_count, 1);
  assert.equal(fb.remove_events_count, null); // not fabricated
  const ev = await client.auditPoolLiquidity('Pool2', 'pumpswap');
  assert.equal(ev.strategy, 'LIQUIDITY_EVENTS_API');
  assert.equal(ev.largest_remove_usd, 7000);
  const failing = new CoinGeckoClient({ apiKey: 'k', keyType: 'pro',
    fetchImpl: fakeFetch([['/trades', trades], ['/liquidity_events', {}, 400]]) });
  assert.equal((await failing.auditPoolLiquidity('Pool3', 'meteora-damm-v2')).strategy,
    'FALLBACK_ANOMALOUS_TRADES');
});

class FakeWS {
  static instances = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.handlers = {};
    FakeWS.instances.push(this); }
  addEventListener(k, fn) { this.handlers[k] = fn; }
  send(s) { this.sent.push(JSON.parse(s)); }
  open() { this.readyState = 1; this.handlers.open(); }
  message(obj) { this.handlers.message({ data: JSON.stringify(obj) }); }
  close() { this.readyState = 3; this.handlers.close?.(); }
}

test('ws multiplexer: one upstream, subscribe then set_pools, refcount, routing', () => {
  FakeWS.instances = [];
  const mux = new WsMultiplexer({ apiKey: 'secret-key', keyType: 'pro', WebSocketImpl: FakeWS });
  const seen = [];
  const un1 = mux.watchPool('PoolA', e => seen.push(e));
  const un2 = mux.watchPool('PoolA', () => {});
  mux.watchPool('PoolB', () => {});
  assert.equal(FakeWS.instances.length, 1); // single upstream connection
  const ws = FakeWS.instances[0];
  assert.ok(ws.url.startsWith('wss://stream.coingecko.com/v1?x_cg_pro_api_key='));
  ws.open();
  assert.deepEqual(ws.sent.map(s => s.command), ['subscribe', 'subscribe']);
  ws.message({ type: 'confirm_subscription', identifier: JSON.stringify({ channel: 'OnchainTrade' }) });
  const setPools = ws.sent.find(s => s.command === 'message');
  assert.deepEqual(JSON.parse(setPools.data),
    { action: 'set_pools', 'network_id:pool_addresses': ['solana:PoolA', 'solana:PoolB'] });
  ws.message({ message: { c: 'G2', pa: 'PoolA', tx: 'abc' } });
  ws.message({ message: { c: 'G5', pa: 'PoolB' } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].channel, 'OnchainTrade');
  un1(); assert.ok(mux.status().active_pools.includes('PoolA')); // refcount held by un2
  un2(); assert.ok(!mux.status().active_pools.includes('PoolA'));
  assert.equal(mux.status().upstream_connections, 1);
  mux.close();
});

test('ws multiplexer: graceful without key', () => {
  const mux = new WsMultiplexer({ WebSocketImpl: FakeWS });
  assert.equal(mux.status().available, false);
  const un = mux.watchPool('PoolA', () => {});
  assert.equal(mux.status().connected, false);
  un();
});

// Single upstream CoinGecko WebSocket, many local SSE viewers.
//
// Protocol verified against CoinGecko docs (2026-12-09): connect to
// wss://stream.coingecko.com/v1?x_cg_pro_api_key=KEY (Basic plan & above),
// subscribe per channel with {"command":"subscribe","identifier":
// "{\"channel\":\"OnchainTrade\"}"}, then select pools with a "message"
// command whose data is {"action":"set_pools",
// "network_id:pool_addresses":["solana:<pool>", ...]}. OnchainTrade
// payloads carry c:"G2", OnchainPoolStats c:"G5", both with pa=pool.
// One connection carries both channels; viewers refcount pools so the
// upstream subscription set is the union of what anyone is watching.
// Without a pro key (or without a global WebSocket, Node < 22) it reports
// unavailable and never connects — callers degrade gracefully.
import { EventEmitter } from 'node:events';

export const WS_CHANNELS = ['OnchainTrade', 'OnchainPoolStats'];
const CHANNEL_BY_CODE = { G2: 'OnchainTrade', G5: 'OnchainPoolStats' };

export class WsMultiplexer extends EventEmitter {
  constructor({ apiKey = '', keyType = 'pro', wsUrl = null,
    WebSocketImpl = globalThis.WebSocket, maxPools = 20 } = {}) {
    super();
    this.key = (apiKey || '').trim();
    this.keyType = keyType;
    this.wsUrl = wsUrl || process.env.COINGECKO_WS_URL || 'wss://stream.coingecko.com/v1';
    this.WS = WebSocketImpl;
    this.maxPools = maxPools;
    this.ws = null;
    this.connecting = false;
    this.confirmed = new Set();
    this.pools = new Map(); // pool -> refcount
    this.attempt = 0;
    this.timer = null;
  }
  get available() { return Boolean(this.key) && this.keyType === 'pro' && typeof this.WS === 'function'; }
  status() {
    return { available: this.available,
      reason: this.available ? null
        : !this.key || this.keyType !== 'pro'
          ? 'CoinGecko WebSocket needs an Analyst/Pro key (Basic plan & above).'
          : 'Global WebSocket unavailable (needs Node >= 22).',
      connected: this.ws?.readyState === 1,
      upstream_connections: this.ws ? 1 : 0,
      channels: [...this.confirmed],
      active_pools: [...this.pools.keys()] };
  }

  // Returns an unsubscribe function. Listener receives
  // {channel, pool_address, received_at_utc, payload}.
  watchPool(pool, listener) {
    const addr = String(pool || '').trim();
    if (!addr) throw new Error('pool address required');
    const prev = this.pools.get(addr) || 0;
    if (prev === 0 && this.pools.size >= this.maxPools) {
      const oldest = this.pools.keys().next().value;
      if (oldest) this.pools.delete(oldest);
    }
    this.pools.set(addr, prev + 1);
    const key = `pool:${addr}`;
    this.on(key, listener);
    if (this.available) { this.ensureConnected(); if (prev === 0) this.syncPools(); }
    return () => {
      this.off(key, listener);
      const n = (this.pools.get(addr) || 1) - 1;
      if (n <= 0) { this.pools.delete(addr); this.syncPools(); }
      else this.pools.set(addr, n);
    };
  }

  ensureConnected() {
    if (!this.available || this.connecting) return;
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    this.connecting = true;
    const sep = this.wsUrl.includes('?') ? '&' : '?';
    const ws = new this.WS(`${this.wsUrl}${sep}x_cg_pro_api_key=${encodeURIComponent(this.key)}`);
    this.ws = ws;
    ws.addEventListener('open', () => {
      this.connecting = false; this.attempt = 0; this.confirmed.clear();
      for (const channel of WS_CHANNELS)
        ws.send(JSON.stringify({ command: 'subscribe', identifier: JSON.stringify({ channel }) }));
    });
    ws.addEventListener('message', ev => this.onMessage(ev.data));
    ws.addEventListener('close', () => {
      this.connecting = false; this.ws = null; this.confirmed.clear();
      this.scheduleReconnect();
    });
    ws.addEventListener('error', () => { try { ws.close(); } catch { /* already closing */ } });
  }

  onMessage(raw) {
    let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.type === 'ping' || msg.type === 'welcome') return;
    if (msg.type === 'confirm_subscription' && msg.identifier) {
      try {
        const { channel } = JSON.parse(msg.identifier);
        if (channel) { this.confirmed.add(channel); this.syncPools(); }
      } catch { /* malformed identifier */ }
      return;
    }
    const payload = msg.message ?? msg;
    const pool = payload?.pa || payload?.pool_address;
    if (!pool) return;
    const event = { channel: CHANNEL_BY_CODE[payload.c] || payload.channel || 'unknown',
      pool_address: pool, received_at_utc: new Date().toISOString(), payload };
    this.emit(`pool:${pool}`, event);
    this.emit('all', event);
  }

  syncPools() {
    if (this.ws?.readyState !== 1 || !this.confirmed.size) return;
    const keys = [...this.pools.keys()].map(a => `solana:${a}`);
    for (const channel of this.confirmed)
      this.ws.send(JSON.stringify({ command: 'message',
        identifier: JSON.stringify({ channel }),
        data: JSON.stringify({ action: 'set_pools', 'network_id:pool_addresses': keys }) }));
  }

  scheduleReconnect() {
    if (!this.pools.size || this.timer) return;
    const delay = Math.min(30_000, 1000 * 2 ** this.attempt++);
    this.timer = setTimeout(() => { this.timer = null; this.ensureConnected(); }, delay);
    this.timer.unref?.();
  }
  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null; this.pools.clear();
    try { this.ws?.close(); } catch { /* noop */ }
    this.ws = null;
  }
}

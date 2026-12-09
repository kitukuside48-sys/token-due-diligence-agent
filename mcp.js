#!/usr/bin/env node
// MCP server (stdio, zero dependencies): exposes this agent's diligence
// tools to other AI agents (Claude Code, Cursor, …) over the Model Context
// Protocol. Start the HTTP server first (npm start), then point your MCP
// client at:  node /path/to/mcp.js     (AGENT_URL overrides the API base)
import readline from 'node:readline';
const API = process.env.AGENT_URL || 'http://localhost:8787';
const TOOLS = [
  { name: 'token_diligence', description: 'Full due-diligence report for a CoinGecko coin id (e.g. bonk): 0-100 market-structure score, red flags, Solana onchain check (mint/freeze authority, DEX reserve, holder concentration), peer percentile and a sourced memo.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'CoinGecko coin id' } }, required: ['id'] } },
  { name: 'screen_tokens', description: 'Score and rank a basket of CoinGecko coin ids at once, with each token top red flag.',
    inputSchema: { type: 'object', properties: { ids: { type: 'string', description: 'comma-separated coin ids' } } } },
  { name: 'compare_tokens', description: 'Head-to-head comparison of two coin ids: winner per scoring dimension and overall margin.',
    inputSchema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a', 'b'] } },
  { name: 'new_solana_pools', description: 'Scout fresh Solana DEX pools (GeckoTerminal), depth-ranked with trap flags (thin reserve, fictional FDV, wash churn).',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'mint_check', description: 'Onchain check for a Solana mint address: mint/freeze authority, DEX reserve, holder concentration, CoinGecko cross-match.',
    inputSchema: { type: 'object', properties: { mint: { type: 'string' } }, required: ['mint'] } },
];
async function callTool(name, args = {}) {
  const path = { token_diligence: `/api/diligence?id=${encodeURIComponent(args.id || 'solana')}`,
    screen_tokens: `/api/screen${args.ids ? '?ids=' + encodeURIComponent(args.ids) : ''}`,
    compare_tokens: `/api/compare?ids=${encodeURIComponent(args.a)},${encodeURIComponent(args.b)}`,
    new_solana_pools: '/api/newpools',
    mint_check: `/api/search?q=${encodeURIComponent(args.mint || '')}` }[name];
  if (!path) throw new Error('unknown tool ' + name);
  const r = await fetch(API + path, { signal: AbortSignal.timeout(20_000) });
  const j = await r.json();
  // Trim the fat: agents want the memo/score/flags, not the full sparkline.
  if (j.coin?.sparkline_in_7d) delete j.coin.sparkline_in_7d;
  return JSON.stringify(j, null, 1).slice(0, 12000);
}
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') send({ jsonrpc: '2.0', id, result: {
      protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} },
      serverInfo: { name: 'solana-token-due-diligence-agent', version: '0.3.0' } } });
    else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    else if (method === 'tools/call') {
      try { send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: await callTool(params.name, params.arguments) }] } }); }
      catch (e) { send({ jsonrpc: '2.0', id, result: { isError: true,
        content: [{ type: 'text', text: `agent API unreachable at ${API} (${e.message}). Start it with: npm start` }] } }); }
    }
    else if (method === 'ping') send({ jsonrpc: '2.0', id, result: {} });
    else if (id != null) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
  } catch (e) { if (id != null) send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e.message || e) } }); }
});

# Solana Token Due-Diligence Agent

Give it a ticker or a Solana mint address. It gathers CoinGecko market data,
scores market structure (liquidity, size, dilution, supply, stability,
momentum), flags red risks, compares against Solana-ecosystem peers, and
writes a short memo where **every figure links back to its source data**.
Built new for the Superteam × CoinGecko Long Tail hackathon (AI Agents track),
December 2026. Not financial advice.

![Solana diligence](screenshots/1-solana.png)
![Jupiter diligence](screenshots/2-jupiter-exchange-solana.png)

## Run it

```bash
cp .env.example .env   # optional: add CoinGecko key
npm start              # http://localhost:8787
npm test
```

Zero dependencies, Node ≥ 20. Works **keyless** on the CoinGecko public API
(rate-limited, ~5 calls/min/IP); responses are cached 60s server-side and a
labelled snapshot (`data/demo-snapshot.json`, captured from the live API)
is served if the live API is unavailable — the UI always says which.

## How CoinGecko API is used

- `GET /coins/markets?ids=…&sparkline=true&price_change_percentage=24h,7d,30d`
  — price, market cap, FDV, volume, supply, ATH, 7d sparkline → scoring inputs.
- `GET /coins/markets?category=solana-ecosystem` — peer comparables + median
  volume/market-cap benchmark in the memo.
- `GET /search?query=…` — ticker/name resolution.
- `GET /coins/solana/contract/{mint}` — resolve a pasted Solana mint to a
  CoinGecko listing; unlisted mints are flagged high-risk.
- Key handling: server-side only. `COINGECKO_KEY_TYPE=pro` uses
  `pro-api.coingecko.com` + `x-cg-pro-api-key` (hackathon Analyst key);
  `demo` uses `api.coingecko.com` + `x-cg-demo-api-key`. Never committed.
- Next with Analyst access: `/onchain/*` pools + token info for holder
  concentration and security flags (mint/freeze authority), replacing the
  current "holder check still required" caveat in the memo.

Data attribution: CoinGecko, shown in the app footer and memo sources.

## How Solana is used

- Paste any SPL mint address: live `getAccountInfo` + `getTokenSupply`
  from Solana mainnet RPC, cross-matched to CoinGecko.
- Connect a Solana wallet (Phantom `window.solana`, read-only): address +
  live SOL balance via RPC `getBalance`. No signing, no transactions.
- Peer universe is the CoinGecko `solana-ecosystem` category.

## Scoring (transparent, `src/score.js`)

Liquidity 24% (volume/mcap) · Size 18% · Dilution 18% (FDV/mcap) ·
Supply circulating 14% · Stability 14% (sparkline volatility) ·
Momentum 12% (7d). Red flags: thin trading, FDV > 2.5× mcap,
<35% circulating, extreme volatility, >120% 30d run-up.

## Demo plan (≤3 min video)

1. (0:00) Problem: memecoin/token screening is vibes; numbers aren't traced.
2. (0:30) Run BONK live — score breakdown, figure behind every point.
3. (1:15) Paste a mint address — onchain supply + CoinGecko match; paste an
   unlisted mint — high-risk flag.
4. (1:50) Peer comparables + agent memo with sources.
5. (2:20) Connect wallet (read-only SOL balance); roadmap: Analyst onchain
   holder/security data, Telegram alerts.

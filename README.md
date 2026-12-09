# Solana Token Due-Diligence Agent

**Problem:** token screening on Solana is mostly vibes — a ticker, a chart,
and no traced numbers. Same-ticker impostors, active mint authorities,
$10k of DEX reserve behind a $10M FDV: none of that is visible at a glance.

**This agent:** give it a ticker or a Solana mint address. It gathers
CoinGecko market data, GeckoTerminal DEX data and Solana RPC mint-account
data, scores market structure, flags red risks, benchmarks against
Solana-ecosystem peers, and writes a short memo where **every figure links
back to its source data**. It can also screen a basket of tokens at once
and rank them.

Built new for the Superteam × CoinGecko **Long Tail** hackathon
(AI Agents track), December 2026. Not financial advice.

- Demo video (≤3 min): https://youtu.be/SMtCRmrwFmc
- Screenshots below are live data, not mockups.

![BONK diligence with onchain check](screenshots/2-bonk.png)
![Solana diligence](screenshots/1-solana.png)
![Jupiter diligence](screenshots/3-jupiter-exchange-solana.png)
![New-pool scout](screenshots/4-newpools.png)

## Run it

```bash
cp .env.example .env   # optional: add CoinGecko key (server loads .env itself)
npm start              # http://localhost:8787
npm test               # 16 unit tests, no network
```

Zero dependencies, Node ≥ 20. Works **keyless** on the CoinGecko public API
(rate-limited); responses are cached 60s server-side (stale cache served on
upstream failure) and a labelled snapshot (`data/demo-snapshot.json`,
captured from the live API) is served if the live API is unavailable —
the UI always says which. Deep links work: `/#bonk` opens BONK's report.

## What the agent checks

1. **Market structure score (0–100, grade A–F, data-confidence %)** —
   seven weighted components, each shown with the figure behind it.
2. **Red flags** — thin/wash volume, FDV dilution, unlock overhang,
   extreme volatility, 7d drawdown, euphoria near ATH, −90% from ATH,
   sub-$1M market cap.
3. **Onchain security** — mint authority / freeze authority from the
   Solana mint account (can supply be inflated? can accounts be frozen?),
   plus DEX reserve depth and pool count from GeckoTerminal.
4. **Peer benchmarking** — the whole CoinGecko `solana-ecosystem`
   category (top 30) is scored with the same model; the memo reports the
   percentile and peer-median liquidity.
5. **Screen mode** — score a basket in one call, ranked, with each
   token's top flag (`GET /api/screen`, "Screen Solana majors" button).
6. **Holder concentration** — largest / top-10 token accounts as % of
   supply via RPC `getTokenLargestAccounts` + `getTokenSupply`, flagged
   at 10/25% (top-1) and 40/60% (top-10). Public RPC rate-limits this
   call, so it retries with backoff, caches 10 min, and degrades to
   "unknown" instead of failing the report; set `SOLANA_RPC_URL` to a
   private endpoint for reliable holder data.
7. **Discovery** — CoinGecko trending searches + global market context
   (`/api/trending`); trending is attention, not quality, so every row
   is one click from a full diligence report.
8. **Head-to-head** — compare any token against SOL (or any pair via
   `/api/compare?ids=a,b`): winner per dimension, margin, both flag sets.
9. **Watchlist** — star tokens (localStorage), re-screen the whole list
   ranked in one call.
10. **7d behaviour stats** — change, % of up-hours, best/worst hour,
    range, from the CoinGecko sparkline.
11. **Export** — copy the memo, download the full JSON report, a
    Markdown report with breakdown table, flags and sources for audit,
    or the screen as CSV (`/api/screen?format=csv`).
12. **New-pool scout** — fresh Solana DEX pools from GeckoTerminal
    (`/api/newpools`, `#pools`), depth-ranked, with trap flags: reserve
    under $5k, FDV resting on <1% reserve, >10× reserve daily churn.
    Clicking a pool runs the full mint onchain check.
13. **Price sanity** — GeckoTerminal DEX price vs CoinGecko market
    price; >3% deviation flagged, >10% high. Plus reserve-as-%-of-FDV
    depth flags and near-ATL / 24h-range flags.
14. **Score history** — the UI remembers your last score per token and
    shows ▲/▼ delta since last check; deep links `#pools` `#screen`
    `#trending` `#watch` open those views directly.

## Agent interfaces (CLI + MCP)

The same brain runs headless and as a tool for other AI agents:

```bash
node agent.js bonk                       # one-token memo
node agent.js screen solana,bonk,dogwifcoin  # ranked basket
node agent.js newpools                   # scout fresh pools
node agent.js watch solana,bonk --interval 300 --rounds 12
#   ^ re-scores on an interval; prints ALERT only when a score moves
#     >=5 points or a new red flag appears (state in .agent-state.json)
npm start && node mcp.js                 # MCP server over stdio
```

`mcp.js` is a zero-dependency Model Context Protocol server exposing
`token_diligence`, `screen_tokens`, `compare_tokens`,
`new_solana_pools` and `mint_check` to MCP clients (Claude Code,
Cursor, …). Point the client at `node /path/to/mcp.js`; it calls the
local API (`AGENT_URL` overrides `http://localhost:8787`).

## Deploy

Zero dependencies, so any Node ≥20 host works: `Dockerfile`,
`render.yaml` (Render blueprint) and `Procfile` are included. Set
`COINGECKO_API_KEY` / `COINGECKO_KEY_TYPE=pro` in the host env.

## How CoinGecko API is used

- `GET /coins/markets?ids=…&sparkline=true&price_change_percentage=24h,7d,30d`
  — price, market cap, FDV, volume, supply, ATH, 7d sparkline → scoring inputs.
- `GET /coins/markets?category=solana-ecosystem&sparkline=true` — peer
  universe, scored for percentile + median benchmarks.
- `GET /search?query=…` — ticker/name resolution; multiple matches are
  shown for disambiguation instead of silently picking the first.
- `GET /coins/solana/contract/{mint}` — resolve a pasted Solana mint to a
  CoinGecko listing; unlisted mints are flagged high-risk.
- `GET /coins/{id}` — `platforms.solana` mint address, to attach the
  onchain check to a named coin.
- `GET /search/trending` + `GET /global` — discovery list and global
  market-cap / BTC-dominance context.
- GeckoTerminal (CoinGecko's onchain API)
  `GET /networks/solana/tokens/{mint}` — DEX reserve, pool count, FDV,
  24h DEX volume, CoinGecko id cross-match; DEX-vs-CoinGecko price gap.
- GeckoTerminal `GET /networks/solana/new_pools` — fresh-pool scout.
- Key handling: server-side only, from `COINGECKO_API_KEY` env or `.env`.
  `COINGECKO_KEY_TYPE=pro` uses `pro-api.coingecko.com` +
  `x-cg-pro-api-key` (hackathon Analyst key); `demo` uses
  `api.coingecko.com` + `x-cg-demo-api-key`. Never committed, never sent
  to the browser (`/api/health` reports only the key *type*).

Data attribution: CoinGecko + GeckoTerminal, shown in the app footer,
memo sources and JSON report.

## How Solana is used

- Paste any SPL mint address: live mint-account parse via Solana mainnet
  RPC `getAccountInfo` (mint/freeze authority, decimals, supply),
  cross-matched to CoinGecko + GeckoTerminal.
- Connect a Solana wallet (Phantom `window.solana`, read-only): address +
  live SOL balance via RPC `getBalance`. No signing, no transactions.
- Peer universe is the CoinGecko `solana-ecosystem` category; the
  onchain layer is Solana-specific (SPL mint authorities, Solana DEX pools).

## Scoring (transparent, `src/score.js`, unit-tested)

| Component | Weight | Input |
|---|---|---|
| Liquidity | 22% | 24h volume / market cap (log scale) |
| Size | 16% | market cap (log scale) |
| Dilution | 16% | FDV / market cap |
| Supply | 12% | % of supply circulating |
| Stability | 12% | annualised vol from 7d sparkline |
| Momentum | 12% | blended 24h/7d/30d change |
| Drawdown | 10% | worst peak-to-trough inside 7d sparkline |

Missing inputs score neutral (50) and lower the reported
**data-confidence %** instead of silently distorting the score.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/diligence?id=bonk` | coin, score breakdown, flags, onchain check, peer percentile, memo, sources |
| `GET /api/screen?ids=solana,bonk,…` | ranked basket screen with top flag per token |
| `GET /api/search?q=bonk` or `?q=<mint>` | listing matches, or mint onchain report |
| `GET /api/compare?ids=bonk,solana` | head-to-head winner per dimension |
| `GET /api/trending` | CoinGecko trending + global market context |
| `GET /api/newpools` | fresh Solana pools, depth-ranked, trap flags |
| `GET /api/screen?format=csv` | ranked screen as CSV download |
| `GET /api/wallet?address=…` | read-only SOL balance |
| `GET /api/health` | key type configured (never the key) |

## Roadmap

Telegram delivery for watch-mode alerts, LP-lock checks, Squads
treasury policy checks.

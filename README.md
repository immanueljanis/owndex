<p align="center">
  <a href="https://owndex.online"><img src=".github/readme/owndex-mark.svg" alt="Owndex mark" width="72" height="72"></a>
</p>

<h1 align="center">Owndex</h1>

<p align="center"><strong>Own what you buy.</strong><br>Point a camera at something you buy, understand the company with CoinGecko data, and own a piece of its tokenized stock on Solana from $1.</p>

<p align="center">
  <a href="https://owndex.online"><strong>Live app</strong></a> ·
  <!-- Demo video: replace this comment with <a href="VIDEO_URL">Demo video</a> · -->
  <a href="https://x.com/owndex">X @owndex</a> ·
  <a href="TECHNICAL.md">Technical reference</a>
</p>

<p align="center">Long Tail hackathon (CoinGecko API x Superteam) · Consumer Apps track</p>

## What it does

1. **Scan.** Point any camera at a can, a logo or a phone. The live scan names every brand it sees, even from the product alone (an iPhone means Apple), with the live price.
2. **Understand.** The brand page explains the stock in plain words: the 1-year line and range, what $10 a year ago is worth now, how easy it is to sell, what one token is, the company's products, news with why it matters, and an Ask box.
3. **Own.** Sign in with Google and buy from $1 in USDC. No crypto app, no SOL: Owndex pays the network fee.

<p align="center"><img src=".github/readme/scan-live-1440.webp" alt="Live scan: a Coca-Cola can and an iPhone, labeled Coca-Cola KO and iPhone, Apple AAPL with live prices" width="820"></p>
<p align="center"><sub>Real-time scan on the live site. A test video stands in for the camera.</sub></p>

<p align="center"><img src=".github/readme/brand-meta-intel.webp" alt="The Meta Platforms brand page: price, 1-year line and range, at-a-glance tiles, What you own, Known for with product logos, Ask and the order panel" width="820"></p>
<p align="center"><sub>The brand page as company intelligence.</sub></p>

<p align="center"><img src=".github/readme/own-success.webp" alt="Success screen: You own a piece of Nvidia, you pay 1.00 USDC, network fee $0 we pay it" width="620"></p>
<p align="center"><sub>A real $1 buy on Solana mainnet.</sub></p>

## How CoinGecko API is used

CoinGecko data drives every screen. The key stays on the server, and every screen shows "Data by CoinGecko API".

| Screen | CoinGecko endpoints |
| --- | --- |
| Scan and search: match the brand to a tokenized stock, show the live price | `/rwas/list`, `/rwas/{id}` |
| Brand page: price, 1-year line and range, "$10 a year ago" | `/rwas/{id}` (tokens, tokenized and perps market data), `/rwas/{id}/market_chart` |
| Market intelligence: ease of selling, holders, trades today, what one token is, the issuer | `/rwas/{id}/tickers?depth=true`, `/onchain/networks/solana/tokens/multi/{mints}` (top pools), `/onchain/networks/solana/tokens/{mint}/info`, `.../holders_chart`, `/rwas/issuers/{id}` |
| News | `/insights`, `/news` |
| My brands and wallet | `/onchain/wallets/{address}/balances`, `/onchain/wallets/{address}/pnl`, `/rwas/issuers/list` |
| Buy and sell: refuse any mint that is not a tokenized stock, pick the best version | `/rwas/issuers/list`, `/rwas/issuers/{id}`, the brand calls |

Cache times, budgets and field rules: [TECHNICAL.md](TECHNICAL.md#how-coingecko-api-is-used).

## How Solana is used

- Users buy and sell tokenized stocks (xStocks and other RWA tokens) for **USDC on Solana mainnet**, through **Jupiter Swap V2**.
- **Privy** Google sign-in creates an embedded Solana wallet. Phantom also works.
- The user signs as the taker. The **Owndex fee wallet co-signs as the fee payer**, so users need no SOL. Before it signs, the server checks every transaction: only known programs, only the fee and one token account rent, and a simulation that caps its loss.
- Stock tokens are **Token-2022** with the scaled UI amount extension; the server reads each mint to count real shares.

**Proof on mainnet:** a test wallet that never held SOL made four swaps through Owndex, and the fee wallet paid every fee. For example, [buy 1 USDC → 0.00805748 NVDAx](https://solscan.io/tx/4etSGiXUW3G64MikMtoghXC5B8HPBozAhLrgVoBrCueHHcuLAMNRpaeZeY539jE3grtFKGoszBRnXFqgWyDVR7SC) and [sell 100% → 1.000227 USDC](https://solscan.io/tx/5Q2MCV3ch4Tci6ecnQVs11XyNfuxbRgjWymzAYk23CM6N8hSEFAms1qrLGbJjCeKhPDeABbdcNQkx8jfAjYsw29k).

Swap flow, fee payer guard and caps: [TECHNICAL.md](TECHNICAL.md#how-solana-is-used).

## Run it locally

1. Install Node 24.2 or later, then run `npm install`.
2. Copy `.env.example` to `.env` and set `COINGECKO_API_KEY` (CoinGecko Pro).
3. Optional: `AI_API_KEY` (DeepSeek) for scan, profile, news and Ask; `NEXT_PUBLIC_PRIVY_APP_ID` for sign-in.
4. Run `npm run dev`: the API on port 3001, the web app on port 3000.
5. Open `http://localhost:3000`.

The read flow needs no database. Buy and sell also need `DATABASE_URL`, `SOLANA_RPC_URL` and `FEE_PAYER_SECRET_KEY`. Every variable is in [`.env.example`](.env.example) and [TECHNICAL.md](TECHNICAL.md#environment).

## Built with

CoinGecko API · Solana · Jupiter · Privy · DeepSeek · Next.js · Hono · PostgreSQL · Easypanel. Monorepo: `apps/web` (Next.js), `apps/api` (Hono), `packages/core` (logic). CI runs 1,124 tests on a real PostgreSQL and builds both Docker images on every pull request.

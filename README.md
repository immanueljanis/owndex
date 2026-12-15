<p align="center">
  <a href="https://owndex.online"><img src=".github/readme/owndex-mark.svg" alt="Owndex mark" width="80" height="80"></a>
</p>

<h1 align="center">Owndex</h1>

<p align="center"><strong>Own what you buy.</strong></p>

<p align="center">Point a camera at something you buy. Owndex finds the company behind it, explains its stock with CoinGecko data, and lets you own a piece of it on Solana from $1.</p>

<p align="center">
  <a href="https://owndex.online"><strong>Live app</strong></a> ·
  <a href="https://x.com/owndex">X @owndex</a> ·
  <!-- Demo video: coming soon. Replace this comment with: <a href="VIDEO_URL">Demo video</a> · -->
  <a href="#run-it-locally">Run it locally</a> ·
  <a href="#proof">Proof on mainnet</a>
</p>

<p align="center">Long Tail hackathon (CoinGecko API x Superteam), Consumer Apps track</p>

## The problem

People pay brands every day, but few of them own a piece of those brands. Tokenized stocks on Solana make a share of Apple or Coca-Cola available from $1. Today they feel like crypto, not like shopping: a wallet app, SOL for gas, tickers and several token versions of one stock.

## The solution

Owndex starts from the thing in your hand.

1. **Scan.** Point the camera at a can, a logo or a phone, or type a brand. Owndex names the brand and the company that owns it, for example Meta for Instagram. CoinGecko data finds its tokenized stock.
2. **Understand.** The brand page explains the stock in plain words: the 1-year line and range, what $10 from a year ago is worth now, how easy it is to sell, what one token is, what the company is known for, and the news with why it matters.
3. **Own.** Sign in with Google and buy from $1 in USDC. Owndex picks the Solana token version that gives the most shares for the amount, and Owndex pays the network fee.

**Try it:** on a phone, open [owndex.online](https://owndex.online), tap Launch app and turn on the camera. On a laptop, type a brand name, upload a photo or open a brand page such as [Meta](https://owndex.online/app/b/meta-platforms).

## Features

### 1. Real-time scan

The camera finds brands live, more than one at a time. Each label shows the product, the brand, the stock ticker and the price from CoinGecko data. Owndex also names a brand from the product with no logo: an iPhone means Apple. Tap a label to open the brand page.

<p align="center"><img src=".github/readme/scan-live-1440.webp" alt="The scan page with the camera on: a Coca-Cola can labeled soda can, Coca-Cola, KO $91.94, and an iPhone labeled iPhone, Apple, AAPL $331.96" width="820"></p>
<p align="center"><sub>The live site on 2026-12-15. A test video stands in for the camera. One detect call named both brands.</sub></p>

The scan sends a frame only when the camera is steady and the scene changed, one frame at a time and at most 12 per minute. It pauses after 60 seconds without a tap. No camera? Type a name or upload a photo.

### 2. The brand page as company intelligence

One page tells a beginner what they would own and why the company matters.

- **Price and the 1-year line**, with the 1-year range and where the price sits in it.
- **At a glance:** what $10 from a year ago is worth now, and how easy it is to sell (the buy size that moves the price 2 %). "More numbers" opens the holders on Solana, the traders today, the money held as tokens and more.
- **What you own:** one token against one share, in plain words. For example, 1 KOx = 1 Coca-Cola share, backed 1:1. The issuer and the token versions on Solana come with it.
- **Known for:** the products people know the company by, each with its logo, for example Facebook, Instagram and WhatsApp for Meta.
- **In the news:** dated news with one line on why it matters to an owner.
- **Ask:** a question by text or by voice. The answer comes only from the data on the page.

<p align="center"><img src=".github/readme/brand-meta-intel.webp" alt="The Meta Platforms brand page: price, 1-year line and range, the $10 a year ago and easy to sell tiles, What you own, the order panel, Ask, the company profile and Known for with product logos" width="820"></p>
<p align="center"><sub>The Meta Platforms brand page on the live site, 2026-12-15, 1440 px wide.</sub></p>

### 3. Own from $1, with no crypto app and no gas

- **Google sign-in.** Privy makes an embedded Solana wallet when you sign in. You need no wallet app. Phantom also works.
- **Pick an amount.** $1, $5, $10 or any amount up to $10,000, paid in USDC. The panel shows about how many shares you get.
- **Approve once.** You approve the swap in the Privy screen. Owndex pays the Solana network fee and the rent of your first token account for a stock, so you need no SOL. Jupiter takes its own small fee inside the swap.
- **Done.** The success screen links the transaction on Solscan.

<p align="center"><img src=".github/readme/own-success.webp" alt="The success screen: You own a piece of Nvidia. You pay 1.00 USDC, you get about 0.008082 NVDA, network fee $0 we pay it, and a See it on Solscan link" width="820"></p>
<p align="center"><sub>A real $1 buy of Nvidia on Solana mainnet, from a screen recording of the test wallet in <a href="#proof">Proof</a>.</sub></p>

### 4. My brands

Every brand you scan and every brand you own sit on one wall. You see what you buy next to what you own. The owned brands come from the stock holdings of your Solana wallet. The scanned brands stay in your browser.

## Proof

Each fact below was measured on 2026-12-15.

**Mainnet swaps.** The test wallet [`3vCGDQRutq8dPi6rQX1zd4mUjKCSA6oK5AAX71GggrNp`](https://solscan.io/account/3vCGDQRutq8dPi6rQX1zd4mUjKCSA6oK5AAX71GggrNp) got 5 USDC in one transfer and never held SOL. It then made these four swaps through Owndex and Jupiter:

| Time (UTC) | Direction | Amounts | The fee wallet paid | Transaction |
| --- | --- | --- | --- | --- |
| 08:04:49 | Buy | 1 USDC for 0.00801697 NVDAx | 800,995 lamports: the 10,470 network fee and 790,525 rent for the new NVDAx token account | [Solscan](https://solscan.io/tx/37BNeHspvDmcM2q5itXW9rvmDor61HDyggjCFpWPYPLZv5n5APb5J53GsUQkXUtJYjRjpPQrzY6HEQZCN24HV9kr) |
| 08:13:35 | Sell 100% | 0.00801697 NVDAx for 0.996539 USDC | 10,000 lamports, the network fee | [Solscan](https://solscan.io/tx/bQwd98Apbus8YsAnwz4PyLBnny74gspkY24SWvWaYZHkUT2Zo6uf5sMCmvnPrrcE2WvUfVZsohYet2vH3ijSUxe) |
| 11:57:58 | Buy | 1 USDC for 0.00805748 NVDAx | 10,044 lamports, the network fee | [Solscan](https://solscan.io/tx/4etSGiXUW3G64MikMtoghXC5B8HPBozAhLrgVoBrCueHHcuLAMNRpaeZeY539jE3grtFKGoszBRnXFqgWyDVR7SC) |
| 13:39:46 | Sell 100% | 0.00805748 NVDAx for 1.000227 USDC | 10,000 lamports, the network fee | [Solscan](https://solscan.io/tx/5Q2MCV3ch4Tci6ecnQVs11XyNfuxbRgjWymzAYk23CM6N8hSEFAms1qrLGbJjCeKhPDeABbdcNQkx8jfAjYsw29k) |

In each of the four transactions:

- the Owndex fee wallet [`5jWmnE2wEctsytNrxFvcMLauHCRkJMW7oMaeLr1g42Bv`](https://solscan.io/account/5jWmnE2wEctsytNrxFvcMLauHCRkJMW7oMaeLr1g42Bv) signed and paid the fee as the fee payer;
- the user wallet signed as the second signer;
- the SOL balance of the user wallet was 0 before and 0 after.

NVDAx is the NVIDIA xStock token, a Token-2022 mint. The figures come from `getSignaturesForAddress` and `getTransaction` on the public Solana mainnet RPC.

**Tests and CI.** Each pull request and each push to `main` runs the tests with a real PostgreSQL, then builds and starts both Docker images. The last run on `main` passed 1124 of 1124 tests ([run 49551318034](https://github.com/immanueljanis/owndex/actions/runs/49551318034)). Every swap order, cap and limit lives in PostgreSQL.

**Scan.** The live scan in the first screenshot named the Coca-Cola can and the iPhone in one detect call. Before that, DeepSeek brand detection read 4 of 4 test images in 0.7 to 1.1 s: a Coca-Cola can, a Starbucks cup, a plain wall and one product photo.

**Not measured yet.** The network calls of the Privy SDK after sign-in (see [Security](#security)).

## How CoinGecko API powers it

CoinGecko data drives every screen. The server calls the CoinGecko Pro API, and the key never reaches the browser. Every answer with CoinGecko data carries "Data by CoinGecko API", and the app shows the CoinGecko symbol next to that text.

| Screen | What the data does there | CoinGecko endpoints |
| --- | --- | --- |
| Landing page | Live prices, 1-year lines and plain answers for 11 brands | `/rwas/{id}`, `/rwas/{id}/market_chart`, `/onchain/networks/solana/tokens/multi/{mints}`, `/onchain/networks/solana/tokens/{mint}/holders_chart` |
| Live scan, photo and search | Matches the brand that the model names, or the typed name, to a tokenized stock. Each live label shows the ticker and the price. | `/rwas/list`, then the brand page calls for the price |
| Brand page: price and line (`/api/brand/{id}`) | Price, changes, the 1-year line, "$10 a year ago", pool size per Solana version, holders and perps volume | `/rwas/{id}` with `tokens`, `tokenized_market_data` and `perps_market_data`, `/rwas/{id}/market_chart` with `days=365`, `/onchain/networks/solana/tokens/multi/{mints}`, `/onchain/networks/solana/tokens/{mint}/holders_chart` |
| Brand page: at a glance and What you own (`/api/market/{id}`) | The 1-year range, how easy it is to sell, the price gap, the venues, holders and traders on Solana, the money held as tokens, the issuer and what one token gives | `/rwas/{id}/tickers` with `depth=true`, `/onchain/networks/solana/tokens/{mint}/info`, `/onchain/networks/solana/tokens/{mint}/holders_chart` with `days=max`, `/rwas/issuers/{id}`, and the brand page calls above |
| News on the brand page | CoinGecko insights and news come first, with their images. A web search fills only the free places. | `/insights`, `/news`. The images load through `/api/news-image` from `assets.coingecko.com` and `coin-images.coingecko.com`. |
| Ask on the brand page | The model answers only from the brand data above | The brand page calls |
| My brands and wallet | Stock holdings, value and profit or loss of the Solana wallet | `/onchain/wallets/{address}/balances`, `/onchain/wallets/{address}/pnl`, `/rwas/issuers/list`, `/rwas/issuers/{id}` |
| Buy and sell | Refuses a mint that is not a tokenized stock. The CoinGecko price is the reference for the best version and the saving. | `/rwas/issuers/list`, `/rwas/issuers/{id}`, the brand page calls |

The cache times, the budgets and the field rules are in [How CoinGecko API is used](#how-coingecko-api-is-used).

## How Solana is used, in short

- A user buys or sells a tokenized stock for USDC on Solana mainnet. Jupiter Swap V2 builds the swap.
- The user's wallet signs as the taker. The Owndex fee wallet signs as the payer, so the user needs no SOL.
- Before the fee wallet signs, the server checks the transaction. Only known programs may run, the fee wallet may only pay the fee and the rent of one token account, and a simulation limits its loss.
- The stock tokens use Token-2022 with the scaled UI amount extension. The server reads each mint to count the real shares and to compare the versions of one stock.
- The wallet page and My brands read the stock holdings and the USDC balance of the Solana wallet.

The full swap flow, the fee payer guard, the caps and the known limits are in [How Solana is used](#how-solana-is-used).

## Built with

- **CoinGecko API**: tokenized stock data, onchain pools, holders, wallet holdings and news.
- **Solana**: USDC and the Token-2022 stock tokens on mainnet.
- **Jupiter**: Swap V2 for the swap route and the quotes.
- **Privy**: Google sign-in and the embedded Solana wallet.
- **DeepSeek**: brand detection, the company profile, web news and Ask.
- **Next.js**: the web app.
- **Hono**: the API server.
- **PostgreSQL**: swap orders, caps, budgets and per-IP limits.
- **Easypanel**: two Docker images and the database.

## Run it locally

1. Install Node 24.2 or later, then run `npm install`.
2. Copy `.env.example` to `.env`. Set `COINGECKO_API_KEY` to a CoinGecko Pro API key.
3. For scan, profile, news and Ask, set `AI_API_KEY` to a DeepSeek API key. For sign-in, set `NEXT_PUBLIC_PRIVY_APP_ID`.
4. Run `npm run dev`. It starts the API on port 3001 and the web app on port 3000.
5. Open `http://localhost:3000`.

The read flow needs no database. Buy and sell also need `DATABASE_URL`, `SOLANA_RPC_URL` and `FEE_PAYER_SECRET_KEY`. See [Setup](#setup) and [Environment](#environment).

## Roadmap

- **A 1 % platform fee.** It is designed and not built yet.
- **Scan history on the server**, so My brands follows the account to each device.
- **A deposit QR code on the wallet page.**
- **More issuers and more chains.**

## Technical reference

The sections below hold the full technical detail: [Architecture](#architecture), [Web interface](#web-interface), [Setup](#setup), [Environment](#environment), [API routes](#api-routes), [How CoinGecko API is used](#how-coingecko-api-is-used), [How DeepSeek is used](#how-deepseek-is-used), [How Solana is used](#how-solana-is-used), [Deploy](#deploy) and [Security](#security).

This repository is an npm-workspaces monorepo with no other build tool:

| Folder | Package | What it holds |
| --- | --- | --- |
| `apps/web` | `@owndex/web` | The web interface, a Next.js 16 app. It has no `/api` route of its own: `apps/web/proxy.ts` sends each `/api` call to the API service. |
| `apps/api` | `@owndex/api` | The API server, a Hono app with a JSON API under `/api`. |
| `packages/core` | `@owndex/core` | The business logic and the response types: CoinGecko, DeepSeek, Jupiter, Solana, PostgreSQL and the swap rules. The apps import it as `@owndex/core/<file>.ts`. |

Each package lists only the npm packages it uses, so the API image holds no Next or React, and the web image holds no database driver or AI SDK. The web app imports from `@owndex/core` only types and a few modules without secrets. The modules that read the environment import `server-only`, so a browser bundle that reaches one fails the build.

## Architecture

- One npm-workspaces repository: `apps/web` is the Next.js web app, `apps/api` is the Hono API server, and `packages/core` holds the business logic.
- The web app has no API of its own. It sends each `/api` call to the API service, so the web service holds no secret.
- PostgreSQL keeps the swap orders, the daily caps, the budgets and the per-IP limits, so all API replicas share them.
- Two Docker images run on Easypanel. Only the web service has a public domain. The API service and PostgreSQL stay on the internal network.

The details are in [Deploy](#deploy) and [Security](#security).

## Web interface

The web interface is a Next.js app router app in `apps/web`.

| Path | Source | What it is |
| --- | --- | --- |
| `/` | `apps/web/app/(site)/` | The landing page. Its prices come from `/api/landing` on each request. |
| `/app` | `apps/web/app/(app)/app/` | Find a brand: camera, photo upload, typed search and sample names. |
| `/app/b/{id}` | `apps/web/app/(app)/app/b/[id]/` | The brand page. First the price and its 1 year line, with the 1-year range and the changes over 7 days, 30 days and the year under the line. Then two tiles with one figure, one small graphic and one caption each: what $10 put in a year ago is worth, and how easy it is to sell with the buy that moves the price 2 %. "More numbers" opens the rest of `/api/market/{id}`, for example the holders of every version with a pool, added up (a tooltip on the label says that a wallet that holds two versions counts twice), and the traders of today. Then "What you own": the token against one share, one line from the description of the issuer, the issuer and the versions on Solana, for the version that Owndex buys for the amount. Then the company profile of `/api/profile/{id}` (labeled as made with AI): 3 lines with a "Read more" button that also opens how it makes money, and the "Known for" products, each with its logo and one line on hover, focus or tap. Then the dated news with images (the first 2 on a laptop and the first 1 on a phone, and a "More news" button for the rest) and the question box. On a laptop the order panel and the question box share the right rail, which sticks as one unit. On a phone the question box follows the news and the order panel comes last, where a bar keeps the buy action one tap away. The best token version for the amount sits behind a small disclosure. Holder distribution, FDV, total supply and the all-time high and low of a token are not shown: the top 10 wallets of a token are mostly issuer wallets, and the supply and the peaks of thin pools mislead. |
| `/app/wall`, `/app/wallet` | `apps/web/app/(app)/app/wall/`, `apps/web/app/(app)/app/wallet/` | My brands and the wallet. |

The pages call the API on the same origin (`/api/...`). Sign-in uses Privy: Google, where Privy makes an embedded Solana wallet, or Phantom. `apps/web/components/app/AppWallet.tsx` mounts Privy, and `apps/web/lib/privy-wallet.ts` maps the Privy state to the `WalletState` of `apps/web/lib/wallet.tsx`. The wallet page reads the USDC balance from `/api/wallet/{address}` and opens the Privy funding and key export screens. On the brand page, `useTrade` runs the buy and sell flow of `apps/web/lib/trade.ts` with the signed-in wallet. The confirm sheet is a modal dialog, except while the wallet signs, so the Privy approval screen stays usable.

The pages load brand logos through `/api/logo/{slug}` and news images through `/api/news-image?url=`, so the browser never calls the Simple Icons CDN or a CoinGecko image host. A test in `packages/core/logo.test.ts` fails when a file under `apps/web` names the CDN host.

## Setup

1. Install Node 24.2 or later.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in the values. See [Environment](#environment).
4. Run `npm run dev`. It starts the API server on `http://localhost:3001` and the web app on `http://localhost:3000`, with `API_ORIGIN` pointing at the local API, and both read `.env`. Open `http://localhost:3000`. The API needs no database here: without `DATABASE_URL`, the daily counts, the per-IP limits and the minute budgets stay in process memory. Only the swap routes need `DATABASE_URL` also here, because the swap orders live only in PostgreSQL. Without it they answer `CONFIG_MISSING` after the input checks.
5. Run `npm run check` before a commit. It runs the unit tests, the production build and the secret search.
6. To run the lock tests of `packages/core/postgres.test.ts` against a real PostgreSQL, set `TEST_DATABASE_URL` to a throwaway database, for example `docker run --rm -d -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test postgres:17-alpine` and `TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres npm test`. The tests drop and make again the `public` schema of that database, so they refuse to run unless its host is `localhost` or `127.0.0.1` or its name contains `test`. Without the variable, `npm test` skips them. The workflow `.github/workflows/check.yml` runs `npm test` with a `postgres:17-alpine` service and `TEST_DATABASE_URL` on each pull request and each push to `main`.

To run the API server alone, run `npm run start:api`. It listens on `PORT` (default 3000). The API image also sets `NODE_ENV=production`, so the service there needs `DATABASE_URL`. This script does not read `.env`, so set the variables in the shell, or run `node --env-file=.env --conditions=react-server apps/api/main.ts`.

To test a running server by hand:

1. Start the API with `node --env-file=.env --conditions=react-server apps/api/main.ts`. To test the web app too, run `npm run build` and `npm start` with `API_ORIGIN` set to that API.
2. In a second terminal, run `node scripts/smoke.ts`. Set `BASE_URL` when the server does not use `http://localhost:3000`.
3. The script calls the search, brand, best and wallet routes. It checks the status, the `Cache-Control: no-store` header, the CoinGecko attribution and one expected value per route. It exits with code 1 when a check fails. It sends no swap request.
4. The Coca-Cola check needs a live Jupiter quote. Set `JUPITER_API_KEY` in the `.env` of the server for shared runs, because Jupiter without a key allows 0.5 requests per second.

## Environment

Every variable is read on the server, except `NEXT_PUBLIC_PRIVY_APP_ID`. Never put a real value in a tracked file.

| Variable | Required | What it does |
| --- | --- | --- |
| `COINGECKO_API_KEY` | Required | CoinGecko Pro API key. The server sends it in the `x-cg-pro-api-key` header. Without it, every route that reads CoinGecko answers `CONFIG_MISSING`. |
| `AI_API_KEY` | Required for `/api/detect`, `/api/news/{id}`, `/api/profile/{id}` and `/api/ask` | DeepSeek API key for the model calls that read a photo, find news, describe a company and answer questions. The server sends it in the `x-api-key` header. Without it, detect, profile and ask answer `CONFIG_MISSING`. News then gives only CoinGecko items, and answers `CONFIG_MISSING` when it finds none. |
| `FEE_PAYER_SECRET_KEY` | Required for the swap routes | Secret key of the fee wallet, as base58 text or a JSON array of 64 numbers. The wallet holds SOL only and pays the network fee of every swap. |
| `SOLANA_RPC_URL` | Required for the swap routes | Solana RPC endpoint. Without it, both swap routes answer `CONFIG_MISSING`. The other routes then use the public mainnet-beta endpoint. Set one provider node that keeps transaction history. The public endpoint is load balanced, and two of its nodes can disagree for a moment. The swap status checks need history. |
| `DATABASE_URL` | API service only. Required in production | PostgreSQL connection URL, for example `postgres://owndex:<password>@owndex_db:5432/owndex`. The server keeps its daily counts there: the sponsored swap caps (per wallet and for all wallets) and the daily budgets of `CG_DAILY_CAP`, `AI_DAILY_CAP`, `NEWS_DAILY_CAP`, `PROFILE_DAILY_CAP` and `ASK_DAILY_CAP`, in the table `daily_counts`. Thus a restart or a deploy does not reset them. It also keeps the swap orders there (`swap_orders`, `swap_answers`, `swap_settle`), and the per-IP limits of every route and the minute budgets of `CG_MINUTE_CAP` and `JUPITER_QUOTE_MINUTE_CAP`, in the UNLOGGED table `rate_windows`, so every API replica counts in the same windows. A database crash resets only these open windows. The API service makes its tables with ordered schema steps at its start, before it listens. The steps run on a connection of their own without the 5-second limits, and each lock wait stops after 10 seconds. A failed step stops the start with exit code 1. A single Next service runs the steps at its first use of the database, under the 5-second limits. The server records each step in `schema_steps` and runs the steps under an advisory lock, so two replicas that start together run each step once. Each step is idempotent, and each step must work with the code of the previous release: expand first, and contract in a later release. Its role needs the CREATE right on the schema only at a start that finds a new step. It deletes day counts more than 2 days old, a day count that a give back brings to 0, and ended rate windows once per minute, in batches of 1000 rows. Without it in production (`NODE_ENV=production`), every API call that checks a limit answers `CONFIG_MISSING`. Only a logo from the cache of `/api/logo/{slug}` checks none. Without it outside production (`npm run dev`, the tests), the counts and the limits stay in process memory, and the swap routes answer `CONFIG_MISSING`. When the database fails or a statement gets no answer in 5 seconds, the per-IP limits count in the memory of each replica, with one log line per failed check. Thus the routes keep working, with a per-IP limit per replica. The budgets and the caps stay fail-closed: a call that must count a budget or a cap unit answers `BUSY` (503), and no paid or sponsored request goes out. Each step has its own 5-second limit (the wait for a connection, then each statement), so a two-key cap check can take up to about 20 seconds before `BUSY`. |
| `JUPITER_API_KEY` | Required in production | Jupiter API key, sent in the `x-api-key` header. Without it, Jupiter allows about 30 calls per minute (0.5 requests per second) for the whole server. A busy server then gets Jupiter 429 answers, and its brands show as not tradable. A production server without the key logs one warning at its first Jupiter call. |
| `JUPITER_QUOTE_MINUTE_CAP` | Optional | Most Jupiter quote calls the whole server sends per minute. Default 40. The brand probe and the best pick use quotes. Orders and executes have no such cap. A used-up cap answers `BUSY` (503) on `/api/best`, and the brand probe then counts as a failed quote. |
| `APP_ORIGIN` | Optional | Origin of the web app, for example `https://owndex.app`. When set, a request with another `Origin` header gets 403. |
| `API_ORIGIN` | Web service only. Required there | Internal URL of the API service, for example `http://owndex_api:3000`. Required on the web service. `apps/web/proxy.ts` sends every `/api` call to it and the landing page reads its prices from it, so the web service needs no secret. Without it, each `/api` call answers 500 `CONFIG_MISSING`. `npm run dev` sets it to the local API. Never set it on the API service. |
| `CG_MINUTE_CAP` | Optional | Most CoinGecko calls the whole server sends per minute. Default 400. |
| `CG_DAILY_CAP` | Optional | Most CoinGecko calls the whole server sends per UTC day. Default 15000. A used-up budget answers `BUSY` (503). |
| `AI_DAILY_CAP` | Optional | Most model calls the whole server sends per UTC day. Detect, news, profile and ask calls all count. Default 2000. A used-up budget answers `BUSY` (503). |
| `AI_BASE_URL` | Optional | Base URL of the Anthropic-format model API. Default `https://api.deepseek.com/anthropic`. The server sends `/v1/messages` under it. It must use https; plain http works only for `localhost` and `127.0.0.1`. Any other value answers `CONFIG_MISSING`. The client follows no redirect. |
| `DETECT_MODEL` | Optional | Model for brand detection. Default `deepseek-flash`. The model must read images: `deepseek-flash` does, `deepseek-v4-pro` does not. |
| `NEWS_DAILY_CAP` | Optional | Most model calls for company news per UTC day. Default 200. Each call also spends one `AI_DAILY_CAP` unit. News calls the model only when CoinGecko gives fewer than 3 items. A used-up budget answers `BUSY` (503), or gives only the CoinGecko items when there are some. |
| `NEWS_MODEL` | Optional | Model for company news. Default `deepseek-flash`. |
| `PROFILE_DAILY_CAP` | Optional | Most model calls for company profiles per UTC day. Default 100. Each call also spends one `AI_DAILY_CAP` unit. A profile is cached per brand for 7 days, so a call happens only on a cache miss. A used-up budget answers `BUSY` (503). |
| `ASK_DAILY_CAP` | Optional | Most model calls for brand questions per UTC day. Default 500. Each call also spends one `AI_DAILY_CAP` unit. A used-up budget answers `BUSY` (503). |
| `ASK_MODEL` | Optional | Model for brand questions. Default `deepseek-flash`. |
| `FEE_PAYER_MAX_LOSS_LAMPORTS` | Optional | Most lamports the fee wallet may lose in one simulated swap. Default 5000000. |
| `SPONSOR_GLOBAL_DAILY_CAP` | Optional | Most sponsored swaps for all wallets per UTC day. Default 200. |
| `BASE_URL` | Optional | Server address for `scripts/smoke.ts` only. Default `http://localhost:3000`. |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Optional | Public app id of the Privy app for sign-in. It is a build argument: `env` in `apps/web/next.config.ts` writes the build value into the client and the server bundles, so set it before `npm run build` or `npm run dev`. A value set only when the server starts has no effect. Build again after a change. A Privy app id has 25 characters. Without an id, or with an id of another length, the app stays signed out and each sign-in button says "Sign-in is not set up". The API does not read it. In the Privy dashboard, turn on Google login, wallet login and Solana embedded wallets, and add each app origin, for example `http://localhost:3000` and the public domain. Privy refuses its frame on an origin that is not in that list, and sign-in then shows "Sign-in is unavailable right now" after 10 seconds. |

A cap variable that is empty, zero, negative or not a whole number falls back to its default.

## API routes

Each limit counts requests per client IP address. An IPv6 client counts as its /64 prefix, because one subscriber can use any address of that prefix. A request over the limit gets 429 `RATE_LIMITED`.

The routes brand, market, best, wallet, ask and news call CoinGecko or Jupiter for each new id or address. They also share two limits per IP address: 30 calls per minute and 1000 calls per 24 hours, counted from the first call of the address. A call counts against them after the minute limit of its own route accepts it. A call that the shared minute limit refuses does not count against the shared day limit. A call that a shared limit refuses does not count against the own day limit of ask or news. One brand call that misses the cache can send up to 6 CoinGecko calls, and one market call up to 10, plus one for each issuer that is not cached (34 issuers, each kept 24 hours and shared with the mint index). Thus one address can use up to about 10000 of the 15000 daily CoinGecko calls, not all of them. Brand, market and best have no limit of their own, because the shared limit is stricter. Landing reads eleven fixed brands and keeps each card for 5 minutes (30 seconds when it is missing), so a caller cannot make it reach CoinGecko more often. It keeps only its own limit and spends no unit of the shared limits. Search reads the cached RWA list, so it keeps only its own limit. Profile also reads only the cached RWA list, and it keeps each profile for 7 days per brand, so it keeps only its own minute limit. Logo calls only the Simple Icons CDN, so it also keeps only its own limit. Detect calls the model, then loads the brand data of the matched stock (cached for 60 seconds per brand), so it can reach CoinGecko and Jupiter. It does not use the shared limits and keeps only its own: 60 per minute and 200 per day. Thus the camera scan can send one frame per second, but the `detect-day` limit of 200 allows at most 200 frames per day for one address. The live camera scan of the web app sends a frame only when the camera is steady and the scene changed, one at a time and at most 12 per minute, and it pauses after 60 seconds without a tap and while the tab is hidden.

| Method | Path | Returns | Limit per IP |
| --- | --- | --- | --- |
| GET | `/api/search?q=` | Up to 8 tokenized stocks and ETFs whose name or symbol matches `q` (1 to 60 characters). | 120 per minute |
| GET | `/api/brand/{id}` | The data of one brand. It holds the price and changes, the 1 year chart, the "if you bought" figure and every Solana version with its pool size. It also holds the liquidity level, holders, perps volume and a `tradable` flag. Jupiter decides `tradable`. `answers` holds the figures that the brand page words. `order` holds the USD limits of one buy. See [Computed fields](#computed-fields). | Shared limits only |
| GET | `/api/market/{id}` | The market data of one brand beyond `/api/brand/{id}`: `{ id, versions, price, adoption, activity, attribution }`. `versions` holds the Solana versions with a pool, most liquid first, at most 3, or the first version when none has a pool. Each has `mint`, `holding` (`symbol`, `issuer`, `backed`, `dividends`, `quote`, `website`), `issuer` (`name`, `logo`, `marketCapUsd`, `volume24hUsd`, `tokens`) and `impact` (`costUp2PctUsd`, `spreadPct`, `solanaVenues`, `venueCount`). The page shows the version that Owndex buys for the amount. `price` holds `change30dPct`, `change200dPct`, `range1y` (`lowUsd`, `highUsd`, `nowUsd`) and `spark7d` (at most 56 prices of 7 days). `adoption` holds `marketCap`, the money held in every tokenized version of the stock over 1 year as `{ fromTs, toTs, values }` with at most 52 values, and `holders`, the holders of each version with a pool in `versions` added up as `{ count, versions, series }`. `activity` holds `buys`, `sells` and `traders` of the last 24 hours in the main Solana pool of each version. Each part is null when its data is missing or its read failed. See [Computed fields](#computed-fields). | Shared limits only |
| GET | `/api/landing` | One card per landing brand: `{ cards: { ko, aapl, mcd, nflx, sbux, meta, spot, nke, tsla, googl, nvda }, attribution }`. Each card holds the id, name, symbol, price, 24 hour and 1 year change, a 52-point 1 year line and the liquidity level. A brand that fails, has no price or takes longer than 3.5 seconds is `null`. It reads CoinGecko only, with no Jupiter quote. Each card is kept on its own for 5 minutes, or for 30 seconds when it is `null`. | 120 per minute |
| GET | `/api/best/{id}?usd=` | The Solana version that gives the most shares for `usd`, the other versions and the saving. `usd` is a plain decimal from 1 to 10000 with at most 6 decimals, the same rule as the buy amount of a swap order. Text such as `1e1`, `0x10` or `.5` gives `INVALID_INPUT`, and the server checks it before any upstream call. | Shared limits only |
| GET | `/api/wallet/{address}` | The tokenized stocks of a Solana wallet with value and profit or loss, the total in USD and the USDC balance. Each holding has `uiAmount`, `rawAmount`, `decimals` and `shares`. `uiAmount` counts tokens (`rawAmount / 10^decimals`), not shares. `rawAmount` is the whole number of token units as text. It is a snapshot from the CoinGecko indexer, up to 30 seconds old (the cache time of this route) plus the lag of the indexer, so it can differ from the live balance. For an exact "Sell 100%", the client reads the balance of the token account from its own wallet RPC and sends that as `amount`. A sell order that sends a stale `rawAmount` can fail or leave a small rest. `shares` is `rawAmount / 10^decimals` times the scaled UI multiplier of the mint, with the decimals read from the mint on chain, not the float balance of CoinGecko. It is `null` when the mint read fails or the decimals of the mint differ from `decimals`. Each holding also has `brand`, `ticker` and `sellOptions`. See [Computed fields](#computed-fields). | 30 per minute |
| GET | `/api/news/{id}` | Up to 3 news items from the last 30 days about one brand: `{ items: [{ title, url, source, publishedAt, image, whyItMatters, from }], attribution }`. CoinGecko comes first: the insights and news of up to 3 versions of the stock, for example xStock and Ondo. Insights come before news, with one item per title. A CoinGecko news entry counts only when its `type` is `news` and it relates to at most 3 coins, because a guide or a market-wide note is not about the company. A CoinGecko entry dated more than 1 hour in the future is dropped. The CoinGecko items are newest first. The web search of the model fills only the free places, after the CoinGecko items. `from` is `"coingecko"` or `"web"`. A CoinGecko insight has `url` null, `source` "CoinGecko" and its summary as `whyItMatters`. A CoinGecko news item has its link and source name, and `whyItMatters` null. `image` is the CoinGecko image url of a CoinGecko item when it is an https url on `assets.coingecko.com` or `coin-images.coingecko.com`, and null for every other item. The client loads it through `/api/news-image?url=`. `publishedAt` is an ISO time for every item. A web item has the exact link of a search result. Its title and source come from that result. Its date comes from the date of the search result, else from the date that the model reads in that result (`report_news` asks for it as YYYY-MM-DD). The server keeps a web item only when that date parses and lies in the last 30 days, at most 1 day ahead, and else drops the item. The model is asked for pages in English only. Its `whyItMatters` is one plain sentence from the model. `attribution` is "Data by CoinGecko API" and is present only when the list holds a CoinGecko item. Without `AI_API_KEY`, or when the model call fails or is busy, the route gives the CoinGecko items. With no CoinGecko item, it then answers `CONFIG_MISSING`, `BUSY` or `UPSTREAM_ERROR`. When the CoinGecko budget answers `BUSY`, the route sends no model call: it gives the CoinGecko items that it has, or answers `BUSY` when it has none. An empty list is a valid answer. | 30 per minute and 60 per day |
| GET | `/api/news-image?url=` | The image of a CoinGecko news item, so the browser reads images only from the app origin. `url` is the `image` of a news item: an https url of at most 2048 characters on `assets.coingecko.com` or `coin-images.coingecko.com`, with no port and no user name. Any other url, a plain http url included, gives `INVALID_INPUT` before any request. The server follows no redirect, stops after 5 seconds and reads at most 2 MB. It sends only a JPEG, PNG, GIF or WEBP body, with the content type that the first bytes of the body show, never the upstream header. A redirect, a timeout, another status, a body over 2 MB or a body that is not such an image gives `UPSTREAM_ERROR`, and a missing image gives `NOT_FOUND`. The server keeps each image for 24 hours and each failure for 10 minutes, at most 300 entries and 32 MB in all, and drops the least recently used entry first. The answer has `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cache-Control: public, max-age=86400`. Any error answer is the JSON error body with `no-store`. | Store misses only: 60 per minute per address, 300 per minute for the whole server (503 `BUSY`). A stored image spends no unit. |
| GET | `/api/profile/{id}` | A short profile of the company of one brand: `{ whatItDoes, knownFor, products, sector, howItMakesMoney }`. `whatItDoes` is one or two plain sentences on what the company does and makes. `products` lists at most 6 products or brands that people know it by, for example Facebook, Instagram and WhatsApp for Meta, each as `{ name, about, slug }`: `about` is one plain line (at most 100 characters) or null, and `slug` is the Simple Icons slug that the model guesses for its logo, null unless it has the slug format of `/api/logo/{slug}`. `knownFor` lists the same names, for a client that reads names only. A client that gets a profile without `products` shows the `knownFor` names with their first letter. `sector` is two or three words, and `howItMakesMoney` is one sentence; each is null when the model gives none. The model (`deepseek-flash`) writes it from its own knowledge in one forced `report_profile` tool call, with no web search and no figures that change. The server cleans and cuts every text (300, 60 and 40 characters) and keeps at most 6 names. The web page labels it as a summary made with AI. The server checks `AI_API_KEY` and `AI_BASE_URL` (`CONFIG_MISSING`), then spends one `PROFILE_DAILY_CAP` and one `AI_DAILY_CAP` unit (`BUSY`), then calls the model. It caches each profile for 7 days per brand. An answer without a usable profile answers `UPSTREAM_ERROR` and is cached for 10 minutes. A failed call answers `UPSTREAM_ERROR` and is not cached. An id that is not in the RWA list answers `NOT_FOUND` before any model step. | 30 per minute |
| POST | `/api/detect` | Up to 3 brands that a photo shows, the most prominent first: `{ brands: [...], ...first brand, attribution }`. Each item of `brands` has the brand, parent company, ticker, item, item price, confidence, `product` (the thing the model sees, for example `iPhone`), `via` (how the model knew the brand) and `box`, the approximate place of the brand in the photo. The model can name a brand from the product alone, for example Apple from an iPhone with no logo. When a stock matches, the item also has that stock (`match`), its price (`priceUsd`) and a `tradable` flag. `kind` and `ownedBy` tell the client which result to show. The top-level fields repeat the first item, so a client that reads one brand still works. A photo without a brand gives `brands: []` and kind `unknown` at the top level. One request is one model call and spends one `AI_DAILY_CAP` unit, whatever the number of brands. See [Computed fields](#computed-fields). Body: `{ image: { base64, mediaType } }`. `mediaType` is `image/jpeg`, `image/png` or `image/webp`. `base64` has at most 2,000,000 characters. | 60 per minute and 200 per day |
| GET | `/api/logo/{slug}?color=` | The SVG logo of a brand from Simple Icons (`https://cdn.simpleicons.org`). `slug` is 1 to 64 characters of a-z and 0-9. `color` is optional: 6 hex digits without `#`, which draw the logo in that color. A bad slug or color gives `INVALID_INPUT`. A logo that Simple Icons does not have gives `NOT_FOUND`. A failed request, an answer after more than 5 seconds, an answer over 100 KB or an answer that is not an SVG gives `UPSTREAM_ERROR`. The server keeps each logo for 24 hours per slug, a missing logo for 10 minutes and another failure for 1 minute. The answer has `Content-Type: image/svg+xml`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `Cache-Control: public, max-age=86400`. A missing logo (404) has `Cache-Control: public, max-age=600`. Any other error answer is the JSON error body with `no-store`. | Cache misses only: 60 per minute per address, 300 per minute for the whole server (503 `BUSY`). A cached logo spends no unit. |
| POST | `/api/ask` | A short answer to one question about one brand: `{ answer, attribution }`. Body: `{ id, question }`. `question` has 1 to 500 characters. The model answers only from the brand data of `/api/brand/{id}`, without the raw 1 year chart. The `ifBought` figure keeps the 1 year summary. The answer has two to four plain sentences that a voice can read aloud. The system prompt tells the model to explain data only and never to tell the user to buy or sell. This is a prompt rule, not a filter on the answer. A refusal, an answer that stops for another reason and an empty answer return a fixed sentence. An answer cut at the output limit answers `UPSTREAM_ERROR`. Each call is one paid model request, and the server keeps no history and no cache. | 20 per minute and 100 per day |
| POST | `/api/swap/order` | A swap transaction that the fee wallet has signed, for the user to sign. Body: `{ wallet, side, mint, amount }`. | 20 per hour |
| POST | `/api/swap/execute` | The result of the swap after the server sends the signed transaction to Jupiter. Body: `{ requestId, signedTransaction }`. | 120 per minute |

`GET /health` answers 200 `{ "ok": true }`. It is a liveness check: it has no limit and makes no database or upstream call. Both services answer it. From SIGTERM or SIGINT on, the API service answers 503 `{ "ok": false }` while its running requests finish.

On the API service, an unknown path, a wrong method and `OPTIONS` answer 404 `NOT_FOUND`. A path with a trailing slash reaches the same route. The API sends no CORS headers: the browser client calls it from the same origin, so the browser sends no preflight.

Every success body is the data object. Every body that holds CoinGecko data has `"attribution": "Data by CoinGecko API"`.

### Computed fields

The server computes the figures and rules below. The web client formats and words them. Three known exceptions stay in the client: the wall adds up the holdings of one brand across its issuers (`apps/web/lib/wall.ts`), the landing page computes its fixed example figures, and the amount box checks the typed text against `order` before it asks the server.

`answers` of `/api/brand/{id}` holds numbers, times in milliseconds and flags only:

| Field | Type | Rule |
| --- | --- | --- |
| `answers.change.day` | number or null | The 24 hour change in percent. Null when it is not a finite number. |
| `answers.change.week` | number or null | The 7 day change in percent. Null when it is not a finite number. |
| `answers.change.year` | `{ pct, sinceTs }` or null | The 1 year change in percent, with `sinceTs: null`. A chart shorter than one year gives the change since its first point, and `sinceTs` is the time of that point. Null when neither exists. |
| `answers.ifBought` | `{ stakeUsd, valueUsd, up, sinceTs }` or null | What `stakeUsd` (10 USD) put in one year ago (`sinceTs: null`) or at the first chart point (`sinceTs`) is worth now. `up` is true when `valueUsd` is at least `stakeUsd`. Null when the chart has no start price above 0 or no finite price now. |
| `answers.easy` | `{ level, reserveUsd }` | `level` is 3 (easy), 2 (ok), 1 (hard) or 0 (nothing to trade). A brand that no version can trade is level 0 whatever its pool. `reserveUsd` is the USD in the most liquid pool, and null at level 0. |
| `answers.people` | `{ holders, holdersChange7d, perpsVolume24hUsd, perpsOpenInterestUsd }` | `holders` is the holder count on Solana or null. `holdersChange7d` is the change over 7 days, null without a holder or without a count 7 days back. `perpsVolume24hUsd` (the 24 hour perps volume) and `perpsOpenInterestUsd` (the perps open interest) are null unless they are above 0. |
| `answers.versions` | `{ count, issuers }` | `count` is the number of Solana token versions of the stock. `issuers` lists their issuers once each, the issuer of the most liquid version first. |
| `order` | `{ minUsd, maxUsd }` | The USD limits of one buy: 1 and 10000. They are the constants that `/api/best/{id}` and `/api/swap/order` check, so the amount box of the client uses the same values. |

`/api/market/{id}` holds these computed fields:

| Field | Type | Rule |
| --- | --- | --- |
| `versions[].holding.backed` | boolean | True when the issuer description claims a 1:1 backing ("backed 1:1"). The description is read only when GeckoTerminal marks the token as verified (`gt_verified`). |
| `versions[].holding.dividends` | boolean | True when the issuer description says that dividends are reinvested. |
| `versions[].holding.quote` | string or null | The first sentence of the issuer description that says what the token gives (backed, 1:1, exposure, legal claim, represents or tracks), cut to 240 characters. The page shows it inside "How it works" as the words of the issuer. |
| `versions[].impact.costUp2PctUsd` | number or null | The USD that moves the price 2 % up: the sum of `cost_to_move_up_usd` over the Solana pools of the mint. A Solana pool is a ticker whose base or target is the mint address; CoinGecko gives DEX pairs as addresses in upper case, so the match ignores case. Tickers flagged `is_anomaly` or `is_stale` are dropped. |
| `versions[].impact.spreadPct` | number or null | The bid and ask spread in percent of the deepest Solana pool of the mint. |
| `versions[].impact.venueCount` | number | The venues that trade any version of the stock, on any chain. |
| `price.range1y` | `{ lowUsd, highUsd, nowUsd }` or null | The lowest and highest price of the 1 year chart. Both ends include the price now. It replaces the all-time high and low, which thin pools distort. |
| `adoption.holders` | `{ count, versions, series }` or null | `count` adds up the holders of each version with a pool in `versions`: `holders.count` of its token info, else the last point of its holder history. `versions` is how many versions it adds up, so a wallet that holds two of them counts twice. `series` adds up their holder histories on the dates that all of them share, as `{ fromTs, toTs, values }` with at most 52 values, and is null when a history is missing or fewer than 2 dates are shared. A version with no count makes `holders` null, because a total without it would look whole. |
| `activity.traders` | number | The unique traders of the last 24 hours, added up over the main pool of each version, so a wallet that trades in two pools counts twice. |

Each holding of `/api/wallet/{address}` has these fields:

| Field | Type | Rule |
| --- | --- | --- |
| `brand` | string | The token name without the issuer words. `Tesla xStock` gives `Tesla`, and `Starbucks (Ondo Tokenized Stock)` gives `Starbucks`. |
| `ticker` | string | The token symbol in capitals without the issuer suffix that the token name names. `TSLAx` of `Tesla xStock` gives `TSLA`, and `SBUXON` of `Starbucks (Ondo Tokenized Stock)` gives `SBUX`. |
| `sellOptions` | `Array<{ fraction, valueUsd, shares, tooSmall }>` | The parts of the holding that a user can sell: `fraction` 0.25, 0.5 and 1, in that order. `valueUsd` and `shares` are that part of the value and the shares of the holding, and each is null when the holding has no price or no known share count. `tooSmall` is true for a part under 1 USD (the buy minimum) that is not the whole holding. |

The body of `/api/detect` has these fields:

| Field | Type | Rule |
| --- | --- | --- |
| `brands` | array of 0 to 3 items | One item per brand, in the order of the model. Each item has the fields of this table except `brands`. The server skips an item without a brand, parent company or ticker, and an item whose name (brand, else parent company, else ticker, in lower-case letters and digits) is already in the list. |
| `product` | string or null | The thing the model sees, for example `iPhone` or `PlayStation controller`, cleaned and cut to 100 characters like the other text fields. |
| `via` | `"logo"`, `"product"`, `"text"` or null | How the model knew the brand: from its logo, from the product itself (shape, design, packaging or a screen), or from written text. Any other value is null. The prompt asks for a lower confidence when only the product gives the brand, and a match still needs confidence 0.5. |
| `box` | `{ x, y, width, height }` or null | Where the brand sits in the photo: the top left corner and the size, each as a fraction from 0 to 1 of the photo width or height. It is a guess of the model, so it is approximate. Null when the model gives none, a value is not a finite number, the width or the height is not above 0, or the box passes an edge of the photo. |
| `kind` | `"buyable"`, `"not-buyable"`, `"no-stock"` or `"unknown"` | `buyable` is a matched stock that is tradable. `not-buyable` is any other match, also when the brand lookup failed. `no-stock` is a brand with no matched stock. `unknown` is a photo with no brand. |
| `ownedBy` | string or null | The parent company when it is not the brand itself, for example `Meta` for `Instagram`. Null when the brand or the parent is missing, or when one name holds the other after both are cut to lower-case letters and digits (`Apple` and `Apple Inc.`). |

Every error has the same body:

```json
{ "error": { "code": "INVALID_INPUT", "message": "..." } }
```

| Code | HTTP status |
| --- | --- |
| `INVALID_INPUT` | 400 |
| `NOT_FOUND` | 404 |
| `UNKNOWN_MINT` | 400 |
| `AMOUNT_TOO_SMALL` | 400 |
| `NO_ROUTE` | 409 |
| `SPONSOR_LIMIT` | 429 |
| `RATE_LIMITED` | 429 |
| `GUARD_REJECTED` | 422 |
| `ORDER_NOT_FOUND` | 404 |
| `ORDER_EXPIRED` | 410 |
| `OUTCOME_UNKNOWN` | 409 |
| `SWAP_PENDING` | 409 |
| `TX_MISMATCH` | 400 |
| `INSUFFICIENT_FUNDS` | 400 |
| `FORBIDDEN` | 403 |
| `UPSTREAM_ERROR` | 502 |
| `BUSY` | 503 |
| `CONFIG_MISSING` | 500 |
| `INTERNAL` | 500 |

`/api/swap/order` checks a call in this order, and the first check that fails gives the answer:

1. The origin (`FORBIDDEN`), the per-IP limit (`RATE_LIMITED`) and the body (`INVALID_INPUT`).
2. `wallet`, then `side` (`INVALID_INPUT`).
3. `amount` (`INVALID_INPUT` or `AMOUNT_TOO_SMALL`). A bad amount takes no slot.
4. A started swap of the wallet that is not settled (`SWAP_PENDING`).
5. The open orders of the wallet, then the daily caps (`SPONSOR_LIMIT`).
6. `mint` (`UNKNOWN_MINT`).
7. The Jupiter order, then the check of the fee wallet (`GUARD_REJECTED`).

## How CoinGecko API is used

The server calls the CoinGecko Pro API (`https://pro-api.coingecko.com/api/v3`). The browser never calls it. The key stays on the server and goes only in the `x-cg-pro-api-key` header, never in a URL.

All calls go through one function. The whole server may send 400 CoinGecko calls per minute (`CG_MINUTE_CAP`) and 15000 per UTC day (`CG_DAILY_CAP`). A call that would pass a budget is not sent, and the route answers `BUSY` with status 503. The minute budget is checked first, so a call that it refuses does not use a daily unit. A cached answer costs no call. A CoinGecko 429 or 5xx becomes `UPSTREAM_ERROR` with status 502. A call that has its own cache (the RWA list, the brand reads and the issuer answers of the mint index) also keeps an `UPSTREAM_ERROR` or a `NOT_FOUND` for 10 seconds, so an outage does not send one request and spend one budget unit for each caller. A `BUSY` answer is never kept. Error messages never carry the CoinGecko body.

Every response body that holds CoinGecko data carries `"attribution": "Data by CoinGecko API"`. The app and the site show the official CoinGecko symbol from the CoinGecko brand kit (`public/coingecko.svg`, unchanged) before each "Data by CoinGecko API" text, and both footers link it to the CoinGecko API page. These are the bodies of `/api/search`, `/api/brand/{id}`, `/api/landing`, `/api/best/{id}`, `/api/wallet/{address}`, `/api/detect` and `/api/ask`. The body of `/api/news/{id}` carries it when the list holds a CoinGecko item. The web client must show that credit wherever the data appears. A news body with web items only has no attribution field.

| Route | CoinGecko endpoints | Cache time |
| --- | --- | --- |
| `/api/search` | `/rwas/list` | 24 hours. The search runs in memory on the cached list. |
| `/api/brand/{id}` | `/rwas/list` (rejects an unknown id before any other call), `/rwas/{id}` with `tokens`, `tokenized_market_data`, `perps_market_data` and `sparkline`, `/rwas/{id}/market_chart` with `days=365`, `/onchain/networks/solana/tokens/multi/{mints}` with `include=top_pools`, `/onchain/networks/solana/tokens/{mint}/holders_chart` | The list 24 hours. The CoinGecko part of the brand answer 60 seconds per brand, also when the holders call failed. The Jupiter probe of each version 60 seconds per mint, or 10 seconds when its quote threw. |
| `/api/market/{id}` | The same `/rwas/list`, `/rwas/{id}`, `market_chart` and `tokens/multi` URLs as `/api/brand/{id}`, so a page view reads each of them once. New: `/rwas/{id}/tickers` with `depth=true` (1 call), `/onchain/networks/solana/tokens/{mint}/info` (1 call per listed version, at most 3), `/onchain/networks/solana/tokens/{mint}/holders_chart` with `days=max` (1 call per listed version with a pool, at most 3) and `/rwas/issuers/{id}` (1 call per issuer of a listed version, the same URL as the mint index). Thus a page view sends at most 10 new calls, and none once each is cached. | The shared URLs 60 seconds. Tickers 5 minutes per brand. Token info 24 hours per mint. Holder history 6 hours per mint, because its points are weekly. Issuer 24 hours per issuer. A failed tickers, info, holders or issuer read gives null for its part and is kept 10 seconds. |
| `/api/best/{id}` | The same calls as `/api/brand/{id}`. Jupiter quotes give the shares of the best pick. The CoinGecko price of the brand is the reference for the unit check and the saving. | 60 seconds for the brand data |
| `/api/wallet/{address}` | `/onchain/wallets/{address}/balances` with `networks=solana`, `/onchain/wallets/{address}/pnl` with `networks=solana` and `per_page=300`, and the mint index below. The Solana RPC mint read of each held stock gives `shares`. | 30 seconds per address. The mint read 1 hour per mint, read 4 mints at a time. |
| `/api/detect` | `/rwas/list` to match the detected brand, then the brand calls above for the price and the `tradable` flag | The list 24 hours. The brand data 60 seconds. |
| `/api/news/{id}` | `/rwas/list` (rejects an unknown id before any other call). The mint index below gives the coin ids of the stock versions. Then `/insights` and `/news` with `coin_id` for up to 3 coin ids, so 6 calls at most. | The list and the mint index 24 hours. The news answer 6 hours per brand, also an empty list from a real `report_news` call. An answer built after a model failure, a model answer without a `report_news` call or a failed CoinGecko read 10 minutes only. A coin id that CoinGecko does not know (404) is no failure. |
| `/api/ask` | The same calls as `/api/brand/{id}`: `/rwas/list` (rejects an unknown id before any model call), `/rwas/{id}` with `tokens`, `tokenized_market_data`, `perps_market_data` and `sparkline`, `/rwas/{id}/market_chart` with `days=365`, `/onchain/networks/solana/tokens/multi/{mints}` with `include=top_pools`, `/onchain/networks/solana/tokens/{mint}/holders_chart` | The list 24 hours. The brand data 60 seconds. The answer is not cached. |
| `/api/swap/order` | The mint index below, to refuse a mint that is not a tokenized stock | 24 hours |

The mint index lists every Solana mint of every tokenized stock. The wallet route uses it to find the stocks in a wallet. The swap route uses it to check a mint.

- It calls `/rwas/issuers/list` and then `/rwas/issuers/{id}` for each issuer, four at a time.
- It uses the cached `/rwas/list` to link each token to its brand.
- A complete index is cached for 24 hours.
- Each issuer answer is cached for 24 hours. A rebuild of the index fetches only the issuers that it lacks.
- An index that lacks an issuer, because its request failed, is cached for 10 minutes.
- A `BUSY` answer of the CoinGecko budget fails the build and caches nothing, so a refused issuer never makes a partial index.
- An index with no mint is not cached and gives `UPSTREAM_ERROR`.
- The server keeps the last complete index in memory. When a rebuild fails (a `BUSY` answer or an outage) while that index exists, the server serves it and tries again after 10 minutes. Thus buy, sell and the wallet keep working through a short CoinGecko failure at the end of the 24 hours. Without a complete index, the failure goes to the caller.

How the data is used:

- Price, 24 hour change and perps figures come from `/rwas/{id}`.
- The 7 day change, the 1 year change and the "if you bought" figure come from the chart. A chart shorter than one year gives `sinceFirstPoint: true`.
- Pool size, price per version and holders come from the onchain endpoints. A version with a pool is one with a reserve above 0.
- Jupiter decides `tradable`. A version is tradable only when a Jupiter quote for 1 USDC returns an output. The brand is tradable when one version is.
- A stock with a pool but no Jupiter route has `tradable: false` and keeps its liquidity level from the pool.
- A Jupiter quote that fails (a 429, a 5xx or a used-up quote budget) also gives `tradable: false`. The server keeps the probe result of each mint on its own: 60 seconds for an answer, a no-route answer included, and 10 seconds for a failed quote. So the next call probes Jupiter again soon and loads no CoinGecko call again.
- A stock with no pool has liquidity level `none` and `tradable: false`. The server sends no Jupiter request for it.
- Wallet holdings come from the balances and PnL endpoints. A failed PnL call keeps the holdings and sets each `pnlUsd` to `null`. A stock balance row is not a holding when its `balance_raw` is not a whole number from 1 to 18446744073709551615 without a leading zero (the sell rule of `/api/swap/order`), or when it has no whole `decimals` from 0 to 255. The server logs one line with the count of such rows. `shares` of a holding comes from a Solana RPC read of its mint, the same cached read that `/api/best` uses. The wallet route is an RPC fan-out: a cache miss reads each held stock mint that is not cached yet, 4 at a time, and each mint is cached for 1 hour. A failed read gives `shares: null` and logs one fixed line.

## How DeepSeek is used

The server calls DeepSeek for three features: brand detection (`/api/detect`), web news (`/api/news/{id}`) and brand questions (`/api/ask`). The browser never calls it. The server uses the Anthropic TypeScript SDK (`@anthropic-ai/sdk`) with the Anthropic-format endpoint of DeepSeek, `https://api.deepseek.com/anthropic` (`AI_BASE_URL`). `packages/core/ai.ts` builds the client.

- The key (`AI_API_KEY`) goes only in the `x-api-key` header, the header that DeepSeek documents. The client sends no `Authorization` header.
- The client does not retry. Each daily budget unit pays for one billed request, and a retry would be a new request.
- An SDK failure answers `UPSTREAM_ERROR` (502). The server log gets the HTTP status only, never the upstream body, the key or the photo.
- DeepSeek allows 2500 concurrent `deepseek-flash` requests per account. A request over that limit gets 429, which the route answers as `UPSTREAM_ERROR`.

The default model of all three features is `deepseek-flash` (DeepSeek-V4.1-Flash, 1M context). It is the only DeepSeek model that reads images. `deepseek-v4-pro` replaces an image with the text `[Unsupported Image]`, so never set it as `DETECT_MODEL`. Each feature keeps its own model variable (`DETECT_MODEL`, `NEWS_MODEL`, `ASK_MODEL`), but brand detection needs a model that reads images. `scripts/measure-detect.ts` measures the model of `DETECT_MODEL`, else `deepseek-flash`.

| Feature | Request |
| --- | --- |
| Detect | Thinking disabled, effort `low`, at most 4096 output tokens. The photo goes as a base64 image block. One client tool, `report_detection`, has `brands` as its `input_schema`: a list of up to 3 items with nine fields each (the six answer fields, `product`, `via` and `box`). `tool_choice` forces it. The answer is the input of that tool call. |
| News | Thinking disabled, effort `low`, at most 8192 output tokens. The server tool `web_search_20250305` makes at most 3 searches per call. The client tool `report_news` carries the answer. Each item must use the url of a search result of the same request. DeepSeek adds a citation marker such as `#1` to each result url, so the server removes it before it compares and returns a url. |
| Ask | Thinking on, sent as `{ type: "enabled", budget_tokens: 4096 }` (the DeepSeek docs say `budget_tokens` is ignored), effort `low`, at most 8192 output tokens, a 90 second timeout, no tools. An answer cut at `max_tokens` answers `UPSTREAM_ERROR`. |

**Price.** The DeepSeek docs give these prices for `deepseek-flash`, per 1 million tokens:

| Tokens | Off-peak | Peak |
| --- | --- | --- |
| Input, cache miss | $0.15 | $0.30 |
| Output | $0.60 | $1.20 |

Web search has no price of its own. The DeepSeek pricing page (read 2026-12-14) says that the server-side web searches of a model call are not billed since 2026-11-18, 12:00 Beijing time. The results of the searches go into the model context and are billed as input tokens, so each news call costs more input tokens than its prompt. The separate Search API and Fetch API cost $0.75 per 1000 successful requests, but Owndex does not use them.

The daily budgets (`AI_DAILY_CAP`, `NEWS_DAILY_CAP`, `ASK_DAILY_CAP`) count requests, not tokens.

**Known limits.**

- DeepSeek does not enforce structured output. It does not support `output_config.format`, and it does not enforce the `input_schema` of a client tool. Thus the server checks the shape of each tool input itself: `toDetection` in `packages/core/detect.ts` and `toItems` in `packages/core/news.ts`. Detect and news read their tool call on any stop except `refusal` and `max_tokens`, because an OpenAI-style layer can end a tool call with `end_turn`. A refusal, a `max_tokens` stop or a missing tool call gives the empty detection (all fields null, confidence 0). A missing or wrongly typed detection field becomes null, and a numeric text confidence is read as a number. The detection is refused, with one log line, only when it is not an object or has no finite confidence. A detection with no brand, parent company or ticker is the normal answer for a photo without a brand: it gives the empty detection and logs nothing. A news item or a search result of the wrong shape is dropped. A news answer whose reported items are all dropped counts as no answer and is cached for 10 minutes only. The server also checks that each 200 answer is a message, because DeepSeek can answer 200 with an error body, and it keeps the request timeout armed while the body is read.
- News web search depends on the DeepSeek support of `web_search_20250305`. The DeepSeek docs show that tool with thinking disabled and as the only tool of the request. News also declares the client tool `report_news`, and the docs do not show a server tool and a client tool in one request. When DeepSeek refuses the request or ends it without the `report_news` call, news gives the CoinGecko items only, or answers `UPSTREAM_ERROR` or an empty list without them.
- DeepSeek sends no page date with a search result (`page_age` is null). Thus a web news item has `publishedAt` null, and only the prompt asks for news from the last 30 days: the server cannot check it.
- DeepSeek does not document the `pause_turn` stop reason. News makes one model call per uncached brand and sends no continuation. A stop without a `report_news` call gives no web items. A wrong `AI_BASE_URL` (not https outside localhost) gives CONFIG_MISSING before detect, news or ask spend a budget unit.

## How Solana is used

A user buys or sells a tokenized stock for USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 6 decimals) on Solana mainnet. The swap goes through Jupiter Swap V2 (`https://api.jup.ag/swap/v2`).

**Swap flow**

1. `POST /api/swap/order` asks Jupiter for an order. The user's wallet is the `taker`. The server's fee wallet is the `payer`.
2. The server checks the transaction with the fee payer guard below. Then it signs it as the fee payer.
3. The user signs the transaction in their wallet.
4. `POST /api/swap/execute` checks that the signed transaction is the one the server signed. It reads the signature status on chain. Then it sends the transaction to Jupiter `/execute`, which lands it.

The quotes for the preview and the best price use `GET /order` without a `taker`. They are cached for 20 seconds. A quote that reaches Jupiter spends one unit of a budget of `JUPITER_QUOTE_MINUTE_CAP` quotes per minute (default 40) for the whole server, so the read routes cannot use the whole Jupiter limit and starve the swap orders. Orders and executes have no such budget. Orders use the Metis router.

**The user needs no SOL.** The fee wallet pays the network fee. It also pays the rent of the user's first token account for a stock. The user pays only in the token they sell, which is USDC for a buy.

**Fee payer guard.** The fee wallet signs a transaction that Jupiter built, so the server checks it first.

- The transaction may call only these programs: Compute Budget, Associated Token Account, SPL Token, Token-2022, System and Jupiter v6.
- It needs exactly two signatures, from the fee wallet and the user.
- The fee wallet may appear in only one instruction. That instruction must create an associated token account, and the fee wallet only funds it. No other instruction may list the fee wallet, so no program can spend its SOL beyond the network fee and that one rent payment.
- A System instruction that advances a durable nonce is refused.
- The server simulates the transaction on the RPC. The fee wallet may lose at most `FEE_PAYER_MAX_LOSS_LAMPORTS` (default 5000000, which is 0.005 SOL). A failed simulation is a refusal.
- A refusal returns `GUARD_REJECTED` with a fixed message. The reason goes to the server log only.

**Measured cost.** A real sponsored order cost the fee wallet 802727 lamports in a mainnet simulation. That is 10000 for the signature fee, 2202 for the priority fee and 790525 for the rent of the user's new token account.

**Caps.**

- One wallet may order 10 sponsored swaps per UTC day.
- All wallets together may order `SPONSOR_GLOBAL_DAILY_CAP` swaps per UTC day (default 200).
- A signed order keeps its slots until it settles. A swap that lands keeps them.
- An order that never lands gives its slots back when the server calls it dead. The server calls an order dead only when all four rules hold.
  1. At least 90 seconds passed since the fee wallet signed it.
  2. The finalized block height passed the last valid block height of the order.
  3. The RPC says at finalized commitment that the blockhash is not valid.
  4. After that check, the signature is not in the transaction history. The lookup must come from a node view at or past the slot of the blockhash check.
- An order younger than 90 seconds is never called dead.

**Repeat calls.** These rules make a retry of `/api/swap/execute` safe.

- A final result is kept for 10 minutes. A repeat call with the same `requestId` returns it with no new Jupiter call.
- A call that arrives during a running execute joins that run.
- When the server does not know if the swap landed, it answers `OUTCOME_UNKNOWN` (409). Call execute again with the same `requestId`. Never order again, because a second order can buy twice.
- After `UPSTREAM_ERROR` or `OUTCOME_UNKNOWN` from execute, call execute again with the same `requestId`. Wait a few seconds between calls. Never order again.
- Every Jupiter failure is an unknown outcome, because the transaction can still land. After a Jupiter failure, the server never sends the order to Jupiter again. Only the status lookup and the dead rule end it.
- A send whose Jupiter answer never came (a timeout or a transport error) may be sent again, but only when the signature is not found and the block height is still valid.
- After one send to Jupiter, every error except `ORDER_EXPIRED` answers `OUTCOME_UNKNOWN`. A plain RPC or Jupiter failure before any send answers `UPSTREAM_ERROR`.
- After an unknown outcome, the next call reads the signature status on chain first.
- A landed signature returns its result with no Jupiter call.
- A processed signature answers `OUTCOME_UNKNOWN` and sends nothing.
- A failed status lookup after one send answers `OUTCOME_UNKNOWN` and sends nothing.
- A signature that is not found may be sent again. This is safe, because the chain lands one signature at most once.
- After the 10 minutes of a result, the call still gets a safe answer from the signature of the fee wallet. It makes no Jupiter call and no cap change.
  - A landed swap returns its result.
  - A transaction that has not landed yet answers `OUTCOME_UNKNOWN` until its blockhash expires, then `ORDER_EXPIRED`. The server waits 90 seconds after its own start before it calls such a transaction dead. Such an order is at least 2 minutes old, because an open order never reaches this path.
  - The transaction of an order that the server still holds, sent with another `requestId`, answers `TX_MISMATCH`. A landed result that the server holds for the same transaction comes first.
  - A transaction without a valid signature of the fee wallet answers `ORDER_NOT_FOUND`.
- One execute run at a time holds an order, on all replicas. The run claims the order in PostgreSQL for 3 minutes at most. An execute call on another replica during the run answers `OUTCOME_UNKNOWN` and sends nothing. A call on the same replica waits for the run and gets its answer. The 3 minutes start again when the run sends the order to Jupiter. A run that lost its claim sends nothing and changes no slot. On SIGTERM, the API service releases the claims of its runs before it exits, so another replica can take these orders at once. When a process is killed during a run, its claim ends after the 3 minutes, and a settle pass can decide the order before that.
- A swap counts as started when its first execute call starts. While a started swap of a wallet is not settled, the wallet cannot order or execute another swap. `/api/swap/order` and `/api/swap/execute` answer `SWAP_PENDING` (409) until the started swap lands or the server calls it dead. Execute calls for the started swap itself stay allowed.
- Every result carries the signature of the fee wallet, which is also the transaction id. A different signature from Jupiter goes to the server log only.

**Token-2022 stock mints.** The stock tokens use the Token-2022 program with the scaled UI amount extension. The raw token amount is not the number of shares. The server reads the mint with `getAccountInfo` and takes the decimals and the multiplier from `scaledUiAmountConfig`. It uses the new multiplier from its effective time on. The mint data is cached for 1 hour. Shares are `raw amount / 10^decimals * multiplier`. `/api/best` uses this to compare the versions of one stock.

**Other RPC calls.** The server also calls `getBalance`, `simulateTransaction`, `getSignatureStatuses` with transaction history, `getBlockHeight` and `isBlockhashValid`. The cap refund depends on history, so production needs an RPC node that keeps it.

**Known limits.**

- The swap orders, the settle list, the stored results, the daily swap caps, the daily budgets, the minute budgets and the per-IP limits live in PostgreSQL (`DATABASE_URL`), so all replicas share them and a restart or a deploy keeps them. Only the caches and the runs in flight of one process live in process memory.
- Each change of an order and its cap slots runs in one transaction: the open-order check and the new order under a lock per wallet, the give back of a dead order, and the retake of a late landing. A refunded order thus gives its slots back once, on all replicas.
- A slot count fails closed. When PostgreSQL fails during the cap check, the order answers `BUSY` (503) and the server asks Jupiter nothing. A give back or a retake runs in the same transaction as the change of its order. When it fails, the order also stays as it was, the server logs one line, and the next call or settle pass does both again. An execute call then answers `BUSY` (503), or `OUTCOME_UNKNOWN` (409) once the order was sent. When an order fails before the fee wallet signs and the give back also fails, the call answers the first error, and the next order of the wallet or a settle pass gives the slots back after 2 minutes.
- The API service can run more than one replica. It can deploy with a zero-downtime overlap only between two versions that both keep the swap orders in PostgreSQL (the table `swap_orders`). See the first deploy under [Deploy](#deploy).
- All replicas must share one clock, or NTP must keep their clocks within a few seconds of each other. The server reads the times of the swap rules from the clock of the replica that runs the step. Replicas on one host share the clock of that host. A clock difference breaks a rule when it is as large as the time of the rule:
  - 90 seconds: a replica can call an order dead too early.
  - 2 minutes: a replica can delete the row of an order that another replica still places. That order then answers `BUSY`.
  - 3 minutes: a replica can take an execute claim that another replica still holds.
- A database failure in the moment after Jupiter answered `Failed` for an order can lose the mark of that answer. A later call can then send the order once more. This is safe on chain, because the chain lands one signature at most once.
- The server trusts a "not found" only from a node view at or past the slot of the blockhash check that said "expired". A lookup from an earlier slot, or an answer without a slot, is an unknown outcome. A node that lacks part of the transaction history can still miss a landed signature. Thus the swap routes need one provider node in `SOLANA_RPC_URL`.
- A restart or a deploy keeps every order that was pending or in the settle list. A settle pass of any replica then decides each one from the chain, so a dead order gives its slots back.
- A swap call waits for one statement of the settle step, never for the settle pass. One pass checks at most 20 orders, begins no check 90 seconds after its start and gives back at most 20 rows of stopped placements. A call that answers `BUSY` starts no pass.
- A process that stops while it places an order leaves a row that holds the 2 slots of the order. The next order of the wallet, or a settle pass, deletes the row and gives the slots back when the row is 2 minutes old. The signed transaction of such an order never left the server, so it cannot land.
- Three more cases keep the slots although the swap never landed. The first is an order whose outcome a check still finds unknown 10 minutes or more after the order entered the settle list. The second is an order whose last valid block height stays above the chain height for 10 minutes in the settle list. The third is the oldest order, which the server drops when the settle list holds 1000 orders.
- The full settle list and a chain halt can drop a started swap whose outcome is unknown. The counts stay, but the wallet is then no longer blocked with `SWAP_PENDING`. A full list needs `SPONSOR_GLOBAL_DAILY_CAP` near 1000. A chain halt keeps the block height below the last valid block height of the order for 10 minutes.
- A wall-clock step forward of 90 s or more can open the 90 s rule early.
- A wallet holds at most 2 open orders. An open order is signed by the fee wallet and not yet settled. A third order answers `SPONSOR_LIMIT`.
- The order route does not prove that the caller owns the wallet. Thus a third party can place 2 open orders for any wallet and block its orders for about 2 minutes. The wallet proof comes with the login of the app.
- A user can close the token account that the fee wallet funded and keep its rent. The global daily cap bounds this loss.

## Deploy

The repository has two Dockerfiles for Easypanel, one for each service in one Easypanel project. `Dockerfile` builds the web service, a Next.js app. `Dockerfile.api` builds the API service, a Hono server on Node without Next. A PostgreSQL service in the same project keeps the daily counts of the API service.

```
browser -> Easypanel proxy -> web service (Next, public domain) --/api/*--> API service (Hono, no domain, internal network)
                                                                                 |
                                                                                 v
                                                            PostgreSQL service (no domain, internal network)
```

The browser sees one origin. The web service holds no secret and no database variable. The API service holds every secret and is not on the internet.

The API has one route table, `apps/api/app.ts`. The API service serves it with `apps/api/main.ts`. The web app has no route under `/api`: `apps/web/proxy.ts` sends each `/api` call to `API_ORIGIN`. Without `API_ORIGIN`, each `/api` call on the web service answers 500 `CONFIG_MISSING` with the message `Missing environment variable API_ORIGIN`. The web `/health` route answers 200 and calls nothing else.

1. Web image (`Dockerfile`). The build stage runs `npm ci` and `next build apps/web` and removes `.next/cache`. A second stage installs only the production packages of `@owndex/web` (`npm ci --omit=dev --workspace @owndex/web`). The last stage copies those `node_modules`, `packages/core`, and the `package.json`, `next.config.ts`, `public` and `.next` of `apps/web`. These files belong to root, so the app, which runs as the user `node`, cannot change its own code. The container starts `node node_modules/next/dist/bin/next start apps/web` on port 3000. The build argument `NEXT_PUBLIC_PRIVY_APP_ID` goes into the bundles.
2. API image (`Dockerfile.api`). One stage installs only the production packages of `@owndex/api` and `@owndex/core` (`npm ci --omit=dev --workspace @owndex/api`) and copies only `packages/core` and `apps/api`, without tests and fixtures. It has no Next, no React and no Privy, and it runs no build. The files belong to root and the process runs as the user `node`. The container starts `node --conditions=react-server apps/api/main.ts` on port 3000. Node runs the `.ts` files as they are, also through the `@owndex/core` link in `node_modules`, because that link resolves to `packages/core`, outside `node_modules`. The image build imports `apps/api/http.ts` once, so a missing package fails the build, not the start.
3. PostgreSQL service, for example `owndex_db`:
   1. Add a PostgreSQL service to the same Easypanel project. Give it no domain and no public port.
   2. Copy its internal connection URL, for example `postgres://owndex:<password>@owndex_db:5432/owndex`. The API service reaches it on the internal network of the project.
   3. The API service makes its tables (`daily_counts`, `rate_windows`, the swap tables and the step record `schema_steps`) with its schema steps at its start, before it listens. No separate migration runs. A failed step stops the start with exit code 1, so the replica never passes a health check. Its role needs the CREATE right on the schema at a start that finds a new step.
4. API service, for example `owndex_api`:
   1. In Easypanel, set the build to Dockerfile and the file to `Dockerfile.api`.
   2. Give it no domain. The web service reaches it at `http://<project>_<service>:3000` on the internal network of the project.
   3. Set every variable of the [Environment](#environment) table except `API_ORIGIN`. Set `APP_ORIGIN` to the public origin of the web service. Set `DATABASE_URL` to the internal URL of the PostgreSQL service.
   4. It can run more than one replica, because the swap orders, the caps, the budgets and the per-IP limits live in PostgreSQL. Each replica opens up to 10 connections; keep `replicas x 2 x 10` below the connection limit of PostgreSQL (100 by default), because a zero-downtime deploy runs the old and the new replicas together.
   5. Deploy stop-first when the old or the new version keeps the swap orders in process memory, that is, has no table `swap_orders` in `packages/core/db.ts`. This is the case for the first deploy with the table, and for a rollback to a version before it. Scale the service to 1 replica, stop the old build, and then start the new one. The orders that the old version held in memory end with it: their slots stay spent until UTC midnight, and a swap that landed still gets its answer from the chain. In an overlap, neither version sees the orders of the other:
      - `SWAP_PENDING` does not stop a second order on the other version, so a wallet can buy twice.
      - An order that one version signed is unknown to the other one, which never sends it to Jupiter.
   6. Between two versions that both keep the swap orders in PostgreSQL, deploy with a zero-downtime overlap. Each schema step works with the code of the release before it: a release adds a table, a column or an index first, and only a later release removes the old one. Thus a rollback of one release also works.
   7. Set `JUPITER_API_KEY`. Jupiter without a key allows about 30 calls per minute for the whole server, and the brand probes alone can use that.
   8. Use `/health` for a health check. It answers 200 while the process runs and calls nothing else, not even PostgreSQL. It answers 503 from the stop signal on.
5. Web service, for example `owndex_web`:
   1. In Easypanel, set the build to Dockerfile and the file to `Dockerfile`. Give it the public domain, with port 3000.
   2. Set only `API_ORIGIN` to the internal URL of the API service, for example `http://owndex_api:3000`, and `NEXT_PUBLIC_PRIVY_APP_ID`. Set no secret and no `DATABASE_URL`. Easypanel passes the service variables to the Dockerfile build as build arguments, and `Dockerfile` declares `ARG NEXT_PUBLIC_PRIVY_APP_ID`, so the build writes the app id into the bundles. The running container does not read it: a new value has no effect until the next build. Deploy again after a change of the app id.
   3. It keeps no state, so it can run more than one replica and can deploy with a zero-downtime overlap.
6. Put no CDN or other proxy in front of the Easypanel proxy. The per-IP limits of the API read the last entry of `x-forwarded-for`. The Easypanel proxy puts the client address there. The web service passes the header on unchanged, so it does not count as a second proxy. A CDN in front would put its own address last, so all clients would then share one address and one limit.
7. The web service waits up to 300 seconds for the API (`experimental.proxyTimeout` in `apps/web/next.config.ts`), because company news sends one model request of up to 90 seconds, after its CoinGecko reads and budget checks.
8. The API server stops no running request: it has no socket idle timeout. Its `requestTimeout` of 200 seconds limits only the time to receive a request. It never closes an idle keep-alive connection (`keepAliveTimeout` is 0). The web proxy keeps idle sockets in a pool with no time limit, so an idle close by the API could meet a request that the proxy sends on that socket. The pool keeps at most 64 idle sockets per web replica.
9. On SIGTERM or SIGINT, `/health` answers 503, and the API server stops taking connections and lets each running request finish for up to 8 seconds, inside Docker's default stop timeout of 10 seconds. Then it releases the execute claims and the settle hold of the process (`releaseHolds` in `packages/core/swap.ts`), closes the connections that are left and exits. When the requests finish in time, it also ends the PostgreSQL pool (`closeDb` in `packages/core/db.ts`) after the release, so the database frees each connection at once. It exits after 9.5 seconds in every case. An error that no code catches is logged with its name only, and the process keeps running, as it did under `next start`.
10. Never set `API_ORIGIN` on the API service. The API would then send each `/api` call to itself, and the call would wait until the timeout.

Known limits of the two-service deploy:

- Deploy the API service before the web service when a release adds response fields that the client reads, for example `answers`, `order`, `sellOptions`, `kind` and `/api/logo`. Roll back in the other order: the web service first. An old client ignores new fields, but a new client fails on the body of an old API.
- While the API service is stopped or unreachable, for example during a stop-first deploy, the web service answers each `/api` call with a plain-text 500, not the JSON error body. The browser client reads a non-JSON 5xx as `UPSTREAM_ERROR`. A swap execute that gets such an answer may have reached the API, so the client must treat it as `OUTCOME_UNKNOWN` and retry the same `requestId`.
- `apps/web/proxy.ts` makes Next keep each `/api` request body in memory before the route runs, on the web service. `experimental.proxyClientMaxBodySize` caps it at 2.2 MB. A larger body is still read to its end, so cap the body size at the Easypanel proxy if uploads become a problem. The API service keeps no more of a body than the route limit: 2,100,000 bytes for `/api/detect`, 16 KB for the JSON routes and 4 KB for ask.
- A deploy or restart of the API service ends a request that runs longer than 8 seconds, for example a photo detection or company news call. The client shows the error and the user can try again.
- Each `/api` answer through the web service carries an `x-middleware-rewrite` header with the internal URL of the API service. It names the service and its port, and it is not reachable from the internet.
- The per-IP limits trust `x-forwarded-for` from any caller on the internal network. A container of another project on the same Easypanel server can reach the API service and send any address. Keep untrusted apps off that server.
- A caller on the internal network that sends no `x-forwarded-for` shares one per-IP limit with every other such caller. Each request through the web service has the header.
- While the PostgreSQL service is stopped or a statement gets no answer in 5 seconds, each call waits for its failed per-IP check, up to 5 seconds, and then counts its per-IP limit in the memory of its replica. Cached answers and routes without a budget still work. Every call that must count a budget or a cap unit answers `BUSY` (503). A replica that starts while PostgreSQL is down exits with code 1.
- `apps/web/proxy.test.ts` fails when a Next upgrade makes the rewrite proxy add its own address to `x-forwarded-for`, because all clients would then share one limit.

A single service is not supported: the web app has no API of its own. Run both services, also on one server.

## Security

- The app code in the browser calls only the same origin (`/api/...`). Balances come from `/api/wallet/{address}`. The Privy SDK makes its own calls. Measured signed out in Chrome on 2026-12-15 with the real app id, also with the sign-in screen open:
  - `auth.privy.io`: the app settings, usage events and the hidden frame of the embedded wallet.
  - `explorer-api.walletconnect.com`: the wallet list on each page load, and the Phantom logo on the sign-in screen. The SDK loads this list because `phantom` is in `walletList`, also with WalletConnect off.
  - `csp-report.browser-intake-datadoghq.com`: a content policy report that the Privy frame sends.

  The hosts after sign-in are not measured yet: Google, the signing and funding screens, and the Solana RPC that Privy hosts.
- Keys stay on the server. Every read of an environment variable in the server code goes through `packages/core/env.ts`. That file imports `server-only`, so a client bundle that imports it fails to build. No key uses the `NEXT_PUBLIC_` prefix.
- `npm run check` takes every value of 8 or more characters from `.env`, `.env.local`, `.env.production` and `.env.production.local`. It skips the `NEXT_PUBLIC_*` keys, a short list of public keys and the exact default value of `AI_BASE_URL`. Any other `AI_BASE_URL` is checked, because a gateway URL can hold a token. Then it searches the files that git tracks or would add, `.next/static` and `.next/server/app` for those values. It fails when it finds one, and it prints file paths only.
- Every `/api` route has a per-IP limit. `/health` has no limit and calls nothing. The app expects one reverse proxy in front of it and reads the client address that the proxy adds last in `x-forwarded-for`.
- A request that a browser sends from another site gets 403 `FORBIDDEN`. When `APP_ORIGIN` is set, a request with another `Origin` header also gets 403.
- CoinGecko and model calls have a budget for the whole server. News and ask each have their own daily budget inside the model budget. A used-up budget answers `BUSY` (503). Jupiter quote calls have a minute budget. Sponsored swaps have a daily cap. RPC calls and the Jupiter order and execute calls have only the per-IP limits.
- A web news link comes only from a web search result of the same request, never from model text. A CoinGecko news link comes from the CoinGecko answer and must use https.
- Responses never carry upstream text. CoinGecko, Jupiter, RPC and guard errors map to a fixed message and a code. Details go to the server log without keys or transactions.
- Every answer that an API route builds has `Cache-Control: no-store`, with one exception. A logo of `/api/logo/{slug}` is public and the same for every caller, so it has `Cache-Control: public, max-age=86400` and a browser can keep it for 24 hours. A missing logo (404) has `public, max-age=600`. Any other error answer of that route keeps `no-store`.
- Each POST route runs its per-IP limit, then reads its body chunk by chunk with a size limit. Before the route runs, the app also refuses a declared `Content-Length` over 2.2 MB on `/api/detect` and over 64 KB on any other route with 400 `INVALID_INPUT`, the answer of the route limit. Each value is checked where it is used: the search route checks `q`, and the lib functions check ids, addresses, amounts, request ids and transaction size. A bad value gets a 4xx code, not 500.

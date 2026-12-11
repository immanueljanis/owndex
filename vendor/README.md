# Vendored code

## long-tail-builder-kit

A verbatim copy of the Long Tail Builder Kit by the CoinGecko API Growth team.

- Source: https://github.com/cg-growth/content/tree/main/hackathon-kits/long-tail-builder-kit
- Commit: `9576a25af72dffc78302dfd032da3b9c4ee6d03f` (2026-12-04)
- Copied on: 2026-12-11, 86 files, no changes
- License: the source repo has no license file. All rights stay with CoinGecko. The kit is published for Long Tail hackathon builders.

Owndex uses two patterns from it: the server-side CoinGecko proxy with a path allowlist (`dev/server.mjs`, `site/.herenow/proxy.json`), and the RWA address index used to flag tokenized stocks in a wallet (`site/recipes/consumer-wallet/wallet.js`). The Owndex app does not import from this folder. This folder is removed when the patterns are rewritten in the app.

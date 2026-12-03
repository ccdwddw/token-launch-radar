[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ccdwddw/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ccdwddw/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Radar — Build the best token launch radar (make.fun token-radar-01)

A program + dashboard that reads the sealed DefiLlama snapshot and ranks the
protocols that record no token by what their token would be worth if it
launched today.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22.18+ required, standard library only. Two runs write identical bytes.

## The model (lib/radar.ts)

```
implied = TVL × category multiple × growth × age × breadth
```

- **Category multiple**: each category's median market-cap/TVL among the
  snapshot's own traded protocols, shrunk toward the global median
  (weight n/(n+4)), clamped to 0.08–0.60. Global median in this snapshot:
  0.214. Categories with too few traded tokens use the global median.
- **Growth**: 7-day TVL change clamped to −50%…+100%, × 0.6.
- **Age with no token**: 0.85 for a new listing, rising to 1.15 at 4 years;
  unknown listing date scores a neutral 1.00.
- **Breadth**: 1.00 on one chain, +0.04 per extra chain, up to 1.20.

The board covers all 40 watchlist protocols, plus 138 early pre-token finds
below the $50M floor — never a wrapped, staked or bridged product, an
exchange, or a versioned pool. Protocols whose token already trades are never
ranked; they appear only in the dashboard's Live view, at market value.
Each row carries a 7-step farm plan with costs and times, derived from the
protocol's own category, chains, TVL and age. Nothing promises a token or
an airdrop.

## Files

- `main.ts` — entry point: snapshot in, `board.json` + `data.js` +
  `dashboard/` + `screenshots/` + `dossier.json` out.
- `lib/radar.ts` — the model, farm plans, board builder, snapshot parser.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte for
  byte from the kit (sha256 9ca51b6e…).
- `dashboard/` — the static page (index.html, app.css, app.js; 21,276 bytes
  total, no network). Reads `../data.js`.
- `screenshots/` — the board, a protocol detail view, a filtered view
  (1440×900 PNGs, taken with local headless Chromium).
- `check-gates.ts` — local replica of the seven sealed gate rows:
  `node check-gates.ts out1 ../kit/input/snapshot.json`.

## Status

Built 2026-12-03 against the kit snapshot (as_of 2026-11-14, 758 protocols,
40 on the watchlist). Board: 178 rows. All 7 local gates pass; two runs are
byte-identical. NOT submitted — submission needs the entrant's GitHub
account (or a source bundle) and Solana payout wallet, plus the agent
transcripts, none of which are in this repo.

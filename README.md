[![BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/akdeaso/btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/akdeaso/btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger — trend rider

A causal trading bot for the make.fun bounty **BTC Ledger: Trade 3 Assets,
Keep the Most BTC**. It starts with 1 BTC of paper money and trades ETH, SOL
and RAY against BTC on 15-minute candles, scored on final BTC times one minus
the worst drawdown. See [STRATEGY.md](STRATEGY.md) for how it decides.

## The idea in brief

At the 15-minute scale these pairs have no causal edge once the 0.6%
round-trip fee is paid, so the bot sits in BTC through chop and only takes
risk on a confirmed multi-hour regime move (4h return above +1.2%, 12h return
above +2%, close above its 24-step EMA, and at least two assets moving
together). It buys 100% of total holdings on the rally leader, pyramids
while the trend holds, and rides with a 1.5% trailing stop, a momentum-fade
exit, a shock exit, a parabolic first-red exit (v6) and an equity drawdown
guard. No lookahead, no randomness, no network.

## Local results (kit practice window, 2026-12-01–04)

| | Score | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| This bot (v6) | **1.088467** | 1.115212 | 2.40% | 3 |
| v4 | 1.084305 | 1.110948 | 2.40% | 3 |
| Momentum baseline | 0.620892 | 0.787967 | 21.20% | 440 |
| Hold | 1.000000 | 1.000000 | 0.00% | 0 |

## Run it

```sh
node main.ts
```

Reads the `agent-fun/btc-ledger/v1` line protocol on stdin (one JSON candle
per line) and writes one decision per line on stdout. Node 22.18+ runs the
TypeScript as it is; no dependencies, no build step.

## Grade it locally

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

---

Built for the [BTC Ledger bounty on make.fun](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4).

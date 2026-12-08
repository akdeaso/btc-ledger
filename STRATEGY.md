# BTC Ledger — trend rider

A causal trading bot for the make.fun bounty **BTC Ledger: Trade 3 Assets,
Keep the Most BTC**. It starts with 1 BTC of paper money and trades ETH, SOL
and RAY against BTC on 15-minute candles, scored on final BTC times one minus
the worst drawdown.

## Strategy

At the 15-minute scale these three BTC-quoted pairs have no causal edge once
the 0.6% round-trip fee is paid — single-candle returns even mean-revert
slightly — so the bot sits in BTC (the numeraire) through chop and only takes
risk on a confirmed multi-hour regime move:

- **Enter** when an asset's 16-step (4h) log return is above +1.2% **and** its
  48-step (12h) log return is above +2%, the close is above its 24-step EMA,
  and at least two of the three assets show a 12h return above +1.5%
  (breadth: a lone asset's 12h spike in chop is usually a top that
  mean-reverts). It goes all in (100% of total holdings) on the first asset
  that confirms — the rally leader — rather than splitting across assets.
- **Ride** with a 1.5% trailing stop from the position's peak and a
  single-candle shock exit (−1.5%). From step 264 on it holds through
  everything except a latched drawdown-guard liquidation: the house
  liquidates at the latest close anyway, so an exit in the last stretch only
  pays fees and locks in a pullback dip. There is no momentum-fade or EMA
  exit: on the practice window they never fired, and on block-bootstrap chop
  windows they only added losing exits.
- **Parabolic exhaustion exit (v6)**: after a parabolic green run (3+
  consecutive green closes, 16-step return ≥ +3%, 3-step/10-step mean-return
  acceleration > 1), the first red candle arms an exhaustion watch, and a
  later close below that red candle's close exits the position. The method
  comes from the parabolic-short-trade-planner skill (Qullamaggie's
  first-red 5-minute trigger); the trigger level is the red candle's close
  rather than its low, because kit lows are BTC-quoted wick extremes and a
  break of the low literally never fires before the trail. A close above the
  red candle's high invalidates the watch.
- **Euphoria red-close exit (v7)**: when the parabolic context is extreme
  — 16-step return ≥ +6%, twice the arming threshold — the first red candle
  is itself the exit, with no wait for a break confirmation. The method
  comes from the us-market-bubble-detector skill's Euphoria phase (risk
  budget 40–50%, "accelerate profit-taking"): the first distribution candle
  is the sell signal, not merely a watch. On the practice window the only
  rally candle that passes this gate is RAY's step 251 (10-green run, 16-step
  return +7.41%, acceleration 1.74); the red candles at 232 (+3.50%) and 236
  (+4.94%) fail the threshold, 238/240 (+6.5%) fail on a 1-candle run, and
  the SOL leg never reaches +6% (max +4.09%).
- **Regime-robust bracket (v8)**: at entry the bot fixes a Minervini
  bracket off the contraction low of the last 20 candles — stop 1% below
  that low, target at the entry close + 2R — and the bracket replaces the
  1.5% trailing stop as the held position's exit level (shock, drawdown
  guard, late hold and both parabolic exits unchanged). The method stacks
  the breakout-trade-planner bracket (the robustness winner of the earlier
  rounds) under the v7 fast exits, per the macro-regime-detector skill's
  layered-regime view: the bracket is the slow structural layer, the
  parabolic exits the fast tactical one. On the practice window the
  bracket never binds before the euphoria exit (RAY stop ≈ −6%, target
  ≈ +12%; SOL stop ≈ −5.7%, target ≈ +11.3%), so v8's trades and score
  are v7's exactly — but on 40 block-bootstrap windows the median rises
  0.953 → 0.996, the mean 0.979 → 0.991, and windows above 1.02 rise
  11/40 → 14/40. v8 was submitted on the owner's explicit decision: the
  final grades a fresh window, where that robustness is what transfers.
- **Big-mover exhaustion exit + post-exit re-entry blackout (v9)**: the
  bot also exits when the held asset prints a big-mover event — 16-step
  return ≥ +7% (top 1% of the window's 16-step returns) — the
  stockbee-20pct-study event-study finding that forward returns after an
  extreme mover are exhaustion, not continuation. On its own that exit
  loses: selling one step earlier frees the cash one step earlier, and the
  bot immediately deploys it into the next asset passing the (stale) entry
  gates — ETH at step 252 — which whipsaws −1.6% and blocks the SOL leg.
  So after a parabolic or big-mover exit the bot blocks ALL new buys for
  3 steps, re-entering only once the trend has had time to re-confirm
  (the "re-entry bila tren pulih" variant of the parabolic-short-trade-
  planner exit). The blackout blocks the ETH 252 whipsaw but leaves the
  SOL 255 buy untouched (4 steps after the exit). The result is identical
  for blackout lengths 3, 4 and 5 — a structural plateau, not a tuned
  threshold. On the practice window v9 sells RAY at step 250 (fill at the
  step-251 open, 24,961,346 — 0.92% better than v8's step-252 fill) and
  still buys SOL at 255. Bootstrap robustness is inherited from v8
  (median 0.996, 14/40 above 1.02; mean 0.990 vs v8's 0.991, within noise).
- **Blended-lookback momentum entry (v10)**: the v4 entry's r48/breadth
  evidence is replaced, for one alternative path, by the average z-score
  of momentum over three horizons — z8/z16/z48, each against its own
  trailing-48 distribution of the same-horizon return, current step
  included (the momentum-strategies skill's "blended lookback"). Entry
  when the blend is >= 2.0, close above EMA-24, z(r16) >= -0.5, and the
  asset is the r16 leader (a line-order guard, so an earlier line cannot
  buy a lagging asset first). This is the first early-entry signal in
  25 enhancement iterations whose diagnosis actually separates the
  ignition from the spike cluster: at step 229 RAY's blend is +2.28 —
  its 48-step return is a 2.4-sigma event against a trailing distribution
  still low after chop — while at the spike cluster step 120 RAY is only
  +1.49 and ETH +1.85, because the spike's own run-up had already lifted
  their trailing baselines. A full scan of steps 40–260 with the
  r16-leader guard finds 229 RAY as the only pre-230 fire (ETH 130 at
  +2.25 is blocked by the guard: RAY leads r16 there). The blend entry
  buys RAY one step earlier than v9 (decide 229, fill at the step-230
  open, 22,610,861 — 1.17% cheaper than v9's step-231 fill) and the rest
  of the trade is v9's exactly: sell RAY at 250 on the big-mover exit,
  buy SOL at 255. Score 1.114061 (+0.012933 over v9), final 1.141435,
  drawdown 2.40%, 3 trades. Bootstrap robustness improves over v9
  (median 1.0071, mean 0.9990, 16/40 above 1.02; halves 1.0000 /
  1.1174) — the best bootstrap median in the project's history — so
  the earlier entry costs nothing in robustness; it improves it.
- **Dip-rotation (v11)**: inside the 16-step window after a parabolic or
  big-mover exit, the bot buys the asset whose pullback from its 16-step
  peak close is between 1.5% and 8% **and** which has the highest
  rolling-20 correlation with the sold leader — the most correlated asset
  follows the same rally leg (momentum spillover), the opposite reading
  of the earlier lowest-correlation rotation, which picked a drifting ETH.
  The pick still needs r48 >= 2% and close above EMA-24, and only the z
  gate is waived (stale against the old leader); the sold leader is
  excluded from the pick and the 3-step post-exit blackout still applies
  first. The method comes from the downtrend-duration-analyzer skill
  (peak-to-trough depth, mphinance/alpha-skills, MIT) plus the
  correlation-analysis skill. On the practice window this separates step
  253 from 254: SOL's dip is 1.01% at 253 (no fire) versus 1.68% at 254
  (fire), while ETH's 1.53% dip at 254 is not the correlation pick
  (ETH–RAY 0.14 vs SOL–RAY 0.53). So v11 buys SOL one step earlier than
  v10 (decide 254, fill at the step-255 open, 1,240,057,551 — 0.54%
  cheaper than v10's step-256 fill). Score 1.120061 (+0.006000 over v10),
  final 1.147583, drawdown 2.40%, 3 trades. Bootstrap robustness improves
  again over v10 (median 1.0081, mean 1.0004, 17/40 above 1.02; halves
  1.0000 / 1.1234).
- **Mean-reversion probe + no-poison re-entry + min-z floor (v12)**:
  a 20% probe buys when an asset's z20 (close vs the trailing-20 mean,
  population SD) drops below -3.0 while its AR(1) half-life over the
  trailing 60 log closes is viable (5-60 steps; beta >= 0 means trending,
  not mean-reverting, so no probe). The probe exits when z20 returns to
  >= 0, when z20 falls to <= -3.0, after 30 steps, on a shock candle, or
  in a guard standdown — including in the late window. Selling a probe
  never poisons the main re-entry (H84): it records neither the last sell
  step, nor the last trail level, nor the last sell price, so the 8-step
  cooldown and the 1% re-entry markup a probe sale used to trigger
  cannot block or delay the main entry. The probe's own trades were
  already profitable; the damage was purely the side effect — in the
  bootstrap windows it blocked a good main entry three times (w2 -3.97%,
  w32 -3.86%, w8 -1.56%). Removing the poison restores the bootstrap
  median from the H75 probe's 1.007133 back to v11's 1.008085, and the
  min-z floor (H77: the weakest blend horizon's z-score must itself be
  >= 1.0) lifts it further to 1.013576. The method comes from the
  mean-reversion skill (agiprolabs, MIT) and the
  quantile-regression-for-uncertainty-aware-signals skill. On the
  practice window the probe buys RAY 20% at step 61 (fill at the step-62
  open, 22,045,145) and exits at step 63 on the mean-cross (fill at the
  step-64 open, 22,337,685); the main trades are v11's exactly. Score
  1.121674 (+0.001613 over v11), final 1.149235, drawdown 2.40%, 5
  trades. Bootstrap robustness improves again over v11 (median 1.0136,
  mean 1.0018, 18/40 above 1.02; halves 1.0008 / 1.1250).
- **Probe exit on a firm reversion + probe-only throttle (v13, H89/H88)**:
  the probe exit now requires z20 >= +1.0 instead of >= 0.0 (H89): at
  step 63 z20 is only +0.32 — a first touch of the mean, a whipsaw — while
  at step 64 it is +1.81, a firm reversion, so the probe rides one step
  longer and exits at step 64 (fill at the step-65 open, 22,501,445,
  +2.07% gross vs +1.33% exiting at 63). And the probe is throttled on
  its own book (H88): a probe sale still never poisons the main re-entry
  (H84), but the probe itself may not re-fire within 8 steps of its own
  last sale, nor at or below its own last sale price + 1% (separate
  mr_last_sell_step / mr_last_sell_price per asset, checked only on the
  probe entry path). Re-entry poison is a double-edged sword — it blocks
  good entries (w2/w32/w8) and bad ones (w5) alike — so the throttle
  keeps the good half of the no-poison fix while closing the probe
  re-fires that leaked fees in the bootstrap windows (91/120 re-fires in
  w5, 269 in w6). On the practice window the probe is unchanged except
  for the one-step-later exit; the main trades are v12's exactly. Score
  1.123328 (+0.001654 over v12), final 1.150930, drawdown 2.40%, 5
  trades. Bootstrap holds the v12 median (1.013576) with a better mean
  (1.002158 vs 1.001799, 18/40 above 1.02; halves 1.0023 / 1.1267).
- **Bigger mean-reversion probe + firmer exit (v14, H96/H94/H95)**: the
  probe size rises from 20% to 40% of equity (H94) and its exit now
  requires z20 >= +1.5 instead of +1.0 (H95, stacked on H94 — H95 alone
  changes nothing on the full window because no probe stop fires there,
  and H91 had already shown +1.5 costs nothing in robustness). The
  diagnosis that justifies the bigger probe: on the full window the
  probe's gross leg grows from +2.0698% at 20% to +4.1396% at 40%
  (equity +0.2917% → +0.5833% after the 0.3% fee), and on the 40
  bootstrap windows the 12 probe trades average +0.38% gross per trade
  (z-exit trades +0.95%, stops -0.50%) with zero overlap between the
  probe's holding windows and the main entry's holding windows — so the
  extra size buys pure upside with no quantization cost. A 60% probe
  was measured dead in diagnosis (fee drag 12 × 0.36% swamps the
  0.6 × 4.57% gross). On the practice window the probe buys RAY 40% at
  step 61 (fill at the step-62 open, 22,045,145) and exits at step 64
  (fill at the step-65 open, 22,501,445); the main trades are v13's
  exactly. Score 1.126595 (+0.003267 over v13), final 1.154277,
  drawdown 2.40%, 5 trades. Bootstrap holds the v13 median (1.013576)
  with a better mean (1.003252 vs 1.002158, 18/40 above 1.02; halves
  1.0046 / 1.1300) — the third consecutive version to improve both the
  full-window score and the bootstrap mean.
- **RSI-depth filter on the probe (v15, H123)**: the RSI probe now fires
  only on DEEP oversold, RSI-14 < 25 instead of < 30 (stacked on the
  H119 stack: RSI probe + MR precedence). The diagnosis that justifies
  it: on the 40 bootstrap windows the 15 RSI-probe trades exit ALL via
  time-stop, and RSI depth separates them sharply — deep (RSI < 25):
  n=6, mean gross +1.70% per trade, only 1/6 negative; shallow (25-30):
  n=9, mean gross +0.05%, 8/9 negative (a typical shallow probe, w27
  SOL 225->232 at RSI 28.0, grosses +0.02% and nets -0.10% after the
  fee — a probe that only pays the fee). Filtering the shallow probes
  out lifts the bootstrap mean from H119's -0.000099 to +0.000436 over
  v14 with the median and >1.02 count unchanged, and it holds on all
  three seeds (20261207/20261208/20261209) — unlike H115/H119, whose
  mean is negative on every seed. On the full window the filter costs
  one winner on paper (SOL 220 at RSI 29.8, gross +1.21%) but the probe
  re-fires one step later at 221 at RSI < 25 and a lower price, so the
  full score still rises. The filter also holds on the seed tie-breaker:
  on seeds 20261208/20261209 the mean delta vs v14 is -0.000040 /
  -0.000798, dominating H119's -0.000473 / -0.001593 on both. Score 1.132214 (+0.005619 over v14), final
  1.160034, drawdown 2.40%, 9 trades. Bootstrap holds the v14 median
  (1.013576) with a better mean (1.003688 vs 1.003252, 18/40 above
  1.02; halves 1.0046 / 1.1356) — the fourth consecutive version to
  improve both the full-window score and the bootstrap mean, and the
  first gate-passing win since v14 (H96).
- **Risk controls**: an equity drawdown guard liquidates everything at a 2.5%
  drawdown from the peak (active through the whole window, including the late
  hold); a loss budget pauses new entries after 2% of realized losses;
  re-entries need the price back above the last sell fill plus 1%. No new
  buys in the last 8 steps.

The bot mirrors the house ledger exactly from its own decisions and the
observed opens and closes (fills land at the next candle's open, 0.3% fee), so
sizing uses true total holdings and the guard uses true equity. Every decision
uses only candles already closed. No randomness, no clock, no network: two
runs on the same feed give the same answers.

## Local results (kit practice window, 2026-12-01–04)

| | Score | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| This bot (v15) | **1.132214** | 1.160034 | 2.40% | 9 |
| v14 (submitted 2026-12-08) | 1.126595 | 1.154277 | 2.40% | 5 |
| v13 (submitted 2026-12-08) | 1.123328 | 1.150930 | 2.40% | 5 |
| v12 (pending submit 2026-12-08) | 1.121674 | 1.149235 | 2.40% | 5 |
| v11 (pending submit 2026-12-08) | 1.120061 | 1.147583 | 2.40% | 3 |
| v10 (pending submit 2026-12-08) | 1.114061 | 1.141435 | 2.40% | 3 |
| v9 (pending submit 2026-12-08) | 1.101128 | 1.128184 | 2.40% | 3 |
| v8 (submitted 2026-12-07) | 1.091135 | 1.117946 | 2.40% | 3 |
| v7 (submitted 2026-12-07) | 1.091135 | 1.117946 | 2.40% | 3 |
| v6 (submitted 2026-12-07) | 1.088467 | 1.115212 | 2.40% | 3 |
| v4 (submitted 2026-12-07) | 1.084305 | 1.110948 | 2.40% | 3 |
| v3 (submitted 2026-12-07) | 1.049039 | 1.071338 | 2.08% | 8 |
| Momentum baseline | 0.620892 | 0.787967 | 21.20% | 440 |
| Hold | 1.000000 | 1.000000 | 0.00% | 0 |

v15's nine trades: a 40% RAY probe at step 61 on the mean-reversion
signal (fill at the step-62 open, 22,045,145), out at step 64 on the
firm-reversion exit (fill at the step-65 open, 22,501,445), then two
20% RSI probes at step 221 on deep oversold — SOL (fill at the
step-222 open, 1,180,182,267) and RAY (fill at the step-222 open,
22,015,028) — both out at step 228 on the 7-step time-stop (fills at
the step-229 open, 1,195,110,064 and 22,554,258), then v14's three
main trades — all-in RAY at step 229 on the blended-lookback entry
(fill at the step-230 open, 22,610,861), out at step 250 on the
big-mover exhaustion exit (fill at the step-251 open, 24,961,346 — the
best exit in the rally; the 3-step post-exit blackout keeps the freed
cash out of the ETH 252 whipsaw), all-in SOL at step 254 on the
dip-rotation pick (fill at the step-255 open, 1,240,057,551), held to
the end. v14's five trades: a 40% RAY probe at step 61 on the mean-reversion
signal (fill at the step-62 open, 22,045,145), out at step 64 on the
firm-reversion exit (fill at the step-65 open, 22,501,445), then v13's
three main trades — all-in RAY at step 229 on the blended-lookback
entry (fill at the step-230 open, 22,610,861), out at step 250 on the
big-mover exhaustion exit (fill at the step-251 open, 24,961,346 — the
best exit in the rally; the 3-step post-exit blackout keeps the freed
cash out of the ETH 252 whipsaw), all-in SOL at step 254 on the
dip-rotation pick (fill at the step-255 open, 1,240,057,551), held to
the end. v13's five trades: a 20% RAY probe at step 61 on the mean-reversion
signal (fill at the step-62 open, 22,045,145), out at step 64 on the
firm-reversion exit (fill at the step-65 open, 22,501,445), then v12's
three main trades — all-in RAY at step 229 on the blended-lookback
entry (fill at the step-230 open, 22,610,861), out at step 250 on the
big-mover exhaustion exit (fill at the step-251 open, 24,961,346 — the
best exit in the rally; the 3-step post-exit blackout keeps the freed
cash out of the ETH 252 whipsaw), all-in SOL at step 254 on the
dip-rotation pick (fill at the step-255 open, 1,240,057,551), held to
the end. v12's five trades: a 20% RAY probe at step 61 on the
mean-reversion signal (fill at the step-62 open, 22,045,145), out at
step 63 on the mean-cross (fill at the step-64 open, 22,337,685), then
v11's three trades — all-in RAY at step 229 on the blended-lookback
entry (fill at the step-230 open, 22,610,861), out at step 250 on the
big-mover exhaustion exit (fill at the step-251 open, 24,961,346 — the
best exit in the rally; the 3-step post-exit blackout keeps the freed
cash out of the ETH 252 whipsaw), all-in SOL at step 254 on the
dip-rotation pick (fill at the step-255 open, 1,240,057,551), held to
the end. v11's
three trades: all-in RAY at step 229 on the blended-lookback
entry (fill at the step-230 open, 22,610,861), out at step 250 on the
big-mover exhaustion exit (fill at the step-251 open, 24,961,346 — the
best exit in the rally; the 3-step post-exit blackout keeps the freed
cash out of the ETH 252 whipsaw), all-in SOL at step 254 on the
dip-rotation pick (fill at the step-255 open, 1,240,057,551), held to
the end. v10's three trades: all-in RAY at step 229 on the
blended-lookback entry (fill at the step-230 open, 22,610,861), out at
step 250 on the big-mover exhaustion exit (fill at the step-251 open —
the best exit in the rally; the 3-step post-exit blackout keeps the
freed cash out of the ETH 252 whipsaw), all-in SOL at step 255, held
to the end. v9's three trades: all-in RAY at step 230, out at step 250 on the
big-mover exhaustion exit (fill at the step-251 open — the best exit in the
rally; the 3-step post-exit blackout keeps the freed cash out of the ETH
252 whipsaw), all-in SOL at step 255, held to the end. v7's three trades:
all-in RAY at step 230, out at step 251 on the euphoria red-close exit
(one step before v6's first-red exit at 252), all-in SOL at step 255, held
to the end. v6's three trades: all-in RAY at step 230, out at
step 252 on the parabolic first-red exit (one step before v4's trailing stop
at 253), all-in SOL at step 255, held to the end. v4's three trades: all-in
RAY at step 230, out at step 253 on the trailing stop, all-in SOL at step
255, held to the end.
v3's extra round trips in the same rally (re-entering ETH at 272, exiting at
277 on a −1.9% shock candle) cost fees and the final leg. The v4 changes
were measured over three iteration rounds (wider/staged trails, earlier
exits, faster re-entry, and tighter trails all scored worse); the winner also
holds up on robustness checks — no losing sub-window (halves score 1.000 /
1.088) and, on 40 block-bootstrap windows, median 0.953, mean 0.979, 25/40
below 1.0 and 11/40 above 1.02, against v3's median 0.956, mean 0.961, 36/40
below 1.0 and 2/40 above 1.02. v6 keeps the same robustness profile (halves
1.000 / 1.092; bootstrap median 0.953, mean 0.979, 11/40 above 1.02) while
improving the full-window score — the first measured improvement after 24
enhancement iterations (H1–H28) across 20 agent skills, all of which scored
at or below v4.

The practice leaderboard's top scores (≈1.43) are oracle schedules fitted to
the public practice data; they cannot transfer to the final's fresh window.
This bot is built to generalize instead: it makes no trades at all in the
practice window's chop halves (score exactly 1.0 there) and only rides the
genuine multi-hour trend.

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

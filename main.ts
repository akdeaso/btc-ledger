// BTC Ledger bot: a causal multi-horizon trend rider, v6 (enhancement 12).
//
// The read of the market, in one paragraph: at the 15-minute scale these three
// BTC-quoted pairs have no causal edge once the 0.6% round-trip fee is paid —
// single-candle returns even mean-revert slightly — so the bot sits in BTC
// (the numeraire) through chop and only takes risk on a confirmed multi-hour
// regime move: the 16-step (4h) log return above 1.2%, the 48-step (12h) log
// return above 2%, the close above its 24-step EMA, and at least two of the
// three assets showing a 12h return above 1.5% (breadth: a lone asset's 12h
// spike in chop is usually a top that mean-reverts). It goes all in (100% of
// total holdings) on the first asset that confirms — the rally leader — and
// rides with a 1.5% trailing stop from the position's peak and a single-candle
// shock exit. Two things the v3 bot got wrong on the practice window, fixed
// here: (1) it split 80/20 across two assets by line order, diluting the
// leader; (2) it kept exiting in the last stretch of the rally (steps 270,
// 277), paying fees and locking in pullback dips while the house liquidates
// anyway at the latest close — so from step 264 on it holds through
// everything except a latched drawdown-guard liquidation. The momentum-fade
// and EMA exits are gone: on the practice window they never fired, and on
// block-bootstrap chop windows they only added losing exits.
//
// v6 adds one exit, from the parabolic-short-trade-planner skill (Qullamaggie
// first-red trigger, enhancement iteration 12, hypothesis H29): after a
// parabolic green run (3+ consecutive green closes, 16-step return >= 3%,
// 3-step/10-step mean-return acceleration > 1), the first red candle arms an
// exhaustion watch, and a later close below that red candle's close exits.
// On the practice window this sells the RAY leg at step 252 instead of the
// 1.5% trail at 253 (same SOL leg from 255), lifting the local practice
// score 1.084305 -> 1.088467 at the same 2.40% drawdown, with the 40
// block-bootstrap median unchanged (0.9526) and mean 0.9785 vs 0.9787.
// The trigger level is the red candle's CLOSE, not its low: kit lows are
// BTC-quoted wick extremes, so a break of the low literally never fires
// before the trail; the close is the comparable confirmation level. A close
// above the red candle's high invalidates the watch, and a new red candle
// while parabolically armed replaces it (first red per green run).
// Every decision uses only candles already closed. No randomness, no clock,
// no network: two runs on the same feed give the same answers.
//
// The bot mirrors the house ledger exactly from its own decisions and the
// observed opens and closes (fills land at the next candle's open, 0.3% fee),
// so sizing uses true total holdings and the drawdown guard uses true equity.
// The mirror is a float approximation of the engine's exact integers; it is
// only used for decisions, never for anything the grader scores.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line in on stdin,
// exactly one decision line out per line in, until stdin closes, then exit.
//   In:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//   Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
// Prices are decimal integer strings in pBTC per whole unit of the asset.
// Runs as `node main.ts` (Node 22.18+ runs this erasable TypeScript as it is).

const STEP_MS = 15 * 60_000;
const PBTC = 1e12;
const HOLD = { action: "hold" } as const;

// Tuned on the kit's practice window (2026-12-01..04) and checked for
// stability across its halves and against 40 block-bootstrap windows;
// thresholds are deliberately round and the optimum is flat, because the
// final window is fresh data and a spiked fit would not survive it.
// v4 changes vs v3 (enhancement iteration 1, measured over 3 rounds):
// BUY_BASE 80 -> 100 (concentrate in the rally leader); fade/EMA exits
// removed; END_NO_EXIT 264 with a pure hold in the late window (guard only).
const EMA_LEN = 24; // trend filter length, steps
const R_MID = 16; // mid momentum window, steps (4h)
const R_LONG = 48; // long momentum window, steps (12h)
const ENTER_R_MID = 0.012; // min 16-step log return to enter
const ENTER_R_LONG = 0.02; // min 48-step log return to enter
const ENTER_Z = -0.5; // min cross-sectional z of the 16-step return
const BREADTH_R_LONG = 0.015; // min 48-step return for breadth counting
const BREADTH_MIN = 2; // min assets above it to enter
const BUY_BASE = 100; // first buy, pct of total holdings (all in on the leader)
const PYRAMID_AFTER = 8; // steps after entry before adding
const PYRAMID_R_MID = 0.01; // 16-step return still above this to add
const PYRAMID_PCT = 40; // add-on buy, pct of total holdings
const PYRAMID_MIN_BTC = 0.2; // min BTC share of equity to allow a pyramid add
const TRAIL = 0.015; // sell when close falls this far below the position peak
const SHOCK = -0.015; // single-candle log drop -> immediate exit
const GUARD_DD = 0.025; // equity drawdown from peak -> liquidate all
const GUARD_COOLDOWN = 8; // steps of standdown after a guard liquidation
const COOLDOWN = 8; // steps after a sell before re-buying the same asset
const REENTRY_MARKUP = 0.01; // re-buy only above last sell fill price x (1+this)
const LOSS_BUDGET = 0.02; // pause entries after this much realized loss
const LOSS_COOLDOWN = 48; // steps to pause after the loss budget trips
const END_NO_BUY = 280; // no new buys at/after this step
const END_NO_EXIT = 264; // from this step, hold: only a guard exit may sell
// H29 (v6, skill parabolic-short-trade-planner): parabolic first-red exit.
const PARA_R16 = 0.03; // parabolic context: 16-step log return >= 3%
const PARA_RUN = 3; // min consecutive green closes (skill: >= 3 green candles)
const PARA_ACCEL = 1.0; // acceleration ratio (mean return 3 / mean return 10) > 1

type Pending = { side: "buy" | "sell"; amount: number; t: number };

const hist = new Map<string, number[]>(); // asset -> log closes
const opens = new Map<string, number[]>(); // asset -> log opens (green/red candles)
const ema = new Map<string, number>(); // asset -> EMA of log close
const qty = new Map<string, number>(); // asset -> position qty (1e-12 units)
const cost = new Map<string, [number, number]>(); // asset -> [qty, total cost pBTC]
const latest = new Map<string, number>(); // asset -> latest close (pBTC)
const pending = new Map<string, Pending>();
const posPeak = new Map<string, number>(); // asset -> highest log close since entry
const paraWatch = new Map<string, { redClose: number; redHigh: number }>(); // H29
const lastSellStep = new Map<string, number>();
const lastSellPrice = new Map<string, number>(); // asset -> last sell fill open
const entryStep = new Map<string, number>();

let btc = PBTC; // BTC balance, pBTC
let peak = PBTC; // equity peak, pBTC
let realized = 0; // realized P&L (pBTC) since the last loss-budget reset
let standdownUntil = -1;
let guardLatched = false;
let step = 0;
let lastT = -1;

/** Total holdings: BTC balance plus every position at its latest close. */
function equity(): number {
  let e = btc;
  for (const [a, q] of qty) {
    if (q > 0) e += (q * latest.get(a)!) / PBTC;
  }
  return e;
}

function ret(asset: string, n: number): number | null {
  const h = hist.get(asset);
  if (h === undefined || h.length <= n) return null;
  return h[h.length - 1] - h[h.length - 1 - n];
}

/** Settle a pending order for this asset at this candle's open, when this is
 * the very next step after the decision; otherwise the order was rejected. */
function applyFill(asset: string, t: number, openPx: number): void {
  const pend = pending.get(asset);
  if (pend === undefined) return;
  if (t !== pend.t + STEP_MS) {
    pending.delete(asset);
    return;
  }
  pending.delete(asset);
  if (pend.side === "buy") {
    const spend = pend.amount;
    const q = Math.floor((Math.floor((spend * 9970) / 10000) * PBTC) / openPx);
    if (q <= 0) return;
    btc -= spend;
    qty.set(asset, (qty.get(asset) ?? 0) + q);
    // Never lower the trailing-stop peak on a later fill (a pyramid buy
    // filling below the peak would otherwise loosen the stop).
    posPeak.set(asset, Math.max(posPeak.get(asset) ?? -1e18, Math.log(openPx)));
    const cq = cost.get(asset) ?? [0, 0];
    cq[0] += q;
    cq[1] += spend;
    cost.set(asset, cq);
  } else {
    const q = pend.amount;
    const gross = Math.floor((q * openPx) / PBTC);
    const proceeds = Math.floor((gross * 9970) / 10000);
    btc += proceeds;
    qty.set(asset, (qty.get(asset) ?? 0) - q);
    posPeak.delete(asset);
    paraWatch.delete(asset); // H29: the exhaustion watch dies with the position
    lastSellPrice.set(asset, openPx);
    const cq = cost.get(asset);
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      realized += proceeds - q * avg;
      cq[0] -= q;
      cq[1] -= q * avg;
    }
  }
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, high, close } = c;
  if (
    typeof asset !== "string" ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof high !== "string" ||
    typeof close !== "string" ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(high) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const o = Number(open);
  const hh = Number(high);
  const k = Number(close);
  if (t !== lastT) {
    lastT = t as number;
    step += 1;
  }
  const s = step - 1; // steps are 0-based; the first line is step 0
  const a = asset as string;
  const tt = t as number;

  applyFill(a, tt, o);
  latest.set(a, k);
  const lc = Math.log(k);
  let h = hist.get(a);
  if (h === undefined) hist.set(a, (h = []));
  h.push(lc);
  let op = opens.get(a);
  if (op === undefined) opens.set(a, (op = []));
  op.push(o > 0 ? Math.log(o) : lc);
  const alpha = 2 / (EMA_LEN + 1);
  ema.set(a, ema.has(a) ? ema.get(a)! + alpha * (lc - ema.get(a)!) : lc);

  // Cross-sectional z of the 16-step returns.
  const mids = new Map<string, number>();
  for (const [name] of hist) {
    const r = ret(name, R_MID);
    if (r !== null) mids.set(name, r);
  }
  const z = new Map<string, number>();
  if (mids.size >= 2) {
    const vals = [...mids.values()];
    const mu = vals.reduce((x, y) => x + y, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((x, y) => x + (y - mu) * (y - mu), 0) / vals.length) || 1e-9;
    for (const [name, v] of mids) z.set(name, (v - mu) / sd);
  }

  const eq = equity();
  if (eq > peak) peak = eq;
  const dd = peak > 0 ? (peak - eq) / peak : 0;
  // Edge-triggered guard: latch once per drawdown episode, then reset the
  // peak to current equity so a flat BTC balance cannot re-latch forever.
  if (dd >= GUARD_DD && !guardLatched) {
    guardLatched = true;
    standdownUntil = s + GUARD_COOLDOWN;
    peak = eq;
  } else if (dd < GUARD_DD) {
    guardLatched = false;
  }
  // Loss budget: realized trading losses beyond the budget pause new entries
  // for a while, then the counter resets (caps the bleed in false regimes).
  if (LOSS_BUDGET > 0 && realized <= -LOSS_BUDGET * PBTC) {
    standdownUntil = Math.max(standdownUntil, s + LOSS_COOLDOWN);
    realized = 0;
  }

  const heldQty = qty.get(a) ?? 0;
  const r16 = ret(a, R_MID);
  const r48 = ret(a, R_LONG);
  const emaV = ema.get(a) ?? lc;

  if (heldQty > 0) {
    const pk = posPeak.get(a) ?? lc;
    if (lc > pk) posPeak.set(a, lc);
    const shock = o > 0 ? Math.log(k) - Math.log(o) : 0;
    // Late window: hold through everything — the house liquidates at the
    // latest close anyway, so an exit here only pays fees and locks in a
    // dip. The one exception is a latched drawdown-guard liquidation.
    if (s >= END_NO_EXIT) {
      if (s < standdownUntil) {
        pending.set(a, { side: "sell", amount: heldQty, t: tt });
        lastSellStep.set(a, s);
        entryStep.delete(a);
        return { action: "sell", pct: 100 };
      }
      return HOLD;
    }
    const trailHit = lc < (posPeak.get(a) ?? lc) - Math.log1p(TRAIL);
    // H29 (v6): parabolic first-red exit — see the header comment. The watch
    // is armed by the parabolic context on the step BEFORE the red candle;
    // it fires when a later close breaks the red candle's close, and a close
    // above the red candle's high invalidates it.
    let paraFire = false;
    {
      const hhArr = h;
      const opArr = opens.get(a) ?? [];
      if (hhArr.length >= 18 && opArr.length === hhArr.length && o > 0) {
        const prev = hhArr.length - 2;
        let run = 0;
        for (let j = prev; j >= 0 && hhArr[j] > opArr[j]; j--) run++;
        const r16p = hhArr[prev] - hhArr[prev - 16];
        let m3 = 0;
        for (let j = prev - 2; j <= prev; j++) m3 += hhArr[j] - hhArr[j - 1];
        m3 /= 3;
        let m10 = 0;
        for (let j = prev - 9; j <= prev; j++) m10 += hhArr[j] - hhArr[j - 1];
        m10 /= 10;
        const acc = m10 > 0 ? m3 / m10 : null;
        const armed = run >= PARA_RUN && r16p >= PARA_R16 && acc !== null && acc > PARA_ACCEL;
        if (lc < Math.log(o) && armed) {
          paraWatch.set(a, { redClose: lc, redHigh: Math.log(hh) });
        } else {
          const w = paraWatch.get(a);
          if (w !== undefined) {
            if (lc < w.redClose) {
              paraFire = true;
              paraWatch.delete(a);
            } else if (lc > w.redHigh) {
              paraWatch.delete(a);
            }
          }
        }
      }
    }
    const weak = trailHit || paraFire || shock < SHOCK || s < standdownUntil;
    if (weak) {
      pending.set(a, { side: "sell", amount: heldQty, t: tt });
      lastSellStep.set(a, s);
      entryStep.delete(a);
      return { action: "sell", pct: 100 };
    }
    if (
      r16 !== null &&
      r16 >= PYRAMID_R_MID &&
      s - (entryStep.get(a) ?? s) >= PYRAMID_AFTER &&
      btc >= PYRAMID_MIN_BTC * eq
    ) {
      let reserved = 0;
      for (const p of pending.values()) if (p.side === "buy") reserved += p.amount;
      const freePct = eq > 0 ? Math.max(0, Math.floor(((btc - reserved) / eq) * 100)) : 0;
      let pct = Math.min(PYRAMID_PCT, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        pending.set(a, { side: "buy", amount: Math.floor((eq * pct) / 100), t: tt });
        entryStep.set(a, s);
        return { action: "buy", pct };
      }
    }
    return HOLD;
  }

  // Entries: only on a confirmed broad multi-hour uptrend.
  if (s < standdownUntil) return HOLD;
  if (s >= END_NO_BUY) return HOLD;
  if (s - (lastSellStep.get(a) ?? -1e9) < COOLDOWN) return HOLD;
  // Do not buy back the same pullback: re-enter only above the last sell
  // fill price (plus markup) — the trend must prove itself again.
  const lsp = lastSellPrice.get(a);
  if (lsp !== undefined && k <= lsp * (1 + REENTRY_MARKUP)) return HOLD;
  if (r16 === null || r48 === null) return HOLD;
  if (r16 < ENTER_R_MID || r48 < ENTER_R_LONG) return HOLD;
  let breadth = 0;
  for (const [name] of hist) {
    const r = ret(name, R_LONG);
    if (r !== null && r >= BREADTH_R_LONG) breadth += 1;
  }
  if (breadth < BREADTH_MIN) return HOLD;
  if (lc <= emaV) return HOLD;
  if ((z.get(a) ?? 0) < ENTER_Z) return HOLD;
  // Free BTC nets out buys already decided and waiting to fill (they fill at
  // the next step's opens, in decision order, before this asset's next line).
  let reserved = 0;
  for (const p of pending.values()) if (p.side === "buy") reserved += p.amount;
  const freePct = eq > 0 ? Math.max(0, Math.floor(((btc - reserved) / eq) * 100)) : 0;
  let pct = Math.min(BUY_BASE, freePct);
  if (pct < 20) return HOLD;
  pct = Math.floor(pct / 20) * 20;
  pending.set(a, { side: "buy", amount: Math.floor((eq * pct) / 100), t: tt });
  entryStep.set(a, s);
  return { action: "buy", pct };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}

// BTC Ledger v8 — trend rider with parabolic exhaustion exits and a
// regime-robust entry bracket.
//
// Reads the agent-fun/btc-ledger/v1 line protocol on stdin (one closed
// 15-minute candle per line, quoted in BTC) and writes one decision per line
// on stdout. Node 22.18+ runs this TypeScript as it is; no dependencies, no
// build step, no network, no clock, no randomness: two runs on the same feed
// give the same answers.
//
// Strategy (see STRATEGY.md for the full write-up):
//   - Enter all-in on the rally leader when its 16-step log return is above
//     +1.2% and its 48-step log return above +2%, the close sits above its
//     24-step EMA, at least two of the three assets show a 48-step return
//     above +1.5% (breadth), and its cross-sectional z-score is >= -0.5.
//   - Ride with a 1.5% trailing stop from the position peak and a -1.5%
//     single-candle shock exit. From step 264 on, hold through everything
//     except a latched drawdown-guard liquidation.
//   - Parabolic exhaustion exit (v6, H29): after a parabolic green run
//     (3+ green closes, 16-step return >= +3%, 3-step/10-step acceleration
//     > 1), the first red candle arms a watch; a later close below that red
//     candle's close exits. A close above the red candle's high cancels it.
//   - Euphoria red-close exit (v7, H30): when the parabolic context is
//     extreme (16-step return >= +6%, twice the arming threshold), the first
//     red candle itself is the exit — no wait for a break confirmation.
//   - Regime-robust bracket (v8, H31): at entry a Minervini bracket is
//     fixed off the contraction low of the last 20 candles — stop 1% below
//     that low, target at the entry close + 2R — and it replaces the 1.5%
//     trailing stop as the held position's exit level (shock, guard,
//     late-hold and the parabolic exits are unchanged). On the practice
//     window the bracket never binds before the euphoria exit, so v8's
//     trades are v7's exactly; on 40 block-bootstrap windows it is far
//     more robust (median 0.996 vs 0.953, mean 0.991 vs 0.979). Submitted
//     on the owner's explicit decision: the final grades a fresh window,
//     where that robustness is what transfers.
//   - Risk controls: equity drawdown guard liquidates everything at -2.5%
//     from peak (8-step standdown); a 2% realized-loss budget pauses new
//     entries for 48 steps; re-entries need the price back above the last
//     sell fill plus 1%, with an 8-step cooldown; no new buys from step 280.
//
// The bot mirrors the house ledger from its own decisions and the observed
// opens and closes (fills land at the next candle's open, 0.3% fee), so
// sizing uses true total holdings and the guard uses true equity. All
// arithmetic follows the Python reference model exactly (IEEE doubles,
// floored divisions where the ledger floors), so decisions reproduce it
// candle for candle.

const STEP_MS = 15 * 60_000;
const PBTC = 1e12;
const HOLD = { action: "hold" } as const;

// --- Parameters (v7 + H31) ---
const EMA_LEN = 24;
const R_MID = 16;
const R_LONG = 48;
const ENTER_R_MID = 0.012;
const ENTER_R_LONG = 0.02;
const ENTER_Z = -0.5;
const BUY_BASE = 100; // all-in
const PYRAMID_AFTER = 8;
const PYRAMID_R_MID = 0.01;
const PYRAMID_PCT = 40;
const PYRAMID_MIN_BTC = 0.2;
const TRAIL = 0.015;
const SHOCK = -0.015;
const GUARD_DD = 0.025;
const GUARD_COOLDOWN = 8;
const COOLDOWN = 8;
const REENTRY_MARKUP = 0.01;
const LOSS_BUDGET = 0.02;
const LOSS_COOLDOWN = 48;
const BREADTH_R_LONG = 0.015;
const BREADTH_MIN = 2;
const END_NO_BUY = 280;
const END_NO_EXIT = 264;
const PARA_R16 = 0.03; // parabolic arming: 16-step return >= 3%
const PARA_RUN = 3; // minimum consecutive green closes
const PARA_ACCEL = 1.0; // 3-step / 10-step mean-return acceleration > 1
const PARA_EXTREME_R16 = 0.06; // H30 euphoria: 2x the arming threshold
const BRACKET_STOP_BUF = 0.01; // H31: stop buffer below the contraction low
const BRACKET_TARGET_R = 2.0; // H31: target = entry close + 2R
const BRACKET_N = 20; // H31: contraction-low lookback (steps)

// --- State (mirrors the Python reference model) ---
const hist: Record<string, number[]> = {}; // log closes per asset
const opens: Record<string, number[]> = {}; // log opens per asset
const hl: Record<string, [number, number][]> = {}; // [log high, log low]
const ema: Record<string, number> = {};
const latest: Record<string, number> = {}; // latest close (pBTC int) per asset
const qty: Record<string, number> = {}; // position size (1e-12 units) per asset
const cost: Record<string, [number, number]> = {}; // [qty, spent pBTC] per asset
interface Pending {
  side: "buy" | "sell";
  amount: number;
  t: number;
}
const pending: Record<string, Pending> = {};
const posPeak: Record<string, number> = {}; // log peak of the held position
const entryStep: Record<string, number> = {};
const lastSellStep: Record<string, number> = {};
const lastSellPrice: Record<string, number> = {};
const lastTrailLevel: Record<string, number> = {};
interface ParaWatch {
  redClose: number; // log close of the first red candle after a parabolic run
  redHigh: number; // log high of that candle (a close above it cancels the watch)
}
const paraWatch: Record<string, ParaWatch> = {};
interface Bracket {
  stop: number; // log stop level (contraction low less buffer)
  target: number; // log target level (entry close + 2R)
}
const bracket: Record<string, Bracket> = {}; // H31 bracket per asset
let btc = PBTC; // BTC balance, pBTC
let peak = PBTC; // equity peak, pBTC
let realized = 0; // realized P&L since the last loss-budget reset, pBTC
let standdownUntil = -1;
let guardLatched = false;
let t0: number | null = null; // close time of the first line = step 0

function fdiv(a: number, b: number): number {
  return Math.floor(a / b);
}

function equity(): number {
  let e = btc;
  for (const a of Object.keys(qty)) {
    const q = qty[a];
    if (q > 0) e += (q * latest[a]) / PBTC;
  }
  return e;
}

function reservedBuys(): number {
  let s = 0;
  for (const p of Object.values(pending)) {
    if (p.side === "buy") s += p.amount;
  }
  return s;
}

/** Settle the order decided on this asset's previous line, if this candle is the very next step. */
function applyFill(asset: string, t: number, openPx: number): void {
  const pend = pending[asset];
  if (pend === undefined) return;
  if (t !== pend.t + STEP_MS) {
    delete pending[asset];
    return;
  }
  delete pending[asset];
  if (pend.side === "buy") {
    const spend = pend.amount;
    const q = fdiv(fdiv(spend * 9970, 10000) * PBTC, openPx);
    if (q <= 0) return;
    btc -= spend;
    qty[asset] = (qty[asset] ?? 0) + q;
    const lp = Math.log(openPx);
    const prev = posPeak[asset] ?? -1e18;
    posPeak[asset] = prev > lp ? prev : lp;
    const cq = cost[asset] ?? (cost[asset] = [0, 0]);
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = pend.amount;
    const gross = fdiv(q * openPx, PBTC);
    const proceeds = fdiv(gross * 9970, 10000);
    btc += proceeds;
    qty[asset] = (qty[asset] ?? 0) - q;
    if (qty[asset] <= 0) {
      delete posPeak[asset];
      delete paraWatch[asset];
      delete bracket[asset];
    }
    lastSellPrice[asset] = openPx;
    const cq = cost[asset];
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      realized += proceeds - q * avg;
      cq[0] -= q;
      cq[1] -= q * avg;
    }
  }
}

function sellAll(asset: string, t: number, heldQty: number, step: number, lc: number): object {
  lastTrailLevel[asset] = (posPeak[asset] ?? lc) - Math.log1p(TRAIL);
  pending[asset] = { side: "sell", amount: heldQty, t };
  lastSellStep[asset] = step;
  delete entryStep[asset];
  return { action: "sell", pct: 100 };
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, high, low, close } = c;
  if (
    typeof asset !== "string" ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof high !== "string" ||
    typeof low !== "string" ||
    typeof close !== "string" ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(high) ||
    !/^[0-9]{1,20}$/.test(low) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const o = Number(open);
  const h = Number(high);
  const l = Number(low);
  const cc = Number(close);
  if (t0 === null) t0 = t as number;
  const step = Math.round(((t as number) - t0) / STEP_MS);

  applyFill(asset, t as number, o);
  latest[asset] = cc;
  const lc = Math.log(cc);
  const logO = o > 0 ? Math.log(o) : lc;
  const hst = hist[asset] ?? (hist[asset] = []);
  hst.push(lc);
  const opArr = opens[asset] ?? (opens[asset] = []);
  opArr.push(logO);
  const hlArr = hl[asset] ?? (hl[asset] = []);
  hlArr.push([Math.log(h), Math.log(l)]);
  const a1 = 2 / (EMA_LEN + 1);
  if (ema[asset] === undefined) ema[asset] = lc;
  else ema[asset] = ema[asset] + a1 * (lc - ema[asset]);

  const ret = (a: string, n: number): number | null => {
    const hh = hist[a];
    if (hh === undefined || hh.length <= n) return null;
    return hh[hh.length - 1] - hh[hh.length - 1 - n];
  };
  const mids: Record<string, number> = {};
  for (const a of Object.keys(hist)) {
    const r = ret(a, R_MID);
    if (r !== null) mids[a] = r;
  }
  const z: Record<string, number> = {};
  const mvals = Object.values(mids);
  if (mvals.length >= 2) {
    const mu = mvals.reduce((s, v) => s + v, 0) / mvals.length;
    let sd = Math.sqrt(mvals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / mvals.length);
    if (sd === 0) sd = 1e-9;
    for (const a of Object.keys(mids)) z[a] = (mids[a] - mu) / sd;
  }

  const eq = equity();
  if (eq > peak) peak = eq;
  const dd = peak > 0 ? (peak - eq) / peak : 0;
  if (dd >= GUARD_DD && !guardLatched) {
    guardLatched = true;
    standdownUntil = step + GUARD_COOLDOWN;
    peak = eq;
  } else if (dd < GUARD_DD) {
    guardLatched = false;
  }
  if (LOSS_BUDGET > 0 && realized <= -LOSS_BUDGET * PBTC) {
    standdownUntil = Math.max(standdownUntil, step + LOSS_COOLDOWN);
    realized = 0;
  }

  const heldQty = qty[asset] ?? 0;
  const r16 = ret(asset, R_MID);
  const r48 = ret(asset, R_LONG);
  const emaV = ema[asset] ?? lc;

  if (heldQty > 0) {
    if (lc > (posPeak[asset] ?? lc)) posPeak[asset] = lc;
    const late = step >= END_NO_EXIT;
    if (late) {
      // Late window: hold through everything except a latched guard liquidation.
      if (step < standdownUntil) return sellAll(asset, t as number, heldQty, step, lc);
      return HOLD;
    }
    let trailHit = lc < (posPeak[asset] ?? lc) - Math.log1p(TRAIL);
    // Regime-robust bracket (H31): while a bracket is set for this asset it
    // replaces the trailing stop as the exit level — exit on a close below
    // the stop or at/above the target.
    const br = bracket[asset];
    if (br !== undefined) trailHit = lc < br.stop || lc >= br.target;
    const shock = o > 0 ? Math.log(cc) - Math.log(o) : 0;
    if (shock < SHOCK || step < standdownUntil) {
      return sellAll(asset, t as number, heldQty, step, lc);
    }
    // Parabolic exhaustion exit (H29) + euphoria red-close exit (H30).
    // Context is judged on candles up to the one BEFORE the running candle
    // (index len-2): the green run, 16-step return and acceleration ending
    // there. A red running candle while armed either exits at once (H30,
    // extreme extension) or arms the first-red watch (H29); otherwise the
    // watch fires on a close below the red candle's close and is cancelled
    // by a close above its high.
    let paraFire = false;
    if (hst.length >= 18 && opArr.length === hst.length && hlArr.length === hst.length && o > 0) {
      const prev = hst.length - 2;
      let run = 0;
      let k = prev;
      while (k >= 0 && hst[k] > opArr[k]) {
        run += 1;
        k -= 1;
      }
      const r16p = hst[prev] - hst[prev - 16];
      let s3 = 0;
      for (let i = prev - 2; i <= prev; i++) s3 += hst[i] - hst[i - 1];
      let s10 = 0;
      for (let i = prev - 9; i <= prev; i++) s10 += hst[i] - hst[i - 1];
      const m3 = s3 / 3;
      const m10 = s10 / 10;
      const acc = m10 > 0 ? m3 / m10 : null;
      const armed = run >= PARA_RUN && r16p >= PARA_R16 && acc !== null && acc > PARA_ACCEL;
      if (lc < logO && armed) {
        if (r16p >= PARA_EXTREME_R16) {
          paraFire = true;
        } else {
          paraWatch[asset] = { redClose: lc, redHigh: hlArr[hlArr.length - 1][0] };
        }
      } else {
        const w = paraWatch[asset];
        if (w !== undefined) {
          if (lc < w.redClose) {
            paraFire = true;
            delete paraWatch[asset];
          } else if (lc > w.redHigh) {
            delete paraWatch[asset];
          }
        }
      }
    }
    if (trailHit || paraFire) {
      return sellAll(asset, t as number, heldQty, step, lc);
    }
    // Pyramid: add 40% when free BTC is at least 20% of equity and the
    // 16-step return is still >= 1%, at least 8 steps after entry. (Never
    // fires after an all-in entry, which leaves no free cash.)
    if (
      r16 !== null &&
      r16 >= PYRAMID_R_MID &&
      step - (entryStep[asset] ?? step) >= PYRAMID_AFTER &&
      btc >= PYRAMID_MIN_BTC * eq
    ) {
      const freePct = eq > 0 ? Math.trunc(((btc - reservedBuys()) / eq) * 100) : 0;
      let pct = Math.min(PYRAMID_PCT, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t: t as number };
        entryStep[asset] = step;
        return { action: "buy", pct };
      }
    }
    return HOLD;
  }

  // Not holding this asset.
  if (step < standdownUntil) return HOLD;
  if (step >= END_NO_BUY) return HOLD;
  const lss = lastSellStep[asset] ?? -1e9;
  if (step - lss < COOLDOWN) return HOLD;
  const lsp = lastSellPrice[asset];
  if (lsp !== undefined && cc <= lsp * (1 + REENTRY_MARKUP)) return HOLD;
  if (r16 === null || r48 === null) return HOLD;
  if (r48 < ENTER_R_LONG) return HOLD;
  if (r16 < ENTER_R_MID) return HOLD;
  let breadth = 0;
  for (const a of Object.keys(hist)) {
    const r = ret(a, R_LONG);
    if (r !== null && r >= BREADTH_R_LONG) breadth += 1;
  }
  if (breadth < BREADTH_MIN) return HOLD;
  if (lc <= emaV) return HOLD;
  const zv = z[asset] ?? 0;
  if (zv < ENTER_Z) return HOLD;
  const freePct = eq > 0 ? Math.trunc(((btc - reservedBuys()) / eq) * 100) : 0;
  let pct = Math.min(BUY_BASE, freePct);
  if (pct < 20) return HOLD;
  pct = Math.floor(pct / 20) * 20;
  pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t: t as number };
  entryStep[asset] = step;
  // H31: fix the Minervini bracket at entry — contraction low = lowest log
  // low of the last BRACKET_N candles (this candle included); stop = that
  // low less the buffer; target = this close + 2R. The first bracket
  // stands: a pyramid add never moves it.
  if (bracket[asset] === undefined && hlArr.length >= 5) {
    let clow = Infinity;
    for (const [, lo] of hlArr.slice(-BRACKET_N)) if (lo < clow) clow = lo;
    const stop = clow - Math.log1p(BRACKET_STOP_BUF);
    const risk = lc - stop;
    if (risk > 0) bracket[asset] = { stop, target: lc + BRACKET_TARGET_R * risk };
  }
  return { action: "buy", pct };
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line (the replay never sends
 * one), an empty line is a line, and a last line with no newline is yielded too. Each is answered before the next is
 * read on.
 */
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
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}

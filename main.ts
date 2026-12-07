// BTC Ledger v13 — trend rider + mean-reversion probe (fresh implementation).
//
// The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY
// against BTC on 15-minute candles, scored on final BTC times one minus the
// worst drawdown. It sits in BTC through chop and only takes risk on a
// confirmed multi-hour regime move, then rides it with a bracket stop/target
// and parabolic-exhaustion exits.
//
// Active logic (v12 base + H88/H89):
// - Entry (v4): 16-step log return >= +1.2% AND 48-step log return >= +2%,
//   close above the 24-step EMA, breadth >= 2 assets with 48-step return
//   >= +1.5%, cross-sectional z of the 16-step return >= -0.5. All in (100%
//   of total holdings) on the first asset that confirms.
// - Blended-lookback entry (H65/H70): mean z-score of the 8/16/48-step
//   momentum >= 2.0, asset the 16-step leader, and the lowest of the three
//   horizon z-scores >= 1.0. Replaces the r48/breadth evidence.
// - Dip-rotation (H71): in the 16 steps after a parabolic/mover exit, buy
//   the asset (other than the sold leader) whose pullback from its 16-step
//   peak is 1.5%-8%, picked by the highest 20-step correlation with the sold
//   leader; r48 and breadth still required, z waived.
// - Ride: Minervini bracket (stop = 20-step contraction low - 1%, target =
//   entry + 2R) replaces the 1.5% trail; single-candle shock exit (-1.5%);
//   drawdown guard at 2.5% (8-step standdown); realised-loss budget 2%
//   (48-step standdown). Pyramid +40% after 8 steps when the 16-step return
//   is >= +1.0% and free BTC >= 20% of holdings. From step 264 on, hold
//   through everything except a latched guard liquidation.
// - Parabolic exhaustion (H29/H30): after a green run >= 3 with 16-step
//   return >= +3% and 3-step/10-step mean-return acceleration > 1, the first
//   red candle arms a watch; a close below that red candle's close exits.
//   In the extreme phase (16-step return >= +6%) the red close itself exits.
// - Big-mover exit (H32): exit when the 16-step return >= +7%. Parabolic /
//   mover exits lock cash for 3 steps (post-exit blackout) before any new
//   entry, and mark the sold leader for dip-rotation.
// - Mean-reversion probe (H37/H75/H84/H88/H89): buy 20% when the 20-step
//   z-score < -3.0 and the AR(1) half-life of log close over 60 steps is in
//   [5, 60]. The probe is managed only by its own rules: exit when z20 >=
//   +1.0 (H89: a firm reversion, not the first touch of the mean) or
//   z20 <= -3.0, or after 30 steps, plus the shock/guard exits. A probe sale
//   never poisons a main re-entry (H84: no cooldown / markup recorded on the
//   main books), but the probe itself is throttled (H88): a probe may not
//   re-fire within 8 steps of its own last sale, nor at or below its own
//   last sale price + 1%.
// - Re-entry (H2): after a main sale, wait 8 steps and require the close
//   above the last sale price + 1%. No new buys from step 280 on.
// - Fills: every order fills at the next candle's open with a 0.3% fee;
//   the bot tracks its own BTC balance, quantities and average costs exactly
//   as the replay does (integer floor arithmetic), and sizes buys as a whole
//   percent (20-100) of total holdings.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"...","high":"...",
//     "low":"...","close":"...","volume":"0"} — prices are decimal integer
//     strings in pBTC per whole unit. One line per asset per 15-minute step,
//     in the order ETH, SOL, RAY.
//   - Out: exactly one decision per input line, for that line's asset:
//     {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//     (N a whole number 20 to 100). Any other answer counts as a hold.
//   - Read lines until end of input, then exit.
//
// All decisions use only candles already closed. Deterministic, no
// randomness. Float math mirrors the reference implementation exactly
// (IEEE-754 doubles, same operation order), so the same thresholds fire.

const STEP_MS = 15 * 60_000;
const PBTC = 1e12;
const HOLD = { action: 'hold' } as const;

// --- parameters (active set) ---
const EMA_LEN = 24;
const R_MID = 16;
const R_LONG = 48;
const ENTER_R_MID = 0.012;
const ENTER_R_LONG = 0.02;
const ENTER_Z = -0.5;
const BUY_BASE = 100;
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
const PARA_R16 = 0.03;
const PARA_RUN = 3;
const PARA_ACCEL = 1.0;
const PARA_EXTREME_R16 = 0.06;
const BRACKET_STOP_BUF = 0.01;
const BRACKET_TARGET_R = 2.0;
const BRACKET_N = 20;
const MOVER_R16 = 0.07;
const POST_EXIT_N = 3;
const BLEND_THR = 2.0;
const BLEND_LOOK = 48;
const BLEND_MINZ = 1.0;
const DIP_ROT_PCT = 0.015;
const DIP_ROT_MAX = 0.08;
const DIP_ROT_WIN = 16;
const CORR_WIN = 20;
const DIP_LOOKBACK = 16;
const MR_Z_ENTRY = -3.0;
const MR_Z_EXIT = 1.0;
const MR_Z_STOP = -3.0;
const MR_MAX_HOLD = 30;
const MR_HL_MIN = 5;
const MR_HL_MAX = 60;
const MR_PCT = 20;

const ASSETS = ['ETH', 'SOL', 'RAY'] as const;

interface Pending { side: 'buy' | 'sell'; amount: number; t: number }
interface Bracket { stop: number; target: number }

/** Bot state. Floats (BTC balance, quantities, costs) mirror the replay's
 *  floor arithmetic exactly; log-price histories are IEEE-754 doubles. */
const S = {
  hist: {} as Record<string, number[]>,
  opens: {} as Record<string, number[]>,
  hl: {} as Record<string, [number, number][]>,
  ema: {} as Record<string, number>,
  btc: PBTC,
  qty: {} as Record<string, number>,
  pending: {} as Record<string, Pending>,
  latest: {} as Record<string, number>,
  peak: PBTC,
  standdownUntil: -1,
  guardLatched: false,
  lastSellStep: {} as Record<string, number>,
  lastSellPrice: {} as Record<string, number>,
  cost: {} as Record<string, [number, number]>,
  realized: 0,
  entryStep: {} as Record<string, number>,
  posPeak: {} as Record<string, number>,
  lastTrailLevel: {} as Record<string, number>,
  bracket: {} as Record<string, Bracket>,
  stage: {} as Record<string, number>,
  step: 0,
  mr: {} as Record<string, { step: number }>,
  mrNopoison: {} as Record<string, boolean>,
  mrLastSellStep: {} as Record<string, number>,
  mrLastSellPrice: {} as Record<string, number>,
  mrThrottlePending: {} as Record<string, boolean>,
  paraWatch: {} as Record<string, { redClose: number; redHigh: number }>,
  postExitUntil: -1,
  soldLeader: null as string | null,
  soldStep: -1,
  // Placeholders for levers that are off in v13 (never populated).
  pb: {} as Record<string, unknown>,
  accelProbe: {} as Record<string, unknown>,
  scanProbe: {} as Record<string, unknown>,
  partial: {} as Record<string, unknown>,
  timeStop: {} as Record<string, unknown>,
  cusum: {} as Record<string, unknown>,
  turtleSkip: {} as Record<string, unknown>,
  split: null as unknown,
};

function sumArr(xs: number[]): number {
  let s = 0;
  for (const v of xs) s += v;
  return s;
}

/** First key with the maximum value (insertion order wins ties). */
function maxKey(obj: Record<string, number>): string | null {
  let best: string | null = null;
  let bv = -Infinity;
  for (const k of Object.keys(obj)) {
    if (obj[k] > bv) { bv = obj[k]; best = k; }
  }
  return best;
}

function ret(a: string, n: number): number | null {
  const h = S.hist[a];
  if (!h) return null;
  return h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
}

function equity(): number {
  let e = S.btc;
  for (const a of Object.keys(S.qty)) {
    const q = S.qty[a];
    if (q > 0) e += (q * S.latest[a]) / PBTC;
  }
  return e;
}

function reservedBuys(): number {
  let s = 0;
  for (const a of Object.keys(S.pending)) {
    const p = S.pending[a];
    if (p.side === 'buy') s += p.amount;
  }
  return s;
}

/** z-score of log close over a rolling window of n closes. */
function zscore20(h: number[], n: number): number | null {
  if (h.length < n) return null;
  const w = h.slice(h.length - n);
  const mu = sumArr(w) / w.length;
  let ss = 0;
  for (const v of w) ss += (v - mu) * (v - mu);
  const sd = Math.sqrt(ss / w.length);
  if (sd === 0) return null;
  return (h[h.length - 1] - mu) / sd;
}

/** AR(1) half-life of log close over a trailing window of n closes;
 *  -1.0 when the AR(1) slope is >= 0 (trending, not mean-reverting). */
function halfLife(h: number[], n: number): number | null {
  if (h.length < n + 1) return null;
  const x = h.slice(h.length - n - 1, h.length - 1);
  const y: number[] = [];
  for (let i = h.length - n - 1; i < h.length - 1; i++) y.push(h[i + 1] - h[i]);
  const mx = sumArr(x) / x.length;
  const my = sumArr(y) / y.length;
  let sxx = 0;
  for (const v of x) sxx += (v - mx) * (v - mx);
  if (sxx === 0) return null;
  let beta = 0;
  for (let i = 0; i < x.length; i++) beta += (x[i] - mx) * (y[i] - my);
  beta /= sxx;
  if (beta >= 0) return -1.0;
  return -Math.log(2) / Math.log(1 + beta);
}

/** z-scores of the 8/16/48-step momentum, each against its trailing
 *  48-value distribution of the same horizon's returns. */
function blendZs(asset: string, look: number): number[] | null {
  const h = S.hist[asset];
  if (!h || h.length < look + 48) return null;
  const zs: number[] = [];
  for (const n of [8, 16, 48]) {
    const vals: number[] = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    const mu = sumArr(vals) / vals.length;
    let ss = 0;
    for (const v of vals) ss += (v - mu) * (v - mu);
    let sd = Math.sqrt(ss / vals.length);
    if (sd === 0) sd = 1e-9;
    zs.push((h[h.length - 1] - h[h.length - 1 - n] - mu) / sd);
  }
  return zs;
}

/** Pullback of the current close from the peak close of the last
 *  `lookback` closes, as a fraction. */
function dipPctNow(asset: string, lookback: number): number | null {
  const h = S.hist[asset];
  if (!h || h.length < 2) return null;
  const lb = h.length >= lookback ? h.slice(h.length - lookback) : h;
  let m = -Infinity;
  for (const v of lb) if (v > m) m = v;
  return 1.0 - Math.exp(h[h.length - 1] - m);
}

/** Rolling Pearson correlation of 1-step log returns of a vs b. */
function rollCorr20(a: string, b: string, w: number): number | null {
  const ha = S.hist[a];
  const hb = S.hist[b];
  if (!ha || !hb) return null;
  const k = Math.min(ha.length, hb.length) - 1;
  if (k < w) return null;
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = k - w + 1; i <= k; i++) {
    ra.push(ha[i] - ha[i - 1]);
    rb.push(hb[i] - hb[i - 1]);
  }
  const n = ra.length;
  const mx = sumArr(ra) / n;
  const my = sumArr(rb) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (ra[i] - mx) * (ra[i] - mx);
    syy += (rb[i] - my) * (rb[i] - my);
    sxy += (ra[i] - mx) * (rb[i] - my);
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/** Apply the fill of the order decided on this asset's previous line:
 *  it filled at this candle's open only when this is the very next step. */
function applyFill(asset: string, t: number, openPx: number): void {
  const pend = S.pending[asset];
  if (pend === undefined) return;
  const nopoison = S.mrNopoison[asset] === true;
  delete S.mrNopoison[asset];
  const throttlePending = S.mrThrottlePending[asset] === true;
  delete S.mrThrottlePending[asset];
  const side = pend.side;
  const amount = pend.amount;
  const pt = pend.t;
  if (t !== pt + STEP_MS) {
    delete S.pending[asset];
    return;
  }
  delete S.pending[asset];
  if (side === 'buy') {
    const spend = amount;
    const q = Math.floor((Math.floor((spend * 9970) / 10000) * PBTC) / openPx);
    if (q <= 0) return;
    S.btc -= spend;
    S.qty[asset] = (S.qty[asset] ?? 0) + q;
    const lp = Math.log(openPx);
    S.posPeak[asset] = Math.max(S.posPeak[asset] ?? -1e18, lp);
    let cq = S.cost[asset];
    if (cq === undefined) {
      cq = [0, 0];
      S.cost[asset] = cq;
    }
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = amount;
    const gross = Math.floor((q * openPx) / PBTC);
    const proceeds = Math.floor((gross * 9970) / 10000);
    S.btc += proceeds;
    S.qty[asset] = (S.qty[asset] ?? 0) - q;
    if (S.qty[asset] <= 0) {
      delete S.posPeak[asset];
      delete S.stage[asset];
      delete S.bracket[asset];
      delete S.partial[asset];
      delete S.accelProbe[asset];
      delete S.scanProbe[asset];
      delete S.cusum[asset];
      delete S.timeStop[asset];
      delete S.pb[asset];
      delete S.mr[asset];
      delete S.paraWatch[asset];
    }
    // A probe sale never poisons a main re-entry (H84); it only records
    // its own price on the probe's separate book (H88 throttle).
    if (!nopoison) S.lastSellPrice[asset] = openPx;
    if (throttlePending) S.mrLastSellPrice[asset] = openPx;
    const cq = S.cost[asset];
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = proceeds - q * avg;
      S.realized += pnl;
      cq[0] -= q;
      cq[1] -= q * avg;
    }
  }
}

function decide(step: number, asset: string, t: number, o: number, hi: number, lo: number, c: number): object {
  S.step = step;
  applyFill(asset, t, o);
  S.latest[asset] = c;
  const lc = Math.log(c);
  const hist = (S.hist[asset] ??= []);
  hist.push(lc);
  (S.opens[asset] ??= []).push(o > 0 ? Math.log(o) : lc);
  (S.hl[asset] ??= []).push([Math.log(hi), Math.log(lo)]);
  const a1 = 2.0 / (EMA_LEN + 1);
  S.ema[asset] = asset in S.ema ? S.ema[asset] + a1 * (lc - S.ema[asset]) : lc;

  // Cross-sectional 16-step returns and their z-scores (line-order lag:
  // assets not yet processed this step still show their previous close).
  const mids: Record<string, number> = {};
  for (const a of Object.keys(S.hist)) {
    const r = ret(a, R_MID);
    if (r !== null) mids[a] = r;
  }
  const z: Record<string, number> = {};
  const mvals = Object.values(mids);
  if (mvals.length >= 2) {
    const mu = sumArr(mvals) / mvals.length;
    let ss = 0;
    for (const v of mvals) ss += (v - mu) * (v - mu);
    let sd = Math.sqrt(ss / mvals.length);
    if (sd === 0) sd = 1e-9;
    for (const a of Object.keys(mids)) z[a] = (mids[a] - mu) / sd;
  }

  const eq = equity();
  if (eq > S.peak) S.peak = eq;
  const dd = S.peak > 0 ? (S.peak - eq) / S.peak : 0;
  if (dd >= GUARD_DD && !S.guardLatched) {
    S.guardLatched = true;
    S.standdownUntil = step + GUARD_COOLDOWN;
    S.peak = eq;
  } else if (dd < GUARD_DD) {
    S.guardLatched = false;
  }
  if (LOSS_BUDGET > 0 && S.realized <= -LOSS_BUDGET * PBTC) {
    S.standdownUntil = Math.max(S.standdownUntil, step + LOSS_COOLDOWN);
    S.realized = 0;
  }

  const heldQty = S.qty[asset] ?? 0;
  const r16 = ret(asset, R_MID);
  const r48 = ret(asset, R_LONG);
  const ema = S.ema[asset] ?? lc;

  if (heldQty > 0) {
    if (lc > (S.posPeak[asset] ?? lc)) S.posPeak[asset] = lc;
    // --- MR probe: managed only by its own z rules + shock/guard ---
    const mr = S.mr[asset];
    if (mr !== undefined) {
      const z20 = zscore20(S.hist[asset], 20);
      const mrFire =
        (z20 !== null && (z20 >= MR_Z_EXIT || z20 <= MR_Z_STOP)) ||
        step - mr.step >= MR_MAX_HOLD;
      const mrShock = (o > 0 ? Math.log(c) - Math.log(o) : 0) < SHOCK;
      const mrGuard = step < S.standdownUntil;
      if (mrFire || mrShock || mrGuard) {
        // H84: this sale must not poison a main re-entry; H88: the probe
        // itself stays throttled on its own book.
        S.mrNopoison[asset] = true;
        S.mrLastSellStep[asset] = step;
        S.mrThrottlePending[asset] = true;
        S.pending[asset] = { side: 'sell', amount: heldQty, t };
        delete S.entryStep[asset];
        delete S.mr[asset];
        return { action: 'sell', pct: 100 };
      }
      return HOLD;
    }
    const shock = o > 0 ? Math.log(c) - Math.log(o) : 0;
    const stage = S.stage[asset] ?? 0;
    const late = step >= END_NO_EXIT;
    // Late window: pure hold, except a latched guard liquidation.
    if (late) {
      if (step < S.standdownUntil) {
        S.pending[asset] = { side: 'sell', amount: heldQty, t };
        S.lastSellStep[asset] = step;
        delete S.entryStep[asset];
        return { action: 'sell', pct: 100 };
      }
      return HOLD;
    }
    // Bracket replaces the fixed trail while a bracket is set.
    let trailHit: boolean;
    if (asset in S.bracket) {
      const br = S.bracket[asset];
      trailHit = lc < br.stop || lc >= br.target;
    } else {
      trailHit = lc < (S.posPeak[asset] ?? lc) - Math.log1p(TRAIL);
    }
    // Shock and guard-standdown always exit in full (pre-late-window).
    if (shock < SHOCK || step < S.standdownUntil) {
      S.lastTrailLevel[asset] = (S.posPeak[asset] ?? lc) - Math.log1p(TRAIL);
      S.pending[asset] = { side: 'sell', amount: heldQty, t };
      S.lastSellStep[asset] = step;
      delete S.entryStep[asset];
      return { action: 'sell', pct: 100 };
    }
    // --- Parabolic exhaustion (H29/H30) ---
    let paraFire = false;
    {
      const h = S.hist[asset];
      const op = S.opens[asset];
      const hl = S.hl[asset];
      if (h.length >= 18 && op.length === h.length && hl.length === h.length && o > 0) {
        const prev = h.length - 2;
        let run = 0;
        let k = prev;
        while (k >= 0 && h[k] > op[k]) {
          run += 1;
          k -= 1;
        }
        const r16p = h[prev] - h[prev - 16];
        let m3 = 0;
        for (let i = prev - 2; i <= prev; i++) m3 += h[i] - h[i - 1];
        m3 /= 3;
        let m10 = 0;
        for (let i = prev - 9; i <= prev; i++) m10 += h[i] - h[i - 1];
        m10 /= 10;
        const acc = m10 > 0 ? m3 / m10 : null;
        const armed = run >= PARA_RUN && r16p >= PARA_R16 && acc !== null && acc > PARA_ACCEL;
        if (lc < Math.log(o) && armed) {
          // Extreme phase: the red close itself is the exit.
          if (r16p >= PARA_EXTREME_R16) {
            paraFire = true;
          } else {
            S.paraWatch[asset] = { redClose: lc, redHigh: hl[hl.length - 1][0] };
          }
        } else {
          const w = S.paraWatch[asset];
          if (w !== undefined) {
            if (lc < w.redClose) {
              paraFire = true;
              delete S.paraWatch[asset];
            } else if (lc > w.redHigh) {
              delete S.paraWatch[asset];
            }
          }
        }
      }
    }
    // --- Big-mover exhaustion (H32) ---
    const moverFire = r16 !== null && r16 >= MOVER_R16;
    if (trailHit || paraFire || moverFire) {
      // Top signals mark the sold leader (dip-rotation reference) and lock
      // cash for the post-exit blackout.
      if (paraFire || moverFire) {
        S.soldLeader = asset;
        S.soldStep = step;
        S.postExitUntil = step + POST_EXIT_N;
      }
      S.lastTrailLevel[asset] = (S.posPeak[asset] ?? lc) - Math.log1p(TRAIL);
      S.pending[asset] = { side: 'sell', amount: heldQty, t };
      S.lastSellStep[asset] = step;
      delete S.entryStep[asset];
      return { action: 'sell', pct: 100 };
    }
    // --- Pyramid: +40% after 8 steps on a >= +1.0% 16-step return ---
    if (
      stage === 0 &&
      r16 !== null &&
      r16 >= PYRAMID_R_MID &&
      step - (S.entryStep[asset] ?? step) >= PYRAMID_AFTER &&
      S.btc >= PYRAMID_MIN_BTC * eq
    ) {
      const reserved = reservedBuys();
      const freePct = eq > 0 ? Math.trunc(((S.btc - reserved) / eq) * 100) : 0;
      let pct = Math.min(PYRAMID_PCT, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        S.pending[asset] = { side: 'buy', amount: Math.floor((eq * pct) / 100), t };
        S.entryStep[asset] = step;
        return { action: 'buy', pct };
      }
    }
    return HOLD;
  }

  // --- Not holding this asset: entries ---
  if (Object.values(S.stage).some((v) => v === 1)) return HOLD;
  if (step < S.standdownUntil) return HOLD;
  if (step < S.postExitUntil) return HOLD;
  if (step >= END_NO_BUY) return HOLD;
  if (step - (S.lastSellStep[asset] ?? -1e9) < COOLDOWN) return HOLD;
  const lsp = S.lastSellPrice[asset];
  if (lsp !== undefined && c <= lsp * (1.0 + REENTRY_MARKUP)) return HOLD;
  if (r16 === null || r48 === null) return HOLD;

  // --- Dip-rotation (H71): waives r16 and z, never r48/breadth ---
  let dipRotOk = false;
  {
    const sl = S.soldLeader;
    if (sl !== null && asset !== sl && step - S.soldStep <= DIP_ROT_WIN) {
      const dip = dipPctNow(asset, DIP_LOOKBACK);
      if (dip !== null && dip >= DIP_ROT_PCT && dip <= DIP_ROT_MAX && lc > ema) {
        const corrs: Record<string, number> = {};
        for (const a of ASSETS) {
          if (a === sl) continue;
          const cc = rollCorr20(a, sl, CORR_WIN);
          if (cc !== null) corrs[a] = cc;
        }
        if (Object.keys(corrs).length > 0 && asset === maxKey(corrs)) dipRotOk = true;
      }
    }
  }

  // --- Blended-lookback entry (H65/H70) ---
  let blendOk = false;
  {
    const zs = blendZs(asset, BLEND_LOOK);
    if (zs !== null) {
      const w = 1 / 3;
      let bl = 0;
      for (let i = 0; i < 3; i++) bl += w * zs[i];
      const leader16 = Object.keys(mids).length > 0 && asset === maxKey(mids);
      const minzOk = Math.min(zs[0], zs[1], zs[2]) >= BLEND_MINZ;
      blendOk = bl >= BLEND_THR && leader16 && minzOk;
    }
  }

  // --- Mean-reversion probe (H37/H84/H88): extra path, not a v4 replacement ---
  let mrOk = false;
  {
    const h = S.hist[asset];
    const z20 = zscore20(h, 20);
    if (z20 !== null && z20 < MR_Z_ENTRY) {
      const hl = halfLife(h, 60);
      mrOk = hl !== null && hl > 0 && hl >= MR_HL_MIN && hl <= MR_HL_MAX;
      // H88: the probe itself is throttled by its own book.
      if (mrOk) {
        const mlss = S.mrLastSellStep[asset] ?? -1e9;
        if (step - mlss < COOLDOWN) {
          mrOk = false;
        } else {
          const mlsp = S.mrLastSellPrice[asset];
          if (mlsp !== undefined && c <= mlsp * (1.0 + REENTRY_MARKUP)) mrOk = false;
        }
      }
    }
  }
  if (mrOk) {
    const reserved = reservedBuys();
    const freePct = eq > 0 ? Math.trunc(((S.btc - reserved) / eq) * 100) : 0;
    let pct = Math.min(MR_PCT, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      S.pending[asset] = { side: 'buy', amount: Math.floor((eq * pct) / 100), t };
      S.entryStep[asset] = step;
      S.mr[asset] = { step };
      return { action: 'buy', pct };
    }
    // Probe unaffordable (cash < 20% of holdings): fall through to v4.
  }

  // --- Main gate (v4 + blend/dip-rotation alternatives) ---
  if (r48 < ENTER_R_LONG && !blendOk) return HOLD;
  if (r16 < ENTER_R_MID && !blendOk && !dipRotOk) return HOLD;
  let breadth = 0;
  for (const a of Object.keys(S.hist)) {
    const r = ret(a, R_LONG);
    if (r !== null && r >= BREADTH_R_LONG) breadth += 1;
  }
  if (breadth < BREADTH_MIN && !blendOk) return HOLD;
  if (lc <= ema) return HOLD;
  const zAsset = z[asset] !== undefined ? z[asset] : 0.0;
  if (zAsset < ENTER_Z && !dipRotOk) return HOLD;
  const reserved = reservedBuys();
  const freePct = eq > 0 ? Math.trunc(((S.btc - reserved) / eq) * 100) : 0;
  let pct = Math.min(BUY_BASE, freePct);
  if (pct < 20) return HOLD;
  pct = Math.floor(pct / 20) * 20;
  S.soldLeader = null;
  S.pending[asset] = { side: 'buy', amount: Math.floor((eq * pct) / 100), t };
  S.entryStep[asset] = step;
  // Minervini bracket at entry: contraction low - 1% stop, +2R target.
  if (!(asset in S.bracket)) {
    const hl = S.hl[asset];
    if (hl.length >= 5) {
      let clow = Infinity;
      for (let i = Math.max(0, hl.length - BRACKET_N); i < hl.length; i++) {
        if (hl[i][1] < clow) clow = hl[i][1];
      }
      const stop = clow - Math.log1p(BRACKET_STOP_BUF);
      const risk = lc - stop;
      if (risk > 0) S.bracket[asset] = { stop, target: lc + BRACKET_TARGET_R * risk };
    }
  }
  return { action: 'buy', pct };
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8; each is
 * answered before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

let t0: number | null = null;

/** The decision for one candle line. A line it cannot read is answered
 *  hold, so it stays in lockstep whatever comes. */
function decideLine(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, high, low, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof high !== 'string' ||
    typeof low !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(high) ||
    !/^[0-9]{1,20}$/.test(low) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  if (t0 === null) t0 = t as number;
  const step = Math.round(((t as number) - t0) / STEP_MS);
  return decide(
    step,
    asset,
    t as number,
    Number(open),
    Number(high),
    Number(low),
    Number(close),
  );
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out
  // per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decideLine(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}

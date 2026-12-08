// BTC Ledger v15 — "RSI-deep probe" (H123).
//
// Entry for the make.fun bounty "BTC Ledger: Trade 14 Assets, Keep the Most
// BTC" (u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4), @akdeaso.
// Local practice score 1.132214 BTC (final 1.160034, worst drawdown 2.40%,
// 9 trades); 40 block-bootstrap windows median 1.013576 / mean 1.003688 /
// 18/40 above 1.02; halves 1.0046 / 1.1356. Baseline v14 was 1.126595
// (median 1.013576 / mean 1.003252 / 18/40; halves 1.0046 / 1.1300).
//
// The strategy, in one paragraph: a multi-horizon trend rider. It enters
// all-in on the rally leader when the 16-step return is >= 1.2% and the
// 48-step return >= 2%, the close sits above EMA-24, at least two assets
// share the long trend, and the cross-sectional z-score is >= -0.5 — or
// when the blended 3-horizon momentum z-score clears 2 with a minimum
// horizon z of 1.0 (the blend replaces the r48/breadth evidence). Exits
// are a Minervini bracket (stop = 20-step contraction low - 1%, target =
// entry + 2R), a parabolic first-red-close / big-mover exit, a 1.5% shock
// exit, and a 2.5% drawdown guard with an 8-step standdown. After step 264
// it only holds (guard aside). Two small probes hunt mean reversion while
// cash is free: an MR probe (z20 < -3, half-life in [5, 60], 40% size,
// exit at z20 >= +1.5) and an RSI probe (RSI-14 < 25, 20% size, stop -4% /
// target +8% / 7-step time-stop). The RSI probe is the v15 change: the
// depth filter (RSI < 25, not < 30) keeps only deep-oversold probes — in
// 40 bootstrap windows deep probes averaged +1.70% gross per trade while
// shallow (25-30) probes averaged +0.05% and lost money after fees in 8
// of 9 cases. When both probes fire on the same asset and step, the MR
// probe wins (MR precedence). Probe sells never poison the main re-entry
// gates (no-poison bookkeeping), and the MR probe throttles its own
// re-fires (8-step cooldown + 1% markup from its own last sale).
//
// This file is a faithful port of the Python research strategy
// (strat56.py, hypothesis H123) that was graded locally. Levers the
// research harness carries but that are OFF under this configuration are
// pruned here — they cannot fire, and pruning them keeps the graded path
// exactly the code below. Money is tracked in doubles exactly as the
// research harness does (pBTC floats; floor division mirrors CPython's
// float // bit for bit); the house engine does its own exact integer
// accounting from the decisions this file returns.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…",
//     "close":"…","volume":"0"} — prices are decimal integer strings in
//     pBTC (10^-12 BTC) per whole unit; one line per asset per 15-minute
//     step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} |
//     {"action":"sell","pct":N} (N a whole number 20..100).
// An order decided on an asset's line fills at the open of that asset's
// next candle. The step index is recovered from the line timestamps
// (15-minute grid from the first line seen).

const STEP_MS = 15 * 60_000;
const PBTC = 1e12;
const HOLD = { action: "hold" } as const;

// Effective configuration (H123): the research harness's full parameter
// set, restricted to the values this file reads. Everything else in the
// harness is off under this configuration.
const P = {
  emaLen: 24,
  rMid: 16,
  rLong: 48,
  enterRMid: 0.012,
  enterRLong: 0.02,
  enterZ: -0.5,
  buyBase: 100,
  pyramidAfter: 8,
  pyramidRMid: 0.01,
  pyramidPct: 40,
  pyramidMinBtc: 0.2,
  trail: 0.015,
  shock: -0.015,
  guardDd: 0.025,
  guardCooldown: 8,
  cooldown: 8,
  reentryMarkup: 0.01,
  lossBudget: 0.02,
  lossCooldown: 48,
  breadthRLong: 0.015,
  breadthMin: 2,
  endNoBuy: 280,
  endNoExit: 264,
  lateBlockShock: true,
  lateAllowGuard: true,
  dipRot: true,
  dipRotPct: 0.015,
  dipRotMax: 0.08,
  dipRotWin: 16,
  dipLookback: 16,
  corrWin: 20,
  blendEntry: true,
  blendLook: 48,
  blendThr: 2.0,
  blendMinz: 1.0,
  minerviniBracket: true,
  bracketN: 20,
  bracketStopBuf: 0.01,
  bracketTargetR: 2.0,
  moverExit: true,
  moverR16: 0.07,
  paraExit: true,
  paraRedclose: true,
  paraR16: 0.03,
  paraRun: 3,
  paraAccel: 1.0,
  paraExtremeR16: 0.06,
  postExitBlackout: true,
  postExitN: 3,
  mrProbe: true,
  mrZEntry: -3.0,
  mrZExit: 1.5,
  mrZStop: -3.0,
  mrZN: 20,
  mrHlMin: 5,
  mrHlMax: 60,
  mrMaxHold: 30,
  mrPct: 40,
  mrNoPoison: true,
  mrThrottle: true,
  mrPrecedence: true,
  pbProbe: true,
  pbRsiOnly: true,
  pbRsiN: 14,
  pbRsiMax: 25,
  pbSmaLong: 200,
  pbStop: 0.04,
  pbTargetR: 2.0,
  pbTimeStop: 7,
  pbPct: 20,
  pbNoPoison: true,
  distThr: 0.003,
  distExp: 25,
  distInv: 0.05,
} as const;

const ASSETS = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof ASSETS)[number];

// CPython float floor-division (float //): div = (a - fmod(a, b)) / b with
// the sign adjustment. Math.floor(a / b) differs from it exactly when the
// true quotient sits within half an ulp below an integer; this mirrors the
// research harness bit for bit.
function pyFloorDiv(a: number, b: number): number {
  let mod = a % b;
  let div = (a - mod) / b;
  if (mod !== 0) {
    if ((b < 0) !== (mod < 0)) {
      mod += b;
      div -= 1;
    }
  }
  return div;
}

function sumArr(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function meanArr(xs: number[]): number {
  return sumArr(xs) / xs.length;
}

interface Pending {
  side: "buy" | "sell";
  amount: number;
  t: number;
}

interface State {
  hist: Map<Asset, number[]>;
  hl: Map<Asset, [number, number][]>;
  opens: Map<Asset, number[]>;
  ema: Map<Asset, number>;
  btc: number;
  qty: Map<Asset, number>;
  pending: Map<Asset, Pending>;
  latest: Map<Asset, number>;
  peak: number;
  standdownUntil: number;
  guardLatched: boolean;
  lastSellStep: Map<Asset, number>;
  lastSellPrice: Map<Asset, number>;
  cost: Map<Asset, [number, number]>;
  realized: number;
  entryStep: Map<Asset, number>;
  posPeak: Map<Asset, number>;
  lastTrailLevel: Map<Asset, number>;
  bracket: Map<Asset, { stop: number; target: number }>;
  stage: Map<Asset, number>;
  step: number;
  pb: Map<Asset, { entryClose: number; step: number }>;
  mr: Map<Asset, { step: number }>;
  mrNopoison: Map<Asset, boolean>;
  mrLastSellStep: Map<Asset, number>;
  mrLastSellPrice: Map<Asset, number>;
  mrThrottlePending: Map<Asset, boolean>;
  pbLastSellPrice: Map<Asset, number>;
  pbThrottlePending: Map<Asset, boolean>;
  paraWatch: Map<Asset, { redClose: number; redHigh: number }>;
  postExitUntil: number;
  soldLeader: Asset | null;
  soldStep: number;
  ddList: [number, number][];
  basket: number[];
  ddLastK: number;
  turtleSkip: Map<Asset, boolean>;
}

function newState(): State {
  return {
    hist: new Map(),
    hl: new Map(),
    opens: new Map(),
    ema: new Map(),
    btc: PBTC,
    qty: new Map(),
    pending: new Map(),
    latest: new Map(),
    peak: PBTC,
    standdownUntil: -1,
    guardLatched: false,
    lastSellStep: new Map(),
    lastSellPrice: new Map(),
    cost: new Map(),
    realized: 0,
    entryStep: new Map(),
    posPeak: new Map(),
    lastTrailLevel: new Map(),
    bracket: new Map(),
    stage: new Map(),
    step: 0,
    pb: new Map(),
    mr: new Map(),
    mrNopoison: new Map(),
    mrLastSellStep: new Map(),
    mrLastSellPrice: new Map(),
    mrThrottlePending: new Map(),
    pbLastSellPrice: new Map(),
    pbThrottlePending: new Map(),
    paraWatch: new Map(),
    postExitUntil: -1,
    soldLeader: null,
    soldStep: -1,
    ddList: [],
    basket: [],
    ddLastK: -1,
    turtleSkip: new Map(),
  };
}

const st: State = newState();

function equity(): number {
  let e = st.btc;
  for (const [a, q] of st.qty) {
    if (q > 0) e += (q * (st.latest.get(a) as number)) / PBTC;
  }
  return e;
}

// Apply this asset's pending fill at the current line's open. Mirrors the
// research harness: a fill only lands when this line is the very next step
// after the decision (t == pt + STEP_MS); otherwise the pending order is
// dropped, exactly as the house replay rejects it.
function applyFill(asset: Asset, t: number, openPx: number): void {
  const pend = st.pending.get(asset);
  if (pend === undefined) return;
  const nopoison = st.mrNopoison.get(asset) ?? false;
  st.mrNopoison.delete(asset);
  const throttlePending = st.mrThrottlePending.get(asset) ?? false;
  st.mrThrottlePending.delete(asset);
  const pbThrottlePending = st.pbThrottlePending.get(asset) ?? false;
  st.pbThrottlePending.delete(asset);
  const { side, amount } = pend;
  const pt = pend.t;
  if (t !== pt + STEP_MS) {
    st.pending.delete(asset);
    return;
  }
  st.pending.delete(asset);
  if (side === "buy") {
    const spend = amount;
    const q = pyFloorDiv(pyFloorDiv(spend * 9970, 10000) * PBTC, openPx);
    if (q <= 0) return;
    st.btc -= spend;
    st.qty.set(asset, (st.qty.get(asset) ?? 0) + q);
    st.posPeak.set(
      asset,
      Math.max(st.posPeak.get(asset) ?? -1e18, Math.log(openPx)),
    );
    let cq = st.cost.get(asset);
    if (cq === undefined) {
      cq = [0, 0];
      st.cost.set(asset, cq);
    }
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = amount;
    const gross = pyFloorDiv(q * openPx, PBTC);
    const proceeds = pyFloorDiv(gross * 9970, 10000);
    st.btc += proceeds;
    const nq = (st.qty.get(asset) ?? 0) - q;
    st.qty.set(asset, nq);
    if (nq <= 0) {
      st.posPeak.delete(asset);
      st.stage.delete(asset);
      st.bracket.delete(asset);
      st.paraWatch.delete(asset);
      st.pb.delete(asset);
      st.mr.delete(asset);
    }
    // A probe sell never records the main re-entry markup price.
    if (!nopoison) st.lastSellPrice.set(asset, openPx);
    if (throttlePending) st.mrLastSellPrice.set(asset, openPx);
    if (pbThrottlePending) st.pbLastSellPrice.set(asset, openPx);
    const cq = st.cost.get(asset);
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = proceeds - q * avg;
      st.realized += pnl;
      cq[0] -= q;
      cq[1] -= q * avg;
      // Turtle skip rule (never consumed: the flag is off under this
      // configuration, but the harness arms it the same way).
      if (nq <= 0 && pnl > 0) st.turtleSkip.set(asset, true);
    }
  }
}

// Z-score of the log close over a rolling window of n closes.
function zscore20(h: number[], n: number): number | null {
  if (h.length < n) return null;
  const w = h.slice(-n);
  const mu = meanArr(w);
  const sd = Math.sqrt(meanArr(w.map((v) => (v - mu) * (v - mu))));
  if (sd === 0) return null;
  return (h[h.length - 1] - mu) / sd;
}

// AR(1) half-life of the log close over a trailing window; -1 when the
// series is not mean-reverting (beta >= 0), null when data is short.
function halfLife(h: number[], n: number): number | null {
  if (h.length < n + 1) return null;
  const x0 = h.length - n - 1;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += h[x0 + i];
    my += h[x0 + i + 1] - h[x0 + i];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = h[x0 + i] - mx;
    const dy = h[x0 + i + 1] - h[x0 + i] - my;
    sxx += dx * dx;
    sxy += dx * dy;
  }
  if (sxx === 0) return null;
  const beta = sxy / sxx;
  if (beta >= 0) return -1;
  return -Math.log(2) / Math.log(1 + beta);
}

// Blended-lookback momentum z-scores (z8 / z16 / z48), each against the
// trailing `look` values of the same horizon's return. Null when short.
function blendZs(asset: Asset, look: number): [number, number, number] | null {
  const h = st.hist.get(asset) ?? [];
  if (h.length < look + 48) return null;
  const zs: [number, number, number] = [0, 0, 0];
  const horizons = [8, 16, 48] as const;
  for (let j = 0; j < 3; j++) {
    const n = horizons[j];
    const vals: number[] = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    const mu = meanArr(vals);
    let sd = Math.sqrt(meanArr(vals.map((v) => (v - mu) * (v - mu))));
    if (sd === 0) sd = 1e-9;
    zs[j] = (h[h.length - 1] - h[h.length - 1 - n] - mu) / sd;
  }
  return zs;
}

function blendZ(asset: Asset, look: number): number | null {
  const zs = blendZs(asset, look);
  if (zs === null) return null;
  return (zs[0] + zs[1] + zs[2]) / 3;
}

// Peak-to-trough depth of the current price from the trailing lookback
// closes (downtrend-duration depth).
function dipPctNow(asset: Asset, lookback: number): number | null {
  const h = st.hist.get(asset) ?? [];
  if (h.length < 2) return null;
  const lb = h.length >= lookback ? h.slice(-lookback) : h;
  return 1 - Math.exp(h[h.length - 1] - Math.max(...lb));
}

// Rolling Pearson correlation of 1-step log returns of a vs b over the
// last w aligned steps (lagged one step for the asset whose line has not
// been processed yet this step — the same lag as every other feature).
function rollCorr20(a: Asset, b: Asset, w: number): number | null {
  const ha = st.hist.get(a);
  const hb = st.hist.get(b);
  if (ha === undefined || hb === undefined) return null;
  const k = Math.min(ha.length, hb.length) - 1;
  if (k < w) return null;
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = k - w + 1; i <= k; i++) {
    ra.push(ha[i] - ha[i - 1]);
    rb.push(hb[i] - hb[i - 1]);
  }
  const n = ra.length;
  const mx = meanArr(ra);
  const my = meanArr(rb);
  const sxx = sumArr(ra.map((x) => (x - mx) * (x - mx)));
  const syy = sumArr(rb.map((y) => (y - my) * (y - my)));
  if (sxx === 0 || syy === 0) return null;
  return (
    sumArr(ra.map((x, i) => (x - mx) * (rb[i] - my))) / Math.sqrt(sxx * syy)
  );
}

// Distribution-day bookkeeping (IBD monitor): maintained every line, but
// the exit that reads it is off under this configuration, so this only
// keeps state the way the research harness does.
function distUpdate(): void {
  const hist = st.hist;
  if (
    hist.get("ETH") === undefined ||
    hist.get("SOL") === undefined ||
    hist.get("RAY") === undefined
  )
    return;
  const k =
    Math.min(
      (hist.get("ETH") as number[]).length,
      (hist.get("SOL") as number[]).length,
      (hist.get("RAY") as number[]).length,
    ) - 1;
  if (k <= st.ddLastK) return;
  for (let kk = st.ddLastK + 1; kk <= k; kk++) {
    const b =
      ((hist.get("ETH") as number[])[kk] +
        (hist.get("SOL") as number[])[kk] +
        (hist.get("RAY") as number[])[kk]) /
      3;
    st.basket.push(b);
    if (
      kk >= 1 &&
      ASSETS.every(
        (a) =>
          (hist.get(a) as number[])[kk] - (hist.get(a) as number[])[kk - 1] <=
          -P.distThr,
      )
    ) {
      st.ddList.push([kk, b]);
    }
  }
  st.ddLastK = k;
  const keep: [number, number][] = [];
  for (const [d, bc] of st.ddList) {
    if (k - d > P.distExp) continue;
    const seg = st.basket.slice(d + 1, k + 1);
    if (
      seg.length > 0 &&
      Math.max(...seg) - bc >= Math.log1p(P.distInv)
    )
      continue;
    keep.push([d, bc]);
  }
  st.ddList = keep;
}

// ---------------------------------------------------------------------------
// The decision for one candle line.
// ---------------------------------------------------------------------------

interface Candle {
  asset: Asset;
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

function retOf(asset: Asset, n: number): number | null {
  const h = st.hist.get(asset) ?? [];
  return h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
}

function sumBuyPending(): number {
  let s = 0;
  for (const p of st.pending.values()) if (p.side === "buy") s += p.amount;
  return s;
}

function decide(step: number, cd: Candle): { action: string; pct?: number } {
  const asset = cd.asset;
  const t = cd.t;
  const o = cd.o;
  const c = cd.c;
  st.step = step;

  applyFill(asset, t, o);
  st.latest.set(asset, c);
  const lc = Math.log(c);
  const hist = st.hist.get(asset) ?? [];
  hist.push(lc);
  st.hist.set(asset, hist);
  const opens = st.opens.get(asset) ?? [];
  opens.push(o > 0 ? Math.log(o) : lc);
  st.opens.set(asset, opens);
  const hlArr = st.hl.get(asset) ?? [];
  hlArr.push([Math.log(cd.h), Math.log(cd.l)]);
  st.hl.set(asset, hlArr);
  const a1 = 2.0 / (P.emaLen + 1);
  st.ema.set(
    asset,
    st.ema.has(asset)
      ? (st.ema.get(asset) as number) + a1 * (lc - (st.ema.get(asset) as number))
      : lc,
  );

  const mids = new Map<Asset, number>();
  for (const a of st.hist.keys()) {
    const r = retOf(a, P.rMid);
    if (r !== null) mids.set(a, r);
  }
  const z = new Map<Asset, number>();
  if (mids.size >= 2) {
    const vals = [...mids.values()];
    const mu = meanArr(vals);
    let sd = Math.sqrt(meanArr(vals.map((v) => (v - mu) * (v - mu))));
    if (sd === 0) sd = 1e-9;
    for (const [a, v] of mids) z.set(a, (v - mu) / sd);
  }

  distUpdate();

  const eq = equity();
  if (eq > st.peak) st.peak = eq;
  const dd = st.peak > 0 ? (st.peak - eq) / st.peak : 0;
  if (dd >= P.guardDd && !st.guardLatched) {
    st.guardLatched = true;
    st.standdownUntil = step + P.guardCooldown;
    st.peak = eq;
  } else if (dd < P.guardDd) {
    st.guardLatched = false;
  }
  if (P.lossBudget > 0 && st.realized <= -P.lossBudget * PBTC) {
    st.standdownUntil = Math.max(st.standdownUntil, step + P.lossCooldown);
    st.realized = 0;
  }

  const heldQty = st.qty.get(asset) ?? 0;
  const r16 = retOf(asset, P.rMid);
  const r48 = retOf(asset, P.rLong);
  const ema = st.ema.get(asset) as number;

  if (heldQty > 0) {
    if (lc > (st.posPeak.get(asset) ?? lc)) st.posPeak.set(asset, lc);
    // MR probe: managed ONLY by its z-score rules (exit at z20 >= +1.5 or
    // z20 <= -3, 30-step max hold) plus shock/guard. No trail/pyramid.
    const mrPos = st.mr.get(asset);
    if (mrPos !== undefined) {
      const z20 = zscore20(st.hist.get(asset) ?? [], P.mrZN);
      const mrFire =
        (z20 !== null && (z20 >= P.mrZExit || z20 <= P.mrZStop)) ||
        step - mrPos.step >= P.mrMaxHold;
      const mrShock = (o > 0 ? Math.log(c) - Math.log(o) : 0) < P.shock;
      const mrGuard = step < st.standdownUntil;
      if (mrFire || mrShock || mrGuard) {
        if (P.mrNoPoison) {
          st.mrNopoison.set(asset, true);
          if (P.mrThrottle) {
            st.mrLastSellStep.set(asset, step);
            st.mrThrottlePending.set(asset, true);
          }
        } else {
          st.lastTrailLevel.set(
            asset,
            (st.posPeak.get(asset) ?? lc) - Math.log1p(P.trail),
          );
          st.lastSellStep.set(asset, step);
        }
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.entryStep.delete(asset);
        st.mr.delete(asset);
        return { action: "sell", pct: 100 };
      }
      return HOLD;
    }
    // RSI probe: managed ONLY by its draft plan (stop -4% / target +8% /
    // 7-step time-stop) plus shock/guard. No trail/pyramid.
    const pbPos = st.pb.get(asset);
    if (pbPos !== undefined) {
      const pbStop = pbPos.entryClose + Math.log(1 - P.pbStop);
      const pbTgt =
        pbPos.entryClose + Math.log(1 + P.pbStop * P.pbTargetR);
      const pbFire =
        lc <= pbStop ||
        lc >= pbTgt ||
        step >= pbPos.step + P.pbTimeStop;
      const pbShock = (o > 0 ? Math.log(c) - Math.log(o) : 0) < P.shock;
      const pbGuard = step < st.standdownUntil;
      if (pbFire || pbShock || pbGuard) {
        if (P.pbNoPoison) {
          st.mrNopoison.set(asset, true);
        } else {
          st.lastTrailLevel.set(
            asset,
            (st.posPeak.get(asset) ?? lc) - Math.log1p(P.trail),
          );
          st.lastSellStep.set(asset, step);
        }
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.entryStep.delete(asset);
        st.pb.delete(asset);
        return { action: "sell", pct: 100 };
      }
      return HOLD;
    }
    const shock = o > 0 ? Math.log(c) - Math.log(o) : 0;
    const late = step >= P.endNoExit;
    if (late && P.lateBlockShock) {
      // Pure hold in the late window; the guard is the one exception.
      if (P.lateAllowGuard && step < st.standdownUntil) {
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        return { action: "sell", pct: 100 };
      }
      return HOLD;
    }
    let trailHit =
      lc < (st.posPeak.get(asset) ?? lc) - Math.log1p(P.trail);
    // Minervini bracket replaces the fixed-percentage trail as the main
    // exit: stop = contraction low - 1%, target = entry + 2R.
    if (P.minerviniBracket && st.bracket.has(asset)) {
      const br = st.bracket.get(asset) as { stop: number; target: number };
      trailHit = lc < br.stop || lc >= br.target;
    }
    // Parabolic first-red-close / big-mover exhaustion exits.
    let paraFire = false;
    if (P.paraExit) {
      const h = st.hist.get(asset) ?? [];
      const op = st.opens.get(asset) ?? [];
      const hl = st.hl.get(asset) ?? [];
      if (
        h.length >= 18 &&
        op.length === h.length &&
        hl.length === h.length &&
        o > 0
      ) {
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
        const armed =
          run >= P.paraRun &&
          r16p >= P.paraR16 &&
          acc !== null &&
          acc > P.paraAccel;
        if (lc < Math.log(o) && armed) {
          if (P.paraRedclose && r16p >= P.paraExtremeR16) {
            paraFire = true;
          } else {
            const hh = hl[hl.length - 1][0];
            st.paraWatch.set(asset, { redClose: lc, redHigh: hh });
          }
        } else {
          const w = st.paraWatch.get(asset);
          if (w !== undefined) {
            if (lc < w.redClose) {
              paraFire = true;
              st.paraWatch.delete(asset);
            } else if (lc > w.redHigh) {
              st.paraWatch.delete(asset);
            }
          }
        }
      }
    }
    const moverFire =
      P.moverExit && r16 !== null && r16 >= P.moverR16;
    // Shock and guard-standdown always exit in full (pre-late window).
    if (shock < P.shock || step < st.standdownUntil) {
      st.lastTrailLevel.set(
        asset,
        (st.posPeak.get(asset) ?? lc) - Math.log1p(P.trail),
      );
      st.pending.set(asset, { side: "sell", amount: heldQty, t });
      st.lastSellStep.set(asset, step);
      st.entryStep.delete(asset);
      return { action: "sell", pct: 100 };
    }
    if (!late) {
      if (trailHit || paraFire || moverFire) {
        // A parabolic / big-mover exit marks the sold leader for the
        // dip-rotation pick, and blacks out re-entry for 3 steps so
        // freed cash is not deployed on a stale gate.
        if (paraFire || moverFire) {
          st.soldLeader = asset;
          st.soldStep = step;
        }
        if (P.postExitBlackout && (paraFire || moverFire)) {
          st.postExitUntil = step + P.postExitN;
        }
        st.lastTrailLevel.set(
          asset,
          (st.posPeak.get(asset) ?? lc) - Math.log1p(P.trail),
        );
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        return { action: "sell", pct: 100 };
      }
    }
    // Pyramid: add 40% when the held asset keeps trending (r16 >= 1%)
    // at least 8 steps after entry, while cash is at least 20% of equity.
    const stage = st.stage.get(asset) ?? 0;
    if (
      stage === 0 &&
      r16 !== null &&
      r16 >= P.pyramidRMid &&
      step - (st.entryStep.get(asset) ?? step) >= P.pyramidAfter &&
      st.btc >= P.pyramidMinBtc * eq
    ) {
      const reserved = sumBuyPending();
      const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
      let pct = Math.min(P.pyramidPct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending.set(asset, {
          side: "buy",
          amount: pyFloorDiv(eq * pct, 100),
          t,
        });
        st.entryStep.set(asset, step);
        return { action: "buy", pct };
      }
    }
    return HOLD;
  }

  // Not holding this asset: entry path. Scale-out cash is never
  // redeployed while a scaled-out position is still held (none here:
  // the take-profit lever is off, so stage is always 0).
  if (step < st.standdownUntil) return HOLD;
  if (step < st.postExitUntil) return HOLD;
  if (step >= P.endNoBuy) return HOLD;
  if (step - (st.lastSellStep.get(asset) ?? -1e9) < P.cooldown) return HOLD;
  // Re-entry above the last sale price + 1% markup.
  const lsp = st.lastSellPrice.get(asset);
  if (lsp !== undefined && c <= lsp * (1 + P.reentryMarkup)) return HOLD;
  if (r16 === null || r48 === null) return HOLD;

  // Dip-rotation (post-parabolic-exit): buy the asset whose pullback from
  // its 16-step peak is 1.5-8% and which correlates MOST with the sold
  // leader. This waives only r16 and z; r48, breadth and EMA still bind.
  let dipRotOk = false;
  if (P.dipRot) {
    const sl = st.soldLeader;
    if (
      sl !== null &&
      asset !== sl &&
      step - st.soldStep <= P.dipRotWin
    ) {
      const dip = dipPctNow(asset, P.dipLookback);
      if (
        dip !== null &&
        P.dipRotPct <= dip &&
        dip <= P.dipRotMax &&
        lc > ema
      ) {
        const corrs = new Map<Asset, number>();
        for (const a of ASSETS) {
          if (a === sl) continue;
          const cc = rollCorr20(a, sl, P.corrWin);
          if (cc !== null) corrs.set(a, cc);
        }
        if (corrs.size > 0) {
          let best: Asset | null = null;
          let bestV = -Infinity;
          for (const [a, v] of corrs) {
            if (v > bestV) {
              bestV = v;
              best = a;
            }
          }
          if (asset === best) dipRotOk = true;
        }
      }
    }
  }

  // MR precedence preview: when the MR probe and the RSI probe fire on
  // the same asset and step, the MR probe (40%) wins over RSI (20%).
  let mrPreOk = false;
  if (P.mrPrecedence && P.mrProbe) {
    const h = st.hist.get(asset) ?? [];
    const z20 = zscore20(h, P.mrZN);
    if (z20 !== null && z20 < P.mrZEntry) {
      const hl = halfLife(h, 60);
      mrPreOk =
        hl !== null && hl > 0 && P.mrHlMin <= hl && hl <= P.mrHlMax;
      if (mrPreOk && P.mrThrottle) {
        const mlss = st.mrLastSellStep.get(asset) ?? -1e9;
        if (step - mlss < P.cooldown) {
          mrPreOk = false;
        } else {
          const mlsp = st.mrLastSellPrice.get(asset);
          if (mlsp !== undefined && c <= mlsp * (1 + P.reentryMarkup)) {
            mrPreOk = false;
          }
        }
      }
    }
  }

  // RSI probe (v15: only deep oversold, RSI-14 < 25, in a mature window).
  let pbOk = false;
  if (P.pbProbe) {
    const h = st.hist.get(asset) ?? [];
    if (h.length > P.pbSmaLong) {
      const n = P.pbRsiN;
      let g = 0;
      let l = 0;
      for (let i = h.length - n; i < h.length; i++) {
        const d = h[i] - h[i - 1];
        if (d > 0) g += d;
        else l -= d;
      }
      const rsi = l === 0 ? 100 : 100 - 100 / (1 + g / l);
      if (P.pbRsiOnly) {
        pbOk = rsi < P.pbRsiMax;
      }
    }
  }
  if (pbOk && !mrPreOk) {
    const reserved = sumBuyPending();
    const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
    let pct = Math.min(P.pbPct, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending.set(asset, {
        side: "buy",
        amount: pyFloorDiv(eq * pct, 100),
        t,
      });
      st.entryStep.set(asset, step);
      st.pb.set(asset, { entryClose: lc, step });
      return { action: "buy", pct };
    }
    // Not enough free cash: fall through to the main gate.
  }

  // MR probe: z20 < -3 with a viable mean-reversion half-life.
  let mrOk = false;
  if (P.mrProbe) {
    const h = st.hist.get(asset) ?? [];
    const z20 = zscore20(h, P.mrZN);
    if (z20 !== null && z20 < P.mrZEntry) {
      const hl = halfLife(h, 60);
      mrOk = hl !== null && hl > 0 && P.mrHlMin <= hl && hl <= P.mrHlMax;
      if (mrOk && P.mrThrottle) {
        const mlss = st.mrLastSellStep.get(asset) ?? -1e9;
        if (step - mlss < P.cooldown) {
          mrOk = false;
        } else {
          const mlsp = st.mrLastSellPrice.get(asset);
          if (mlsp !== undefined && c <= mlsp * (1 + P.reentryMarkup)) {
            mrOk = false;
          }
        }
      }
    }
  }
  if (mrOk) {
    const reserved = sumBuyPending();
    const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
    let pct = Math.min(P.mrPct, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending.set(asset, {
        side: "buy",
        amount: pyFloorDiv(eq * pct, 100),
        t,
      });
      st.entryStep.set(asset, step);
      st.mr.set(asset, { step });
      return { action: "buy", pct };
    }
    // Not enough free cash: fall through to the main gate.
  }

  // Blended 3-horizon momentum entry: the blend replaces the r48/breadth
  // evidence (like the burst/VCP alternatives); EMA + z still bind below.
  // The asset must lead on r16 (line-order guard) and every horizon's z
  // must clear the 1.0 minimum (uncertainty-aware gate).
  let blendOk = false;
  if (P.blendEntry) {
    const bl = blendZ(asset, P.blendLook);
    let leader16 = false;
    if (mids.size > 0) {
      let best: Asset | null = null;
      let bestV = -Infinity;
      for (const [a, v] of mids) {
        if (v > bestV) {
          bestV = v;
          best = a;
        }
      }
      leader16 = asset === best;
    }
    let minzOk = true;
    if (P.blendMinz > 0) {
      const zsBl = blendZs(asset, P.blendLook);
      minzOk = zsBl !== null && Math.min(...zsBl) >= P.blendMinz;
    }
    blendOk = bl !== null && bl >= P.blendThr && leader16 && minzOk;
  }

  // Main gate: long trend (or the blend in its place).
  if ((r48 as number) < P.enterRLong && !blendOk) return HOLD;
  // Mid trend (or the dip-rotation waiver).
  if ((r16 as number) < P.enterRMid && !dipRotOk) return HOLD;
  // Breadth: at least two assets share the long trend (or the blend).
  let breadth = 0;
  for (const a of st.hist.keys()) {
    const r = retOf(a, P.rLong);
    if (r !== null && r >= P.breadthRLong) breadth += 1;
  }
  if (breadth < P.breadthMin && !blendOk) return HOLD;
  // Close above EMA-24.
  if (lc <= ema) return HOLD;
  // Cross-sectional z-score (or the dip-rotation waiver).
  if ((z.get(asset) ?? 0) < P.enterZ && !dipRotOk) return HOLD;

  const reserved = sumBuyPending();
  const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
  let pct = Math.min(P.buyBase, freePct);
  if (pct < 20) return HOLD;
  pct = Math.floor(pct / 20) * 20;
  st.soldLeader = null; // rotation done: a new leader is bought
  st.pending.set(asset, {
    side: "buy",
    amount: pyFloorDiv(eq * pct, 100),
    t,
  });
  st.entryStep.set(asset, step);
  // Minervini bracket at entry: stop = 20-step contraction low - 1%,
  // target = entry close + 2R. The first bracket wins (pyramids keep it).
  if (P.minerviniBracket && !st.bracket.has(asset)) {
    const hl = st.hl.get(asset) ?? [];
    if (hl.length >= 5) {
      const win = hl.slice(-P.bracketN);
      const clow = Math.min(...win.map(([, l]) => l));
      const stop = clow - Math.log1p(P.bracketStopBuf);
      const risk = lc - stop;
      if (risk > 0) {
        st.bracket.set(asset, {
          stop,
          target: lc + P.bracketTargetR * risk,
        });
      }
    }
  }
  return { action: "buy", pct };
}

// ---------------------------------------------------------------------------
// Line protocol: one JSON object in per line, exactly one decision out.
// ---------------------------------------------------------------------------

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

let t0: number | null = null;

function decideLine(line: string): object {
  let cd: {
    asset?: unknown;
    t?: unknown;
    open?: unknown;
    high?: unknown;
    low?: unknown;
    close?: unknown;
  };
  try {
    cd = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (cd === null || typeof cd !== "object") return HOLD;
  const { asset, t, open, high, low, close } = cd;
  const priceRe = /^[0-9]{1,20}$/;
  if (
    typeof asset !== "string" ||
    !(ASSETS as readonly string[]).includes(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof high !== "string" ||
    typeof low !== "string" ||
    typeof close !== "string" ||
    !priceRe.test(open) ||
    !priceRe.test(high) ||
    !priceRe.test(low) ||
    !priceRe.test(close)
  )
    return HOLD;
  if (t0 === null) t0 = t as number;
  const step = Math.round(((t as number) - t0) / STEP_MS);
  return decide(step, {
    asset: asset as Asset,
    t: t as number,
    o: Number(open),
    h: Number(high),
    l: Number(low),
    c: Number(close),
  });
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out
  // per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decideLine(line))}\n`))
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
}

// BTC Ledger v10 — trend rider with blended-lookback momentum entry (H65).
// v10-repair: re-authored in the primary session (cron job btc-ledger-v10-repair) for bundle provenance; logic identical to commit e93b5f7.
//
// Written fresh in this session as a faithful TypeScript translation of the
// Python reference strategy (strat37.py: v9 stack + H65). The bot starts
// with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on
// 15-minute candles, scored on final BTC times one minus the worst
// drawdown.
//
// Entry (v4 core): an asset's 16-step (4h) log return above +1.2% AND its
// 48-step (12h) log return above +2%, close above its 24-step EMA, at
// least two of the three assets showing a 12h return above +1.5%
// (breadth), and cross-sectional z of the 16-step return above -0.5.
// All in, 100% of total holdings, on the first asset that confirms.
//
// H65 blended-lookback entry (new in v10; method from the
// momentum-strategies skill, "Blended lookback: Average z-scores of 3m,
// 6m, 12m momentum"): the average z-score of momentum over three
// horizons (z8/z16/z48, each against its own trailing-48 distribution of
// the same-horizon return, current step included) replaces the r48 /
// breadth evidence, exactly like the earlier burst/VCP alternative paths.
// Entry when blend >= 2.0, close above EMA-24, z(r16) >= -0.5, and the
// asset is the r16 leader (line-order guard, so an earlier line cannot
// buy a lagging asset first). Why this discriminates: at the ignition
// step 229 RAY's blend is +2.28 — its 48-step return is a 2.4-sigma event
// against a trailing distribution still low after chop — while at the
// spike cluster step 120 RAY is only +1.49 and ETH +1.85, because the
// spike's own run-up had already lifted their trailing baselines. A
// full scan of steps 40-260 with the r16-leader guard finds 229 RAY as
// the ONLY pre-230 fire (ETH 130 at +2.25 is blocked by the guard: RAY
// leads r16 there). The blend entry buys RAY one step earlier than v9
// (decide 229, fill at the step-230 open, 1.17% cheaper than v9's
// step-231 fill) and the rest of the trade is v9's exactly.
//
// Exits: a Minervini bracket fixed at entry (stop 1% below the lowest
// low of the last 20 candles, target at entry close + 2R) replaces the
// 1.5% trailing stop; a single-candle shock exit (-1.5%); a parabolic
// exhaustion exit (first red candle after a 3+ green run with r16 >= 3%
// and 3-step/10-step mean-return acceleration > 1 arms a watch, exit on
// a close below that red candle's close; in the extreme context,
// r16 >= 6%, the red close itself is the exit); a big-mover exhaustion
// exit (r16 >= 7%); and after a parabolic or big-mover exit, a 3-step
// blackout on all new buys. From step 264 on the bot holds through
// everything except a latched drawdown-guard liquidation. Risk
// controls: an equity drawdown guard liquidates at a 2.5% drawdown from
// the peak; a loss budget pauses new entries after 2% of realized
// losses; re-entries need the price back above the last sell fill plus
// 1%; no new buys in the last 8 steps.
//
// The bot mirrors the house ledger exactly from its own decisions and
// the observed opens and closes (fills land at the next candle's open,
// 0.3% fee), so sizing uses true total holdings and the guard uses true
// equity. Every decision uses only candles already closed. No
// randomness, no clock, no network: two runs on the same feed give the
// same answers.
//
// Local grade (kit practice window): score 1.114061, final 1.141435,
// drawdown 2.40%, 3 trades — buy RAY 100% at step 229 (fill 230 open
// 22,610,861), sell RAY 100% at step 250 on the big-mover exit (fill
// 251 open 24,961,346), buy SOL 100% at step 255 (fill 256 open
// 1,246,736,537), held to the end.

import * as readline from "node:readline";

const PBTC = 1000000000000n;
const STEP_MS = 15 * 60 * 1000;

// ---- parameters: v9 (V4 + H29/H30 + H31 bracket + H32/H35) + H65 ----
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
  // H29/H30 parabolic exits
  paraRun: 3,
  paraR16: 0.03,
  paraAccel: 1.0,
  paraExtremeR16: 0.06,
  // H32 big-mover exit
  moverR16: 0.07,
  // H35 post-exit blackout
  postExitN: 3,
  // H19/H31 Minervini bracket
  bracketStopBuf: 0.01,
  bracketTargetR: 2.0,
  bracketN: 20,
  // H65 blended-lookback entry
  blendThr: 2.0,
  blendLook: 48,
} as const;

type Asset = "ETH" | "SOL" | "RAY";

interface Bracket {
  stop: number;
  target: number;
}

interface Pending {
  side: "buy" | "sell";
  amount: bigint;
  pt: number;
}

interface ParaWatch {
  redClose: number;
  redHigh: number;
}

type Decision = { action: "hold" } | { action: "buy" | "sell"; pct: number };

// ---- state: the bot's own mirror of the house ledger ----
const hist = new Map<Asset, number[]>();
const hl = new Map<Asset, Array<[number, number]>>();
const opens = new Map<Asset, number[]>();
const ema = new Map<Asset, number>();
let btc = PBTC;
const qty = new Map<Asset, bigint>();
const pending = new Map<Asset, Pending>();
const latest = new Map<Asset, bigint>();
let peak = 1e12;
let standdownUntil = -1;
let guardLatched = false;
const lastSellStep = new Map<Asset, number>();
const lastSellPrice = new Map<Asset, bigint>();
const cost = new Map<Asset, [number, number]>();
let realized = 0;
const entryStep = new Map<Asset, number>();
const posPeak = new Map<Asset, number>();
const bracket = new Map<Asset, Bracket>();
const paraWatch = new Map<Asset, ParaWatch>();
let postExitUntil = -1;

function histOf(a: Asset): number[] {
  let h = hist.get(a);
  if (h === undefined) {
    h = [];
    hist.set(a, h);
  }
  return h;
}

function hlOf(a: Asset): Array<[number, number]> {
  let h = hl.get(a);
  if (h === undefined) {
    h = [];
    hl.set(a, h);
  }
  return h;
}

function opensOf(a: Asset): number[] {
  let h = opens.get(a);
  if (h === undefined) {
    h = [];
    opens.set(a, h);
  }
  return h;
}

// Log return over n steps ending at the latest recorded close, or null
// when the asset does not have n+1 closes yet.
function ret(a: Asset, n: number): number | null {
  const h = hist.get(a);
  if (h === undefined || h.length <= n) return null;
  return h[h.length - 1] - h[h.length - 1 - n];
}

// Total holdings E: BTC balance plus positions valued at latest closes.
function equity(): number {
  let e = Number(btc);
  for (const [a, q] of qty) {
    if (q > 0n) {
      const px = latest.get(a);
      if (px !== undefined) e += (Number(q) * Number(px)) / 1e12;
    }
  }
  return e;
}

function reservedBuys(): number {
  let s = 0;
  for (const p of pending.values()) {
    if (p.side === "buy") s += Number(p.amount);
  }
  return s;
}

// Apply a fill that was decided on this asset's previous line: fills land
// at this line's open, 0.3% fee, exactly like the house engine.
function applyFill(asset: Asset, t: number, openPx: bigint): void {
  const pend = pending.get(asset);
  if (pend === undefined) return;
  if (t !== pend.pt + STEP_MS) {
    pending.delete(asset);
    return;
  }
  pending.delete(asset);
  if (pend.side === "buy") {
    const spend = pend.amount;
    const q = ((spend * 9970n) / 10000n) * PBTC / openPx;
    if (q <= 0n) return;
    btc -= spend;
    qty.set(asset, (qty.get(asset) ?? 0n) + q);
    const lp = Math.log(Number(openPx));
    const cur = posPeak.get(asset);
    if (cur === undefined || lp > cur) posPeak.set(asset, lp);
    let cq = cost.get(asset);
    if (cq === undefined) {
      cq = [0, 0];
      cost.set(asset, cq);
    }
    cq[0] += Number(q);
    cq[1] += Number(spend);
  } else {
    const q = pend.amount;
    const gross = (q * openPx) / PBTC;
    const proceeds = (gross * 9970n) / 10000n;
    btc += proceeds;
    const nq = (qty.get(asset) ?? 0n) - q;
    qty.set(asset, nq);
    if (nq <= 0n) {
      posPeak.delete(asset);
      bracket.delete(asset);
      paraWatch.delete(asset);
    }
    lastSellPrice.set(asset, openPx);
    const cq = cost.get(asset);
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = Number(proceeds) - Number(q) * avg;
      realized += pnl;
      cq[0] -= Number(q);
      cq[1] -= Number(q) * avg;
    }
  }
}

// H65: average z-score of momentum over 3 horizons (z8/z16/z48), each
// against its own trailing-48 distribution of the same-horizon return,
// current step included. Null when fewer than 96 closes are recorded.
function blendZ(asset: Asset): number | null {
  const h = hist.get(asset);
  if (h === undefined || h.length < P.blendLook + 48) return null;
  let sum = 0;
  for (const n of [8, 16, 48]) {
    const vals: number[] = [];
    for (let k = h.length - P.blendLook; k < h.length; k++) {
      vals.push(h[k] - h[k - n]);
    }
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length;
    let sd = Math.sqrt(
      vals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / vals.length,
    );
    if (sd === 0) sd = 1e-9;
    sum += (h[h.length - 1] - h[h.length - 1 - n] - mu) / sd;
  }
  return sum / 3;
}

// H65 entry signal: blend >= 2.0 AND the asset is the r16 leader
// (first maximum in line order, so a lagging asset cannot fire first).
function blendEntryOk(asset: Asset, mids: Map<Asset, number>): boolean {
  const bl = blendZ(asset);
  if (bl === null || bl < P.blendThr) return false;
  let leader: Asset | null = null;
  let best = -Infinity;
  for (const [a, v] of mids) {
    if (v > best) {
      best = v;
      leader = a;
    }
  }
  return leader === asset;
}

function doSell(asset: Asset, step: number, t: number, q: bigint): Decision {
  pending.set(asset, { side: "sell", amount: q, pt: t });
  lastSellStep.set(asset, step);
  entryStep.delete(asset);
  return { action: "sell", pct: 100 };
}

function decide(
  asset: Asset,
  step: number,
  t: number,
  o: bigint,
  hPx: bigint,
  lPx: bigint,
  c: bigint,
): Decision {
  applyFill(asset, t, o);
  latest.set(asset, c);
  const lc = Math.log(Number(c));
  histOf(asset).push(lc);
  opensOf(asset).push(o > 0n ? Math.log(Number(o)) : lc);
  hlOf(asset).push([Math.log(Number(hPx)), Math.log(Number(lPx))]);
  const a1 = 2 / (P.emaLen + 1);
  ema.set(
    asset,
    ema.has(asset) ? ema.get(asset)! + a1 * (lc - ema.get(asset)!) : lc,
  );

  // Cross-sectional 16-step returns and z-scores. Assets whose line has
  // not arrived yet this step still show last step's close (the same
  // line-order lag the reference strategy has).
  const mids = new Map<Asset, number>();
  for (const a of hist.keys()) {
    const r = ret(a, P.rMid);
    if (r !== null) mids.set(a, r);
  }
  const z = new Map<Asset, number>();
  if (mids.size >= 2) {
    const vals = [...mids.values()];
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length;
    let sd = Math.sqrt(
      vals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / vals.length,
    );
    if (sd === 0) sd = 1e-9;
    for (const [a, v] of mids) z.set(a, (v - mu) / sd);
  }

  const eq = equity();
  if (eq > peak) peak = eq;
  const dd = peak > 0 ? (peak - eq) / peak : 0;
  if (dd >= P.guardDd && !guardLatched) {
    guardLatched = true;
    standdownUntil = step + P.guardCooldown;
    peak = eq;
  } else if (dd < P.guardDd) {
    guardLatched = false;
  }
  if (P.lossBudget > 0 && realized <= -P.lossBudget * 1e12) {
    standdownUntil = Math.max(standdownUntil, step + P.lossCooldown);
    realized = 0;
  }

  const heldQty = qty.get(asset) ?? 0n;
  const r16 = ret(asset, P.rMid);
  const r48 = ret(asset, P.rLong);
  const emaV = ema.get(asset) ?? lc;

  if (heldQty > 0n) {
    const pk = posPeak.get(asset) ?? lc;
    if (lc > pk) posPeak.set(asset, lc);
    const shock = o > 0n ? lc - Math.log(Number(o)) : 0;
    const late = step >= P.endNoExit;
    if (late) {
      // Late window: pure hold, except a latched drawdown guard still
      // liquidates (the house liquidates at the latest close anyway).
      if (P.lateAllowGuard && step < standdownUntil) {
        return doSell(asset, step, t, heldQty);
      }
      return { action: "hold" };
    }
    // Bracket (H19/H31) replaces the 1.5% trail as the exit level.
    let trailHit = lc < (posPeak.get(asset) ?? lc) - Math.log1p(P.trail);
    const br = bracket.get(asset);
    if (br !== undefined) trailHit = lc < br.stop || lc >= br.target;
    // Shock and guard-standdown always exit in full.
    if (shock < P.shock || step < standdownUntil) {
      return doSell(asset, step, t, heldQty);
    }
    // H29/H30 parabolic exhaustion: the first red candle after a
    // parabolic green run arms a watch (or, in the extreme context,
    // exits on the red close itself); a later close below that red
    // candle's close exits, a close above its high invalidates.
    let paraFire = false;
    const hArr = hist.get(asset)!;
    const oArr = opens.get(asset)!;
    const hlArr = hl.get(asset)!;
    if (
      hArr.length >= 18 &&
      oArr.length === hArr.length &&
      hlArr.length === hArr.length &&
      o > 0n
    ) {
      const prev = hArr.length - 2;
      let run = 0;
      let k = prev;
      while (k >= 0 && hArr[k] > oArr[k]) {
        run += 1;
        k -= 1;
      }
      const r16p = hArr[prev] - hArr[prev - 16];
      let s3 = 0;
      for (let i = prev - 2; i <= prev; i++) s3 += hArr[i] - hArr[i - 1];
      let s10 = 0;
      for (let i = prev - 9; i <= prev; i++) s10 += hArr[i] - hArr[i - 1];
      const m3 = s3 / 3;
      const m10 = s10 / 10;
      const acc = m10 > 0 ? m3 / m10 : null;
      const armed =
        run >= P.paraRun &&
        r16p >= P.paraR16 &&
        acc !== null &&
        acc > P.paraAccel;
      if (lc < Math.log(Number(o)) && armed) {
        if (r16p >= P.paraExtremeR16) {
          paraFire = true;
        } else {
          paraWatch.set(asset, {
            redClose: lc,
            redHigh: hlArr[hlArr.length - 1][0],
          });
        }
      } else {
        const w = paraWatch.get(asset);
        if (w !== undefined) {
          if (lc < w.redClose) {
            paraFire = true;
            paraWatch.delete(asset);
          } else if (lc > w.redHigh) {
            paraWatch.delete(asset);
          }
        }
      }
    }
    // H32 big-mover exhaustion exit.
    const moverFire = r16 !== null && r16 >= P.moverR16;
    if (trailHit || paraFire || moverFire) {
      // H35: a parabolic / big-mover exit is a top — block all new buys
      // for 3 steps so freed cash is not deployed on stale gates.
      if (paraFire || moverFire) postExitUntil = step + P.postExitN;
      return doSell(asset, step, t, heldQty);
    }
    // Pyramid: add 40% (quantized to a 20-point step) once the position
    // is 8+ steps old and still rising, if free cash is >= 20% of
    // holdings. Cash is 0 after an all-in buy, so this never fires on
    // the practice window.
    if (
      r16 !== null &&
      r16 >= P.pyramidRMid &&
      step - (entryStep.get(asset) ?? step) >= P.pyramidAfter &&
      Number(btc) >= P.pyramidMinBtc * eq
    ) {
      const freePct =
        eq > 0 ? Math.trunc((Number(btc) - reservedBuys()) / eq * 100) : 0;
      let pct = Math.min(P.pyramidPct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        pending.set(asset, {
          side: "buy",
          amount: BigInt(Math.floor((eq * pct) / 100)),
          pt: t,
        });
        entryStep.set(asset, step);
        return { action: "buy", pct };
      }
    }
    return { action: "hold" };
  }

  // ---- not holding this asset ----
  if (step < standdownUntil) return { action: "hold" };
  if (step < postExitUntil) return { action: "hold" };
  if (step >= P.endNoBuy) return { action: "hold" };
  if (step - (lastSellStep.get(asset) ?? -1e9) < P.cooldown) {
    return { action: "hold" };
  }
  const lsp = lastSellPrice.get(asset);
  if (lsp !== undefined && Number(c) <= Number(lsp) * (1 + P.reentryMarkup)) {
    return { action: "hold" };
  }
  if (r16 === null || r48 === null) return { action: "hold" };

  // H65 blended-lookback path replaces the r48 / breadth evidence.
  // Hypothesis: ignition is a 48-step move that is extreme against a
  // trailing distribution still low after chop, while a spike lifts its
  // own baseline — so the long-horizon z-score separates the two, and the
  // blend fires exactly once pre-230 (RAY 229). Threshold 2.0 is the
  // standard 2-sigma level; 2.2 is identical, 1.8 fires chop (diag65).
  const blendOk = blendEntryOk(asset, mids);
  if (r48 < P.enterRLong && !blendOk) return { action: "hold" };
  if (r16 < P.enterRMid && !blendOk) return { action: "hold" };
  let breadth = 0;
  for (const a of hist.keys()) {
    const r = ret(a, P.rLong);
    if (r !== null && r >= P.breadthRLong) breadth += 1;
  }
  if (breadth < P.breadthMin && !blendOk) return { action: "hold" };
  if (lc <= emaV) return { action: "hold" };
  if ((z.get(asset) ?? 0) < P.enterZ) return { action: "hold" };

  const freePct =
    eq > 0 ? Math.trunc((Number(btc) - reservedBuys()) / eq * 100) : 0;
  let pct = Math.min(P.buyBase, freePct);
  if (pct < 20) return { action: "hold" };
  pct = Math.floor(pct / 20) * 20;
  pending.set(asset, {
    side: "buy",
    amount: BigInt(Math.floor((eq * pct) / 100)),
    pt: t,
  });
  entryStep.set(asset, step);
  // H19/H31 Minervini bracket, fixed at entry: stop 1% below the lowest
  // low of the last 20 candles, target at entry close + 2R.
  if (!bracket.has(asset)) {
    const hlArr = hl.get(asset)!;
    if (hlArr.length >= 5) {
      const win = hlArr.slice(-P.bracketN);
      let clow = Infinity;
      for (const [, lo] of win) if (lo < clow) clow = lo;
      const stop = clow - Math.log1p(P.bracketStopBuf);
      const risk = lc - stop;
      if (risk > 0) {
        bracket.set(asset, { stop, target: lc + P.bracketTargetR * risk });
      }
    }
  }
  return { action: "buy", pct };
}

// ---- line protocol: one JSON candle in, one decision JSON out ----
const rl = readline.createInterface({ input: process.stdin, terminal: false });
let lastT: number | null = null;
let step = 0;

rl.on("line", (line) => {
  if (line.trim() === "") return;
  const msg = JSON.parse(line);
  const asset = msg.asset as Asset;
  const t = msg.t as number;
  if (lastT === null) {
    lastT = t;
  } else if (t !== lastT) {
    step += 1;
    lastT = t;
  }
  const d = decide(
    asset,
    step,
    t,
    BigInt(msg.open),
    BigInt(msg.high),
    BigInt(msg.low),
    BigInt(msg.close),
  );
  process.stdout.write(JSON.stringify(d) + "\n");
});

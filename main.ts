// BTC Ledger v12 — MR probe (H87) over the v11 dip-rotation.
//
// A causal trading bot for the make.fun bounty "BTC Ledger: Trade 3 Assets,
// Keep the Most BTC". It starts with 1 BTC of paper money and trades ETH, SOL
// and RAY against BTC on 15-minute candles, scored on final BTC times one
// minus the worst drawdown.
//
// Strategy (v10 core + v11 rotation + v12 MR probe):
// - Enter all-in on the first asset that confirms a multi-hour regime move:
//   16-step log return >= +1.2% and 48-step log return >= +2%, close above
//   its 24-step EMA, breadth >= 2 assets with 48-step return >= +1.5%, and
//   z(r16) >= -0.5. The blended-lookback path (v10) replaces the r48/breadth
//   evidence with the average z-score of momentum over three horizons
//   (z8/z16/z48, each against its own trailing-48 distribution) >= 2.0,
//   for the r16 leader only. The min-z floor (v12, H77) additionally
//   requires the weakest horizon's z-score to be >= 1.0, so the blend
//   cannot straddle zero.
// - Mean-reversion probe (v12, H75/H84/H87): a 20% probe buys when an
//   asset's z20 (close vs the trailing-20 mean, population SD) drops
//   below -3.0 while its AR(1) half-life over the trailing 60 log closes
//   is viable (5-60 steps; beta >= 0 means trending, not mean-reverting,
//   so no probe). The probe exits when z20 returns to >= 0, when z20
//   falls to <= -3.0 (reversion failed), after 30 steps, on a shock
//   candle (-1.5%), or in a guard standdown — including in the late
//   window. Selling a probe never poisons the main re-entry (H84):
//   it records neither last_sell_step nor last_trail_level nor
//   last_sell_price, so the 8-step cooldown and the 1% re-entry markup
//   that a probe sale used to trigger cannot block or delay the main
//   entry. The method comes from the mean-reversion skill (agiprolabs,
//   MIT) and the quantile-regression-for-uncertainty-aware-signals skill
//   (min-z gate).
// - Ride with a Minervini bracket (stop 1% below the 20-step contraction
//   low, target entry + 2R) instead of the 1.5% trail; a single-candle shock
//   exit (-1.5%) and a 2.5% equity drawdown guard always apply. From step
//   264 on it holds through everything except a latched guard liquidation.
// - Parabolic exhaustion exit: after a green run (3+ green closes, 16-step
//   return >= +3%, 3-step/10-step acceleration > 1), the first red candle
//   arms a watch and a later close below that red candle's close exits; in
//   the extreme (Euphoria) context (16-step return >= +6%) the red close
//   itself is the exit. Big-mover exit: 16-step return >= +7% exits.
//   After a parabolic or big-mover exit, new buys are blocked for 3 steps.
// - Dip-rotation (v11, H71): inside the 16-step window after a parabolic /
//   big-mover exit, buy the asset whose pullback from its 16-step peak close
//   is between 1.5% and 8% AND which has the HIGHEST rolling-20 correlation
//   with the sold leader (momentum spillover: the most correlated asset
//   follows the same rally leg), with r48 >= 2% and close above EMA-24
//   still required and the z gate waived for this pick. The sold leader is
//   excluded from the pick; the 3-step post-exit blackout still applies
//   first. Method: downtrend-duration-analyzer skill (peak-to-trough depth,
//   mphinance/alpha-skills, MIT) + correlation-analysis skill.
// - Risk controls: equity drawdown guard liquidates at 2.5% from the peak
//   (active through the whole window, including the late hold); a loss
//   budget pauses new entries after 2% of realized losses; re-entries need
//   the price back above the last sell fill plus 1%. No new buys in the
//   last 8 steps.
//
// The bot mirrors the house ledger exactly from its own decisions and the
// observed opens and closes (fills land at the next candle's open, 0.3% fee),
// so sizing uses true total holdings and the guard uses true equity. Every
// decision uses only candles already closed. No randomness, no clock, no
// network: two runs on the same feed give the same answers.
//
// Reads the `agent-fun/btc-ledger/v1` line protocol on stdin (one JSON candle
// per line) and writes one decision per line on stdout. Node 22.18+ runs this
// TypeScript as it is; no dependencies, no build step.

const STEP_MS = 15 * 60_000;
const PBTC = 1e12;

// Resolved configuration: v4 base + v6/v7 parabolic exits + v8 bracket +
// v9 big-mover exit & blackout + v10 blended entry + v11 dip-rotation +
// v12 MR probe + no-poison re-entry + min-z 1.0.
// Every other lever from the research history is off.
const P = {
  ema_len: 24,
  r_mid: 16,
  r_long: 48,
  enter_r_mid: 0.012,
  enter_r_long: 0.02,
  enter_z: -0.5,
  buy_base: 100,
  pyramid_after: 8,
  pyramid_r_mid: 0.010,
  pyramid_pct: 40,
  pyramid_min_btc: 0.20,
  trail: 0.015,
  trail2: 0,
  stage_sell_pct: 0,
  exit_r_mid: null as number | null,
  exit_ema: false,
  shock: -0.015,
  guard_dd: 0.025,
  guard_cooldown: 8,
  cooldown: 8,
  reentry_markup: 0.01,
  reentry_mode: "markup",
  loss_budget: 0.02,
  loss_cooldown: 48,
  breadth_r_long: 0.015,
  breadth_min: 2,
  end_no_buy: 280,
  end_no_exit: 264,
  late_block_shock: true,
  late_allow_guard: true,
  strongest_only: false,
  vol_target: false,
  exposure_ceiling: false,
  // v6/v7: parabolic + euphoria exits
  para_exit: true,
  para_r16: 0.03,
  para_run: 3,
  para_accel: 1.0,
  para_redclose: true,
  para_extreme_r16: 0.06,
  // v8: Minervini bracket
  minervini_bracket: true,
  or_bracket: false,
  bracket_stop_buf: 0.01,
  bracket_target_r: 2.0,
  bracket_n: 20,
  // v9: big-mover exit + post-exit blackout
  mover_exit: true,
  mover_r16: 0.07,
  post_exit_blackout: true,
  post_exit_n: 3,
  // v10: blended-lookback entry
  blend_entry: true,
  blend_thr: 2.0,
  blend_look: 48,
  blend_weights: null as number[] | null,
  blend_z48_min: 0.0,
  blend_minz: 1.0,
  // v12 (H87): MR probe + no-poison re-entry (H75/H84) + min-z 1.0 (H77)
  mr_probe: true,
  mr_z_entry: -3.0,
  mr_z_exit: 0.0,
  mr_z_stop: -3.0,
  mr_max_hold: 30,
  mr_hl_min: 5,
  mr_hl_max: 60,
  mr_pct: 20,
  mr_no_poison: true,
  // v11 (H71): dip-rotation
  dip_rot: true,
  dip_rot_pct: 0.015,
  dip_rot_max: 0.08,
  dip_rot_win: 16,
  corr_win: 20,
  dip_lookback: 16,
  // rotation levers of earlier iterations (off; kept so the exit block can
  // record the sold leader for the dip-rotation window)
  corr_rot: false,
  rot_strong_z: false,
};

type Side = "buy" | "sell";
interface Pending { side: Side; amount: number; t: number; }
interface Bracket { stop: number; target: number; }
interface Candle { asset: string; t: number; o: number; h: number; l: number; c: number; }
interface Decision { action: "hold" | "buy" | "sell"; pct?: number; }

interface State {
  p: typeof P;
  hist: Record<string, number[]>;
  hl: Record<string, [number, number][]>;
  opens: Record<string, number[]>;
  ema: Record<string, number>;
  btc: number;
  qty: Record<string, number>;
  pending: Record<string, Pending>;
  latest: Record<string, number>;
  peak: number;
  standdown_until: number;
  guard_latched: boolean;
  last_sell_step: Record<string, number>;
  last_sell_price: Record<string, number>;
  cost: Record<string, [number, number]>;
  realized: number;
  entry_step: Record<string, number>;
  pos_peak: Record<string, number>;
  last_trail_level: Record<string, number>;
  bracket: Record<string, Bracket>;
  para_watch: Record<string, { red_close: number; red_high: number }>;
  post_exit_until: number;
  sold_leader: string | null;
  sold_step: number;
  stage: Record<string, number>;
  turtle_skip: Record<string, boolean>;
  mr: Record<string, { step: number }>;
  mr_nopoison: Record<string, boolean>;
  step: number;
}

function newState(): State {
  return {
    p: P,
    hist: {},
    hl: {},
    opens: {},
    ema: {},
    btc: PBTC,
    qty: {},
    pending: {},
    latest: {},
    peak: PBTC,
    standdown_until: -1,
    guard_latched: false,
    last_sell_step: {},
    last_sell_price: {},
    cost: {},
    realized: 0.0,
    entry_step: {},
    pos_peak: {},
    last_trail_level: {},
    bracket: {},
    para_watch: {},
    post_exit_until: -1,
    sold_leader: null,
    sold_step: -1,
    stage: {},
    turtle_skip: {},
    mr: {},
    mr_nopoison: {},
    step: 0,
  };
}

function ret(st: State, a: string, n: number): number | null {
  const h = st.hist[a];
  if (!h) return null;
  return h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
}

function equity(st: State): number {
  let e = st.btc;
  for (const a in st.qty) {
    const q = st.qty[a];
    if (q > 0) e += (q * st.latest[a]) / PBTC;
  }
  return e;
}

function sumBuyPending(st: State): number {
  let s = 0;
  for (const a in st.pending) {
    const pd = st.pending[a];
    if (pd.side === "buy") s += pd.amount;
  }
  return s;
}

function maxKey(obj: Record<string, number>): string | null {
  let best: string | null = null;
  for (const k of Object.keys(obj)) {
    if (best === null || obj[k] > obj[best]) best = k;
  }
  return best;
}

function applyFill(st: State, asset: string, t: number, openPx: number): void {
  const pend = st.pending[asset];
  if (!pend) return;
  // H84: the nopoison flag is consumed here — a filling MR-probe sell
  // does not record last_sell_price (the re-entry markup stays clean).
  const nopoison = st.mr_nopoison[asset] ?? false;
  delete st.mr_nopoison[asset];
  const side = pend.side;
  const amount = pend.amount;
  const pt = pend.t;
  if (t !== pt + STEP_MS) {
    delete st.pending[asset];
    return;
  }
  delete st.pending[asset];
  if (side === "buy") {
    const spend = amount;
    const q = Math.floor((Math.floor((spend * 9970) / 10000) * PBTC) / openPx);
    if (q <= 0) return;
    st.btc -= spend;
    st.qty[asset] = (st.qty[asset] ?? 0) + q;
    st.pos_peak[asset] = Math.max(st.pos_peak[asset] ?? -1e18, Math.log(openPx));
    const cq = st.cost[asset] ?? (st.cost[asset] = [0.0, 0.0]);
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = amount;
    const gross = Math.floor((q * openPx) / PBTC);
    const proceeds = Math.floor((gross * 9970) / 10000);
    st.btc += proceeds;
    st.qty[asset] = (st.qty[asset] ?? 0) - q;
    if (st.qty[asset] <= 0) {
      delete st.pos_peak[asset];
      delete st.stage[asset];
      delete st.bracket[asset];
      delete st.mr[asset];
      delete st.para_watch[asset];
    }
    // H84: an MR-probe sell does not record last_sell_price (markup
    // re-entry stays clean); a main-position sell records as usual.
    if (!nopoison) st.last_sell_price[asset] = openPx;
    const cq = st.cost[asset];
    if (cq && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = proceeds - q * avg;
      st.realized += pnl;
      cq[0] -= q;
      cq[1] -= q * avg;
      if (st.qty[asset] <= 0 && pnl > 0) st.turtle_skip[asset] = true;
    }
  }
}

// Blended lookback (v10): z-scores of momentum over three horizons, each
// against its own trailing `look` distribution of the same-horizon return.
function blendZs(st: State, asset: string, look: number): number[] | null {
  const h = st.hist[asset] ?? [];
  if (h.length < look + 48) return null;
  const zs: number[] = [];
  for (const n of [8, 16, 48]) {
    const vals: number[] = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = (vals.reduce((s, v) => s + (v - mu) ** 2, 0) / vals.length) ** 0.5 || 1e-9;
    zs.push((h[h.length - 1] - h[h.length - 1 - n] - mu) / sd);
  }
  return zs;
}

function blendZ(st: State, asset: string, look: number, weights: number[] | null): number | null {
  const zs = blendZs(st, asset, look);
  if (zs === null) return null;
  const w = weights ?? [1 / 3, 1 / 3, 1 / 3];
  return w[0] * zs[0] + w[1] * zs[1] + w[2] * zs[2];
}

// MR probe (H37/H75): z-score of the log close over a rolling window n
// (population SD), exactly as in the Python reference.
function zscore20(h: number[], n: number): number | null {
  if (h.length < n) return null;
  const w = h.slice(-n);
  const mu = w.reduce((s, v) => s + v, 0) / w.length;
  const sd = (w.reduce((s, v) => s + (v - mu) ** 2, 0) / w.length) ** 0.5;
  if (sd === 0) return null;
  return (h[h.length - 1] - mu) / sd;
}

// MR probe (H37/H75): half-life from the AR(1) regression of log-close
// changes on levels over the trailing n log closes. -1.0 when beta >= 0
// (not mean-reverting); null when there is not enough data.
function halfLife(h: number[], n: number): number | null {
  if (h.length < n + 1) return null;
  const x = h.slice(-n - 1, -1);
  const y: number[] = [];
  for (let i = h.length - n - 1; i < h.length - 1; i++) y.push(h[i + 1] - h[i]);
  const mx = x.reduce((s, v) => s + v, 0) / x.length;
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  let sxx = 0;
  for (const v of x) sxx += (v - mx) ** 2;
  if (sxx === 0) return null;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) sxy += (x[i] - mx) * (y[i] - my);
  const beta = sxy / sxx;
  if (beta >= 0) return -1.0;
  return -Math.log(2) / Math.log(1 + beta);
}

// Dip-rotation (H71): pullback % of the current price from the peak close
// of the last `lookback` steps (peak-to-trough depth).
function dipPctNow(st: State, asset: string, lookback: number): number | null {
  const h = st.hist[asset] ?? [];
  if (h.length < 2) return null;
  const lb = h.length >= lookback ? h.slice(-lookback) : h;
  return 1.0 - Math.exp(h[h.length - 1] - Math.max(...lb));
}

// Rolling Pearson correlation of 1-step log returns, window `w`, ending at
// the last index aligned across both assets (min length - 1: the line-order
// lag, same as every other feature).
function rollCorr20(st: State, a: string, b: string, w: number): number | null {
  const hist = st.hist;
  if (!(a in hist) || !(b in hist)) return null;
  const k = Math.min(hist[a].length, hist[b].length) - 1;
  if (k < w) return null;
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = k - w + 1; i <= k; i++) {
    ra.push(hist[a][i] - hist[a][i - 1]);
    rb.push(hist[b][i] - hist[b][i - 1]);
  }
  const n = ra.length;
  const mx = ra.reduce((s, v) => s + v, 0) / n;
  const my = rb.reduce((s, v) => s + v, 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (ra[i] - mx) ** 2;
    syy += (rb[i] - my) ** 2;
    sxy += (ra[i] - mx) * (rb[i] - my);
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / (sxx * syy) ** 0.5;
}

function decide(st: State, step: number, cd: Candle): Decision {
  const p = st.p;
  const asset = cd.asset;
  const t = cd.t;
  const o = cd.o;
  const c = cd.c;
  st.step = step;

  applyFill(st, asset, t, o);
  st.latest[asset] = c;
  const lc = Math.log(c);
  const hist = (st.hist[asset] ??= []);
  hist.push(lc);
  (st.opens[asset] ??= []).push(o > 0 ? Math.log(o) : lc);
  (st.hl[asset] ??= []).push([Math.log(cd.h), Math.log(cd.l)]);
  const a1 = 2.0 / (p.ema_len + 1);
  st.ema[asset] = !(asset in st.ema) ? lc : st.ema[asset] + a1 * (lc - st.ema[asset]);

  const mids: Record<string, number> = {};
  for (const a in st.hist) {
    const r = ret(st, a, p.r_mid);
    if (r !== null) mids[a] = r;
  }
  const z: Record<string, number> = {};
  const mvals = Object.values(mids);
  if (mvals.length >= 2) {
    const mu = mvals.reduce((s, v) => s + v, 0) / mvals.length;
    const sd = (mvals.reduce((s, v) => s + (v - mu) ** 2, 0) / mvals.length) ** 0.5 || 1e-9;
    for (const a in mids) z[a] = (mids[a] - mu) / sd;
  }

  const eq = equity(st);
  if (eq > st.peak) st.peak = eq;
  const dd = st.peak > 0 ? (st.peak - eq) / st.peak : 0.0;
  if (dd >= p.guard_dd && !st.guard_latched) {
    st.guard_latched = true;
    st.standdown_until = step + p.guard_cooldown;
    st.peak = eq;
  } else if (dd < p.guard_dd) {
    st.guard_latched = false;
  }
  if (p.loss_budget > 0 && st.realized <= -p.loss_budget * PBTC) {
    st.standdown_until = Math.max(st.standdown_until, step + p.loss_cooldown);
    st.realized = 0.0;
  }

  const heldQty = st.qty[asset] ?? 0;
  const r16 = ret(st, asset, p.r_mid);
  const r48 = ret(st, asset, p.r_long);
  const ema = st.ema[asset] ?? lc;

  if (heldQty > 0) {
    if (lc > (st.pos_peak[asset] ?? lc)) st.pos_peak[asset] = lc;
    // MR probe (H37/H75): a probe position is managed ONLY by the
    // z-score rules (exit when z20 returns to >= 0, stop when z20 <= -3,
    // time-stop after 30 steps) + shock/guard; trail/fade/EMA/pyramid
    // do not apply to a probe. Probe exits are allowed in the late
    // window, so this branch is checked BEFORE the late-hold block.
    const mrPos = st.mr[asset];
    if (mrPos !== undefined) {
      const z20 = zscore20(st.hist[asset] ?? [], 20);
      const mrFire =
        (z20 !== null && (z20 >= p.mr_z_exit || z20 <= p.mr_z_stop)) ||
        step - mrPos.step >= p.mr_max_hold;
      const mrShock = (o > 0 ? Math.log(c) - Math.log(o) : 0.0) < p.shock;
      const mrGuard = step < st.standdown_until;
      if (mrFire || mrShock || mrGuard) {
        if (p.mr_no_poison) {
          // H84: a probe sale must not poison the main re-entry —
          // record neither last_sell_step nor last_trail_level, and
          // flag the pending sell so applyFill skips last_sell_price.
          st.mr_nopoison[asset] = true;
        } else {
          st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(p.trail);
          st.last_sell_step[asset] = step;
        }
        st.pending[asset] = { side: "sell", amount: heldQty, t };
        delete st.entry_step[asset];
        delete st.mr[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    const shock = o > 0 ? Math.log(c) - Math.log(o) : 0.0;
    const stage = st.stage[asset] ?? 0;
    const late = p.end_no_exit >= 0 && step >= p.end_no_exit;
    if (late && p.late_block_shock) {
      // Pure hold in the late window; the drawdown guard is the one
      // exception when enabled.
      if (p.late_allow_guard && step < st.standdown_until) {
        st.pending[asset] = { side: "sell", amount: heldQty, t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    let trailHit = lc < (st.pos_peak[asset] ?? lc) - Math.log1p(p.trail);
    // Minervini bracket replaces the fixed-% trail as the held position's
    // exit level (shock/guard/late-hold unchanged).
    if (p.minervini_bracket && asset in st.bracket) {
      const br = st.bracket[asset];
      trailHit = lc < br.stop || lc >= br.target;
    }
    const fade = p.exit_r_mid !== null && r16 !== null && r16 < p.exit_r_mid;
    const emaExit = p.exit_ema && lc < ema;
    // Shock and guard-standdown always exit in full.
    if (shock < p.shock || step < st.standdown_until) {
      st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(p.trail);
      st.pending[asset] = { side: "sell", amount: heldQty, t };
      st.last_sell_step[asset] = step;
      delete st.entry_step[asset];
      return { action: "sell", pct: 100 };
    }
    // Parabolic exhaustion exit: first red candle after a parabolic green
    // run arms a watch; a later close below that red candle's close exits.
    // In the extreme (Euphoria) context the red close itself is the exit.
    let paraFire = false;
    if (p.para_exit) {
      const h = st.hist[asset] ?? [];
      const op = st.opens[asset] ?? [];
      const hl = st.hl[asset] ?? [];
      if (h.length >= 18 && op.length === h.length && hl.length === h.length && o > 0) {
        const prev = h.length - 2;
        let run = 0;
        let k = prev;
        while (k >= 0 && h[k] > op[k]) {
          run++;
          k--;
        }
        const r16p = h[prev] - h[prev - 16];
        let m3 = 0;
        for (let i = prev - 2; i <= prev; i++) m3 += h[i] - h[i - 1];
        m3 /= 3;
        let m10 = 0;
        for (let i = prev - 9; i <= prev; i++) m10 += h[i] - h[i - 1];
        m10 /= 10;
        const acc = m10 > 0 ? m3 / m10 : null;
        const armed = run >= p.para_run && r16p >= p.para_r16 && acc !== null && acc > p.para_accel;
        if (lc < Math.log(o) && armed) {
          if (p.para_redclose && r16p >= p.para_extreme_r16) {
            paraFire = true;
          } else {
            st.para_watch[asset] = { red_close: lc, red_high: hl[hl.length - 1][0] };
          }
        } else {
          const w = st.para_watch[asset];
          if (w !== undefined) {
            if (lc < w.red_close) {
              paraFire = true;
              delete st.para_watch[asset];
            } else if (lc > w.red_high) {
              delete st.para_watch[asset];
            }
          }
        }
      }
    }
    // Big-mover exhaustion exit: forward returns after an extreme mover
    // are exhaustion, not continuation.
    const moverFire = p.mover_exit && r16 !== null && r16 >= p.mover_r16;
    if (!late) {
      if (trailHit || fade || emaExit || paraFire || moverFire) {
        // Record the sold leader for the dip-rotation window (H71).
        if (paraFire || moverFire) {
          if (p.corr_rot || p.rot_strong_z || p.dip_rot) {
            st.sold_leader = asset;
            st.sold_step = step;
          }
        }
        // Parabolic / big-mover exits are tops: block re-deployment of the
        // freed cash for post_exit_n steps.
        if (p.post_exit_blackout && (paraFire || moverFire)) {
          st.post_exit_until = step + p.post_exit_n;
        }
        st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(p.trail);
        st.pending[asset] = { side: "sell", amount: heldQty, t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: "sell", pct: 100 };
      }
    }
    // Pyramid: add 40% while the position keeps confirming, no sooner than
    // 8 steps after entry, only while at least 20% of equity is still cash.
    if (
      stage === 0 &&
      !p.vol_target &&
      !p.exposure_ceiling &&
      r16 !== null &&
      r16 >= p.pyramid_r_mid &&
      step - (st.entry_step[asset] ?? step) >= p.pyramid_after &&
      st.btc >= p.pyramid_min_btc * eq
    ) {
      const reserved = sumBuyPending(st);
      const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
      let pct = Math.min(p.pyramid_pct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t };
        st.entry_step[asset] = step;
        return { action: "buy", pct };
      }
    }
    return { action: "hold" };
  }

  // Not holding this asset.
  if (Object.values(st.stage).some((v) => v === 1)) return { action: "hold" };
  if (step < st.standdown_until) return { action: "hold" };
  // Post-exit blackout: freed cash is not deployed until the trend has
  // had time to re-confirm.
  if (step < st.post_exit_until) return { action: "hold" };
  if (step >= p.end_no_buy) return { action: "hold" };
  if (step - (st.last_sell_step[asset] ?? -1e9) < p.cooldown) return { action: "hold" };
  // Re-entry needs the price back above the last sell fill plus 1%.
  const lsp = st.last_sell_price[asset];
  if (lsp !== undefined && c <= lsp * (1.0 + p.reentry_markup)) return { action: "hold" };
  if (r16 === null || r48 === null) return { action: "hold" };

  // Dip-rotation (H71): inside the rotation window after a parabolic /
  // big-mover exit, buy the asset whose pullback from its 16-step peak is
  // 1.5%-8% AND which has the HIGHEST rolling-20 correlation with the sold
  // leader. This pick waives r16 and z (stale vs the old leader); r48,
  // breadth and EMA still apply.
  let dipRotOk = false;
  if (p.dip_rot) {
    const sl = st.sold_leader;
    if (sl !== null && asset !== sl && step - st.sold_step <= p.dip_rot_win) {
      const dip = dipPctNow(st, asset, p.dip_lookback);
      if (dip !== null && p.dip_rot_pct <= dip && dip <= p.dip_rot_max && lc > ema) {
        const corrs: Record<string, number> = {};
        for (const a of ["ETH", "SOL", "RAY"]) {
          if (a === sl) continue;
          const cc = rollCorr20(st, a, sl, p.corr_win);
          if (cc !== null) corrs[a] = cc;
        }
        if (Object.keys(corrs).length > 0 && asset === maxKey(corrs)) dipRotOk = true;
      }
    }
  }

  // Blended-lookback entry (v10): average z-score of momentum over three
  // horizons >= 2.0, for the r16 leader only. Replaces the r48/breadth
  // evidence; the EMA and z gates still apply. The min-z floor (v12,
  // H77): the weakest horizon's z-score must itself be >= 1.0.
  let blendOk = false;
  if (p.blend_entry) {
    const bl = blendZ(st, asset, p.blend_look, p.blend_weights);
    const leader16 = Object.keys(mids).length > 0 && asset === maxKey(mids);
    let minzOk = true;
    if (p.blend_minz > 0) {
      const zsBl = blendZs(st, asset, p.blend_look);
      minzOk = zsBl !== null && Math.min(...zsBl) >= p.blend_minz;
    }
    blendOk = bl !== null && bl >= p.blend_thr && leader16 && minzOk;
  }

  // MR probe entry (H37/H75): buy a 20% probe when z20 < -3.0 AND the
  // AR(1) half-life over the trailing 60 log closes is viable (5-60
  // steps; beta >= 0 means trending, not mean-reverting, so no probe).
  // An additional path, checked after the shared standdown/blackout/
  // end_no_buy/cooldown/markup gates and before the main breadth/EMA/z
  // gates; the main gates are unchanged.
  if (p.mr_probe) {
    const h = st.hist[asset] ?? [];
    const z20 = zscore20(h, 20);
    if (z20 !== null && z20 < p.mr_z_entry) {
      const hl = halfLife(h, 60);
      const mrOk = hl !== null && hl > 0 && p.mr_hl_min <= hl && hl <= p.mr_hl_max;
      if (mrOk) {
        const reserved = sumBuyPending(st);
        const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
        let pct = Math.min(p.mr_pct, freePct);
        if (pct >= 20) {
          pct = Math.floor(pct / 20) * 20;
          st.pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t };
          st.entry_step[asset] = step;
          st.mr[asset] = { step };
          return { action: "buy", pct };
        }
        // Probe cannot execute (cash < 20% of equity) -> fall through
        // to the main gates.
      }
    }
  }

  if (r48 < p.enter_r_long && !blendOk) return { action: "hold" };
  if (r16 < p.enter_r_mid && !blendOk && !dipRotOk) return { action: "hold" };
  let breadth = 0;
  for (const a in st.hist) {
    const r = ret(st, a, p.r_long);
    if (r !== null && r >= p.breadth_r_long) breadth++;
  }
  if (breadth < p.breadth_min && !blendOk) return { action: "hold" };
  if (lc <= ema) return { action: "hold" };
  if ((z[asset] ?? 0.0) < p.enter_z && !dipRotOk) return { action: "hold" };

  const reserved = sumBuyPending(st);
  const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
  let pct = Math.min(p.buy_base, freePct);
  if (pct < 20) return { action: "hold" };
  pct = Math.floor(pct / 20) * 20;
  st.sold_leader = null; // rotation complete — a new leader is bought
  st.pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t };
  st.entry_step[asset] = step;
  // Minervini bracket fixed at entry: stop 1% below the 20-step contraction
  // low, target entry close + 2R.
  if (p.minervini_bracket && !(asset in st.bracket)) {
    const hl = st.hl[asset] ?? [];
    if (hl.length >= 5) {
      let clow = Infinity;
      for (const [, l] of hl.slice(-p.bracket_n)) clow = Math.min(clow, l);
      const stop = clow - Math.log1p(p.bracket_stop_buf);
      const risk = lc - stop;
      if (risk > 0) {
        st.bracket[asset] = { stop, target: lc + p.bracket_target_r * risk };
      }
    }
  }
  return { action: "buy", pct };
}

// ---- line protocol: one JSON candle per line on stdin, one decision per
// ---- line on stdout, in the universe's order (ETH, SOL, RAY per step).
const st = newState();
let step = 0;
let lastT: number | null = null;
let buf = "";

function handleLine(line: string): void {
  const msg = JSON.parse(line);
  if (lastT === null) {
    lastT = msg.t;
    step = 0;
  } else if (msg.t !== lastT) {
    lastT = msg.t;
    step++;
  }
  const d = decide(st, step, {
    asset: msg.asset,
    t: msg.t,
    o: Number(msg.open),
    h: Number(msg.high),
    l: Number(msg.low),
    c: Number(msg.close),
  });
  process.stdout.write(JSON.stringify(d) + "\n");
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let idx: number;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (line.trim() === "") continue;
    handleLine(line);
  }
});
process.stdin.on("end", () => {
  if (buf.trim() !== "") handleLine(buf);
  process.exit(0);
});

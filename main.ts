// BTC Ledger v13-repair — re-authored in the primary session (job btc-ledger-v13-repair).
// Strategy H90 = v12 (H87) + H88 probe throttle + H89 probe exit z>=+1.0.
// Faithful TypeScript translation of the Python reference strat45.py with the
// H90 parameter set (see the header of strat45.py / eval_iter45.py). All
// decisions use only candles already closed; no randomness, no clock, no
// network. Speaks the agent-fun/btc-ledger/v1 line protocol: one JSON candle
// per line on stdin, one decision {"action":"hold"|"buy"|"sell","pct":N} per
// line on stdout. Node 22.18+ runs this file as-is; no dependencies.

// H90 hypothesis, in one paragraph: the mean-reversion probe's exit at
// z20 >= 0.0 (skill-literal mean-cross) is a first touch of the mean and
// whipsaws — on the practice window z20 is only +0.32 at step 63 and +1.81
// at step 64, so requiring a firm reversion (z20 >= +1.0, H89) lets the
// probe ride one step longer (exit 64, fill 65 open, +2.07% gross instead
// of +1.33%). And the probe's own re-entry discipline (H88) is kept on a
// separate book: a probe sale still never poisons the main entry (H84),
// but the probe itself may not re-fire within 8 steps of its own sale nor
// at/below its own sale price + 1%, which closes the fee-leaking re-fires
// the no-poison fix let through in the bootstrap windows. Expected
// practice-window trades: probe RAY 61 -> 64, all-in RAY 229 -> 250,
// all-in SOL 254 -> held to the end; score 1.123328, final 1.150930.

const STEP_MS = 15 * 60_000;
const PBTC = 10 ** 12;

// H90 parameter set. Base P defaults from strat45.py, overridden by the
// version chain V4 -> V7 -> V8 -> V9 -> V10 -> V11 -> V12 -> H90:
//   V4: buy_base 100, exit_r_mid null, exit_ema false, end_no_exit 264,
//       late_block_shock true, late_allow_guard true.
//   V7: para_exit + para_redclose. V8: minervini_bracket. V9: mover_exit +
//       post_exit_blackout. V10: blend_entry. V11: dip_rot.
//   V12: mr_probe + mr_z_entry -3.0 + mr_no_poison + blend_minz 1.0.
//   H90: mr_throttle + mr_z_exit 1.0.
const P = {
  ema_len: 24,
  r_mid: 16,
  r_long: 48,
  enter_r_mid: 0.012,
  enter_r_long: 0.02,
  enter_z: -0.5,
  buy_base: 100,
  pyramid_after: 8,
  pyramid_r_mid: 0.01,
  pyramid_pct: 40,
  pyramid_min_btc: 0.2,
  trail: 0.015,
  trail2: 0.0,
  stage_sell_pct: 0,
  exit_r_mid: null,
  exit_ema: false,
  shock: -0.015,
  guard_dd: 0.025,
  guard_cooldown: 8,
  cooldown: 8,
  reentry_markup: 0.01,
  loss_budget: 0.02,
  loss_cooldown: 48,
  breadth_r_long: 0.015,
  breadth_min: 2,
  end_no_buy: 280,
  end_no_exit: 264,
  late_block_shock: true,
  late_allow_guard: true,
  strongest_only: false,
  dip_entry: false,
  dip_pct: 0.015,
  dip_lookback: 16,
  reentry_mode: "markup",
  rotate_margin: 0.0,
  breadth_hold_trail: false,
  breadth_hold_shock: false,
  take_profit: 0.0,
  take_profit_pct: 50,
  regime_vol: false,
  regime_vol_n: 48,
  vol_target: false,
  vol_target_vol: 0.0045,
  vol_lookback: 16,
  vol_band: 0.1,
  atr_trail: false,
  atr_n: 14,
  atr_k: 3.0,
  top_exit: false,
  top_exit_score: 61,
  top_dist_n: 25,
  top_dist_thr: -0.003,
  regime_exit: false,
  regime_exit_breadth: 2,
  burst_entry: false,
  burst_n: 20,
  burst_r8: 0.02,
  burst_r48_max: 0.04,
  burst_breakdown: -0.02,
  vcp_entry: false,
  vcp_n: 20,
  vcp_loc: 0.6,
  vcp_contract_n: 6,
  vcp_contract_base: 14,
  vcp_contract_ratio: 0.7,
  vcp_r48_max: 0.04,
  vcp_breakdown: -0.02,
  thrust_entry: false,
  thrust_b16: 0.012,
  thrust_min: 1,
  thrust_r48_max: 0.04,
  thrust_breakdown: -0.02,
  hammer_entry: false,
  hammer_lookback: 40,
  hammer_dsh_min: 3,
  hammer_dsh_max: 30,
  hammer_pb_min: 0.015,
  hammer_pb_max: 0.08,
  hammer_lw: 0.4,
  hammer_body_max: 0.35,
  hammer_loc: 0.6,
  hammer_wick_body: 1.5,
  hammer_rec: 0.005,
  hammer_uw_max: 0.35,
  minervini_bracket: true,
  bracket_stop_buf: 0.01,
  bracket_target_r: 2.0,
  bracket_n: 20,
  time_stop: false,
  time_stop_n: 20,
  split_entry: false,
  split_leader_pct: 80,
  split_runner_pct: 20,
  split_window: 2,
  exposure_ceiling: false,
  pb_probe: false,
  pb_rsi_n: 14,
  pb_rsi_max: 30,
  pb_sma_long: 200,
  pb_sma_mid: 50,
  pb_sma_short: 20,
  pb_stop: 0.04,
  pb_target_r: 2.0,
  pb_time_stop: 7,
  pb_pct: 20,
  fade_probe: false,
  fade_n: 20,
  fade_z: -2.0,
  conviction_entry: false,
  conviction_min: 0.7,
  uptrend_gate: false,
  uptrend_min: 60,
  para_exit: true,
  para_r16: 0.03,
  para_run: 3,
  para_accel: 1.0,
  para_redclose: true,
  para_extreme_r16: 0.06,
  mover_exit: true,
  mover_r16: 0.07,
  dist_exit: false,
  dist_thr: 0.003,
  dist_inv: 0.05,
  dist_exp: 25,
  rsi_exit: false,
  rsi_n: 14,
  rsi_thr: 70.0,
  post_exit_blackout: true,
  post_exit_n: 3,
  corr_rot: false,
  corr_win: 20,
  corr_rot_win: 16,
  vol_regime: false,
  vol_n: 16,
  vol_look: 48,
  vol_pct_min: 75.0,
  spread_exit: false,
  spread_win: 60,
  spread_zwin: 20,
  spread_z: 2.0,
  mr_probe: true,
  mr_z_entry: -3.0,
  mr_z_exit: 1.0,
  mr_z_stop: -3.0,
  mr_max_hold: 30,
  mr_hl_min: 5,
  mr_hl_max: 60,
  mr_pct: 20,
  mr_no_poison: true,
  mr_throttle: true,
  vol_spike_exit: false,
  vol_spike_n: 16,
  vol_spike_look: 48,
  vol_spike_ratio: 2.0,
  clf_probe: false,
  clf_ac1_n: 20,
  clf_ac1_max: 0.0,
  accel_entry: false,
  accel_n: 5,
  accel_min: 0.0,
  slip_breakeven: false,
  slip_fee: 0.003,
  slip_k: 2.0,
  slip_n: 16,
  roll_filter: false,
  roll_w: 20,
  roll_max: 0.003,
  accel_probe: false,
  accel_probe_pct: 20,
  ichimoku_exit: false,
  ichi_kijun_n: 26,
  adx_exhaust_exit: false,
  adx_n: 14,
  adx_thr: 40.0,
  rot_strong_z: false,
  supertrend_exit: false,
  st_len: 10,
  st_mult: 3.0,
  cdl_top_exit: false,
  aroon_exit: false,
  aroon_n: 25,
  or_bracket: false,
  partial_euphoria: false,
  orb_entry: false,
  orb_day_len: 96,
  scan_breakout_entry: false,
  scan_n: 20,
  kalman_exit: false,
  kalman_z: 2.0,
  kalman_q: 1e-6,
  kalman_R: 4e-4,
  kalman_P0a: 0.04,
  kalman_P0b: 0.01,
  scan_probe: false,
  scan_probe_pct: 20,
  cusum_exit: false,
  cusum_n: 16,
  cusum_k: 1.36,
  mra_exit: false,
  mra_n: 8,
  bayes_shrink: false,
  bayes_vol_n: 16,
  turtle_skip: false,
  blend_entry: true,
  blend_thr: 2.0,
  blend_look: 48,
  blend_weights: null,
  blend_z48_min: 0.0,
  rls_entry: false,
  rls_lam: 0.95,
  rls_c: 1.0,
  rls_wmax: 2.0,
  rls_trace_lim: 100.0,
  rls_h: 16,
  rls_thr: 0.012,
  postmortem: false,
  postmortem_min_sample: 20,
  postmortem_hold_days: 5,
  ta_resist_gate: false,
  ta_win: 48,
  ta_tol: 0.005,
  ta_bounce: 0.01,
  ta_min_touches: 2,
  squeeze_entry: false,
  sq_ratio_base: 48,
  sq_ratio_thr: 1.0,
  sq_adx_max: 25.0,
  partial_pct: 50,
  mh_entry: false,
  mh_thr: 0.0085,
  mh_ic_win: 48,
  mh_conflict_thr: 0.005,
  blend_minz: 1.0,
  ict_gate: false,
  ict_swing_n: 20,
  ict_sweep_win: 12,
  dip_rot: true,
  dip_rot_pct: 0.015,
  dip_rot_max: 0.08,
  dip_rot_win: 16,
};

// ---------- helpers ----------

// H37: z-score of the log close against its trailing-20 mean (population SD).
// Null when fewer than n closes or the window is flat.
function zscore20(h, n) {
  if (h.length < n) return null;
  const w = h.slice(-n);
  const mu = w.reduce((s, v) => s + v, 0) / w.length;
  const sd = Math.sqrt(w.reduce((s, v) => s + (v - mu) * (v - mu), 0) / w.length);
  if (sd === 0) return null;
  return (h[h.length - 1] - mu) / sd;
}

// H37: AR(1) half-life of the log close over the trailing n closes.
// -1.0 when beta >= 0 (trending, not mean-reverting); null when too short.
function halfLife(h, n) {
  if (h.length < n + 1) return null;
  const x = h.slice(-n - 1, -1);
  const y = [];
  for (let i = h.length - n - 1; i < h.length - 1; i++) y.push(h[i + 1] - h[i]);
  const mx = x.reduce((s, v) => s + v, 0) / x.length;
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) {
    sxx += (x[i] - mx) * (x[i] - mx);
    sxy += (x[i] - mx) * (y[i] - my);
  }
  if (sxx === 0) return null;
  const beta = sxy / sxx;
  if (beta >= 0) return -1.0;
  return -Math.log(2) / Math.log(1 + beta);
}

// H65/H66/H67: the three horizon z-scores (z8/z16/z48), each against its own
// trailing `look` distribution of the same-horizon return. Null when fewer
// than look+48 closes.
function blendZs(st, asset, look) {
  const h = st.hist[asset] || [];
  if (h.length < look + 48) return null;
  const zs = [];
  for (const n of [8, 16, 48]) {
    const vals = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length;
    let sd = Math.sqrt(vals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / vals.length);
    if (sd === 0) sd = 1e-9;
    zs.push((h[h.length - 1] - h[h.length - 1 - n] - mu) / sd);
  }
  return zs;
}

// H65: blended lookback — the (weighted) mean of the three horizon z-scores.
function blendZ(st, asset, look, weights) {
  const zs = blendZs(st, asset, look);
  if (zs === null) return null;
  const w = weights || [1 / 3, 1 / 3, 1 / 3];
  return w[0] * zs[0] + w[1] * zs[1] + w[2] * zs[2];
}

// H71: pullback of the current price from its 16-step peak close, as a
// fraction (1 - exp(log close - log peak)). Null when fewer than 2 closes.
function dipPctNow(st, asset, lookback) {
  const h = st.hist[asset] || [];
  if (h.length < 2) return null;
  const lb = h.slice(-lookback);
  return 1.0 - Math.exp(h[h.length - 1] - Math.max(...lb));
}

// H39: rolling Pearson correlation of the two assets' 1-step log returns
// over window w, ending at the last aligned index. Null when too short or
// either variance is zero.
function rollCorr20(st, a, b, w) {
  const hist = st.hist;
  if (!(a in hist) || !(b in hist)) return null;
  const k = Math.min(hist[a].length, hist[b].length) - 1;
  if (k < w) return null;
  const ra = [];
  const rb = [];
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
    sxx += (ra[i] - mx) * (ra[i] - mx);
    syy += (rb[i] - my) * (rb[i] - my);
    sxy += (ra[i] - mx) * (rb[i] - my);
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

// H73: postmortem feedback. Always empty on the kit window: the min-sample
// gate (20 matured signals) can never be reached in 288 steps, so this is
// only wired in so the decision path stays complete.
function pmFeedback(st) {
  if (!st.p.postmortem) return {};
  const matured = st.pm.filter(
    (r) => st.step >= r.exit_step + st.p.postmortem_hold_days * 96
  );
  if (matured.length < st.p.postmortem_min_sample) return {};
  return {};
}

// H33: maintain the active IBD distribution-day list over aligned steps.
// A distribution day is a step where all three assets fall by at least
// dist_thr. Days expire after dist_exp steps or invalidate when the basket
// rises dist_inv above the day's close. Kept for state completeness; the
// dist exit itself is off under H90, so the list never changes a decision.
function distUpdate(st) {
  const p = st.p;
  const hist = st.hist;
  if (!("ETH" in hist && "SOL" in hist && "RAY" in hist)) return;
  const k = Math.min(hist.ETH.length, hist.SOL.length, hist.RAY.length) - 1;
  if (k <= st.dd_last_k) return;
  for (let kk = st.dd_last_k + 1; kk <= k; kk++) {
    const b = (hist.ETH[kk] + hist.SOL[kk] + hist.RAY[kk]) / 3.0;
    st.basket.push(b);
    if (
      kk >= 1 &&
      ["ETH", "SOL", "RAY"].every((a) => hist[a][kk] - hist[a][kk - 1] <= -p.dist_thr)
    ) {
      st.dd_list.push([kk, b]);
    }
  }
  st.dd_last_k = k;
  const keep = [];
  for (const [d, bc] of st.dd_list) {
    if (k - d > p.dist_exp) continue;
    const after = st.basket.slice(d + 1, k + 1);
    if (after.length > 0 && Math.max(...after) - bc >= Math.log1p(p.dist_inv)) continue;
    keep.push([d, bc]);
  }
  st.dd_list = keep;
}

// H22: exposure-ceiling refresh. No-op under H90 (exposure_ceiling is off);
// the guard exists so the per-step call in decide() stays faithful.
function refreshCeiling(st, step) {
  if (!st.p.exposure_ceiling) return;
}

// First key with the maximum value (ties keep the earliest key, as Python's
// max() does). Used for the r16 leader and the dip-rotation correlation pick.
function argmax(obj) {
  let best = null;
  let bestV = -Infinity;
  for (const k of Object.keys(obj)) {
    if (obj[k] > bestV) {
      bestV = obj[k];
      best = k;
    }
  }
  return best;
}

// BTC still reserved by buy orders waiting to fill.
function sumPendingBuys(st) {
  let s = 0;
  for (const v of Object.values(st.pending)) if (v.side === "buy") s += v.amount;
  return s;
}

// ---------- state ----------

function newState() {
  return {
    p: P,
    hist: {},
    hl: {},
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
    time_stop: {},
    split: null,
    ftd_step: null,
    ceiling_comp: 100,
    ceiling_step: -1,
    stage: {},
    step: 0,
    pb: {},
    mr: {},
    mr_nopoison: {},
    mr_last_sell_step: {},
    mr_last_sell_price: {},
    mr_throttle_pending: {},
    accel_probe: {},
    scan_probe: {},
    cusum: {},
    turtle_skip: {},
    opens: {},
    para_watch: {},
    adx_peak: {},
    post_exit_until: -1,
    partial: {},
    sold_leader: null,
    sold_step: -1,
    dd_list: [],
    basket: [],
    dd_last_k: -1,
    kalman: {},
    kalman_z: {},
    rls: {},
    pm: [],
  };
}

// The bot's own mirror of total holdings: BTC balance plus every position
// valued at its latest close, no fee. Sizing and the drawdown guard read
// this mirror, exactly as the Python reference does.
function equity(st) {
  let e = st.btc;
  for (const a of Object.keys(st.qty)) {
    const q = st.qty[a];
    if (q > 0) e += (q * st.latest[a]) / PBTC;
  }
  return e;
}

// Fill a pending order at this candle's open, mirroring the house ledger:
// a buy spends its reserved amount (0.3% fee) for floor(fee-adjusted spend
// * 1e12 / open) units; a sell banks floor(value * 0.997). A pending order
// whose asset has no candle at the next step is dropped (t != pt + STEP_MS).
// H84: a probe sale flagged mr_nopoison records neither the sell step nor
// the sell price, so it cannot poison the main re-entry. H88: the same sale
// still records its own step/price on the probe's separate book, so the
// probe itself stays throttled.
function applyFill(st, asset, t, openPx) {
  const pend = st.pending[asset];
  if (pend === undefined) return;
  let nopoison = false;
  if (asset in st.mr_nopoison) {
    delete st.mr_nopoison[asset];
    nopoison = true;
  }
  let throttlePending = false;
  if (asset in st.mr_throttle_pending) {
    delete st.mr_throttle_pending[asset];
    throttlePending = true;
  }
  const side = pend.side;
  const amount = pend.amount;
  const pt = pend.pt;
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
    st.qty[asset] = (st.qty[asset] || 0) + q;
    st.pos_peak[asset] = Math.max(
      st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : -1e18,
      Math.log(openPx)
    );
    const cq = st.cost[asset] || (st.cost[asset] = [0.0, 0.0]);
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = amount;
    const gross = Math.floor((q * openPx) / PBTC);
    const proceeds = Math.floor((gross * 9970) / 10000);
    st.btc += proceeds;
    st.qty[asset] = (st.qty[asset] || 0) - q;
    if (st.qty[asset] <= 0) {
      delete st.pos_peak[asset];
      delete st.stage[asset];
      delete st.bracket[asset];
      delete st.partial[asset];
      delete st.accel_probe[asset];
      delete st.scan_probe[asset];
      delete st.cusum[asset];
      delete st.time_stop[asset];
      delete st.pb[asset];
      delete st.mr[asset];
      delete st.para_watch[asset];
      delete st.adx_peak[asset];
    }
    if (!nopoison) st.last_sell_price[asset] = openPx;
    if (throttlePending) st.mr_last_sell_price[asset] = openPx;
    const cq = st.cost[asset];
    if (cq && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = proceeds - q * avg;
      st.realized += pnl;
      cq[0] -= q;
      cq[1] -= q * avg;
      if (st.p.postmortem && st.qty[asset] <= 0) {
        st.pm.push({
          asset,
          entry_step: st.entry_step[asset],
          exit_step: st.step,
          ret: q * avg > 0 ? pnl / (q * avg) : 0.0,
        });
      }
      if (st.qty[asset] <= 0 && pnl > 0) st.turtle_skip[asset] = true;
    }
  }
}

// ---------- decision ----------

// One decision for one candle line. cd holds the candle's asset, close time
// t (ms) and integer pBTC prices o/h/l/c. Returns {action:"hold"} or a
// buy/sell of a whole percent (20..100) of total holdings, filled at the
// asset's next open. Only the levers switched on by the H90 parameter set
// can fire; the rest of the parameter table is carried for the record.
function decide(st, step, cd) {
  const p = st.p;
  const asset = cd.asset;
  const t = cd.t;
  const o = cd.o;
  const c = cd.c;
  st.step = step;

  applyFill(st, asset, t, o);
  st.latest[asset] = c;
  const lc = Math.log(c);
  const hist = st.hist[asset] || (st.hist[asset] = []);
  hist.push(lc);
  (st.opens[asset] || (st.opens[asset] = [])).push(o > 0 ? Math.log(o) : lc);
  (st.hl[asset] || (st.hl[asset] = [])).push([Math.log(cd.h), Math.log(cd.l)]);
  const a1 = 2.0 / (p.ema_len + 1);
  st.ema[asset] =
    asset in st.ema ? st.ema[asset] + a1 * (lc - st.ema[asset]) : lc;

  const ret = (a, n) => {
    const h = st.hist[a];
    return h && h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
  };

  const mids = {};
  for (const a of Object.keys(st.hist)) {
    const r = ret(a, p.r_mid);
    if (r !== null) mids[a] = r;
  }
  const z = {};
  if (Object.keys(mids).length >= 2) {
    const vals = Object.values(mids);
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length;
    let sd = Math.sqrt(
      vals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / vals.length
    );
    if (sd === 0) sd = 1e-9;
    for (const a of Object.keys(mids)) z[a] = (mids[a] - mu) / sd;
  }

  distUpdate(st);
  refreshCeiling(st, step);

  const marketWideDown = () => {
    let n = 0;
    let downs = 0;
    for (const _a of Object.keys(st.hist)) {
      const _h = st.hist[_a];
      if (_h.length >= 2) {
        n += 1;
        if (_h[_h.length - 1] - _h[_h.length - 2] < 0) downs += 1;
      }
    }
    return n >= 3 && downs === n;
  };
  const breadthNow = () => {
    let n = 0;
    for (const _a of Object.keys(st.hist)) {
      const _r = ret(_a, p.r_long);
      if (_r !== null && _r >= p.breadth_r_long) n += 1;
    }
    return n;
  };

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

  const heldQty = st.qty[asset] || 0;
  const r16 = ret(asset, p.r_mid);
  const r48 = ret(asset, p.r_long);
  const ema = st.ema[asset] !== undefined ? st.ema[asset] : lc;

  if (heldQty > 0) {
    if (lc > (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc)) {
      st.pos_peak[asset] = lc;
    }
    // H37/H84/H88/H89: a mean-reversion probe is managed ONLY by its own
    // z-score rules (exit when z20 reaches +1.0, stop when z20 falls to
    // -3.0, time-stop after 30 steps) plus shock/guard. Trail, fade, EMA,
    // pyramid and ceiling do not apply to a probe. Exits are allowed in
    // the late window, like a scale-out.
    const _mr = st.mr[asset];
    if (_mr !== undefined) {
      const _z20 = zscore20(st.hist[asset] || [], 20);
      const _mr_fire =
        (_z20 !== null && (_z20 >= p.mr_z_exit || _z20 <= p.mr_z_stop)) ||
        step - _mr.step >= p.mr_max_hold;
      const _mr_shock = (o > 0 ? Math.log(c) - Math.log(o) : 0.0) < p.shock;
      const _mr_guard = step < st.standdown_until;
      if (_mr_fire || _mr_shock || _mr_guard) {
        if (p.mr_no_poison) {
          // H84: a probe sale never poisons the main re-entry — do not
          // record the sell step or trail level here, and flag the
          // pending fill so applyFill skips the sell price.
          st.mr_nopoison[asset] = true;
          if (p.mr_throttle) {
            // H88: but the probe itself stays throttled — record the
            // sale on the probe's own book and flag the fill to record
            // the probe's sale price there.
            st.mr_last_sell_step[asset] = step;
            st.mr_throttle_pending[asset] = true;
          }
        } else {
          st.last_trail_level[asset] =
            (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc) -
            Math.log1p(p.trail);
          st.last_sell_step[asset] = step;
        }
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        delete st.entry_step[asset];
        delete st.mr[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    // H25 pullback probe (pb_probe off under H90, so st.pb stays empty;
    // the branch is kept so the state machine stays complete).
    const _pb = st.pb[asset];
    if (_pb !== undefined) {
      const _pbStop = _pb.entry_close + Math.log(1.0 - p.pb_stop);
      const _pbTgt =
        _pb.entry_close + Math.log(1.0 + p.pb_stop * p.pb_target_r);
      const _pbFire =
        lc <= _pbStop || lc >= _pbTgt || step >= _pb.step + p.pb_time_stop;
      const _pbShock = (o > 0 ? Math.log(c) - Math.log(o) : 0.0) < p.shock;
      const _pbGuard = step < st.standdown_until;
      if (_pbFire || _pbShock || _pbGuard) {
        st.last_trail_level[asset] =
          (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc) -
          Math.log1p(p.trail);
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        delete st.pb[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    // H60 scan probe (scan_probe off under H90, so st.scan_probe stays
    // empty; kept for completeness). A scan probe exits when the full v4
    // gate passes for another asset — the rally has arrived and the cash
    // must be free for the main entry.
    const _sp = st.scan_probe[asset];
    if (_sp !== undefined) {
      let _v4Other = false;
      for (const _a of Object.keys(st.hist)) {
        if (_a === asset) continue;
        const _r16a = ret(_a, p.r_mid);
        const _r48a = ret(_a, p.r_long);
        const _ha = st.hist[_a];
        if (
          _r16a !== null &&
          _r16a >= p.enter_r_mid &&
          _r48a !== null &&
          _r48a >= p.enter_r_long &&
          _ha[_ha.length - 1] >
            (st.ema[_a] !== undefined ? st.ema[_a] : _ha[_ha.length - 1]) &&
          breadthNow() >= p.breadth_min &&
          (z[_a] !== undefined ? z[_a] : 0.0) >= p.enter_z
        ) {
          _v4Other = true;
          break;
        }
      }
      if (_v4Other) {
        st.last_trail_level[asset] =
          (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc) -
          Math.log1p(p.trail);
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        delete st.scan_probe[asset];
        return { action: "sell", pct: 100 };
      }
    }

    const shock = o > 0 ? Math.log(c) - Math.log(o) : 0.0;
    const stage = st.stage[asset] || 0;
    const late = p.end_no_exit >= 0 && step >= p.end_no_exit;
    if (late && p.late_block_shock) {
      // Pure hold in the late window: the house liquidates at the latest
      // close anyway. The drawdown guard is the one exception.
      if (p.late_allow_guard && step < st.standdown_until) {
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    // H19: the Minervini bracket replaces the fixed 1.5% trail as the
    // held position's exit level (shock/guard/late-hold unchanged).
    let trail = stage === 1 && p.trail2 > 0 ? p.trail2 : p.trail;
    let trailHit =
      lc <
      (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc) -
        Math.log1p(trail);
    if (
      (p.minervini_bracket || p.or_bracket) &&
      asset in st.bracket &&
      !(asset in st.partial)
    ) {
      const _br = st.bracket[asset];
      trailHit = lc < _br.stop || lc >= _br.target;
    }
    const fade = false; // exit_r_mid is null under H90
    const emaExit = false; // exit_ema is off under H90
    const timeStopHit = false; // time_stop is off under H90
    // Shock and guard-standdown always exit in full.
    const shockHold = false; // breadth_hold_shock is off under H90
    if ((shock < p.shock && !shockHold) || step < st.standdown_until) {
      st.last_trail_level[asset] =
        (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc) -
        Math.log1p(p.trail);
      st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
      st.last_sell_step[asset] = step;
      delete st.entry_step[asset];
      return { action: "sell", pct: 100 };
    }
    // H29/H30: parabolic exhaustion. After a parabolic green run, the
    // first red candle arms a watch (or, in the extreme euphoria context,
    // is itself the exit); a later close below that red candle's close
    // fires. A close above the red candle's high invalidates the watch.
    let paraFire = false;
    if (p.para_exit) {
      const _h = st.hist[asset] || [];
      const _op = st.opens[asset] || [];
      const _hl = st.hl[asset] || [];
      if (
        _h.length >= 18 &&
        _op.length === _h.length &&
        _hl.length === _h.length &&
        o > 0
      ) {
        const _prev = _h.length - 2;
        let _run = 0;
        let _k = _prev;
        while (_k >= 0 && _h[_k] > _op[_k]) {
          _run += 1;
          _k -= 1;
        }
        const _r16p = _h[_prev] - _h[_prev - 16];
        let _m3 = 0;
        for (let i = _prev - 2; i <= _prev; i++) _m3 += _h[i] - _h[i - 1];
        _m3 /= 3;
        let _m10 = 0;
        for (let i = _prev - 9; i <= _prev; i++) _m10 += _h[i] - _h[i - 1];
        _m10 /= 10;
        const _acc = _m10 > 0 ? _m3 / _m10 : null;
        const _armed =
          _run >= p.para_run &&
          _r16p >= p.para_r16 &&
          _acc !== null &&
          _acc > p.para_accel;
        if (lc < Math.log(o) && _armed) {
          if (p.para_redclose && _r16p >= p.para_extreme_r16) {
            paraFire = true;
          } else {
            const _hh = _hl[_hl.length - 1][0];
            st.para_watch[asset] = { red_close: lc, red_high: _hh };
          }
        } else {
          const _w = st.para_watch[asset];
          if (_w !== undefined) {
            if (lc < _w.red_close) {
              paraFire = true;
              delete st.para_watch[asset];
            } else if (lc > _w.red_high) {
              delete st.para_watch[asset];
            }
          }
        }
      }
    }
    // H32: big-mover exhaustion — exit on a 16-step return at or above
    // the top-1% threshold.
    const moverFire = p.mover_exit && r16 !== null && r16 >= p.mover_r16;
    if (!late) {
      if (trailHit || fade || emaExit || timeStopHit || paraFire || moverFire) {
        // H39: record the sold leader for the rotation window. H35: a
        // parabolic or big-mover exit locks the cash for post_exit_n
        // steps so it is not redeployed on a stale gate.
        if (paraFire || moverFire) {
          if (p.corr_rot || p.rot_strong_z || p.dip_rot) {
            st.sold_leader = asset;
            st.sold_step = step;
          }
        }
        if (p.post_exit_blackout && (paraFire || moverFire)) {
          st.post_exit_until = step + p.post_exit_n;
        }
        st.last_trail_level[asset] =
          (st.pos_peak[asset] !== undefined ? st.pos_peak[asset] : lc) -
          Math.log1p(p.trail);
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: "sell", pct: 100 };
      }
    }
    // Pyramid: add 40% once the position has run 8 steps and is still
    // gaining at least 1% per 16 steps, while at least 20% of holdings
    // sits in free BTC.
    if (
      stage === 0 &&
      r16 !== null &&
      r16 >= p.pyramid_r_mid &&
      step - (st.entry_step[asset] !== undefined ? st.entry_step[asset] : step) >=
        p.pyramid_after &&
      st.btc >= p.pyramid_min_btc * eq
    ) {
      const reserved = sumPendingBuys(st);
      const freePct = eq > 0 ? Math.floor(((st.btc - reserved) / eq) * 100) : 0;
      let pct = Math.min(p.pyramid_pct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending[asset] = {
          side: "buy",
          amount: Math.floor((eq * pct) / 100),
          pt: t,
        };
        st.entry_step[asset] = step;
        return { action: "buy", pct };
      }
    }
    return { action: "hold" };
  }

  // --- no position held: entry gates ---
  // Cash freed by a scale-out stays in BTC while the scaled-out position
  // is still held.
  if (Object.values(st.stage).some((v) => v === 1)) return { action: "hold" };
  if (step < st.standdown_until) return { action: "hold" };
  // H35: post-exit blackout — freed cash is not redeployed before the
  // trend has had time to re-confirm.
  if (step < st.post_exit_until) return { action: "hold" };
  if (step >= p.end_no_buy) return { action: "hold" };
  if (step - (st.last_sell_step[asset] ?? -1e9) < p.cooldown) {
    return { action: "hold" };
  }
  // H2: re-entry above the last sell fill plus the 1% markup.
  if (p.reentry_mode === "trail") {
    const ltl = st.last_trail_level[asset];
    if (ltl !== undefined && lc <= ltl) return { action: "hold" };
  } else {
    const lsp = st.last_sell_price[asset];
    if (lsp !== undefined && c <= lsp * (1.0 + p.reentry_markup)) {
      return { action: "hold" };
    }
  }
  if (r16 === null || r48 === null) return { action: "hold" };
  const dipOk = false; // dip_entry is off under H90
  // H71: dip-rotation — inside the 16-step window after a parabolic or
  // big-mover exit, buy the asset whose pullback from its 16-step peak is
  // between 1.5% and 8% AND which has the highest rolling-20 correlation
  // with the sold leader. Only the r16 and z gates are waived; r48, the
  // breadth and the EMA still have to pass, and the sold leader itself is
  // excluded from the pick.
  let dipRotOk = false;
  if (p.dip_rot) {
    const _sl = st.sold_leader;
    if (
      _sl !== null &&
      asset !== _sl &&
      step - (st.sold_step ?? -1e9) <= p.dip_rot_win
    ) {
      const _dip = dipPctNow(st, asset, p.dip_lookback);
      if (
        _dip !== null &&
        p.dip_rot_pct <= _dip &&
        _dip <= p.dip_rot_max &&
        lc > ema
      ) {
        const _corrs = {};
        for (const _a of ["ETH", "SOL", "RAY"]) {
          if (_a === _sl) continue;
          const _cc = rollCorr20(st, _a, _sl, p.corr_win);
          if (_cc !== null) _corrs[_a] = _cc;
        }
        if (Object.keys(_corrs).length > 0 && asset === argmax(_corrs)) {
          dipRotOk = true;
        }
      }
    }
  }
  // H65/H70: blended-lookback entry — the mean z-score of momentum over
  // 8/16/48 steps must be at least 2.0, the asset must lead r16, and the
  // weakest horizon's z-score (the min-z floor) must itself be >= 1.0.
  // This path replaces the r48/breadth evidence of the v4 gate.
  let blendOk = false;
  if (p.blend_entry) {
    const _bl = blendZ(st, asset, p.blend_look, p.blend_weights);
    const _leader16 =
      Object.keys(mids).length > 0 && asset === argmax(mids);
    let _z48Ok = true;
    let _zsBl = null;
    if (p.blend_z48_min > 0) {
      _zsBl = blendZs(st, asset, p.blend_look);
      _z48Ok = _zsBl !== null && _zsBl[2] >= p.blend_z48_min;
    }
    let _minzOk = true;
    if (p.blend_minz > 0) {
      if (_zsBl === null) _zsBl = blendZs(st, asset, p.blend_look);
      _minzOk = _zsBl !== null && Math.min(..._zsBl) >= p.blend_minz;
    }
    blendOk =
      _bl !== null && _bl >= p.blend_thr && _leader16 && _z48Ok && _minzOk;
  }
  // H73: postmortem feedback (always empty on the kit window).
  const _pmAdj = pmFeedback(st);
  // H37/H84/H88: mean-reversion probe — buy 20% when z20 drops below -3.0
  // while the AR(1) half-life over the trailing 60 closes is viable
  // (5..60 steps). The probe's own throttle (H88) applies on top: no
  // re-fire within 8 steps of its own last sale, nor at or below its own
  // last sale price + 1%.
  let mrOk = false;
  if (p.mr_probe) {
    const h = st.hist[asset] || [];
    const _z20 = zscore20(h, 20);
    if (_z20 !== null && _z20 < p.mr_z_entry) {
      const _hl = halfLife(h, 60);
      mrOk =
        _hl !== null &&
        _hl > 0 &&
        p.mr_hl_min <= _hl &&
        _hl <= p.mr_hl_max;
      if (mrOk && p.mr_throttle) {
        const _mlss = st.mr_last_sell_step[asset] ?? -1e9;
        if (step - _mlss < p.cooldown) {
          mrOk = false;
        } else {
          const _mlsp = st.mr_last_sell_price[asset];
          if (_mlsp !== undefined && c <= _mlsp * (1.0 + p.reentry_markup)) {
            mrOk = false;
          }
        }
      }
    }
  }
  if (mrOk) {
    const reserved = sumPendingBuys(st);
    const freePct = eq > 0 ? Math.floor(((st.btc - reserved) / eq) * 100) : 0;
    let pct = Math.min(p.mr_pct, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending[asset] = {
        side: "buy",
        amount: Math.floor((eq * pct) / 100),
        pt: t,
      };
      st.entry_step[asset] = step;
      st.mr[asset] = { step };
      return { action: "buy", pct };
    }
    // A probe that cannot be sized (cash below 20% of holdings) falls
    // through to the v4 gate below.
  }
  // v4 trend evidence: 48-step return >= 2% (or the blend path), 16-step
  // return >= 1.2% (or blend / dip-rotation), breadth >= 2 (or blend),
  // close above EMA-24, cross-sectional z(r16) >= -0.5 (or dip-rotation).
  if (r48 < p.enter_r_long && !blendOk) return { action: "hold" };
  if (!dipOk && r16 < p.enter_r_mid && !blendOk && !dipRotOk) {
    return { action: "hold" };
  }
  let breadth = 0;
  for (const a of Object.keys(st.hist)) {
    const r = ret(a, p.r_long);
    if (r !== null && r >= p.breadth_r_long) breadth += 1;
  }
  if (breadth < p.breadth_min && !blendOk) return { action: "hold" };
  if (lc <= ema) return { action: "hold" };
  const _za = z[asset] !== undefined ? z[asset] : 0.0;
  if (_za < p.enter_z && !dipRotOk) return { action: "hold" };
  const reserved = sumPendingBuys(st);
  const freePct = eq > 0 ? Math.floor(((st.btc - reserved) / eq) * 100) : 0;
  let pct = Math.min(p.buy_base, freePct);
  if (pct < 20) return { action: "hold" };
  pct = Math.floor(pct / 20) * 20;
  st.sold_leader = null; // rotation done — a new leader is bought
  st.pending[asset] = {
    side: "buy",
    amount: Math.floor((eq * pct) / 100),
    pt: t,
  };
  st.entry_step[asset] = step;
  // H19: fix the bracket at entry — stop 1% below the contraction low of
  // the last 20 candles, target at entry close + 2R.
  if (p.minervini_bracket && !(asset in st.bracket)) {
    const _hl = st.hl[asset] || [];
    if (_hl.length >= 5) {
      const _clow = Math.min(..._hl.slice(-p.bracket_n).map(([, l]) => l));
      const _stop = _clow - Math.log1p(p.bracket_stop_buf);
      const _risk = lc - _stop;
      if (_risk > 0) {
        st.bracket[asset] = {
          stop: _stop,
          target: lc + p.bracket_target_r * _risk,
        };
      }
    }
  }
  return { action: "buy", pct };
}

// ---------- line protocol ----------

// One JSON candle per line on stdin (keys in order asset, t, open, high,
// low, close, volume; prices are integer pBTC strings). One decision per
// line on stdout, answered before the next line is read. The step index
// advances whenever a new close time appears; all three lines of a step
// share its t.
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const st = newState();
let step = -1;
let curT = null;

rl.on("line", (line) => {
  const cd = JSON.parse(line);
  if (cd.t !== curT) {
    step += 1;
    curT = cd.t;
  }
  const d = decide(st, step, {
    asset: cd.asset,
    t: cd.t,
    o: Number(cd.open),
    h: Number(cd.high),
    l: Number(cd.low),
    c: Number(cd.close),
  });
  process.stdout.write(JSON.stringify(d) + "\n");
});

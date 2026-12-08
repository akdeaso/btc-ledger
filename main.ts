// BTC Ledger v11-repair: re-authored H71 dip-rotation in the primary session.
// Strategy: multi-horizon trend rider (v10: blended-lookback entry, EMA-24,
// 80% buys, pyramid, Minervini bracket, para/mover exits, H35 post-exit
// blackout) + H71 dip-rotation: after a para/mover exit, inside a 16-step
// window, buy the asset whose 16-step peak pullback is in [1.5%, 8%] AND
// which has the HIGHEST rolling-20 correlation vs the sold leader, with
// r48 >= 2% and close > EMA-24 (z waived for the pick only; the sold leader
// is excluded; the H35 blackout still applies first).
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: one closed 15-minute candle per line, quoted in BTC:
//       {"asset":"ETH","t":<close, ms since the epoch>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//     Each 15-minute step sends one line per asset in the order ETH, SOL, RAY.
//   - Out: exactly one decision per input line, for that line's asset:
//       {"action":"hold"}  |  {"action":"buy","pct":N}  |  {"action":"sell","pct":N}
//     N a whole number 20 to 100. Any other answer counts as a hold.
//   - Read lines until end of input, then exit.
//
// H71 hypothesis (iteration 27): the rotation leg after a parabolic top is
// a dip, not a fresh breakout — the next leader pulls back 1.5-8% from its
// 16-step peak while staying correlated with the sold leader (momentum
// spillover, not diversification: the HIGHEST corr pick, opposite of H39).
// Diagnosis that separates step 253 from 254 without new tuned thresholds:
// SOL dip 253 = 1.01% (no fire) vs 254 = 1.68% (fire); ETH dip 254 = 1.53%
// but ETH is not the corr pick (ETH-RAY 0.14 vs SOL-RAY 0.53 at 253).
// Plumbing fix included: sold_leader/sold_step are now recorded whenever
// dip_rot is on, so the rotation window can fire at all (before the fix the
// rotation never fired and the run was identical to v10).
//
// An order decided on an asset's line fills at the open of that asset's next
// candle (t + 15 minutes); when the next line is later the order was rejected
// and nothing changed. Prices are compared as integers where the engine does,
// and all log-domain math is float64, mirroring the reference implementation.

const STEP_MS = 15 * 60_000;
const PBTC = 1e12;
const HOLD = { action: 'hold' } as const;

// V11 parameters: V4 base (buy_base 100, exit_r_mid off, exit_ema off,
// end_no_exit 264, late_block_shock + late_allow_guard) + para_exit +
// para_redclose (V7) + minervini_bracket (V8) + mover_exit +
// post_exit_blackout (V9) + blend_entry (V10) + dip_rot (V11, H71).
// Every other hypothesis lever is off under V11.
const P = {
  ema_len: 24, r_mid: 16, r_long: 48,
  enter_r_mid: 0.012, enter_r_long: 0.02, enter_z: -0.5,
  buy_base: 100,
  pyramid_after: 8, pyramid_r_mid: 0.010, pyramid_pct: 40, pyramid_min_btc: 0.20,
  trail: 0.015, trail2: 0.0, stage_sell_pct: 0,
  exit_r_mid: null as number | null, exit_ema: false,
  shock: -0.015, guard_dd: 0.025, guard_cooldown: 8,
  cooldown: 8, reentry_markup: 0.01, reentry_mode: 'markup',
  loss_budget: 0.02, loss_cooldown: 48,
  breadth_r_long: 0.015, breadth_min: 2,
  end_no_buy: 280, end_no_exit: 264, late_block_shock: true, late_allow_guard: true,
  strongest_only: false,
  para_exit: true, para_run: 3, para_r16: 0.03, para_accel: 1.0,
  para_redclose: true, para_extreme_r16: 0.06,
  mover_exit: true, mover_r16: 0.07,
  post_exit_blackout: true, post_exit_n: 3,
  minervini_bracket: true, bracket_n: 20, bracket_stop_buf: 0.01, bracket_target_r: 2.0,
  blend_entry: true, blend_look: 48, blend_thr: 2.0,
  dip_rot: true, dip_rot_pct: 0.015, dip_rot_max: 0.08, dip_rot_win: 16,
  dip_lookback: 16, corr_win: 20, corr_rot_win: 16,
  take_profit: 0.0, take_profit_pct: 50,
  dist_thr: 0.003, dist_inv: 0.05, dist_exp: 25,
  exposure_ceiling: false,
};

function newState(): any {
  return {
    hist: {}, hl: {}, ema: {}, opens: {},
    btc: PBTC, qty: {}, pending: {}, latest: {},
    peak: PBTC, standdown_until: -1, guard_latched: false,
    last_sell_step: {}, last_sell_price: {}, cost: {}, realized: 0.0,
    entry_step: {}, pos_peak: {}, last_trail_level: {},
    bracket: {}, time_stop: {}, split: null,
    ftd_step: null, ceiling_comp: 100, ceiling_step: -1,
    stage: {}, pb: {}, mr: {}, accel_probe: {}, scan_probe: {}, cusum: {},
    turtle_skip: {}, para_watch: {}, adx_peak: {}, post_exit_until: -1,
    partial: {}, sold_leader: null, sold_step: -1,
    dd_list: [], basket: [], dd_last_k: -1,
    kalman: {}, kalman_z: {}, step: 0,
  };
}

// Python float // (floor division), bit-faithful for the magnitudes used.
function pyFloorDiv(x: number, y: number): number {
  const m = x % y;
  let d = (x - m) / y;
  if (m !== 0 && ((m < 0) !== (y < 0))) d -= 1;
  return d;
}

function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

// First maximum wins on ties, like Python max() over a dict.
function maxKey(obj: Record<string, number>): string {
  let best = '';
  let bestV = -Infinity;
  for (const k of Object.keys(obj)) {
    if (obj[k] > bestV) { bestV = obj[k]; best = k; }
  }
  return best;
}

function ret(st: any, a: string, n: number): number | null {
  const h: number[] = st.hist[a] ?? [];
  return h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
}

function equity(st: any): number {
  let e = st.btc;
  for (const a of Object.keys(st.qty)) {
    const q = st.qty[a];
    if (q > 0) e += (q * st.latest[a]) / PBTC;
  }
  return e;
}

function reservedBuy(st: any): number {
  let s = 0;
  for (const v of Object.values(st.pending) as Array<{ side: string; amount: number; t: number }>) {
    if (v.side === 'buy') s += v.amount;
  }
  return s;
}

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

// Apply the fill of the order decided on this asset's previous line: it
// fills at this candle's open only when this is the very next step,
// otherwise the order was rejected and the pending entry is dropped.
function applyFill(st: any, asset: string, t: number, openPx: number): void {
  const pend = st.pending[asset];
  if (pend === undefined) return;
  if (t !== pend.t + STEP_MS) { delete st.pending[asset]; return; }
  delete st.pending[asset];
  if (pend.side === 'buy') {
    const spend = pend.amount;
    const q = pyFloorDiv(pyFloorDiv(spend * 9970, 10000) * PBTC, openPx);
    if (q <= 0) return;
    st.btc -= spend;
    st.qty[asset] = (st.qty[asset] ?? 0) + q;
    st.pos_peak[asset] = Math.max(st.pos_peak[asset] ?? -1e18, Math.log(openPx));
    const cq = st.cost[asset] ?? (st.cost[asset] = [0.0, 0.0]);
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = pend.amount;
    const gross = pyFloorDiv(q * openPx, PBTC);
    const proceeds = pyFloorDiv(gross * 9970, 10000);
    st.btc += proceeds;
    st.qty[asset] = (st.qty[asset] ?? 0) - q;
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
    st.last_sell_price[asset] = openPx;
    const cq = st.cost[asset];
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = proceeds - q * avg;
      st.realized += pnl;
      cq[0] -= q;
      cq[1] -= q * avg;
      // H64 Turtle skip rule: a fully closed profitable trade arms one skip.
      if (st.qty[asset] <= 0 && pnl > 0) st.turtle_skip[asset] = true;
    }
  }
}

// H33 distribution-day list (IBD): maintained every aligned step even though
// the dist exit itself is off under V11, so the state stays faithful.
function distUpdate(st: any): void {
  const hist = st.hist;
  if (!('ETH' in hist && 'SOL' in hist && 'RAY' in hist)) return;
  const k = Math.min(hist.ETH.length, hist.SOL.length, hist.RAY.length) - 1;
  if (k <= st.dd_last_k) return;
  for (let kk = st.dd_last_k + 1; kk <= k; kk++) {
    const b = (hist.ETH[kk] + hist.SOL[kk] + hist.RAY[kk]) / 3.0;
    st.basket.push(b);
    if (kk >= 1 && ['ETH', 'SOL', 'RAY'].every((a) => hist[a][kk] - hist[a][kk - 1] <= -P.dist_thr)) {
      st.dd_list.push([kk, b]);
    }
  }
  st.dd_last_k = k;
  const keep: Array<[number, number]> = [];
  for (const [d, bc] of st.dd_list as Array<[number, number]>) {
    if (k - d > P.dist_exp) continue;
    const after = st.basket.slice(d + 1, k + 1) as number[];
    if (after.length > 0 && Math.max(...after) - bc >= Math.log1p(P.dist_inv)) continue;
    keep.push([d, bc]);
  }
  st.dd_list = keep;
}

// H22 exposure ceiling is OFF under V11: the composite is never refreshed.
function refreshCeiling(st: any, step: number): void {
  if (!P.exposure_ceiling) return;
}

// H71 peak-to-trough pullback depth from the peak close of the last
// `lookback` closes. Null when not enough data.
function dipPctNow(st: any, asset: string, lookback: number): number | null {
  const h: number[] = st.hist[asset] ?? [];
  if (h.length < 2) return null;
  const lb = h.length >= lookback ? h.slice(-lookback) : h;
  let mx = -Infinity;
  for (const v of lb) if (v > mx) mx = v;
  return 1.0 - Math.exp(h[h.length - 1] - mx);
}

// H39 rolling Pearson correlation of 1-step log returns, window w, aligned
// to the last index both assets share (a line not yet processed this step
// lags by one, exactly like the other features).
function rollCorr20(st: any, a: string, b: string, w: number): number | null {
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
  const mx = sum(ra) / n;
  const my = sum(rb) / n;
  let sxx = 0;
  for (const x of ra) sxx += (x - mx) * (x - mx);
  let syy = 0;
  for (const y of rb) syy += (y - my) * (y - my);
  if (sxx === 0 || syy === 0) return null;
  let sxy = 0;
  for (let i = 0; i < n; i++) sxy += (ra[i] - mx) * (rb[i] - my);
  return sxy / Math.sqrt(sxx * syy);
}

// H65 blended lookback: z-scores of 8/16/48-step momentum, each against the
// trailing `look` values of the same-horizon return.
function blendZs(st: any, asset: string, look: number): number[] | null {
  const h: number[] = st.hist[asset] ?? [];
  if (h.length < look + 48) return null;
  const zs: number[] = [];
  for (const n of [8, 16, 48]) {
    const vals: number[] = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    const mu = sum(vals) / vals.length;
    let sd = Math.sqrt(sum(vals.map((v) => (v - mu) * (v - mu))) / vals.length);
    if (sd === 0) sd = 1e-9;
    zs.push((h[h.length - 1] - h[h.length - 1 - n] - mu) / sd);
  }
  return zs;
}

function blendZ(st: any, asset: string, look: number, weights: number[] | null): number | null {
  const zs = blendZs(st, asset, look);
  if (zs === null) return null;
  const w = weights ?? [1 / 3, 1 / 3, 1 / 3];
  let s = 0;
  for (let i = 0; i < zs.length; i++) s += w[i] * zs[i];
  return s;
}

function decide(st: any, step: number, cd: any): any {
  const p = P;
  const asset: string = cd.asset;
  const t: number = cd.t;
  const o: number = Number(cd.open);
  const c: number = Number(cd.close);
  st.step = step;

  applyFill(st, asset, t, o);
  st.latest[asset] = c;
  const lc = Math.log(c);
  const hist: number[] = (st.hist[asset] ??= []);
  hist.push(lc);
  const opens: number[] = (st.opens[asset] ??= []);
  opens.push(o > 0 ? Math.log(o) : lc);
  const hl: Array<[number, number]> = (st.hl[asset] ??= []);
  hl.push([Math.log(Number(cd.high)), Math.log(Number(cd.low))]);
  const a1 = 2.0 / (p.ema_len + 1);
  st.ema[asset] = asset in st.ema ? st.ema[asset] + a1 * (lc - st.ema[asset]) : lc;

  const mids: Record<string, number> = {};
  for (const a of Object.keys(st.hist)) {
    const r = ret(st, a, p.r_mid);
    if (r !== null) mids[a] = r;
  }
  const z: Record<string, number> = {};
  if (Object.keys(mids).length >= 2) {
    const vals = Object.values(mids);
    const mu = sum(vals) / vals.length;
    let sd = Math.sqrt(sum(vals.map((v) => (v - mu) * (v - mu))) / vals.length);
    if (sd === 0) sd = 1e-9;
    for (const a of Object.keys(mids)) z[a] = (mids[a] - mu) / sd;
  }

  distUpdate(st);
  refreshCeiling(st, step);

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
    const shock = o > 0 ? Math.log(c) - Math.log(o) : 0.0;
    const stage = st.stage[asset] ?? 0;
    const late = p.end_no_exit >= 0 && step >= p.end_no_exit;
    if (late && p.late_block_shock) {
      // Pure hold in the late window; the drawdown guard is the one exception.
      if (p.late_allow_guard && step < st.standdown_until) {
        st.pending[asset] = { side: 'sell', amount: heldQty, t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: 'sell', pct: 100 };
      }
      return HOLD;
    }
    // Trail 1.5% (trail2 is 0, so no staged second tier); the Minervini
    // bracket replaces it as the main exit while a bracket is live.
    const trail = stage === 1 && p.trail2 > 0 ? p.trail2 : p.trail;
    let trailHit = lc < (st.pos_peak[asset] ?? lc) - Math.log1p(trail);
    if (p.minervini_bracket && st.bracket[asset] !== undefined && !(asset in st.partial)) {
      const br = st.bracket[asset];
      trailHit = lc < br.stop || lc >= br.target;
    }
    // Shock and guard-standdown always exit in full. (fade/EMA/time-stop
    // exits are off under V11: exit_r_mid is null, exit_ema false.)
    if (shock < p.shock || step < st.standdown_until) {
      st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(p.trail);
      st.pending[asset] = { side: 'sell', amount: heldQty, t };
      st.last_sell_step[asset] = step;
      delete st.entry_step[asset];
      return { action: 'sell', pct: 100 };
    }
    // H29/H30 parabolic exhaustion: first red close after a green run, then
    // a close breaking that red candle's close. In the extreme (Euphoria)
    // phase the red close itself is the exit. The parabolic context is
    // judged on the step BEFORE the running candle.
    let paraFire = false;
    if (p.para_exit) {
      const h = st.hist[asset] ?? [];
      const op = st.opens[asset] ?? [];
      const hlArr = st.hl[asset] ?? [];
      if (h.length >= 18 && op.length === h.length && hlArr.length === h.length && o > 0) {
        const prev = h.length - 2;
        let run = 0;
        let k = prev;
        while (k >= 0 && h[k] > op[k]) { run += 1; k -= 1; }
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
            const [hh] = hlArr[hlArr.length - 1];
            st.para_watch[asset] = { red_close: lc, red_high: hh };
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
    // H32 big-mover exhaustion exit: r16 at or above the top-1% event level.
    const moverFire = r16 !== null && r16 >= p.mover_r16;
    if (!late) {
      if (trailHit || paraFire || moverFire) {
        // Para/mover exits are parabolic tops: record the sold leader for
        // the H71 rotation window and lock the cash for the H35 blackout.
        if (paraFire || moverFire) {
          st.sold_leader = asset;
          st.sold_step = step;
        }
        if (p.post_exit_blackout && (paraFire || moverFire)) {
          st.post_exit_until = step + p.post_exit_n;
        }
        st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(p.trail);
        st.pending[asset] = { side: 'sell', amount: heldQty, t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: 'sell', pct: 100 };
      }
    }
    // Pyramid: add 40% after 8 steps when the 16-step return is still
    // >= 1% and the BTC balance covers at least 20% of equity.
    if (
      stage === 0 &&
      r16 !== null && r16 >= p.pyramid_r_mid &&
      step - (st.entry_step[asset] ?? step) >= p.pyramid_after &&
      st.btc >= p.pyramid_min_btc * eq
    ) {
      const reserved = reservedBuy(st);
      const freePct = eq > 0 ? Math.trunc((st.btc - reserved) / eq * 100) : 0;
      let pct = Math.min(p.pyramid_pct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending[asset] = { side: 'buy', amount: pyFloorDiv(eq * pct, 100), t };
        st.entry_step[asset] = step;
        return { action: 'buy', pct };
      }
    }
    return HOLD;
  }

  // No position in this asset: scale-out cash stays in BTC while a staged
  // position is still held (never happens under V11: no staging).
  if (Object.values(st.stage).some((v) => v === 1)) return HOLD;
  if (step < st.standdown_until) return HOLD;
  // H35: blackout after a para/mover exit — free cash is not deployed to a
  // second asset before the trend recovers.
  if (step < st.post_exit_until) return HOLD;
  if (step >= p.end_no_buy) return HOLD;
  if (step - (st.last_sell_step[asset] ?? -1e9) < p.cooldown) return HOLD;
  // H2: re-entry only above the last sell price plus the 1% markup.
  const lsp = st.last_sell_price[asset];
  if (lsp !== undefined && c <= lsp * (1.0 + p.reentry_markup)) return HOLD;
  if (r16 === null || r48 === null) return HOLD;

  // H71 dip-rotation: inside the rotation window after a para/mover exit,
  // buy the asset whose pullback from its 16-step peak is in [1.5%, 8%]
  // AND which is the HIGHEST rolling-20 correlation pick vs the sold
  // leader. dip_rot_ok waives only r16 and z (like the H39 corr pick) —
  // r48 and breadth are NOT waived. The sold leader is excluded; the H35
  // blackout above still applies first.
  let dipRotOk = false;
  if (p.dip_rot) {
    const sl = st.sold_leader;
    if (sl !== null && sl !== undefined && asset !== sl && step - st.sold_step <= p.dip_rot_win) {
      const dip = dipPctNow(st, asset, p.dip_lookback);
      if (dip !== null && dip >= p.dip_rot_pct && dip <= p.dip_rot_max && lc > ema) {
        const corrs: Record<string, number> = {};
        for (const a of ['ETH', 'SOL', 'RAY']) {
          if (a === sl) continue;
          const cc = rollCorr20(st, a, sl, p.corr_win);
          if (cc !== null) corrs[a] = cc;
        }
        if (Object.keys(corrs).length > 0 && asset === maxKey(corrs)) dipRotOk = true;
      }
    }
  }

  // H65 blended lookback: the mean of the 8/16/48-step momentum z-scores
  // must clear 2.0, and the asset must be the r16 leader (line-order guard).
  // This replaces the r48/breadth evidence, like the other alt paths.
  let blendOk = false;
  if (p.blend_entry) {
    const bl = blendZ(st, asset, p.blend_look, null);
    const leader16 = Object.keys(mids).length > 0 && asset === maxKey(mids);
    blendOk = bl !== null && bl >= p.blend_thr && leader16;
  }

  // Main gate (v4): r48 evidence, unless the blend path replaces it.
  // dip_rot does NOT waive r48.
  if (r48 < p.enter_r_long && !blendOk) return HOLD;
  // r16 evidence, unless the blend path or the dip-rotation pick replaces it.
  if (r16 < p.enter_r_mid && !blendOk && !dipRotOk) return HOLD;

  let breadth = 0;
  for (const a of Object.keys(st.hist)) {
    const r = ret(st, a, p.r_long);
    if (r !== null && r >= p.breadth_r_long) breadth += 1;
  }
  // Breadth evidence, unless the blend path replaces it. dip_rot does NOT
  // waive breadth.
  if (breadth < p.breadth_min && !blendOk) return HOLD;
  if (lc <= ema) return HOLD;
  // z evidence, unless the dip-rotation pick waives it (z vs the old sold
  // leader is stale after a rotation).
  if ((z[asset] ?? 0.0) < p.enter_z && !dipRotOk) return HOLD;

  const reserved = reservedBuy(st);
  const freePct = eq > 0 ? Math.trunc((st.btc - reserved) / eq * 100) : 0;
  let pct = Math.min(p.buy_base, freePct);
  if (pct < 20) return HOLD;
  pct = Math.floor(pct / 20) * 20;
  st.sold_leader = null; // H39: rotation done — a new leader is bought
  st.pending[asset] = { side: 'buy', amount: pyFloorDiv(eq * pct, 100), t };
  st.entry_step[asset] = step;
  // H19: set the Minervini bracket at entry — contraction low = lowest low
  // of the last 20 candles (log); stop = low - 1% buffer; target = entry +
  // 2R. The first bracket wins (a pyramid does not reset stop/target).
  if (p.minervini_bracket && st.bracket[asset] === undefined) {
    const hlArr: Array<[number, number]> = st.hl[asset] ?? [];
    if (hlArr.length >= 5) {
      let clow = Infinity;
      for (const [, l] of hlArr.slice(-p.bracket_n)) if (l < clow) clow = l;
      const stop = clow - Math.log1p(p.bracket_stop_buf);
      const risk = lc - stop;
      if (risk > 0) st.bracket[asset] = { stop, target: lc + p.bracket_target_r * risk };
    }
  }
  return { action: 'buy', pct };
}

const st = newState();
let t0: number | null = null;
for await (const line of stdinLines()) {
  let cd: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    cd = JSON.parse(line);
  } catch {
    if (!process.stdout.write(`${JSON.stringify(HOLD)}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
    continue;
  }
  if (
    cd === null || typeof cd !== 'object' ||
    typeof cd.asset !== 'string' ||
    !Number.isSafeInteger(cd.t) ||
    typeof cd.open !== 'string' || typeof cd.close !== 'string' ||
    typeof cd.high !== 'string' || typeof cd.low !== 'string' ||
    !/^[0-9]{1,20}$/.test(cd.open) || !/^[0-9]{1,20}$/.test(cd.close) ||
    !/^[0-9]{1,20}$/.test(cd.high) || !/^[0-9]{1,20}$/.test(cd.low)
  ) {
    if (!process.stdout.write(`${JSON.stringify(HOLD)}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
    continue;
  }
  if (t0 === null) t0 = cd.t as number;
  const step = Math.round(((cd.t as number) - t0) / STEP_MS);
  if (!process.stdout.write(`${JSON.stringify(decide(st, step, cd))}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}

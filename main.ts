// BTC Ledger v9 (enhancement iteration 15): faithful TypeScript translation of
// strat27.py (Python reference) with the v9 parameter set:
//   V4 = {buy_base: 100, exit_r_mid: null, exit_ema: false, end_no_exit: 264,
//         late_block_shock: true, late_allow_guard: true}
//   V8 = V4 + {para_exit: true, para_redclose: true, minervini_bracket: true}
//   v9 = V8 + {mover_exit: true, mover_r16: 0.07, post_exit_blackout: true, post_exit_n: 3}
// Every other lever stays at its strat27.py default (OFF). All decide() branches
// are translated, including ones whose lever is OFF, so the file stays a faithful
// copy of the reference: only the live branches can fire with these parameters.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line on stdin, exactly one
// JSON decision on stdout per line, then stdin closes and the program exits.
// Every amount is an exact integer in pBTC (10^-12 BTC), so all money math is
// BigInt; log-price math is float64, kept in the same operation order as the
// Python reference (CPython float ops are IEEE-754 doubles, as is JS number math).
// A decision fills at the asset's next candle open (t + 15 minutes); the bot
// mirrors its own pending orders exactly as the reference strategy does.

const STEP_MS = 15 * 60_000;
const PBTC = 1000000000000n;

const P_DEFAULT = {
  ema_len: 24,
  r_mid: 16,
  r_long: 48,
  enter_r_mid: 0.012,
  enter_r_long: 0.02,
  enter_z: -0.5,
  buy_base: 80,
  pyramid_after: 8,
  pyramid_r_mid: 0.010,
  pyramid_pct: 40,
  pyramid_min_btc: 0.20,
  trail: 0.015,
  trail2: 0.0,
  stage_sell_pct: 0,
  exit_r_mid: 0.002,
  exit_ema: true,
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
  end_no_exit: -1,
  late_block_shock: false,
  late_allow_guard: false,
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
  vol_band: 0.10,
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
  hammer_lw: 0.40,
  hammer_body_max: 0.35,
  hammer_loc: 0.60,
  hammer_wick_body: 1.5,
  hammer_rec: 0.005,
  hammer_uw_max: 0.35,
  minervini_bracket: false,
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
  conviction_min: 0.70,
  uptrend_gate: false,
  uptrend_min: 60,
  para_exit: false,
  para_r16: 0.03,
  para_run: 3,
  para_accel: 1.0,
  para_redclose: false,
  para_extreme_r16: 0.06,
  mover_exit: false,
  mover_r16: 0.07,
  dist_exit: false,
  dist_thr: 0.003,
  dist_inv: 0.05,
  dist_exp: 25,
  rsi_exit: false,
  rsi_n: 14,
  rsi_thr: 70.0,
  post_exit_blackout: false,
  post_exit_n: 3,
};

// v9 overrides over the defaults above (V4 -> V8 -> v9).
const V9 = {
  buy_base: 100,
  exit_r_mid: null,
  exit_ema: false,
  end_no_exit: 264,
  late_block_shock: true,
  late_allow_guard: true,
  para_exit: true,
  para_redclose: true,
  minervini_bracket: true,
  mover_exit: true,
  mover_r16: 0.07,
  post_exit_blackout: true,
  post_exit_n: 3,
};

const P = { ...P_DEFAULT, ...V9 };

// ---------- numeric helpers (mirror CPython semantics) ----------

// Number of bits of a non-negative BigInt.
function bitLen(n: bigint): number {
  let len = 0;
  let x = n;
  while (x > 0n) {
    x >>= 1n;
    len++;
  }
  return len;
}

// Correctly-rounded float64 of a/b for BigInts a >= 0, b > 0 (what CPython's
// int/int true division returns). Plain Number(a)/Number(b) would double-round.
function fdiv(a: bigint, b: bigint): number {
  if (a === 0n) return 0;
  const ba = bitLen(a);
  const bb = bitLen(b);
  let e: number;
  if (a >= b) {
    const d = ba - bb;
    e = a >= b << BigInt(d) ? d : d - 1;
  } else {
    const d = bb - ba;
    e = (a << BigInt(d)) >= b ? -d : -d - 1;
  }
  const s = 52 - e;
  let num: bigint;
  let den: bigint;
  if (s >= 0) {
    num = a << BigInt(s);
    den = b;
  } else {
    num = a;
    den = b << BigInt(-s);
  }
  let m = num / den;
  const r = num % den;
  const twice = r * 2n;
  if (twice > den || (twice === den && (m & 1n) === 1n)) m += 1n;
  if (m === 1n << 53n) {
    m = 1n << 52n;
    e += 1;
  }
  return Number(m) * 2 ** (e - 52);
}

// Floor division for BigInts (CPython // floors; BigInt / truncates).
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  if (a % b !== 0n && (a < 0n) !== (b < 0n)) return q - 1n;
  return q;
}

// CPython sum() over floats, left to right, starting at 0.
function fsum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

// ---------- reference helpers (strat27.py) ----------

// RSI Wilder over log closes (pandas-ta rsi length=n); null when not enough data.
function rsiWilder(h: number[], n = 14): number | null {
  if (h.length <= n) return null;
  let ag = 0.0;
  let al = 0.0;
  for (let i = 1; i <= n; i++) {
    const d = h[i] - h[i - 1];
    ag += Math.max(d, 0.0);
    al += Math.max(-d, 0.0);
  }
  ag /= n;
  al /= n;
  for (let i = n + 1; i < h.length; i++) {
    const d = h[i] - h[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0.0)) / n;
    al = (al * (n - 1) + Math.max(-d, 0.0)) / n;
  }
  if (al === 0) return 100.0;
  const rs = ag / al;
  return 100.0 - 100.0 / (1.0 + rs);
}

function emaSeries(x: number[], n: number): number[] {
  const a = 2.0 / (n + 1);
  const out: number[] = [x[0]];
  for (const v of x.slice(1)) out.push(out[out.length - 1] + a * (v - out[out.length - 1]));
  return out;
}

// ---------- state ----------

interface Pending {
  side: "buy" | "sell";
  amount: bigint;
  t: number;
}

interface State {
  p: typeof P;
  hist: Map<string, number[]>;
  hl: Map<string, [number, number][]>;
  ema: Map<string, number>;
  btc: bigint;
  qty: Map<string, bigint>;
  pending: Map<string, Pending>;
  latest: Map<string, bigint>;
  peak: number;
  standdownUntil: number;
  guardLatched: boolean;
  lastSellStep: Map<string, number>;
  lastSellPrice: Map<string, bigint>;
  cost: Map<string, [number, number]>;
  realized: number;
  entryStep: Map<string, number>;
  posPeak: Map<string, number>;
  lastTrailLevel: Map<string, number>;
  bracket: Map<string, { stop: number; target: number }>;
  timeStop: Map<string, { deadline: number; entryClose: number }>;
  split: { asset: string; pct: number; until: number } | null;
  ftdStep: number | null;
  ceilingComp: number;
  ceilingStep: number;
  stage: Map<string, number>;
  step: number;
  pb: Map<string, { entryClose: number; step: number }>;
  opens: Map<string, number[]>;
  paraWatch: Map<string, { redClose: number; redHigh: number }>;
  postExitUntil: number;
  ddList: [number, number][];
  basket: number[];
  ddLastK: number;
  uptrendCompCache: [number, number | null] | null;
  uptrendRatioHist: number[];
  uptrendRatioStep: number;
}

function newState(params?: Partial<typeof P>): State {
  const p = params === undefined ? { ...P } : { ...P, ...params };
  return {
    p,
    hist: new Map(),
    hl: new Map(),
    ema: new Map(),
    btc: PBTC,
    qty: new Map(),
    pending: new Map(),
    latest: new Map(),
    peak: Number(PBTC),
    standdownUntil: -1,
    guardLatched: false,
    lastSellStep: new Map(),
    lastSellPrice: new Map(),
    cost: new Map(),
    realized: 0.0,
    entryStep: new Map(),
    posPeak: new Map(),
    lastTrailLevel: new Map(),
    bracket: new Map(),
    timeStop: new Map(),
    split: null,
    ftdStep: null,
    ceilingComp: 100,
    ceilingStep: -1,
    stage: new Map(),
    step: 0,
    pb: new Map(),
    opens: new Map(),
    paraWatch: new Map(),
    postExitUntil: -1,
    ddList: [],
    basket: [],
    ddLastK: -1,
    uptrendCompCache: null,
    uptrendRatioHist: [],
    uptrendRatioStep: -1,
  };
}

function equity(st: State): number {
  let e = Number(st.btc);
  for (const [a, q] of st.qty) {
    if (q > 0n) e += fdiv(q * (st.latest.get(a) ?? 0n), PBTC);
  }
  return e;
}

function sumBuyPending(st: State): bigint {
  let s = 0n;
  for (const pd of st.pending.values()) if (pd.side === "buy") s += pd.amount;
  return s;
}

function applyFill(st: State, asset: string, t: number, openPx: bigint): void {
  const pend = st.pending.get(asset);
  if (pend === undefined) return;
  const side = pend.side;
  const amount = pend.amount;
  const pt = pend.t;
  if (t !== pt + STEP_MS) {
    st.pending.delete(asset);
    return;
  }
  st.pending.delete(asset);
  if (side === "buy") {
    const spend = amount;
    const q = floorDiv(floorDiv(spend * 9970n, 10000n) * PBTC, openPx);
    if (q <= 0n) return;
    st.btc -= spend;
    st.qty.set(asset, (st.qty.get(asset) ?? 0n) + q);
    const cur = st.posPeak.get(asset);
    const lp = Math.log(Number(openPx));
    st.posPeak.set(asset, cur === undefined ? Math.max(-1e18, lp) : Math.max(cur, lp));
    const cq = st.cost.get(asset) ?? [0.0, 0.0];
    cq[0] += Number(q);
    cq[1] += Number(spend);
    st.cost.set(asset, cq);
  } else {
    const q = amount;
    const gross = floorDiv(q * openPx, PBTC);
    const proceeds = floorDiv(gross * 9970n, 10000n);
    st.btc += proceeds;
    st.qty.set(asset, (st.qty.get(asset) ?? 0n) - q);
    if ((st.qty.get(asset) ?? 0n) <= 0n) {
      st.posPeak.delete(asset);
      st.stage.delete(asset);
      st.bracket.delete(asset);
      st.timeStop.delete(asset);
      st.pb.delete(asset);
      st.paraWatch.delete(asset);
    }
    st.lastSellPrice.set(asset, openPx);
    const cq = st.cost.get(asset);
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      st.realized += Number(proceeds) - Number(q) * avg;
      cq[0] -= Number(q);
      cq[1] -= Number(q) * avg;
    }
  }
}

// H33: maintain the active IBD Distribution Day list over aligned steps.
function distUpdate(st: State): void {
  const p = st.p;
  const hist = st.hist;
  if (!hist.has("ETH") || !hist.has("SOL") || !hist.has("RAY")) return;
  const k = Math.min(hist.get("ETH")!.length, hist.get("SOL")!.length, hist.get("RAY")!.length) - 1;
  if (k <= st.ddLastK) return;
  for (let kk = st.ddLastK + 1; kk <= k; kk++) {
    const b = (hist.get("ETH")![kk] + hist.get("SOL")![kk] + hist.get("RAY")![kk]) / 3.0;
    st.basket.push(b);
    if (kk >= 1) {
      let allDown = true;
      for (const a of ["ETH", "SOL", "RAY"]) {
        const hh = hist.get(a)!;
        if (!(hh[kk] - hh[kk - 1] <= -p.dist_thr)) {
          allDown = false;
          break;
        }
      }
      if (allDown) st.ddList.push([kk, b]);
    }
  }
  st.ddLastK = k;
  const keep: [number, number][] = [];
  for (const [d, bc] of st.ddList) {
    if (k - d > p.dist_exp) continue;
    const after = st.basket.slice(d + 1, k + 1);
    if (after.length > 0 && Math.max(...after) - bc >= Math.log1p(p.dist_inv)) continue;
    keep.push([d, bc]);
  }
  st.ddList = keep;
}

// H33: d5/d15/d25 buckets over active Distribution Days.
function distCounts(st: State): [number, number, number] {
  const k = st.ddLastK;
  if (k < 0) return [0, 0, 0];
  const d5 = st.ddList.filter(([d]) => k - d <= 5).length;
  const d15 = st.ddList.filter(([d]) => k - d <= 15).length;
  return [d5, d15, st.ddList.length];
}

// H17 regime score (skill crypto-regime-analyzer) at aligned index k.
// Only reachable via _refresh_ceiling (exposure_ceiling OFF in v9).
function regimeScore(closes: Record<string, number[]>, k: number): number | null {
  if (k < 48) return null;
  const assets = ["ETH", "SOL", "RAY"];
  const basket: number[] = [];
  for (let i = 0; i <= k; i++) basket.push((closes["ETH"][i] + closes["SOL"][i] + closes["RAY"][i]) / 3.0);
  const b12 = emaSeries(basket, 12);
  const b48 = emaSeries(basket, 48);
  const e48: Record<string, number[]> = {};
  const e12: Record<string, number[]> = {};
  for (const a of assets) {
    e48[a] = emaSeries(closes[a].slice(0, k + 1), 48);
    e12[a] = emaSeries(closes[a].slice(0, k + 1), 12);
  }
  const p_ = basket[k];
  const s_ = b12[k];
  const l_ = b48[k];
  const slope = b48[k] - b48[k - 5];
  let base: number;
  if (p_ > s_ && s_ > l_) base = 90;
  else if (l_ < p_ && p_ <= s_) base = 65;
  else if (p_ < s_ && p_ < l_ && s_ > l_) base = 55;
  else if (p_ > s_ && s_ <= l_) base = 45;
  else if (p_ < s_ && s_ < l_) base = 15;
  else base = 50;
  const mod = slope > 1e-9 ? 10 : slope < -1e-9 ? -10 : 0;
  const c1 = Math.max(0.0, Math.min(100.0, base + mod));
  const above48 = assets.filter((a) => closes[a][k] > e48[a][k]).length / 3.0;
  const above12 = assets.filter((a) => closes[a][k] > e12[a][k]).length / 3.0;
  const pct = above48 * 100;
  base = pct >= 80 ? 95 : pct >= 65 ? 80 : pct >= 50 ? 65 : pct >= 35 ? 45 : pct >= 20 ? 25 : 10;
  const diff = (above12 - above48) * 100;
  const mod2 = diff >= 15 ? 5 : diff <= -15 ? -5 : 0;
  const c2 = Math.max(0.0, Math.min(100.0, base + mod2));
  const hi = Math.max(...basket.slice(k - 48, k + 1));
  const dd = 1.0 - Math.exp(basket[k] - hi);
  base = dd <= 0.10 ? 90 : dd <= 0.20 ? 75 : dd <= 0.35 ? 55 : dd <= 0.50 ? 35 : dd <= 0.65 ? 20 : 10;
  const ds: number[] = [];
  for (let i = k - 15; i <= k; i++) ds.push(basket[i] - basket[i - 1]);
  const mu = fsum(ds) / ds.length;
  const rv = Math.pow(fsum(ds.map((d) => Math.pow(d - mu, 2))) / ds.length, 0.5);
  const past: number[] = [];
  for (let j = k - 48; j <= k; j++) {
    const d2: number[] = [];
    for (let i = j - 15; i <= j; i++) d2.push(basket[i] - basket[i - 1]);
    const m2 = fsum(d2) / d2.length;
    past.push(Math.pow(fsum(d2.map((d) => Math.pow(d - m2, 2))) / d2.length, 0.5));
  }
  past.sort((a, b) => a - b);
  const lo = past[Math.floor(past.length / 3)];
  const hi3 = past[Math.floor((2 * past.length) / 3)];
  const mod3 = rv <= lo ? 10 : rv >= hi3 ? -10 : 0;
  let sc = base + mod3;
  if (dd > 0.65 && rv >= hi3) sc = Math.max(sc, 15);
  const c5 = Math.max(0.0, Math.min(100.0, sc));
  const pos = (assets.filter((a) => closes[a][k] - closes[a][k - 16] > 0).length / 3.0) * 100;
  const c6 = pos >= 85 ? 90 : pos >= 65 ? 75 : pos >= 45 ? 55 : pos >= 25 ? 35 : pos >= 10 ? 20 : 35;
  const parts: [number, number][] = [[25, c1], [20, c2], [15, c5], [10, c6]];
  return fsum(parts.map(([w, s]) => w * s)) / fsum(parts.map(([w]) => w));
}

// H12 top-risk score (strat16) at aligned index k for the leader asset.
// Only reachable via _refresh_ceiling (exposure_ceiling OFF in v9).
function topScore(closes: Record<string, number[]>, k: number, asset: string): number {
  const h = closes[asset];
  let dist = 0;
  for (let kk = Math.max(1, k - 25 + 1); kk <= k; kk++) {
    let allDown = true;
    for (const a of ["ETH", "SOL", "RAY"]) {
      if (!(closes[a].length > kk && closes[a][kk] - closes[a][kk - 1] <= -0.003)) {
        allDown = false;
        break;
      }
    }
    if (allDown) dist++;
  }
  const sDist = Math.min(100.0, dist * 25.0);
  const a8 = 2.0 / 9.0;
  let e8 = h[0];
  for (let i = 1; i <= k; i++) e8 += a8 * (h[i] - e8);
  let lh = 0;
  for (let kk = Math.max(1, k - 6); kk <= k; kk++) if (h[kk] < h[kk - 1]) lh++;
  const lc = h[k];
  const sLead = lc < e8 && lh >= 2 ? 100.0 : lc < e8 || lh >= 3 ? 50.0 : 0.0;
  function br(kk: number): number {
    let n = 0;
    for (const a of ["ETH", "SOL", "RAY"]) {
      const hh = closes[a];
      if (hh.length > kk && kk >= 48 && hh[kk] - hh[kk - 48] >= 0.015) n++;
    }
    return n;
  }
  const newHigh = h.length >= 17 && lc > Math.max(...h.slice(k - 16, k));
  const sDiv = newHigh && br(k) < br(k - 8) ? 100.0 : 0.0;
  const sTech = Math.min(100.0, lh * 33.0);
  return (25 * sDist + 20 * sLead + 15 * sDiv + 15 * sTech) / 75.0;
}

// Exact formula of scripts/calculate_exposure.py::determine_exposure_ceiling.
function ceilingFromComposite(comp: number): number {
  if (comp >= 80) return Math.min(100, Math.trunc(90 + (comp - 80)));
  if (comp >= 65) return Math.trunc(70 + (comp - 65) * 1.3);
  if (comp >= 50) return Math.trunc(50 + (comp - 50) * 1.3);
  if (comp >= 35) return Math.trunc(30 + (comp - 35) * 1.3);
  if (comp >= 20) return Math.trunc(10 + (comp - 20) * 1.3);
  return Math.trunc(comp * 0.45);
}

// H22: refresh the composite exposure ceiling (once per aligned step).
// Returns immediately with exposure_ceiling OFF (v9).
function refreshCeiling(st: State, step: number): void {
  const p = st.p;
  if (!p.exposure_ceiling) return;
  const hist = st.hist;
  if (!["ETH", "SOL", "RAY"].every((a) => hist.has(a) && hist.get(a)!.length >= 49)) return;
  const k = Math.min(hist.get("ETH")!.length, hist.get("SOL")!.length, hist.get("RAY")!.length) - 1;
  if (st.ceilingStep === k) return;
  st.ceilingStep = k;
  const closes: Record<string, number[]> = {
    ETH: hist.get("ETH")!,
    SOL: hist.get("SOL")!,
    RAY: hist.get("RAY")!,
  };
  const reg = regimeScore(closes, k);
  if (reg === null) {
    st.ceilingComp = 100;
    return;
  }
  const r16s = new Map<string, number>();
  for (const a of ["ETH", "SOL", "RAY"]) {
    if (closes[a].length > 16) r16s.set(a, closes[a][k] - closes[a][k - 16]);
  }
  let leader = "RAY";
  let bestV = -Infinity;
  for (const [a, v] of r16s) {
    if (v > bestV) {
      bestV = v;
      leader = a;
    }
  }
  const top = topScore(closes, k, leader);
  const br = (["ETH", "SOL", "RAY"].filter((a) => closes[a][k] - closes[a][k - 48] >= 0.015).length / 3.0) * 100;
  const e24: Record<string, number> = {};
  for (const a of ["ETH", "SOL", "RAY"]) e24[a] = emaSeries(closes[a].slice(0, k + 1), 24)[k];
  const up = (["ETH", "SOL", "RAY"].filter((a) => closes[a][k] > e24[a]).length / 3.0) * 100;
  const comp = (25 * reg + 20 * (100 - top) + 15 * br + 15 * up) / 75.0;
  st.ceilingComp = ceilingFromComposite(comp);
}

// H22: final ceiling = min(composite ceiling, FTD overlay cap).
function finalCeiling(st: State, step: number): number {
  const comp = st.ceilingComp;
  const ftd = st.ftdStep;
  if (ftd === null) return comp;
  const d = step - ftd;
  const cap = d < 5 ? 40 : d < 15 ? 60 : 80;
  return Math.min(comp, cap);
}

// H28 (skill uptrend-analyzer): 0-100 composite over 5 components.
// Only reachable when uptrend_gate is ON (OFF in v9).
function uptrendComp(st: State, step: number): number | null {
  if (st.uptrendCompCache !== null && st.uptrendCompCache[0] === step) return st.uptrendCompCache[1];
  const hist = st.hist;
  const assets = ["ETH", "SOL", "RAY"].filter((a) => hist.has(a) && hist.get(a)!.length >= 200);
  if (assets.length < 3) {
    st.uptrendCompCache = [step, null];
    return null;
  }
  function sma(h: number[], n: number): number {
    return fsum(h.slice(-n)) / n;
  }
  const flags: Record<string, boolean> = {};
  for (const a of assets) {
    const h = hist.get(a)!;
    flags[a] = h[h.length - 1] > sma(h, 20) && h[h.length - 1] > sma(h, 200) && sma(h, 50) > sma(h, 200) && h[h.length - 1] - h[h.length - 17] > 0;
  }
  const ratio = Object.values(flags).filter(Boolean).length / 3.0;
  const rh = st.uptrendRatioHist;
  if (rh.length === 0 || st.uptrendRatioStep !== step) {
    rh.push(ratio);
    st.uptrendRatioStep = step;
  }
  let c1: number;
  if (ratio >= 0.50) c1 = 90 + ((ratio - 0.50) / 0.50) * 10;
  else if (ratio >= 0.37) c1 = 70 + ((ratio - 0.37) / 0.13) * 19;
  else if (ratio >= 0.25) c1 = 40 + ((ratio - 0.25) / 0.12) * 29;
  else if (ratio >= 0.097) c1 = 10 + ((ratio - 0.097) / 0.153) * 29;
  else c1 = (ratio / 0.097) * 9;
  const ma10: number[] = [];
  for (let k = 0; k < rh.length; k++) {
    const w = rh.slice(Math.max(0, k - 9), k + 1);
    ma10.push(fsum(w) / w.length);
  }
  const slope = ma10.length >= 2 ? ma10[ma10.length - 1] - ma10[ma10.length - 2] : 0.0;
  c1 += slope > 0 ? 5 : -5;
  c1 = Math.max(0.0, Math.min(100.0, c1));
  const spread = new Set(Object.values(flags)).size > 1 ? 1.0 : 0.0;
  const c2 = 0.6 * ratio * 100 + 0.4 * (spread === 0 ? 100.0 : 40.0);
  const d =
    ((["RAY", "SOL"].filter((a) => flags[a]).length / 2.0 - (flags["ETH"] ? 1.0 : 0.0)) * 100);
  const c3 = d > 15 ? 95.0 : d > 5 ? 80.0 : d >= -5 ? 57.0 : d >= -15 ? 30.0 : 10.0;
  const slopes: number[] = [];
  for (let k = 0; k < ma10.length; k++) slopes.push(k > 0 ? ma10[k] - ma10[k - 1] : 0.0);
  const e3 = emaSeries(slopes, 3);
  const sl = Math.max(-0.02, Math.min(0.02, e3[e3.length - 1]));
  const slopeScore = ((sl + 0.02) / 0.04) * 100;
  let accScore: number;
  if (e3.length >= 10) {
    const recent = e3.slice(-10);
    const prior = e3.length >= 20 ? e3.slice(-20, -10) : e3.slice(0, -10);
    if (recent.length >= 5 && prior.length >= 5) {
      const acc = fsum(recent) / recent.length - fsum(prior) / prior.length;
      accScore = Math.max(0.0, Math.min(100.0, 50 + (acc / 0.01) * 50));
    } else {
      accScore = 50.0;
    }
  } else {
    accScore = 50.0;
  }
  let nPos = 0;
  for (const a of assets) {
    const h = hist.get(a)!;
    let s = 0;
    for (let k = Math.max(1, h.length - 10); k < h.length; k++) s += h[k] - h[k - 1];
    if (s > 0) nPos++;
  }
  const c4 = 0.5 * slopeScore + 0.3 * accScore + 0.2 * ((nPos / 3.0) * 100);
  const c5 = (rh.filter((v) => v <= ratio).length / rh.length) * 100;
  const comp = 0.30 * c1 + 0.25 * c2 + 0.15 * c3 + 0.20 * c4 + 0.10 * c5;
  st.uptrendCompCache = [step, comp];
  return comp;
}

// ---------- decision ----------

interface Candle {
  asset: string;
  t: number;
  o: bigint;
  h: bigint;
  l: bigint;
  c: bigint;
}

type Decision = { action: "hold" } | { action: "buy" | "sell"; pct: number };

function decide(st: State, step: number, cd: Candle): Decision {
  const p = st.p;
  const asset = cd.asset;
  const t = cd.t;
  const o = cd.o;
  const c = cd.c;
  st.step = step;

  applyFill(st, asset, t, o);
  st.latest.set(asset, c);
  const lc = Math.log(Number(c));
  let hist = st.hist.get(asset);
  if (hist === undefined) {
    hist = [];
    st.hist.set(asset, hist);
  }
  hist.push(lc);
  let opens = st.opens.get(asset);
  if (opens === undefined) {
    opens = [];
    st.opens.set(asset, opens);
  }
  opens.push(o > 0n ? Math.log(Number(o)) : lc);
  let hl = st.hl.get(asset);
  if (hl === undefined) {
    hl = [];
    st.hl.set(asset, hl);
  }
  hl.push([Math.log(Number(cd.h)), Math.log(Number(cd.l))]);
  const a1 = 2.0 / (p.ema_len + 1);
  const prevEma = st.ema.get(asset);
  st.ema.set(asset, prevEma === undefined ? lc : prevEma + a1 * (lc - prevEma));

  function ret(a: string, n: number): number | null {
    const h = st.hist.get(a);
    if (h === undefined) return null;
    return h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
  }

  const mids = new Map<string, number>();
  for (const a of st.hist.keys()) {
    const r = ret(a, p.r_mid);
    if (r !== null) mids.set(a, r);
  }
  const z = new Map<string, number>();
  if (mids.size >= 2) {
    const vals = [...mids.values()];
    const mu = fsum(vals) / vals.length;
    const sd = Math.pow(fsum(vals.map((v) => Math.pow(v - mu, 2))) / vals.length, 0.5) || 1e-9;
    for (const [a, v] of mids) z.set(a, (v - mu) / sd);
  }

  // H33: refresh the IBD Distribution Day list (once per aligned step).
  distUpdate(st);
  // H22: refresh the composite exposure ceiling (once per aligned step).
  refreshCeiling(st, step);

  function marketWideDown(): boolean {
    let n = 0;
    let downs = 0;
    for (const h of st.hist.values()) {
      if (h.length >= 2) {
        n++;
        if (h[h.length - 1] - h[h.length - 2] < 0) downs++;
      }
    }
    return n >= 3 && downs === n;
  }

  function breadthNow(): number {
    let n = 0;
    for (const a of st.hist.keys()) {
      const r = ret(a, p.r_long);
      if (r !== null && r >= p.breadth_r_long) n++;
    }
    return n;
  }

  const eq = equity(st);
  if (eq > st.peak) st.peak = eq;
  const dd = st.peak > 0 ? (st.peak - eq) / st.peak : 0.0;
  if (dd >= p.guard_dd && !st.guardLatched) {
    st.guardLatched = true;
    st.standdownUntil = step + p.guard_cooldown;
    st.peak = eq;
  } else if (dd < p.guard_dd) {
    st.guardLatched = false;
  }
  if (p.loss_budget > 0 && st.realized <= -p.loss_budget * Number(PBTC)) {
    st.standdownUntil = Math.max(st.standdownUntil, step + p.loss_cooldown);
    st.realized = 0.0;
  }

  const heldQty = st.qty.get(asset) ?? 0n;
  const r16 = ret(asset, p.r_mid);
  const r48 = ret(asset, p.r_long);
  const ema = st.ema.get(asset) ?? lc;
  if (heldQty > 0n) {
    const curPeak = st.posPeak.get(asset);
    if (lc > (curPeak === undefined ? lc : curPeak)) st.posPeak.set(asset, lc);
    // H25: a probe position is managed ONLY by its draft plan (stop 4%,
    // target 2R, time-stop) + shock/guard; nothing else applies to it.
    const pb = st.pb.get(asset);
    if (pb !== undefined) {
      const pbStop = pb.entryClose + Math.log(1.0 - p.pb_stop);
      const pbTgt = pb.entryClose + Math.log(1.0 + p.pb_stop * p.pb_target_r);
      const pbFire = lc <= pbStop || lc >= pbTgt || step >= pb.step + p.pb_time_stop;
      const pbShock = (o > 0n ? Math.log(Number(c)) - Math.log(Number(o)) : 0.0) < p.shock;
      const pbGuard = step < st.standdownUntil;
      if (pbFire || pbShock || pbGuard) {
        st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        st.pb.delete(asset);
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    const shock = o > 0n ? Math.log(Number(c)) - Math.log(Number(o)) : 0.0;
    // H3: rotate to a clearly stronger leader (outside the late window).
    if (p.rotate_margin > 0 && !(p.end_no_exit >= 0 && step >= p.end_no_exit)) {
      for (const [b, rb] of mids) {
        if (b === asset || r16 === null || rb === null) continue;
        const rb48 = ret(b, p.r_long);
        if (rb - r16 >= p.rotate_margin && rb48 !== null && rb48 >= p.enter_r_long) {
          st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
          st.pending.set(asset, { side: "sell", amount: heldQty, t });
          st.lastSellStep.set(asset, step);
          st.entryStep.delete(asset);
          return { action: "sell", pct: 100 };
        }
      }
    }
    const stage = st.stage.get(asset) ?? 0;
    const late = p.end_no_exit >= 0 && step >= p.end_no_exit;
    // H5: scale-out — bank take_profit_pct% of equity once the position is up
    // take_profit (log) from its average entry cost. Allowed in the late window.
    if (stage === 0 && p.take_profit > 0) {
      const cq = st.cost.get(asset);
      if (cq !== undefined && cq[0] > 0) {
        const avgPx = (cq[1] * Number(PBTC)) / cq[0];
        if (lc - Math.log(avgPx) >= p.take_profit) {
          const pct = Math.max(20, Math.min(100, Math.trunc(p.take_profit_pct)));
          const want = Math.floor((eq * pct) / 100);
          const q = minBig(BigInt(Math.floor((want * Number(PBTC)) / Number(c))), heldQty);
          if (q > 0n) {
            st.pending.set(asset, { side: "sell", amount: q, t });
            st.stage.set(asset, 1);
            return { action: "sell", pct };
          }
        }
      }
    }
    if (late && p.late_block_shock) {
      // Pure hold in the late window; the drawdown guard is the one exception.
      if (p.late_allow_guard && step < st.standdownUntil) {
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    // H13: Chandelier ATR trail (replaces the fixed-% trail when enabled).
    let trail: number;
    let trailHit: boolean;
    if (p.atr_trail) {
      const hlA = st.hl.get(asset) ?? [];
      const hh = st.hist.get(asset) ?? [];
      const trs: number[] = [];
      for (let i = Math.max(1, hlA.length - p.atr_n); i < hlA.length; i++) {
        const [h1, l1] = hlA[i];
        const pc = hh[i - 1];
        trs.push(Math.max(h1 - l1, Math.abs(h1 - pc), Math.abs(l1 - pc)));
      }
      if (trs.length > 0) {
        trail = p.atr_k * (fsum(trs) / trs.length);
        trailHit = lc < (st.posPeak.get(asset) ?? lc) - trail;
      } else {
        trail = p.trail;
        trailHit = lc < (st.posPeak.get(asset) ?? lc) - Math.log1p(trail);
      }
    } else {
      trail = stage === 1 && p.trail2 > 0 ? p.trail2 : p.trail;
      trailHit = lc < (st.posPeak.get(asset) ?? lc) - Math.log1p(trail);
    }
    // H19: the Minervini bracket REPLACES the fixed-% trail as the main exit.
    const br = st.bracket.get(asset);
    if (p.minervini_bracket && br !== undefined) {
      trailHit = lc < br.stop || lc >= br.target;
    }
    const fade = p.exit_r_mid !== null && r16 !== null && r16 < p.exit_r_mid;
    const emaExit = p.exit_ema && lc < ema;
    // H20: breakout time-stop — a breakout with no follow-through dies.
    const ts = st.timeStop.get(asset);
    const timeStopHit = p.time_stop && ts !== undefined && step >= ts.deadline && lc <= ts.entryClose;
    // Shock and guard-standdown always exit in full (pre-late-window here;
    // the late window returned above). H7b can hold a market-wide shock.
    const shockHold =
      p.breadth_hold_shock && shock < p.shock && marketWideDown() && breadthNow() >= p.breadth_min;
    if ((shock < p.shock && !shockHold) || step < st.standdownUntil) {
      st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
      st.pending.set(asset, { side: "sell", amount: heldQty, t });
      st.lastSellStep.set(asset, step);
      st.entryStep.delete(asset);
      return { action: "sell", pct: 100 };
    }
    // H11: regime exit — breadth below critical means the regime collapsed.
    if (p.regime_exit && !late && breadthNow() < p.regime_exit_breadth) {
      st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
      st.pending.set(asset, { side: "sell", amount: heldQty, t });
      st.lastSellStep.set(asset, step);
      st.entryStep.delete(asset);
      return { action: "sell", pct: 100 };
    }
    // H12: top-risk exit — composite top score at or above the Red zone.
    if (p.top_exit && !late) {
      const h = st.hist.get(asset) ?? [];
      let dist = 0;
      for (let k = Math.max(1, step - p.top_dist_n + 1); k <= step; k++) {
        let allDown = true;
        for (const a of ["ETH", "SOL", "RAY"]) {
          const hh = st.hist.get(a) ?? [];
          if (!(hh.length > k && hh[k] - hh[k - 1] <= p.top_dist_thr)) {
            allDown = false;
            break;
          }
        }
        if (allDown) dist++;
      }
      const sDist = Math.min(100.0, dist * 25.0);
      const a8 = 2.0 / 9.0;
      let e8 = h[0];
      for (let i = 1; i < h.length; i++) e8 += a8 * (h[i] - e8);
      let lh = 0;
      for (let k = Math.max(1, h.length - 7); k < h.length; k++) if (h[k] < h[k - 1]) lh++;
      const sLead = lc < e8 && lh >= 2 ? 100.0 : lc < e8 || lh >= 3 ? 50.0 : 0.0;
      function br2(k: number): number {
        let n = 0;
        for (const a of ["ETH", "SOL", "RAY"]) {
          const hh = st.hist.get(a) ?? [];
          if (hh.length > k && k >= 48 && hh[k] - hh[k - 48] >= 0.015) n++;
        }
        return n;
      }
      const newHigh = h.length > 0 && h.length >= 17 && lc > Math.max(...h.slice(-17, -1));
      const sDiv = newHigh && br2(step) < br2(step - 8) ? 100.0 : 0.0;
      const sTech = Math.min(100.0, lh * 33.0);
      const top = (25 * sDist + 20 * sLead + 15 * sDiv + 15 * sTech) / 75.0;
      if (top >= p.top_exit_score) {
        st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        return { action: "sell", pct: 100 };
      }
    }
    // H33: IBD distribution-day exit — HIGH risk class (d25>=5 or d15>=3 or d5>=2).
    if (p.dist_exit && !late) {
      const [d5, d15, d25] = distCounts(st);
      if (d25 >= 5 || d15 >= 3 || d5 >= 2) {
        st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        return { action: "sell", pct: 100 };
      }
    }
    // H29/H30: parabolic exhaustion — first red close after a parabolic green
    // run arms a watch (H29); in the extreme Euphoria context the red close
    // itself is the exit (H30). A later close below the red close fires the
    // watch; a close above the red candle's high invalidates it.
    let paraFire = false;
    if (p.para_exit) {
      const h = st.hist.get(asset) ?? [];
      const op = st.opens.get(asset) ?? [];
      const hlA = st.hl.get(asset) ?? [];
      if (h.length >= 18 && op.length === h.length && hlA.length === h.length && o > 0n) {
        const prev = h.length - 2;
        let run = 0;
        let k = prev;
        while (k >= 0 && h[k] > op[k]) {
          run++;
          k--;
        }
        const r16p = h[prev] - h[prev - 16];
        let s3 = 0;
        for (let i = prev - 2; i <= prev; i++) s3 += h[i] - h[i - 1];
        const m3 = s3 / 3;
        let s10 = 0;
        for (let i = prev - 9; i <= prev; i++) s10 += h[i] - h[i - 1];
        const m10 = s10 / 10;
        const acc = m10 > 0 ? m3 / m10 : null;
        const armed = run >= p.para_run && r16p >= p.para_r16 && acc !== null && acc > p.para_accel;
        if (lc < Math.log(Number(o)) && armed) {
          if (p.para_redclose && r16p >= p.para_extreme_r16) {
            paraFire = true;
          } else {
            const [hh] = hlA[hlA.length - 1];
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
    // H32: big-mover exhaustion — exit on a top-1% 16-step move.
    const moverFire = p.mover_exit && r16 !== null && r16 >= p.mover_r16;
    // H34: RSI-overbought signal exit.
    let rsiFire = false;
    if (p.rsi_exit) {
      const h = st.hist.get(asset) ?? [];
      const rsiV = rsiWilder(h, p.rsi_n);
      rsiFire = rsiV !== null && rsiV > p.rsi_thr;
    }
    if (!late) {
      // Staged exit: bank part at trail1, ride the rest on the wider trail2.
      if (stage === 0 && p.stage_sell_pct > 0 && trailHit) {
        const pct = Math.max(20, Math.min(100, Math.trunc(p.stage_sell_pct)));
        const want = Math.floor((eq * pct) / 100);
        const q = minBig(BigInt(Math.floor((want * Number(PBTC)) / Number(c))), heldQty);
        if (q > 0n) {
          st.pending.set(asset, { side: "sell", amount: q, t });
          st.stage.set(asset, 1);
          return { action: "sell", pct };
        }
      }
      // H7a: a market-wide pullback with breadth still strong is a dip, hold.
      const trailHold =
        p.breadth_hold_trail && trailHit && marketWideDown() && breadthNow() >= p.breadth_min;
      if ((trailHit || fade || emaExit || timeStopHit || paraFire || moverFire || rsiFire) && !trailHold) {
        // H35: a para/mover exit is a parabolic top — lock the cash for
        // post_exit_n steps so it is not redeployed on a stale gate.
        if (p.post_exit_blackout && (paraFire || moverFire)) {
          st.postExitUntil = step + p.post_exit_n;
        }
        st.lastTrailLevel.set(asset, (st.posPeak.get(asset) ?? lc) - Math.log1p(p.trail));
        st.pending.set(asset, { side: "sell", amount: heldQty, t });
        st.lastSellStep.set(asset, step);
        st.entryStep.delete(asset);
        return { action: "sell", pct: 100 };
      }
    }
    // H9: vol-targeted exposure — rebalance only past the no-trade band.
    if (p.vol_target) {
      const h = st.hist.get(asset) ?? [];
      if (h.length > p.vol_lookback) {
        const ds: number[] = [];
        for (let i = h.length - p.vol_lookback; i < h.length; i++) ds.push(h[i] - h[i - 1]);
        const mu = fsum(ds) / ds.length;
        const rv = Math.pow(fsum(ds.map((d) => Math.pow(d - mu, 2))) / ds.length, 0.5);
        const wTgt = rv > 0 ? Math.min(p.vol_target_vol / rv, 1.0) : 1.0;
        const wCur = eq > 0 ? Number(floorDiv(heldQty * c, PBTC)) / eq : 0.0;
        if (wCur - wTgt > p.vol_band) {
          const pct = Math.floor(Math.trunc((wCur - wTgt) * 100) / 20) * 20;
          if (pct >= 20) {
            const q = minBig(BigInt(Math.floor((Math.floor((eq * pct) / 100) * Number(PBTC)) / Number(c))), heldQty);
            if (q > 0n) {
              st.pending.set(asset, { side: "sell", amount: q, t });
              return { action: "sell", pct };
            }
          }
        } else if (wTgt - wCur > p.vol_band && st.btc > 0n) {
          const reserved = sumBuyPending(st);
          const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
          const pct = Math.min(Math.floor(Math.trunc((wTgt - wCur) * 100) / 20) * 20, freePct);
          if (pct >= 20) {
            st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
            return { action: "buy", pct };
          }
        }
      }
    }
    // H22: obey the exposure ceiling (trim above it, top up on headroom).
    if (p.exposure_ceiling) {
      const fc = finalCeiling(st, step);
      let heldVal = 0n;
      for (const a of ["ETH", "SOL", "RAY"]) {
        heldVal += floorDiv((st.qty.get(a) ?? 0n) * (st.latest.get(a) ?? 0n), PBTC);
      }
      const exp = eq > 0 ? Number(heldVal) / eq * 100 : 0.0;
      const late2 = p.end_no_exit >= 0 && step >= p.end_no_exit;
      if (exp - fc >= 20 && !late2 && step >= st.standdownUntil) {
        const pct = Math.floor(Math.trunc(exp - fc) / 20) * 20;
        if (pct >= 20) {
          const q = minBig(BigInt(Math.floor((Math.floor((eq * pct) / 100) * Number(PBTC)) / Number(c))), heldQty);
          if (q > 0n) {
            st.pending.set(asset, { side: "sell", amount: q, t });
            return { action: "sell", pct };
          }
        }
      } else if (fc - exp >= 20 && !late2 && step >= st.standdownUntil && lc > ema) {
        const reserved = sumBuyPending(st);
        const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
        const pct = Math.min(Math.floor(Math.trunc(fc - exp) / 20) * 20, freePct);
        if (pct >= 20) {
          st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
          return { action: "buy", pct };
        }
      }
    }
    // Pyramid: add pyramid_pct once the position has run pyramid_r_mid over
    // pyramid_after steps since entry, while enough BTC is free.
    if (
      stage === 0 &&
      !p.vol_target &&
      !p.exposure_ceiling &&
      r16 !== null &&
      r16 >= p.pyramid_r_mid &&
      step - (st.entryStep.get(asset) ?? step) >= p.pyramid_after &&
      Number(st.btc) >= p.pyramid_min_btc * eq
    ) {
      const reserved = sumBuyPending(st);
      const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
      let pct = Math.min(p.pyramid_pct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
        st.entryStep.set(asset, step);
        return { action: "buy", pct };
      }
    }
    return { action: "hold" };
  }

  // H5: cash from a scale-out stays in BTC while the scaled-out position is held.
  if ([...st.stage.values()].some((v) => v === 1)) return { action: "hold" };

  if (step < st.standdownUntil) return { action: "hold" };
  // H35: blackout after a para/mover exit — do not redeploy the freed cash
  // into a second asset on a stale gate before the trend has cooled.
  if (step < st.postExitUntil) return { action: "hold" };
  if (step >= p.end_no_buy) return { action: "hold" };
  if (step - (st.lastSellStep.get(asset) ?? -1e9) < p.cooldown) return { action: "hold" };
  // H2: re-entry above the last trailing-stop level (trail mode) or above the
  // last sell price + markup (markup mode).
  if (p.reentry_mode === "trail") {
    const ltl = st.lastTrailLevel.get(asset);
    if (ltl !== undefined && lc <= ltl) return { action: "hold" };
  } else {
    const lsp = st.lastSellPrice.get(asset);
    if (lsp !== undefined && Number(c) <= Number(lsp) * (1.0 + p.reentry_markup)) return { action: "hold" };
  }
  // H21: execute the runner-up purchase of a split entry (part of the leader
  // entry's sizing, not a new entry signal).
  const sp = st.split;
  if (sp !== null && asset === sp.asset) {
    if (step > sp.until) {
      st.split = null;
    } else if (lc > ema && (z.get(asset) ?? 0.0) >= p.enter_z) {
      const reserved = sumBuyPending(st);
      const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
      let pct = Math.min(p.split_runner_pct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
        st.entryStep.set(asset, step);
        st.split = null;
        return { action: "buy", pct };
      }
      st.split = null;
    }
  }
  if (r16 === null || r48 === null) return { action: "hold" };
  // H1: dip-buy path — r16 may have faded on the pullback, as long as the
  // price fell dip_pct from the lookback peak and the long trend is intact.
  let dipOk = false;
  if (p.dip_entry) {
    const h = st.hist.get(asset) ?? [];
    const lb = h.length >= p.dip_lookback ? h.slice(-p.dip_lookback) : h;
    if (lb.length > 0 && lc <= Math.max(...lb) - Math.log1p(p.dip_pct)) dipOk = true;
  }
  // H10: momentum-burst entry — breakout over the 20-step high + range
  // expansion + up close + failure filters + strongest asset.
  let burstOk = false;
  if (p.burst_entry) {
    const h = st.hist.get(asset) ?? [];
    if (h.length > Math.max(p.burst_n, 48)) {
      const r8s = new Map<string, number>();
      for (const [a, hh] of st.hist) if (hh.length > 8) r8s.set(a, hh[hh.length - 1] - hh[hh.length - 9]);
      const r8 = r8s.get(asset);
      const r48b = h[h.length - 1] - h[h.length - 49];
      const broke = lc > Math.max(...h.slice(-p.burst_n - 1, -1));
      const upClose = o > 0n ? lc > Math.log(Number(o)) : false;
      let recentBreakdown = false;
      for (let i = Math.max(8, h.length - 8); i < h.length; i++) {
        if (h[i] - h[i - 8] < p.burst_breakdown) {
          recentBreakdown = true;
          break;
        }
      }
      const strongest = r8 !== undefined && r8s.size > 0 && r8 >= Math.max(...r8s.values()) - 1e-12;
      burstOk =
        broke && r8 !== undefined && r8 >= p.burst_r8 && upClose && r48b < p.burst_r48_max && !recentBreakdown && strongest;
    }
  }
  // H14: VCP entry — breakout over the pivot after volatility contraction.
  let vcpOk = false;
  if (p.vcp_entry) {
    const h = st.hist.get(asset) ?? [];
    const hlA = st.hl.get(asset) ?? [];
    if (h.length > Math.max(p.vcp_n, 48) && hlA.length === h.length) {
      const r8s = new Map<string, number>();
      for (const [a, hh] of st.hist) if (hh.length > 8) r8s.set(a, hh[hh.length - 1] - hh[hh.length - 9]);
      const r8 = r8s.get(asset);
      const r48b = h[h.length - 1] - h[h.length - 49];
      const pivot = Math.max(...h.slice(-p.vcp_n - 1, -1));
      const prevLe = h[h.length - 2] <= pivot;
      const broke = lc > pivot;
      const [hh, ll] = hlA[hlA.length - 1];
      const loc = hh > ll ? (lc - ll) / (hh - ll) : 1.0;
      function tr(i: number): number {
        const [h1, l1] = hlA[i];
        const pc = i > 0 ? h[i - 1] : h1;
        return Math.max(h1 - l1, Math.abs(h1 - pc), Math.abs(l1 - pc));
      }
      const n = p.vcp_contract_n;
      const b = p.vcp_contract_base;
      let sC = 0;
      for (let i = h.length - n; i < h.length; i++) sC += tr(i);
      const trC = sC / n;
      let sB = 0;
      for (let i = h.length - n - b; i < h.length - n; i++) sB += tr(i);
      const trB = sB / b;
      const contract = trB > 0 && trC <= p.vcp_contract_ratio * trB;
      let recentBreakdown = false;
      for (let i = Math.max(8, h.length - 8); i < h.length; i++) {
        if (h[i] - h[i - 8] < p.vcp_breakdown) {
          recentBreakdown = true;
          break;
        }
      }
      const strongest = r8 !== undefined && r8s.size > 0 && r8 >= Math.max(...r8s.values()) - 1e-12;
      vcpOk =
        prevLe && broke && loc >= p.vcp_loc && contract && r48b < p.vcp_r48_max && !recentBreakdown && strongest;
    }
  }
  // H15: breadth-thrust entry — EMA-8(B16) crossing above EMA-48(B16).
  let thrustOk = false;
  if (p.thrust_entry) {
    const assets = [...st.hist.keys()].filter((a) => (st.hist.get(a)?.length ?? 0) >= 17);
    if (assets.length >= 2) {
      const n = Math.min(...assets.map((a) => st.hist.get(a)!.length));
      const b16: number[] = [];
      for (let k = 0; k < n; k++) {
        let cnt = 0;
        for (const a of assets) {
          const hh = st.hist.get(a)!;
          if (k >= 16 && hh[k] - hh[k - 16] >= p.thrust_b16) cnt++;
        }
        b16.push(cnt / assets.length);
      }
      const a8 = 2.0 / 9.0;
      const a48 = 2.0 / 49.0;
      let e8 = b16[0];
      let e48 = b16[0];
      let e8Prev: number | null = null;
      let e48Prev: number | null = null;
      for (const v of b16.slice(1)) {
        e8Prev = e8;
        e48Prev = e48;
        e8 += a8 * (v - e8);
        e48 += a48 * (v - e48);
      }
      const h = st.hist.get(asset) ?? [];
      const r16s = new Map<string, number>();
      for (const [a, hh] of st.hist) if (hh.length > 16) r16s.set(a, hh[hh.length - 1] - hh[hh.length - 17]);
      const r16a = r16s.get(asset);
      const r48b = h.length > 48 ? h[h.length - 1] - h[h.length - 49] : 9.9;
      let bd = false;
      if (h.length > 8) {
        for (let i = Math.max(8, h.length - 8); i < h.length; i++) {
          if (h[i] - h[i - 8] < p.thrust_breakdown) {
            bd = true;
            break;
          }
        }
      }
      const freshCross = e8Prev !== null && e48Prev !== null && e8Prev <= e48Prev && e8 > e48;
      const leader = r16a !== undefined && r16s.size > 0 && r16a >= Math.max(...r16s.values()) - 1e-12;
      thrustOk = freshCross && b16[b16.length - 1] * assets.length >= p.thrust_min && leader && r48b < p.thrust_r48_max && !bd;
    }
  }
  // H16: exhaustion-hammer dip-buy — hammer after a controlled pullback.
  let hammerOk = false;
  if (p.hammer_entry) {
    const hlA = st.hl.get(asset) ?? [];
    const h = st.hist.get(asset) ?? [];
    if (hlA.length > p.hammer_lookback && o > 0n) {
      const lo = Math.log(Number(o));
      const [hh, ll] = hlA[hlA.length - 1];
      const rng = hh - ll;
      if (rng > 0) {
        const body = Math.abs(lc - lo);
        const lw = Math.max(0.0, Math.min(lo, lc) - ll);
        const uw = Math.max(0.0, hh - Math.max(lo, lc));
        const loc = (lc - ll) / rng;
        const rec = lc - ll;
        const geom =
          lw / rng >= p.hammer_lw &&
          body / rng <= p.hammer_body_max &&
          loc >= p.hammer_loc &&
          (body > 0 ? lw / body : 99.0) >= p.hammer_wick_body &&
          rec >= p.hammer_rec &&
          uw / rng <= p.hammer_uw_max;
        const win = hlA.slice(-p.hammer_lookback - 1, -1);
        let hi = -Infinity;
        for (const x of win) if (x[0] > hi) hi = x[0];
        let hiRel = 0;
        for (let k = 1; k < win.length; k++) if (win[k][0] > win[hiRel][0]) hiRel = k;
        const dsh = (hlA.length - 1) - (hlA.length - 1 - win.length + hiRel);
        const pb = 1.0 - Math.exp(lc - hi);
        hammerOk =
          geom &&
          p.hammer_dsh_min <= dsh &&
          dsh <= p.hammer_dsh_max &&
          p.hammer_pb_min <= pb &&
          pb <= p.hammer_pb_max;
      }
    }
  }
  // H25: mean-reversion-pullback probe — RSI-14 < 30 + price > SMA-200 +
  // price < SMA-20 + SMA-50 > SMA-200. Small probe size (20%).
  let pbOk = false;
  if (p.pb_probe) {
    const h = st.hist.get(asset) ?? [];
    if (h.length > p.pb_sma_long) {
      const n = p.pb_rsi_n;
      let g = 0.0;
      let l = 0.0;
      for (let i = h.length - n; i < h.length; i++) {
        const d = h[i] - h[i - 1];
        if (d > 0) g += d;
        else l -= d;
      }
      const rsi = l === 0 ? 100.0 : 100.0 - 100.0 / (1.0 + g / l);
      const s20 = fsum(h.slice(-p.pb_sma_short)) / p.pb_sma_short;
      const s50 = fsum(h.slice(-p.pb_sma_mid)) / p.pb_sma_mid;
      const s200 = fsum(h.slice(-p.pb_sma_long)) / p.pb_sma_long;
      pbOk = rsi < p.pb_rsi_max && lc > s200 && lc < s20 && s50 > s200;
    }
  }
  if (pbOk) {
    const reserved = sumBuyPending(st);
    const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
    let pct = Math.min(p.pb_pct, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
      st.entryStep.set(asset, step);
      st.pb.set(asset, { entryClose: lc, step });
      return { action: "buy", pct };
    }
    // Probe cannot execute (cash < 20% of equity) — fall through to the v4 gate.
  }
  // H26: event-driven fade — buy when the close deviates > 2 sigma BELOW the
  // 20-step mean. Probe 20%; exits via the H25 probe machine.
  let fadeOk = false;
  if (p.fade_probe) {
    const h = st.hist.get(asset) ?? [];
    if (h.length >= p.fade_n) {
      const w = h.slice(-p.fade_n);
      const mu = fsum(w) / w.length;
      const sd = Math.pow(fsum(w.map((x) => Math.pow(x - mu, 2))) / w.length, 0.5);
      fadeOk = sd > 0 && (lc - mu) / sd < p.fade_z;
    }
  }
  if (fadeOk) {
    const reserved = sumBuyPending(st);
    const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
    let pct = Math.min(p.pb_pct, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
      st.entryStep.set(asset, step);
      st.pb.set(asset, { entryClose: lc, step });
      return { action: "buy", pct };
    }
    // Probe cannot execute — fall through to the v4 gate.
  }
  // H27: conviction vote — weighted vote over 6 signal groups + agreement bonus.
  let convOk = false;
  if (p.conviction_entry) {
    const votes: Record<string, boolean> = {
      r16: r16 !== null && r16 >= p.enter_r_mid,
      r48: r48 !== null && r48 >= p.enter_r_long,
      breadth: breadthNow() >= p.breadth_min,
      ema: lc > ema,
      z: (z.get(asset) ?? 0.0) >= p.enter_z,
      setup: burstOk || vcpOk || thrustOk || hammerOk,
    };
    const w: Record<string, number> = { r16: 0.25, r48: 0.20, breadth: 0.15, ema: 0.15, z: 0.15, setup: 0.10 };
    const npass = Object.values(votes).filter(Boolean).length;
    let raw = 0;
    for (const k of Object.keys(votes)) if (votes[k]) raw += w[k];
    const bonus = npass >= 5 ? 0.20 : npass >= 3 ? 0.10 : 0.0;
    const conv = Math.min(1.0, raw + bonus);
    let leader = false;
    if (mids.size > 0) {
      let best: string | null = null;
      let bestV = -Infinity;
      for (const [a, v] of mids) {
        if (v > bestV) {
          bestV = v;
          best = a;
        }
      }
      leader = asset === best;
    }
    convOk = conv >= p.conviction_min && leader;
  }
  if (r48 < p.enter_r_long && !burstOk && !vcpOk && !thrustOk && !hammerOk && !convOk) return { action: "hold" };
  // H8: regime-vol entry — only enter from a low-volatility regime.
  if (p.regime_vol) {
    const h = st.hist.get(asset) ?? [];
    if (h.length >= p.regime_vol_n + 16) {
      function rv(k: number): number {
        const ds: number[] = [];
        for (let i = k - 15; i <= k; i++) ds.push(h[i] - h[i - 1]);
        const mu = fsum(ds) / ds.length;
        return Math.pow(fsum(ds.map((d) => Math.pow(d - mu, 2))) / ds.length, 0.5);
      }
      const cur = rv(h.length - 1);
      const past: number[] = [];
      for (let k = h.length - p.regime_vol_n; k < h.length; k++) past.push(rv(k));
      past.sort((a, b) => a - b);
      const med = past[Math.floor(past.length / 2)];
      if (cur > med) return { action: "hold" };
    }
  }
  if (!dipOk && r16 < p.enter_r_mid && !burstOk && !vcpOk && !thrustOk && !hammerOk && !convOk) {
    return { action: "hold" };
  }
  let breadth = 0;
  for (const a of st.hist.keys()) {
    const r = ret(a, p.r_long);
    if (r !== null && r >= p.breadth_r_long) breadth++;
  }
  // H28: the uptrend composite (>= 60, Bull zone) REPLACES the breadth gate.
  if (p.uptrend_gate) {
    const comp = uptrendComp(st, step);
    if (comp === null || comp < p.uptrend_min) return { action: "hold" };
  } else if (breadth < p.breadth_min && !burstOk && !vcpOk && !thrustOk && !hammerOk && !convOk) {
    return { action: "hold" };
  }
  if (lc <= ema && !convOk) return { action: "hold" };
  if ((z.get(asset) ?? 0.0) < p.enter_z && !convOk) return { action: "hold" };
  if (p.strongest_only && mids.size > 0) {
    let best: string | null = null;
    let bestV = -Infinity;
    for (const [a, v] of mids) {
      if (v > bestV) {
        bestV = v;
        best = a;
      }
    }
    if (best !== asset) return { action: "hold" };
  }
  const reserved = sumBuyPending(st);
  const freePct = eq > 0 ? Math.trunc(Number(st.btc - reserved) / eq * 100) : 0;
  // H21: the leader is capped at max position %; the rest goes to the runner-up.
  let pct = Math.min(p.split_entry ? p.split_leader_pct : p.buy_base, freePct);
  // H9: the initial buy is also capped by the vol-target weight.
  if (p.vol_target) {
    const h = st.hist.get(asset) ?? [];
    if (h.length > p.vol_lookback) {
      const ds: number[] = [];
      for (let i = h.length - p.vol_lookback; i < h.length; i++) ds.push(h[i] - h[i - 1]);
      const mu = fsum(ds) / ds.length;
      const rv = Math.pow(fsum(ds.map((d) => Math.pow(d - mu, 2))) / ds.length, 0.5);
      const wTgt = rv > 0 ? Math.min(p.vol_target_vol / rv, 1.0) : 1.0;
      pct = Math.min(pct, Math.floor(Math.trunc(wTgt * 100) / 20) * 20);
    }
  }
  if (pct < 20) return { action: "hold" };
  pct = Math.floor(pct / 20) * 20;
  // H22: the initial buy is capped by the exposure ceiling (composite + FTD
  // overlay; FTD = the first entry step = the rally confirmation).
  if (p.exposure_ceiling) {
    if (st.ftdStep === null) st.ftdStep = step;
    pct = Math.min(pct, Math.floor(finalCeiling(st, step) / 20) * 20);
    if (pct < 20) return { action: "hold" };
  }
  st.pending.set(asset, { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), t });
  st.entryStep.set(asset, step);
  // H21: mark the runner-up (second-strongest r16) for a 20% buy on its line
  // within split_window steps.
  if (p.split_entry) {
    const others = new Map([...mids].filter(([a]) => a !== asset));
    if (others.size > 0) {
      let runner: string | null = null;
      let bestV = -Infinity;
      for (const [a, v] of others) {
        if (v > bestV) {
          bestV = v;
          runner = a;
        }
      }
      if (runner !== null) st.split = { asset: runner, pct: p.split_runner_pct, until: step + p.split_window };
    }
  }
  // H20: set the time-stop deadline at the first entry (pyramid does not reset it).
  if (p.time_stop && !st.timeStop.has(asset)) {
    st.timeStop.set(asset, { deadline: step + p.time_stop_n, entryClose: lc });
  }
  // H19: set the bracket at entry — contraction low = lowest low of the last
  // bracket_n steps (log low); stop = low - buffer; target = entry + 2R.
  // The first bracket wins (pyramid does not change stop/target).
  if (p.minervini_bracket && !st.bracket.has(asset)) {
    const hlA = st.hl.get(asset) ?? [];
    if (hlA.length >= 5) {
      const clow = Math.min(...hlA.slice(-p.bracket_n).map(([, l]) => l));
      const stop = clow - Math.log1p(p.bracket_stop_buf);
      const risk = lc - stop;
      if (risk > 0) st.bracket.set(asset, { stop, target: lc + p.bracket_target_r * risk });
    }
  }
  return { action: "buy", pct };
}

// ---------- line protocol ----------

const HOLD: Decision = { action: "hold" };
const st = newState();
let lastT: number | null = null;
let step = -1;

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line, an empty line is a line, and a last line with no newline is
 * yielded too. Each is answered before the next is read on.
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

/**
 * The decision for one candle line. A line it cannot read (not JSON, a price
 * that is not a U64 decimal of at most 20 digits) is answered hold, so it stays
 * in lockstep whatever comes. The step index counts distinct candle times: the
 * first distinct t is step 0, one step per 15 minutes, in ETH/SOL/RAY line order.
 */
function decideLine(line: string): Decision {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, high, low, close } = c;
  const priceRe = /^[0-9]{1,20}$/;
  if (
    typeof asset !== "string" ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof high !== "string" ||
    typeof low !== "string" ||
    typeof close !== "string" ||
    !priceRe.test(open) ||
    !priceRe.test(high) ||
    !priceRe.test(low) ||
    !priceRe.test(close)
  ) {
    return HOLD;
  }
  const tt = t as number;
  if (lastT === null || tt !== lastT) {
    step++;
    lastT = tt;
  }
  return decide(st, step, {
    asset,
    t: tt,
    o: BigInt(open),
    h: BigInt(high),
    l: BigInt(low),
    c: BigInt(close),
  });
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decideLine(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}

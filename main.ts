// BTC Ledger v12-repair — re-authored in the PRIMARY session (cron job btc-ledger-v12-repair).
// H87: v11 (H71 dip-rotation) + MR probe z-entry -3.0 (H75) + mr_no_poison (H84)
// + blend_minz 1.0 (H77). Target lokal tercatat: skor 1.121674, final 1.149235,
// DD 2.40%, 5 trade; boot median 1.013576 / mean 1.001799 / >1.02: 18/40.
// Diterjemahkan dari strat44.py (referensi Python) + ITER2-PLAN Iterasi 32 (H87)
// + STRATEGY.md + dokumen kit (protokol line JSON). main.ts ter-commit TIDAK
// pernah dibaca sebelum penulisan ulang ini (aturan anti-gagal reproduces).
//
// Hipotesis H87: probe mean-reversion 20% membeli saat z20 < -3.0 dengan
// half-life AR(1) viable [5,60], keluar saat z20 kembali >= 0 / stop -3.0 /
// max-hold 30 langkah; jual probe TIDAK meracuni re-entry utama (tanpa
// last_sell_step / last_trail_level / last_sell_price) sehingga entry utama
// tak lagi terblokir cooldown/markup pasca-jual probe; lantai min-z 1.0
// memastikan seluruh horizon blend mendukung entry utama.
//
// Bukti yang mendasari stack ini (diag84/diag84b, ITER2-PLAN Iterasi 32):
// trade probe-nya sendiri UNTUNG (+1,47%/+0,68%/+1,52%/+0,44% di tiga window
// bootstrap katastropik w2/w32/w8) — kerusakannya murni efek samping jual
// probe yang meracuni reentry_markup 1% + cooldown 8 langkah entry utama
// (w2: entry SOL 68 terblokir -> beli ETH 71, delta -3,97%; w32: entry ETH
// 120 terblokir -> beli SOL 122, delta -3,86%; w8: entry RAY 241 tertunda
// markup, delta -1,56%). H84 (no-poison) memulihkan median bootstrap penuh
// ke level v11 (1.008085) dan H77 (min-z 1.0) mengangkatnya ke 1.013576 —
// keduanya tanpa mengubah satu pun trade full-window (probe RAY 61->63 dan
// tiga trade utama v11 tetap identik; full 1.121674).
//
// Protokol agent-fun/btc-ledger/v1: satu JSON candle per baris di stdin,
// satu keputusan JSON per baris di stdout, sebelum baris berikutnya dibaca.
// Harga adalah string integer desimal pBTC per unit; fill terjadi di open
// candle berikutnya (t + 15 menit), fee 0.3% per sisi. Node 22 menjalankan
// TypeScript ini apa adanya; tanpa dependensi, tanpa build step.

const STEP_MS = 15 * 60_000;
const PBTC = 1000000000000n; // 10^12 pBTC = 1 BTC (ledger memakai BigInt eksak)
const PBTC_NUM = 1e12;
const HOLD = { action: "hold" } as const;

type Asset = "ETH" | "SOL" | "RAY";
const ASSETS: Asset[] = ["ETH", "SOL", "RAY"];

// Parameter H87 = default strat44 + override iterasi 32. Flag jalur yang mati
// di H87 ditulis false agar ekspresi gate tetap sama persis dengan Python.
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
  exit_r_mid: null as number | null,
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
  reentry_mode: "markup" as const,
  rotate_margin: 0.0,
  breadth_hold_trail: false,
  breadth_hold_shock: false,
  take_profit: 0.0,
  minervini_bracket: true,
  bracket_stop_buf: 0.01,
  bracket_target_r: 2.0,
  bracket_n: 20,
  para_exit: true,
  para_redclose: true,
  para_r16: 0.03,
  para_run: 3,
  para_accel: 1.0,
  para_extreme_r16: 0.06,
  mover_exit: true,
  mover_r16: 0.07,
  post_exit_blackout: true,
  post_exit_n: 3,
  blend_entry: true,
  blend_thr: 2.0,
  blend_look: 48,
  blend_minz: 1.0,
  dip_rot: true,
  dip_rot_pct: 0.015,
  dip_rot_max: 0.08,
  dip_rot_win: 16,
  mr_probe: true,
  mr_z_entry: -3.0,
  mr_z_exit: 0.0,
  mr_z_stop: -3.0,
  mr_max_hold: 30,
  mr_hl_min: 5,
  mr_hl_max: 60,
  mr_pct: 20,
  mr_no_poison: true,
  // Jalur yang mati di H87 (flag tetap false; cabangnya tidak pernah dieksekusi).
  vol_target: false,
  exposure_ceiling: false,
  time_stop: false,
  split_entry: false,
  pb_probe: false,
  fade_probe: false,
  burst_entry: false,
  vcp_entry: false,
  thrust_entry: false,
  hammer_entry: false,
  conv_entry: false,
  accel_entry: false,
  accel_probe: false,
  scan_breakout_entry: false,
  scan_probe: false,
  squeeze_entry: false,
  mh_entry: false,
  rls_entry: false,
  uptrend_gate: false,
  top_exit: false,
  regime_exit: false,
  dist_exit: false,
  rsi_exit: false,
  spread_exit: false,
  ichimoku_exit: false,
  adx_exhaust_exit: false,
  vol_spike_exit: false,
  supertrend_exit: false,
  cdl_top_exit: false,
  aroon_exit: false,
  kalman_exit: false,
  cusum_exit: false,
  mra_exit: false,
  bayes_shrink: false,
  turtle_skip: false,
  atr_trail: false,
  corr_rot: false,
  vol_regime: false,
  rot_strong_z: false,
  slip_breakeven: false,
  roll_filter: false,
  ict_gate: false,
  ta_resist_gate: false,
  clf_probe: false,
  postmortem: false,
  burst_contract: false,
  partial_euphoria: false,
  regime_vol: false,
  or_bracket: false,
};

interface Candle {
  asset: Asset;
  t: number;
  o: bigint;
  h: bigint;
  l: bigint;
  c: bigint;
}

interface Pending {
  side: "buy" | "sell";
  amount: bigint;
  pt: number;
}

interface State {
  hist: Partial<Record<Asset, number[]>>;
  opens: Partial<Record<Asset, number[]>>;
  hl: Partial<Record<Asset, [number, number][]>>;
  ema: Partial<Record<Asset, number>>;
  btc: bigint;
  qty: Partial<Record<Asset, bigint>>;
  pending: Partial<Record<Asset, Pending>>;
  latest: Partial<Record<Asset, bigint>>;
  peak: number;
  standdown_until: number;
  guard_latched: boolean;
  last_sell_step: Partial<Record<Asset, number>>;
  last_sell_price: Partial<Record<Asset, bigint>>;
  cost: Partial<Record<Asset, [bigint, number]>>;
  realized: number;
  entry_step: Partial<Record<Asset, number>>;
  pos_peak: Partial<Record<Asset, number>>;
  last_trail_level: Partial<Record<Asset, number>>;
  bracket: Partial<Record<Asset, { stop: number; target: number }>>;
  stage: Partial<Record<Asset, number>>;
  step: number;
  mr: Partial<Record<Asset, { step: number }>>;
  mr_nopoison: Partial<Record<Asset, boolean>>;
  para_watch: Partial<Record<Asset, { red_close: number; red_high: number }>>;
  post_exit_until: number;
  sold_leader: Asset | null;
  sold_step: number;
}

function newState(): State {
  return {
    hist: {},
    opens: {},
    hl: {},
    ema: {},
    btc: PBTC,
    qty: {},
    pending: {},
    latest: {},
    peak: PBTC_NUM,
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
    stage: {},
    step: 0,
    mr: {},
    mr_nopoison: {},
    para_watch: {},
    post_exit_until: -1,
    sold_leader: null,
    sold_step: -1,
  };
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function pstdev(xs: number[]): number {
  const mu = mean(xs);
  return Math.sqrt(xs.reduce((a, v) => a + (v - mu) * (v - mu), 0) / xs.length);
}

// H37 (skill mean-reversion): z-score log close atas rolling window n.
function zscore20(h: number[], n: number): number | null {
  if (h.length < n) return null;
  const w = h.slice(-n);
  const mu = mean(w);
  const sd = pstdev(w);
  if (sd === 0) return null;
  return (h[h.length - 1] - mu) / sd;
}

// H37 (skill mean-reversion, metode AR(1)): half-life dari regresi delta_X ~
// alpha + beta*X atas trailing n log close. -1.0 bila beta >= 0 (tidak
// mean-reverting); null bila data belum cukup.
function halfLife(h: number[], n: number): number | null {
  if (h.length < n + 1) return null;
  const len = h.length;
  const x: number[] = [];
  const y: number[] = [];
  for (let j = 0; j < n; j++) {
    x.push(h[len - n - 1 + j]);
    y.push(h[len - n + j] - h[len - n - 1 + j]);
  }
  const mx = mean(x);
  const my = mean(y);
  let sxx = 0;
  for (let j = 0; j < n; j++) sxx += (x[j] - mx) * (x[j] - mx);
  if (sxx === 0) return null;
  let beta = 0;
  for (let j = 0; j < n; j++) beta += (x[j] - mx) * (y[j] - my);
  beta /= sxx;
  if (beta >= 0) return -1.0;
  return -Math.log(2) / Math.log(1 + beta);
}

// H65 blended lookback + H66/H67: daftar z-score momentum 3 horizon
// (z8/z16/z48); tiap z vs distribusi trailing `look` nilai return horizon
// yang sama. Null bila data belum cukup (butuh look+48 close).
function blendZs(st: State, asset: Asset, look: number): number[] | null {
  const h = st.hist[asset];
  if (h === undefined || h.length < look + 48) return null;
  const zs: number[] = [];
  for (const n of [8, 16, 48]) {
    const vals: number[] = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    const mu = mean(vals);
    let sd = pstdev(vals);
    if (sd === 0) sd = 1e-9;
    zs.push((h[h.length - 1] - h[h.length - 1 - n] - mu) / sd);
  }
  return zs;
}

// H65: rata-rata z-score momentum 3 horizon (bobot sama 1/3 tiap horizon).
function blendZ(st: State, asset: Asset, look: number): number | null {
  const zs = blendZs(st, asset, look);
  if (zs === null) return null;
  return (zs[0] + zs[1] + zs[2]) / 3;
}

// H71 (skill downtrend-duration-analyzer: peak-to-trough depth): pullback %
// harga sekarang dari peak close `lookback` langkah terakhir.
function dipPctNow(st: State, asset: Asset, lookback: number): number | null {
  const h = st.hist[asset];
  if (h === undefined || h.length < 2) return null;
  const lb = h.length >= lookback ? h.slice(-lookback) : h;
  return 1.0 - Math.exp(h[h.length - 1] - Math.max(...lb));
}

// H39 (skill correlation-analysis): Pearson rolling atas log-return 1-langkah
// aset a vs b, jendela w berakhir di indeks selaras terakhir.
function rollCorr20(st: State, a: Asset, b: Asset, w: number): number | null {
  const ha = st.hist[a];
  const hb = st.hist[b];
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
  const mx = mean(ra);
  const my = mean(rb);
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

// Total holdings: saldo BTC + semua posisi dinilai di close terakhir.
function equity(st: State): number {
  let e = Number(st.btc);
  for (const a of ASSETS) {
    const q = st.qty[a];
    if (q !== undefined && q > 0n) {
      const latest = st.latest[a];
      if (latest !== undefined) e += Number(q * latest) / PBTC_NUM;
    }
  }
  return e;
}

// Terapkan fill order yang diputuskan di line aset ini satu langkah lalu:
// fill hanya bila line ini tepat t + 15 menit dari keputusan (bila tidak,
// order ditolak engine karena aset tak punya candle di langkah berikut).
// Cerminkan ledger house secara eksak (BigInt): buy membayar spend dengan
// fee 0.3%, sell menerima gross setelah fee 0.3%.
function applyFill(st: State, asset: Asset, t: number, openPx: bigint): void {
  const pend = st.pending[asset];
  if (pend === undefined) return;
  // H84: flag nopoison dikonsumsi di sini — sell probe MR yang sedang fill
  // tidak mencatat last_sell_price (markup re-entry tak teracuni).
  const nopoison = st.mr_nopoison[asset] === true;
  delete st.mr_nopoison[asset];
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
    const q = ((spend * 9970n) / 10000n) * PBTC / openPx;
    if (q <= 0n) return;
    st.btc -= spend;
    st.qty[asset] = (st.qty[asset] ?? 0n) + q;
    const prevPeak = st.pos_peak[asset] ?? -1e18;
    st.pos_peak[asset] = Math.max(prevPeak, Math.log(Number(openPx)));
    const cq = st.cost[asset] ?? [0n, 0];
    cq[0] += q;
    cq[1] += Number(spend);
    st.cost[asset] = cq;
  } else {
    const q = amount;
    const gross = (q * openPx) / PBTC;
    const proceeds = (gross * 9970n) / 10000n;
    st.btc += proceeds;
    st.qty[asset] = (st.qty[asset] ?? 0n) - q;
    if ((st.qty[asset] ?? 0n) <= 0n) {
      delete st.pos_peak[asset];
      delete st.stage[asset];
      delete st.bracket[asset];
      delete st.mr[asset];
      delete st.para_watch[asset];
    }
    // H84: sell probe MR tak mencatat last_sell_price (markup re-entry tak
    // teracuni); sell posisi utama mencatat seperti biasa.
    if (!nopoison) st.last_sell_price[asset] = openPx;
    const cq = st.cost[asset];
    if (cq !== undefined && cq[0] > 0n) {
      const avg = cq[1] / Number(cq[0]);
      const pnl = Number(proceeds) - Number(q) * avg;
      st.realized += pnl;
      cq[0] -= q;
      cq[1] -= Number(q) * avg;
    }
  }
}

function retOf(st: State, a: Asset, n: number): number | null {
  const h = st.hist[a];
  if (h === undefined || h.length <= n) return null;
  return h[h.length - 1] - h[h.length - 1 - n];
}

function maxByKey<T>(xs: T[], key: (x: T) => number): T {
  let best = xs[0];
  let bestV = key(best);
  for (let i = 1; i < xs.length; i++) {
    const v = key(xs[i]);
    if (v > bestV) {
      bestV = v;
      best = xs[i];
    }
  }
  return best;
}

interface Decision {
  action: "hold" | "buy" | "sell";
  pct?: number;
}

function decide(st: State, step: number, cd: Candle): Decision {
  const asset = cd.asset;
  const t = cd.t;
  const o = cd.o;
  const c = cd.c;
  st.step = step;

  applyFill(st, asset, t, o);
  st.latest[asset] = c;
  const lc = Math.log(Number(c));
  const hist = st.hist[asset] ?? [];
  hist.push(lc);
  st.hist[asset] = hist;
  const opens = st.opens[asset] ?? [];
  opens.push(o > 0n ? Math.log(Number(o)) : lc);
  st.opens[asset] = opens;
  const hl = st.hl[asset] ?? [];
  hl.push([Math.log(Number(cd.h)), Math.log(Number(cd.l))]);
  st.hl[asset] = hl;
  const a1 = 2.0 / (P.ema_len + 1);
  st.ema[asset] = st.ema[asset] === undefined ? lc : st.ema[asset] + a1 * (lc - st.ema[asset]);

  const mids: Partial<Record<Asset, number>> = {};
  for (const a of ASSETS) {
    const r = retOf(st, a, P.r_mid);
    if (r !== null) mids[a] = r;
  }
  const z: Partial<Record<Asset, number>> = {};
  const midVals = Object.values(mids) as number[];
  if (midVals.length >= 2) {
    const mu = mean(midVals);
    let sd = pstdev(midVals);
    if (sd === 0) sd = 1e-9;
    for (const a of ASSETS) {
      if (mids[a] !== undefined) z[a] = (mids[a] as number - mu) / sd;
    }
  }

  const eq = equity(st);
  if (eq > st.peak) st.peak = eq;
  const dd = st.peak > 0 ? (st.peak - eq) / st.peak : 0.0;
  if (dd >= P.guard_dd && !st.guard_latched) {
    st.guard_latched = true;
    st.standdown_until = step + P.guard_cooldown;
    st.peak = eq;
  } else if (dd < P.guard_dd) {
    st.guard_latched = false;
  }
  if (P.loss_budget > 0 && st.realized <= -P.loss_budget * PBTC_NUM) {
    st.standdown_until = Math.max(st.standdown_until, step + P.loss_cooldown);
    st.realized = 0.0;
  }

  const heldQty = st.qty[asset] ?? 0n;
  const r16 = retOf(st, asset, P.r_mid);
  const r48 = retOf(st, asset, P.r_long);
  const ema = st.ema[asset] ?? lc;

  if (heldQty > 0n) {
    const prevPeak = st.pos_peak[asset] ?? lc;
    if (lc > prevPeak) st.pos_peak[asset] = lc;
    // H37: posisi probe MR dikelola HANYA oleh aturan z-score (exit saat z20
    // kembali >= 0, stop saat z20 <= -3, time-stop 3x half-life) + shock/
    // guard; trail/fade/EMA/pyramid/ceiling tidak berlaku untuk probe.
    // Exit probe diizinkan di late window.
    const mr = st.mr[asset];
    if (mr !== undefined) {
      const z20 = zscore20(hist, 20);
      const mrFire =
        (z20 !== null && (z20 >= P.mr_z_exit || z20 <= P.mr_z_stop)) ||
        step - mr.step >= P.mr_max_hold;
      const mrShock = (o > 0n ? Math.log(Number(c)) - Math.log(Number(o)) : 0.0) < P.shock;
      const mrGuard = step < st.standdown_until;
      if (mrFire || mrShock || mrGuard) {
        if (P.mr_no_poison) {
          // H84: jual probe MR tak meracuni re-entry utama — jangan catat
          // last_sell_step / last_trail_level, dan tandai pending agar
          // applyFill tak mencatat last_sell_price (markup 1%).
          st.mr_nopoison[asset] = true;
        } else {
          st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(P.trail);
          st.last_sell_step[asset] = step;
        }
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        delete st.entry_step[asset];
        delete st.mr[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }

    const shock = o > 0n ? Math.log(Number(c)) - Math.log(Number(o)) : 0.0;
    const stage = st.stage[asset] ?? 0;
    const late = P.end_no_exit >= 0 && step >= P.end_no_exit;
    if (late && P.late_block_shock) {
      // Pure hold di late window: house melikuidasi di close terakhir juga,
      // jadi exit di sini hanya membayar fee dan mengunci dip. Satu-satunya
      // pengecualian adalah guard drawdown yang ter-latch.
      if (P.late_allow_guard && step < st.standdown_until) {
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: "sell", pct: 100 };
      }
      return { action: "hold" };
    }
    // Trail 1.5% dari peak; bracket Minervini (H19) MENGGANTIKAN trail %
    // tetap sebagai exit utama bila bracket sudah ditetapkan saat entry.
    let trailHit = lc < (st.pos_peak[asset] ?? lc) - Math.log1p(P.trail);
    if (P.minervini_bracket && st.bracket[asset] !== undefined) {
      const br = st.bracket[asset] as { stop: number; target: number };
      trailHit = lc < br.stop || lc >= br.target;
    }
    const fade = false; // exit_r_mid null di H87: momentum-fade mati
    const emaExit = false; // exit_ema false di H87
    const timeStopHit = false; // time_stop false di H87
    // Shock dan guard-standdown selalu exit penuh. Di late window hanya
    // keduanya yang fire; selain itu fade/EMA/trail ikut fire.
    if ((shock < P.shock || step < st.standdown_until)) {
      st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(P.trail);
      st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
      st.last_sell_step[asset] = step;
      delete st.entry_step[asset];
      return { action: "sell", pct: 100 };
    }
    // H29/H30: exit kelelahan parabolik — candle merah pertama setelah run
    // hijau parabolik meng-arm watch; close berikut menembus close candle
    // merah itu = exit. Di fase Euphoria (r16p >= 6%) red close itu sendiri
    // adalah exit (H30), tanpa menunggu break.
    let paraFire = false;
    if (P.para_exit) {
      const h = hist;
      const op = opens;
      const hlArr = hl;
      if (h.length >= 18 && op.length === h.length && hlArr.length === h.length && o > 0n) {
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
        const armed = run >= P.para_run && r16p >= P.para_r16 && acc !== null && acc > P.para_accel;
        if (lc < Math.log(Number(o)) && armed) {
          if (P.para_redclose && r16p >= P.para_extreme_r16) {
            paraFire = true;
          } else {
            const lastHl = hlArr[hlArr.length - 1];
            st.para_watch[asset] = { red_close: lc, red_high: lastHl[0] };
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
    // H32: big-mover exhaustion — keluar saat event big-mover (r16 >= 7%,
    // top-1% distribusi r16 window): forward outcome pasca-mover ekstrem
    // adalah exhaustion, bukan kelanjutan.
    const moverFire = P.mover_exit && r16 !== null && r16 >= P.mover_r16;
    if (!late) {
      const trailHold = false; // breadth_hold_trail false di H87
      if ((trailHit || fade || emaExit || timeStopHit || paraFire || moverFire) && !trailHold) {
        // H35: exit para/mover = top parabolik — kunci kas selama
        // post_exit_n langkah agar tidak langsung di-deploy ke aset kedua
        // atas gate basi (racun H32). H39/H71: catat leader yang dijual
        // sebagai acuan rotasi (dip-rotation H71).
        if (paraFire || moverFire) {
          st.sold_leader = asset;
          st.sold_step = step;
        }
        if (P.post_exit_blackout && (paraFire || moverFire)) {
          st.post_exit_until = step + P.post_exit_n;
        }
        st.last_trail_level[asset] = (st.pos_peak[asset] ?? lc) - Math.log1p(P.trail);
        st.pending[asset] = { side: "sell", amount: heldQty, pt: t };
        st.last_sell_step[asset] = step;
        delete st.entry_step[asset];
        return { action: "sell", pct: 100 };
      }
    }
    // Pyramid: tambah 40% bila tren berlanjut (r16 >= 1%) dan >= 8 langkah
    // sejak entry, selama kas bebas >= 20% ekuitas.
    if (
      stage === 0 &&
      r16 !== null &&
      r16 >= P.pyramid_r_mid &&
      step - (st.entry_step[asset] ?? step) >= P.pyramid_after &&
      Number(st.btc) >= P.pyramid_min_btc * eq
    ) {
      let reserved = 0n;
      for (const a of ASSETS) {
        const pd = st.pending[a];
        if (pd !== undefined && pd.side === "buy") reserved += pd.amount;
      }
      const freePct = Math.trunc((Number(st.btc - reserved) / eq) * 100);
      let pct = Math.min(P.pyramid_pct, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending[asset] = { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), pt: t };
        st.entry_step[asset] = step;
        return { action: "buy", pct };
      }
    }
    return { action: "hold" };
  }

  // Cabang tidak-pegang: kas hasil scale-out tetap di BTC (stage tak pernah 1
  // di H87 — take_profit dan stage_sell_pct mati), lalu guard/blackout.
  if (Object.values(st.stage).some((v) => v === 1)) return { action: "hold" };
  if (step < st.standdown_until) return { action: "hold" };
  // H35: blackout pasca-exit para/mover — kas bebas tidak di-deploy ke aset
  // kedua sebelum tren pulih (cooling pasca-top parabolik).
  if (step < st.post_exit_until) return { action: "hold" };
  if (step >= P.end_no_buy) return { action: "hold" };
  if (step - (st.last_sell_step[asset] ?? -1e9) < P.cooldown) return { action: "hold" };
  // H2: re-entry di atas harga jual terakhir + markup 1%.
  const lsp = st.last_sell_price[asset];
  if (lsp !== undefined && Number(c) <= Number(lsp) * (1.0 + P.reentry_markup)) {
    return { action: "hold" };
  }
  if (r16 === null || r48 === null) return { action: "hold" };

  // H71 dip-rotation: di jendela rotasi pasca-exit para/mover, beli aset yang
  // pullback-nya (peak-to-trough depth, dari peak 16 langkah) sudah >= 1.5%
  // (dan <= 8%) DAN aset itu pick korelasi TERTINGGI vs leader yang dijual.
  // Hanya me-waive r16 dan z — r48 (tren panjang utuh) dan breadth TIDAK
  // di-waive; leader yang dijual dikecualikan; blackout H35 didahulukan.
  let dipRotOk = false;
  if (P.dip_rot) {
    const sl = st.sold_leader;
    if (sl !== null && asset !== sl && step - (st.sold_step ?? -1e9) <= P.dip_rot_win) {
      const dip = dipPctNow(st, asset, 16);
      if (dip !== null && P.dip_rot_pct <= dip && dip <= P.dip_rot_max && lc > ema) {
        const corrs: Partial<Record<Asset, number>> = {};
        for (const a of ASSETS) {
          if (a === sl) continue;
          const cc = rollCorr20(st, a, sl, 20);
          if (cc !== null) corrs[a] = cc;
        }
        const keys = Object.keys(corrs) as Asset[];
        if (keys.length > 0 && asset === maxByKey(keys, (a) => corrs[a] as number)) {
          dipRotOk = true;
        }
      }
    }
  }
  // Jalur entry alternatif lain mati di H87 (burst/VCP/thrust/hammer/
  // conviction/accel/ORB/scan/squeeze/multi-horizon/RLS): flag tetap false.
  const burstOk = false;
  const burstContractOk = false;
  const vcpOk = false;
  const thrustOk = false;
  const hammerOk = false;
  const convOk = false;
  const accelOk = false;
  const orbOk = false;
  const scanOk = false;
  const squeezeOk = false;
  const mhOk = false;
  const rlsOk = false;
  // H65 blended lookback + H70/H77 min-z: entry bila rata-rata z-score
  // momentum 3 horizon >= 2.0 DAN horizon z TERENDAH >= 1.0 (band
  // ketidakpastian tidak boleh straddle zero) DAN aset pemimpin r16.
  let blendOk = false;
  if (P.blend_entry) {
    const bl = blendZ(st, asset, P.blend_look);
    const midKeys = Object.keys(mids) as Asset[];
    const leader16 = midKeys.length > 0 && asset === maxByKey(midKeys, (a) => mids[a] as number);
    let minzOk = true;
    if (P.blend_minz > 0) {
      const zsBl = blendZs(st, asset, P.blend_look);
      minzOk = zsBl !== null && Math.min(...zsBl) >= P.blend_minz;
    }
    blendOk = bl !== null && bl >= P.blend_thr && leader16 && minzOk;
  }
  // H37: probe beli saat z20 < -3.0 (H75: ambang Moderate -2.0 diperketat ke
  // -3.0) DAN half-life AR(1) trailing 60 langkah dalam [5, 60] (viabilitas
  // skill; beta >= 0 = tren, bukan mean-reversion -> tak ada probe). Ukuran
  // 20% agar tidak mengunci kas untuk entry rally utama; exit via mesin mr
  // (mean-cross 0 / stop -3 / time-stop 30), BUKAN mesin pb. Probe adalah
  // jalur TAMBAHAN, bukan pengganti gate utama.
  let mrOk = false;
  if (P.mr_probe) {
    const z20 = zscore20(hist, 20);
    if (z20 !== null && z20 < P.mr_z_entry) {
      const hlV = halfLife(hist, 60);
      mrOk = hlV !== null && hlV > 0 && P.mr_hl_min <= hlV && hlV <= P.mr_hl_max;
    }
  }
  if (mrOk) {
    let reserved = 0n;
    for (const a of ASSETS) {
      const pd = st.pending[a];
      if (pd !== undefined && pd.side === "buy") reserved += pd.amount;
    }
    const freePct = Math.trunc((Number(st.btc - reserved) / eq) * 100);
    let pct = Math.min(P.mr_pct, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending[asset] = { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), pt: t };
      st.entry_step[asset] = step;
      st.mr[asset] = { step };
      return { action: "buy", pct };
    }
    // Probe tak bisa dieksekusi (kas < 20% ekuitas) -> jatuh ke gate utama.
  }

  // Gate utama v4 (dengan jalur alternatif sebagai pengganti bukti r48/
  // breadth): r48 >= 2% ATAU salah satu jalur alternatif fire.
  if (
    r48 < P.enter_r_long &&
    !burstOk && !burstContractOk && !vcpOk && !thrustOk && !hammerOk &&
    !convOk && !accelOk && !orbOk && !scanOk && !blendOk && !squeezeOk &&
    !mhOk && !rlsOk
  ) {
    return { action: "hold" };
  }
  if (
    r16 < P.enter_r_mid &&
    !burstOk && !burstContractOk && !vcpOk && !thrustOk && !hammerOk &&
    !convOk && !accelOk && !orbOk && !scanOk && !blendOk && !squeezeOk &&
    !mhOk && !dipRotOk && !rlsOk
  ) {
    return { action: "hold" };
  }
  let breadth = 0;
  for (const a of ASSETS) {
    const r = retOf(st, a, P.r_long);
    if (r !== null && r >= P.breadth_r_long) breadth++;
  }
  if (
    breadth < P.breadth_min &&
    !burstOk && !burstContractOk && !vcpOk && !thrustOk && !hammerOk &&
    !convOk && !accelOk && !orbOk && !scanOk && !blendOk && !squeezeOk &&
    !mhOk && !rlsOk
  ) {
    return { action: "hold" };
  }
  // Rotasi pasca-exit berbasis korelasi (H39) mati di H87 — dip-rotation
  // H71 yang dipakai; corr_pick tetap false.
  const corrPick = false;
  if (lc <= ema && !convOk) return { action: "hold" };
  const volOk = false; // vol_regime false di H87
  const rotActive = false; // rot_strong_z false di H87
  if (
    (z[asset] ?? 0.0) < P.enter_z &&
    !convOk && !corrPick && !volOk && !rotActive && !dipRotOk
  ) {
    return { action: "hold" };
  }
  let reserved = 0n;
  for (const a of ASSETS) {
    const pd = st.pending[a];
    if (pd !== undefined && pd.side === "buy") reserved += pd.amount;
  }
  const freePct = Math.trunc((Number(st.btc - reserved) / eq) * 100);
  let pct = Math.min(P.buy_base, freePct);
  if (pct < 20) return { action: "hold" };
  pct = Math.floor(pct / 20) * 20;
  st.sold_leader = null; // H39: rotasi selesai — leader baru dibeli
  st.pending[asset] = { side: "buy", amount: BigInt(Math.floor((eq * pct) / 100)), pt: t };
  st.entry_step[asset] = step;
  // H19: tetapkan bracket saat entry — contraction low = low terendah 20
  // langkah terakhir (log low candle); stop = low - buffer 1%; target =
  // close entry + 2R. Referensi entry = close keputusan (fill open langkah
  // berikut hanya selisih kecil). Bracket pertama menang (pyramid tidak
  // mengubah stop/target).
  if (P.minervini_bracket && st.bracket[asset] === undefined) {
    const hlArr = st.hl[asset] ?? [];
    if (hlArr.length >= 5) {
      const win = hlArr.slice(-P.bracket_n);
      let clow = Infinity;
      for (const pair of win) if (pair[1] < clow) clow = pair[1];
      const stop = clow - Math.log1p(P.bracket_stop_buf);
      const risk = lc - stop;
      if (risk > 0) {
        st.bracket[asset] = { stop, target: lc + P.bracket_target_r * risk };
      }
    }
  }
  return { action: "buy", pct };
}

// Setiap baris stdin, dipisah "\n" saja dan di-decode UTF-8: "\r" tetap di
// dalam barisnya, baris kosong adalah baris, dan baris terakhir tanpa newline
// ikut dibaca. Setiap baris dijawab sebelum baris berikutnya dibaca.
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

const st = newState();
let t0: number | null = null;

// Keputusan untuk satu baris candle: baris yang tak terbaca (bukan JSON,
// harga bukan string desimal) dijawab hold agar tetap lockstep.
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
    (asset !== "ETH" && asset !== "SOL" && asset !== "RAY") ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" || !priceRe.test(open) ||
    typeof high !== "string" || !priceRe.test(high) ||
    typeof low !== "string" || !priceRe.test(low) ||
    typeof close !== "string" || !priceRe.test(close)
  ) {
    return HOLD;
  }
  if (t0 === null) t0 = t as number;
  // step = indeks langkah 15-menit sejak candle pertama (engine menghitung
  // langkah dari daftar candle BTC; selisih waktu menangani langkah yang
  // hilang karena BTC tak punya candle).
  const step = Math.round(((t as number) - (t0 as number)) / STEP_MS);
  return decide(st, step, {
    asset: asset as Asset,
    t: t as number,
    o: BigInt(open as string),
    h: BigInt(high as string),
    l: BigInt(low as string),
    c: BigInt(close as string),
  });
}

for await (const line of stdinLines()) {
  // Tunggu pipe menerima jawaban sebelum membaca lanjut: satu baris keluar
  // per baris masuk, lockstep.
  if (!process.stdout.write(`${JSON.stringify(decideLine(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}

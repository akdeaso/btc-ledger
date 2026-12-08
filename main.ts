// BTC Ledger v14 — H96 (enhancement iterasi 35, job btc-ledger-enhance-35, 2026-12-08).
//
// v13 + ukuran probe mean-reversion 20% -> 40% + exit probe z>=+1.5.
// Skor lokal (Python strat47, grade 2x deterministik): 1.126595 BTC
// (eksak 1126594624348 pBTC; final 1154276865019; DD 23982 ppm; 5 trade;
// fee 15544324889 pBTC), halves 1.0046/1.1300, bootstrap 40x median
// 1.013576 / mean 1.003252 / >1.02: 18/40 — lolos semua gerbang vs v13
// (1.123328; median 1.013576; mean 1.002158; >1.02: 18/40).
//
// Diagnosa yang mendasari (diag94.py / diag94b.py, baca dulu bila meragukan
// angka): probe full-window RAY 61->64 gross +2,0698% — net ekuitas
// +0,2917% pada ukuran 20% vs +0,5833% pada 40% (fee 2x0,3%), delta
// +0,2917% -> skor full diprediksi ~1,1266, terukur +0,003267. Di 40
// window bootstrap: 12 probe trade (gross mean +0,38%/trade), OVERLAP
// probe-held saat main entry = 0/40 window — biaya kuantisasi entry utama
// (60% bukan 80%) tidak ada di sampel. Exit probe z>=+1.5 (komponen H91,
// sudah tervalidasi robustness-only: 7/7 probe trade mencapai +1,5 dengan
// gross selalu lebih baik, tanpa satu pun window memburuk) menambah mean
// bootstrap +0,000756 atas H94 (ukuran saja) dan memperbaiki w0/w1/w32.
// H95 (stop probe -4.0) kalah dari H96 pada mean (+0,000244 vs +0,001094)
// dan didominasi. Yang mati di diagnosa dan TIDAK dipakai: probe exit
// trailing-stop 1% (seragam lebih buruk — w32 +1,46%/+2,16% z-exit vs
// -0,32%/0,00% trail), staged-entry/pyramid buy_base 80 (biaya 40% x leg
// RAY 230->238 +2,57% = 1,03% ekuitas), cap hl_max 30 (0 trade hl [20,60),
// no-op), mr_pct 60 (fee drag 12 x 0,36% > gross 0,6 x 4,57%).
//
// Strategi (v13, diringkas — detail penuh di STRATEGY.md):
// - Trend rider multi-horizon: entry bila r16 >= 1,2% DAN r48 >= 2% DAN
//   close > EMA-24 DAN breadth >= 2 (aset r48 >= 1,5%) DAN z cross-sectional
//   >= -0,5; ATAU jalur blend (rata-rata z8/z16/z48 >= 2,0, pemimpin r16,
//   min-z horizon >= 1,0); all-in 100% pada leader.
// - Dip-rotation pasca-exit para/mover: beli aset pullback 1,5-8% dari peak
//   16 langkah yang korelasi-20-nya TERTINGGI vs leader yang dijual
//   (spillover momentum), r48 utuh, close > EMA-24, z di-waive.
// - Probe mean-reversion 40%: beli saat z20 < -3,0 DAN half-life AR(1)
//   trailing-60 dalam [5, 60]; keluar saat z20 >= +1,5, stop z20 <= -3,0,
//   atau max-hold 30 langkah. Jual probe TIDAK meracuni re-entry utama
//   (no-poison), tapi probe sendiri kena cooldown 8 + markup 1% (throttle).
// - Exit utama: bracket Minervini (stop = contraction-low 20 langkah - 1%,
//   target = entry + 2R) sebagai trail; exit parabolik (first-red /
//   red-close ekstrem r16 >= 6%); big-mover exit (r16 >= 7%); shock
//   -1,5%; guard drawdown 2,5% (standdown 8); blackout 3 langkah pasca
//   exit para/mover; late window (langkah >= 264) pure-hold kecuali guard.
// - Fill di open langkah berikut; fee 0,3% per sisi; semua keputusan hanya
//   memakai candle yang sudah tutup (kausal, deterministik, tanpa random).
//
// Protokol (agent-fun/btc-ledger/v1, seperti baseline kit): satu baris JSON
// per candle masuk, satu keputusan JSON keluar per baris, sebelum baris
// berikutnya dibaca. Dijalankan grader sebagai `node /bot/main.ts`.
// Satu file, tanpa import, erasable TypeScript (node 22 menjalankannya
// apa adanya). Harga dipakai sebagai Number (double IEEE-754, sama seperti
// float Python yang dipakai strat referensi) untuk semua matematika log;
// pembagian floor Python `//` atas nilai positif = Math.floor(a / b).

const PBTC = 1e12;
const STEP_MS = 15 * 60_000;

// --- Konfigurasi H96 (v13 + mr_pct 40 + mr_z_exit 1.5) ---
const EMA_LEN = 24;
const R_MID = 16;
const R_LONG = 48;
const ENTER_R_MID = 0.012;
const ENTER_R_LONG = 0.02;
const ENTER_Z = -0.5;
const BUY_BASE = 100;
const PYRAMID_AFTER = 8;
const PYRAMID_R_MID = 0.010;
const PYRAMID_PCT = 40;
const PYRAMID_MIN_BTC = 0.20;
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
const DIP_LOOKBACK = 16;
const CORR_WIN = 20;
const MR_Z_ENTRY = -3.0;
const MR_Z_EXIT = 1.5;
const MR_Z_STOP = -3.0;
const MR_MAX_HOLD = 30;
const MR_HL_MIN = 5;
const MR_HL_MAX = 60;
const MR_PCT = 40;

// --- State (cermin new_state() strat referensi; hanya field yang dipakai
// jalur aktif v14; field inert (pb/accel/scan/cusum/dll) tidak pernah terisi
// pada konfigurasi ini dan sengaja tidak dibawa) ---
interface Pending { side: 'buy' | 'sell'; amount: number; t: number }
const st = {
  hist: {} as Record<string, number[]>,
  hl: {} as Record<string, Array<[number, number]>>,
  opens: {} as Record<string, number[]>,
  ema: {} as Record<string, number>,
  btc: PBTC,
  qty: {} as Record<string, number>,
  pending: {} as Record<string, Pending | undefined>,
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
  bracket: {} as Record<string, { stop: number; target: number }>,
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
  turtleSkip: {} as Record<string, boolean>,
};

// z-score log close atas rolling window n (H37; None bila data kurang / sd 0).
function zscore20(h: number[], n = 20): number | null {
  if (h.length < n) return null;
  const w = h.slice(-n);
  let mu = 0;
  for (const v of w) mu += v;
  mu /= w.length;
  let s = 0;
  for (const v of w) s += (v - mu) * (v - mu);
  s /= w.length;
  const sd = Math.sqrt(s);
  if (sd === 0) return null;
  return (h[h.length - 1] - mu) / sd;
}

// Half-life AR(1) atas trailing n log close (H37; -1 bila beta >= 0).
function halfLife(h: number[], n = 60): number | null {
  if (h.length < n + 1) return null;
  const x = h.slice(-n - 1, -1);
  const y: number[] = [];
  for (let i = h.length - n - 1; i < h.length - 1; i++) y.push(h[i + 1] - h[i]);
  let mx = 0;
  for (const v of x) mx += v;
  mx /= x.length;
  let my = 0;
  for (const v of y) my += v;
  my /= y.length;
  let sxx = 0;
  for (const v of x) sxx += (v - mx) * (v - mx);
  if (sxx === 0) return null;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) sxy += (x[i] - mx) * (y[i] - my);
  const beta = sxy / sxx;
  if (beta >= 0) return -1.0;
  return -Math.log(2) / Math.log(1 + beta);
}

// z-score momentum 3 horizon (H65; None bila data kurang dari look+48).
function blendZs(asset: string, look = 48): number[] | null {
  const h = st.hist[asset] || [];
  if (h.length < look + 48) return null;
  const zs: number[] = [];
  for (const n of [8, 16, 48]) {
    const vals: number[] = [];
    for (let k = h.length - look; k < h.length; k++) vals.push(h[k] - h[k - n]);
    let mu = 0;
    for (const v of vals) mu += v;
    mu /= vals.length;
    let s = 0;
    for (const v of vals) s += (v - mu) * (v - mu);
    s /= vals.length;
    let sd = Math.sqrt(s);
    if (sd === 0) sd = 1e-9;
    zs.push((h[h.length - 1] - h[h.length - 1 - n] - mu) / sd);
  }
  return zs;
}

// Rata-rata z blended 3 horizon, bobot sama (H65/H66).
function blendZ(asset: string, look = 48): number | null {
  const zs = blendZs(asset, look);
  if (zs === null) return null;
  const w = 1 / 3;
  return w * zs[0] + w * zs[1] + w * zs[2];
}

// Pullback % harga sekarang dari peak close lookback langkah (H71).
function dipPctNow(asset: string, lookback = 16): number | null {
  const h = st.hist[asset] || [];
  if (h.length < 2) return null;
  const lb = h.length >= lookback ? h.slice(-lookback) : h;
  let mx = -Infinity;
  for (const v of lb) if (v > mx) mx = v;
  return 1.0 - Math.exp(h[h.length - 1] - mx);
}

// Korelasi Pearson rolling atas log-return 1-langkah (H39).
function rollCorr20(a: string, b: string, w = 20): number | null {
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
  let mx = 0;
  for (const v of ra) mx += v;
  mx /= n;
  let my = 0;
  for (const v of rb) my += v;
  my /= n;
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

// Total holdings E = saldo BTC + posisi pada close terakhir.
function equity(): number {
  let e = st.btc;
  for (const a of Object.keys(st.qty)) {
    const q = st.qty[a];
    if (q > 0) e += (q * st.latest[a]) / PBTC;
  }
  return e;
}

// Jumlah buy yang masih menunggu fill (untuk free_pct).
function sumBuyPending(): number {
  let s = 0;
  for (const a of Object.keys(st.pending)) {
    const p = st.pending[a];
    if (p !== undefined && p.side === 'buy') s += p.amount;
  }
  return s;
}

// Terapkan fill order yang diputuskan pada line aset ini di langkah lalu:
// fill di open candle ini bila t == t_keputusan + 15 mnt; bila aset tak
// punya candle di langkah berikut, order gugur (tidak ada fill).
function applyFill(asset: string, t: number, openPx: number): void {
  const pend = st.pending[asset];
  if (pend === undefined) return;
  const nopoison = st.mrNopoison[asset] === true;
  delete st.mrNopoison[asset];
  const throttlePending = st.mrThrottlePending[asset] === true;
  delete st.mrThrottlePending[asset];
  if (t !== pend.t + STEP_MS) {
    delete st.pending[asset];
    return;
  }
  delete st.pending[asset];
  if (pend.side === 'buy') {
    const spend = pend.amount;
    const q = Math.floor((Math.floor((spend * 9970) / 10000) * PBTC) / openPx);
    if (q <= 0) return;
    st.btc -= spend;
    st.qty[asset] = (st.qty[asset] || 0) + q;
    const prev = st.posPeak[asset];
    const lp = Math.log(openPx);
    st.posPeak[asset] = prev === undefined ? lp : Math.max(prev, lp);
    let cq = st.cost[asset];
    if (cq === undefined) {
      cq = [0, 0];
      st.cost[asset] = cq;
    }
    cq[0] += q;
    cq[1] += spend;
  } else {
    const q = pend.amount;
    const gross = Math.floor((q * openPx) / PBTC);
    const proceeds = Math.floor((gross * 9970) / 10000);
    st.btc += proceeds;
    st.qty[asset] = (st.qty[asset] || 0) - q;
    if (st.qty[asset] <= 0) {
      delete st.posPeak[asset];
      delete st.stage[asset];
      delete st.bracket[asset];
      delete st.mr[asset];
      delete st.paraWatch[asset];
    }
    if (!nopoison) st.lastSellPrice[asset] = openPx;
    if (throttlePending) st.mrLastSellPrice[asset] = openPx;
    const cq = st.cost[asset];
    if (cq !== undefined && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      const pnl = proceeds - q * avg;
      st.realized += pnl;
      cq[0] -= q;
      cq[1] -= q * avg;
      if (st.qty[asset] <= 0 && pnl > 0) st.turtleSkip[asset] = true;
    }
  }
}

// --- Keputusan per baris candle ---
let lastT: number | null = null;
let step = 0;

function decide(line: string): { action: string; pct?: number } {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return { action: 'hold' };
  }
  if (c === null || typeof c !== 'object') return { action: 'hold' };
  const asset = c.asset;
  const t = c.t;
  const o = c.open;
  const hh = c.high;
  const ll = c.low;
  const cl = c.close;
  const u64 = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{1,20}$/.test(v);
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || !u64(o) || !u64(hh) || !u64(ll) || !u64(cl)) return { action: 'hold' };
  const tt = t as number;
  if (lastT === null) {
    lastT = tt;
  } else if (tt !== lastT) {
    step++;
    lastT = tt;
  }
  const op = Number(o);
  const hp = Number(hh);
  const lp = Number(ll);
  const cp = Number(cl);
  st.step = step;
  applyFill(asset, tt, op);
  st.latest[asset] = cp;
  const lc = Math.log(cp);
  let hist = st.hist[asset];
  if (hist === undefined) {
    hist = [];
    st.hist[asset] = hist;
  }
  hist.push(lc);
  let opens = st.opens[asset];
  if (opens === undefined) {
    opens = [];
    st.opens[asset] = opens;
  }
  opens.push(Math.log(op));
  let hls = st.hl[asset];
  if (hls === undefined) {
    hls = [];
    st.hl[asset] = hls;
  }
  hls.push([Math.log(hp), Math.log(lp)]);
  const a1 = 2.0 / (EMA_LEN + 1);
  if (st.ema[asset] === undefined) st.ema[asset] = lc;
  else st.ema[asset] = st.ema[asset] + a1 * (lc - st.ema[asset]);

  const ret = (a: string, n: number): number | null => {
    const h = st.hist[a];
    if (h === undefined) return null;
    return h.length > n ? h[h.length - 1] - h[h.length - 1 - n] : null;
  };
  const mids: Record<string, number> = {};
  for (const a of Object.keys(st.hist)) {
    const r = ret(a, R_MID);
    if (r !== null) mids[a] = r;
  }
  const z: Record<string, number> = {};
  const mvals = Object.values(mids);
  if (mvals.length >= 2) {
    let mu = 0;
    for (const v of mvals) mu += v;
    mu /= mvals.length;
    let s = 0;
    for (const v of mvals) s += (v - mu) * (v - mu);
    s /= mvals.length;
    const sd = Math.sqrt(s) || 1e-9;
    for (const a of Object.keys(mids)) z[a] = (mids[a] - mu) / sd;
  }

  const eq = equity();
  if (eq > st.peak) st.peak = eq;
  const dd = st.peak > 0 ? (st.peak - eq) / st.peak : 0.0;
  if (dd >= GUARD_DD && !st.guardLatched) {
    st.guardLatched = true;
    st.standdownUntil = step + GUARD_COOLDOWN;
    st.peak = eq;
  } else if (dd < GUARD_DD) {
    st.guardLatched = false;
  }
  if (LOSS_BUDGET > 0 && st.realized <= -LOSS_BUDGET * PBTC) {
    st.standdownUntil = Math.max(st.standdownUntil, step + LOSS_COOLDOWN);
    st.realized = 0.0;
  }

  const heldQty = st.qty[asset] || 0;
  const r16 = ret(asset, R_MID);
  const r48 = ret(asset, R_LONG);
  const ema = st.ema[asset] === undefined ? lc : st.ema[asset];

  if (heldQty > 0) {
    const pp = st.posPeak[asset];
    if (lc > (pp === undefined ? lc : pp)) st.posPeak[asset] = lc;
    // Posisi probe MR (H37/H75/H88/H89/H96): dikelola HANYA oleh aturan
    // z-score + shock/guard; trail/bracket/pyramid tidak berlaku. Exit
    // probe diizinkan di late window.
    const mr = st.mr[asset];
    if (mr !== undefined) {
      const z20 = zscore20(st.hist[asset] || [], 20);
      const mrFire = (z20 !== null && (z20 >= MR_Z_EXIT || z20 <= MR_Z_STOP)) || step - mr.step >= MR_MAX_HOLD;
      const mrShock = (op > 0 ? Math.log(cp) - Math.log(op) : 0.0) < SHOCK;
      const mrGuard = step < st.standdownUntil;
      if (mrFire || mrShock || mrGuard) {
        // H84 no-poison: jual probe tak meracuni re-entry utama; H88:
        // probe sendiri tetap kena throttle (buku probe terpisah).
        st.mrNopoison[asset] = true;
        st.mrLastSellStep[asset] = step;
        st.mrThrottlePending[asset] = true;
        st.pending[asset] = { side: 'sell', amount: heldQty, t: tt };
        delete st.entryStep[asset];
        delete st.mr[asset];
        return { action: 'sell', pct: 100 };
      }
      return { action: 'hold' };
    }
    const shock = op > 0 ? Math.log(cp) - Math.log(op) : 0.0;
    const stage = st.stage[asset] || 0;
    const late = END_NO_EXIT >= 0 && step >= END_NO_EXIT;
    if (late) {
      // Late window: pure hold; guard yang latch tetap melikuidasi.
      if (step < st.standdownUntil) {
        st.pending[asset] = { side: 'sell', amount: heldQty, t: tt };
        st.lastSellStep[asset] = step;
        delete st.entryStep[asset];
        return { action: 'sell', pct: 100 };
      }
      return { action: 'hold' };
    }
    // Trail 1,5% digantikan bracket Minervini (H19) sebagai exit utama.
    let trailHit = lc < (st.posPeak[asset] === undefined ? lc : st.posPeak[asset]) - Math.log1p(TRAIL);
    const br = st.bracket[asset];
    if (br !== undefined) trailHit = lc < br.stop || lc >= br.target;
    // Shock dan guard-standdown selalu exit (pre-late-window).
    if ((shock < SHOCK) || step < st.standdownUntil) {
      st.lastTrailLevel[asset] = (st.posPeak[asset] === undefined ? lc : st.posPeak[asset]) - Math.log1p(TRAIL);
      st.pending[asset] = { side: 'sell', amount: heldQty, t: tt };
      st.lastSellStep[asset] = step;
      delete st.entryStep[asset];
      return { action: 'sell', pct: 100 };
    }
    // Exit parabolik H29/H30: candle merah pertama setelah run hijau
    // parabolik, lalu close berikut menembus close candle merah itu; di
    // fase Euphoria (r16 >= 6%) red close itu sendiri adalah exit.
    let paraFire = false;
    {
      const h = st.hist[asset] || [];
      const opArr = st.opens[asset] || [];
      const hlArr = st.hl[asset] || [];
      if (h.length >= 18 && opArr.length === h.length && hlArr.length === h.length && op > 0) {
        const prev = h.length - 2;
        let run = 0;
        let k = prev;
        while (k >= 0 && h[k] > opArr[k]) {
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
        const armed = run >= PARA_RUN && r16p >= PARA_R16 && acc !== null && acc > PARA_ACCEL;
        if (lc < Math.log(op) && armed) {
          if (r16p >= PARA_EXTREME_R16) paraFire = true;
          else st.paraWatch[asset] = { redClose: lc, redHigh: hlArr[hlArr.length - 1][0] };
        } else {
          const w = st.paraWatch[asset];
          if (w !== undefined) {
            if (lc < w.redClose) {
              paraFire = true;
              delete st.paraWatch[asset];
            } else if (lc > w.redHigh) {
              delete st.paraWatch[asset];
            }
          }
        }
      }
    }
    // Big-mover exhaustion H32: r16 >= 7% (top-1% distribusi) = kelelahan.
    const moverFire = r16 !== null && r16 >= MOVER_R16;
    if (trailHit || paraFire || moverFire) {
      if (paraFire || moverFire) {
        st.soldLeader = asset;
        st.soldStep = step;
      }
      if (paraFire || moverFire) st.postExitUntil = step + POST_EXIT_N;
      st.lastTrailLevel[asset] = (st.posPeak[asset] === undefined ? lc : st.posPeak[asset]) - Math.log1p(TRAIL);
      st.pending[asset] = { side: 'sell', amount: heldQty, t: tt };
      st.lastSellStep[asset] = step;
      delete st.entryStep[asset];
      return { action: 'sell', pct: 100 };
    }
    // Pyramid: tambah posisi bila tren berlanjut dan ada kas bebas
    // (di window penuh tak pernah fire: entry utama all-in 100%).
    if (stage === 0 && r16 !== null && r16 >= PYRAMID_R_MID &&
        step - (st.entryStep[asset] === undefined ? step : st.entryStep[asset]) >= PYRAMID_AFTER &&
        st.btc >= PYRAMID_MIN_BTC * eq) {
      const reserved = sumBuyPending();
      const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
      let pct = Math.min(PYRAMID_PCT, freePct);
      if (pct >= 20) {
        pct = Math.floor(pct / 20) * 20;
        st.pending[asset] = { side: 'buy', amount: Math.floor((eq * pct) / 100), t: tt };
        st.entryStep[asset] = step;
        return { action: 'buy', pct };
      }
    }
    return { action: 'hold' };
  }

  // ---- Tidak memegang aset ini: jalur entry ----
  if (step < st.standdownUntil) return { action: 'hold' };
  if (step < st.postExitUntil) return { action: 'hold' };
  if (step >= END_NO_BUY) return { action: 'hold' };
  if (step - (st.lastSellStep[asset] === undefined ? -1e9 : st.lastSellStep[asset]) < COOLDOWN) return { action: 'hold' };
  const lsp = st.lastSellPrice[asset];
  if (lsp !== undefined && cp <= lsp * (1.0 + REENTRY_MARKUP)) return { action: 'hold' };
  if (r16 === null || r48 === null) return { action: 'hold' };

  // Dip-rotation H71: di jendela rotasi pasca-exit para/mover, beli aset
  // yang pullback-nya 1,5-8% dari peak 16 langkah DAN korelasi-20-nya
  // TERTINGGI vs leader yang dijual; r48 dan EMA tidak di-waive, z di-waive.
  let dipRotOk = false;
  {
    const sl = st.soldLeader;
    if (sl !== null && asset !== sl && step - st.soldStep <= DIP_ROT_WIN) {
      const dip = dipPctNow(asset, DIP_LOOKBACK);
      if (dip !== null && dip >= DIP_ROT_PCT && dip <= DIP_ROT_MAX && lc > ema) {
        const corrs: Record<string, number> = {};
        for (const a of ['ETH', 'SOL', 'RAY']) {
          if (a === sl) continue;
          const cc = rollCorr20(a, sl, CORR_WIN);
          if (cc !== null) corrs[a] = cc;
        }
        const keys = Object.keys(corrs);
        if (keys.length > 0) {
          let best = keys[0];
          for (const kk of keys) if (corrs[kk] > corrs[best]) best = kk;
          if (asset === best) dipRotOk = true;
        }
      }
    }
  }

  // Probe mean-reversion H37/H75/H88/H96 (jalur TAMBAHAN, bukan pengganti
  // gate utama): beli saat z20 < -3,0 DAN half-life AR(1) trailing-60
  // dalam [5, 60]; throttle khusus probe (cooldown + markup buku probe).
  let mrOk = false;
  {
    const h = st.hist[asset] || [];
    const z20 = zscore20(h, 20);
    if (z20 !== null && z20 < MR_Z_ENTRY) {
      const hl = halfLife(h, 60);
      mrOk = hl !== null && hl > 0 && hl >= MR_HL_MIN && hl <= MR_HL_MAX;
      if (mrOk) {
        const mlss = st.mrLastSellStep[asset] === undefined ? -1e9 : st.mrLastSellStep[asset];
        if (step - mlss < COOLDOWN) mrOk = false;
        else {
          const mlsp = st.mrLastSellPrice[asset];
          if (mlsp !== undefined && cp <= mlsp * (1.0 + REENTRY_MARKUP)) mrOk = false;
        }
      }
    }
  }
  if (mrOk) {
    const reserved = sumBuyPending();
    const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
    let pct = Math.min(MR_PCT, freePct);
    if (pct >= 20) {
      pct = Math.floor(pct / 20) * 20;
      st.pending[asset] = { side: 'buy', amount: Math.floor((eq * pct) / 100), t: tt };
      st.entryStep[asset] = step;
      st.mr[asset] = { step };
      return { action: 'buy', pct };
    }
  }

  // Jalur blend H65/H70: rata-rata z8/z16/z48 >= 2,0, pemimpin r16,
  // min-z horizon >= 1,0 — MENGGANTIKAN bukti r48/breadth.
  let blendOk = false;
  {
    const zs = blendZs(asset, BLEND_LOOK);
    let bl: number | null = null;
    if (zs !== null) {
      const w = 1 / 3;
      bl = w * zs[0] + w * zs[1] + w * zs[2];
    }
    const mkeys = Object.keys(mids);
    let leader16 = false;
    if (mkeys.length > 0) {
      let best = mkeys[0];
      for (const kk of mkeys) if (mids[kk] > mids[best]) best = kk;
      leader16 = asset === best;
    }
    let minzOk = true;
    if (BLEND_MINZ > 0) {
      minzOk = zs !== null && Math.min(zs[0], zs[1], zs[2]) >= BLEND_MINZ;
    }
    blendOk = bl !== null && bl >= BLEND_THR && leader16 && minzOk;
  }

  // Gate utama v4: r48 >= 2% (atau jalur blend), r16 >= 1,2% (atau blend
  // / dip-rotation), breadth >= 2 (atau blend), close > EMA-24, z >= -0,5
  // (atau dip-rotation).
  if (r48 < ENTER_R_LONG && !blendOk) return { action: 'hold' };
  if (r16 < ENTER_R_MID && !blendOk && !dipRotOk) return { action: 'hold' };
  let breadth = 0;
  for (const a of Object.keys(st.hist)) {
    const r = ret(a, R_LONG);
    if (r !== null && r >= BREADTH_R_LONG) breadth++;
  }
  if (breadth < BREADTH_MIN && !blendOk) return { action: 'hold' };
  if (lc <= ema) return { action: 'hold' };
  if ((z[asset] === undefined ? 0.0 : z[asset]) < ENTER_Z && !dipRotOk) return { action: 'hold' };

  const reserved = sumBuyPending();
  const freePct = eq > 0 ? Math.trunc(((st.btc - reserved) / eq) * 100) : 0;
  let pct = Math.min(BUY_BASE, freePct);
  if (pct < 20) return { action: 'hold' };
  pct = Math.floor(pct / 20) * 20;
  st.soldLeader = null;
  st.pending[asset] = { side: 'buy', amount: Math.floor((eq * pct) / 100), t: tt };
  st.entryStep[asset] = step;
  // Bracket Minervini H19 saat entry (pertama menang; pyramid tak mereset):
  // stop = low terendah 20 langkah - 1%, target = entry + 2R.
  if (st.bracket[asset] === undefined) {
    const hlArr = st.hl[asset] || [];
    if (hlArr.length >= 5) {
      const win = hlArr.slice(-BRACKET_N);
      let clow = Infinity;
      for (const pair of win) if (pair[1] < clow) clow = pair[1];
      const stop = clow - Math.log1p(BRACKET_STOP_BUF);
      const risk = lc - stop;
      if (risk > 0) st.bracket[asset] = { stop, target: lc + BRACKET_TARGET_R * risk };
    }
  }
  return { action: 'buy', pct };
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

for await (const line of stdinLines()) {
  if (!process.stdout.write(JSON.stringify(decide(line)) + '\n')) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}

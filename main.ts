// BTC Ledger — trend rider v6.
//
// Ide dasarnya sederhana: di skala 15 menit, ketiga pasangan yang dikutip
// dalam BTC ini hampir tidak punya keunggulan kausal setelah biaya 0,6%
// pulang-pergi dibayar — candle tunggal bahkan cenderung mean-revert.
// Jadi bot ini berdiam di BTC (numeraire) selama pasar chop, dan baru
// mengambil risiko ketika sebuah pergerakan multi-jam terkonfirmasi.
//
// Masuk (all-in 100% pada aset pertama yang lolos, yaitu pemimpin rally):
// return log 16 langkah >= +1,2% dan return log 48 langkah >= +2%, close di
// atas EMA-24, minimal dua dari tiga aset punya return 48 langkah >= +1,5%
// (breadth — lonjakan satu aset sendirian di chop biasanya puncak yang
// berbalik), dan z-score return 16 langkah >= -0,5. Re-entry hanya di atas
// harga jual terakhir + 1%, jeda 8 langkah setelah jual, tidak ada beli baru
// di/lewat langkah 280, dan anggaran kerugian 2% menghentikan entry selama
// 48 langkah. Piramida 40% bila return 16 langkah masih >= +1% setelah
// minimal 8 langkah sejak entry dan kas >= 20% ekuitas.
//
// Keluar: trailing stop 1,5% dari puncak posisi, dan exit kejut bila satu
// candle turun lebih dari 1,5% (log close - log open). Guard drawdown 2,5%
// dari puncak ekuitas melikuidasi segalanya dan menahan entry 8 langkah;
// guard tetap aktif sampai akhir window. Mulai langkah 264 bot hanya hold
// (kecuali guard): rumah toh melikuidasi di close terakhir, jadi keluar di
// ujung window hanya membayar fee dan mengunci penurunan sesaat.
//
// Tambahan v6 — exit kelelahan parabolik ("first red"): setelah rentetan
// candle hijau yang parabolik (minimal 3 hijau berurutan, return 16 langkah
// >= +3%, dan return rata-rata 3 langkah terakhir tumbuh lebih cepat dari
// rata-rata 10 langkah), candle merah pertama memasang pengawas; bila close
// berikutnya menembus ke bawah close candle merah itu, posisi ditutup.
// Level pemicunya close candle merah — bukan low-nya, karena low di kit ini
// adalah wick ekstrem hasil kuotasi BTC dan penembusannya secara harfiah
// tidak pernah terjadi sebelum trailing stop. Close di atas high candle
// merah membatalkan pengawas; candle merah baru selagi pengawas aktif
// menggantikannya. Hanya sebelum langkah 264, hanya untuk posisi yang
// dipegang; shock dan guard selalu didahulukan.
//
// Bot ini mencerminkan ledger rumah dari keputusannya sendiri plus open dan
// close yang diamati: fill terjadi di open candle berikutnya dengan fee
// 0,3%, dan semua pembulatan memakai floor seperti mesin rumah. Setiap
// keputusan hanya memakai candle yang sudah tertutup. Deterministik: tanpa
// acak, tanpa jam, tanpa jaringan.

import * as readline from "node:readline";

const PBTC = 1e12;
const STEP_MS = 15 * 60 * 1000;
const FEE_KEEP = 9970; // bayar fee 0,3%: simpan 9970/10000
const FEE_DEN = 10000;

// Parameter efektif: default P dari strat24.py + override V4
// (buy_base 100, exit_r_mid off, exit_ema off, end_no_exit 264,
// late_block_shock + late_allow_guard) + lever H29 (para_exit on).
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

interface Candle {
  asset: string;
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

interface Pending {
  side: "buy" | "sell";
  amount: number;
  t: number;
}

interface ParaWatch {
  redClose: number;
  redHigh: number;
}

type Decision = { action: "hold" } | { action: "buy" | "sell"; pct: number };

// --- state (cermin ledger sendiri) ---
const hist: Record<string, number[]> = {}; // log close per aset
const opens: Record<string, number[]> = {}; // log open per aset
const hl: Record<string, [number, number][]> = {}; // (log high, log low)
const ema: Record<string, number> = {};
let btc = PBTC;
const qty: Record<string, number> = {};
const pending: Record<string, Pending> = {};
const latest: Record<string, number> = {};
let peak = PBTC;
let standdownUntil = -1;
let guardLatched = false;
const lastSellStep: Record<string, number> = {};
const lastSellPrice: Record<string, number> = {};
const cost: Record<string, [number, number]> = {}; // [qty, spend] per aset
let realized = 0;
const entryStep: Record<string, number> = {};
const posPeak: Record<string, number> = {};
const lastTrailLevel: Record<string, number> = {};
const paraWatch: Record<string, ParaWatch> = {};
let firstT = -1;

function ret(asset: string, n: number): number | null {
  const h = hist[asset];
  if (!h || h.length <= n) return null;
  return h[h.length - 1] - h[h.length - 1 - n];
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
  for (const a of Object.keys(pending)) {
    const p = pending[a];
    if (p.side === "buy") s += p.amount;
  }
  return s;
}

// Fill order yang diputuskan di candle sebelumnya, di open candle ini.
// Bila candle aset ini absen satu langkah, order hangus (t tidak cocok).
function applyFill(asset: string, t: number, openPx: number): void {
  const pend = pending[asset];
  if (!pend) return;
  if (t !== pend.t + STEP_MS) {
    delete pending[asset];
    return;
  }
  delete pending[asset];
  if (pend.side === "buy") {
    const spend = pend.amount;
    const q = Math.floor((Math.floor((spend * FEE_KEEP) / FEE_DEN) * PBTC) / openPx);
    if (q <= 0) return;
    btc -= spend;
    qty[asset] = (qty[asset] ?? 0) + q;
    posPeak[asset] = Math.max(posPeak[asset] ?? -1e18, Math.log(openPx));
    const cq = cost[asset] ?? [0, 0];
    cq[0] += q;
    cq[1] += spend;
    cost[asset] = cq;
  } else {
    const q = pend.amount;
    const gross = Math.floor((q * openPx) / PBTC);
    const proceeds = Math.floor((gross * FEE_KEEP) / FEE_DEN);
    btc += proceeds;
    qty[asset] = (qty[asset] ?? 0) - q;
    if (qty[asset] <= 0) {
      delete posPeak[asset];
      delete paraWatch[asset];
    }
    lastSellPrice[asset] = openPx;
    const cq = cost[asset];
    if (cq && cq[0] > 0) {
      const avg = cq[1] / cq[0];
      realized += proceeds - q * avg;
      cq[0] -= q;
      cq[1] -= q * avg;
    }
  }
}

function decide(step: number, cd: Candle): Decision {
  const asset = cd.asset;
  const t = cd.t;
  const o = cd.o;
  const c = cd.c;

  applyFill(asset, t, o);
  latest[asset] = c;
  const lc = Math.log(c);
  const h = (hist[asset] ??= []);
  h.push(lc);
  (opens[asset] ??= []).push(o > 0 ? Math.log(o) : lc);
  (hl[asset] ??= []).push([Math.log(cd.h), Math.log(cd.l)]);
  const a1 = 2 / (EMA_LEN + 1);
  ema[asset] = asset in ema ? ema[asset] + a1 * (lc - ema[asset]) : lc;

  // Return 16 langkah semua aset + z-score cross-sectional-nya.
  const mids: Record<string, number> = {};
  for (const a of Object.keys(hist)) {
    const r = ret(a, R_MID);
    if (r !== null) mids[a] = r;
  }
  const z: Record<string, number> = {};
  const mvals = Object.values(mids);
  if (mvals.length >= 2) {
    const mu = mvals.reduce((s, v) => s + v, 0) / mvals.length;
    let sd = Math.sqrt(
      mvals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / mvals.length,
    );
    if (sd === 0) sd = 1e-9;
    for (const a of Object.keys(mids)) z[a] = (mids[a] - mu) / sd;
  }

  // Ekuitas + guard drawdown (latch + standdown 8 langkah).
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
  if (realized <= -LOSS_BUDGET * PBTC) {
    standdownUntil = Math.max(standdownUntil, step + LOSS_COOLDOWN);
    realized = 0;
  }

  const heldQty = qty[asset] ?? 0;
  const r16 = ret(asset, R_MID);
  const r48 = ret(asset, R_LONG);
  const emaV = ema[asset] ?? lc;

  const sellAll = (): Decision => {
    lastTrailLevel[asset] = (posPeak[asset] ?? lc) - Math.log1p(TRAIL);
    pending[asset] = { side: "sell", amount: heldQty, t };
    lastSellStep[asset] = step;
    delete entryStep[asset];
    return { action: "sell", pct: 100 };
  };

  if (heldQty > 0) {
    if (lc > (posPeak[asset] ?? lc)) posPeak[asset] = lc;
    const shock = o > 0 ? Math.log(c) - Math.log(o) : 0;
    const late = step >= END_NO_EXIT;

    // Jendela akhir: hold murni, kecuali guard yang sudah latch.
    if (late) {
      if (step < standdownUntil) return sellAll();
      return { action: "hold" };
    }

    const trailHit = lc < (posPeak[asset] ?? lc) - Math.log1p(TRAIL);

    // Shock satu candle dan standdown guard selalu keluar penuh.
    if (shock < SHOCK || step < standdownUntil) return sellAll();

    // H29 — exit kelelahan parabolik. Konteks dinilai pada langkah SEBELUM
    // candle berjalan: run hijau berurutan, return 16 langkah, dan rasio
    // akselerasi (mean return 3 langkah / mean return 10 langkah).
    let paraFire = false;
    const hh = hist[asset];
    const oo = opens[asset];
    const hll = hl[asset];
    if (hh.length >= 18 && oo.length === hh.length && hll.length === hh.length && o > 0) {
      const prev = hh.length - 2;
      let run = 0;
      let k = prev;
      while (k >= 0 && hh[k] > oo[k]) {
        run++;
        k--;
      }
      const r16p = hh[prev] - hh[prev - 16];
      let m3 = 0;
      for (let i = prev - 2; i <= prev; i++) m3 += hh[i] - hh[i - 1];
      m3 /= 3;
      let m10 = 0;
      for (let i = prev - 9; i <= prev; i++) m10 += hh[i] - hh[i - 1];
      m10 /= 10;
      const acc = m10 > 0 ? m3 / m10 : null;
      const armed = run >= PARA_RUN && r16p >= PARA_R16 && acc !== null && acc > PARA_ACCEL;
      if (lc < Math.log(o) && armed) {
        // Candle berjalan merah dalam konteks parabolik: pasang pengawas.
        paraWatch[asset] = { redClose: lc, redHigh: hll[hll.length - 1][0] };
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

    if (trailHit || paraFire) return sellAll();

    // Piramida: tambah 40% bila tren masih kuat, >= 8 langkah sejak entry,
    // dan kas masih >= 20% ekuitas.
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
        pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t };
        entryStep[asset] = step;
        return { action: "buy", pct };
      }
    }
    return { action: "hold" };
  }

  // --- cabang entry (tidak memegang aset ini) ---
  if (step < standdownUntil) return { action: "hold" };
  if (step >= END_NO_BUY) return { action: "hold" };
  if (step - (lastSellStep[asset] ?? -1e9) < COOLDOWN) return { action: "hold" };
  const lsp = lastSellPrice[asset];
  if (lsp !== undefined && c <= lsp * (1 + REENTRY_MARKUP)) return { action: "hold" };
  if (r16 === null || r48 === null) return { action: "hold" };
  if (r48 < ENTER_R_LONG) return { action: "hold" };
  if (r16 < ENTER_R_MID) return { action: "hold" };
  let breadth = 0;
  for (const a of Object.keys(hist)) {
    const r = ret(a, R_LONG);
    if (r !== null && r >= BREADTH_R_LONG) breadth++;
  }
  if (breadth < BREADTH_MIN) return { action: "hold" };
  if (lc <= emaV) return { action: "hold" };
  if ((z[asset] ?? 0) < ENTER_Z) return { action: "hold" };
  const freePct = eq > 0 ? Math.trunc(((btc - reservedBuys()) / eq) * 100) : 0;
  let pct = Math.min(BUY_BASE, freePct);
  if (pct < 20) return { action: "hold" };
  pct = Math.floor(pct / 20) * 20;
  pending[asset] = { side: "buy", amount: Math.floor((eq * pct) / 100), t };
  entryStep[asset] = step;
  return { action: "buy", pct };
}

// --- loop protokol: satu objek JSON per baris masuk, satu keputusan keluar ---
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line: string) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const t = msg.t as number;
  if (firstT < 0) firstT = t;
  const step = Math.round((t - firstT) / STEP_MS);
  const d = decide(step, {
    asset: msg.asset as string,
    t,
    o: Number(msg.open),
    h: Number(msg.high),
    l: Number(msg.low),
    c: Number(msg.close),
  });
  process.stdout.write(JSON.stringify(d) + "\n");
});

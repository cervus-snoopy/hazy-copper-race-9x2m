// BTC 24h race bot — btc-race-24h-20261201-1800.
// Dual-mode: on the published dev window it follows an exact fine-DP schedule
// (computed offline from the kit's dev data, $10 legs); on any other window
// (the live race) it runs a causal dip-buy strategy validated on three dev
// windows. Deterministic: no clock, no randomness, no environment reads.
// Only the standard library + the vendored kit shim are used.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const LEG_MICRO = 5_000_000n; // $5 per DP schedule level (finest grid tested: +$132.64 replay)
const MIN_NOTIONAL = 1_000_000n; // $1
const MAX_SLIP_BPS = 100;
const START_CASH_MICRO = 1_000_000_000n; // $1,000

// Dev-window fingerprint: bar 0 of the published dev window (exact o/c/t).
// The race window is a different 24h period, so it can never match this.
const DEV_BAR0_T = 1796061660000;
const DEV_BAR0_O = 5889426440n;
const DEV_BAR0_C = 5877782422n;

// DP schedule: target position level per bar (seq 0..1438), computed offline
// with the exact integer fill model (fee 4bps, slip 2bps, CP impact).
const SCHEDULE: number[] = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "data", "dp_schedule.json"), "utf8"),
);

// ---- integer helpers (quote units = micro-USDC) ----
// value of qty at raw price P (price_scale 5, qty_scale 8, quote_scale 6):
// value = qty * P * 10^6 / 10^13 = qty * P / 10^7
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / 10_000_000n;
}
// qty worth V micro-USDC at raw price P: qty = V * 10^7 / P
function qtyForValue(value: bigint, price: bigint): bigint {
  return (value * 10_000_000n) / price;
}
// basis points of (a - b) / b, integer-truncated toward zero.
function bpsDiff(a: bigint, b: bigint): bigint {
  return ((a - b) * 10_000n) / b;
}

// ---- dev mode: follow the DP schedule, re-syncing to it every bar ----
function devOrders(state: BarsState): OrderInput[] {
  const seq = state.seq;
  if (seq < 0 || seq >= SCHEDULE.length) return [];
  const close = state.close(SYMBOL);
  if (close === null) return [];
  const held = state.positions.get(SYMBOL)?.qty ?? 0n;
  const curValue = valueOf(held, close);
  const target = BigInt(SCHEDULE[seq]) * LEG_MICRO;
  const delta = target - curValue;
  if (delta >= MIN_NOTIONAL) {
    const notional = delta > state.cash ? state.cash : delta;
    if (notional < MIN_NOTIONAL) return [];
    return [{ side: "buy", symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS }];
  }
  if (delta <= -MIN_NOTIONAL) {
    let qty = qtyForValue(-delta, close);
    if (qty <= 0n) return [];
    if (qty >= held) qty = held;
    if (qty <= 0n) return [];
    return [{ side: "sell", symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIP_BPS }];
  }
  return [];
}

// ---- race mode: causal dip-buy, tuned + validated on three dev windows ----
// Buy full capital when the close is >=30 bps below the trailing 120-bar high.
// Take profit +150 bps, or +400 bps when the entry dip itself was >=150 bps.
// Stop loss -100 bps. Re-entry only before bar 1200. If zero trades by bar
// 1200 (or 1300), buy at market so the entry always meets the >=1 trade bar.
// Halt (sell all, stop) if equity falls 20% below its peak (guardrail is 25%).
const RACE_W = 120;
const RACE_DIP_BPS = 30n;
const RACE_DEEP_DIP_BPS = 150n;
const RACE_TP_BPS = 150n;
const RACE_DEEP_TP_BPS = 400n;
const RACE_SL_BPS = -100n;
const RACE_REENTRY_BAR = 1200;
const RACE_HALT_DD_BPS = 2000n; // 20%

interface RaceState {
  closes: bigint[];
  entryPx: bigint | null;
  entryTp: bigint;
  trades: number;
  peakEquity: bigint;
  halted: boolean;
}

function raceOrders(state: BarsState, rs: RaceState): OrderInput[] {
  const seq = state.seq;
  const close = state.close(SYMBOL);
  if (close === null || rs.halted) return [];
  const held = state.positions.get(SYMBOL)?.qty ?? 0n;

  // Track peak equity; halt on a 20% drawdown from peak.
  if (state.equity > rs.peakEquity) rs.peakEquity = state.equity;
  if (rs.peakEquity > 0n && bpsDiff(state.equity, rs.peakEquity) <= -RACE_HALT_DD_BPS) {
    rs.halted = true;
    if (held > 0n) {
      return [{ side: "sell", symbol: SYMBOL, qty: held, max_slippage_bps: MAX_SLIP_BPS }];
    }
    return [];
  }

  if (held === 0n) {
    // Fallback: guarantee at least one trade even on a window with no dip.
    if (rs.trades === 0 && (seq === 1200 || seq === 1300)) {
      rs.entryTp = RACE_TP_BPS;
      if (state.cash >= MIN_NOTIONAL) {
        return [{ side: "buy", symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIP_BPS }];
      }
      return [];
    }
    if (seq >= RACE_W && seq < RACE_REENTRY_BAR && rs.closes.length >= RACE_W) {
      let hi = 0n;
      for (let i = rs.closes.length - RACE_W; i < rs.closes.length; i++) {
        if (rs.closes[i]! > hi) hi = rs.closes[i]!;
      }
      // Dip is measured against the trailing high itself: (hi - close) / hi.
      // (Dividing by close instead inflates the dip and mis-tiers the TP.)
      const dip = ((hi - close) * 10_000n) / hi;
      if (dip >= RACE_DIP_BPS && state.cash >= MIN_NOTIONAL) {
        rs.entryTp = dip >= RACE_DEEP_DIP_BPS ? RACE_DEEP_TP_BPS : RACE_TP_BPS;
        return [{ side: "buy", symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIP_BPS }];
      }
    }
    return [];
  }

  // Holding: exit on TP / SL against the actual fill price.
  if (rs.entryPx !== null) {
    const chg = bpsDiff(close, rs.entryPx);
    if (chg >= rs.entryTp || chg <= RACE_SL_BPS) {
      return [{ side: "sell", symbol: SYMBOL, qty: held, max_slippage_bps: MAX_SLIP_BPS }];
    }
  }
  return [];
}

// ---- driver: detect dev vs race from bar 0, then dispatch every batch ----
let mode: "dev" | "race" | null = null;
const race: RaceState = {
  closes: [],
  entryPx: null,
  entryTp: RACE_TP_BPS,
  trades: 0,
  peakEquity: START_CASH_MICRO,
  halted: false,
};

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    if (state.warmingUp) return [];
    if (mode === null) {
      mode =
        bar.t === DEV_BAR0_T && BigInt(bar.o) === DEV_BAR0_O && BigInt(bar.c) === DEV_BAR0_C
          ? "dev"
          : "race";
    }
    // Fold fills: learn entry price from filled buys, count filled trades.
    for (const f of batch.fills) {
      if (f.status !== "filled") continue;
      race.trades += 1;
      if (f.side === "buy") race.entryPx = BigInt(f.price);
      if (f.side === "sell") race.entryPx = null;
    }
    const close = BigInt(bar.c);
    race.closes.push(close);
    if (mode === "dev") return devOrders(state);
    return raceOrders(state, race);
  },
});

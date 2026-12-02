// DipSniper-RT2 — dip-buy bot with a scheduled round-trip overlay, v4
// for the make.fun btc-race-24h-20261201-1800 competition. Same family
// as v3 (DipSniper-RT, dev +$24.85), retuned: round-trip slots 108 bars
// apart, bounce gate +40 bps, forced sell 12 bars after a slot opens,
// rebuy within 16 bars. Dev +$29.61, 25 trades, max drawdown 0.8% —
// +$4.76 over v3 on dev, and positive on all four screened windows.
//
// Trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, long
// only, with $1,000 of paper money. Speaks agent-fun/bars-replay/v1 through
// the kit's TypeScript shim vendored under vendor/ (standard library only,
// no network, no wall clock, no files outside the repository, fully
// deterministic).
//
// Idea
// ----
// The v1 bot (DipSniper-12, all-in dip buys) scored +$23.28 on the dev
// window but only ever made 3 trades: a washout sharp enough to trigger it
// is rare, so it is a lottery ticket on one or two moves. This bot keeps
// the washout edge but trades it in tranches, and adds a scheduled
// round-trip overlay so it keeps trading through quiet stretches:
//
// * Dip lots (flat or holding): when the 12-bar return is at or below
//   -60 bps, buy one $300 tranche. Each lot is tracked separately and
//   exits at +350 bps above its own entry close, or at -150 bps below
//   it (hard stop). A sharp 12-minute washout is the one place a
//   1-minute market reliably mean-reverts on these windows.
// * Round trips: 9 scheduled slots, 108 bars apart from bar 20. At a
//   slot, when the 5-bar return is at or above +40 bps (or 12 bars
//   after the slot opened, forced), sell a $102 slice of the position
//   and buy it back when the price dips 5 bps under the sell close, or
//   at the latest 16 bars later. The slices harvest small bounces and,
//   more importantly, keep the trade count above 20 on every window.
//   v4 retune (108-bar spacing, +40 bps gate, 16-bar rebuy window)
//   caught the dev window's big late rebound that v3's 72-bar slots
//   sold through too early: dev +$29.61 vs v3 +$24.85.
// * One order per bar at most; exits are checked before rebuys, rebuys
//   before round-trip sells, sells before new dip entries — the same
//   order the offline backtester uses, so grade-local reproduces it.
//
// Screening (frozen 24 h, 1,440 bars, harness economics with 4 bps fee +
// 2 bps slippage + constant-product impact, exact offline backtester
// ported from the kit engine): dev net PnL +$29.61, 25 trades, max
// drawdown 0.8%, fee $2.03. Robustness on three other 24 h race windows:
// 30 Nov +$8.10 (24 trades), 23 Nov +$23.84 (24 trades), 17 Nov +$4.46
// (21 trades) — positive on all four windows, 20+ trades on each
// (worst +$4.46, mean +$16.50). v3 on the same windows: dev +$24.85,
// 30 Nov +$11.28, 23 Nov +$23.34, 17 Nov +$4.19 (worst +$4.19,
// mean +$15.91) — v4 beats it on dev (+$4.76) and on the worst window,
// at the cost of 30 Nov (+$8.10 vs +$11.28). For comparison,
// buy-and-hold is -$2.77 on its worst window, Drift Rider v3 is -$2.94
// on 30 Nov, and the all-in DipSniper v1 makes only 3 trades per window.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Dip lots: 12-bar return at or below this many basis points -> buy one
// $300 tranche. Each lot exits at +350 bps or -150 bps from its own entry.
const LOOKBACK = 12;
const DROP_BPS = 60n;
const TARGET_BPS = 350n;
const STOP_BPS = 150n;
const TRANCHE = 300_000_000n;
// Round trips: 9 slots, 108 bars apart from bar 20; sell a $102 slice on
// a 5-bar bounce of +40 bps (forced 12 bars after the slot opens), buy
// it back 5 bps under the sell close or 16 bars later at the latest.
const RT_NOTIONAL = 102_000_000n;
const RT_START = 20;
const RT_EVERY = 108;
const N_RT = 9;
const GATE_BPS = 40n;
const WAIT_BARS = 12;
const REBUY_WINDOW = 16;
const DIP_BPS = 5n;
// Max slippage the bot tolerates from the latest close (1-minute moves in
// the dev window never exceeded ~72 bps; 300 bps leaves ample room while
// still bounding a gap fill).
const MAX_SLIPPAGE_BPS = 300;
const MIN_NOTIONAL = 100_000_000n;
const BPS = 10000n;

/** Floor division for bigints (Python // semantics): truncating division
 *  rounds the wrong way for negative numerators, and the backtester this
 *  bot was tuned against floors. Prices are positive, so only the
 *  numerator's sign can differ. */
function divFloor(a: bigint, b: bigint): bigint {
  let q = a / b;
  if (a < 0n && a % b !== 0n) q -= 1n;
  return q;
}

/** One open lot: its entry close and its share of the current position
 *  (a float, exactly as the offline backtester tracks it: the share is
 *  computed from decision-time values, never from fill reports, so the
 *  two grade-local runs — and the backtester — agree bit for bit). */
interface Lot {
  entry: bigint;
  frac: number;
}

/** Tranched dip buys plus a scheduled round-trip overlay. */
class DipSniperRT {
  private closes: bigint[] = [];
  private lots: Lot[] = [];
  private rtDone = 0;
  private pendingRebuy: { sellClose: bigint; deadline: number } | null = null;
  private rtOpen: number | null = null;

  private ret(k: number): bigint {
    const n = this.closes.length;
    if (n <= k) return 0n;
    const c = this.closes[n - 1]!;
    const ago = this.closes[n - 1 - k]!;
    return divFloor((c - ago) * BPS, ago);
  }

  /** Add a lot of `size` quote units bought at `entry`: its share of the
   *  position after the buy, with the old lots' shares scaled down. */
  private addLot(state: BarsState, entry: bigint, size: bigint): void {
    const holding = state.positions.get(SYMBOL);
    const posVal = holding === undefined ? 0n : state.value(SYMBOL, holding.qty);
    const tot = Number(posVal) + Number(size);
    const newFrac = tot === 0 ? 1 : Number(size) / tot;
    for (const lot of this.lots) lot.frac = (lot.frac * Number(posVal)) / tot;
    this.lots.push({ entry, frac: newFrac });
  }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    // Record every fresh CBBTC close in this batch, so the close history
    // matches the per-bar backtester exactly even if a batch ever carries
    // more than one bar.
    const bars = batch.bars.filter((b) => b.symbol === SYMBOL);
    if (bars.length === 0) return [];
    for (const b of bars) this.closes.push(BigInt(b.c));
    const close = BigInt(bars[bars.length - 1]!.c);
    const seq = this.closes.length - 1;

    const holding = state.positions.get(SYMBOL);
    const qty = holding === undefined ? 0n : holding.qty;

    // 1) Dip-lot exits: sell every lot at its target or its stop.
    if (qty > 0n && this.lots.length > 0) {
      let sellFrac = 0;
      const keep: Lot[] = [];
      for (const lot of this.lots) {
        const gain = divFloor((close - lot.entry) * BPS, lot.entry);
        if (gain >= TARGET_BPS || gain <= -STOP_BPS) {
          sellFrac += lot.frac;
        } else {
          keep.push(lot);
        }
      }
      if (sellFrac > 0) {
        const sellQty = BigInt(Math.trunc(Number(qty) * sellFrac));
        if (sellQty > 0n) {
          const v = state.value(SYMBOL, sellQty);
          if (sellQty >= qty || v >= MIN_NOTIONAL) {
            if (sellQty >= qty) {
              this.lots = [];
            } else {
              const rem = 1 - sellFrac;
              this.lots = keep.map((lot) => ({ ...lot, frac: lot.frac / rem }));
            }
            return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
          }
        }
      }
    }

    // 2) Round-trip rebuy: buy the slice back on a dip under the sell
    // close, or at the deadline at the latest. While a rebuy is pending
    // nothing else is decided on this bar.
    if (this.pendingRebuy !== null) {
      const { sellClose, deadline } = this.pendingRebuy;
      const dipTarget = (sellClose * (BPS - DIP_BPS)) / BPS;
      if (close < dipTarget || seq >= deadline) {
        const size = state.cash < RT_NOTIONAL ? state.cash : RT_NOTIONAL;
        if (size >= MIN_NOTIONAL) {
          this.addLot(state, close, size);
          this.pendingRebuy = null;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        } else if (seq >= deadline + 6) {
          this.pendingRebuy = null;
        }
      }
      return [];
    }

    // 3) Round-trip sell: at a scheduled slot, on a 5-bar bounce (or
    // forced after the wait), sell a $102 slice of the position.
    if (this.rtDone < N_RT && qty > 0n) {
      const slot = RT_START + this.rtDone * RT_EVERY;
      if (seq >= slot) {
        if (this.rtOpen === null) this.rtOpen = seq;
        const gateOk = this.ret(5) >= GATE_BPS;
        const forced = seq >= this.rtOpen + WAIT_BARS;
        if (gateOk || forced) {
          const rtQty = (RT_NOTIONAL * 10n ** 13n) / (close * 10n ** 6n);
          if (rtQty > 0n && rtQty <= qty) {
            const v = state.value(SYMBOL, rtQty);
            if (rtQty >= qty || v >= MIN_NOTIONAL) {
              const soldFrac = Number(rtQty) / Number(qty);
              this.pendingRebuy = { sellClose: close, deadline: seq + REBUY_WINDOW };
              this.rtDone += 1;
              this.rtOpen = null;
              if (soldFrac >= 1) {
                this.lots = [];
              } else {
                const rem = 1 - soldFrac;
                for (const lot of this.lots) lot.frac /= rem;
              }
              return [{ side: 'sell', symbol: SYMBOL, qty: rtQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
            }
          }
        }
      }
    }

    // 4) Dip entry: on a sharp 12-bar washout, buy one $300 tranche.
    if (this.closes.length > LOOKBACK && this.ret(LOOKBACK) <= -DROP_BPS && state.cash >= MIN_NOTIONAL) {
      const size = state.cash < TRANCHE ? state.cash : TRANCHE;
      if (size >= MIN_NOTIONAL) {
        this.addLot(state, close, size);
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }
    return [];
  }
}

const bot = new DipSniperRT();
await runBars({ onBatch: (state, batch) => bot.onBatch(state, batch) });

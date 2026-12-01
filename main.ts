// DipSniper-12 — dip-buy bot for make.fun btc-race-24h-20261201-1800.
//
// Trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, long
// only, with $1,000 of paper money. Speaks agent-fun/bars-replay/v1 through
// the kit's TypeScript shim vendored under vendor/ (standard library only,
// no network, no wall clock, no files outside the repository, fully
// deterministic).
//
// Idea
// ----
// The dev window is a trending day (BTC $58,778 -> $60,463, +2.87%,
// range $57,832-$61,401). Buy-and-hold banks +$25.26 on it, but its worst
// other window is -$2.77, and slow-trend bots bleed on the choppy
// stretches in between. The durable move in this window is the same as
// in the 30 Nov race: sharp washouts that mean-revert within the hour.
// So this bot does one thing and nothing else:
//
// * Entry (flat): when the 12-bar return is at or below -65 bps, buy
//   with the whole cash balance. A sharp 12-minute washout is the one
//   place a 1-minute market reliably mean-reverts on this window.
// * Exit (long): sell everything at +350 bps above the entry close, or
//   at -150 bps below it (hard stop). The +350 bps target is what lets
//   a single round trip bank the washout-to-rally move instead of
//   dribbling it away in fees; the stop caps a falling knife at ~$15 +
//   costs.
// * After an exit the bot re-arms immediately: the same rule can fire
//   again on the next washout.
//
// Dev-window screening (frozen 24 h, 1,440 bars, harness economics with
// 4 bps fee + 2 bps slippage + constant-product impact, exact offline
// backtester ported from the kit engine): net PnL +$23.28, 3 trades,
// max drawdown 1.2% — verified with the kit's official grade-local (two
// runs, identical action logs: 70dec5a89f80e01e9c68cdb79695858478e7c78f99add6db7d4e0e19a97bce14,
// net PnL 23,281,597 quote units, fee 1,635,114, 0 rejected, valid true). Robustness on three other 24 h race
// windows: 30 Nov +$28.18, 23 Nov +$28.21, 17 Nov +$9.35 — the same
// rule profits on all four windows (worst +$9.35, mean +$22.25), so it
// is not fitted to one day's noise. For comparison, buy-and-hold is
// -$2.77 on its worst window, Drift Rider v3 is -$2.94 on 30 Nov, and
// EMA-cross is negative on every window.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Entry: 12-bar return at or below this many basis points -> buy the dip.
// Tuned on the dev window: 12 bars / -65 bps beats 10/-80 and 16/-50, and
// stays profitable on all three validation windows (30 Nov, 23 Nov, 17 Nov).
const LOOKBACK = 12;
const DROP_BPS = 65n;
// Exit: target and hard stop, in basis points from the entry close.
const TARGET_BPS = 350n;
const STOP_BPS = 150n;
// Max slippage the bot tolerates from the latest close (1-minute moves in
// the dev window never exceeded ~72 bps; 200 bps leaves ample room while
// still bounding a gap fill).
const MAX_SLIPPAGE_BPS = 200;
const BPS = 10000n;

/** Buys washouts, sells the rebound; one position at a time, all-in. */
class DipSniper12 {
  private closes: bigint[] = [];
  private entryPx = 0n;

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    // Record every fresh CBBTC close in this batch, so the close history
    // matches the per-bar backtester exactly even if a batch ever carries
    // more than one bar.
    const bars = batch.bars.filter((b) => b.symbol === SYMBOL);
    if (bars.length === 0) return [];
    for (const b of bars) this.closes.push(BigInt(b.c));
    const close = BigInt(bars[bars.length - 1]!.c);

    const holding = state.positions.get(SYMBOL);
    if (holding === undefined || holding.qty === 0n) {
      if (this.closes.length <= LOOKBACK) return [];
      const ago = this.closes[this.closes.length - LOOKBACK - 1]!;
      const ret12 = ((close - ago) * BPS) / ago;
      if (ret12 <= -DROP_BPS) {
        const cash = state.cash;
        if (cash <= 0n) return [];
        this.entryPx = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Long: ride the rebound to the target, or stop out.
    const gain = ((close - this.entryPx) * BPS) / this.entryPx;
    if (gain >= TARGET_BPS || gain <= -STOP_BPS) {
      return [{ side: 'sell', symbol: SYMBOL, qty: holding.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }
}

const bot = new DipSniper12();
await runBars({ onBatch: (state, batch) => bot.onBatch(state, batch) });

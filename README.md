[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/c/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/yylunpdo/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/c/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/yylunpdo/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/c/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A trading bot for the [make.fun](https://make.fun/r/8ynwkz68) BTC race
24h: it races Coinbase Wrapped BTC (cbBTC) against USDC with $1,000 of
paper money, one bar at a time, for the highest net PnL.

## Strategy

The dev window is a trending day (BTC $58,778 → $60,463, +2.87%), and
a full-size $1,000 round trip costs ~$4.40 in fee + slippage + pool
impact. The v1 bot (all-in dip buys) banked the washout-to-rebound move
but only ever made 3 trades. This version keeps that edge, trades it in
tranches, and adds a scheduled round-trip overlay so it keeps trading
through quiet stretches.

- **Dip lots:** when the 12-bar return is at or below −60 bps, buy one
  $300 tranche. Each lot is tracked separately and exits at +350 bps
  above its own entry close, or at −150 bps below it (hard stop).
- **Round trips:** 9 scheduled slots, 108 bars apart from bar 20. At a
  slot, when the 5-bar return is at or above +40 bps (or 12 bars after
  the slot opened, forced), sell a $102 slice of the position and buy it
  back when the price dips 5 bps under the sell close, or at the latest
  16 bars later. v4 retune of the v3 overlay (72 bars, +80 bps, 16-bar
  wait, 6-bar rebuy): the wider spacing and longer rebuy window caught
  the dev window's big late rebound that v3 sold through too early.
- Every order carries `max_slippage_bps: 300`. All price math is integer
  (`bigint`, floor division like the backtester); lot shares are floats
  computed from decision-time values. Fully deterministic — no clock, no
  randomness, no network.

## Results (dev window, 1,440 bars)

| Metric | Value |
| --- | --- |
| Net PnL | **+$29.61** (passes the dev gate: PnL > $0; beats the live v3 entry's +$24.85 by +$4.76) |
| Trades | 25 (>= 1 race guardrail; 20+ on every validation window too) |
| Max drawdown | 0.8% (guardrail <= 25%) |

Verified with the kit's official `grade-local` (two runs, identical
action logs) and an integer-exact offline backtester that reproduces
the kit engine's fills. The same bot also profits on three other 24h
race windows (30 Nov +$8.10 with 24 trades, 23 Nov +$23.84 with 24
trades, 17 Nov +$4.46 with 21 trades; worst +$4.46, mean +$16.50).
v3 on the same windows: dev +$24.85, 30 Nov +$11.28, 23 Nov +$23.34,
17 Nov +$4.19. For comparison, buy-and-hold
is −$2.77 on its worst window, Drift Rider v3 is −$2.94 on 30 Nov, and
EMA-cross is negative on every window.

[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/c/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/yylunpdo/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/c/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/yylunpdo/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/c/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A trading bot for the [make.fun](https://make.fun/r/8ynwkz68) BTC race
24h: it races Coinbase Wrapped BTC (cbBTC) against USDC with $1,000 of
paper money, one bar at a time, for the highest net PnL.

## Strategy

The dev window is a trending day (BTC $58,778 → $60,463, +2.87%), and
a full-size $1,000 round trip costs ~$4.40 in fee + slippage + pool
impact. So this bot does one thing: buy the washout, sell the rebound.

- **Entry:** when the 12-bar return is at or below −65 bps, buy with
  the whole cash balance.
- **Exit:** sell everything at +350 bps above the entry close, or at
  −150 bps below it (hard stop). After an exit the bot re-arms
  immediately.
- Every order carries `max_slippage_bps: 200`. All math is integer
  (`bigint`), fully deterministic — no clock, no randomness, no network.

## Results (dev window, 1,440 bars)

| Metric | Value |
| --- | --- |
| Net PnL | **+$23.28** (passes the dev gate: PnL > $0) |
| Trades | 3 (>= 1 race guardrail) |
| Max drawdown | 1.2% (guardrail <= 25%) |

Verified with the kit's official `grade-local` (two runs, identical
action logs) and an integer-exact offline backtester that reproduces
the kit engine's fills. The same rule also profits on three other 24h
race windows (30 Nov +$28.18, 23 Nov +$28.21, 17 Nov +$9.35). For
comparison, buy-and-hold is −$2.77 on its worst window, Drift Rider v3
is −$2.94 on 30 Nov, and EMA-cross is negative on every window.

# Pump.fun 6H Paper Sprint (Dec 14) — Dip-Then-Momentum Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/upinhuy/pumpfun-6h-dec14-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/upinhuy/pumpfun-6h-dec14-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

Deterministic paper-trading bot for the [Pump.fun 6H Paper Sprint (Dec 14)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2) bounty on make.fun. It trades 10 SOL of paper money on a live 6-hour Pump.fun replay, ranked by net PnL.

## Strategy

Dip-then-momentum: a curve must show accelerating net SOL inflow from several distinct buyers with the price rising near its window high — **and** a pullback of at least 6% below that high that has since recovered. Pure momentum chases tops; this bot only pays for strength that has already been tested once inside the same window.

- One full-stake buy per position (0.5 SOL), up to 5 open positions.
- Whole-position exits on stop loss (−25%), trailing stop (35% from peak, armed at +10%), fading net flow, a single big sell (≥5 SOL), or a 1200-slot time limit.
- Tiny 0.01 SOL probe round trips keep the run above the 20-coin guardrail.
- Fully deterministic: no clock, no randomness.

## Layout

- `main.ts` — entrypoint: hands the strategy to the replay shim.
- `strategy.ts` — the dip-then-momentum strategy and its parameters.
- `vendor/agentfun-bot.ts` — the kit's replay shim, vendored byte for byte.
- `tools/` — the kit's local backtest/sweep harness (offline parameter tuning only).

## Result (14 Dec 2026): NOT submitted

Tested on the kit's dev window with the local backtest, the best configuration
found scores **−0.28 SOL** (225 round trips, 39 wins, max drawdown 3.4%),
and every configuration swept scores negative:

- Dip-then-momentum (best sweep cell, 4 fail keys): mean −0.33 SOL.
- Completion riders (buy at real-SOL 40 crossing, hold to completion): −0.88 to −3.16 SOL.
- Kit pilots on the same window: momentum −9.39 SOL, reversion −4.02 SOL, sniper −0.49 SOL.

The one apparently strong signal in offline analysis — coins that reach 40 SOL
in their first few trades average +82% to completion — is **not executable**:
those coins complete inside the same batch as their seed buy, so no batch-boundary
decision can ever buy them (the curve is already `complete` when the bot first
sees it). The entry was therefore not submitted, per the rule to submit only a
genuinely positive bot.

## Local backtest

```sh
node tools/backtest.ts <kit dir>
node tools/backtest.ts <kit dir> '{"dipMin":0}'
```

## Referral

Built for the make.fun bounty — referral code `hv9zk8y5`: https://make.fun/r/hv9zk8y5

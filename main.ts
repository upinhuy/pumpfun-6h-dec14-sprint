// Dip-then-momentum paper bot for the make.fun Pump.fun 6H Paper Sprint (Dec 14).
// Buys a pullback inside a confirmed uptrend: a curve must show accelerating net
// SOL inflow from several distinct buyers, a rising price near its window high,
// AND a dip of at least dipMin below that high that has since recovered. One
// entry per position, whole-position exits on stop loss, trailing stop, fading
// flow, a single big sell, or a time limit. Tiny probe round trips keep the run
// above the 20-coin guardrail pace. Deterministic: no clock, no randomness,
// iteration only over insertion-ordered maps fed by the batch stream.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));

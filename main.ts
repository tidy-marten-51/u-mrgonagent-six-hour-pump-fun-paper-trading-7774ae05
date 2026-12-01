// Launch sniper for the make.fun "Six-Hour Pump.fun Paper Trading Sprint"
// (u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05).
//
// The grader runs `node /bot/main.ts` (Node 22, no dependencies, no build).
// The strategy lives in strategy.ts; the SDK shim is the kit's
// sdk/ts/makefun-bot.ts, vendored byte for byte in vendor/makefun-bot.ts.
//
// Shipped settings (DEFAULT_PARAMS in strategy.ts) graded -0.013 SOL over
// 25 coins on the dev window (24% win rate, 0.14% max drawdown, guardrails
// met); the four graded variants are logged in STRATEGY.md.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));

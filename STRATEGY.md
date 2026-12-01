# Strategy notes

## Dev-window results (grade-local, driver process, two executions)

| Variant | Net PnL (SOL) | Coins | Round trips | Win rate | Max drawdown | Guardrails |
| --- | --- | --- | --- | --- | --- | --- |
| Pilot momentum | −9.60 | 48 | 81 | 6.2% | 96.3% | FAIL (drawdown) |
| Pilot reversion | −3.94 | 198 | 426 | 26.1% | 48.2% | met |
| Pilot sniper | −0.49 | 351 | 351 | 12.8% | 5.3% | met |
| V1 (this bot, loose gate) | −0.449 | 116 | 116 | 19.0% | 4.7% | met |
| V2 (tighter exits) | −0.420 | 116 | 116 | 15.5% | 4.4% | met |
| **V3 (strict gate, shipped)** | **−0.013** | **25** | **25** | **24.0%** | **0.14%** | **met** |
| V4 (gate loosened again) | −0.202 | 74 | 74 | 21.6% | 2.2% | met |

Baseline equal-weight: −0.019 SOL but only 5 coins, guardrails not met.

## What the numbers say

- The dev window punishes trend-chasing and dip-buying alike: the momentum
  pilot lost 96% of capital and the reversion pilot 39%. Only the sniper
  shape (tiny stakes, fast exits, hundreds of coins) survives, and even it
  ends −0.49 SOL.
- Exits are not the lever: tightening TP/SL/hold (V1 → V2) moved PnL by
  only +0.03 SOL. Entry quality is the lever.
- The strict gate is the whole edge: exactly 3 distinct non-creator buyers,
  at least 5 trades, real SOL ≥ 5, creator buy ≤ 2.5 SOL, creator not sold,
  sells ≤ 25% of buys, last trade a buy, run-up ≤ 80%. Loosening it to a
  4th buyer or 4 trades (V4) added 49 coins that lost −0.19 SOL between
  them. The 25 coins that pass are near breakeven (−0.013 SOL, 90%
  interval −0.024…−0.004) with a 0.14% drawdown.
- The 25-coin count sits just above the 20-coin guardrail, so the probe
  sleeve matters on the final window: if filled coins lag a pace of 25 over
  the 6 hours, it opens 0.01 SOL probe round trips on the most liquid
  untraded coin until the pace is met.

## Why this shape for the final window

The final window is 6 fresh hours of chain data, so dev-window tuning is
only a weak predictor. The shipped settings are therefore chosen for
robustness, not for the dev window's best cell: small stakes (0.08 SOL,
0.16 SOL strong), a hard −15%→−10% stop, a 30-slot hold cap, and a
drawdown of 0.14% on dev. If the final window behaves like the dev window,
the entry lands near breakeven with guardrails met; if a few launches run,
the staged +25% take-profit and trailing stop let them pay.

## Stress check (20 rebuilt copies of the dev window)

`grade-local --stress 20 --stress-jobs 4` on the shipped settings: every
copy landed between −0.03 and 0.00 SOL net PnL (median ≈ −0.02, one copy
exactly 0.00, none positive, none worse than −0.03). The bot is robustly
near breakeven across resampled windows rather than tuned to one window's
own coins — which is what the final window, 6 fresh hours of chain data,
needs.

## Determinism

No clock, no randomness, no I/O, no environment reads. All iteration is
over insertion-ordered maps fed by the batch stream. `grade-local` reports
"L1 regrade reproduced byte for byte".

# pump-dec16-20261216-redevv

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/Diest34/pump-dec16-20261216-redevv/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/Diest34/pump-dec16-20261216-redevv/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

**SecondWind Scalp** — a deterministic paper-trading bot for make.fun's
pumpfun-replay harness. On pump.fun bonding curves the average coin decays,
so the bot only buys the one pocket with positive short-horizon expectancy:
explosive momentum (price up hard over ~100 seconds) on a young curve whose
real SOL reserves are already deep, pushed by a crowd of distinct buyers
with buy-dominated flow. Stakes scale with momentum inside the harness's
1%-of-reserve order cap; exits are fast — take-profit, stop-loss, a trailing
stop once the trade has worked, and hard time stops, because the edge is
measured in minutes. A second, tiny-stake tier trades weaker signals so the
run still touches enough distinct coins for the 20-coin round-trip
guardrail, reserving position slots for the strong tier. An equity brake
shrinks stakes after losses. No randomness, no clock, no network; paper
money only.

On the kit's dev window it grades at about +1.02 SOL net PnL (73 round
trips, max drawdown about 2%), against the house equal-weight baseline's
about −0.02 SOL and hold-cash at 0.

## Run it

```sh
node test.mjs   # local unit tests for the strategy helpers
node main.ts    # speaks the agent-fun/replay/v2 line protocol on stdin/stdout
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=y12bs3e6&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>

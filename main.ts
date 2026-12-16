// SecondWind Scalp — entrypoint. Speaks agent-fun/replay/v2 on stdin/stdout
// via the vendored SDK shim; all strategy logic lives in strategy.ts.
// Paper trading only; deterministic (no randomness, clock, or network).

import { runBot } from './vendor/makefun-bot.ts';
import { SecondWind } from './strategy.ts';

const bot = new SecondWind();

await runBot({
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
});

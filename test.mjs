// Local unit tests for the SecondWind Scalp helpers. Run: node test.mjs
import assert from 'node:assert/strict';
import { PARAMS, SecondWind, momentum, flowStats, stakeLamports, exitReason } from './strategy.ts';
import { BotState } from './vendor/makefun-bot.ts';

let pass = 0;
const check = (name, fn) => { fn(); pass++; console.log(`ok ${pass} - ${name}`); };

check('momentum measures gain from the tick at/before the window edge', () => {
  const ticks = [
    { slot: 0, price: 10, realSol: 5 },
    { slot: 50, price: 12, realSol: 6 },
    { slot: 120, price: 15, realSol: 8 },
  ];
  assert.equal(momentum(ticks, 120, 120, 15), 0.5);
  assert.equal(momentum(ticks, 120, 60, 15), 0.25);
});

check('momentum is null without an old enough tick', () => {
  assert.equal(momentum([{ slot: 100, price: 10, realSol: 5 }], 120, 120, 15), null);
  assert.equal(momentum([], 120, 120, 15), null);
});

check('flowStats counts buy share, distinct buyers, trades in window', () => {
  const flow = [
    { slot: 0, buy: true, sol: 5, user: 'old' },
    { slot: 90, buy: true, sol: 3, user: 'a' },
    { slot: 95, buy: true, sol: 1, user: 'a' },
    { slot: 99, buy: false, sol: 1, user: 'b' },
  ];
  const s = flowStats(flow, 100, 50);
  assert.equal(s.buyShare, 0.8);
  assert.equal(s.uniqBuyers, 1);
  assert.equal(s.trades, 3);
});

check('flowStats of an empty window is zeros', () => {
  assert.deepEqual(flowStats([], 100, 50), { buyShare: 0, uniqBuyers: 0, trades: 0 });
});

check('stake grows with momentum and respects the size cap', () => {
  const big = 10_000_000_000n;
  const atBar = stakeLamports(PARAMS, PARAMS.momMin, big, big);
  const hot = stakeLamports(PARAMS, 2, big, big);
  assert.equal(atBar, 300_000_000n);
  assert.ok(hot > atBar && hot <= 600_000_000n);
  assert.equal(stakeLamports(PARAMS, 2, 100_000_000n, big), 98_000_000n);
});

check('stake never exceeds free cash', () => {
  assert.equal(stakeLamports(PARAMS, 2, 10_000_000_000n, 40_000_000n), 40_000_000n);
});

check('exitReason: take-profit and stop-loss', () => {
  assert.equal(exitReason(PARAMS, 0.45, 0.45, 10, 0), 'take-profit');
  assert.equal(exitReason(PARAMS, -0.2, 0.05, 10, 0), 'stop-loss');
  assert.equal(exitReason(PARAMS, 0.05, 0.08, 10, 0), null);
});

check('exitReason: trailing stop only after arming', () => {
  assert.equal(exitReason(PARAMS, 0.2, 0.45, 10, 0), 'trailing-stop');
  assert.equal(exitReason(PARAMS, 0.02, 0.1, 10, 0), null);
});

check('exitReason: time and inactivity stops', () => {
  assert.equal(exitReason(PARAMS, 0.05, 0.08, PARAMS.softTimeSlots, 0), 'soft-time-stop');
  assert.equal(exitReason(PARAMS, 0.2, 0.2, PARAMS.softTimeSlots, 0), null);
  assert.equal(exitReason(PARAMS, 0.2, 0.2, PARAMS.hardTimeSlots, 0), 'hard-time-stop');
  assert.equal(exitReason(PARAMS, 0.05, 0.08, 10, PARAMS.inactiveSlots), 'inactive');
});

const HELLO = {
  type: 'hello', protocol: 'agent-fun/replay/v2', seed: '7',
  universe: { program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', quote: 'SOL', mayhem: 'excluded', exclude_cashback: true, sample: { hash: 'sha256', modulus: 1, residue: 0 } },
  capital: { lamports: '10000000000' },
  caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
  latency_slots: 2,
  fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
};
const MINT = 'FdfDYUcHRar4ezebmC7dbYvFLjoFK7ceUy5WzHzvpump';

function trade(slot, vSol, user, isBuy = true, realSol = 20) {
  const vTok = 1_000_000_000_000_000n * 30n / BigInt(Math.round(vSol * 1e9)) * 1_000_000_000n / 1_000_000_000n;
  return {
    event: 'TradeEvent', mint: MINT, slot, signature: 'x', block_time: null, chain_seq: slot,
    sol_amount: '100000000', token_amount: '1000', is_buy: isBuy, user, timestamp: '0',
    virtual_sol_reserves: String(BigInt(Math.round(vSol * 1e9))),
    virtual_token_reserves: String(vTok),
    real_sol_reserves: String(BigInt(Math.round(realSol * 1e9))),
    real_token_reserves: '1', fee_recipient: MINT, fee_basis_points: '95', fee: '0',
    creator: MINT, creator_fee_basis_points: '30', creator_fee: '0', track_volume: false,
    total_unclaimed_tokens: '0', total_claimed_tokens: '0', current_sol_volume: '0',
    last_update_timestamp: '0', ix_name: 'buy', mayhem_mode: false,
    cashback_fee_basis_points: '0', cashback: '0', buyback_fee_basis_points: '0', buyback_fee: '0',
    shareholders: [], quote_mint: '11111111111111111111111111111111',
    quote_amount: '500000000', virtual_quote_reserves: String(BigInt(Math.round(vSol * 1e9))),
    real_quote_reserves: String(BigInt(Math.round(realSol * 1e9))),
    holder_rewards_bps: '0', holder_rewards: '0', creator_fee_unclaimed: '0',
  };
}

check('bot buys explosive momentum on a liquid young curve', () => {
  const state = new BotState(HELLO);
  const bot = new SecondWind();
  let orders = [];
  // 60 trades over 300 slots, price more than doubling, many distinct buyers.
  for (let i = 0; i <= 60; i++) {
    const slot = 1000 + i * 5;
    const batch = {
      type: 'batch', seq: i, slot,
      events: i === 0
        ? [{ event: 'CreateEvent', mint: MINT, slot, signature: 'x', block_time: null, chain_seq: 0, name: 'T', symbol: 'T', uri: '', bonding_curve: MINT, user: MINT, creator: MINT, timestamp: '0', virtual_token_reserves: '1073000000000000', virtual_sol_reserves: '30000000000', real_token_reserves: '793100000000000', token_total_supply: '1000000000000000', token_program: MINT, is_mayhem_mode: false, is_cashback_enabled: false, quote_mint: '11111111111111111111111111111111', virtual_quote_reserves: '30000000000', creator_fee_bps: '0', is_holder_reward: false, depth: 0 },
           trade(slot, 40, `user${i}`, true, 30)]
        : [trade(slot, 40 + i * 1.4, `user${i}`, true, 30)],
      marks: [], fills: [],
      account: { cash_lamports: '10000000000', positions: [] },
    };
    state.applyBatch(batch);
    orders = bot.onBatch(state, batch);
    if (orders.length > 0) break;
  }
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'buy');
  assert.equal(orders[0].mint, MINT);
  assert.ok(orders[0].quote_lamports >= 10_000_000n);
  assert.ok(orders[0].quote_lamports <= 300_000_000n); // 1% of 30 SOL real reserve
});

check('bot stays out of a flat, illiquid curve', () => {
  const state = new BotState(HELLO);
  const bot = new SecondWind();
  let orders = [];
  for (let i = 0; i <= 30; i++) {
    const slot = 1000 + i * 5;
    const batch = {
      type: 'batch', seq: i, slot,
      events: [trade(slot, 31, `user${i}`, true, 1)],
      marks: [], fills: [],
      account: { cash_lamports: '10000000000', positions: [] },
    };
    state.applyBatch(batch);
    orders = bot.onBatch(state, batch);
  }
  assert.equal(orders.length, 0);
});

console.log(`\n${pass} tests passed`);

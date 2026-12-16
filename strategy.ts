// SecondWind Scalp — an original deterministic paper-trading strategy for the
// pumpfun-replay/v2 harness, written for this entry.
//
// Idea, from the dev window's own statistics: on pump.fun bonding curves the
// average coin decays, and holding anything for long is a slow bleed. The one
// pocket with positive short-horizon expectancy is *explosive* momentum on a
// young, already-liquid curve — price up hard over the last ~2 minutes, real
// SOL reserves deep enough that the 1%-of-reserve order cap still allows a
// meaningful stake, and a crowd of distinct buyers doing the pushing. So the
// bot only buys that pocket, sizes by momentum strength, and leaves fast:
// take-profit, stop-loss, a trailing stop once the trade has worked, and a
// hard time stop, because the edge is measured in minutes, not hours.
//
// Guardrails: at most the harness's open-position cap, every stake inside the
// per-reply size cap, a per-mint cooldown and entry budget so one coin cannot
// churn the account, an equity brake that shrinks stakes after losses, and a
// breadth fallback that relaxes the entry bar (small stakes) if too few
// distinct coins have been traded — the competition wants round trips on at
// least 20 coins. No randomness, no clock, no network: decisions depend only
// on the batches the harness sends.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  momWindowSlots: number; // lookback for the momentum measurement
  momMin: number; // minimum price gain over that window to enter
  realMinSol: number; // minimum real SOL reserve (liquidity + order-cap room)
  realMaxSol: number; // above this the curve is nearly done; skip
  ageMaxSlots: number; // only young curves
  uniqBuyersMin: number; // distinct buyers in the flow window
  flowWindowSlots: number;
  buyShareMin: number; // buy share of recent SOL flow
  velocityMin: number; // trades in the momentum window
  stakeBaseSol: number; // stake at momMin, scaled up with momentum
  stakeMaxSol: number;
  takeProfit: number;
  stopLoss: number; // negative
  trailArm: number; // peak gain that arms the trailing stop
  trailDrop: number; // give-back from peak that triggers it
  softTimeSlots: number; // leave if not clearly working by then
  softTimeMinGain: number;
  hardTimeSlots: number; // leave regardless
  inactiveSlots: number; // leave if the curve goes quiet
  cooldownSlots: number; // per-mint rest after an exit
  maxEntriesPerMint: number;
  buySlippageBps: number;
  sellSlippageBps: number;
  // Tier B: a weaker signal traded tiny, purely so the run still touches
  // enough distinct coins for the 20-coin round-trip guardrail in a 6-hour
  // final window, where tier-A signals alone may be too few.
  tierBMomMin: number;
  tierBRealMinSol: number;
  tierBUniqBuyersMin: number;
  tierBStakeSol: number;
}

export const PARAMS: Params = {
  momWindowSlots: 250,
  momMin: 0.85,
  realMinSol: 25,
  realMaxSol: 75,
  ageMaxSlots: 1200,
  uniqBuyersMin: 20,
  flowWindowSlots: 150,
  buyShareMin: 0.55,
  velocityMin: 15,
  stakeBaseSol: 0.3,
  stakeMaxSol: 0.6,
  takeProfit: 0.4,
  stopLoss: -0.13,
  trailArm: 0.4,
  trailDrop: 0.18,
  softTimeSlots: 180,
  softTimeMinGain: 0.1,
  hardTimeSlots: 300,
  inactiveSlots: 350,
  cooldownSlots: 600,
  maxEntriesPerMint: 1,
  buySlippageBps: 2500,
  sellSlippageBps: 4000,
  tierBMomMin: 0.3,
  tierBRealMinSol: 8,
  tierBUniqBuyersMin: 15,
  tierBStakeSol: 0.02,
};

const LAMPORTS = 1_000_000_000;
const MIN_ROUND_TRIP_LAMPORTS = 10_000_000n; // 0.01 SOL, the guardrail floor

interface Tick {
  slot: number;
  price: number; // lamports per token unit (virtual quote / virtual token)
  realSol: number;
}
interface Flow {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}
interface MintTrack {
  createdSlot: number | null;
  ticks: Tick[];
  flow: Flow[];
  lastTradeSlot: number;
  entries: number;
  cooldownUntil: number;
}
interface OpenTrade {
  decidedSlot: number;
  peakGain: number;
  sellSent: boolean;
  tierA: boolean;
}

/** Price gain from the last tick at or before `slot - window` to `price`. */
export function momentum(ticks: readonly Tick[], slot: number, window: number, price: number): number | null {
  let base: Tick | null = null;
  for (let i = ticks.length - 1; i >= 0; i--) {
    if (ticks[i].slot <= slot - window) {
      base = ticks[i];
      break;
    }
  }
  if (base === null || base.price <= 0) return null;
  return price / base.price - 1;
}

/** Buy share of SOL flow and distinct buyers inside the window ending at `slot`. */
export function flowStats(flow: readonly Flow[], slot: number, window: number): { buyShare: number; uniqBuyers: number; trades: number } {
  let buySol = 0;
  let sellSol = 0;
  let trades = 0;
  const buyers = new Set<string>();
  for (const f of flow) {
    if (f.slot <= slot - window) continue;
    trades++;
    if (f.buy) {
      buySol += f.sol;
      buyers.add(f.user);
    } else {
      sellSol += f.sol;
    }
  }
  const total = buySol + sellSol;
  return { buyShare: total > 0 ? buySol / total : 0, uniqBuyers: buyers.size, trades };
}

/** Stake in lamports: grows with momentum, capped by the harness size cap and cash. */
export function stakeLamports(p: Params, mom: number, capLamports: bigint, freeCash: bigint): bigint {
  const scaled = p.stakeBaseSol * (1 + Math.min(1.5, Math.max(0, mom - p.momMin)));
  const want = BigInt(Math.floor(Math.min(p.stakeMaxSol, scaled) * LAMPORTS));
  const cap = (capLamports * 98n) / 100n;
  let stake = want < cap ? want : cap;
  if (stake > freeCash) stake = freeCash;
  return stake;
}

/** Why an open trade should close now, or null to keep holding. */
export function exitReason(
  p: Params,
  gain: number,
  peakGain: number,
  heldSlots: number,
  quietSlots: number,
): string | null {
  if (gain >= p.takeProfit) return 'take-profit';
  if (gain <= p.stopLoss) return 'stop-loss';
  if (peakGain >= p.trailArm && gain <= peakGain - p.trailDrop) return 'trailing-stop';
  if (heldSlots >= p.hardTimeSlots) return 'hard-time-stop';
  if (heldSlots >= p.softTimeSlots && gain < p.softTimeMinGain) return 'soft-time-stop';
  if (quietSlots >= p.inactiveSlots) return 'inactive';
  return null;
}

export class SecondWind {
  private tracks = new Map<string, MintTrack>();
  private open = new Map<string, OpenTrade>();
  private boughtMints = new Set<string>(); // filled buys at/above the round-trip floor
  private firstSlot: number | null = null;
  readonly params: Params;

  constructor(params: Params = PARAMS) {
    this.params = params;
  }

  private track(mint: string): MintTrack {
    let t = this.tracks.get(mint);
    if (t === undefined) {
      t = { createdSlot: null, ticks: [], flow: [], lastTradeSlot: -1, entries: 0, cooldownUntil: -1 };
      this.tracks.set(mint, t);
    }
    return t;
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const p = this.params;
    const slot = batch.slot;
    if (this.firstSlot === null) this.firstSlot = slot;
    const elapsed = slot - this.firstSlot;

    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled' && BigInt(f.quote_lamports) >= MIN_ROUND_TRIP_LAMPORTS) {
        this.boughtMints.add(f.mint);
      }
      if (f.side === 'buy' && f.status !== 'filled' && !state.positions.has(f.mint)) {
        this.open.delete(f.mint); // refused buy: the mint may be tried again later
      }
      if (f.side === 'sell' && f.status === 'rejected') {
        const trade = this.open.get(f.mint);
        if (trade !== undefined) trade.sellSent = false; // retry the exit
      }
      if (f.side === 'sell' && f.status !== 'rejected') {
        const t = this.tracks.get(f.mint);
        if (t !== undefined) t.cooldownUntil = slot + p.cooldownSlots;
        this.open.delete(f.mint);
      }
    }

    const tradedNow: string[] = [];
    for (const e of batch.events) {
      const t = this.track(e.mint);
      if (e.event === 'CreateEvent') {
        t.createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const price = Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves));
        t.ticks.push({ slot: e.slot, price, realSol: Number(BigInt(e.real_quote_reserves)) / LAMPORTS });
        t.flow.push({ slot: e.slot, buy: e.is_buy, sol: Number(BigInt(e.quote_amount)) / LAMPORTS, user: e.user });
        t.lastTradeSlot = e.slot;
        tradedNow.push(e.mint);
        // Prune history older than any window we read (plus margin).
        const horizon = Math.max(p.momWindowSlots, p.flowWindowSlots) + 120;
        while (t.ticks.length > 2 && t.ticks[1].slot <= slot - horizon) t.ticks.shift();
        while (t.flow.length > 0 && t.flow[0].slot <= slot - horizon) t.flow.shift();
      }
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // ---- exits first: freeing a slot matters more than a new entry ----
    for (const [mint, holding] of state.positions) {
      if (orders.length >= maxOrders) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      let trade = this.open.get(mint);
      if (trade === undefined) {
        trade = { decidedSlot: slot, peakGain: 0, sellSent: false, tierA: true };
        this.open.set(mint, trade);
      }
      if (trade.sellSent) continue;
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const entryPrice = Number(holding.cost_lamports) / Number(holding.token_amount);
      if (!(price > 0) || !(entryPrice > 0)) continue;
      const gain = price / entryPrice - 1;
      if (gain > trade.peakGain) trade.peakGain = gain;
      const t = this.tracks.get(mint);
      const quiet = t === undefined ? 0 : slot - t.lastTradeSlot;
      const exitParams = trade.tierA ? p : { ...p, softTimeSlots: 90, hardTimeSlots: 200 };
      if (exitReason(exitParams, gain, trade.peakGain, slot - trade.decidedSlot, quiet) !== null) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: p.sellSlippageBps });
        trade.sellSent = true;
      }
    }

    // ---- entries ----
    const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (slotsFree <= 0 || orders.length >= maxOrders) return orders;

    // Breadth fallback: if distinct traded coins are pacing below the
    // 20-coin guardrail, relax the bar and shrink stakes.
    const breadth = this.boughtMints.size + state.committedPositionCount();
    const relaxed = elapsed > 35_000 && breadth < 18;
    const momMin = relaxed ? 0.15 : p.tierBMomMin;
    const realMin = relaxed ? 3 : p.tierBRealMinSol;

    // Equity brake: marked equity well under starting capital shrinks stakes.
    const capital = Number(BigInt(state.hello.capital.lamports)) / LAMPORTS;
    let equity = Number(state.cash) / LAMPORTS;
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve !== undefined && curve.virtual_token_reserves > 0n) {
        equity += (Number(holding.token_amount) * Number(curve.virtual_quote_reserves)) /
          Number(curve.virtual_token_reserves) / LAMPORTS;
      }
    }
    const brake = equity < capital * 0.92 ? 0.5 : 1;

    interface Candidate { mint: string; mom: number; cap: bigint; tierA: boolean }
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    for (const mint of tradedNow) {
      if (seen.has(mint)) continue;
      seen.add(mint);
      if (state.positions.has(mint) || this.open.has(mint)) continue;
      let pendingBuy = false;
      for (const pend of state.pending.values()) {
        if (pend.order.side === 'buy' && pend.order.mint === mint) pendingBuy = true;
      }
      if (pendingBuy) continue;
      const t = this.tracks.get(mint);
      const curve = state.curves.get(mint);
      if (t === undefined || curve === undefined || curve.complete) continue;
      if (t.entries >= p.maxEntriesPerMint || slot < t.cooldownUntil) continue;
      if (t.createdSlot !== null && slot - t.createdSlot > p.ageMaxSlots) continue;
      const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
      if (realSol < realMin || realSol > p.realMaxSol) continue;
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const mom = momentum(t.ticks, slot, p.momWindowSlots, price);
      if (mom === null || mom < momMin) continue;
      const fs = flowStats(t.flow, slot, p.flowWindowSlots);
      const tierA = mom >= p.momMin && realSol >= p.realMinSol && fs.uniqBuyers >= p.uniqBuyersMin;
      if (!tierA && fs.uniqBuyers < (relaxed ? 6 : p.tierBUniqBuyersMin)) continue;
      if (fs.buyShare < (relaxed ? 0.5 : p.buyShareMin)) continue;
      const vel = flowStats(t.flow, slot, p.momWindowSlots).trades;
      if (!relaxed && vel < p.velocityMin) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap < MIN_ROUND_TRIP_LAMPORTS) continue;
      candidates.push({ mint, mom, cap, tierA });
    }
    candidates.sort((a, b) => Number(b.tierA) - Number(a.tierA) || b.mom - a.mom || (a.mint < b.mint ? -1 : 1));

    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let room = Math.min(slotsFree, maxOrders - orders.length);
    for (const c of candidates) {
      if (room <= 0) break;
      if (!c.tierA && state.committedPositionCount() + (orders.filter((o) => o.side === 'buy').length) >= state.hello.caps.max_open_positions - 2) continue;
      const t = this.track(c.mint);
      let stake = stakeLamports(p, c.mom, c.cap, free - tx);
      if (!c.tierA) {
        const tiny = BigInt(Math.floor(p.tierBStakeSol * LAMPORTS));
        if (stake > tiny) stake = tiny;
      }
      if (relaxed && !c.tierA) stake = stake > 30_000_000n ? 30_000_000n : stake;
      if (brake < 1) stake = stake / 2n;
      if (stake < MIN_ROUND_TRIP_LAMPORTS) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: stake, max_slippage_bps: p.buySlippageBps });
      this.open.set(c.mint, { decidedSlot: slot, peakGain: 0, sellSent: false, tierA: c.tierA });
      t.entries++;
      free -= stake + tx;
      room--;
    }
    return orders;
  }
}

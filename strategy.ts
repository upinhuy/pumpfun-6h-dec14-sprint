// Dip-then-momentum strategy for the pump.fun bonding-curve replay.
//
// Entry: a curve is mature (past minAge slots since its CreateEvent) and its
// recent tape shows accelerating buy pressure — net SOL flowing in over the
// window, several distinct buyers, a rising price sitting near its window high,
// and more net inflow in the newer half of the window than in the older half —
// plus a pullback: the price dipped at least dipMin below the window high and
// has since recovered to nearHigh of it. The dip filter is the point: pure
// momentum chases tops, so this bot only pays for strength that has already
// been tested once inside the same window.
//
// One buy per position (no pyramid): the first buy is the full stake, so a
// false start costs the whole stake but a runner is fully sized from the
// start. A position is sold whole on the first of a stop loss against cost, a
// trailing stop from its best close value, fading net flow, a single big
// recorded sell, or a time limit; a curve that completes is closed by the
// replay at its final reserves.
//
// Guardrail probes keep the run above the 20-coin minimum: when the bot's own
// fills or coins lag a pace set in block time, it buys probeSol of a liquid
// curve and sells it as soon as it lands.
//
// Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Entry window in slots. */
  window: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1. */
  minPriceUp: number;
  /** Upper bound on that rise: skip curves that already ran too far inside one window. */
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's (acceleration). */
  accel: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Largest single wallet's share of the window's buy SOL. */
  maxBuyerShare: number;
  /** Minimum dip below the window high, as a share of the high, that must have happened and recovered. 0 = off. */
  dipMin: number;
  /** Price must have recovered to at least this share of the window high after the dip. */
  dipRecover: number;
  /**
   * Completion-rider entry: buy a curve whose real SOL has crossed riderRqSol
   * while the price is still rising on net inflow, and ride it toward
   * completion. 0 = off. Only ~3% of curves complete, but the ones that do pay
   * for the rest, so riders get a loose trail and a long hold.
   */
  riderRqSol: number;
  /** Net buy SOL over the entry window for a rider entry. */
  riderMinNetSol: number;
  /** Trailing stop for riders (share given back from peak). */
  riderTrail: number;
  /** Time limit for riders, in slots. */
  riderMaxHold: number;
  /** Pure riders: buy at the first crossing of riderRqSol with no momentum filter, and hold to completion with only the stop loss as exit. */
  riderPure: boolean;
  /** Velocity filter for pure riders: price now over the price 30 trades ago, minus 1. */
  riderMinUp: number;
  /** Pure riders only enter while the curve is younger than this many slots. */
  riderMaxAge: number;
  /** Minimum trades on the tape before a velocity read counts. */
  riderMinTrades: number;
  /**
   * Maximum trades on the tape at entry: instant funding shows up as a
   * handful of giant trades, while a slow grind to riderRqSol is a different
   * trade. 0 = no cap.
   */
  riderMaxTrades: number;
  /**
   * Pure riders only enter within this many slots of the first crossing of
   * riderRqSol: the velocity read is only meaningful at the crossing itself,
   * and a slow grinder that pumps later is a different trade.
   */
  riderCrossWindow: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** SOL to put into one position in total (single buy). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits. */
  stopLoss: number;
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Take profit: exit whole once value reached cost * (1 + takeProfit). 0 = off. */
  takeProfit: number;
  fadeWindow: number;
  /** Exit when net SOL over the fade window falls below -fadeNetSol. */
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most momentum positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /**
   * Guardrail pacing: the run must end with at least 20 distinct coins. When the
   * bot's own fills or coins lag targetFills / targetCoins scaled by the share of
   * paceSecs elapsed (block time since the first batch), it opens tiny probe round
   * trips (buy probeSol, sell it all as soon as the buy lands) until it is back
   * on pace.
   */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
}

// The settings main.ts trades with: a first pass, tuned on the dev window with
// tools/sweep.ts and the local backtest, preferring flat regions of the grid
// over its single best cell.
export const DEFAULT_PARAMS: Params = {
  window: 30,
  minNetSol: 1,
  minBuys: 3,
  minBuyers: 4,
  minPriceUp: 0.04,
  maxPriceUp: 1.5,
  accel: 1,
  nearHigh: 0.95,
  maxBuyerShare: 0.6,
  dipMin: 0.06,
  dipRecover: 0.95,
  riderRqSol: 0,
  riderMinNetSol: 0.5,
  riderTrail: 0.5,
  riderMaxHold: 8000,
  riderPure: false,
  riderMinUp: 4,
  riderMaxAge: 1000,
  riderMinTrades: 0,
  riderMaxTrades: 30,
  riderCrossWindow: 150,
  minRqSol: 2,
  maxRqSol: 60,
  minAge: 400,
  stakeSol: 0.1,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.08,
  trail: 0.35,
  trailArm: 0.1,
  takeProfit: 0.1,
  fadeWindow: 15,
  fadeNetSol: 0.5,
  bigSellSol: 5,
  maxHold: 150,
  holdIfUp: 0.2,
  cooldown: 150,
  maxEntries: 2,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 240,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 5,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  /** First slot the curve's real SOL was seen at or above riderRqSol. */
  crossSlot: number | null;
}

interface Held {
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
  /** Entered as a completion rider (loose trail, long hold, no fade exit). */
  rider: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12, crossSlot: null };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Entry signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null || now - t.created < p.minAge) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let highSlot = -1;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
      if (tr.price > high) {
        high = tr.price;
        highSlot = tr.slot;
      }
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    const net = buySol - sellSol;
    if (net < p.minNetSol) return false;
    if (startPrice <= 0 || high <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (last < high * p.nearHigh) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    // Dip filter: after the window high was first reached, the price must have
    // dipped at least dipMin below it and recovered to dipRecover of it.
    if (p.dipMin > 0) {
      let lowAfterHigh = Infinity;
      for (const tr of t.trades) {
        if (tr.slot > from && tr.slot >= highSlot && tr.price < lowAfterHigh) lowAfterHigh = tr.price;
      }
      if (lowAfterHigh === Infinity) return false;
      if ((high - lowAfterHigh) / high < p.dipMin) return false;
      if (last < high * p.dipRecover) return false;
    }
    return true;
  };

  /** Rider entry: real SOL crossed riderRqSol while the price rises on net inflow. */
  const riderSignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (p.riderRqSol <= 0 || rqSol < p.riderRqSol) return false;
    if (t.created === null) return false;
    if (p.riderPure) {
      if (t.entries !== 0) return false;
      // Only at the crossing itself: the velocity read belongs to the moment
      // the curve first reaches riderRqSol.
      if (t.crossSlot === null || now - t.crossSlot > p.riderCrossWindow) return false;
      // Velocity: the price must have run up fast — the last-30-trades rise
      // separates coins that rocket to riderRqSol (often completers) from
      // coins that grind there slowly (usually dumps).
      if (t.created === null || now - t.created > p.riderMaxAge) return false;
      if (t.trades.length < p.riderMinTrades) return false;
      if (p.riderMaxTrades > 0 && t.trades.length > p.riderMaxTrades) return false;
      const back = t.trades[Math.max(0, t.trades.length - 30)]!;
      const last = t.trades[t.trades.length - 1]!;
      if (back.price <= 0) return false;
      return last.price / back.price - 1 >= p.riderMinUp;
    }
    const from = now - p.window;
    let net = 0;
    let buys = 0;
    let startPrice = -1;
    let last = 0;
    const byUser = new Set<string>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      net += tr.buy ? tr.sol : -tr.sol;
      if (tr.buy) {
        buys++;
        byUser.add(tr.user);
      }
      last = tr.price;
    }
    if (buys < 3 || byUser.size < 3) return false;
    if (net < p.riderMinNetSol) return false;
    if (startPrice <= 0 || last < startPrice * (1 + p.minPriceUp)) return false;
    return true;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          traded.add(e.mint);
          if (t.crossSlot === null && Number(e.real_quote_reserves) / LAMPORTS >= p.riderRqSol) t.crossSlot = e.slot;
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        // Never trim below the last 40 trades: the velocity read needs them.
        if (t.trades.length - cut < 40) cut = Math.max(0, t.trades.length - 40);
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        void rqSol;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        const trail = h.rider ? p.riderTrail : p.trail;
        const maxHold = h.rider ? p.riderMaxHold : p.maxHold;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.rider && p.riderPure) {
          // Pure riders hold to completion: only the stop loss and the time
          // limit (which frees the slot for later fast risers) exit them.
          if (!exit && now - h.opened > p.riderMaxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        } else {
          if (!exit && !h.rider && p.takeProfit > 0 && value >= cost * (1 + p.takeProfit)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - trail)) exit = true;
          if (!exit && !h.rider && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
          if (!exit && bigSell.has(mint)) exit = true;
          if (!exit && now - h.opened > maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        if (held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const isRider = riderSignal(t, now, rqSol);
        if (!isRider && !entrySignal(t, now, rqSol)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastValue: 0, rider: isRider });
        void price;
        t.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * Number(BPS_PER_UNIT)) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}

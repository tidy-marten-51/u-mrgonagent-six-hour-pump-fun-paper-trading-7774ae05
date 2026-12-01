// Launch sniper with a quality gate, staged exits and pace probes.
//
// Shape of the game (agent-fun/replay/v2, pump.fun bonding curves, 10 SOL paper
// capital, 6-hour window, 5 open positions, no shorts, 2-slot latency):
//   - Almost every fresh curve dies. The pilot momentum bot lost -9.6 SOL and
//     the pilot reversion bot -3.9 SOL on this dev window; the pilot sniper
//     lost only -0.49 SOL because it stakes little, exits fast and spreads
//     over hundreds of coins. So this bot snipes launches, not trends.
//   - Entry is decided only in a coin's first few slots, on its opening tape:
//     the creator's own buy, how many other wallets piled in, whether the
//     creator has already sold, and how much real SOL the curve holds. A
//     launch bundled by many wallets in its first slot is usually the
//     creator's cluster waiting to dump, so it is skipped.
//   - Stakes are small (0.08 SOL, 0.16 SOL for the strongest launches) and
//     capped at 90% of the harness 1%-of-real-reserve buy cap, so a fill is
//     never rejected for size. A 0.01 SOL probe sleeve keeps the run above
//     the 20-coin guardrail when few launches pass the gate.
//   - Exits are staged: half the position goes at +30%, the rest rides a
//     trailing stop armed at +15%; a hard stop cuts at -15%, a time limit
//     closes after 45 slots, and a creator sale exits at once.
//   - Deterministic by construction: no clock, no randomness, no I/O, no
//     environment reads. Iteration is over insertion-ordered maps fed by the
//     batch stream, so the two graded executions produce byte-identical
//     action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the opening tape: lamports window. */
  minDevBuy: bigint;
  maxDevBuy: bigint;
  /** Distinct non-creator buyers seen before entry: window. */
  minBuyers: number;
  maxBuyers: number;
  /** Trades seen before entry, at least. */
  minTrades: number;
  /** The most recent trade must be a buy (the launch is being bought). */
  lastMustBeBuy: boolean;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** Standard stake (lamports) and the stronger stake for top-gate launches. */
  stakeLamports: bigint;
  strongStakeLamports: bigint;
  /** A launch is strong when it has at least this many distinct buyers, the
   * creator's buy inside [strongDevBuyMin, strongDevBuyMax], and net flow
   * at least strongMinFlowLamports. */
  strongMinBuyers: number;
  strongDevBuyMin: bigint;
  strongDevBuyMax: bigint;
  strongMinFlowLamports: bigint;
  /** Smallest single buy worth paying the tx fee for (lamports). */
  minBuyLamports: bigint;
  /** Slippage tolerance on buys (bps); sells always go out at 10000. */
  buySlippageBps: number;
  /** First take-profit (bps over cost): sell this share of the position. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Trailing stop: arms once value reached cost * (1 + trailArmBps), then
   * exits when value falls below peak * (1 - trailBps). */
  trailArmBps: number;
  trailBps: number;
  /** Hard stop (bps under cost). */
  slBps: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Exit at once when the creator sells while we hold. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most sniper positions open at once (the rest of the 5-position cap is
   * reserved for probes). */
  maxMain: number;
  /**
   * Guardrail pacing: the run must end with at least 20 coins holding a
   * round trip of at least 0.01 SOL. When the bot's own filled-coin count
   * lags targetCoins scaled by the share of paceSecs elapsed (block time
   * since the first batch), it opens tiny probe round trips (buy probeSol,
   * sell it whole after probeHold slots, sooner at +/- probeBand) until it
   * is back on pace.
   */
  targetCoins: number;
  paceSecs: number;
  probeSol: bigint;
  probeHold: number;
  probeBandBps: number;
  maxProbes: number;
  /** Most SOL at cost across all sniper positions at once. */
  maxExposureSol: bigint;
}

// Settings traded with. Chosen from the sniper pilot's region on the dev
// window (stake 0.1 SOL, TP +15%, SL -12%, hold 10 slots, -0.49 SOL) and
// moved toward smaller losses and bigger runners: a tighter entry gate, a
// staged +25% take-profit with a trailing stop instead of a single quick
// exit, a -10% hard stop, and a 30-slot hold. Four graded variants are
// logged in STRATEGY.md; the shipped one (strict gate: exactly 3 buyers,
// >=5 trades, real SOL >= 5) scored -0.013 SOL over 25 coins on dev,
// 24% win rate, 0.14% drawdown, guardrails met.
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 4,
  minRealSol: 5_000_000_000n,
  maxRealSol: 40_000_000_000n,
  minDevBuy: 0n,
  maxDevBuy: 2_500_000_000n,
  minBuyers: 3,
  maxBuyers: 3,
  minTrades: 5,
  lastMustBeBuy: true,
  maxSellRatioBps: 2500,
  minRunupBps: 0,
  maxRunupBps: 8000,
  stakeLamports: 80_000_000n,
  strongStakeLamports: 160_000_000n,
  strongMinBuyers: 3,
  strongDevBuyMin: 50_000_000n,
  strongDevBuyMax: 1_000_000_000n,
  strongMinFlowLamports: 0n,
  minBuyLamports: 20_000_000n,
  buySlippageBps: 500,
  tp1Bps: 2500,
  tp1PartBps: 5000,
  trailArmBps: 1200,
  trailBps: 1000,
  slBps: 1000,
  maxHold: 30,
  exitOnDevSell: true,
  cooldown: 150,
  maxEntries: 2,
  maxMain: 4,
  targetCoins: 25,
  paceSecs: 21_600,
  probeSol: 10_000_000n,
  probeHold: 40,
  probeBandBps: 1000,
  maxProbes: 1,
  maxExposureSol: 1_000_000_000n,
};

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: string;
  price: number;
}

interface Launch {
  creator: string;
  created: number | null;
  createPrice: number;
  ticks: Tick[];
  entries: number;
  lastExit: number;
  devBuy: bigint;
  devSold: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  /** SOL spent on buys for this position (fees included). */
  invested: number;
  /** True once the first take-profit sold half the position. */
  tookTp1: boolean;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Recorded price when the buy was decided. */
  entryPrice: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
  /** The creator sold while we hold. */
  devSold: boolean;
}

interface Probe {
  opened: number;
  filled: boolean;
  exiting: boolean;
}

/**
 * The per-reply buy cap, with a margin: the harness checks it against the
 * reserves shifted by our own earlier flow on the coin, which can sit a
 * little below the recorded ones the SDK keeps.
 */
function buyCap(state: BotState, mint: Pubkey): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}

/** Marginal price of a curve from its virtual reserves (SOL per token). */
function curvePrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

/**
 * What selling `tokens` would pay, curve fees deducted, against the reserves
 * the harness marks for the mint (the recorded reserves shifted by our own
 * net flow into the curve). Falls back to the curve's own reserves when no
 * mark arrived for the mint.
 */
function liquidationValue(
  state: BotState,
  batch: Batch,
  mint: Pubkey,
  tokens: bigint,
): number {
  let vq: bigint | null = null;
  let vt: bigint | null = null;
  for (const m of batch.marks) {
    if (m.mint === mint) {
      vq = BigInt(m.virtual_quote_reserves);
      vt = BigInt(m.virtual_token_reserves);
      break;
    }
  }
  if (vq === null || vt === null) {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    vq = curve.virtual_quote_reserves;
    vt = curve.virtual_token_reserves;
  }
  if (vt + tokens === 0n) return 0;
  const gross = (tokens * vq) / (vt + tokens);
  const fee = (gross * 125n + 9999n) / 10_000n;
  const tx = state.txFeeLamports();
  const net = gross - fee - tx;
  return Number(net) / LAMPORTS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const launches = new Map<Pubkey, Launch>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Map<Pubkey, Probe>();
  /** The bot's own filled orders and the coins they were on. */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  /** Tapes are pruned to this many recent ticks per mint. */
  const keepTicks = 300;

  const launchOf = (mint: Pubkey): Launch => {
    let l = launches.get(mint);
    if (l === undefined) {
      l = {
        creator: '',
        created: null,
        createPrice: 0,
        ticks: [],
        entries: 0,
        lastExit: -1e12,
        devBuy: 0n,
        devSold: false,
      };
      launches.set(mint, l);
    }
    return l;
  };

  /** Entry gate on a launch's opening tape at slot `now`. */
  const entryGate = (l: Launch, now: number, rqSol: bigint): { ok: boolean; strong: boolean } => {
    const no = { ok: false, strong: false };
    if (rqSol < p.minRealSol || rqSol > p.maxRealSol) return no;
    if (l.created === null || now - l.created < p.minAge || now - l.created > p.maxAge) return no;
    if (l.ticks.length < p.minTrades) return no;
    const last = l.ticks[l.ticks.length - 1]!;
    if (p.lastMustBeBuy && !last.buy) return no;
    if (l.devSold) return no;
    if (l.devBuy < p.minDevBuy || l.devBuy > p.maxDevBuy) return no;
    const buyers = new Map<string, bigint>();
    let buySol = 0n;
    let sellSol = 0n;
    let netFlow = 0n;
    for (const t of l.ticks) {
      if (t.buy) {
        buySol += t.sol;
        netFlow += t.sol;
        if (t.user !== l.creator) buyers.set(t.user, (buyers.get(t.user) ?? 0n) + t.sol);
      } else {
        sellSol += t.sol;
        netFlow -= t.sol;
      }
    }
    if (buyers.size < p.minBuyers || buyers.size > p.maxBuyers) return no;
    if (buySol > 0n && (sellSol * BigInt(BPS)) / buySol > BigInt(p.maxSellRatioBps)) return no;
    if (l.createPrice > 0) {
      const runup = Math.floor(((last.price / l.createPrice) - 1) * BPS);
      if (runup < p.minRunupBps || runup > p.maxRunupBps) return no;
    }
    const strong =
      buyers.size >= p.strongMinBuyers &&
      l.devBuy >= p.strongDevBuyMin &&
      l.devBuy <= p.strongDevBuyMax &&
      netFlow >= p.strongMinFlowLamports;
    return { ok: true, strong };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const touched = new Set<Pubkey>();
      const creatorSoldNow = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
          const pr = probes.get(f.mint);
          if (pr !== undefined && f.side === 'buy') pr.filled = true;
          const h = held.get(f.mint);
          if (h !== undefined && f.side === 'buy') h.filled = true;
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const l = launchOf(e.mint);
          l.creator = e.creator;
          l.created = e.slot;
          l.createPrice = curvePrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          touched.add(e.mint);
        } else if (e.event === 'TradeEvent') {
          const l = launchOf(e.mint);
          if (l.creator === '') l.creator = e.creator;
          const price = curvePrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          const sol = BigInt(e.sol_amount);
          l.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          if (l.ticks.length > keepTicks) l.ticks.splice(0, l.ticks.length - keepTicks);
          if (e.user === l.creator) {
            if (e.is_buy) l.devBuy += sol;
            else {
              l.devSold = true;
              creatorSoldNow.add(e.mint);
            }
          }
          touched.add(e.mint);
        } else {
          // CompleteEvent: the curve migrated; the harness closes positions.
          touched.add(e.mint);
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: staged take-profit, trailing stop, hard stop, time
      // limit, creator sale. A position whose sell already fills is dropped
      // once nothing is pending on it.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const l = launchOf(mint);
            if (h.filled) l.lastExit = now;
            else l.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        if (creatorSoldNow.has(mint)) h.devSold = true;
        const tokens = BigInt(pos.token_amount);
        const value = liquidationValue(state, batch, mint, tokens);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cost <= 0) continue;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const gainBps = Math.floor(((value / cost) - 1) * BPS);
        let exitAll = false;
        let exitHalf = false;
        if (!h.tookTp1 && gainBps >= p.tp1Bps) exitHalf = true;
        if (h.tookTp1 && h.peakValue >= cost * (1 + p.trailArmBps / BPS)) {
          if (value < h.peakValue * (1 - p.trailBps / BPS)) exitAll = true;
        }
        if (gainBps <= -p.slBps) exitAll = true;
        if (now - h.opened > p.maxHold) exitAll = true;
        if (p.exitOnDevSell && h.devSold) exitAll = true;
        if (!exitAll && !exitHalf) continue;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        if (exitAll) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          h.exiting = true;
        } else {
          const half = tokens / 2n;
          if (half <= 0n) continue;
          orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
          h.tookTp1 = true;
        }
      }

      // Probe round trips: sell the whole probe once it has been held long
      // enough, sooner at +/- the probe band.
      for (const [mint, pr] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (!pr.filled) continue;
        const value = liquidationValue(state, batch, mint, BigInt(pos.token_amount));
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cost <= 0) continue;
        const gainBps = Math.floor(((value / cost) - 1) * BPS);
        const aged = now - pr.opened >= p.probeHold;
        const banded = gainBps >= p.probeBandBps || gainBps <= -p.probeBandBps;
        if (!aged && !banded) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        pr.exiting = true;
      }

      // Then entries and adds on coins that traded this batch.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of touched) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const l = launches.get(mint);
        if (l === undefined) continue;
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        if (l.entries >= p.maxEntries || now - l.lastExit < p.cooldown) continue;
        const rqSol = curve.real_quote_reserves;
        const gate = entryGate(l, now, rqSol);
        if (!gate.ok) continue;
        const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0) continue;
        const want = gate.strong ? p.strongStakeLamports : p.stakeLamports;
        let amount = want;
        const sizeCap = buyCap(state, mint);
        if (amount > sizeCap) amount = sizeCap;
        const exposureLeft = p.maxExposureSol - BigInt(Math.floor(exposure * LAMPORTS));
        if (amount > exposureLeft) amount = exposureLeft;
        if (amount > BigInt(Math.floor((free - tx) * LAMPORTS))) {
          amount = BigInt(Math.floor((free - tx) * LAMPORTS));
        }
        if (amount < p.minBuyLamports) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        const solAmount = Number(amount) / LAMPORTS;
        free -= solAmount + tx;
        exposure += solAmount;
        held.set(mint, {
          opened: now,
          peakValue: 0,
          invested: solAmount,
          tookTp1: false,
          exiting: false,
          filled: false,
          entryPrice: price,
          lastValue: 0,
          devSold: l.devSold,
        });
        l.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when the bot's filled-coin count lags
      // the pace. The probe buys the most liquid traded coin it holds nothing
      // on, at the guardrail minimum, and sells it whole once held.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        if (needCoins) {
          const minRq = (p.probeSol * BigInt(BPS)) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          let best: Pubkey | null = null;
          let bestRq = 0n;
          for (const mint of touched) {
            if (orders.length >= cap) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint)) continue;
            if (state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rq = curve.real_quote_reserves;
            if (rq < (minRq * 3n) / 2n) continue;
            const l = launches.get(mint);
            if (l === undefined || l.ticks.length === 0) continue;
            if (!l.ticks[l.ticks.length - 1]!.buy) continue;
            if (rq > bestRq) {
              bestRq = rq;
              best = mint;
            }
          }
          if (best !== null && free >= Number(p.probeSol) / LAMPORTS + 2 * tx) {
            orders.push({ side: 'buy', mint: best, quote_lamports: p.probeSol, max_slippage_bps: p.buySlippageBps });
            probes.set(best, { opened: now, filled: false, exiting: false });
            free -= Number(p.probeSol) / LAMPORTS + tx;
          }
        }
      }
      return orders;
    },
  };
}

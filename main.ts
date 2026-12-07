// Ledger Trend Bot — a BTC-ledger bot with an exact internal replay ledger.
//
// Idea: the bot replays the market rules itself. It keeps the BTC balance, every
// position, and every order still waiting to fill, so it always knows total
// holdings E and the equity drawdown exactly as the grader computes them. On
// that ledger it runs a per-asset trend rule (fast/slow EMA crossover with a
// momentum gate) and a drawdown brake: when equity falls too far below its
// peak it exits everything and pauses, because the score is final BTC times
// (1 - worst drawdown), so a deep drawdown costs as much as a bad finish.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON line in per candle, one JSON
// decision out per line, stdin ends after the last line. Prices are decimal
// integer strings in pBTC per whole unit. Decisions: hold, buy N, sell N
// (N a whole number 20..100, percent of total holdings).
//
// The bot is deterministic: every decision is a pure function of the lines
// seen so far. No randomness, no clock, no network, no files.

const STEP_MS = 15 * 60_000;
const START_BTC = 1_000_000_000_000n; // 1 BTC in pBTC
const SCALE = 1_000_000_000_000n; // 10^12, quantity and price scale
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN = 10000n;

const HOLD = { action: 'hold' } as const;

// Strategy parameters (chosen on the practice window, see STRATEGY.md).
const FAST_LEN = 8; // fast EMA length, steps
const SLOW_LEN = 32; // slow EMA length, steps
const MOMENTUM_STEPS = 6; // lookback for the entry momentum gate
const MOMENTUM_MIN = 0.008; // entry needs +0.8% over MOMENTUM_STEPS steps
const BUY_PCT = 40; // percent of total holdings per entry
const STOP_LOSS = 0.985; // exit when close falls 1.5% under entry
const TRAIL_STOP = 0.96; // exit when close falls 4% under the trailing peak
const BRAKE_DD = 0.025; // exit all when equity drawdown exceeds 2.5%
const BRAKE_STEPS = 8; // pause new buys for this many steps after braking
const LAST_BUY_STEP = 280; // no new entries in the final 8 steps

interface Position {
  qty: bigint; // in 10^-12 units
  entry: bigint; // fill price (pBTC per unit), the open of the fill candle
  peak: bigint; // highest close seen while holding
}

interface Pending {
  side: 'buy' | 'sell';
  spend: bigint; // pBTC reserved by a buy (0 for a sell)
  t: number;
}

interface AssetState {
  closes: number[]; // close prices as numbers, for indicators
  emaFast: number | null;
  emaSlow: number | null;
  position: Position | null;
  pending: Pending | null;
  latestClose: bigint | null;
}

const assets = new Map<string, AssetState>();
let btcBalance = START_BTC;
let equityPeak = Number(START_BTC); // equity in pBTC, as a float for the brake
let brakeUntilStep = -1;
let stepIndex = -1;
let lastStepT = -1;

function assetState(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], emaFast: null, emaSlow: null, position: null, pending: null, latestClose: null };
    assets.set(asset, s);
  }
  return s;
}

/** floor(q * p / 10^12): value of a quantity at a price, in pBTC. */
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / SCALE;
}

/** Total holdings E: BTC balance plus every position at its latest close. */
function totalHoldings(): bigint {
  let e = btcBalance;
  for (const s of assets.values()) {
    if (s.position !== null && s.latestClose !== null) e += valueOf(s.position.qty, s.latestClose);
  }
  return e;
}

/** Equity as a float (for the drawdown brake only; decisions use exact BigInt). */
function equityFloat(): number {
  return Number(totalHoldings());
}

/**
 * Settle the order decided on this asset's previous line. A fill happens at
 * this candle's open when this is the very next step; a gap means the order
 * was rejected (no candle) and nothing changes. A buy's spend was reserved
 * when decided; it leaves the BTC balance only now, at the fill.
 */
function settlePending(s: AssetState, t: number, open: bigint): void {
  const p = s.pending;
  s.pending = null;
  if (p === null) return;
  if (t !== p.t + STEP_MS) return; // rejected: no candle at the next step
  if (p.side === 'buy') {
    const afterFee = (p.spend * FEE_NUM) / FEE_DEN;
    const qty = (afterFee * SCALE) / open;
    if (qty === 0n) return; // rejected at the fill: takes no BTC
    btcBalance -= p.spend;
    if (s.position === null) {
      s.position = { qty, entry: open, peak: open };
    } else {
      // Add to the existing position, keeping a quantity-weighted entry.
      const total = s.position.qty + qty;
      s.position.entry = (s.position.entry * s.position.qty + open * qty) / total;
      s.position.qty = total;
      if (open > s.position.peak) s.position.peak = open;
    }
  } else {
    if (s.position === null) return;
    const qty = s.position.qty;
    const proceeds = (valueOf(qty, open) * FEE_NUM) / FEE_DEN;
    btcBalance += proceeds;
    s.position = null;
  }
}

function emaUpdate(prev: number | null, price: number, len: number): number {
  const alpha = 2 / (len + 1);
  return prev === null ? price : alpha * price + (1 - alpha) * prev;
}

/** The decision for one candle line. */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tNum = t as number;
  const openB = BigInt(open);
  const closeB = BigInt(close);
  if (tNum !== lastStepT) {
    lastStepT = tNum;
    stepIndex += 1;
  }

  const s = assetState(asset);
  settlePending(s, tNum, openB);
  s.latestClose = closeB;
  const price = Number(closeB);
  s.closes.push(price);
  if (s.closes.length > SLOW_LEN + MOMENTUM_STEPS + 2) s.closes.shift();
  s.emaFast = emaUpdate(s.emaFast, price, FAST_LEN);
  s.emaSlow = emaUpdate(s.emaSlow, price, SLOW_LEN);
  if (s.position !== null && closeB > s.position.peak) s.position.peak = closeB;

  // Equity and drawdown, updated after the settle and the new close.
  const eq = equityFloat();
  if (eq > equityPeak) equityPeak = eq;
  const drawdown = equityPeak > 0 ? (equityPeak - eq) / equityPeak : 0;

  // Drawdown brake: exit everything and pause entries.
  if (drawdown > BRAKE_DD) {
    brakeUntilStep = stepIndex + BRAKE_STEPS;
    if (s.position !== null) {
      s.pending = { side: 'sell', spend: 0n, t: tNum };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  if (s.position !== null) {
    const entry = Number(s.position.entry);
    const peak = Number(s.position.peak);
    const trendBroken = s.emaFast !== null && s.emaSlow !== null && s.emaFast < s.emaSlow;
    const stoppedOut = price < entry * STOP_LOSS;
    const trailedOut = price < peak * TRAIL_STOP;
    if (trendBroken || stoppedOut || trailedOut) {
      s.pending = { side: 'sell', spend: 0n, t: tNum };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Flat: enter only on a confirmed uptrend with momentum, and not late.
  if (stepIndex >= LAST_BUY_STEP || stepIndex <= brakeUntilStep) return HOLD;
  if (s.emaFast === null || s.emaSlow === null) return HOLD;
  if (s.emaFast <= s.emaSlow) return HOLD;
  if (price <= s.emaFast) return HOLD;
  const back = s.closes.length - 1 - MOMENTUM_STEPS;
  if (back < 0) return HOLD;
  const momentum = price / s.closes[back] - 1;
  if (momentum <= MOMENTUM_MIN) return HOLD;

  const e = totalHoldings();
  // A buy is rejected when its spend exceeds the BTC balance less the spend
  // of other buys still waiting to fill, so check that before deciding.
  // If the full size does not fit, fall back to the 20% minimum.
  let reserved = 0n;
  for (const other of assets.values()) {
    if (other.pending !== null && other.pending.side === 'buy') reserved += other.pending.spend;
  }
  const available = btcBalance - reserved;
  let pct = BUY_PCT;
  let spend = (e * BigInt(pct)) / 100n;
  if (spend > available) {
    pct = 20;
    spend = (e * BigInt(pct)) / 100n;
  }
  if (spend <= 0n || spend > available) return HOLD;
  s.pending = { side: 'buy', spend, t: tNum };
  return { action: 'buy', pct };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}

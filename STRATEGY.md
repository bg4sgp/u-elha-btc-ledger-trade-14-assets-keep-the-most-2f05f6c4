# Ledger Trend Bot — strategy

## What the bot does

The bot keeps an exact internal ledger of the replay: BTC balance, every
position (quantity, entry price, trailing peak), every order still waiting to
fill, and total holdings E (BTC balance + positions at their latest closes).
Every decision is made from that ledger, so the bot always knows its equity
and its drawdown the way the grader computes them.

## Entry (per asset, ETH / SOL / RAY)

Buy 40% of total holdings when all of these hold:

- fast EMA(8) of the close is above slow EMA(32) — the trend is up;
- the latest close is above the fast EMA — price is confirming, not just
  drifting;
- the close is at least +0.8% above the close 6 steps ago — momentum gate
  that filters chop;
- no position in the asset yet, the step is before step 280, and no
  drawdown brake is active.

At most one position per asset, so at most three positions at once.

## Exit (per asset)

Sell 100% when any of these hold:

- fast EMA falls below slow EMA (trend broken);
- close falls 1.5% under the entry price (stop loss);
- close falls 4% under the trailing peak since entry (trailing stop).

## Drawdown brake

Score = final BTC × (1 − worst drawdown), so a deep drawdown costs as much
as a bad finish. When simulated equity falls more than 2.5% below its peak,
the bot sells every position at 100% and pauses new entries for 8 steps.

## Fills and the ledger

- A buy's spend is reserved when decided and leaves the BTC balance only
  when it fills at the next candle's open, with the 0.3% fee. Before
  deciding a buy the bot checks the spend against the BTC balance less the
  spend of other buys still waiting to fill (the replay rejects a buy over
  that); if the full 40% does not fit it falls back to the 20% minimum,
  and if that does not fit either it holds.
- A buy whose quantity floors to 0 is rejected at the fill and takes no BTC.
- A sell fills at the next candle's open, proceeds net of the 0.3% fee.
- An order whose asset has no candle at the next step is rejected; the
  reservation is released and nothing changes.
- No new entries in the last 8 steps: an order decided on the last step
  never fills.

## Practice window (2026-12-01 to 2026-12-04)

All three assets rose against BTC over the window (ETH +9.5%, SOL +7.1%,
RAY +9.9%) with buy-and-hold drawdowns of 1.8–4.7% and per-step volatility
of 0.3–0.46%. The trend rule rides those moves while the stop losses and
the brake cap the give-back. Parameters (EMA 8/32, +0.8% momentum gate,
1.5% stop, 4% trailing stop, 2.5% brake) were picked from this window's
volatility: a 1.5% stop is roughly 3–5 steps of noise, the 2.5% brake is
inside the assets' natural drawdowns, so it fires on real reversals rather
than on noise. The final window (2026-12-11 to 2026-12-14) is different
data; nothing is fitted to individual candles, only to the window's
volatility scale, so the rule should carry over. A parameter grid
over EMA lengths, momentum gate, size, stops and brake on the practice
window shows a broad plateau around the chosen values (scores 1.039–1.047
BTC across neighbouring settings) rather than a single spike, and the chosen
set sits in its middle; the first draft (EMA 6/24, +0.4% gate, 30% size,
3% trailing stop) scored 0.948 on the same window, so the tuning moved the
bot from below 1 BTC to above it without chasing one lucky combination.

## Determinism

Every decision is a pure function of the lines seen so far. No randomness,
no clock, no network, no files. Two runs on the same candles give the same
decisions on every line.

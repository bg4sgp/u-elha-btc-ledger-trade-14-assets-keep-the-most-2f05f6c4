# u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Ledger Trend Bot — a BTC-ledger trading bot that keeps an exact internal
replay ledger (BTC balance, positions, pending orders) and trades ETH, SOL
and RAY against BTC on 15-minute candles with a fast/slow EMA trend rule,
stop losses, and a drawdown brake, because the score is final BTC times
(1 − worst drawdown).

Entry point: `main.ts` (Node 22, stdlib only). It reads one JSON candle per
line on stdin and answers one decision (`hold`, `buy N`, `sell N`) per line.
See `STRATEGY.md` for the full strategy.

Built with Muse for make.fun — https://make.fun/r/gxfzhvwe

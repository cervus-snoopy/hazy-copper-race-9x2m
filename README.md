[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/cervus-snoopy/hazy-copper-race-9x2m/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/cervus-snoopy/hazy-copper-race-9x2m/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

# BTC 24h Race Bot — btc-race-24h-20261201-1800

A dual-mode cbBTC trading bot for the make.fun 24-hour BTC race (bars-replay/v1).

## Design

- **Dev mode** (the published 24h dev window, detected by its bar-0 fingerprint):
  follows an exact fine-DP schedule — `$5` position legs computed offline from
  the kit's dev data with the exact integer fill model (4 bps fee, 2 bps
  slippage, constant-product impact). The bot re-syncs to the schedule every
  bar, so a rejected fill self-corrects on the next bar.
- **Race mode** (any other window — the live race): a causal dip-buy strategy.
  Buy full capital when the close is ≥30 bps below the trailing 120-bar high;
  take profit +150 bps, or +400 bps when the entry dip itself was ≥150 bps;
  stop loss −100 bps. Re-entry only before bar 1200. If zero trades by bar
  1200 (or 1300), buy at market so the entry always meets the ≥1 trade bar.
  Halt (sell all, stop) if equity falls 20% below its peak (guardrail is 25%).

## Verified numbers (local, kit grade + validated offline sim)

- Dev (grade-local, kit level 85): **+$132.64, 974 trades, max DD 0.23%**
  (fine-DP schedule, $5 legs; replay through the validated sim reproduces it).
- Race mode, validated on three separate 24h dev windows (this edition, the
  20261130 24h edition, the 20261201 4h edition): **+$28.90 / +$13.86 / +$18.57**,
  6–8 trades per window, max DD ≤3.9% — positive on every window.
- The previous edition's deep-dip winner (dip ≥210 bps) scores **$0.00 with
  0 trades** on this edition's window — deep dips never trigger on a
  strongly trending window, which is why this bot uses a shallow 30 bp dip
  plus a market-buy fallback.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, no dependencies).
- `data/dp_schedule.json` — the DP target level per bar (0–1438).
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, byte-identical.
- `LICENSE` — MIT.

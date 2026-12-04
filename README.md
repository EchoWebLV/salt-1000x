# SALT 1000x

Non-custodial isolated **10x–1000x** Pyth-oracle perpetuals + ORE-style Proof-of-Skin-in-the-Game `$SALT` mining on Solana.

- **Program ID:** `8AsvxCZQC7eeMKyNutA41HCqwNuRpGF2UzvuB6n2uPPd`
- **Oracle:** Pyth Solana Receiver (`PriceUpdateV2` zero-copy validation, SOL / BTC / ETH)
- **Tokenomics:** 0% premine · 3,000,000 `$SALT` hard cap · 1.0 `$SALT/min` emission · 1-in-250 Motherlode jackpot (`50%` burn / `40%` Motherlode / `10%` ops)
- **Liquidations keep 100% of mined `$SALT`**

## Quickstart

```bash
npm run test:rust
npm run build:program
npm --prefix apps/web install
npm run typecheck:web
npm run build:web
```

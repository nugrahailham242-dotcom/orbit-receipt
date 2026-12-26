# OrbitReceipt

**Pay several market stalls in one atomic Stellar transaction — and get a
receipt anyone can verify on-chain.**

A buyer composes a basket across stalls (rice from one, spices from another,
coffee from a third). OrbitReceipt settles every stall in a **single
multi-operation payment transaction** with the order code in the memo, then
decodes that transaction back from Horizon into a per-stall receipt. Stellar
transactions are atomic: either every stall is paid, or none is. No partial
settlements, no "I already paid" screenshots — the receipt is the ledger.

Built for **Stellar Hacks: Full Orbit** (Dec 2026). Runs on Stellar testnet;
no real funds.

## Evidence (live testnet transaction)

| | |
|---|---|
| Tx hash | `bf642ca3e68338b07881c45fae1d6493c73ffaf91b2169d575d97b61dff7fed6` |
| Ledger | 6445586 (2026-12-26) |
| Order code (memo) | `ORBIT-20261226-001` |
| Split | 12.5 + 3.25 + 7.75 = **23.5 XLM** across 3 stalls, one transaction |
| Explorer | https://stellar.expert/explorer/testnet/tx/bf642ca3e68338b07881c45fae1d6493c73ffaf91b2169d575d97b61dff7fed6 |

Verify it yourself — no OrbitReceipt server involved:

```bash
npm install
npm run receipt -- bf642ca3e68338b07881c45fae1d6493c73ffaf91b2169d575d97b61dff7fed6
```

## Run the demo

Requires Node.js ≥ 20. No API keys, no funds — Friendbot funds the demo
accounts on testnet.

```bash
npm install
npm run demo     # friendbot-funds buyer + 3 stalls, splits, prints tx hash + verified receipt
npm test         # 7 unit tests: amount parsing, basket validation, tx building, receipt decoding
npm run receipt -- <tx-hash> [--json]
```

Sample demo output:

```
Submitting ONE atomic split payment (order ORBIT-20261226-001)…
  tx hash  bf642ca3e68338b07881c45fae1d6493c73ffaf91b2169d575d97b61dff7fed6
  total    23.5000000 XLM across 3 stalls

OrbitReceipt — order ORBIT-20261226-001
  Warung Bu Sari (rice)        12.5000000 XLM  -> GDAXQJBR…
  Toko Berkah (spices)          3.2500000 XLM  -> GARNWRZJ…
  Kios Pak Dedi (coffee)        7.7500000 XLM  -> GCU6BUMQ…
  TOTAL                        23.5000000 XLM  (3 stalls, atomic)

Receipt verified: every stall paid exactly, in one atomic transaction. ✅
```

## How it works

- **`src/split.js`** — basket validation (valid keys, no duplicates, no
  zero/dust lines, ≤100 operations, ≤28-byte memo), exact BigInt stroop
  math (floats never touch money), multi-operation transaction building via
  `@stellar/stellar-sdk`, Friendbot funding, and submission with timeout
  recovery: the hash is known before submitting, so a Horizon timeout is
  resolved by looking the hash up and only ever resubmitting the *identical*
  envelope — it can never double-pay.
- **`src/receipt.js`** — pure decoder from Horizon transaction + operation
  records to a per-stall receipt, plus `verifyReceipt()` which cross-checks
  a decoded receipt against the expected basket and reports mismatches
  instead of throwing. Fetching is two plain Horizon REST GETs.
- **`src/demo.js`** — end-to-end testnet demo above.
- **`test/`** — `node --test` suite, including receipt decoding from a
  Horizon-shaped fixture.

## Why Stellar fits this

- **Atomic multi-operation transactions** are a native Stellar primitive —
  the split needs no escrow contract and no coordinator.
- **~5-second finality and sub-cent fees** make a 3-stall basket split
  practical at market-stall ticket sizes.
- **Memo order codes + public Horizon** turn every settlement into a receipt
  any stall can verify with just the hash — important where trust between
  buyer agents and small sellers is thin.

## Market fit

Traditional markets and warung clusters across Indonesia sell through many
small stalls; a single basket routinely spans several sellers. As ordering
moves to chat/agent interfaces, settlement is the hard part: partial payment
disputes, manual transfer proofs, reconciliation per stall. OrbitReceipt is
the settlement + receipt layer for that basket — one atomic payment, one
verifiable receipt, per-stall breakdown for bookkeeping.

## Honest limitations

- Testnet demo only; mainnet use needs real account funding, fee-bump /
  surge handling, and key management (never put a secret key in code).
- Native XLM only in this version; issued assets (e.g. a stablecoin) need
  trustlines per stall — a natural next step, deliberately out of scope.
- Stall names live off-chain (the basket); the ledger proves destination +
  amount + order code, which is exactly what a stall needs to reconcile.
- No refunds/escrow: atomicity prevents partial payment, it does not hold
  funds pending delivery.

## License

MIT

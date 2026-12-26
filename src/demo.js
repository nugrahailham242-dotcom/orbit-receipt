// OrbitReceipt demo — Stellar testnet, no real funds.
//
//   npm run demo
//
// 1. Creates a buyer + three market-stall accounts, funded by Friendbot.
// 2. Pays all three stalls in ONE atomic multi-operation transaction,
//    memo = order code.
// 3. Fetches the transaction back from Horizon by hash, decodes the
//    receipt, and verifies every stall was paid exactly.
// Prints the real testnet tx hash — paste it into `npm run receipt -- <hash>`
// or Stellar Expert (testnet) to verify independently.

import { Keypair } from "@stellar/stellar-sdk";
import { fundWithFriendbot, submitSplit } from "./split.js";
import { fetchReceipt, formatReceipt, verifyReceipt } from "./receipt.js";

const STALLS = [
  { stall: "Warung Bu Sari (rice)", amountXlm: "12.5000000" },
  { stall: "Toko Berkah (spices)", amountXlm: "3.2500000" },
  { stall: "Kios Pak Dedi (coffee)", amountXlm: "7.7500000" },
];

async function main() {
  const buyer = Keypair.random();
  const stalls = STALLS.map((s) => ({ ...s, keypair: Keypair.random() }));
  const orderCode = `ORBIT-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-001`;

  console.log("Funding demo accounts on Stellar testnet via Friendbot…");
  await fundWithFriendbot(buyer.publicKey());
  for (const s of stalls) await fundWithFriendbot(s.keypair.publicKey());
  console.log(`  buyer  ${buyer.publicKey()}`);
  for (const s of stalls) console.log(`  ${s.stall.padEnd(26)} ${s.keypair.publicKey()}`);

  const basket = stalls.map((s) => ({
    stall: s.stall,
    destination: s.keypair.publicKey(),
    amountXlm: s.amountXlm,
  }));

  console.log(`\nSubmitting ONE atomic split payment (order ${orderCode})…`);
  const sent = await submitSplit({ buyerSecret: buyer.secret(), basket, orderCode });
  console.log(`  tx hash  ${sent.hash}`);
  console.log(`  ledger   ${sent.ledger}`);
  console.log(`  total    ${sent.totalXlm} XLM across ${sent.lines.length} stalls`);
  console.log(`  verify   https://stellar.expert/explorer/testnet/tx/${sent.hash}`);

  console.log("\nDecoding receipt back from Horizon…");
  const receipt = await fetchReceipt(sent.hash);
  const stallNames = Object.fromEntries(basket.map((l) => [l.destination, l.stall]));
  console.log(formatReceipt(receipt, { stallNames }));

  const check = verifyReceipt(receipt, basket);
  if (!check.ok) {
    console.error("\nRECEIPT VERIFICATION FAILED:");
    for (const p of check.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log("\nReceipt verified: every stall paid exactly, in one atomic transaction. ✅");
  // Machine-readable line for scripts / evidence capture.
  console.log(JSON.stringify({ demo: "orbit-receipt", orderCode, hash: sent.hash, ledger: sent.ledger, totalXlm: sent.totalXlm }));
}

main().catch((err) => {
  console.error("demo failed:", err?.response?.data ?? err);
  process.exit(1);
});

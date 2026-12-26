import assert from "node:assert/strict";
import test from "node:test";
import { Account, Keypair, Networks } from "@stellar/stellar-sdk";
import {
  basketTotalStroops,
  buildSplitTransaction,
  formatStroops,
  parseXlmToStroops,
  validateBasket,
} from "../src/split.js";
import { decodeReceipt, verifyReceipt } from "../src/receipt.js";

const A = Keypair.random().publicKey();
const B = Keypair.random().publicKey();
const BUYER = Keypair.random().publicKey();

test("parseXlmToStroops is exact (no floats)", () => {
  assert.equal(parseXlmToStroops("1"), 10_000_000n);
  assert.equal(parseXlmToStroops("12.5"), 125_000_000n);
  assert.equal(parseXlmToStroops("0.0000001"), 1n);
  assert.equal(parseXlmToStroops(" 3.2500000 "), 32_500_000n);
  assert.equal(formatStroops(235_000_000n), "23.5000000");
  assert.equal(formatStroops(parseXlmToStroops("0.1") + parseXlmToStroops("0.2")), "0.3000000");
});

test("parseXlmToStroops rejects bad amounts", () => {
  for (const bad of ["", "-1", "1.00000001", "1e3", "abc", "1,5", ".5"]) {
    assert.throws(() => parseXlmToStroops(bad), RangeError, bad);
  }
  assert.throws(() => parseXlmToStroops(1.5), TypeError);
});

test("validateBasket normalizes and totals", () => {
  const lines = validateBasket(
    [
      { stall: "Sari", destination: A, amountXlm: "12.5" },
      { stall: "Dedi", destination: B, amountXlm: "7.75" },
    ],
    { orderCode: "ORBIT-001" },
  );
  assert.equal(lines[0].amountXlm, "12.5000000");
  assert.equal(basketTotalStroops(lines), 202_500_000n);
});

test("validateBasket rejects empty, duplicate, zero, bad key, long memo", () => {
  assert.throws(() => validateBasket([]), /at least one/);
  assert.throws(
    () =>
      validateBasket([
        { stall: "x", destination: A, amountXlm: "1" },
        { stall: "y", destination: A, amountXlm: "2" },
      ]),
    /duplicates/,
  );
  assert.throws(() => validateBasket([{ stall: "x", destination: A, amountXlm: "0" }]), /greater than zero/);
  assert.throws(() => validateBasket([{ stall: "x", destination: "GNOTAKEY", amountXlm: "1" }]), /valid Stellar/);
  assert.throws(
    () => validateBasket([{ stall: "x", destination: A, amountXlm: "1" }], { orderCode: "x".repeat(29) }),
    /memo limit/,
  );
});

test("buildSplitTransaction makes one atomic multi-op tx with memo", () => {
  const account = new Account(BUYER, "12345");
  const { transaction, totalStroops } = buildSplitTransaction({
    sourceAccount: account,
    basket: [
      { stall: "Sari", destination: A, amountXlm: "12.5" },
      { stall: "Dedi", destination: B, amountXlm: "7.75" },
    ],
    orderCode: "ORBIT-001",
    networkPassphrase: Networks.TESTNET,
  });
  assert.equal(transaction.operations.length, 2);
  assert.equal(transaction.memo.type, "text");
  assert.equal(transaction.memo.value.toString(), "ORBIT-001");
  assert.equal(transaction.operations[0].destination, A);
  assert.equal(transaction.operations[1].amount, "7.7500000");
  assert.equal(totalStroops, 202_500_000n);
});

// Fixture shaped like real Horizon records (field names per Horizon API).
const fixtureTx = {
  hash: "a".repeat(64),
  ledger: 123456,
  created_at: "2026-12-26T02:00:00Z",
  successful: true,
  source_account: BUYER,
  memo_type: "text",
  memo: "ORBIT-001",
  operation_count: 2,
  fee_charged: "200",
};
const fixtureOps = [
  { id: "1", type: "payment", from: BUYER, to: A, asset_type: "native", amount: "12.5000000" },
  { id: "2", type: "payment", from: BUYER, to: B, asset_type: "native", amount: "7.7500000" },
];

test("decodeReceipt rebuilds the receipt from Horizon records", () => {
  const receipt = decodeReceipt(fixtureTx, fixtureOps);
  assert.equal(receipt.orderCode, "ORBIT-001");
  assert.equal(receipt.paymentCount, 2);
  assert.equal(receipt.totalXlm, "20.2500000");
  assert.equal(receipt.lines[1].to, B);
});

test("verifyReceipt passes exact basket, flags short payment", () => {
  const receipt = decodeReceipt(fixtureTx, fixtureOps);
  const basket = [
    { stall: "Sari", destination: A, amountXlm: "12.5000000" },
    { stall: "Dedi", destination: B, amountXlm: "7.7500000" },
  ];
  assert.deepEqual(verifyReceipt(receipt, basket), { ok: true, problems: [] });

  const short = verifyReceipt(receipt, [{ ...basket[0], amountXlm: "13.0000000" }, basket[1]]);
  assert.equal(short.ok, false);
  assert.match(short.problems[0], /Sari expected/);
});

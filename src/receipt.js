// OrbitReceipt — verifiable receipt decoder.
//
// Given only a transaction hash, fetch the transaction and its operations
// from Horizon and rebuild the per-stall receipt. Nothing here trusts the
// buyer: the memo order code, every destination and every amount come from
// the ledger record itself, so a stall (or a judge) can check "was I paid,
// for which order, exactly how much?" without any OrbitReceipt server.

import { formatStroops, parseXlmToStroops, TESTNET_HORIZON } from "./split.js";

/**
 * Pure decoder: Horizon tx record + operation records -> receipt object.
 * Kept pure (no network) so it is unit-tested against a fixture and so the
 * same code verifies a live hash and an archived record.
 */
export function decodeReceipt(tx, operations) {
  if (!tx || typeof tx !== "object") throw new TypeError("tx record is required");
  if (!Array.isArray(operations)) throw new TypeError("operations must be an array");

  const payments = operations.filter((op) => op.type === "payment");
  const lines = payments.map((op) => {
    if (op.asset_type !== "native") {
      throw new RangeError(`unsupported asset in operation ${op.id ?? "?"}: ${op.asset_type}`);
    }
    const stroops = parseXlmToStroops(op.amount);
    return {
      from: op.from,
      to: op.to,
      amountXlm: formatStroops(stroops),
      stroops: stroops.toString(),
    };
  });
  const totalStroops = lines.reduce((sum, line) => sum + BigInt(line.stroops), 0n);

  return {
    hash: tx.hash,
    ledger: tx.ledger,
    createdAt: tx.created_at,
    successful: tx.successful === true,
    sourceAccount: tx.source_account,
    orderCode: tx.memo_type === "text" ? (tx.memo ?? null) : null,
    operationCount: tx.operation_count,
    paymentCount: lines.length,
    feeChargedStroops: tx.fee_charged ?? null,
    lines,
    totalXlm: formatStroops(totalStroops),
    totalStroops: totalStroops.toString(),
  };
}

/**
 * Cross-check a decoded receipt against the basket that was supposed to be
 * paid. Returns { ok, problems[] } — never throws on a mismatch, because a
 * mismatch is exactly the information a stall needs.
 */
export function verifyReceipt(receipt, expectedLines) {
  const problems = [];
  if (!receipt.successful) problems.push("transaction is not marked successful on Horizon");
  const byDestination = new Map(receipt.lines.map((l) => [l.to, l]));
  for (const expected of expectedLines) {
    const paid = byDestination.get(expected.destination);
    if (!paid) {
      problems.push(`${expected.stall} (${expected.destination}) was not paid`);
    } else if (parseXlmToStroops(paid.amountXlm) !== parseXlmToStroops(expected.amountXlm)) {
      problems.push(
        `${expected.stall} expected ${expected.amountXlm} XLM but receipt shows ${paid.amountXlm} XLM`,
      );
    }
  }
  if (receipt.lines.length !== expectedLines.length) {
    problems.push(
      `receipt has ${receipt.lines.length} payment(s), basket has ${expectedLines.length} stall(s)`,
    );
  }
  return { ok: problems.length === 0, problems };
}

/** Fetch + decode a receipt by hash from Horizon (testnet by default). */
export async function fetchReceipt(hash, { horizonUrl = TESTNET_HORIZON } = {}) {
  if (!/^[0-9a-fA-F]{64}$/.test(hash ?? "")) {
    throw new RangeError("hash must be a 64-character hex transaction hash");
  }
  // Plain fetch against the Horizon REST API (reads are idempotent, so
  // retry transient network errors; connection:close avoids stale
  // keep-alive sockets). Anyone can do the same two GETs.
  const base = horizonUrl.replace(/\/$/, "");
  let lastError;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      const txRes = await fetch(`${base}/transactions/${hash}`, { headers: { connection: "close" } });
      if (txRes.status === 404) throw new Error(`transaction ${hash} not found on Horizon`);
      if (!txRes.ok) throw new Error(`Horizon tx lookup failed: HTTP ${txRes.status}`);
      const tx = await txRes.json();
      const opsRes = await fetch(`${base}/transactions/${hash}/operations?limit=100`, { headers: { connection: "close" } });
      if (!opsRes.ok) throw new Error(`Horizon operations lookup failed: HTTP ${opsRes.status}`);
      const opsPage = await opsRes.json();
      return decodeReceipt(tx, opsPage._embedded.records);
    } catch (err) {
      lastError = err;
      if (/not found/.test(err.message)) throw err;
      await new Promise((r) => setTimeout(r, 1000 * attempt + Math.random() * 500));
    }
  }
  throw lastError;
}

export function formatReceipt(receipt, { stallNames = {} } = {}) {
  const rows = receipt.lines.map((line, i) => {
    const name = stallNames[line.to] ?? `stall ${i + 1}`;
    return `  ${name.padEnd(24)} ${line.amountXlm.padStart(14)} XLM  -> ${line.to}`;
  });
  return [
    `OrbitReceipt — order ${receipt.orderCode ?? "(no memo)"}`,
    `  tx        ${receipt.hash}`,
    `  ledger    ${receipt.ledger}  ${receipt.createdAt ?? ""}  successful=${receipt.successful}`,
    `  buyer     ${receipt.sourceAccount}`,
    ...rows,
    `  ${"TOTAL".padEnd(24)} ${receipt.totalXlm.padStart(14)} XLM  (${receipt.paymentCount} stalls, atomic)`,
  ].join("\n");
}

// CLI: node src/receipt.js <tx-hash> [--json]
if (import.meta.url === `file://${process.argv[1]}`) {
  const hash = process.argv[2];
  if (!hash) {
    console.error("usage: npm run receipt -- <tx-hash> [--json]");
    process.exit(2);
  }
  const receipt = await fetchReceipt(hash);
  if (process.argv.includes("--json")) console.log(JSON.stringify(receipt, null, 2));
  else console.log(formatReceipt(receipt));
}

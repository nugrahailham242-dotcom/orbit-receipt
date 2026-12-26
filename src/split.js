// OrbitReceipt — atomic multi-stall split payment on Stellar.
//
// One buyer, several market stalls, ONE transaction. Stellar transactions are
// atomic: either every payment operation succeeds or none of them do, so a
// stall can never be paid while another is left unpaid for the same basket.
// The order code rides in the transaction memo, which is what makes the
// receipt (src/receipt.js) verifiable by anyone from Horizon alone.

import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

export const TESTNET_HORIZON = "https://horizon-testnet.stellar.org";
export const FRIENDBOT = "https://friendbot.stellar.org";

// Stellar amounts are integers of stroops (1 XLM = 10^7 stroops). All money
// math here is done in BigInt stroops; floats never touch an amount.
export const STROOPS_PER_XLM = 10_000_000n;
const MAX_MEMO_BYTES = 28; // Stellar text-memo limit

/** Parse a decimal XLM string ("12", "12.5", "0.0000001") into stroops. */
export function parseXlmToStroops(value) {
  if (typeof value !== "string") {
    throw new TypeError(`amount must be a string, got ${typeof value}`);
  }
  const text = value.trim();
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
  if (!match) {
    throw new RangeError(
      `invalid XLM amount "${value}": use a non-negative decimal with at most 7 places`,
    );
  }
  const whole = BigInt(match[1]) * STROOPS_PER_XLM;
  const frac = BigInt((match[2] ?? "").padEnd(7, "0") || "0");
  return whole + frac;
}

/** Format stroops back to the canonical 7-decimal XLM string Horizon uses. */
export function formatStroops(stroops) {
  const value = BigInt(stroops);
  if (value < 0n) throw new RangeError("stroops must be non-negative");
  const whole = value / STROOPS_PER_XLM;
  const frac = (value % STROOPS_PER_XLM).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

/**
 * Validate a basket: [{ stall: "Warung Bu Sari", destination: "G...", amountXlm: "2.5" }]
 * Returns a normalized copy with stroops attached. Throws on anything a
 * judge (or a real buyer) could get wrong: bad keys, duplicates, zero or
 * dust amounts, empty baskets, oversized memos.
 */
export function validateBasket(basket, { orderCode } = {}) {
  if (!Array.isArray(basket) || basket.length === 0) {
    throw new RangeError("basket must contain at least one stall");
  }
  if (basket.length > 100) {
    // Stellar caps a transaction at 100 operations.
    throw new RangeError("basket exceeds Stellar's 100-operation limit");
  }
  if (orderCode !== undefined) validateOrderCode(orderCode);

  const seen = new Set();
  return basket.map((line, i) => {
    const where = `basket[${i}]`;
    if (!line || typeof line !== "object") throw new TypeError(`${where} must be an object`);
    const stall = String(line.stall ?? "").trim();
    if (!stall) throw new RangeError(`${where}.stall is required`);
    if (!StrKey.isValidEd25519PublicKey(line.destination ?? "")) {
      throw new RangeError(`${where}.destination is not a valid Stellar public key`);
    }
    if (seen.has(line.destination)) {
      throw new RangeError(`${where}.destination duplicates an earlier stall; merge the lines`);
    }
    seen.add(line.destination);
    const stroops = parseXlmToStroops(line.amountXlm);
    if (stroops <= 0n) throw new RangeError(`${where}.amountXlm must be greater than zero`);
    return { stall, destination: line.destination, amountXlm: formatStroops(stroops), stroops };
  });
}

export function validateOrderCode(orderCode) {
  if (typeof orderCode !== "string" || !orderCode.trim()) {
    throw new RangeError("orderCode is required");
  }
  if (new TextEncoder().encode(orderCode).length > MAX_MEMO_BYTES) {
    throw new RangeError(`orderCode exceeds the ${MAX_MEMO_BYTES}-byte Stellar memo limit`);
  }
  return orderCode;
}

export function basketTotalStroops(lines) {
  return lines.reduce((sum, line) => sum + BigInt(line.stroops), 0n);
}

/**
 * Build (but do not sign/submit) the multi-operation split transaction.
 * Separated from submission so tests and judges can inspect the exact
 * envelope before anything touches the network.
 */
export function buildSplitTransaction({ sourceAccount, basket, orderCode, networkPassphrase = Networks.TESTNET, fee = BASE_FEE }) {
  const lines = validateBasket(basket, { orderCode });
  const builder = new TransactionBuilder(sourceAccount, {
    fee: String(BigInt(fee) * BigInt(lines.length)), // fee is per operation
    networkPassphrase,
  }).addMemo(Memo.text(orderCode));
  for (const line of lines) {
    builder.addOperation(
      Operation.payment({
        destination: line.destination,
        asset: Asset.native(),
        amount: line.amountXlm,
      }),
    );
  }
  return { transaction: builder.setTimeout(180).build(), lines, totalStroops: basketTotalStroops(lines) };
}

/** Fund a testnet account via Friendbot. Testnet only — never mainnet. */
export async function fundWithFriendbot(publicKey, { fetchImpl = fetch } = {}) {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new RangeError("publicKey is not a valid Stellar public key");
  }
  const res = await fetchImpl(`${FRIENDBOT}?addr=${encodeURIComponent(publicKey)}`, {
    headers: { connection: "close" },
  });
  if (!res.ok) throw new Error(`friendbot failed for ${publicKey}: HTTP ${res.status}`);
  return res.json();
}

/**
 * Submit with timeout recovery. A Horizon timeout does NOT mean the
 * transaction failed — it may still land. The hash is known before
 * submission (it is a hash of the signed envelope), so on a network error
 * we poll Horizon for that exact hash, and only resubmit the *identical*
 * envelope (same sequence number, so it can never double-pay) if it is
 * not there yet.
 */
export async function submitWithRecovery(server, transaction, { attempts = 4, pollMs = 3000 } = {}) {
  const hash = transaction.hash().toString("hex");
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await server.submitTransaction(transaction);
    } catch (err) {
      lastError = err;
      const status = err?.response?.status;
      if (status && status !== 504) throw err; // a real rejection: surface it
      // Timeout / 504: check whether it landed anyway.
      for (let poll = 0; poll < 3; poll++) {
        await new Promise((r) => setTimeout(r, pollMs));
        try {
          const landed = await server.transactions().transaction(hash).call();
          if (landed.successful) return landed;
          throw new Error(`transaction ${hash} landed but was not successful`);
        } catch (lookupErr) {
          if (lookupErr?.response?.status !== 404) {
            if (/landed but/.test(lookupErr.message)) throw lookupErr;
            // transient lookup error: keep polling
          }
        }
      }
      // Not on Horizon yet: loop resubmits the identical envelope.
    }
  }
  throw lastError ?? new Error(`submission of ${hash} did not confirm`);
}

/**
 * Sign and submit a split payment. Returns the Horizon result plus the
 * normalized lines and total, ready to hand to the receipt decoder.
 */
export async function submitSplit({ buyerSecret, basket, orderCode, horizonUrl = TESTNET_HORIZON }) {
  const buyer = Keypair.fromSecret(buyerSecret);
  const server = new Horizon.Server(horizonUrl);
  const sourceAccount = await server.loadAccount(buyer.publicKey());
  const { transaction, lines, totalStroops } = buildSplitTransaction({
    sourceAccount,
    basket,
    orderCode,
  });
  transaction.sign(buyer);
  const result = await submitWithRecovery(server, transaction);
  return {
    hash: result.hash,
    ledger: result.ledger,
    buyer: buyer.publicKey(),
    orderCode,
    lines: lines.map(({ stall, destination, amountXlm }) => ({ stall, destination, amountXlm })),
    totalXlm: formatStroops(totalStroops),
  };
}

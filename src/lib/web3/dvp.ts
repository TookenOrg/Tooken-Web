import {
  formatUnits,
  type Hex,
  isAddress,
  keccak256,
  toBytes,
  zeroAddress,
} from "viem";
import type {
  IssuanceOrderPaymentQuote,
  SubmitIssuanceOrderAuthorizationRequest,
} from "@/lib/api/types";
import { LOCALE } from "@/lib/format";

export const TOOKEN_DVP_ESCROW_ABI = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "quote",
        type: "tuple",
        components: [
          { name: "orderKey", type: "bytes32" },
          { name: "payer", type: "address" },
          { name: "securityToken", type: "address" },
          { name: "paymentToken", type: "address" },
          { name: "payoutWallet", type: "address" },
          { name: "sharesAmount", type: "uint256" },
          { name: "grossAmount", type: "uint128" },
          { name: "feeAmount", type: "uint128" },
          { name: "depositDeadline", type: "uint48" },
        ],
      },
      { name: "quoteSig", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "emergencyReclaim",
    stateMutability: "nonpayable",
    inputs: [{ name: "orderKey", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "getDeposit",
    stateMutability: "view",
    inputs: [{ name: "orderKey", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "payer", type: "address" },
          { name: "securityToken", type: "address" },
          { name: "paymentToken", type: "address" },
          { name: "payoutWallet", type: "address" },
          { name: "sharesAmount", type: "uint256" },
          { name: "grossAmount", type: "uint128" },
          { name: "feeAmount", type: "uint128" },
          { name: "depositedAt", type: "uint48" },
          { name: "status", type: "uint8" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "EMERGENCY_UNLOCK_DELAY",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint48" }],
  },
] as const;

export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export const ESCROW_DEPOSIT_STATUS = {
  NONE: 0,
  DEPOSITED: 1,
  SETTLED: 2,
  REFUNDED: 3,
} as const;

/** Default unlock delay on TookenDvPEscrow (72 hours in seconds). */
export const EMERGENCY_RECLAIM_DELAY_SECONDS = 72 * 3600;

/** Minimum remaining reservation window required to sign a gasless authorization. */
export const MIN_SIGNING_WINDOW_SECONDS = 15;

const ESCROW_ADDRESS_STORAGE_KEY = "tooken:dvp-escrow-address";

/** Parses an exact integer base-unit string into a BigInt without floating-point conversion. */
export function parseBaseUnits(raw: string | bigint): bigint {
  if (typeof raw === "bigint") return raw;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid unsigned integer base units: ${raw}`);
  }
  return BigInt(trimmed);
}

/**
 * Formats base units using viem's exact `formatUnits` without coercing through
 * `Number` or `parseFloat`, adding thousands separators on the integer part.
 */
export function formatTokenUnits(
  rawBaseUnits: string | bigint,
  decimals: number,
  options: { minFractionDigits?: number; maxFractionDigits?: number } = {},
): string {
  const exact = formatUnits(parseBaseUnits(rawBaseUnits), decimals);
  const [wholeRaw, fracRaw = ""] = exact.split(".");
  const groupedWhole = BigInt(wholeRaw).toLocaleString(LOCALE);
  const maxFrac = options.maxFractionDigits ?? decimals;
  const minFrac = Math.min(options.minFractionDigits ?? 2, maxFrac);
  const trimmedFrac = fracRaw.slice(0, maxFrac).replace(/0+$/, "");
  const paddedFrac = trimmedFrac.padEnd(minFrac, "0");
  return paddedFrac.length > 0 ? `${groupedWhole}.${paddedFrac}` : groupedWhole;
}

/** Validates a 0x-prefixed 20-byte EVM address (checksummed or lowercase) and rejects 0x0. */
export function isValidNonZeroEvmAddress(
  value: string | null | undefined,
): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!isAddress(trimmed, { strict: false })) return false;
  return trimmed.toLowerCase() !== zeroAddress;
}

/** Computes `keccak256(bytes(orderRef))` matching `TookenDvPEscrow` order keys. */
export function computeOrderKey(orderRef: string): Hex {
  return keccak256(toBytes(orderRef));
}

/**
 * Builds the exact EIP-712 / EIP-3009 `ReceiveWithAuthorization` signing payload
 * targeting the stablecoin's own EIP-712 domain (never the escrow contract domain)
 * and preserving `authorization.nonce` (`quote.orderKey`) verbatim.
 */
export function buildEip3009TypedData(quoteData: IssuanceOrderPaymentQuote) {
  return {
    account: quoteData.authorization.from as Hex,
    domain: {
      name: quoteData.paymentToken.name,
      version: quoteData.paymentToken.version,
      chainId: BigInt(quoteData.chainId),
      verifyingContract: quoteData.paymentToken.address as Hex,
    },
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: "ReceiveWithAuthorization" as const,
    message: {
      from: quoteData.authorization.from as Hex,
      to: quoteData.authorization.to as Hex,
      value: parseBaseUnits(quoteData.authorization.value),
      validAfter: BigInt(quoteData.authorization.validAfter),
      validBefore: BigInt(quoteData.authorization.validBefore),
      nonce: quoteData.authorization.nonce as Hex,
    },
  };
}

/** Builds the strict JSON body expected by `POST .../submit-authorization`. */
export function buildSubmitAuthorizationPayload(
  quoteData: IssuanceOrderPaymentQuote,
  signature: Hex,
): SubmitIssuanceOrderAuthorizationRequest {
  return {
    validAfter: quoteData.authorization.validAfter,
    validBefore: quoteData.authorization.validBefore,
    nonce: quoteData.authorization.nonce,
    signature,
  };
}

/**
 * Builds the arguments for `TookenDvPEscrow.deposit(quote, quoteSig)`.
 * `grossAmount` and `feeAmount` are `uint128` (`bigint` in viem) while
 * `depositDeadline` is `uint48` (`number` in viem).
 */
export function buildDirectDepositArgs(quoteData: IssuanceOrderPaymentQuote) {
  return [
    {
      orderKey: quoteData.quote.orderKey as Hex,
      payer: quoteData.quote.payer as Hex,
      securityToken: quoteData.quote.securityToken as Hex,
      paymentToken: quoteData.quote.paymentToken as Hex,
      payoutWallet: quoteData.quote.payoutWallet as Hex,
      sharesAmount: parseBaseUnits(quoteData.quote.sharesAmount),
      grossAmount: parseBaseUnits(quoteData.quote.grossAmount),
      feeAmount: parseBaseUnits(quoteData.quote.feeAmount),
      depositDeadline: quoteData.quote.depositDeadline,
    },
    quoteData.quoteSignature as Hex,
  ] as const;
}

export function stablecoinSymbolForCurrency(
  currencyCode: string | null | undefined,
): string | null {
  const code = currencyCode?.trim().toUpperCase();
  if (code === "EUR") return "EURC";
  if (code === "USD") return "USDC";
  return null;
}

export function rememberEscrowAddress(
  escrowAddress: string | null | undefined,
): void {
  if (!escrowAddress || !isValidNonZeroEvmAddress(escrowAddress)) return;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      ESCROW_ADDRESS_STORAGE_KEY,
      escrowAddress.trim(),
    );
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function resolveEscrowAddress(): Hex | null {
  const envAddr = process.env.NEXT_PUBLIC_DVP_ESCROW_ADDRESS?.trim();
  if (envAddr && isValidNonZeroEvmAddress(envAddr)) {
    return envAddr as Hex;
  }
  if (typeof window === "undefined") return null;
  try {
    const cached = window.localStorage
      .getItem(ESCROW_ADDRESS_STORAGE_KEY)
      ?.trim();
    return cached && isValidNonZeroEvmAddress(cached) ? (cached as Hex) : null;
  } catch {
    return null;
  }
}

export type EmergencyReclaimEvaluation = {
  status: number;
  isDeposited: boolean;
  unlockAtSeconds: number;
  secondsRemaining: number;
  canReclaimNow: boolean;
};

export function evaluateEmergencyReclaim(params: {
  depositStatus: number;
  depositedAt: number | bigint;
  unlockDelaySeconds?: number | bigint;
  nowSeconds?: number;
}): EmergencyReclaimEvaluation {
  const depositedAtSec = Number(params.depositedAt);
  const delaySec = Number(
    params.unlockDelaySeconds ?? EMERGENCY_RECLAIM_DELAY_SECONDS,
  );
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const isDeposited =
    params.depositStatus === ESCROW_DEPOSIT_STATUS.DEPOSITED &&
    depositedAtSec > 0;
  const unlockAtSeconds = isDeposited ? depositedAtSec + delaySec : 0;
  const secondsRemaining = isDeposited
    ? Math.max(0, unlockAtSeconds - nowSec)
    : 0;
  return {
    status: params.depositStatus,
    isDeposited,
    unlockAtSeconds,
    secondsRemaining,
    canReclaimNow: isDeposited && nowSec >= unlockAtSeconds,
  };
}

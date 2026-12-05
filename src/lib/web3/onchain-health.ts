import {
  type Address,
  BaseError,
  type Chain,
  createPublicClient,
  formatEther,
  type Hex,
  http,
  type PublicClient,
  parseEther,
  zeroAddress,
} from "viem";
import { base, baseSepolia, hardhat } from "viem/chains";
import type {
  ContractDetails,
  IssuanceOrder,
  PlatformContracts,
  PlatformToken,
  RealEstate,
} from "@/lib/api/types";
import { LOCALE } from "@/lib/format";
import { COUNTRIES, KYC_CLAIM_TOPIC } from "@/lib/reference";
import {
  CLAIM_TOPICS_REGISTRY_READ_ABI,
  EIP3009_STABLECOIN_READ_ABI,
  ESCROW_READ_ABI,
  IDENTITY_REGISTRY_READ_ABI,
  TREX_TOKEN_READ_ABI,
  TRUSTED_ISSUERS_REGISTRY_READ_ABI,
} from "./abis";
import {
  computeOrderKey,
  EMERGENCY_RECLAIM_DELAY_SECONDS,
  ESCROW_DEPOSIT_STATUS,
  formatTokenUnits,
  isValidNonZeroEvmAddress,
} from "./dvp";
import { getChainLabel, getConfiguredChainId } from "./explorer";

export type HealthStatus = "ok" | "warning" | "error" | "info";

export type RpcField<T> = { ok: true; value: T } | { ok: false; error: string };

export type HealthCheckRow = {
  id: string;
  label: string;
  value: string;
  address?: string | null;
  expected?: string;
  status: HealthStatus;
  message?: string;
};

export const OPERATOR_ETH_OK_MIN = parseEther("0.01");
export const OPERATOR_ETH_WARN_MIN = parseEther("0.002");
export const BLOCK_STALE_SECONDS = 60;
export const EXPECTED_STABLECOIN_DECIMALS = 6;
export const EXPECTED_KYC_CLAIM_TOPIC = BigInt(KYC_CLAIM_TOPIC);

export const CONTRACT_ROLE_NAMES = {
  CLAIM_ISSUER: "CLAIM_ISSUER",
  DVP_ESCROW: "DVP_ESCROW",
  IDENTITY_FACTORY: "IDENTITY_FACTORY",
  SHARED_IRS: "SHARED_IRS",
  STABLECOIN_EURC: "STABLECOIN_EURC",
  STABLECOIN_USDC: "STABLECOIN_USDC",
  TOOKEN_TREASURY: "TOOKEN_TREASURY",
  TRANSFER_RESTRICTION_MODULE: "TRANSFER_RESTRICTION_MODULE",
  TREX_FACTORY: "TREX_FACTORY",
} as const;

export function okField<T>(value: T): RpcField<T> {
  return { ok: true, value };
}

export function errField<T = never>(error: unknown): RpcField<T> {
  return { ok: false, error: shortRpcError(error) };
}

function readFieldNumber(
  fields: readonly RpcField<unknown>[],
  index: number,
  fallback: number,
): number {
  if (index < 0) return fallback;
  const field = fields[index];
  return field?.ok ? Number(field.value) : fallback;
}

function readFieldString(
  fields: readonly RpcField<unknown>[],
  index: number,
  fallback: string,
): string {
  if (index < 0) return fallback;
  const field = fields[index];
  return field?.ok ? String(field.value) : fallback;
}

export function shortRpcError(error: unknown): string {
  if (typeof error === "string") {
    return error.trim() || "RPC read failed.";
  }
  if (error instanceof BaseError) {
    const concise = (error.shortMessage || error.details || error.message)
      .split("\n")[0]
      ?.trim();
    if (concise) {
      return concise.length > 160 ? `${concise.slice(0, 157)}...` : concise;
    }
  }
  if (error instanceof Error) {
    const firstLine = error.message.split("\n")[0]?.trim();
    if (firstLine) {
      return firstLine.length > 160
        ? `${firstLine.slice(0, 157)}...`
        : firstLine;
    }
  }
  return "RPC read failed.";
}

export function fromMulticallItem<T>(
  item:
    | { status: "success"; result: T }
    | { status: "failure"; error: unknown }
    | undefined,
): RpcField<T> {
  if (!item) return { ok: false, error: "Missing multicall result." };
  if (item.status === "success") return { ok: true, value: item.result };
  return { ok: false, error: shortRpcError(item.error) };
}

export function fromSettledResult<T>(
  item: PromiseSettledResult<T>,
): RpcField<T> {
  if (item.status === "fulfilled") return { ok: true, value: item.value };
  return { ok: false, error: shortRpcError(item.reason) };
}

export function sameAddress(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  return left.length > 0 && left === right;
}

export function isZeroEvmAddress(value: string | null | undefined): boolean {
  if (!value) return true;
  return value.trim().toLowerCase() === zeroAddress;
}

export function hasContractBytecode(
  bytecode: string | null | undefined,
): boolean {
  if (!bytecode) return false;
  const trimmed = bytecode.trim().toLowerCase();
  return (
    trimmed.startsWith("0x") && trimmed.length > 2 && !/^0x0+$/.test(trimmed)
  );
}

/** Looks up a singleton contract address by its role name (never by array index). */
export function findPlatformContract(
  contracts: readonly ContractDetails[] | null | undefined,
  roleName: string,
): string | null {
  if (!contracts?.length) return null;
  const target = roleName.trim().toUpperCase();
  const match = contracts.find(
    (item) => item.name?.trim().toUpperCase() === target,
  );
  const addr = match?.address?.trim();
  return addr ? addr : null;
}

/** Formats ETH wei using exact string conversion without floating-point coercion. */
export function formatEthBalance(wei: bigint, maxFractionDigits = 6): string {
  const exact = formatEther(wei);
  const [wholeRaw, fracRaw = ""] = exact.split(".");
  const groupedWhole = BigInt(wholeRaw).toLocaleString(LOCALE);
  const trimmedFrac = fracRaw.slice(0, maxFractionDigits).replace(/0+$/, "");
  return trimmedFrac.length > 0
    ? `${groupedWhole}.${trimmedFrac} ETH`
    : `${groupedWhole} ETH`;
}

export function formatInvestorCountry(numericCode: number): string {
  if (numericCode === 0) return "0 (Unset)";
  const match = COUNTRIES.find((c) => c.numeric === numericCode);
  return match
    ? `${numericCode} (${match.name} — ${match.code})`
    : String(numericCode);
}

export function depositStatusLabel(status: number): string {
  switch (status) {
    case ESCROW_DEPOSIT_STATUS.NONE:
      return "NONE";
    case ESCROW_DEPOSIT_STATUS.DEPOSITED:
      return "DEPOSITED";
    case ESCROW_DEPOSIT_STATUS.SETTLED:
      return "SETTLED";
    case ESCROW_DEPOSIT_STATUS.REFUNDED:
      return "REFUNDED";
    default:
      return `UNKNOWN (${status})`;
  }
}

export function summarizeSectionStatus(
  rows: readonly HealthCheckRow[],
): HealthStatus {
  if (rows.some((r) => r.status === "error")) return "error";
  if (rows.some((r) => r.status === "warning")) return "warning";
  if (rows.some((r) => r.status === "ok")) return "ok";
  return "info";
}

export function summarizeStatusCounts(rows: readonly HealthCheckRow[]): {
  ok: number;
  warning: number;
  error: number;
  info: number;
  overall: HealthStatus;
} {
  let ok = 0;
  let warning = 0;
  let error = 0;
  let info = 0;
  for (const row of rows) {
    if (row.status === "ok") ok += 1;
    else if (row.status === "warning") warning += 1;
    else if (row.status === "error") error += 1;
    else info += 1;
  }
  const overall: HealthStatus =
    error > 0 ? "error" : warning > 0 ? "warning" : ok > 0 ? "ok" : "info";
  return { ok, warning, error, info, overall };
}

function failedRow(
  id: string,
  label: string,
  error: string,
  expected?: string,
): HealthCheckRow {
  return {
    id,
    label,
    value: "Read failed",
    expected,
    status: "error",
    message: error,
  };
}

// =============================================================================
// Pure evaluation functions (no RPC or network side effects)
// =============================================================================

export type NetworkHealthInput = {
  rpcChainId: RpcField<number>;
  configuredChainId?: number;
  backendChainId: number;
  latestBlock: RpcField<{ number: bigint; timestamp: bigint }>;
  nowSeconds?: number;
};

export function evaluateNetworkHealth(
  input: NetworkHealthInput,
): HealthCheckRow[] {
  const rows: HealthCheckRow[] = [];
  const expectedChainText =
    input.configuredChainId !== undefined
      ? `${getChainLabel(input.configuredChainId)} (${input.configuredChainId})`
      : `${getChainLabel(input.backendChainId)} (${input.backendChainId})`;

  if (!input.rpcChainId.ok) {
    rows.push(
      failedRow(
        "network-chain-id",
        "RPC chain ID",
        input.rpcChainId.error,
        expectedChainText,
      ),
    );
  } else {
    const rpcId = input.rpcChainId.value;
    const rpcLabel = `${getChainLabel(rpcId)} (${rpcId})`;
    const mismatchConfigured =
      input.configuredChainId !== undefined &&
      rpcId !== input.configuredChainId;
    const mismatchBackend = rpcId !== input.backendChainId;
    const mismatchConfigVsBackend =
      input.configuredChainId !== undefined &&
      input.configuredChainId !== input.backendChainId;

    if (mismatchConfigured) {
      rows.push({
        id: "network-chain-id",
        label: "RPC chain ID",
        value: rpcLabel,
        expected: expectedChainText,
        status: "error",
        message: `RPC chain (${rpcId}) does not match configured CHAIN_ID (${input.configuredChainId}).`,
      });
    } else if (mismatchBackend || mismatchConfigVsBackend) {
      rows.push({
        id: "network-chain-id",
        label: "RPC chain ID",
        value: rpcLabel,
        expected: `${getChainLabel(input.backendChainId)} (${input.backendChainId})`,
        status: "error",
        message: `RPC chain (${rpcId}) does not match backend chainId (${input.backendChainId}).`,
      });
    } else {
      rows.push({
        id: "network-chain-id",
        label: "RPC chain ID",
        value: rpcLabel,
        expected: expectedChainText,
        status: "ok",
        message:
          input.configuredChainId === undefined
            ? "Matches backend chainId (frontend CHAIN_ID is unset)."
            : undefined,
      });
    }
  }

  if (!input.latestBlock.ok) {
    rows.push(
      failedRow(
        "network-latest-block",
        "Latest block",
        input.latestBlock.error,
        `Age <= ${BLOCK_STALE_SECONDS}s`,
      ),
    );
  } else {
    const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    const blockTs = Number(input.latestBlock.value.timestamp);
    const ageSec = Math.max(0, nowSec - blockTs);
    const blockNum = input.latestBlock.value.number.toLocaleString(LOCALE);
    rows.push({
      id: "network-latest-block",
      label: "Latest block",
      value: `#${blockNum} (${ageSec}s ago)`,
      expected: `Age <= ${BLOCK_STALE_SECONDS}s`,
      status: ageSec > BLOCK_STALE_SECONDS ? "warning" : "ok",
      message:
        ageSec > BLOCK_STALE_SECONDS
          ? `Latest block is ${ageSec}s old (> ${BLOCK_STALE_SECONDS}s).`
          : undefined,
    });
  }

  return rows;
}

export type EscrowEip712Domain = {
  name: string;
  version: string;
  chainId: bigint;
  verifyingContract: string;
};

export type EscrowHealthReads = {
  bytecode: RpcField<string | undefined>;
  owner: RpcField<string>;
  pendingOwner: RpcField<string>;
  operator: RpcField<string>;
  feeTreasury: RpcField<string>;
  paused: RpcField<boolean>;
  allowedEurc?: RpcField<boolean>;
  allowedUsdc?: RpcField<boolean>;
  emergencyUnlockDelay: RpcField<number | bigint>;
  eip712Domain: RpcField<EscrowEip712Domain>;
  eurcBalance?: RpcField<bigint>;
  usdcBalance?: RpcField<bigint>;
  eurcDecimals?: number;
  usdcDecimals?: number;
};

export type EscrowHealthInput = {
  escrowAddress: string | null;
  expectedChainId: number;
  expectedOperator: string;
  expectedTreasury: string | null;
  eurcAddress: string | null;
  usdcAddress: string | null;
  reads?: EscrowHealthReads;
};

export function evaluateEscrowHealth(
  input: EscrowHealthInput,
): HealthCheckRow[] {
  if (!input.escrowAddress || !isValidNonZeroEvmAddress(input.escrowAddress)) {
    return [
      {
        id: "escrow-deployment",
        label: "Escrow contract (DVP_ESCROW)",
        value: "Not deployed",
        expected: "Non-zero contract address",
        status: "warning",
        message: "Not deployed (DVP_ESCROW is absent from blk.contract_role).",
      },
    ];
  }

  const escrowAddr = input.escrowAddress.trim();
  if (!input.reads) {
    return [
      {
        id: "escrow-deployment",
        label: "Escrow contract (DVP_ESCROW)",
        value: escrowAddr,
        address: escrowAddr,
        expected: "Contract bytecode present",
        status: "info",
      },
    ];
  }

  const { reads } = input;
  const rows: HealthCheckRow[] = [];

  if (!reads.bytecode.ok) {
    rows.push(
      failedRow(
        "escrow-bytecode",
        "Contract bytecode",
        reads.bytecode.error,
        "Non-empty bytecode",
      ),
    );
  } else if (!hasContractBytecode(reads.bytecode.value)) {
    rows.push({
      id: "escrow-bytecode",
      label: "Contract bytecode",
      value: "Empty (0x)",
      address: escrowAddr,
      expected: "Non-empty bytecode",
      status: "error",
      message: "Address is not a deployed contract on this chain.",
    });
    return rows;
  } else {
    rows.push({
      id: "escrow-bytecode",
      label: "Contract bytecode",
      value: "Deployed",
      address: escrowAddr,
      expected: "Non-empty bytecode",
      status: "ok",
    });
  }

  if (!reads.owner.ok) {
    rows.push(failedRow("escrow-owner", "owner()", reads.owner.error));
  } else {
    rows.push({
      id: "escrow-owner",
      label: "owner()",
      value: reads.owner.value,
      address: reads.owner.value,
      expected: "Administrative owner",
      status: "info",
    });
  }

  if (!reads.pendingOwner.ok) {
    rows.push(
      failedRow(
        "escrow-pending-owner",
        "pendingOwner()",
        reads.pendingOwner.error,
        zeroAddress,
      ),
    );
  } else if (isZeroEvmAddress(reads.pendingOwner.value)) {
    rows.push({
      id: "escrow-pending-owner",
      label: "pendingOwner()",
      value: "0x0 (none)",
      expected: "0x0 (no pending transfer)",
      status: "ok",
    });
  } else {
    rows.push({
      id: "escrow-pending-owner",
      label: "pendingOwner()",
      value: reads.pendingOwner.value,
      address: reads.pendingOwner.value,
      expected: "0x0 (no pending transfer)",
      status: "warning",
      message: "Two-step ownership transfer is awaiting acceptance.",
    });
  }

  if (!reads.operator.ok) {
    rows.push(
      failedRow(
        "escrow-operator",
        "operator()",
        reads.operator.error,
        input.expectedOperator,
      ),
    );
  } else if (sameAddress(reads.operator.value, input.expectedOperator)) {
    rows.push({
      id: "escrow-operator",
      label: "operator()",
      value: reads.operator.value,
      address: reads.operator.value,
      expected: `${input.expectedOperator} (backend signer)`,
      status: "ok",
    });
  } else {
    rows.push({
      id: "escrow-operator",
      label: "operator()",
      value: reads.operator.value,
      address: reads.operator.value,
      expected: `${input.expectedOperator} (backend signer)`,
      status: "error",
      message: "Escrow operator does not match the backend signer address.",
    });
  }

  const expectedTreasuryLabel = input.expectedTreasury
    ? `${input.expectedTreasury} (TOOKEN_TREASURY)`
    : "Non-zero TOOKEN_TREASURY";

  if (!reads.feeTreasury.ok) {
    rows.push(
      failedRow(
        "escrow-fee-treasury",
        "feeTreasury()",
        reads.feeTreasury.error,
        expectedTreasuryLabel,
      ),
    );
  } else if (isZeroEvmAddress(reads.feeTreasury.value)) {
    rows.push({
      id: "escrow-fee-treasury",
      label: "feeTreasury()",
      value: zeroAddress,
      expected: expectedTreasuryLabel,
      status: "error",
      message:
        "Fee treasury is 0x0: positive-fee settlements will revert with FeeTreasuryNotSet.",
    });
  } else if (
    !input.expectedTreasury ||
    !isValidNonZeroEvmAddress(input.expectedTreasury)
  ) {
    rows.push({
      id: "escrow-fee-treasury",
      label: "feeTreasury()",
      value: reads.feeTreasury.value,
      address: reads.feeTreasury.value,
      expected: "TOOKEN_TREASURY in blk.contract_role",
      status: "warning",
      message: "TOOKEN_TREASURY is absent from blk.contract_role.",
    });
  } else if (sameAddress(reads.feeTreasury.value, input.expectedTreasury)) {
    rows.push({
      id: "escrow-fee-treasury",
      label: "feeTreasury()",
      value: reads.feeTreasury.value,
      address: reads.feeTreasury.value,
      expected: expectedTreasuryLabel,
      status: "ok",
    });
  } else {
    rows.push({
      id: "escrow-fee-treasury",
      label: "feeTreasury()",
      value: reads.feeTreasury.value,
      address: reads.feeTreasury.value,
      expected: expectedTreasuryLabel,
      status: "error",
      message: "Escrow feeTreasury does not match TOOKEN_TREASURY.",
    });
  }

  if (!reads.paused.ok) {
    rows.push(
      failedRow("escrow-paused", "paused()", reads.paused.error, "false"),
    );
  } else if (reads.paused.value) {
    rows.push({
      id: "escrow-paused",
      label: "paused()",
      value: "true",
      expected: "false",
      status: "error",
      message: "Escrow is paused: deposits and settlements are blocked.",
    });
  } else {
    rows.push({
      id: "escrow-paused",
      label: "paused()",
      value: "false",
      expected: "false",
      status: "ok",
    });
  }

  if (!input.eurcAddress || !isValidNonZeroEvmAddress(input.eurcAddress)) {
    rows.push({
      id: "escrow-allowed-eurc",
      label: "allowedPaymentTokens(EURC)",
      value: "Not configured",
      expected: "true",
      status: "warning",
      message: "STABLECOIN_EURC is absent from blk.contract_role.",
    });
  } else if (!reads.allowedEurc) {
    rows.push({
      id: "escrow-allowed-eurc",
      label: "allowedPaymentTokens(EURC)",
      value: "Not checked",
      expected: "true",
      status: "warning",
    });
  } else if (!reads.allowedEurc.ok) {
    rows.push(
      failedRow(
        "escrow-allowed-eurc",
        "allowedPaymentTokens(EURC)",
        reads.allowedEurc.error,
        "true",
      ),
    );
  } else {
    rows.push({
      id: "escrow-allowed-eurc",
      label: "allowedPaymentTokens(EURC)",
      value: String(reads.allowedEurc.value),
      address: input.eurcAddress,
      expected: "true",
      status: reads.allowedEurc.value ? "ok" : "error",
      message: reads.allowedEurc.value
        ? undefined
        : "EURC is not allow-listed on the escrow contract.",
    });
  }

  if (!input.usdcAddress || !isValidNonZeroEvmAddress(input.usdcAddress)) {
    rows.push({
      id: "escrow-allowed-usdc",
      label: "allowedPaymentTokens(USDC)",
      value: "Not configured",
      expected: "true",
      status: "warning",
      message: "STABLECOIN_USDC is absent from blk.contract_role.",
    });
  } else if (!reads.allowedUsdc) {
    rows.push({
      id: "escrow-allowed-usdc",
      label: "allowedPaymentTokens(USDC)",
      value: "Not checked",
      expected: "true",
      status: "warning",
    });
  } else if (!reads.allowedUsdc.ok) {
    rows.push(
      failedRow(
        "escrow-allowed-usdc",
        "allowedPaymentTokens(USDC)",
        reads.allowedUsdc.error,
        "true",
      ),
    );
  } else {
    rows.push({
      id: "escrow-allowed-usdc",
      label: "allowedPaymentTokens(USDC)",
      value: String(reads.allowedUsdc.value),
      address: input.usdcAddress,
      expected: "true",
      status: reads.allowedUsdc.value ? "ok" : "warning",
      message: reads.allowedUsdc.value
        ? undefined
        : "USDC is not allow-listed on the escrow contract.",
    });
  }

  if (!reads.emergencyUnlockDelay.ok) {
    rows.push(
      failedRow(
        "escrow-unlock-delay",
        "EMERGENCY_UNLOCK_DELAY()",
        reads.emergencyUnlockDelay.error,
        `${EMERGENCY_RECLAIM_DELAY_SECONDS}s (72h)`,
      ),
    );
  } else {
    const seconds = Number(reads.emergencyUnlockDelay.value);
    const hours = Math.round((seconds / 3600) * 10) / 10;
    rows.push({
      id: "escrow-unlock-delay",
      label: "EMERGENCY_UNLOCK_DELAY()",
      value: `${seconds}s (${hours}h)`,
      expected: `${EMERGENCY_RECLAIM_DELAY_SECONDS}s (72h)`,
      status: "info",
    });
  }

  if (!reads.eip712Domain.ok) {
    rows.push(
      failedRow(
        "escrow-eip712-domain",
        "eip712Domain()",
        reads.eip712Domain.error,
        `chainId=${input.expectedChainId}, verifyingContract=${escrowAddr}`,
      ),
    );
  } else {
    const domain = reads.eip712Domain.value;
    const chainMatches = domain.chainId === BigInt(input.expectedChainId);
    const contractMatches = sameAddress(domain.verifyingContract, escrowAddr);
    const ok = chainMatches && contractMatches;
    rows.push({
      id: "escrow-eip712-domain",
      label: "eip712Domain()",
      value: `${domain.name} v${domain.version} · chainId ${domain.chainId.toString()}`,
      address: domain.verifyingContract,
      expected: `chainId ${input.expectedChainId} · ${escrowAddr}`,
      status: ok ? "ok" : "error",
      message: ok
        ? undefined
        : "EIP-712 domain chainId or verifyingContract does not match the active escrow.",
    });
  }

  if (reads.eurcBalance) {
    if (!reads.eurcBalance.ok) {
      rows.push(
        failedRow(
          "escrow-eurc-balance",
          "Locked EURC balance",
          reads.eurcBalance.error,
        ),
      );
    } else {
      rows.push({
        id: "escrow-eurc-balance",
        label: "Locked EURC balance",
        value: `${formatTokenUnits(reads.eurcBalance.value, reads.eurcDecimals ?? 6)} EURC`,
        expected: "Currently escrowed funds",
        status: "info",
      });
    }
  }

  if (reads.usdcBalance) {
    if (!reads.usdcBalance.ok) {
      rows.push(
        failedRow(
          "escrow-usdc-balance",
          "Locked USDC balance",
          reads.usdcBalance.error,
        ),
      );
    } else {
      rows.push({
        id: "escrow-usdc-balance",
        label: "Locked USDC balance",
        value: `${formatTokenUnits(reads.usdcBalance.value, reads.usdcDecimals ?? 6)} USDC`,
        expected: "Currently escrowed funds",
        status: "info",
      });
    }
  }

  return rows;
}

export function evaluateOperatorBalance(wei: bigint): {
  status: HealthStatus;
  message?: string;
} {
  if (wei < OPERATOR_ETH_WARN_MIN) {
    return {
      status: "error",
      message:
        "Critical ETH balance (< 0.002 ETH): backend will soon be unable to pay gas.",
    };
  }
  if (wei < OPERATOR_ETH_OK_MIN) {
    return {
      status: "warning",
      message: "Low ETH balance (< 0.01 ETH): top up the operator wallet soon.",
    };
  }
  return { status: "ok" };
}

export type WalletsHealthInput = {
  operatorAddress: string;
  treasuryAddress: string | null;
  operatorEthBalance: RpcField<bigint>;
  operatorTxCountLatest: RpcField<number>;
  operatorTxCountPending: RpcField<number>;
  treasuryBytecode?: RpcField<string | undefined>;
  treasuryEurcBalance?: RpcField<bigint>;
  treasuryUsdcBalance?: RpcField<bigint>;
  eurcDecimals?: number;
  usdcDecimals?: number;
};

export function evaluateWalletsHealth(
  input: WalletsHealthInput,
): HealthCheckRow[] {
  const rows: HealthCheckRow[] = [];

  if (!isValidNonZeroEvmAddress(input.operatorAddress)) {
    rows.push({
      id: "operator-address",
      label: "Operator signer",
      value: input.operatorAddress || "Missing",
      expected: "Valid EVM address",
      status: "error",
      message: "Backend operator signer address is missing or zero.",
    });
  } else {
    if (!input.operatorEthBalance.ok) {
      rows.push(
        failedRow(
          "operator-eth-balance",
          "Operator ETH balance",
          input.operatorEthBalance.error,
          ">= 0.01 ETH",
        ),
      );
    } else {
      const check = evaluateOperatorBalance(input.operatorEthBalance.value);
      rows.push({
        id: "operator-eth-balance",
        label: "Operator ETH balance",
        value: formatEthBalance(input.operatorEthBalance.value),
        address: input.operatorAddress,
        expected: ">= 0.01 ETH",
        status: check.status,
        message: check.message,
      });
    }

    if (!input.operatorTxCountLatest.ok || !input.operatorTxCountPending.ok) {
      const err = !input.operatorTxCountLatest.ok
        ? input.operatorTxCountLatest.error
        : !input.operatorTxCountPending.ok
          ? input.operatorTxCountPending.error
          : "Nonce read failed.";
      rows.push(
        failedRow(
          "operator-nonce",
          "Operator nonce (latest vs pending)",
          err,
          "pending == latest",
        ),
      );
    } else {
      const latest = input.operatorTxCountLatest.value;
      const pending = input.operatorTxCountPending.value;
      const inFlight = pending > latest;
      rows.push({
        id: "operator-nonce",
        label: "Operator nonce (latest vs pending)",
        value: `latest ${latest} · pending ${pending}`,
        address: input.operatorAddress,
        expected: "pending == latest",
        status: inFlight ? "warning" : "ok",
        message: inFlight
          ? `${pending - latest} pending transaction(s) currently in mempool.`
          : undefined,
      });
    }
  }

  if (
    !input.treasuryAddress ||
    !isValidNonZeroEvmAddress(input.treasuryAddress)
  ) {
    rows.push({
      id: "treasury-missing",
      label: "Platform treasury (TOOKEN_TREASURY)",
      value: "Not configured",
      expected: "EOA wallet address",
      status: "warning",
      message:
        "Not deployed (TOOKEN_TREASURY is absent from blk.contract_role).",
    });
    return rows;
  }

  if (input.treasuryBytecode) {
    if (!input.treasuryBytecode.ok) {
      rows.push(
        failedRow(
          "treasury-bytecode",
          "Treasury account type",
          input.treasuryBytecode.error,
          "Empty bytecode (EOA wallet)",
        ),
      );
    } else {
      const isContract = hasContractBytecode(input.treasuryBytecode.value);
      rows.push({
        id: "treasury-bytecode",
        label: "Treasury account type",
        value: isContract ? "Smart contract" : "Standard wallet (EOA)",
        address: input.treasuryAddress,
        expected: "Empty bytecode (EOA wallet)",
        status: isContract ? "warning" : "ok",
        message: isContract
          ? "Treasury address has contract bytecode; verify token reception compatibility."
          : undefined,
      });
    }
  }

  if (input.treasuryEurcBalance) {
    if (!input.treasuryEurcBalance.ok) {
      rows.push(
        failedRow(
          "treasury-eurc",
          "Treasury EURC balance",
          input.treasuryEurcBalance.error,
        ),
      );
    } else {
      rows.push({
        id: "treasury-eurc",
        label: "Treasury EURC balance",
        value: `${formatTokenUnits(input.treasuryEurcBalance.value, input.eurcDecimals ?? 6)} EURC`,
        address: input.treasuryAddress,
        expected: "Collected fees",
        status: "info",
      });
    }
  }

  if (input.treasuryUsdcBalance) {
    if (!input.treasuryUsdcBalance.ok) {
      rows.push(
        failedRow(
          "treasury-usdc",
          "Treasury USDC balance",
          input.treasuryUsdcBalance.error,
        ),
      );
    } else {
      rows.push({
        id: "treasury-usdc",
        label: "Treasury USDC balance",
        value: `${formatTokenUnits(input.treasuryUsdcBalance.value, input.usdcDecimals ?? 6)} USDC`,
        address: input.treasuryAddress,
        expected: "Collected fees",
        status: "info",
      });
    }
  }

  return rows;
}

export type TokenHealthReads = {
  name: RpcField<string>;
  symbol: RpcField<string>;
  decimals: RpcField<number>;
  totalSupply: RpcField<bigint>;
  paused: RpcField<boolean>;
  owner: RpcField<string>;
  isEscrowAgent?: RpcField<boolean>;
  isOperatorAgent: RpcField<boolean>;
  identityRegistry: RpcField<string>;
  compliance: RpcField<string>;
  onchainID: RpcField<string>;
  escrowTokenBalance?: RpcField<bigint>;
  identityStorage?: RpcField<string>;
  topicsRegistry?: RpcField<string>;
  claimTopics?: RpcField<readonly bigint[]>;
  issuersRegistry?: RpcField<string>;
  trustedIssuers?: RpcField<readonly string[]>;
  claimIssuerTopics?: RpcField<readonly bigint[]>;
  payoutEurcBalance?: RpcField<bigint>;
  payoutUsdcBalance?: RpcField<bigint>;
  eurcDecimals?: number;
  usdcDecimals?: number;
};

export type TokenHealthInput = {
  token: PlatformToken;
  escrowAddress: string | null;
  operatorAddress: string;
  sharedIrsAddress: string | null;
  claimIssuerAddress: string | null;
  linkedAsset?: Pick<
    RealEstate,
    "id" | "title" | "status" | "configuration"
  > | null;
  reads: TokenHealthReads;
};

export function evaluateTokenHealth(input: TokenHealthInput): HealthCheckRow[] {
  const rows: HealthCheckRow[] = [];
  const { reads } = input;
  const decimals = reads.decimals.ok ? Number(reads.decimals.value) : 0;

  if (!reads.name.ok || !reads.symbol.ok || !reads.decimals.ok) {
    const err = !reads.name.ok
      ? reads.name.error
      : !reads.symbol.ok
        ? reads.symbol.error
        : !reads.decimals.ok
          ? reads.decimals.error
          : "Metadata read failed.";
    rows.push(failedRow("token-meta", "Token metadata", err));
  } else {
    rows.push({
      id: "token-meta",
      label: "Token metadata",
      value: `${reads.name.value} (${reads.symbol.value}) · ${decimals} decimals`,
      address: input.token.address,
      expected: input.token.symbol,
      status: "info",
    });
  }

  if (!reads.totalSupply.ok) {
    rows.push(
      failedRow(
        "token-supply",
        "Issued shares (totalSupply)",
        reads.totalSupply.error,
      ),
    );
  } else {
    const formattedSupply = formatTokenUnits(
      reads.totalSupply.value,
      decimals,
      {
        minFractionDigits: 0,
      },
    );
    const totalShares = input.linkedAsset?.configuration?.total_shares?.trim();
    const formattedCap =
      totalShares && /^\d+$/.test(totalShares)
        ? BigInt(totalShares).toLocaleString(LOCALE)
        : totalShares;
    rows.push({
      id: "token-supply",
      label: "Issued shares vs asset cap",
      value: formattedCap
        ? `${formattedSupply} / ${formattedCap}`
        : formattedSupply,
      expected: formattedCap
        ? `<= ${formattedCap} total shares`
        : "Minted supply",
      status: "info",
    });
  }

  if (!reads.paused.ok) {
    rows.push(
      failedRow("token-paused", "paused()", reads.paused.error, "false"),
    );
  } else if (reads.paused.value) {
    rows.push({
      id: "token-paused",
      label: "paused()",
      value: "true",
      expected: "false",
      status: "error",
      message: "Token is paused: no shares can be minted.",
    });
  } else {
    rows.push({
      id: "token-paused",
      label: "paused()",
      value: "false",
      expected: "false",
      status: "ok",
    });
  }

  if (!reads.owner.ok) {
    rows.push(failedRow("token-owner", "owner()", reads.owner.error));
  } else {
    rows.push({
      id: "token-owner",
      label: "owner()",
      value: reads.owner.value,
      address: reads.owner.value,
      expected: "Token owner",
      status: "info",
    });
  }

  if (!input.escrowAddress || !isValidNonZeroEvmAddress(input.escrowAddress)) {
    rows.push({
      id: "token-agent-escrow",
      label: "isAgent(escrow)",
      value: "Escrow not deployed",
      expected: "true",
      status: "warning",
      message:
        "DVP_ESCROW is not deployed; agent permission cannot be checked.",
    });
  } else if (!reads.isEscrowAgent) {
    rows.push({
      id: "token-agent-escrow",
      label: "isAgent(escrow)",
      value: "Not checked",
      expected: "true",
      status: "warning",
    });
  } else if (!reads.isEscrowAgent.ok) {
    rows.push(
      failedRow(
        "token-agent-escrow",
        "isAgent(escrow)",
        reads.isEscrowAgent.error,
        "true",
      ),
    );
  } else if (!reads.isEscrowAgent.value) {
    rows.push({
      id: "token-agent-escrow",
      label: "isAgent(escrow)",
      value: "false",
      address: input.escrowAddress,
      expected: "true",
      status: "error",
      message: "Escrow cannot mint shares: DvP settlement will fail.",
    });
  } else {
    rows.push({
      id: "token-agent-escrow",
      label: "isAgent(escrow)",
      value: "true",
      address: input.escrowAddress,
      expected: "true",
      status: "ok",
    });
  }

  if (!reads.isOperatorAgent.ok) {
    rows.push(
      failedRow(
        "token-agent-operator",
        "isAgent(operator)",
        reads.isOperatorAgent.error,
        "true",
      ),
    );
  } else {
    rows.push({
      id: "token-agent-operator",
      label: "isAgent(operator)",
      value: String(reads.isOperatorAgent.value),
      address: input.operatorAddress,
      expected: "true",
      status: reads.isOperatorAgent.value ? "ok" : "warning",
      message: reads.isOperatorAgent.value
        ? undefined
        : "Backend operator is not registered as an agent on this token.",
    });
  }

  for (const [id, label, field] of [
    ["token-identity-registry", "identityRegistry()", reads.identityRegistry],
    ["token-compliance", "compliance()", reads.compliance],
    ["token-onchain-id", "onchainID()", reads.onchainID],
  ] as const) {
    if (!field.ok) {
      rows.push(failedRow(id, label, field.error, "Non-zero address"));
    } else if (isZeroEvmAddress(field.value)) {
      rows.push({
        id,
        label,
        value: zeroAddress,
        expected: "Non-zero address",
        status: "error",
        message: `${label} returned the zero address.`,
      });
    } else {
      rows.push({
        id,
        label,
        value: field.value,
        address: field.value,
        expected: "Non-zero address",
        status: "ok",
      });
    }
  }

  if (reads.escrowTokenBalance) {
    if (!reads.escrowTokenBalance.ok) {
      rows.push(
        failedRow(
          "token-escrow-balance",
          "balanceOf(escrow)",
          reads.escrowTokenBalance.error,
          "0",
        ),
      );
    } else {
      const zero = reads.escrowTokenBalance.value === 0n;
      rows.push({
        id: "token-escrow-balance",
        label: "balanceOf(escrow)",
        value: formatTokenUnits(reads.escrowTokenBalance.value, decimals, {
          minFractionDigits: 0,
        }),
        expected: "0",
        status: zero ? "ok" : "warning",
        message: zero
          ? undefined
          : "Escrow should never retain security token shares.",
      });
    }
  }

  if (!input.linkedAsset) {
    rows.push({
      id: "token-payout-wallet",
      label: "Asset payout wallet",
      value: "Unlinked asset",
      expected: "Non-zero payout wallet",
      status: "warning",
      message: "No catalog asset currently references this token contract.",
    });
  } else {
    const payout =
      input.linkedAsset.configuration?.effective_payout_wallet_address?.trim() ||
      "";
    if (!payout || !isValidNonZeroEvmAddress(payout)) {
      rows.push({
        id: "token-payout-wallet",
        label: "Asset payout wallet",
        value: "Missing",
        expected: "Non-zero payout wallet",
        status: "error",
        message:
          "Fundraising has no EURC recipient (effective_payout_wallet_address is empty).",
      });
    } else {
      const balances: string[] = [];
      if (reads.payoutEurcBalance?.ok) {
        balances.push(
          `${formatTokenUnits(reads.payoutEurcBalance.value, reads.eurcDecimals ?? 6)} EURC`,
        );
      }
      if (reads.payoutUsdcBalance?.ok && reads.payoutUsdcBalance.value > 0n) {
        balances.push(
          `${formatTokenUnits(reads.payoutUsdcBalance.value, reads.usdcDecimals ?? 6)} USDC`,
        );
      }
      rows.push({
        id: "token-payout-wallet",
        label: "Asset payout wallet",
        value: balances.length > 0 ? balances.join(" · ") : payout,
        address: payout,
        expected: "Configured recipient",
        status: "ok",
      });
    }
  }

  if (reads.identityStorage) {
    if (!reads.identityStorage.ok) {
      rows.push(
        failedRow(
          "token-ir-storage",
          "IdentityRegistry -> identityStorage()",
          reads.identityStorage.error,
          input.sharedIrsAddress ?? "SHARED_IRS",
        ),
      );
    } else if (
      !input.sharedIrsAddress ||
      !isValidNonZeroEvmAddress(input.sharedIrsAddress)
    ) {
      rows.push({
        id: "token-ir-storage",
        label: "IdentityRegistry -> identityStorage()",
        value: reads.identityStorage.value,
        address: reads.identityStorage.value,
        expected: "SHARED_IRS in blk.contract_role",
        status: "warning",
        message: "SHARED_IRS is absent from blk.contract_role.",
      });
    } else if (
      sameAddress(reads.identityStorage.value, input.sharedIrsAddress)
    ) {
      rows.push({
        id: "token-ir-storage",
        label: "IdentityRegistry -> identityStorage()",
        value: reads.identityStorage.value,
        address: reads.identityStorage.value,
        expected: `${input.sharedIrsAddress} (SHARED_IRS)`,
        status: "ok",
      });
    } else {
      rows.push({
        id: "token-ir-storage",
        label: "IdentityRegistry -> identityStorage()",
        value: reads.identityStorage.value,
        address: reads.identityStorage.value,
        expected: `${input.sharedIrsAddress} (SHARED_IRS)`,
        status: "error",
        message:
          "Token IdentityRegistry is not bound to the platform SHARED_IRS.",
      });
    }
  }

  if (reads.claimTopics) {
    if (!reads.claimTopics.ok) {
      rows.push(
        failedRow(
          "token-claim-topics",
          "ClaimTopicsRegistry -> getClaimTopics()",
          reads.claimTopics.error,
          `Includes ${KYC_CLAIM_TOPIC} (KYC)`,
        ),
      );
    } else {
      const hasKycTopic = reads.claimTopics.value.some(
        (t) => t === EXPECTED_KYC_CLAIM_TOPIC,
      );
      const listText =
        reads.claimTopics.value.length > 0
          ? `[${reads.claimTopics.value.map((t) => t.toString()).join(", ")}]`
          : "[]";
      rows.push({
        id: "token-claim-topics",
        label: "ClaimTopicsRegistry -> getClaimTopics()",
        value: listText,
        address: reads.topicsRegistry?.ok
          ? reads.topicsRegistry.value
          : undefined,
        expected: `Includes ${KYC_CLAIM_TOPIC} (KYC)`,
        status: hasKycTopic ? "ok" : "error",
        message: hasKycTopic
          ? undefined
          : `Required KYC claim topic ${KYC_CLAIM_TOPIC} is missing.`,
      });
    }
  }

  if (reads.trustedIssuers) {
    if (!reads.trustedIssuers.ok) {
      rows.push(
        failedRow(
          "token-trusted-issuers",
          "TrustedIssuersRegistry -> CLAIM_ISSUER",
          reads.trustedIssuers.error,
          `Includes CLAIM_ISSUER for topic ${KYC_CLAIM_TOPIC}`,
        ),
      );
    } else if (
      !input.claimIssuerAddress ||
      !isValidNonZeroEvmAddress(input.claimIssuerAddress)
    ) {
      rows.push({
        id: "token-trusted-issuers",
        label: "TrustedIssuersRegistry -> CLAIM_ISSUER",
        value: `${reads.trustedIssuers.value.length} issuer(s)`,
        expected: "CLAIM_ISSUER in blk.contract_role",
        status: "warning",
        message: "CLAIM_ISSUER is absent from blk.contract_role.",
      });
    } else {
      const listed = reads.trustedIssuers.value.some((addr) =>
        sameAddress(addr, input.claimIssuerAddress),
      );
      if (!listed) {
        rows.push({
          id: "token-trusted-issuers",
          label: "TrustedIssuersRegistry -> CLAIM_ISSUER",
          value: "Not trusted",
          address: input.claimIssuerAddress,
          expected: `Trusted for topic ${KYC_CLAIM_TOPIC}`,
          status: "error",
          message:
            "CLAIM_ISSUER is not registered in this token's TrustedIssuersRegistry.",
        });
      } else if (reads.claimIssuerTopics && !reads.claimIssuerTopics.ok) {
        rows.push(
          failedRow(
            "token-trusted-issuers",
            "TrustedIssuersRegistry -> CLAIM_ISSUER",
            reads.claimIssuerTopics.error,
            `Trusted for topic ${KYC_CLAIM_TOPIC}`,
          ),
        );
      } else {
        const issuerTopics = reads.claimIssuerTopics?.ok
          ? reads.claimIssuerTopics.value
          : [];
        const hasTopic7 = issuerTopics.some(
          (t) => t === EXPECTED_KYC_CLAIM_TOPIC,
        );
        rows.push({
          id: "token-trusted-issuers",
          label: "TrustedIssuersRegistry -> CLAIM_ISSUER",
          value: `Trusted · topics [${issuerTopics.map((t) => t.toString()).join(", ")}]`,
          address: input.claimIssuerAddress,
          expected: `Trusted for topic ${KYC_CLAIM_TOPIC}`,
          status: hasTopic7 ? "ok" : "error",
          message: hasTopic7
            ? undefined
            : `CLAIM_ISSUER does not cover KYC topic ${KYC_CLAIM_TOPIC}.`,
        });
      }
    }
  }

  return rows;
}

export type InvestorHealthInput = {
  walletAddress: string;
  tokenSymbol: string;
  tokenDecimals: number;
  contains: RpcField<boolean>;
  identity: RpcField<string>;
  investorCountry: RpcField<number>;
  isVerified: RpcField<boolean>;
  tokenBalance: RpcField<bigint>;
  isFrozen: RpcField<boolean>;
  frozenTokens: RpcField<bigint>;
  eurcBalance?: RpcField<bigint>;
  usdcBalance?: RpcField<bigint>;
  eurcDecimals?: number;
  usdcDecimals?: number;
  ethBalance: RpcField<bigint>;
};

export function evaluateInvestorHealth(
  input: InvestorHealthInput,
): HealthCheckRow[] {
  const rows: HealthCheckRow[] = [];

  if (!input.contains.ok) {
    rows.push(
      failedRow(
        "investor-contains",
        "IdentityRegistry.contains(wallet)",
        input.contains.error,
        "true",
      ),
    );
  } else {
    rows.push({
      id: "investor-contains",
      label: "IdentityRegistry.contains(wallet)",
      value: String(input.contains.value),
      address: input.walletAddress,
      expected: "true",
      status: input.contains.value ? "ok" : "error",
      message: input.contains.value
        ? undefined
        : "Wallet not registered: KYC is not synced on-chain.",
    });
  }

  if (!input.identity.ok) {
    rows.push(
      failedRow(
        "investor-identity",
        "IdentityRegistry.identity(wallet)",
        input.identity.error,
        "Non-zero ONCHAINID",
      ),
    );
  } else if (isZeroEvmAddress(input.identity.value)) {
    rows.push({
      id: "investor-identity",
      label: "IdentityRegistry.identity(wallet)",
      value: zeroAddress,
      expected: "Non-zero ONCHAINID",
      status: "error",
      message: "No ONCHAINID contract registered: KYC is not synced on-chain.",
    });
  } else {
    rows.push({
      id: "investor-identity",
      label: "IdentityRegistry.identity(wallet)",
      value: input.identity.value,
      address: input.identity.value,
      expected: "Non-zero ONCHAINID",
      status: "ok",
    });
  }

  if (!input.investorCountry.ok) {
    rows.push(
      failedRow(
        "investor-country",
        "IdentityRegistry.investorCountry(wallet)",
        input.investorCountry.error,
      ),
    );
  } else {
    rows.push({
      id: "investor-country",
      label: "IdentityRegistry.investorCountry(wallet)",
      value: formatInvestorCountry(Number(input.investorCountry.value)),
      expected: "ISO 3166-1 numeric code",
      status: "info",
    });
  }

  if (!input.isVerified.ok) {
    rows.push(
      failedRow(
        "investor-verified",
        "IdentityRegistry.isVerified(wallet)",
        input.isVerified.error,
        "true",
      ),
    );
  } else if (input.isVerified.value) {
    rows.push({
      id: "investor-verified",
      label: "IdentityRegistry.isVerified(wallet)",
      value: "true",
      expected: "true",
      status: "ok",
    });
  } else {
    const isRegistered = input.contains.ok && input.contains.value === true;
    rows.push({
      id: "investor-verified",
      label: "IdentityRegistry.isVerified(wallet)",
      value: "false",
      expected: "true",
      status: "error",
      message: isRegistered
        ? "KYC identity is present on-chain, but claim 7 is missing, expired, or invalid — any mint to this wallet will revert (Identity is not verified.)."
        : "KYC is not synced on-chain — any mint to this wallet will revert (Identity is not verified.).",
    });
  }

  if (!input.tokenBalance.ok) {
    rows.push(
      failedRow(
        "investor-token-balance",
        `Token.balanceOf(wallet) (${input.tokenSymbol})`,
        input.tokenBalance.error,
      ),
    );
  } else {
    rows.push({
      id: "investor-token-balance",
      label: `Token.balanceOf(wallet) (${input.tokenSymbol})`,
      value: `${formatTokenUnits(input.tokenBalance.value, input.tokenDecimals, { minFractionDigits: 0 })} ${input.tokenSymbol}`,
      expected: "Held shares",
      status: "info",
    });
  }

  if (!input.isFrozen.ok || !input.frozenTokens.ok) {
    const err = !input.isFrozen.ok
      ? input.isFrozen.error
      : !input.frozenTokens.ok
        ? input.frozenTokens.error
        : "Freeze check failed.";
    rows.push(
      failedRow(
        "investor-frozen",
        "Token.isFrozen / getFrozenTokens",
        err,
        "false / 0",
      ),
    );
  } else {
    const frozen = input.isFrozen.value || input.frozenTokens.value > 0n;
    const frozenFormatted = formatTokenUnits(
      input.frozenTokens.value,
      input.tokenDecimals,
      { minFractionDigits: 0 },
    );
    rows.push({
      id: "investor-frozen",
      label: "Token.isFrozen / getFrozenTokens",
      value: `${String(input.isFrozen.value)} / ${frozenFormatted} frozen`,
      expected: "false / 0",
      status: frozen ? "warning" : "ok",
      message: frozen
        ? "Wallet or a portion of its shares is frozen on-chain."
        : undefined,
    });
  }

  if (input.eurcBalance || input.usdcBalance) {
    if (
      input.eurcBalance &&
      !input.eurcBalance.ok &&
      input.usdcBalance &&
      !input.usdcBalance.ok
    ) {
      rows.push(
        failedRow(
          "investor-stablecoins",
          "Stablecoin balances (EURC / USDC)",
          input.eurcBalance.error,
          "> 0 to fund orders",
        ),
      );
    } else {
      const parts: string[] = [];
      let totalPositive = false;
      if (input.eurcBalance?.ok) {
        parts.push(
          `${formatTokenUnits(input.eurcBalance.value, input.eurcDecimals ?? 6)} EURC`,
        );
        if (input.eurcBalance.value > 0n) totalPositive = true;
      }
      if (input.usdcBalance?.ok) {
        parts.push(
          `${formatTokenUnits(input.usdcBalance.value, input.usdcDecimals ?? 6)} USDC`,
        );
        if (input.usdcBalance.value > 0n) totalPositive = true;
      }
      rows.push({
        id: "investor-stablecoins",
        label: "Stablecoin balances (EURC / USDC)",
        value: parts.join(" · ") || "Unavailable",
        expected: "> 0 to pay",
        status: totalPositive ? "ok" : "warning",
        message: totalPositive
          ? undefined
          : "0 balance: investor will not be able to fund a DvP payment.",
      });
    }
  }

  if (!input.ethBalance.ok) {
    rows.push(
      failedRow("investor-eth", "Wallet ETH balance", input.ethBalance.error),
    );
  } else {
    rows.push({
      id: "investor-eth",
      label: "Wallet ETH balance",
      value: formatEthBalance(input.ethBalance.value),
      expected: "Informational (0 ETH needed for gasless EIP-3009)",
      status: "info",
    });
  }

  return rows;
}

export function evaluateOrderBackendConsistency(
  depositStatus: number,
  backendStatusCode: string | null | undefined,
): { status: HealthStatus; message: string } {
  const onChainLabel = depositStatusLabel(depositStatus);
  const code = backendStatusCode?.trim().toUpperCase() || "";
  if (!code) {
    return {
      status: "warning",
      message: `Backend order status unavailable to cross-check against escrow ${onChainLabel}.`,
    };
  }

  switch (depositStatus) {
    case ESCROW_DEPOSIT_STATUS.NONE: {
      if (
        code === "CREATED" ||
        code === "AWAITING_PAYMENT" ||
        code === "CANCELLED" ||
        code === "EXPIRED"
      ) {
        return {
          status: "ok",
          message: `Consistent: escrow has no deposit (${onChainLabel}) and backend is ${code}.`,
        };
      }
      return {
        status: "error",
        message: `Inconsistency detected: backend status is ${code} while escrow deposit status is ${onChainLabel}.`,
      };
    }

    case ESCROW_DEPOSIT_STATUS.DEPOSITED: {
      if (
        code === "PAYMENT_CONFIRMED" ||
        code === "DELIVERY_IN_PROGRESS" ||
        code === "DELIVERY_FAILED" ||
        code === "REFUND_PENDING"
      ) {
        return {
          status: "ok",
          message: `Consistent: funds are locked in escrow (${onChainLabel}) while backend is ${code}.`,
        };
      }
      if (code === "AWAITING_PAYMENT") {
        return {
          status: "warning",
          message:
            "Escrow holds a live deposit (DEPOSITED), while backend is still AWAITING_PAYMENT (confirmation pending).",
        };
      }
      return {
        status: "error",
        message: `Inconsistency detected: backend status is ${code} while escrow deposit is still ${onChainLabel}.`,
      };
    }

    case ESCROW_DEPOSIT_STATUS.SETTLED: {
      if (
        code === "DELIVERED" ||
        code === "CLOSED" ||
        code === "REVERSAL_IN_PROGRESS" ||
        code === "REVERSAL_FAILED"
      ) {
        return {
          status: "ok",
          message: `Consistent: escrow deposit is ${onChainLabel} and backend is ${code}.`,
        };
      }
      return {
        status: "error",
        message: `Inconsistency detected: escrow deposit is ${onChainLabel} on-chain, but backend status is ${code}.`,
      };
    }

    case ESCROW_DEPOSIT_STATUS.REFUNDED: {
      if (code === "REFUNDED") {
        return {
          status: "ok",
          message: "Consistent: both escrow and backend report REFUNDED.",
        };
      }
      if (code === "REFUND_PENDING") {
        return {
          status: "warning",
          message:
            "On-chain deposit is already REFUNDED while backend is still REFUND_PENDING.",
        };
      }
      return {
        status: "error",
        message: `Inconsistency detected: escrow deposit is ${onChainLabel} on-chain, but backend status is ${code}.`,
      };
    }

    default:
      return {
        status: "warning",
        message: `Unrecognized on-chain deposit status (${depositStatus}) vs backend ${code}.`,
      };
  }
}

export type OnChainOrderDepositData = {
  payer: string;
  securityToken: string;
  paymentToken: string;
  payoutWallet: string;
  sharesAmount: bigint;
  grossAmount: bigint;
  feeAmount: bigint;
  depositedAt: number;
  status: number;
  unlockDelaySeconds: number;
};

export type DvpOrderHealthInput = {
  orderRef: string;
  orderKey: Hex;
  deposit: RpcField<OnChainOrderDepositData>;
  paymentDecimals?: number;
  paymentSymbol?: string;
  securityDecimals?: number;
  securitySymbol?: string;
  backendOrder?: RpcField<IssuanceOrder>;
  nowSeconds?: number;
};

export function evaluateDvpOrderHealth(
  input: DvpOrderHealthInput,
): HealthCheckRow[] {
  const rows: HealthCheckRow[] = [
    {
      id: "order-key",
      label: "Computed orderKey",
      value: input.orderKey,
      expected: `keccak256("${input.orderRef}")`,
      status: "info",
    },
  ];

  if (!input.deposit.ok) {
    rows.push(
      failedRow(
        "order-deposit",
        "escrow.getDeposit(orderKey)",
        input.deposit.error,
      ),
    );
    return rows;
  }

  const dep = input.deposit.value;
  const statusName = depositStatusLabel(dep.status);
  rows.push({
    id: "order-onchain-status",
    label: "On-chain deposit status",
    value: `${statusName} (${dep.status})`,
    expected: "Matches backend order lifecycle",
    status: "info",
  });

  if (input.backendOrder) {
    if (!input.backendOrder.ok) {
      rows.push({
        id: "order-consistency",
        label: "Backend vs on-chain consistency",
        value: `On-chain ${statusName} · Backend unavailable`,
        expected: "Matching lifecycle state",
        status: dep.status === ESCROW_DEPOSIT_STATUS.NONE ? "warning" : "error",
        message: `Backend lookup failed: ${input.backendOrder.error}`,
      });
    } else {
      const check = evaluateOrderBackendConsistency(
        dep.status,
        input.backendOrder.value.statusCode,
      );
      rows.push({
        id: "order-consistency",
        label: "Backend vs on-chain consistency",
        value: `On-chain ${statusName} · Backend ${input.backendOrder.value.statusCode}`,
        expected: "Consistent state",
        status: check.status,
        message: check.message,
      });
    }
  }

  if (dep.status === ESCROW_DEPOSIT_STATUS.NONE) {
    return rows;
  }

  const payDec = input.paymentDecimals ?? 6;
  const paySym = input.paymentSymbol ?? "units";
  const secDec = input.securityDecimals ?? 0;
  const secSym = input.securitySymbol ?? "shares";
  const totalAmount = dep.grossAmount + dep.feeAmount;

  rows.push(
    {
      id: "order-payer",
      label: "Payer wallet",
      value: dep.payer,
      address: dep.payer,
      status: "info",
    },
    {
      id: "order-security-token",
      label: "Security token",
      value: dep.securityToken,
      address: dep.securityToken,
      status: "info",
    },
    {
      id: "order-payment-token",
      label: "Payment stablecoin",
      value: dep.paymentToken,
      address: dep.paymentToken,
      status: "info",
    },
    {
      id: "order-payout-wallet",
      label: "Payout wallet",
      value: dep.payoutWallet,
      address: dep.payoutWallet,
      status: "info",
    },
    {
      id: "order-shares",
      label: "Shares amount",
      value: `${formatTokenUnits(dep.sharesAmount, secDec, { minFractionDigits: 0 })} ${secSym}`,
      status: "info",
    },
    {
      id: "order-amounts",
      label: "Escrowed amounts (gross + fee = total)",
      value: `${formatTokenUnits(dep.grossAmount, payDec)} + ${formatTokenUnits(dep.feeAmount, payDec)} = ${formatTokenUnits(totalAmount, payDec)} ${paySym}`,
      status: "info",
    },
  );

  if (dep.depositedAt > 0) {
    const depositedIso = new Date(dep.depositedAt * 1000).toISOString();
    const unlockAt = dep.depositedAt + dep.unlockDelaySeconds;
    const unlockIso = new Date(unlockAt * 1000).toISOString();
    const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    const canReclaim =
      dep.status === ESCROW_DEPOSIT_STATUS.DEPOSITED && nowSec >= unlockAt;
    rows.push(
      {
        id: "order-deposited-at",
        label: "Deposited at",
        value: depositedIso,
        status: "info",
      },
      {
        id: "order-emergency-unlock",
        label: "Emergency reclaim window",
        value: unlockIso,
        expected: `depositedAt + ${dep.unlockDelaySeconds}s`,
        status: canReclaim ? "warning" : "info",
        message:
          dep.status === ESCROW_DEPOSIT_STATUS.DEPOSITED
            ? canReclaim
              ? "72h delay has elapsed: payer can invoke emergencyReclaim on-chain."
              : `Unlocks in ${Math.max(0, Math.ceil((unlockAt - nowSec) / 60))} min if still unsettled.`
            : undefined,
      },
    );
  }

  return rows;
}

export type StablecoinHealthReads = {
  bytecode: RpcField<string | undefined>;
  name: RpcField<string>;
  symbol: RpcField<string>;
  decimals: RpcField<number>;
  version: RpcField<string>;
};

export type StablecoinHealthInput = {
  roleName: string;
  expectedSymbol: string;
  address: string | null;
  reads?: StablecoinHealthReads;
};

export function evaluateStablecoinHealth(
  input: StablecoinHealthInput,
): HealthCheckRow[] {
  const prefix = input.expectedSymbol.toLowerCase();
  if (!input.address || !isValidNonZeroEvmAddress(input.address)) {
    return [
      {
        id: `${prefix}-missing`,
        label: `${input.expectedSymbol} (${input.roleName})`,
        value: "Not configured",
        expected: "Deployed EIP-3009 contract",
        status: "warning",
        message: `Not deployed (${input.roleName} is absent from blk.contract_role).`,
      },
    ];
  }

  const addr = input.address.trim();
  if (!input.reads) {
    return [
      {
        id: `${prefix}-address`,
        label: `${input.expectedSymbol} (${input.roleName})`,
        value: addr,
        address: addr,
        status: "info",
      },
    ];
  }

  const { reads } = input;
  const rows: HealthCheckRow[] = [];

  if (!reads.bytecode.ok) {
    rows.push(
      failedRow(
        `${prefix}-bytecode`,
        `${input.expectedSymbol} bytecode`,
        reads.bytecode.error,
        "Non-empty bytecode",
      ),
    );
  } else if (!hasContractBytecode(reads.bytecode.value)) {
    rows.push({
      id: `${prefix}-bytecode`,
      label: `${input.expectedSymbol} bytecode`,
      value: "Empty (0x)",
      address: addr,
      expected: "Non-empty bytecode",
      status: "error",
      message: `${input.expectedSymbol} address has no contract bytecode on this chain.`,
    });
    return rows;
  } else {
    rows.push({
      id: `${prefix}-bytecode`,
      label: `${input.expectedSymbol} contract`,
      value: "Deployed",
      address: addr,
      expected: "Non-empty bytecode",
      status: "ok",
    });
  }

  if (!reads.name.ok) {
    rows.push(
      failedRow(
        `${prefix}-name`,
        `${input.expectedSymbol} -> name()`,
        reads.name.error,
      ),
    );
  } else {
    rows.push({
      id: `${prefix}-name`,
      label: `${input.expectedSymbol} -> name()`,
      value: reads.name.value,
      expected: "EIP-712 domain name",
      status: "info",
    });
  }

  if (!reads.symbol.ok) {
    rows.push(
      failedRow(
        `${prefix}-symbol`,
        `${input.expectedSymbol} -> symbol()`,
        reads.symbol.error,
        input.expectedSymbol,
      ),
    );
  } else {
    const matches =
      reads.symbol.value.trim().toUpperCase() ===
      input.expectedSymbol.toUpperCase();
    rows.push({
      id: `${prefix}-symbol`,
      label: `${input.expectedSymbol} -> symbol()`,
      value: reads.symbol.value,
      expected: input.expectedSymbol,
      status: matches ? "ok" : "warning",
      message: matches
        ? undefined
        : `Unexpected token symbol (${reads.symbol.value}).`,
    });
  }

  if (!reads.decimals.ok) {
    rows.push(
      failedRow(
        `${prefix}-decimals`,
        `${input.expectedSymbol} -> decimals()`,
        reads.decimals.error,
        String(EXPECTED_STABLECOIN_DECIMALS),
      ),
    );
  } else {
    const dec = Number(reads.decimals.value);
    const ok = dec === EXPECTED_STABLECOIN_DECIMALS;
    rows.push({
      id: `${prefix}-decimals`,
      label: `${input.expectedSymbol} -> decimals()`,
      value: String(dec),
      expected: String(EXPECTED_STABLECOIN_DECIMALS),
      status: ok ? "ok" : "error",
      message: ok
        ? undefined
        : `Expected ${EXPECTED_STABLECOIN_DECIMALS} decimals for DvP pricing, got ${dec}.`,
    });
  }

  if (!reads.version.ok) {
    rows.push(
      failedRow(
        `${prefix}-version`,
        `${input.expectedSymbol} -> version()`,
        reads.version.error,
        'Non-empty string (e.g. "2")',
      ),
    );
  } else {
    const ver = reads.version.value.trim();
    rows.push({
      id: `${prefix}-version`,
      label: `${input.expectedSymbol} -> version()`,
      value: ver || "(empty)",
      expected: 'EIP-712 domain version (e.g. "2")',
      status: ver.length > 0 ? "ok" : "error",
      message:
        ver.length > 0
          ? undefined
          : "Empty EIP-712 version string breaks gasless EIP-3009 signing.",
    });
  }

  return rows;
}

// =============================================================================
// Read-only RPC client & multicall readers (zero write operations)
// =============================================================================

export function resolveRpcChain(targetChainId: number): {
  chain: Chain;
  rpcUrl: string | undefined;
} {
  if (targetChainId === base.id) {
    return {
      chain: base,
      rpcUrl: process.env.BASE_RPC_URL?.trim() || undefined,
    };
  }
  if (targetChainId === baseSepolia.id) {
    return {
      chain: baseSepolia,
      rpcUrl: process.env.BASE_SEPOLIA_RPC_URL?.trim() || undefined,
    };
  }
  if (targetChainId === hardhat.id) {
    return {
      chain: hardhat,
      rpcUrl: process.env.LOCAL_RPC_URL?.trim() || undefined,
    };
  }
  return {
    chain: baseSepolia,
    rpcUrl: process.env.BASE_SEPOLIA_RPC_URL?.trim() || undefined,
  };
}

export function createHealthPublicClient(targetChainId: number): PublicClient {
  const { chain, rpcUrl } = resolveRpcChain(targetChainId);
  return createPublicClient({
    chain,
    transport: http(rpcUrl),
  });
}

type MulticallReadSpec = {
  address: Address;
  abi: readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
};

/**
 * Executes a batch of view calls via Multicall3 when supported on the chain,
 * falling back to individual parallel `readContract` calls on local chains
 * without a deployed Multicall3 contract. Individual call errors are isolated.
 */
export async function runMulticall(
  client: PublicClient,
  contracts: readonly MulticallReadSpec[],
): Promise<RpcField<unknown>[]> {
  if (contracts.length === 0) return [];
  const hasMulticall3 = Boolean(client.chain?.contracts?.multicall3);
  if (hasMulticall3) {
    try {
      const results = await client.multicall({
        contracts: contracts as Parameters<
          PublicClient["multicall"]
        >[0]["contracts"],
        allowFailure: true,
      });
      return results.map((item) => fromMulticallItem(item));
    } catch {
      // Fall back to individual reads if a custom RPC rejects Multicall3.
    }
  }

  const settled = await Promise.allSettled(
    contracts.map((spec) =>
      client.readContract({
        address: spec.address,
        abi: spec.abi as never,
        functionName: spec.functionName as never,
        args: spec.args as never,
      }),
    ),
  );
  return settled.map((item) => fromSettledResult(item));
}

export async function fetchNetworkHealth(
  platform: PlatformContracts,
): Promise<HealthCheckRow[]> {
  const configuredChainId = getConfiguredChainId();
  const targetChainId = configuredChainId ?? platform.chainId;
  const client = createHealthPublicClient(targetChainId);

  const [chainIdRes, blockRes] = await Promise.allSettled([
    client.getChainId(),
    client.getBlock({ blockTag: "latest" }),
  ]);

  return evaluateNetworkHealth({
    rpcChainId: fromSettledResult(chainIdRes),
    configuredChainId,
    backendChainId: platform.chainId,
    latestBlock:
      blockRes.status === "fulfilled"
        ? okField({
            number: blockRes.value.number ?? 0n,
            timestamp: blockRes.value.timestamp,
          })
        : errField(blockRes.reason),
  });
}

export async function fetchEscrowHealth(
  platform: PlatformContracts,
): Promise<HealthCheckRow[]> {
  const escrowAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.DVP_ESCROW,
  );
  const expectedTreasury = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.TOOKEN_TREASURY,
  );
  const eurcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_EURC,
  );
  const usdcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_USDC,
  );

  if (!escrowAddress || !isValidNonZeroEvmAddress(escrowAddress)) {
    return evaluateEscrowHealth({
      escrowAddress,
      expectedChainId: platform.chainId,
      expectedOperator: platform.operatorAddress,
      expectedTreasury,
      eurcAddress,
      usdcAddress,
    });
  }

  const client = createHealthPublicClient(platform.chainId);
  const escrowHex = escrowAddress.trim() as Address;
  const bytecodeSettled = await Promise.allSettled([
    client.getBytecode({ address: escrowHex }),
  ]);
  const bytecodeField = fromSettledResult(bytecodeSettled[0]);

  if (!bytecodeField.ok || !hasContractBytecode(bytecodeField.value)) {
    return evaluateEscrowHealth({
      escrowAddress,
      expectedChainId: platform.chainId,
      expectedOperator: platform.operatorAddress,
      expectedTreasury,
      eurcAddress,
      usdcAddress,
      reads: {
        bytecode: bytecodeField,
        owner: errField("Skipped: no contract bytecode."),
        pendingOwner: errField("Skipped: no contract bytecode."),
        operator: errField("Skipped: no contract bytecode."),
        feeTreasury: errField("Skipped: no contract bytecode."),
        paused: errField("Skipped: no contract bytecode."),
        emergencyUnlockDelay: errField("Skipped: no contract bytecode."),
        eip712Domain: errField("Skipped: no contract bytecode."),
      },
    });
  }

  const specs: MulticallReadSpec[] = [
    { address: escrowHex, abi: ESCROW_READ_ABI, functionName: "owner" },
    { address: escrowHex, abi: ESCROW_READ_ABI, functionName: "pendingOwner" },
    { address: escrowHex, abi: ESCROW_READ_ABI, functionName: "operator" },
    { address: escrowHex, abi: ESCROW_READ_ABI, functionName: "feeTreasury" },
    { address: escrowHex, abi: ESCROW_READ_ABI, functionName: "paused" },
    {
      address: escrowHex,
      abi: ESCROW_READ_ABI,
      functionName: "EMERGENCY_UNLOCK_DELAY",
    },
    { address: escrowHex, abi: ESCROW_READ_ABI, functionName: "eip712Domain" },
  ];

  const validEurc =
    eurcAddress && isValidNonZeroEvmAddress(eurcAddress)
      ? (eurcAddress.trim() as Address)
      : null;
  const validUsdc =
    usdcAddress && isValidNonZeroEvmAddress(usdcAddress)
      ? (usdcAddress.trim() as Address)
      : null;

  let eurcAllowedIdx = -1;
  let eurcBalIdx = -1;
  let eurcDecIdx = -1;
  if (validEurc) {
    eurcAllowedIdx =
      specs.push({
        address: escrowHex,
        abi: ESCROW_READ_ABI,
        functionName: "allowedPaymentTokens",
        args: [validEurc],
      }) - 1;
    eurcBalIdx =
      specs.push({
        address: validEurc,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [escrowHex],
      }) - 1;
    eurcDecIdx =
      specs.push({
        address: validEurc,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  let usdcAllowedIdx = -1;
  let usdcBalIdx = -1;
  let usdcDecIdx = -1;
  if (validUsdc) {
    usdcAllowedIdx =
      specs.push({
        address: escrowHex,
        abi: ESCROW_READ_ABI,
        functionName: "allowedPaymentTokens",
        args: [validUsdc],
      }) - 1;
    usdcBalIdx =
      specs.push({
        address: validUsdc,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [escrowHex],
      }) - 1;
    usdcDecIdx =
      specs.push({
        address: validUsdc,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  const mc = await runMulticall(client, specs);
  const rawDomain = mc[6] as RpcField<
    readonly [Hex, string, string, bigint, Address, Hex, readonly bigint[]]
  >;
  const domainField: RpcField<EscrowEip712Domain> = rawDomain.ok
    ? okField({
        name: rawDomain.value[1],
        version: rawDomain.value[2],
        chainId: rawDomain.value[3],
        verifyingContract: rawDomain.value[4],
      })
    : rawDomain;

  const eurcDec = readFieldNumber(mc, eurcDecIdx, 6);
  const usdcDec = readFieldNumber(mc, usdcDecIdx, 6);

  return evaluateEscrowHealth({
    escrowAddress,
    expectedChainId: platform.chainId,
    expectedOperator: platform.operatorAddress,
    expectedTreasury,
    eurcAddress,
    usdcAddress,
    reads: {
      bytecode: bytecodeField,
      owner: mc[0] as RpcField<string>,
      pendingOwner: mc[1] as RpcField<string>,
      operator: mc[2] as RpcField<string>,
      feeTreasury: mc[3] as RpcField<string>,
      paused: mc[4] as RpcField<boolean>,
      emergencyUnlockDelay: mc[5] as RpcField<number | bigint>,
      eip712Domain: domainField,
      allowedEurc:
        eurcAllowedIdx >= 0
          ? (mc[eurcAllowedIdx] as RpcField<boolean>)
          : undefined,
      allowedUsdc:
        usdcAllowedIdx >= 0
          ? (mc[usdcAllowedIdx] as RpcField<boolean>)
          : undefined,
      eurcBalance:
        eurcBalIdx >= 0 ? (mc[eurcBalIdx] as RpcField<bigint>) : undefined,
      usdcBalance:
        usdcBalIdx >= 0 ? (mc[usdcBalIdx] as RpcField<bigint>) : undefined,
      eurcDecimals: eurcDec,
      usdcDecimals: usdcDec,
    },
  });
}

export async function fetchWalletsHealth(
  platform: PlatformContracts,
): Promise<HealthCheckRow[]> {
  const client = createHealthPublicClient(platform.chainId);
  const treasuryAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.TOOKEN_TREASURY,
  );
  const eurcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_EURC,
  );
  const usdcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_USDC,
  );

  const operatorValid = isValidNonZeroEvmAddress(platform.operatorAddress);
  const operatorHex = operatorValid
    ? (platform.operatorAddress.trim() as Address)
    : zeroAddress;
  const validTreasury =
    treasuryAddress && isValidNonZeroEvmAddress(treasuryAddress)
      ? (treasuryAddress.trim() as Address)
      : null;

  const [ethSettled, latestSettled, pendingSettled, treasuryCodeSettled] =
    await Promise.allSettled([
      operatorValid
        ? client.getBalance({ address: operatorHex })
        : Promise.reject(new Error("Invalid operator address.")),
      operatorValid
        ? client.getTransactionCount({
            address: operatorHex,
            blockTag: "latest",
          })
        : Promise.reject(new Error("Invalid operator address.")),
      operatorValid
        ? client.getTransactionCount({
            address: operatorHex,
            blockTag: "pending",
          })
        : Promise.reject(new Error("Invalid operator address.")),
      validTreasury
        ? client.getBytecode({ address: validTreasury })
        : Promise.resolve(undefined),
    ]);

  const specs: MulticallReadSpec[] = [];
  let eurcBalIdx = -1;
  let eurcDecIdx = -1;
  let usdcBalIdx = -1;
  let usdcDecIdx = -1;

  if (validTreasury && eurcAddress && isValidNonZeroEvmAddress(eurcAddress)) {
    const eurcHex = eurcAddress.trim() as Address;
    eurcBalIdx =
      specs.push({
        address: eurcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [validTreasury],
      }) - 1;
    eurcDecIdx =
      specs.push({
        address: eurcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  if (validTreasury && usdcAddress && isValidNonZeroEvmAddress(usdcAddress)) {
    const usdcHex = usdcAddress.trim() as Address;
    usdcBalIdx =
      specs.push({
        address: usdcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [validTreasury],
      }) - 1;
    usdcDecIdx =
      specs.push({
        address: usdcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  const mc = await runMulticall(client, specs);

  return evaluateWalletsHealth({
    operatorAddress: platform.operatorAddress,
    treasuryAddress,
    operatorEthBalance: fromSettledResult(ethSettled),
    operatorTxCountLatest: fromSettledResult(latestSettled),
    operatorTxCountPending: fromSettledResult(pendingSettled),
    treasuryBytecode: validTreasury
      ? fromSettledResult(treasuryCodeSettled)
      : undefined,
    treasuryEurcBalance:
      eurcBalIdx >= 0 ? (mc[eurcBalIdx] as RpcField<bigint>) : undefined,
    treasuryUsdcBalance:
      usdcBalIdx >= 0 ? (mc[usdcBalIdx] as RpcField<bigint>) : undefined,
    eurcDecimals: readFieldNumber(mc, eurcDecIdx, 6),
    usdcDecimals: readFieldNumber(mc, usdcDecIdx, 6),
  });
}

export type TokenInspectionResult = {
  token: PlatformToken;
  linkedAsset: RealEstate | null;
  identityRegistryAddress: string | null;
  decimals: number;
  rows: HealthCheckRow[];
};

export async function fetchTokenHealth(params: {
  platform: PlatformContracts;
  token: PlatformToken;
  linkedAsset?: RealEstate | null;
}): Promise<TokenInspectionResult> {
  const { platform, token, linkedAsset = null } = params;
  const client = createHealthPublicClient(platform.chainId);
  const tokenHex = token.address.trim() as Address;

  const escrowAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.DVP_ESCROW,
  );
  const sharedIrsAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.SHARED_IRS,
  );
  const claimIssuerAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.CLAIM_ISSUER,
  );
  const eurcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_EURC,
  );
  const usdcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_USDC,
  );

  const validEscrow =
    escrowAddress && isValidNonZeroEvmAddress(escrowAddress)
      ? (escrowAddress.trim() as Address)
      : null;
  const payoutRaw =
    linkedAsset?.configuration?.effective_payout_wallet_address?.trim() || "";
  const validPayout = isValidNonZeroEvmAddress(payoutRaw)
    ? (payoutRaw as Address)
    : null;

  const round1Specs: MulticallReadSpec[] = [
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "name" },
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "symbol" },
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "decimals" },
    {
      address: tokenHex,
      abi: TREX_TOKEN_READ_ABI,
      functionName: "totalSupply",
    },
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "paused" },
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "owner" },
    {
      address: tokenHex,
      abi: TREX_TOKEN_READ_ABI,
      functionName: "isAgent",
      args: [platform.operatorAddress.trim() as Address],
    },
    {
      address: tokenHex,
      abi: TREX_TOKEN_READ_ABI,
      functionName: "identityRegistry",
    },
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "compliance" },
    { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "onchainID" },
  ];

  let escrowAgentIdx = -1;
  let escrowBalIdx = -1;
  if (validEscrow) {
    escrowAgentIdx =
      round1Specs.push({
        address: tokenHex,
        abi: TREX_TOKEN_READ_ABI,
        functionName: "isAgent",
        args: [validEscrow],
      }) - 1;
    escrowBalIdx =
      round1Specs.push({
        address: tokenHex,
        abi: TREX_TOKEN_READ_ABI,
        functionName: "balanceOf",
        args: [validEscrow],
      }) - 1;
  }

  let payoutEurcIdx = -1;
  let eurcDecIdx = -1;
  let payoutUsdcIdx = -1;
  let usdcDecIdx = -1;

  if (validPayout && eurcAddress && isValidNonZeroEvmAddress(eurcAddress)) {
    const eurcHex = eurcAddress.trim() as Address;
    payoutEurcIdx =
      round1Specs.push({
        address: eurcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [validPayout],
      }) - 1;
    eurcDecIdx =
      round1Specs.push({
        address: eurcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  if (validPayout && usdcAddress && isValidNonZeroEvmAddress(usdcAddress)) {
    const usdcHex = usdcAddress.trim() as Address;
    payoutUsdcIdx =
      round1Specs.push({
        address: usdcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [validPayout],
      }) - 1;
    usdcDecIdx =
      round1Specs.push({
        address: usdcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  const r1 = await runMulticall(client, round1Specs);
  const irField = r1[7] as RpcField<string>;
  const validIr =
    irField.ok && isValidNonZeroEvmAddress(irField.value)
      ? (irField.value.trim() as Address)
      : null;

  let identityStorageField: RpcField<string> | undefined;
  let topicsRegistryField: RpcField<string> | undefined;
  let issuersRegistryField: RpcField<string> | undefined;
  let claimTopicsField: RpcField<readonly bigint[]> | undefined;
  let trustedIssuersField: RpcField<readonly string[]> | undefined;
  let claimIssuerTopicsField: RpcField<readonly bigint[]> | undefined;

  if (validIr) {
    const r2 = await runMulticall(client, [
      {
        address: validIr,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "identityStorage",
      },
      {
        address: validIr,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "topicsRegistry",
      },
      {
        address: validIr,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "issuersRegistry",
      },
    ]);
    identityStorageField = r2[0] as RpcField<string>;
    topicsRegistryField = r2[1] as RpcField<string>;
    issuersRegistryField = r2[2] as RpcField<string>;

    const r3Specs: MulticallReadSpec[] = [];
    let topicsIdx = -1;
    let issuersIdx = -1;
    let issuerTopicsIdx = -1;

    if (
      topicsRegistryField.ok &&
      isValidNonZeroEvmAddress(topicsRegistryField.value)
    ) {
      topicsIdx =
        r3Specs.push({
          address: topicsRegistryField.value.trim() as Address,
          abi: CLAIM_TOPICS_REGISTRY_READ_ABI,
          functionName: "getClaimTopics",
        }) - 1;
    }

    if (
      issuersRegistryField.ok &&
      isValidNonZeroEvmAddress(issuersRegistryField.value)
    ) {
      const tirAddr = issuersRegistryField.value.trim() as Address;
      issuersIdx =
        r3Specs.push({
          address: tirAddr,
          abi: TRUSTED_ISSUERS_REGISTRY_READ_ABI,
          functionName: "getTrustedIssuers",
        }) - 1;
      if (claimIssuerAddress && isValidNonZeroEvmAddress(claimIssuerAddress)) {
        issuerTopicsIdx =
          r3Specs.push({
            address: tirAddr,
            abi: TRUSTED_ISSUERS_REGISTRY_READ_ABI,
            functionName: "getTrustedIssuerClaimTopics",
            args: [claimIssuerAddress.trim() as Address],
          }) - 1;
      }
    }

    if (r3Specs.length > 0) {
      const r3 = await runMulticall(client, r3Specs);
      if (topicsIdx >= 0) {
        claimTopicsField = r3[topicsIdx] as RpcField<readonly bigint[]>;
      }
      if (issuersIdx >= 0) {
        trustedIssuersField = r3[issuersIdx] as RpcField<readonly string[]>;
      }
      if (issuerTopicsIdx >= 0) {
        claimIssuerTopicsField = r3[issuerTopicsIdx] as RpcField<
          readonly bigint[]
        >;
      }
    }
  }

  const decimalsField = r1[2] as RpcField<number>;
  const resolvedDecimals = decimalsField.ok ? Number(decimalsField.value) : 0;

  const rows = evaluateTokenHealth({
    token,
    escrowAddress,
    operatorAddress: platform.operatorAddress,
    sharedIrsAddress,
    claimIssuerAddress,
    linkedAsset,
    reads: {
      name: r1[0] as RpcField<string>,
      symbol: r1[1] as RpcField<string>,
      decimals: decimalsField,
      totalSupply: r1[3] as RpcField<bigint>,
      paused: r1[4] as RpcField<boolean>,
      owner: r1[5] as RpcField<string>,
      isOperatorAgent: r1[6] as RpcField<boolean>,
      identityRegistry: irField,
      compliance: r1[8] as RpcField<string>,
      onchainID: r1[9] as RpcField<string>,
      isEscrowAgent:
        escrowAgentIdx >= 0
          ? (r1[escrowAgentIdx] as RpcField<boolean>)
          : undefined,
      escrowTokenBalance:
        escrowBalIdx >= 0 ? (r1[escrowBalIdx] as RpcField<bigint>) : undefined,
      identityStorage: identityStorageField,
      topicsRegistry: topicsRegistryField,
      claimTopics: claimTopicsField,
      issuersRegistry: issuersRegistryField,
      trustedIssuers: trustedIssuersField,
      claimIssuerTopics: claimIssuerTopicsField,
      payoutEurcBalance:
        payoutEurcIdx >= 0
          ? (r1[payoutEurcIdx] as RpcField<bigint>)
          : undefined,
      payoutUsdcBalance:
        payoutUsdcIdx >= 0
          ? (r1[payoutUsdcIdx] as RpcField<bigint>)
          : undefined,
      eurcDecimals: readFieldNumber(r1, eurcDecIdx, 6),
      usdcDecimals: readFieldNumber(r1, usdcDecIdx, 6),
    },
  });

  return {
    token,
    linkedAsset,
    identityRegistryAddress: validIr,
    decimals: resolvedDecimals,
    rows,
  };
}

export async function fetchInvestorHealth(params: {
  platform: PlatformContracts;
  token: PlatformToken;
  walletAddress: string;
}): Promise<HealthCheckRow[]> {
  const { platform, token } = params;
  const walletHex = params.walletAddress.trim() as Address;
  const tokenHex = token.address.trim() as Address;
  const client = createHealthPublicClient(platform.chainId);

  const eurcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_EURC,
  );
  const usdcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_USDC,
  );

  const [ethSettled, tokenR1] = await Promise.all([
    Promise.allSettled([client.getBalance({ address: walletHex })]),
    runMulticall(client, [
      {
        address: tokenHex,
        abi: TREX_TOKEN_READ_ABI,
        functionName: "identityRegistry",
      },
      { address: tokenHex, abi: TREX_TOKEN_READ_ABI, functionName: "decimals" },
      {
        address: tokenHex,
        abi: TREX_TOKEN_READ_ABI,
        functionName: "balanceOf",
        args: [walletHex],
      },
      {
        address: tokenHex,
        abi: TREX_TOKEN_READ_ABI,
        functionName: "isFrozen",
        args: [walletHex],
      },
      {
        address: tokenHex,
        abi: TREX_TOKEN_READ_ABI,
        functionName: "getFrozenTokens",
        args: [walletHex],
      },
    ]),
  ]);

  const irField = tokenR1[0] as RpcField<string>;
  const decField = tokenR1[1] as RpcField<number>;
  const tokenDecimals = decField.ok ? Number(decField.value) : 0;

  const r2Specs: MulticallReadSpec[] = [];
  let containsIdx = -1;
  let identityIdx = -1;
  let countryIdx = -1;
  let verifiedIdx = -1;

  if (irField.ok && isValidNonZeroEvmAddress(irField.value)) {
    const irHex = irField.value.trim() as Address;
    containsIdx =
      r2Specs.push({
        address: irHex,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "contains",
        args: [walletHex],
      }) - 1;
    identityIdx =
      r2Specs.push({
        address: irHex,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "identity",
        args: [walletHex],
      }) - 1;
    countryIdx =
      r2Specs.push({
        address: irHex,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "investorCountry",
        args: [walletHex],
      }) - 1;
    verifiedIdx =
      r2Specs.push({
        address: irHex,
        abi: IDENTITY_REGISTRY_READ_ABI,
        functionName: "isVerified",
        args: [walletHex],
      }) - 1;
  }

  let eurcBalIdx = -1;
  let eurcDecIdx = -1;
  let usdcBalIdx = -1;
  let usdcDecIdx = -1;

  if (eurcAddress && isValidNonZeroEvmAddress(eurcAddress)) {
    const eurcHex = eurcAddress.trim() as Address;
    eurcBalIdx =
      r2Specs.push({
        address: eurcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [walletHex],
      }) - 1;
    eurcDecIdx =
      r2Specs.push({
        address: eurcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  if (usdcAddress && isValidNonZeroEvmAddress(usdcAddress)) {
    const usdcHex = usdcAddress.trim() as Address;
    usdcBalIdx =
      r2Specs.push({
        address: usdcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "balanceOf",
        args: [walletHex],
      }) - 1;
    usdcDecIdx =
      r2Specs.push({
        address: usdcHex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      }) - 1;
  }

  const r2 = await runMulticall(client, r2Specs);
  const irErr = !irField.ok
    ? irField.error
    : "Token identityRegistry() returned 0x0.";

  return evaluateInvestorHealth({
    walletAddress: walletHex,
    tokenSymbol: token.symbol,
    tokenDecimals,
    contains:
      containsIdx >= 0
        ? (r2[containsIdx] as RpcField<boolean>)
        : errField(irErr),
    identity:
      identityIdx >= 0
        ? (r2[identityIdx] as RpcField<string>)
        : errField(irErr),
    investorCountry:
      countryIdx >= 0 ? (r2[countryIdx] as RpcField<number>) : errField(irErr),
    isVerified:
      verifiedIdx >= 0
        ? (r2[verifiedIdx] as RpcField<boolean>)
        : errField(irErr),
    tokenBalance: tokenR1[2] as RpcField<bigint>,
    isFrozen: tokenR1[3] as RpcField<boolean>,
    frozenTokens: tokenR1[4] as RpcField<bigint>,
    eurcBalance:
      eurcBalIdx >= 0 ? (r2[eurcBalIdx] as RpcField<bigint>) : undefined,
    usdcBalance:
      usdcBalIdx >= 0 ? (r2[usdcBalIdx] as RpcField<bigint>) : undefined,
    eurcDecimals: readFieldNumber(r2, eurcDecIdx, 6),
    usdcDecimals: readFieldNumber(r2, usdcDecIdx, 6),
    ethBalance: fromSettledResult(ethSettled[0]),
  });
}

export async function fetchDvpOrderOnChain(params: {
  platform: PlatformContracts;
  orderRef: string;
  backendOrder?: RpcField<IssuanceOrder>;
}): Promise<HealthCheckRow[]> {
  const { platform } = params;
  const orderRef = params.orderRef.trim();
  const orderKey = computeOrderKey(orderRef);
  const escrowAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.DVP_ESCROW,
  );

  if (!escrowAddress || !isValidNonZeroEvmAddress(escrowAddress)) {
    return [
      {
        id: "order-escrow-missing",
        label: "Escrow contract (DVP_ESCROW)",
        value: "Not deployed",
        expected: "Non-zero contract address",
        status: "warning",
        message: "DVP_ESCROW is absent from blk.contract_role.",
      },
    ];
  }

  const client = createHealthPublicClient(platform.chainId);
  const escrowHex = escrowAddress.trim() as Address;
  const mc = await runMulticall(client, [
    {
      address: escrowHex,
      abi: ESCROW_READ_ABI,
      functionName: "getDeposit",
      args: [orderKey],
    },
    {
      address: escrowHex,
      abi: ESCROW_READ_ABI,
      functionName: "EMERGENCY_UNLOCK_DELAY",
    },
  ]);

  const rawDep = mc[0] as RpcField<{
    payer: Address;
    securityToken: Address;
    paymentToken: Address;
    payoutWallet: Address;
    sharesAmount: bigint;
    grossAmount: bigint;
    feeAmount: bigint;
    depositedAt: number | bigint;
    status: number;
  }>;

  if (!rawDep.ok) {
    return evaluateDvpOrderHealth({
      orderRef,
      orderKey,
      deposit: rawDep,
      backendOrder: params.backendOrder,
    });
  }

  const delaySeconds = mc[1]?.ok
    ? Number(mc[1].value)
    : EMERGENCY_RECLAIM_DELAY_SECONDS;
  const dep = rawDep.value;

  let paymentDecimals = 6;
  let paymentSymbol = "units";
  let securityDecimals = 0;
  let securitySymbol = "shares";

  if (Number(dep.status) !== ESCROW_DEPOSIT_STATUS.NONE) {
    const metaSpecs: MulticallReadSpec[] = [];
    let payDecIdx = -1;
    let paySymIdx = -1;
    let secDecIdx = -1;
    let secSymIdx = -1;

    if (isValidNonZeroEvmAddress(dep.paymentToken)) {
      payDecIdx =
        metaSpecs.push({
          address: dep.paymentToken,
          abi: EIP3009_STABLECOIN_READ_ABI,
          functionName: "decimals",
        }) - 1;
      paySymIdx =
        metaSpecs.push({
          address: dep.paymentToken,
          abi: EIP3009_STABLECOIN_READ_ABI,
          functionName: "symbol",
        }) - 1;
    }

    if (isValidNonZeroEvmAddress(dep.securityToken)) {
      secDecIdx =
        metaSpecs.push({
          address: dep.securityToken,
          abi: TREX_TOKEN_READ_ABI,
          functionName: "decimals",
        }) - 1;
      secSymIdx =
        metaSpecs.push({
          address: dep.securityToken,
          abi: TREX_TOKEN_READ_ABI,
          functionName: "symbol",
        }) - 1;
    }

    if (metaSpecs.length > 0) {
      const meta = await runMulticall(client, metaSpecs);
      paymentDecimals = readFieldNumber(meta, payDecIdx, paymentDecimals);
      paymentSymbol = readFieldString(meta, paySymIdx, paymentSymbol);
      securityDecimals = readFieldNumber(meta, secDecIdx, securityDecimals);
      securitySymbol = readFieldString(meta, secSymIdx, securitySymbol);
    }
  }

  return evaluateDvpOrderHealth({
    orderRef,
    orderKey,
    deposit: okField({
      payer: dep.payer,
      securityToken: dep.securityToken,
      paymentToken: dep.paymentToken,
      payoutWallet: dep.payoutWallet,
      sharesAmount: dep.sharesAmount,
      grossAmount: dep.grossAmount,
      feeAmount: dep.feeAmount,
      depositedAt: Number(dep.depositedAt),
      status: Number(dep.status),
      unlockDelaySeconds: delaySeconds,
    }),
    paymentDecimals,
    paymentSymbol,
    securityDecimals,
    securitySymbol,
    backendOrder: params.backendOrder,
  });
}

export async function fetchStablecoinsHealth(
  platform: PlatformContracts,
): Promise<HealthCheckRow[]> {
  const eurcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_EURC,
  );
  const usdcAddress = findPlatformContract(
    platform.contracts,
    CONTRACT_ROLE_NAMES.STABLECOIN_USDC,
  );
  const client = createHealthPublicClient(platform.chainId);

  const inspectOne = async (
    roleName: string,
    expectedSymbol: string,
    address: string | null,
  ): Promise<HealthCheckRow[]> => {
    if (!address || !isValidNonZeroEvmAddress(address)) {
      return evaluateStablecoinHealth({ roleName, expectedSymbol, address });
    }
    const hex = address.trim() as Address;
    const [codeSettled] = await Promise.allSettled([
      client.getBytecode({ address: hex }),
    ]);
    const bytecode = fromSettledResult(codeSettled);
    if (!bytecode.ok || !hasContractBytecode(bytecode.value)) {
      return evaluateStablecoinHealth({
        roleName,
        expectedSymbol,
        address,
        reads: {
          bytecode,
          name: errField("Skipped: no contract bytecode."),
          symbol: errField("Skipped: no contract bytecode."),
          decimals: errField("Skipped: no contract bytecode."),
          version: errField("Skipped: no contract bytecode."),
        },
      });
    }
    const mc = await runMulticall(client, [
      { address: hex, abi: EIP3009_STABLECOIN_READ_ABI, functionName: "name" },
      {
        address: hex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "symbol",
      },
      {
        address: hex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "decimals",
      },
      {
        address: hex,
        abi: EIP3009_STABLECOIN_READ_ABI,
        functionName: "version",
      },
    ]);
    return evaluateStablecoinHealth({
      roleName,
      expectedSymbol,
      address,
      reads: {
        bytecode,
        name: mc[0] as RpcField<string>,
        symbol: mc[1] as RpcField<string>,
        decimals: mc[2] as RpcField<number>,
        version: mc[3] as RpcField<string>,
      },
    });
  };

  const [eurcRows, usdcRows] = await Promise.all([
    inspectOne(CONTRACT_ROLE_NAMES.STABLECOIN_EURC, "EURC", eurcAddress),
    inspectOne(CONTRACT_ROLE_NAMES.STABLECOIN_USDC, "USDC", usdcAddress),
  ]);

  return [...eurcRows, ...usdcRows];
}

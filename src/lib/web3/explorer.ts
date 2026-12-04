import type { ExplorerKind } from "@/lib/format";

export const BASE_MAINNET_CHAIN_ID = 8453;
export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const LOCAL_HARDHAT_CHAIN_ID = 31337;

const PLATFORM_CHAIN_STORAGE_KEY = "tooken:platform-chain-id";

const EXPLORER_BASES: Record<number, { url: string; name: string }> = {
  [BASE_MAINNET_CHAIN_ID]: {
    url: "https://basescan.org",
    name: "BaseScan",
  },
  [BASE_SEPOLIA_CHAIN_ID]: {
    url: "https://sepolia.basescan.org",
    name: "BaseScan Sepolia",
  },
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export function parseChainId(
  raw: string | number | null | undefined,
): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const n =
    typeof raw === "number" ? raw : Number.parseInt(String(raw).trim(), 10);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function getConfiguredChainId(): number | undefined {
  return parseChainId(process.env.NEXT_PUBLIC_CHAIN_ID);
}

export function rememberPlatformChainId(
  chainId: number | null | undefined,
): void {
  const parsed = parseChainId(chainId);
  if (!parsed || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PLATFORM_CHAIN_STORAGE_KEY, String(parsed));
  } catch {
    // Storage may be blocked in restricted browsing contexts.
  }
}

export function readRememberedPlatformChainId(): number | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return parseChainId(
      window.localStorage.getItem(PLATFORM_CHAIN_STORAGE_KEY),
    );
  } catch {
    return undefined;
  }
}

/**
 * Resolves the chain ID to use for block explorer links. Explicit values take
 * precedence over the backend-reported chain remembered during checkout, then
 * the build-time environment variable.
 */
export function resolveExplorerChainId(
  explicitChainId?: number | null,
): number | undefined {
  if (explicitChainId !== undefined && explicitChainId !== null) {
    return parseChainId(explicitChainId);
  }
  return readRememberedPlatformChainId() ?? getConfiguredChainId();
}

export function getExplorerName(
  chainId: number | null | undefined,
): string | null {
  const id = parseChainId(chainId);
  return id ? (EXPLORER_BASES[id]?.name ?? null) : null;
}

export function getChainLabel(chainId: number | null | undefined): string {
  const id = parseChainId(chainId);
  if (id === BASE_MAINNET_CHAIN_ID) return "Base";
  if (id === BASE_SEPOLIA_CHAIN_ID) return "Base Sepolia";
  if (id === LOCAL_HARDHAT_CHAIN_ID) return "Localhost (31337)";
  return id ? `Chain #${id}` : "Unknown network";
}

export function getExplorerTxUrl(
  chainId: number | null | undefined,
  txHash: string | null | undefined,
): string | null {
  const id = parseChainId(chainId);
  const base = id ? EXPLORER_BASES[id]?.url : undefined;
  if (!base || !txHash) return null;
  const trimmed = txHash.trim();
  return TX_HASH_RE.test(trimmed) ? `${base}/tx/${trimmed}` : null;
}

export function getExplorerAddressUrl(
  chainId: number | null | undefined,
  address: string | null | undefined,
): string | null {
  const id = parseChainId(chainId);
  const base = id ? EXPLORER_BASES[id]?.url : undefined;
  if (!base || !address) return null;
  const trimmed = address.trim();
  return ADDRESS_RE.test(trimmed) ? `${base}/address/${trimmed}` : null;
}

export function getExplorerUrl(
  chainId: number | null | undefined,
  value: string | null | undefined,
  kind?: ExplorerKind,
): string | null {
  if (!value || kind === "none") return null;
  if (kind === "address") return getExplorerAddressUrl(chainId, value);
  if (kind === "tx") return getExplorerTxUrl(chainId, value);
  const trimmed = value.trim();
  if (ADDRESS_RE.test(trimmed)) return getExplorerAddressUrl(chainId, trimmed);
  if (TX_HASH_RE.test(trimmed)) return getExplorerTxUrl(chainId, trimmed);
  return null;
}

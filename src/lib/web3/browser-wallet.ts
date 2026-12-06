"use client";

import { useCallback, useEffect, useState } from "react";
import { erc20Abi, type Hex } from "viem";
import type { Connector } from "wagmi";
import {
  connect,
  disconnect,
  getAccount,
  getConnectors,
  readContract,
  signMessage,
  signTypedData,
  switchChain,
  waitForTransactionReceipt,
  watchAccount,
  watchConnectors,
  writeContract,
} from "wagmi/actions";
import type { IssuanceOrderPaymentQuote } from "@/lib/api/types";
import { wagmiConfig } from "./config";
import {
  buildDirectDepositArgs,
  buildEip3009TypedData,
  computeOrderKey,
  TOOKEN_DVP_ESCROW_ABI,
} from "./dvp";

export type ConnectedWalletState = {
  address?: Hex;
  chainId?: number;
  connectorName?: string;
  isConnected: boolean;
  isConnecting: boolean;
  connectors: readonly Connector[];
};

const MOBILE_USER_AGENT_RE = /Android|iPhone|iPad|iPod|IEMobile|Opera Mini/i;

export function hasInjectedEthereumProvider(
  win: unknown = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!win || typeof win !== "object") return false;
  return Boolean((win as { ethereum?: unknown }).ethereum);
}

export function isMetaMaskOnlyEthereumProvider(
  win: unknown = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!win || typeof win !== "object") return false;
  const eth = (
    win as {
      ethereum?: {
        isMetaMask?: boolean;
        isRabby?: boolean;
        isBraveWallet?: boolean;
        isCoinbaseWallet?: boolean;
        isTrust?: boolean;
        isPhantom?: boolean;
      };
    }
  ).ethereum;
  return Boolean(
    eth?.isMetaMask &&
      !eth.isRabby &&
      !eth.isBraveWallet &&
      !eth.isCoinbaseWallet &&
      !eth.isTrust &&
      !eth.isPhantom,
  );
}

export function isMobileUserAgent(
  userAgent: string | undefined = typeof navigator !== "undefined"
    ? navigator.userAgent
    : undefined,
): boolean {
  return Boolean(userAgent && MOBILE_USER_AGENT_RE.test(userAgent));
}

/**
 * Builds a MetaMask Mobile universal link that opens the target page inside
 * MetaMask's built-in dApp browser (`https://metamask.app.link/dapp/<host><path>`).
 * Returns `null` for loopback hosts that are unreachable from a phone.
 */
export function buildMetaMaskDappDeepLink(
  href: string | undefined = typeof window !== "undefined"
    ? window.location.href
    : undefined,
): string | null {
  if (!href) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]"
    ) {
      return null;
    }
    return `https://metamask.app.link/dapp/${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * Hides the bare fallback `injected` connector when `window.ethereum` does not
 * exist (such as mobile Safari/Chrome), avoiding `ProviderNotFoundError`, and
 * deduplicates connectors when EIP-6963 already surfaces the same wallet.
 */
export function filterAvailableConnectors<
  T extends Pick<Connector, "id" | "name">,
>(
  allConnectors: readonly T[],
  options?: {
    hasInjected?: boolean;
    injectedIsMetaMaskOnly?: boolean;
  },
): T[] {
  const hasInjected = options?.hasInjected ?? hasInjectedEthereumProvider();
  const injectedIsMetaMaskOnly =
    options?.injectedIsMetaMaskOnly ?? isMetaMaskOnlyEthereumProvider();

  const hasNamedMetaMask = allConnectors.some(
    (c) => c.id !== "injected" && /metamask/i.test(c.name),
  );
  const seenNames = new Set<string>();
  const result: T[] = [];

  for (const connector of allConnectors) {
    if (connector.id === "injected") {
      if (!hasInjected) continue;
      if (injectedIsMetaMaskOnly && hasNamedMetaMask) continue;
    }
    const normalizedName = connector.name.trim().toLowerCase();
    if (seenNames.has(normalizedName)) continue;
    seenNames.add(normalizedName);
    result.push(connector);
  }

  return result;
}

export function isProviderNotFoundError(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? "";
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return (
    name === "ProviderNotFoundError" || /provider not found/i.test(message)
  );
}

export function formatWalletConnectionError(
  error: unknown,
  fallback = "Wallet connection failed.",
): string {
  if (isProviderNotFoundError(error)) {
    return "No wallet extension was detected in this browser. Choose MetaMask or Coinbase Wallet to open your mobile wallet app, or open this page inside the MetaMask browser.";
  }
  const code = (error as { code?: number })?.code;
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (
    code === 4001 ||
    /user rejected|user denied|rejected the request|cancelled/i.test(raw)
  ) {
    return "Connection request was cancelled in your wallet.";
  }
  const firstLine = raw
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || fallback;
}

/**
 * Subscribes to the active wagmi account and available connectors directly from
 * `wagmiConfig`, working identically inside `<WagmiProvider>` and in isolated
 * unit tests that mount pages without global providers.
 */
export function useBrowserWallet() {
  const [account, setAccount] = useState(() => getAccount(wagmiConfig));
  const [rawConnectors, setRawConnectors] = useState<readonly Connector[]>(() =>
    getConnectors(wagmiConfig),
  );
  const [clientEnv, setClientEnv] = useState<{
    mounted: boolean;
    hasInjected: boolean;
    isMobile: boolean;
    metaMaskDeepLink: string | null;
  }>({
    mounted: false,
    hasInjected: false,
    isMobile: false,
    metaMaskDeepLink: null,
  });

  useEffect(() => {
    setAccount(getAccount(wagmiConfig));
    setRawConnectors(getConnectors(wagmiConfig));
    setClientEnv({
      mounted: true,
      hasInjected: hasInjectedEthereumProvider(),
      isMobile: isMobileUserAgent(),
      metaMaskDeepLink: buildMetaMaskDappDeepLink(),
    });
    const unwatchAccount = watchAccount(wagmiConfig, {
      onChange: (next) => setAccount(next),
    });
    const unwatchConnectors = watchConnectors(wagmiConfig, {
      onChange: (next) => setRawConnectors(next),
    });
    return () => {
      unwatchAccount();
      unwatchConnectors();
    };
  }, []);

  const connectors = filterAvailableConnectors(rawConnectors, {
    hasInjected: clientEnv.mounted ? clientEnv.hasInjected : false,
  });
  const isMobileWithoutInjected =
    clientEnv.mounted && clientEnv.isMobile && !clientEnv.hasInjected;

  const connectConnector = useCallback(async (connector: Connector) => {
    // Inside older MetaMask Mobile in-app browsers that inject window.ethereum
    // without announcing EIP-6963, route directly to the injected connector
    // rather than opening an external deep link.
    const effectiveConnector =
      connector.id === "metaMaskSDK" && isMetaMaskOnlyEthereumProvider()
        ? (getConnectors(wagmiConfig).find((c) => c.id === "injected") ??
          connector)
        : connector;

    const res = await connect(wagmiConfig, { connector: effectiveConnector });
    return {
      address: res.accounts[0] as Hex | undefined,
      chainId: res.chainId,
      connectorName: connector.name,
    };
  }, []);

  const disconnectWallet = useCallback(async () => {
    await disconnect(wagmiConfig);
  }, []);

  const ensureChain = useCallback(async (targetChainId: number) => {
    const current = getAccount(wagmiConfig);
    if (current.chainId === targetChainId) return;
    await switchChain(wagmiConfig, {
      chainId: targetChainId as (typeof wagmiConfig)["chains"][number]["id"],
    });
  }, []);

  const signPersonalChallenge = useCallback(
    async (params: { account: Hex; message: string }): Promise<Hex> => {
      return signMessage(wagmiConfig, {
        account: params.account,
        message: params.message,
      });
    },
    [],
  );

  const signEip3009Authorization = useCallback(
    async (quoteData: IssuanceOrderPaymentQuote): Promise<Hex> => {
      const typed = buildEip3009TypedData(quoteData);
      return signTypedData(wagmiConfig, typed);
    },
    [],
  );

  return {
    address: account.address as Hex | undefined,
    chainId: account.chainId,
    connectorName: account.connector?.name,
    isConnected: account.isConnected && !!account.address,
    isConnecting: account.isConnecting || account.isReconnecting,
    connectors,
    isMobileWithoutInjected,
    metaMaskDeepLink: clientEnv.metaMaskDeepLink,
    connectConnector,
    disconnectWallet,
    ensureChain,
    signPersonalChallenge,
    signEip3009Authorization,
  };
}

export async function readErc20Balance(params: {
  chainId: number;
  tokenAddress: Hex;
  ownerAddress: Hex;
}): Promise<bigint> {
  return readContract(wagmiConfig, {
    chainId: params.chainId as (typeof wagmiConfig)["chains"][number]["id"],
    address: params.tokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [params.ownerAddress],
  });
}

export async function readErc20Allowance(params: {
  chainId: number;
  tokenAddress: Hex;
  ownerAddress: Hex;
  spenderAddress: Hex;
}): Promise<bigint> {
  return readContract(wagmiConfig, {
    chainId: params.chainId as (typeof wagmiConfig)["chains"][number]["id"],
    address: params.tokenAddress,
    abi: erc20Abi,
    functionName: "allowance",
    args: [params.ownerAddress, params.spenderAddress],
  });
}

export async function approveErc20AndWait(params: {
  chainId: number;
  account: Hex;
  tokenAddress: Hex;
  spenderAddress: Hex;
  amount: bigint;
}): Promise<Hex> {
  const hash = await writeContract(wagmiConfig, {
    chainId: params.chainId as (typeof wagmiConfig)["chains"][number]["id"],
    account: params.account,
    address: params.tokenAddress,
    abi: erc20Abi,
    functionName: "approve",
    args: [params.spenderAddress, params.amount],
  });
  await waitForTransactionReceipt(wagmiConfig, {
    chainId: params.chainId as (typeof wagmiConfig)["chains"][number]["id"],
    hash,
  });
  return hash;
}

export async function executeDirectEscrowDepositAndWait(
  quoteData: IssuanceOrderPaymentQuote,
): Promise<Hex> {
  const args = buildDirectDepositArgs(quoteData);
  const hash = await writeContract(wagmiConfig, {
    chainId: quoteData.chainId as (typeof wagmiConfig)["chains"][number]["id"],
    account: quoteData.quote.payer as Hex,
    address: quoteData.escrowAddress as Hex,
    abi: TOOKEN_DVP_ESCROW_ABI,
    functionName: "deposit",
    args,
  });
  await waitForTransactionReceipt(wagmiConfig, {
    chainId: quoteData.chainId as (typeof wagmiConfig)["chains"][number]["id"],
    hash,
  });
  return hash;
}

export type EscrowOnChainDeposit = {
  payer: Hex;
  securityToken: Hex;
  paymentToken: Hex;
  payoutWallet: Hex;
  sharesAmount: bigint;
  grossAmount: bigint;
  feeAmount: bigint;
  depositedAt: number;
  status: number;
  unlockDelaySeconds: number;
};

export async function readEscrowDeposit(params: {
  chainId: number;
  escrowAddress: Hex;
  orderRef: string;
}): Promise<EscrowOnChainDeposit> {
  const orderKey = computeOrderKey(params.orderRef);
  const chainId =
    params.chainId as (typeof wagmiConfig)["chains"][number]["id"];
  const [deposit, delay] = await Promise.all([
    readContract(wagmiConfig, {
      chainId,
      address: params.escrowAddress,
      abi: TOOKEN_DVP_ESCROW_ABI,
      functionName: "getDeposit",
      args: [orderKey],
    }),
    readContract(wagmiConfig, {
      chainId,
      address: params.escrowAddress,
      abi: TOOKEN_DVP_ESCROW_ABI,
      functionName: "EMERGENCY_UNLOCK_DELAY",
    }).catch(() => 72 * 3600),
  ]);

  return {
    payer: deposit.payer,
    securityToken: deposit.securityToken,
    paymentToken: deposit.paymentToken,
    payoutWallet: deposit.payoutWallet,
    sharesAmount: deposit.sharesAmount,
    grossAmount: deposit.grossAmount,
    feeAmount: deposit.feeAmount,
    depositedAt: Number(deposit.depositedAt),
    status: Number(deposit.status),
    unlockDelaySeconds: Number(delay),
  };
}

export async function executeEmergencyReclaimAndWait(params: {
  chainId: number;
  escrowAddress: Hex;
  account: Hex;
  orderRef: string;
}): Promise<Hex> {
  const orderKey = computeOrderKey(params.orderRef);
  const chainId =
    params.chainId as (typeof wagmiConfig)["chains"][number]["id"];
  const hash = await writeContract(wagmiConfig, {
    chainId,
    account: params.account,
    address: params.escrowAddress,
    abi: TOOKEN_DVP_ESCROW_ABI,
    functionName: "emergencyReclaim",
    args: [orderKey],
  });
  await waitForTransactionReceipt(wagmiConfig, {
    chainId,
    hash,
  });
  return hash;
}

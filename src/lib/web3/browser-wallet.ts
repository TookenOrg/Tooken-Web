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

/**
 * Subscribes to the active wagmi account and available connectors directly from
 * `wagmiConfig`, working identically inside `<WagmiProvider>` and in isolated
 * unit tests that mount pages without global providers.
 */
export function useBrowserWallet() {
  const [account, setAccount] = useState(() => getAccount(wagmiConfig));
  const [connectors, setConnectors] = useState<readonly Connector[]>(() =>
    getConnectors(wagmiConfig),
  );

  useEffect(() => {
    setAccount(getAccount(wagmiConfig));
    setConnectors(getConnectors(wagmiConfig));
    const unwatchAccount = watchAccount(wagmiConfig, {
      onChange: (next) => setAccount(next),
    });
    const unwatchConnectors = watchConnectors(wagmiConfig, {
      onChange: (next) => setConnectors(next),
    });
    return () => {
      unwatchAccount();
      unwatchConnectors();
    };
  }, []);

  const connectConnector = useCallback(async (connector: Connector) => {
    const res = await connect(wagmiConfig, { connector });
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

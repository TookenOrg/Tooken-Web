"use client";

import { base, baseSepolia, hardhat } from "viem/chains";
import { type CreateConnectorFn, createConfig, http } from "wagmi";
import {
  coinbaseWallet,
  injected,
  metaMask,
  walletConnect,
} from "wagmi/connectors";

export const SUPPORTED_CHAINS = [base, baseSepolia, hardhat] as const;

function buildConnectors(): CreateConnectorFn[] {
  const dappOrigin =
    typeof window !== "undefined" ? window.location.origin : undefined;

  const connectors: CreateConnectorFn[] = [
    metaMask({
      dapp: {
        name: "Tooken",
        ...(dappOrigin ? { url: dappOrigin } : {}),
      },
    }),
    injected(),
    coinbaseWallet({
      appName: "Tooken",
    }),
  ];

  const wcProjectId = process.env.WALLETCONNECT_PROJECT_ID?.trim();
  if (wcProjectId) {
    connectors.push(
      walletConnect({
        projectId: wcProjectId,
        showQrModal: true,
      }),
    );
  }

  return connectors;
}

export function createWagmiConfig() {
  const baseRpc = process.env.BASE_RPC_URL?.trim() || undefined;
  const baseSepoliaRpc = process.env.BASE_SEPOLIA_RPC_URL?.trim() || undefined;
  const localRpc = process.env.LOCAL_RPC_URL?.trim() || undefined;

  return createConfig({
    chains: SUPPORTED_CHAINS,
    connectors: buildConnectors(),
    ssr: true,
    transports: {
      [base.id]: http(baseRpc),
      [baseSepolia.id]: http(baseSepoliaRpc),
      [hardhat.id]: http(localRpc),
    },
  });
}

export const wagmiConfig = createWagmiConfig();

"use client";

import { base, baseSepolia, hardhat } from "viem/chains";
import { type CreateConnectorFn, createConfig, http } from "wagmi";
import { coinbaseWallet, injected, walletConnect } from "wagmi/connectors";

export const SUPPORTED_CHAINS = [base, baseSepolia, hardhat] as const;

function buildConnectors(): CreateConnectorFn[] {
  const connectors: CreateConnectorFn[] = [
    injected(),
    coinbaseWallet({
      appName: "Tooken",
    }),
  ];

  const wcProjectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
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
  const baseRpc = process.env.NEXT_PUBLIC_BASE_RPC_URL?.trim() || undefined;
  const baseSepoliaRpc =
    process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL?.trim() || undefined;
  const localRpc = process.env.NEXT_PUBLIC_LOCAL_RPC_URL?.trim() || undefined;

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

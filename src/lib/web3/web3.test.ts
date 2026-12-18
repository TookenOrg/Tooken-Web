import {
  encodeFunctionData,
  keccak256,
  toBytes,
  toFunctionSelector,
} from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssuanceOrderPaymentQuote } from "@/lib/api/types";
import {
  buildMetaMaskDappDeepLink,
  filterAvailableConnectors,
  formatWalletConnectionError,
  isMetaMaskOnlyEthereumProvider,
  isMobileUserAgent,
  isProviderNotFoundError,
} from "./browser-wallet";
import { createWagmiConfig } from "./config";
import {
  buildDirectDepositArgs,
  buildEip3009TypedData,
  buildSubmitAuthorizationPayload,
  computeOrderKey,
  EMERGENCY_RECLAIM_DELAY_SECONDS,
  ESCROW_DEPOSIT_STATUS,
  evaluateEmergencyReclaim,
  formatTokenUnits,
  isValidNonZeroEvmAddress,
  parseBaseUnits,
  resolveEscrowAddress,
  TOOKEN_DVP_ESCROW_ABI,
} from "./dvp";
import {
  getExplorerAddressUrl,
  getExplorerTxUrl,
  getExplorerUrl,
  rememberPlatformChainId,
  resolveExplorerChainId,
} from "./explorer";

const SAMPLE_PAYER = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
const SAMPLE_ESCROW = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const SAMPLE_EURC = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const SAMPLE_SECURITY = "0xCafac3dD18aC6c6e92c921884f9E4176737C052c";
const SAMPLE_PAYOUT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const SAMPLE_TX =
  "0x8f4e2a0c1d3b5e7a9f0c2d4e6b8a0c1d3e5f7a9b1c3d5e7f9a0b2c4d6e8f0a1b";

function sampleQuote(): IssuanceOrderPaymentQuote {
  const orderRef = "ORD-20261204-ABCD12";
  const orderKey = computeOrderKey(orderRef);
  return {
    orderRef,
    chainId: 84532,
    escrowAddress: SAMPLE_ESCROW,
    totalAmount: "1020000000",
    paymentToken: {
      address: SAMPLE_EURC,
      symbol: "EURC",
      name: "Euro Coin",
      version: "2",
      decimals: 6,
    },
    quote: {
      orderKey,
      payer: SAMPLE_PAYER,
      securityToken: SAMPLE_SECURITY,
      paymentToken: SAMPLE_EURC,
      payoutWallet: SAMPLE_PAYOUT,
      sharesAmount: "10000000000000000000",
      grossAmount: "1000000000",
      feeAmount: "20000000",
      depositDeadline: 1764849000,
    },
    quoteSignature: `0x${"11".repeat(65)}`,
    authorization: {
      from: SAMPLE_PAYER,
      to: SAMPLE_ESCROW,
      value: "1020000000",
      validAfter: 0,
      validBefore: 1764849000,
      nonce: orderKey,
    },
  };
}

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
});

describe("explorer URL helpers", () => {
  it("resolves Base Mainnet (8453) and Base Sepolia (84532) transaction and address URLs", () => {
    expect(getExplorerTxUrl(8453, SAMPLE_TX)).toBe(
      `https://basescan.org/tx/${SAMPLE_TX}`,
    );
    expect(getExplorerAddressUrl(8453, SAMPLE_PAYER)).toBe(
      `https://basescan.org/address/${SAMPLE_PAYER}`,
    );
    expect(getExplorerTxUrl(84532, SAMPLE_TX)).toBe(
      `https://sepolia.basescan.org/tx/${SAMPLE_TX}`,
    );
    expect(getExplorerAddressUrl(84532, SAMPLE_PAYER)).toBe(
      `https://sepolia.basescan.org/address/${SAMPLE_PAYER}`,
    );
  });

  it("returns null for local (31337), unknown chains or malformed values to prevent broken links", () => {
    expect(getExplorerTxUrl(31337, SAMPLE_TX)).toBeNull();
    expect(getExplorerAddressUrl(31337, SAMPLE_PAYER)).toBeNull();
    expect(getExplorerTxUrl(undefined, SAMPLE_TX)).toBeNull();
    expect(getExplorerUrl(8453, SAMPLE_TX, "none")).toBeNull();
    expect(getExplorerTxUrl(8453, "0x1234")).toBeNull();
    expect(getExplorerAddressUrl(8453, "not-an-address")).toBeNull();
  });

  it("persists and resolves the platform chain ID and escrow address from storage or unprefixed env vars", () => {
    expect(resolveExplorerChainId()).toBeUndefined();
    vi.stubEnv("CHAIN_ID", "84532");
    expect(resolveExplorerChainId()).toBe(84532);

    rememberPlatformChainId(8453);
    expect(resolveExplorerChainId()).toBe(8453);
    expect(resolveExplorerChainId(84532)).toBe(84532);

    vi.stubEnv("DVP_ESCROW_ADDRESS", SAMPLE_ESCROW);
    expect(resolveEscrowAddress()).toBe(SAMPLE_ESCROW);
  });
});

describe("exact BigInt base-unit conversions", () => {
  it("formats stablecoin and 18-decimal security token base units without floating-point precision loss", () => {
    expect(formatTokenUnits("1020000000", 6)).toBe("1,020.00");
    expect(formatTokenUnits("10000000000000000000", 18)).toBe("10.00");
    // Value exceeding Number.MAX_SAFE_INTEGER
    expect(formatTokenUnits("9007199254740993123456", 6)).toBe(
      "9,007,199,254,740,993.123456",
    );
  });

  it("rejects decimals, negative numbers and scientific notation in parseBaseUnits", () => {
    expect(() => parseBaseUnits("10.5")).toThrow();
    expect(() => parseBaseUnits("-100")).toThrow();
    expect(() => parseBaseUnits("1e6")).toThrow();
  });

  it("validates non-zero EVM addresses and rejects the zero address", () => {
    expect(isValidNonZeroEvmAddress(SAMPLE_PAYER)).toBe(true);
    expect(isValidNonZeroEvmAddress(SAMPLE_PAYER.toLowerCase())).toBe(true);
    expect(
      isValidNonZeroEvmAddress("0x0000000000000000000000000000000000000000"),
    ).toBe(false);
    expect(isValidNonZeroEvmAddress("0x1234")).toBe(false);
  });
});

describe("EIP-3009 typed data and TookenDvPEscrow ABI", () => {
  it("targets the stablecoin EIP-712 domain and preserves the exact orderKey nonce", () => {
    const quote = sampleQuote();
    const typed = buildEip3009TypedData(quote);

    expect(typed.primaryType).toBe("ReceiveWithAuthorization");
    expect(typed.domain).toEqual({
      name: "Euro Coin",
      version: "2",
      chainId: 84532n,
      verifyingContract: SAMPLE_EURC,
    });
    expect(typed.domain.verifyingContract).not.toBe(SAMPLE_ESCROW);
    expect(typed.message).toEqual({
      from: SAMPLE_PAYER,
      to: SAMPLE_ESCROW,
      value: 1020000000n,
      validAfter: 0n,
      validBefore: 1764849000n,
      nonce: quote.quote.orderKey,
    });

    const sig = `0x${"ab".repeat(65)}` as const;
    const submitPayload = buildSubmitAuthorizationPayload(quote, sig);
    expect(Object.keys(submitPayload).sort()).toEqual([
      "nonce",
      "signature",
      "validAfter",
      "validBefore",
    ]);
    expect(submitPayload.nonce).toBe(quote.authorization.nonce);
  });

  it("encodes TookenDvPEscrow.deposit using exact uint128 amounts and uint48 deadline", () => {
    const expectedSelector = toFunctionSelector(
      "deposit((bytes32,address,address,address,address,uint256,uint128,uint128,uint48),bytes)",
    );
    const quote = sampleQuote();
    const args = buildDirectDepositArgs(quote);
    const calldata = encodeFunctionData({
      abi: TOOKEN_DVP_ESCROW_ABI,
      functionName: "deposit",
      args,
    });

    expect(calldata.slice(0, 10)).toBe(expectedSelector);
    expect(typeof args[0].sharesAmount).toBe("bigint");
    expect(typeof args[0].grossAmount).toBe("bigint");
    expect(typeof args[0].feeAmount).toBe("bigint");
    expect(typeof args[0].depositDeadline).toBe("number");
  });

  it("computes orderKey as keccak256(bytes(orderRef)) and evaluates the 72h emergency reclaim window", () => {
    const ref = "ORD-20261204-ABCD12";
    expect(computeOrderKey(ref)).toBe(keccak256(toBytes(ref)));

    const depositedAt = 1_700_000_000;
    const beforeUnlock = evaluateEmergencyReclaim({
      depositStatus: ESCROW_DEPOSIT_STATUS.DEPOSITED,
      depositedAt,
      nowSeconds: depositedAt + EMERGENCY_RECLAIM_DELAY_SECONDS - 1,
    });
    expect(beforeUnlock.canReclaimNow).toBe(false);
    expect(beforeUnlock.secondsRemaining).toBe(1);

    const afterUnlock = evaluateEmergencyReclaim({
      depositStatus: ESCROW_DEPOSIT_STATUS.DEPOSITED,
      depositedAt,
      nowSeconds: depositedAt + EMERGENCY_RECLAIM_DELAY_SECONDS,
    });
    expect(afterUnlock.canReclaimNow).toBe(true);
    expect(afterUnlock.secondsRemaining).toBe(0);

    const alreadySettled = evaluateEmergencyReclaim({
      depositStatus: ESCROW_DEPOSIT_STATUS.SETTLED,
      depositedAt,
      nowSeconds: depositedAt + EMERGENCY_RECLAIM_DELAY_SECONDS + 1000,
    });
    expect(alreadySettled.canReclaimNow).toBe(false);
  });
});

describe("mobile wallet connector discovery and ProviderNotFound safeguards", () => {
  it("registers the dedicated MetaMask connector and hides bare injected when window.ethereum is absent", () => {
    const cfg = createWagmiConfig();
    const visibleOnMobileSafari = filterAvailableConnectors(cfg.connectors, {
      hasInjected: false,
      injectedIsMetaMaskOnly: false,
    });

    expect(visibleOnMobileSafari.map((c) => c.name)).toContain("MetaMask");
    expect(visibleOnMobileSafari.map((c) => c.id)).not.toContain("injected");
  });

  it("keeps fallback injected only for non-MetaMask injected providers and deduplicates MetaMask-only injection", () => {
    const raw = [
      { id: "metaMaskSDK", name: "MetaMask" },
      { id: "injected", name: "Injected" },
      { id: "coinbaseWalletSDK", name: "Coinbase Wallet" },
    ];

    expect(
      filterAvailableConnectors(raw, {
        hasInjected: true,
        injectedIsMetaMaskOnly: true,
      }).map((c) => c.id),
    ).toEqual(["metaMaskSDK", "coinbaseWalletSDK"]);

    expect(
      filterAvailableConnectors(raw, {
        hasInjected: true,
        injectedIsMetaMaskOnly: false,
      }).map((c) => c.id),
    ).toEqual(["metaMaskSDK", "injected", "coinbaseWalletSDK"]);

    expect(
      isMetaMaskOnlyEthereumProvider({ ethereum: { isMetaMask: true } }),
    ).toBe(true);
    expect(
      isMetaMaskOnlyEthereumProvider({
        ethereum: { isMetaMask: true, isRabby: true },
      }),
    ).toBe(false);
  });

  it("detects mobile user agents, builds MetaMask dApp deep links, and formats ProviderNotFound errors", () => {
    expect(
      isMobileUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      ),
    ).toBe(true);
    expect(
      isMobileUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
      ),
    ).toBe(false);

    expect(
      buildMetaMaskDappDeepLink(
        "https://app.tooken.lu/real-estate/5/buy?tab=dvp#pay",
      ),
    ).toBe(
      "https://metamask.app.link/dapp/app.tooken.lu/real-estate/5/buy?tab=dvp#pay",
    );
    expect(
      buildMetaMaskDappDeepLink("http://localhost:3000/account"),
    ).toBeNull();

    const wagmiErr = new Error("Provider not found, @wagmi/core@3.6.10");
    expect(isProviderNotFoundError(wagmiErr)).toBe(true);
    expect(formatWalletConnectionError(wagmiErr)).toContain(
      "Choose MetaMask or Coinbase Wallet",
    );
  });
});

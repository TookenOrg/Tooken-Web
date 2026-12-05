import { type PublicClient, parseEther, zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import type { IssuanceOrder, PlatformContracts } from "@/lib/api/types";
import { ESCROW_DEPOSIT_STATUS } from "./dvp";
import {
  CONTRACT_ROLE_NAMES,
  type errField,
  evaluateDvpOrderHealth,
  evaluateEscrowHealth,
  evaluateInvestorHealth,
  evaluateNetworkHealth,
  evaluateOperatorBalance,
  evaluateOrderBackendConsistency,
  evaluateStablecoinHealth,
  evaluateTokenHealth,
  evaluateWalletsHealth,
  findPlatformContract,
  okField,
  runMulticall,
} from "./onchain-health";

const ESCROW = "0x1111111111111111111111111111111111111111";
const OPERATOR = "0x27227c659d63Df40ce060eEe4698A21a4837a02D";
const TREASURY = "0x99999999999999999999999999999999999936E8";
const EURC = "0x808456652fdb597867f38412077A9182bf77359F";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SHARED_IRS = "0x4444444444444444444444444444444444444444";
const CLAIM_ISSUER = "0x5555555555555555555555555555555555555555";
const TOKEN_ADDR = "0x6666666666666666666666666666666666666666";
const IR_ADDR = "0x7777777777777777777777777777777777777777";
const COMPLIANCE_ADDR = "0x8888888888888888888888888888888888888888";
const ONCHAIN_ID = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const INVESTOR = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb3b708";

function baseEscrowReads() {
  return {
    bytecode: okField("0x6080604052"),
    owner: okField(OPERATOR),
    pendingOwner: okField(zeroAddress),
    operator: okField(OPERATOR),
    feeTreasury: okField(TREASURY),
    paused: okField(false),
    allowedEurc: okField(true),
    allowedUsdc: okField(true),
    emergencyUnlockDelay: okField(259_200),
    eip712Domain: okField({
      name: "TookenDvPEscrow",
      version: "1",
      chainId: 84532n,
      verifyingContract: ESCROW,
    }),
    eurcBalance: okField(1_500_000_000n),
    usdcBalance: okField(0n),
  };
}

describe("findPlatformContract", () => {
  it("resolves contract addresses by role name regardless of list order or casing", () => {
    const contracts: PlatformContracts["contracts"] = [
      { name: "TOOKEN_TREASURY", address: TREASURY },
      { name: "dvp_escrow", address: ESCROW },
    ];
    expect(
      findPlatformContract(contracts, CONTRACT_ROLE_NAMES.DVP_ESCROW),
    ).toBe(ESCROW);
    expect(
      findPlatformContract(contracts, CONTRACT_ROLE_NAMES.SHARED_IRS),
    ).toBeNull();
  });
});

describe("evaluateNetworkHealth", () => {
  it("flags an error when RPC chainId differs from configured CHAIN_ID", () => {
    const rows = evaluateNetworkHealth({
      rpcChainId: okField(8453),
      configuredChainId: 84532,
      backendChainId: 84532,
      latestBlock: okField({ number: 1200n, timestamp: 1_700_000_000n }),
      nowSeconds: 1_700_000_010,
    });
    const chainRow = rows.find((r) => r.id === "network-chain-id");
    expect(chainRow?.status).toBe("error");
    expect(chainRow?.message).toMatch(/does not match configured CHAIN_ID/i);
  });

  it("warns when the latest block is older than 60 seconds", () => {
    const rows = evaluateNetworkHealth({
      rpcChainId: okField(84532),
      configuredChainId: 84532,
      backendChainId: 84532,
      latestBlock: okField({ number: 1200n, timestamp: 1_700_000_000n }),
      nowSeconds: 1_700_000_095,
    });
    expect(rows.find((r) => r.id === "network-chain-id")?.status).toBe("ok");
    expect(rows.find((r) => r.id === "network-latest-block")?.status).toBe(
      "warning",
    );
  });
});

describe("evaluateEscrowHealth", () => {
  it("returns a warning without crashing when DVP_ESCROW is absent from contracts", () => {
    const rows = evaluateEscrowHealth({
      escrowAddress: null,
      expectedChainId: 84532,
      expectedOperator: OPERATOR,
      expectedTreasury: TREASURY,
      eurcAddress: EURC,
      usdcAddress: USDC,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("warning");
    expect(rows[0]?.message).toMatch(/Not deployed/i);
  });

  it("marks feeTreasury OK when addresses match with different hexadecimal casing", () => {
    const rows = evaluateEscrowHealth({
      escrowAddress: ESCROW,
      expectedChainId: 84532,
      expectedOperator: OPERATOR.toLowerCase(),
      expectedTreasury: TREASURY.toLowerCase(),
      eurcAddress: EURC,
      usdcAddress: USDC,
      reads: {
        ...baseEscrowReads(),
        feeTreasury: okField(TREASURY.toUpperCase().replace("0X", "0x")),
      },
    });
    expect(rows.find((r) => r.id === "escrow-fee-treasury")?.status).toBe("ok");
  });

  it("marks feeTreasury as error when set to the zero address", () => {
    const rows = evaluateEscrowHealth({
      escrowAddress: ESCROW,
      expectedChainId: 84532,
      expectedOperator: OPERATOR,
      expectedTreasury: TREASURY,
      eurcAddress: EURC,
      usdcAddress: USDC,
      reads: {
        ...baseEscrowReads(),
        feeTreasury: okField(zeroAddress),
      },
    });
    const row = rows.find((r) => r.id === "escrow-fee-treasury");
    expect(row?.status).toBe("error");
    expect(row?.message).toMatch(/0x0/);
  });

  it("marks operator as error when on-chain operator differs from backend signer", () => {
    const rows = evaluateEscrowHealth({
      escrowAddress: ESCROW,
      expectedChainId: 84532,
      expectedOperator: OPERATOR,
      expectedTreasury: TREASURY,
      eurcAddress: EURC,
      usdcAddress: USDC,
      reads: {
        ...baseEscrowReads(),
        operator: okField("0x1234567890123456789012345678901234567890"),
      },
    });
    expect(rows.find((r) => r.id === "escrow-operator")?.status).toBe("error");
  });

  it("marks paused as error when the escrow contract is paused", () => {
    const rows = evaluateEscrowHealth({
      escrowAddress: ESCROW,
      expectedChainId: 84532,
      expectedOperator: OPERATOR,
      expectedTreasury: TREASURY,
      eurcAddress: EURC,
      usdcAddress: USDC,
      reads: {
        ...baseEscrowReads(),
        paused: okField(true),
      },
    });
    const row = rows.find((r) => r.id === "escrow-paused");
    expect(row?.status).toBe("error");
    expect(row?.message).toMatch(/paused/i);
  });

  it("isolates a single failed multicall field without breaking sibling checks", async () => {
    const mockClient = {
      chain: {
        contracts: {
          multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
        },
      },
      multicall: vi.fn().mockResolvedValue([
        { status: "success", result: OPERATOR },
        { status: "failure", error: new Error("Function selector not found") },
        { status: "success", result: false },
      ]),
    } as unknown as PublicClient;

    const mc = await runMulticall(mockClient, [
      { address: ESCROW, abi: [], functionName: "operator" },
      { address: ESCROW, abi: [], functionName: "feeTreasury" },
      { address: ESCROW, abi: [], functionName: "paused" },
    ]);

    expect(mc[0]).toEqual({ ok: true, value: OPERATOR });
    expect(mc[1]?.ok).toBe(false);
    expect(mc[2]).toEqual({ ok: true, value: false });

    const rows = evaluateEscrowHealth({
      escrowAddress: ESCROW,
      expectedChainId: 84532,
      expectedOperator: OPERATOR,
      expectedTreasury: TREASURY,
      eurcAddress: EURC,
      usdcAddress: USDC,
      reads: {
        ...baseEscrowReads(),
        operator: mc[0] as ReturnType<typeof okField<string>>,
        feeTreasury: mc[1] as ReturnType<typeof errField<string>>,
        paused: mc[2] as ReturnType<typeof okField<boolean>>,
      },
    });

    expect(rows.find((r) => r.id === "escrow-operator")?.status).toBe("ok");
    expect(rows.find((r) => r.id === "escrow-fee-treasury")?.status).toBe(
      "error",
    );
    expect(rows.find((r) => r.id === "escrow-paused")?.status).toBe("ok");
  });
});

describe("evaluateOperatorBalance and evaluateWalletsHealth", () => {
  it("classifies 0.25 ETH as ok, 0.005 ETH as warning, and 0.001 ETH as error", () => {
    expect(evaluateOperatorBalance(parseEther("0.25")).status).toBe("ok");
    expect(evaluateOperatorBalance(parseEther("0.005")).status).toBe("warning");
    expect(evaluateOperatorBalance(parseEther("0.001")).status).toBe("error");
  });

  it("warns when operator has pending transactions or treasury holds contract code", () => {
    const rows = evaluateWalletsHealth({
      operatorAddress: OPERATOR,
      treasuryAddress: TREASURY,
      operatorEthBalance: okField(parseEther("0.005")),
      operatorTxCountLatest: okField(10),
      operatorTxCountPending: okField(12),
      treasuryBytecode: okField("0x60016000"),
      treasuryEurcBalance: okField(25_000_000n),
    });

    expect(rows.find((r) => r.id === "operator-eth-balance")?.status).toBe(
      "warning",
    );
    expect(rows.find((r) => r.id === "operator-nonce")?.status).toBe("warning");
    expect(rows.find((r) => r.id === "treasury-bytecode")?.status).toBe(
      "warning",
    );
  });
});

describe("evaluateTokenHealth", () => {
  function baseTokenInput() {
    return {
      token: { symbol: "TKN5", name: "Compartment 5", address: TOKEN_ADDR },
      escrowAddress: ESCROW,
      operatorAddress: OPERATOR,
      sharedIrsAddress: SHARED_IRS,
      claimIssuerAddress: CLAIM_ISSUER,
      linkedAsset: {
        id: 5,
        title: "Villa Kirchberg",
        status: "fundraising",
        configuration: {
          total_shares: "1000",
          effective_payout_wallet_address: TREASURY,
        },
      },
      reads: {
        name: okField("Compartment 5"),
        symbol: okField("TKN5"),
        decimals: okField(0),
        totalSupply: okField(120n),
        paused: okField(false),
        owner: okField(OPERATOR),
        isEscrowAgent: okField(true),
        isOperatorAgent: okField(true),
        identityRegistry: okField(IR_ADDR),
        compliance: okField(COMPLIANCE_ADDR),
        onchainID: okField(ONCHAIN_ID),
        escrowTokenBalance: okField(0n),
        identityStorage: okField(SHARED_IRS),
        topicsRegistry: okField("0xcccccccccccccccccccccccccccccccccccccccc"),
        claimTopics: okField([7n] as const),
        issuersRegistry: okField("0xdddddddddddddddddddddddddddddddddddddddd"),
        trustedIssuers: okField([CLAIM_ISSUER] as const),
        claimIssuerTopics: okField([7n] as const),
        payoutEurcBalance: okField(500_000_000n),
      },
    };
  }

  it("flags an error explaining settlement will fail when escrow is not an agent on the token", () => {
    const input = baseTokenInput();
    input.reads.isEscrowAgent = okField(false);
    const rows = evaluateTokenHealth(input);
    const agentRow = rows.find((r) => r.id === "token-agent-escrow");
    expect(agentRow?.status).toBe("error");
    expect(agentRow?.message).toMatch(/settlement will fail/i);
  });

  it("flags an error when the linked asset has an empty payout wallet", () => {
    const input = baseTokenInput();
    input.linkedAsset.configuration.effective_payout_wallet_address = "";
    const rows = evaluateTokenHealth(input);
    const payoutRow = rows.find((r) => r.id === "token-payout-wallet");
    expect(payoutRow?.status).toBe("error");
    expect(payoutRow?.message).toMatch(/effective_payout_wallet_address/i);
  });

  it("reports all checks green when token, registries, and payout wallet are properly wired", () => {
    const rows = evaluateTokenHealth(baseTokenInput());
    expect(
      rows.some((r) => r.status === "error" || r.status === "warning"),
    ).toBe(false);
  });
});

describe("evaluateInvestorHealth", () => {
  function baseInvestorInput() {
    return {
      walletAddress: INVESTOR,
      tokenSymbol: "TKN5",
      tokenDecimals: 0,
      contains: okField(true),
      identity: okField(ONCHAIN_ID),
      investorCountry: okField(442),
      isVerified: okField(true),
      tokenBalance: okField(15n),
      isFrozen: okField(false),
      frozenTokens: okField(0n),
      eurcBalance: okField(1_000_000_000n),
      usdcBalance: okField(0n),
      ethBalance: okField(0n),
    };
  }

  it("flags a specific missing/invalid claim error when contains is true but isVerified is false", () => {
    const rows = evaluateInvestorHealth({
      ...baseInvestorInput(),
      contains: okField(true),
      isVerified: okField(false),
    });
    const verifiedRow = rows.find((r) => r.id === "investor-verified");
    expect(verifiedRow?.status).toBe("error");
    expect(verifiedRow?.message).toMatch(
      /KYC identity is present on-chain, but claim 7 is missing, expired, or invalid/i,
    );
  });

  it("flags KYC not synced on-chain when contains is false", () => {
    const rows = evaluateInvestorHealth({
      ...baseInvestorInput(),
      contains: okField(false),
      identity: okField(zeroAddress),
      isVerified: okField(false),
    });
    const containsRow = rows.find((r) => r.id === "investor-contains");
    expect(containsRow?.status).toBe("error");
    expect(containsRow?.message).toMatch(/KYC is not synced on-chain/i);
  });

  it("warns on zero stablecoin balance while keeping 0 ETH informational", () => {
    const rows = evaluateInvestorHealth({
      ...baseInvestorInput(),
      eurcBalance: okField(0n),
      usdcBalance: okField(0n),
      ethBalance: okField(0n),
    });
    expect(rows.find((r) => r.id === "investor-stablecoins")?.status).toBe(
      "warning",
    );
    expect(rows.find((r) => r.id === "investor-eth")?.status).toBe("info");
  });
});

describe("evaluateDvpOrderHealth and evaluateOrderBackendConsistency", () => {
  it("flags an error when escrow deposit is SETTLED on-chain while backend is still PAYMENT_CONFIRMED", () => {
    const check = evaluateOrderBackendConsistency(
      ESCROW_DEPOSIT_STATUS.SETTLED,
      "PAYMENT_CONFIRMED",
    );
    expect(check.status).toBe("error");
    expect(check.message).toMatch(/Inconsistency detected/i);

    const rows = evaluateDvpOrderHealth({
      orderRef: "ORD-2026-001",
      orderKey:
        "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
      deposit: okField({
        payer: INVESTOR,
        securityToken: TOKEN_ADDR,
        paymentToken: EURC,
        payoutWallet: TREASURY,
        sharesAmount: 10n,
        grossAmount: 1_000_000_000n,
        feeAmount: 25_000_000n,
        depositedAt: 1_700_000_000,
        status: ESCROW_DEPOSIT_STATUS.SETTLED,
        unlockDelaySeconds: 259_200,
      }),
      paymentDecimals: 6,
      paymentSymbol: "EURC",
      securityDecimals: 0,
      securitySymbol: "TKN5",
      backendOrder: okField({
        orderRef: "ORD-2026-001",
        statusCode: "PAYMENT_CONFIRMED",
      } as IssuanceOrder),
      nowSeconds: 1_700_001_000,
    });

    const consistencyRow = rows.find((r) => r.id === "order-consistency");
    expect(consistencyRow?.status).toBe("error");
    expect(consistencyRow?.message).toMatch(/Inconsistency detected/i);
  });

  it("flags an error when backend reports DELIVERED while escrow is still DEPOSITED", () => {
    const check = evaluateOrderBackendConsistency(
      ESCROW_DEPOSIT_STATUS.DEPOSITED,
      "DELIVERED",
    );
    expect(check.status).toBe("error");
  });
});

describe("evaluateStablecoinHealth", () => {
  it("flags an error when stablecoin decimals differ from 6", () => {
    const rows = evaluateStablecoinHealth({
      roleName: CONTRACT_ROLE_NAMES.STABLECOIN_EURC,
      expectedSymbol: "EURC",
      address: EURC,
      reads: {
        bytecode: okField("0x6080"),
        name: okField("Euro Coin"),
        symbol: okField("EURC"),
        decimals: okField(18),
        version: okField("2"),
      },
    });
    expect(rows.find((r) => r.id === "eurc-decimals")?.status).toBe("error");
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_NAV } from "@/components/app/navigation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api/client";
import type {
  IssuanceOrder,
  PlatformContracts,
  RealEstate,
} from "@/lib/api/types";
import { decideRoute } from "@/lib/auth/routes";
import type {
  HealthCheckRow,
  TokenInspectionResult,
} from "@/lib/web3/onchain-health";
import OnchainHealthPage from "./page";

const ESCROW = "0x1111111111111111111111111111111111111111";
const OPERATOR = "0x27227c659d63Df40ce060eEe4698A21a4837a02D";
const TREASURY = "0x99999999999999999999999999999999999936E8";
const EURC = "0x808456652fdb597867f38412077A9182bf77359F";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SHARED_IRS = "0x4444444444444444444444444444444444444444";
const CLAIM_ISSUER = "0x5555555555555555555555555555555555555555";
const TOKEN_TKN5 = "0x6666666666666666666666666666666666666666";
const INVESTOR = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb3b708";

const DEFAULT_PLATFORM: PlatformContracts = {
  chainId: 84532,
  operatorAddress: OPERATOR,
  contracts: [
    { name: "CLAIM_ISSUER", address: CLAIM_ISSUER },
    { name: "DVP_ESCROW", address: ESCROW },
    { name: "SHARED_IRS", address: SHARED_IRS },
    { name: "STABLECOIN_EURC", address: EURC },
    { name: "STABLECOIN_USDC", address: USDC },
    { name: "TOOKEN_TREASURY", address: TREASURY },
  ],
  tokens: [{ symbol: "TKN5", name: "Villa Kirchberg", address: TOKEN_TKN5 }],
};

const state = vi.hoisted(() => ({
  contractsEnabledCalls: [] as boolean[],
  contractsData: undefined as PlatformContracts | undefined,
  contractsPending: false,
  contractsError: null as Error | null,
  contractsRefetch: vi.fn(),
  realEstateList: vi.fn(),
  realEstateGet: vi.fn(),
  orderList: vi.fn(),
  orderGet: vi.fn(),
  myWallet: vi.fn(),
  myKycOnChain: vi.fn(),
  fetchNetworkHealth: vi.fn(),
  fetchEscrowHealth: vi.fn(),
  fetchWalletsHealth: vi.fn(),
  fetchTokenHealth: vi.fn(),
  fetchInvestorHealth: vi.fn(),
  fetchDvpOrderOnChain: vi.fn(),
  fetchStablecoinsHealth: vi.fn(),
}));

vi.mock("@/lib/api/hooks", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api/hooks")>("@/lib/api/hooks");
  return {
    ...actual,
    usePlatformContracts: (options?: { enabled?: boolean }) => {
      const enabled = options?.enabled ?? true;
      state.contractsEnabledCalls.push(enabled);
      return {
        data: enabled ? state.contractsData : undefined,
        isPending: enabled ? state.contractsPending : true,
        isFetching: enabled ? state.contractsPending : false,
        isError: enabled ? Boolean(state.contractsError) : false,
        error: enabled ? state.contractsError : null,
        refetch: state.contractsRefetch,
      };
    },
  };
});

vi.mock("@/lib/api/endpoints", () => ({
  realEstateApi: {
    list: (...args: unknown[]) => state.realEstateList(...args),
    get: (...args: unknown[]) => state.realEstateGet(...args),
  },
  orderApi: {
    list: (...args: unknown[]) => state.orderList(...args),
    get: (...args: unknown[]) => state.orderGet(...args),
  },
  usersApi: {
    myWallet: (...args: unknown[]) => state.myWallet(...args),
    myKycOnChain: (...args: unknown[]) => state.myKycOnChain(...args),
  },
}));

vi.mock("@/lib/web3/onchain-health", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/web3/onchain-health")
  >("@/lib/web3/onchain-health");
  return {
    ...actual,
    fetchNetworkHealth: (...args: unknown[]) =>
      state.fetchNetworkHealth(...args),
    fetchEscrowHealth: (...args: unknown[]) => state.fetchEscrowHealth(...args),
    fetchWalletsHealth: (...args: unknown[]) =>
      state.fetchWalletsHealth(...args),
    fetchTokenHealth: (...args: unknown[]) => state.fetchTokenHealth(...args),
    fetchInvestorHealth: (...args: unknown[]) =>
      state.fetchInvestorHealth(...args),
    fetchDvpOrderOnChain: (...args: unknown[]) =>
      state.fetchDvpOrderOnChain(...args),
    fetchStablecoinsHealth: (...args: unknown[]) =>
      state.fetchStablecoinsHealth(...args),
  };
});

function renderOnchainPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    );
  }
  return render(<OnchainHealthPage />, { wrapper: Wrapper });
}

beforeEach(() => {
  state.contractsEnabledCalls = [];
  state.contractsData = DEFAULT_PLATFORM;
  state.contractsPending = false;
  state.contractsError = null;
  state.contractsRefetch.mockReset();

  state.realEstateList.mockReset().mockResolvedValue([
    {
      id: 5,
      title: "Villa Kirchberg",
      status: "fundraising",
      contract_address: TOKEN_TKN5,
    },
  ]);
  state.realEstateGet.mockReset().mockResolvedValue({
    id: 5,
    title: "Villa Kirchberg",
    status: "fundraising",
    contract_address: TOKEN_TKN5,
    configuration: {
      total_shares: "1000",
      effective_payout_wallet_address: TREASURY,
    },
  } satisfies RealEstate);
  state.orderList.mockReset().mockResolvedValue([]);
  state.orderGet.mockReset();
  state.myWallet.mockReset();
  state.myKycOnChain.mockReset();

  state.fetchNetworkHealth.mockReset().mockResolvedValue([
    {
      id: "network-chain-id",
      label: "RPC chain ID",
      value: "Base Sepolia (84532)",
      expected: "Base Sepolia (84532)",
      status: "ok",
    },
    {
      id: "network-latest-block",
      label: "Latest block",
      value: "#12,345,678 (2s ago)",
      expected: "Age <= 60s",
      status: "ok",
    },
  ] satisfies HealthCheckRow[]);

  state.fetchEscrowHealth.mockReset().mockResolvedValue([
    {
      id: "escrow-fee-treasury",
      label: "feeTreasury()",
      value: TREASURY,
      address: TREASURY,
      expected: `${TREASURY} (TOOKEN_TREASURY)`,
      status: "ok",
    },
    {
      id: "escrow-operator",
      label: "operator()",
      value: OPERATOR,
      address: OPERATOR,
      expected: `${OPERATOR} (backend signer)`,
      status: "ok",
    },
    {
      id: "escrow-paused",
      label: "paused()",
      value: "false",
      expected: "false",
      status: "ok",
    },
  ] satisfies HealthCheckRow[]);

  state.fetchWalletsHealth.mockReset().mockResolvedValue([
    {
      id: "operator-eth-balance",
      label: "Operator ETH balance",
      value: "0.25 ETH",
      address: OPERATOR,
      expected: ">= 0.01 ETH",
      status: "ok",
    },
  ] satisfies HealthCheckRow[]);

  state.fetchTokenHealth.mockReset().mockResolvedValue({
    token: DEFAULT_PLATFORM.tokens[0],
    linkedAsset: {
      id: 5,
      title: "Villa Kirchberg",
      status: "fundraising",
    } as RealEstate,
    identityRegistryAddress: SHARED_IRS,
    decimals: 0,
    rows: [
      {
        id: "token-agent-escrow",
        label: "isAgent(escrow)",
        value: "true",
        address: ESCROW,
        expected: "true",
        status: "ok",
      },
    ],
  } satisfies TokenInspectionResult);

  state.fetchInvestorHealth.mockReset().mockResolvedValue([
    {
      id: "investor-verified",
      label: "IdentityRegistry.isVerified(wallet)",
      value: "true",
      expected: "true",
      status: "ok",
    },
  ] satisfies HealthCheckRow[]);

  state.fetchDvpOrderOnChain.mockReset().mockResolvedValue([
    {
      id: "order-consistency",
      label: "Backend vs on-chain consistency",
      value: "On-chain SETTLED · Backend PAYMENT_CONFIRMED",
      expected: "Consistent state",
      status: "error",
      message:
        "Inconsistency detected: escrow deposit is SETTLED on-chain, but backend status is PAYMENT_CONFIRMED.",
    },
  ] satisfies HealthCheckRow[]);

  state.fetchStablecoinsHealth.mockReset().mockResolvedValue([
    {
      id: "eurc-decimals",
      label: "EURC -> decimals()",
      value: "6",
      expected: "6",
      status: "ok",
    },
  ] satisfies HealthCheckRow[]);
});

describe("on-chain health admin page", () => {
  it("protects /admin/onchain for ADMIN and MANAGER staff and exposes it in ADMIN_NAV", () => {
    expect(
      decideRoute("/admin/onchain", { authenticated: true, role: "ADMIN" }),
    ).toEqual({ type: "next" });
    expect(
      decideRoute("/admin/onchain", { authenticated: true, role: "MANAGER" }),
    ).toEqual({ type: "next" });
    expect(
      decideRoute("/admin/onchain", { authenticated: true, role: "USER" }),
    ).toEqual({ type: "redirect", to: "/dashboard" });
    expect(decideRoute("/admin/onchain", { authenticated: false })).toEqual({
      type: "redirect",
      to: "/sign-in",
      withCallback: true,
    });

    const infraSection = ADMIN_NAV.find((s) => s.title === "Infrastructure");
    const navItem = infraSection?.items.find(
      (i) => i.href === "/admin/onchain",
    );
    expect(navItem?.label).toBe("On-chain health");
    type NavSessionArg = Parameters<
      NonNullable<NonNullable<typeof navItem>["visible"]>
    >[0];
    expect(
      navItem?.visible?.({
        isStaff: true,
        isAdmin: false,
        isInvestor: false,
      } as NavSessionArg),
    ).toBe(true);
    expect(
      navItem?.visible?.({
        isStaff: false,
        isAdmin: false,
        isInvestor: true,
      } as NavSessionArg),
    ).toBe(false);
  });

  it("does not query blockchain or contract directory on mount and keeps all sections closed by default", async () => {
    const user = userEvent.setup();
    renderOnchainPage();

    // Directory hook is disabled on initial render and zero RPC/API readers run
    expect(state.contractsEnabledCalls.at(-1)).toBe(false);
    expect(state.fetchNetworkHealth).not.toHaveBeenCalled();
    expect(state.fetchEscrowHealth).not.toHaveBeenCalled();
    expect(state.fetchWalletsHealth).not.toHaveBeenCalled();
    expect(state.fetchTokenHealth).not.toHaveBeenCalled();
    expect(state.fetchStablecoinsHealth).not.toHaveBeenCalled();
    expect(state.realEstateList).not.toHaveBeenCalled();
    expect(state.orderList).not.toHaveBeenCalled();
    expect(state.myWallet).not.toHaveBeenCalled();

    expect(
      screen.getByText("On-chain checks are loaded on demand"),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Load on-chain data" }),
    ).toBeVisible();

    // Every section accordion starts closed by default
    for (const sectionId of [
      "section-network",
      "section-escrow",
      "section-wallets",
      "section-tokens",
      "section-investor",
      "section-order",
      "section-stablecoins",
    ]) {
      const sectionEl = document.getElementById(sectionId);
      expect(sectionEl).not.toBeNull();
      const toggle = within(sectionEl as HTMLElement).getAllByRole("button")[0];
      expect(toggle).toHaveAttribute("aria-expanded", "false");
    }

    // Loading a single section via its Load button fetches only that section and opens it
    await user.click(screen.getByRole("button", { name: "Load Network" }));
    expect(state.contractsEnabledCalls.at(-1)).toBe(true);
    expect(await screen.findByText("RPC chain ID")).toBeVisible();
    expect(state.fetchNetworkHealth).toHaveBeenCalledOnce();
    expect(state.fetchEscrowHealth).not.toHaveBeenCalled();
    expect(state.fetchTokenHealth).not.toHaveBeenCalled();
  });

  it("displays a network error banner and disables sections when GET /trex/platform/contracts returns 503 after clicking Load", async () => {
    state.contractsData = undefined;
    state.contractsError = new ApiError(503, "Ethereum client unavailable");
    const user = userEvent.setup();

    renderOnchainPage();

    await user.click(
      screen.getByRole("button", { name: "Load on-chain data" }),
    );

    expect(
      screen.getByText("Platform blockchain connection unavailable (HTTP 503)"),
    ).toBeVisible();
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThanOrEqual(5);
    expect(
      screen.getByRole("button", { name: "Refresh Network" }),
    ).toBeDisabled();
    expect(state.fetchNetworkHealth).not.toHaveBeenCalled();
    expect(state.fetchEscrowHealth).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(state.contractsRefetch).toHaveBeenCalledOnce();
  });

  it("renders a top-of-page network mismatch error banner when RPC chainId differs from configured chain", async () => {
    state.fetchNetworkHealth.mockResolvedValue([
      {
        id: "network-chain-id",
        label: "RPC chain ID",
        value: "Base (8453)",
        expected: "Base Sepolia (84532)",
        status: "error",
        message: "RPC chain (8453) does not match configured CHAIN_ID (84532).",
      },
    ] satisfies HealthCheckRow[]);

    const user = userEvent.setup();
    renderOnchainPage();
    await user.click(
      screen.getByRole("button", { name: "Load on-chain data" }),
    );

    expect(await screen.findByText("Network mismatch detected")).toBeVisible();
    expect(
      screen.getAllByText(
        /RPC chain \(8453\) does not match configured CHAIN_ID \(84532\)/,
      )[0],
    ).toBeVisible();
  });

  it("handles missing DVP_ESCROW gracefully with a warning status and no crash", async () => {
    state.contractsData = {
      ...DEFAULT_PLATFORM,
      contracts: DEFAULT_PLATFORM.contracts.filter(
        (c) => c.name !== "DVP_ESCROW",
      ),
    };
    state.fetchEscrowHealth.mockResolvedValue([
      {
        id: "escrow-deployment",
        label: "Escrow contract (DVP_ESCROW)",
        value: "Not deployed",
        expected: "Non-zero contract address",
        status: "warning",
        message: "Not deployed (DVP_ESCROW is absent from blk.contract_role).",
      },
    ] satisfies HealthCheckRow[]);

    const user = userEvent.setup();
    renderOnchainPage();
    await user.click(
      screen.getByRole("button", { name: "Load on-chain data" }),
    );

    const escrowSection = document.getElementById(
      "section-escrow",
    ) as HTMLElement;
    await user.click(
      within(escrowSection).getByRole("button", {
        name: /^DvP escrow/i,
      }),
    );

    expect(
      await screen.findByText(
        /Not deployed \(DVP_ESCROW is absent from blk\.contract_role\)/,
      ),
    ).toBeVisible();
  });

  it("loads data on button click, keeps sections and single token TKN5 closed until clicked, and verifies investors and DvP orders", async () => {
    state.orderGet.mockResolvedValue({
      orderRef: "ORD-2026-042",
      statusCode: "PAYMENT_CONFIRMED",
    } as IssuanceOrder);

    const user = userEvent.setup();
    renderOnchainPage();

    await user.click(
      screen.getByRole("button", { name: "Load on-chain data" }),
    );
    expect(screen.getByRole("button", { name: "Refresh all" })).toBeVisible();

    // Sections stay closed after global load; expand all sections to inspect
    await user.click(
      screen.getByRole("button", { name: "Expand all sections" }),
    );

    expect(await screen.findByText("feeTreasury()")).toBeVisible();
    expect(screen.getByText("0.25 ETH")).toBeVisible();

    // Even with a single token (TKN5), the token row in Security tokens starts closed by default
    const tokensSection = document.getElementById(
      "section-tokens",
    ) as HTMLElement;
    const tkn5Button = await within(tokensSection).findByRole("button", {
      name: /TKN5/i,
    });
    expect(tkn5Button).toHaveAttribute("aria-expanded", "false");
    expect(within(tokensSection).queryByText("isAgent(escrow)")).toBeNull();

    // Clicking TKN5 unfolds its detail check table
    await user.click(tkn5Button);
    expect(tkn5Button).toHaveAttribute("aria-expanded", "true");
    expect(
      await within(tokensSection).findByText("isAgent(escrow)"),
    ).toBeVisible();

    const treasuryLinks = screen
      .getAllByRole("link")
      .filter(
        (el) =>
          el.getAttribute("href") ===
          `https://sepolia.basescan.org/address/${TREASURY}`,
      );
    expect(treasuryLinks.length).toBeGreaterThan(0);

    // Verify investor wallet on TKN5
    await user.type(screen.getByLabelText("Investor wallet address"), INVESTOR);
    await user.click(screen.getByRole("button", { name: "Verify wallet" }));

    expect(
      await screen.findByText("IdentityRegistry.isVerified(wallet)"),
    ).toBeVisible();
    expect(state.fetchInvestorHealth).toHaveBeenCalledWith(
      expect.objectContaining({
        walletAddress: INVESTOR,
        token: expect.objectContaining({ symbol: "TKN5" }),
      }),
    );

    // Inspect DvP order and surface mismatch between SETTLED and PAYMENT_CONFIRMED
    await user.type(
      screen.getByLabelText("Order reference (orderRef)"),
      "ORD-2026-042",
    );
    await user.click(screen.getByRole("button", { name: "Inspect order" }));

    expect(
      await screen.findByText(
        /Inconsistency detected: escrow deposit is SETTLED on-chain, but backend status is PAYMENT_CONFIRMED/i,
      ),
    ).toBeVisible();

    // Collapsible section toggle works independently from Refresh button
    const networkSection = document.getElementById("section-network");
    expect(networkSection).not.toBeNull();
    const toggleBtn = within(networkSection as HTMLElement).getByRole(
      "button",
      { name: /^Network/i },
    );
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
  });

  it("renders multiple security tokens as a compact collapsed list sorted by health, with search, status filters, and click-to-expand details", async () => {
    const TOKEN_A = {
      address: "0x0000000000000000000000000000000000000101",
      symbol: "TKN1",
      name: "Residence Parc",
    };
    const TOKEN_B = {
      address: "0x0000000000000000000000000000000000000102",
      symbol: "TKN2",
      name: "Loft Bastille",
    };
    const TOKEN_C = {
      address: "0x0000000000000000000000000000000000000103",
      symbol: "TKN3",
      name: "Villa Bellecour",
    };

    state.contractsData = {
      ...DEFAULT_PLATFORM,
      tokens: [TOKEN_A, TOKEN_B, TOKEN_C],
    };

    state.fetchTokenHealth.mockImplementation(async ({ token }) => {
      const isBroken = token.symbol === "TKN2";
      return {
        token,
        linkedAsset: null,
        identityRegistryAddress: SHARED_IRS,
        decimals: 0,
        rows: [
          {
            id: "token-supply",
            label: "Issued shares (totalSupply)",
            value: "250 / 1,000",
            expected: "<= 1,000 total shares",
            status: "info",
          },
          {
            id: "token-agent-escrow",
            label: "isAgent(escrow)",
            value: isBroken ? "false" : "true",
            address: ESCROW,
            expected: "true",
            status: isBroken ? "error" : "ok",
            message: isBroken
              ? "Escrow cannot mint shares on settlement."
              : undefined,
          },
        ],
      } satisfies TokenInspectionResult;
    });

    const user = userEvent.setup();
    renderOnchainPage();

    // Load security tokens section directly via its Load button
    await user.click(
      screen.getByRole("button", { name: "Load Security tokens" }),
    );

    const tokensSection = document.getElementById("section-tokens");
    expect(tokensSection).not.toBeNull();
    const scoped = within(tokensSection as HTMLElement);

    // Wait for token rows to load
    expect(await scoped.findByText("TKN2")).toBeVisible();
    expect(scoped.getByText("TKN1")).toBeVisible();
    expect(scoped.getByText("TKN3")).toBeVisible();

    // Multi-token mode starts collapsed so detail tables are hidden by default
    expect(
      scoped.queryByRole("table", { name: "On-chain checks for TKN2" }),
    ).toBeNull();
    expect(
      scoped.queryByRole("table", { name: "On-chain checks for TKN1" }),
    ).toBeNull();

    // Degraded token (TKN2) is sorted first ahead of healthy tokens and previews its failing check
    const rowButtons = scoped
      .getAllByRole("button")
      .filter((btn) =>
        btn.getAttribute("aria-controls")?.startsWith("token-details-"),
      );
    expect(rowButtons).toHaveLength(3);
    expect(rowButtons[0]).toHaveTextContent("TKN2");
    expect(rowButtons[0]).toHaveTextContent("isAgent(escrow)");

    // Clicking TKN2 unfolds only TKN2's detail table
    await user.click(rowButtons[0]);
    expect(rowButtons[0]).toHaveAttribute("aria-expanded", "true");
    expect(
      scoped.getByRole("table", { name: "On-chain checks for TKN2" }),
    ).toBeVisible();
    expect(
      scoped.queryByRole("table", { name: "On-chain checks for TKN1" }),
    ).toBeNull();

    // Filter by "Attention (1)" shows only TKN2
    await user.click(scoped.getByRole("button", { name: "Attention (1)" }));
    expect(scoped.getByText("TKN2")).toBeVisible();
    expect(scoped.queryByText("TKN1")).toBeNull();

    // Switch back to "All (3)" and search by name
    await user.click(scoped.getByRole("button", { name: "All (3)" }));
    await user.type(
      scoped.getByLabelText("Filter security tokens"),
      "Bellecour",
    );
    expect(scoped.getByText("TKN3")).toBeVisible();
    expect(scoped.queryByText("TKN2")).toBeNull();

    // Expand all / Collapse all on visible tokens
    await user.click(scoped.getByRole("button", { name: "Expand all" }));
    expect(
      scoped.getByRole("table", { name: "On-chain checks for TKN3" }),
    ).toBeVisible();
    await user.click(scoped.getByRole("button", { name: "Collapse all" }));
    expect(
      scoped.queryByRole("table", { name: "On-chain checks for TKN3" }),
    ).toBeNull();
  });
});

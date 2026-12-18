import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  IssuanceOrder,
  IssuanceOrderPaymentQuote,
  User,
} from "@/lib/api/types";
import {
  DvpCheckoutPanel,
  DvpSettlementTracker,
  evaluateDvpPreSignGuards,
} from "./dvp-checkout-panel";

const PAYER = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
const WRONG_WALLET = "0x1111111111111111111111111111111111111111";
const ESCROW = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const EURC = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const ORDER_KEY = `0x${"8a".repeat(32)}`;
const PAY_TX = `0x${"aa".repeat(32)}`;
const DELIVER_TX = `0x${"bb".repeat(32)}`;
const REFUND_TX = `0x${"cc".repeat(32)}`;

const clock = vi.hoisted(() => ({ now: Date.parse("2026-12-04T12:00:00Z") }));

const state = vi.hoisted(() => ({
  canPayOnchain: true,
  quote: undefined as IssuanceOrderPaymentQuote | undefined,
  connectedAddress: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F" as
    | `0x${string}`
    | undefined,
  chainId: 84532,
  tokenBalance: 2_000_000_000n,
  ensureChain: vi.fn(async () => {}),
  signEip3009: vi.fn(async () => `0x${"ff".repeat(65)}` as const),
  submitAuth: vi.fn(),
}));

vi.mock("./use-now", () => ({ useNow: () => clock.now }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api/hooks", () => ({
  useMyWallet: () => ({
    data: {
      user_id: 42,
      has_wallet: true,
      wallet_address: PAYER,
      custody: "external",
      is_verified: state.canPayOnchain,
      can_pay_onchain: state.canPayOnchain,
    },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useOrderPaymentQuote: () => ({
    data: state.quote,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useSubmitOrderAuthorization: () => ({
    mutateAsync: state.submitAuth,
    isPending: false,
  }),
  useCreateWalletChallenge: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useLinkWallet: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/web3/browser-wallet", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/web3/browser-wallet")>();
  return {
    ...actual,
    useBrowserWallet: () => ({
      address: state.connectedAddress,
      chainId: state.chainId,
      connectorName: "MetaMask",
      isConnected: Boolean(state.connectedAddress),
      isConnecting: false,
      connectors: [{ uid: "mm", name: "MetaMask" }],
      connectConnector: vi.fn(),
      disconnectWallet: vi.fn(),
      ensureChain: state.ensureChain,
      signPersonalChallenge: vi.fn(),
      signEip3009Authorization: state.signEip3009,
    }),
    readErc20Balance: vi.fn(async () => state.tokenBalance),
    readErc20Allowance: vi.fn(async () => 0n),
    approveErc20AndWait: vi.fn(),
    executeDirectEscrowDepositAndWait: vi.fn(),
  };
});

function makeQuote(): IssuanceOrderPaymentQuote {
  return {
    orderRef: "ORD-DVP-1",
    chainId: 84532,
    escrowAddress: ESCROW,
    totalAmount: "1020000000",
    paymentToken: {
      address: EURC,
      symbol: "EURC",
      name: "Euro Coin",
      version: "2",
      decimals: 6,
    },
    quote: {
      orderKey: ORDER_KEY,
      payer: PAYER,
      securityToken: "0xCafac3dD18aC6c6e92c921884f9E4176737C052c",
      paymentToken: EURC,
      payoutWallet: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      sharesAmount: "10000000000000000000",
      grossAmount: "1000000000",
      feeAmount: "20000000",
      depositDeadline: 1764850500,
    },
    quoteSignature: `0x${"12".repeat(65)}`,
    authorization: {
      from: PAYER,
      to: ESCROW,
      value: "1020000000",
      validAfter: 0,
      validBefore: 1764850500,
      nonce: ORDER_KEY,
    },
  };
}

function makeOrder(overrides: Partial<IssuanceOrder> = {}): IssuanceOrder {
  return {
    userId: 42,
    orderRef: "ORD-DVP-1",
    realEstateTitle: "Kirchberg Prime",
    tokenQuantity: 10,
    realEstateId: 1,
    statusCode: "AWAITING_PAYMENT",
    unitPrice: "100.00",
    currencyCode: "EUR",
    grossAmount: "1000.00",
    amountDue: "1020.00",
    feeAmount: "20.00",
    fees: [
      { code: "ENTRY", rate: "2", baseAmount: "1000.00", amount: "20.00" },
    ],
    reservationExpiresAt: "2026-12-04T12:15:00Z",
    createdAt: "2026-12-04T12:00:00Z",
    updatedAt: "2026-12-04T12:00:00Z",
    ...overrides,
  };
}

const investorUser: User = {
  id: 42,
  full_name: "Claire Investor",
  email: "claire@invest.lu",
  role: "USER",
  kyc_status: "verified",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  clock.now = Date.parse("2026-12-04T12:00:00Z");
  state.canPayOnchain = true;
  state.quote = makeQuote();
  state.connectedAddress = PAYER;
  state.chainId = 84532;
  state.tokenBalance = 2_000_000_000n;
  state.ensureChain.mockClear();
  state.signEip3009.mockClear();
  state.submitAuth.mockReset();
});

describe("evaluateDvpPreSignGuards", () => {
  it("enforces the 15-second cutoff, payer wallet match, and BigInt stablecoin balance", () => {
    const q = makeQuote();
    expect(
      evaluateDvpPreSignGuards({
        msRemaining: 14_000,
        connectedAddress: PAYER,
        quoteData: q,
        tokenBalance: 2_000_000_000n,
      }),
    ).toMatchObject({ ok: false, code: "window_closing" });

    expect(
      evaluateDvpPreSignGuards({
        msRemaining: 60_000,
        connectedAddress: WRONG_WALLET,
        quoteData: q,
        tokenBalance: 2_000_000_000n,
      }),
    ).toMatchObject({ ok: false, code: "wallet_mismatch" });

    expect(
      evaluateDvpPreSignGuards({
        msRemaining: 60_000,
        connectedAddress: PAYER,
        quoteData: q,
        tokenBalance: 1_019_999_999n,
      }),
    ).toMatchObject({ ok: false, code: "insufficient_balance" });

    expect(
      evaluateDvpPreSignGuards({
        msRemaining: 60_000,
        connectedAddress: PAYER.toLowerCase(),
        quoteData: q,
        tokenBalance: 1_020_000_000n,
      }),
    ).toEqual({ ok: true });
  });
});

describe("DvpCheckoutPanel", () => {
  it("switches chain when needed, signs EIP-3009, and relays submit-authorization", async () => {
    state.chainId = 8453;
    const onRefresh = vi.fn();
    state.submitAuth.mockResolvedValueOnce({
      txHash: PAY_TX,
      order: makeOrder({
        statusCode: "PAYMENT_CONFIRMED",
        paymentProvider: "ONCHAIN",
        paymentTxHash: PAY_TX,
      }),
      message: "Escrow deposit confirmed and settlement scheduled",
    });

    render(
      <TooltipProvider>
        <DvpCheckoutPanel
          order={makeOrder({ reservationExpiresAt: "2099-12-04T12:15:00Z" })}
          user={investorUser}
          onOrderRefresh={onRefresh}
        />
      </TooltipProvider>,
    );

    const button = await screen.findByRole("button", {
      name: /Pay 1,020\.00 EURC gas-free/i,
    });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => expect(state.ensureChain).toHaveBeenCalledWith(84532));
    await waitFor(() => expect(state.signEip3009).toHaveBeenCalledOnce());
    expect(state.submitAuth).toHaveBeenCalledWith({
      orderRef: "ORD-DVP-1",
      input: {
        validAfter: 0,
        validBefore: 1764850500,
        nonce: ORDER_KEY,
        signature: `0x${"ff".repeat(65)}`,
      },
    });
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("blocks payment when connected wallet does not match quote.payer or when <15s remain", async () => {
    state.connectedAddress = WRONG_WALLET;
    const { rerender } = render(
      <TooltipProvider>
        <DvpCheckoutPanel order={makeOrder()} user={investorUser} />
      </TooltipProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /does not match your verified Tooken wallet/i,
    );
    expect(
      screen.getByRole("button", { name: /Pay 1,020\.00 EURC gas-free/i }),
    ).toBeDisabled();

    // Under 15 seconds remaining
    state.connectedAddress = PAYER;
    clock.now = Date.parse("2026-12-04T12:14:50Z");
    rerender(
      <TooltipProvider>
        <DvpCheckoutPanel order={makeOrder()} user={investorUser} />
      </TooltipProvider>,
    );
    expect(
      screen.getByRole("button", { name: /Pay 1,020\.00 EURC gas-free/i }),
    ).toBeDisabled();
    expect(screen.getByText(/Less than 15 seconds remain/i)).toBeVisible();
  });

  it("reloads order at 00:00, keeps the expired panel visible on EXPIRED, and prompts to create a new order", () => {
    const onRefresh = vi.fn();
    clock.now = Date.parse("2026-12-04T12:15:00Z");
    const { rerender } = render(
      <TooltipProvider>
        <DvpCheckoutPanel
          order={makeOrder()}
          user={investorUser}
          onOrderRefresh={onRefresh}
        />
      </TooltipProvider>,
    );

    expect(onRefresh).toHaveBeenCalledOnce();
    expect(screen.getByText("Reservation expired")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /Create a new order/i }),
    ).toHaveAttribute("href", "/real-estate/1/buy");

    rerender(
      <TooltipProvider>
        <DvpCheckoutPanel
          order={makeOrder({ statusCode: "EXPIRED" })}
          user={investorUser}
          onOrderRefresh={onRefresh}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Reservation expired")).toBeVisible();
  });
});

describe("DvpSettlementTracker", () => {
  it("renders live stepper, delivered confirmation, delivery failure, refund pending and refunded states", () => {
    const { rerender } = render(
      <TooltipProvider>
        <DvpSettlementTracker
          order={makeOrder({
            statusCode: "PAYMENT_CONFIRMED",
            paymentProvider: "ONCHAIN",
            paymentTxHash: PAY_TX,
          })}
          chainId={84532}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Live DvP settlement")).toBeVisible();
    expect(screen.getByText("Funds secured in escrow")).toBeVisible();

    rerender(
      <TooltipProvider>
        <DvpSettlementTracker
          order={makeOrder({
            statusCode: "CLOSED",
            paymentProvider: "ONCHAIN",
            paymentTxHash: PAY_TX,
            deliveryTxHash: DELIVER_TX,
          })}
          chainId={84532}
        />
      </TooltipProvider>,
    );
    expect(
      screen.getByText("Your shares have been delivered to your wallet"),
    ).toBeVisible();

    rerender(
      <TooltipProvider>
        <DvpSettlementTracker
          order={makeOrder({
            statusCode: "DELIVERY_FAILED",
            paymentProvider: "ONCHAIN",
            paymentTxHash: PAY_TX,
          })}
          chainId={84532}
        />
      </TooltipProvider>,
    );
    expect(
      screen.getByText(/Your funds are fully protected in the escrow contract/),
    ).toBeVisible();

    rerender(
      <TooltipProvider>
        <DvpSettlementTracker
          order={makeOrder({
            statusCode: "REFUND_PENDING",
            paymentProvider: "ONCHAIN",
          })}
          chainId={84532}
        />
      </TooltipProvider>,
    );
    expect(
      screen.getByText("Automatic refund from escrow in progress…"),
    ).toBeVisible();

    rerender(
      <TooltipProvider>
        <DvpSettlementTracker
          order={makeOrder({
            statusCode: "REFUNDED",
            paymentProvider: "ONCHAIN",
            refundTxHash: REFUND_TX,
          })}
          chainId={84532}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Escrow refund completed")).toBeVisible();
  });
});

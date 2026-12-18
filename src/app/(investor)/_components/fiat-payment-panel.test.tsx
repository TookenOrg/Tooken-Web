import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  IssuanceOrder,
  IssuanceOrderFiatPayment,
  IssuanceOrderFiatPaymentStep,
} from "@/lib/api/types";
import { isFiatPaymentFinished } from "@/lib/fiat-payment";
import { OrderPaymentOptions } from "./order-payment-options";

const WALLET = "0x39FBDE8CA3312fCeb831f438D87B8BB0e4EccCA1";
const EURC_TX = `0x${"aa".repeat(32)}`;

const clock = vi.hoisted(() => ({ now: Date.parse("2026-12-04T12:00:00Z") }));

const state = vi.hoisted(() => ({
  custody: "custodial" as "custodial" | "external",
  verified: true,
  payment: null as IssuanceOrderFiatPayment | null,
  start: vi.fn(),
}));

vi.mock("./use-now", () => ({ useNow: () => clock.now }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/api/hooks", () => ({
  useMyWallet: () => ({
    data: {
      user_id: 42,
      has_wallet: true,
      wallet_address: WALLET,
      custody: state.custody,
      is_verified: state.verified,
      can_pay_onchain: state.custody === "external" && state.verified,
    },
    isLoading: false,
  }),
  useOrderFiatPayment: () => ({
    data: state.payment,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useStartFiatPayment: () => ({
    mutateAsync: state.start,
    isPending: false,
    isError: false,
    error: null,
  }),
}));

function makeOrder(overrides: Partial<IssuanceOrder> = {}): IssuanceOrder {
  return {
    userId: 42,
    orderRef: "ORD-EUR-1",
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

function step(
  name: IssuanceOrderFiatPaymentStep["name"],
  status: IssuanceOrderFiatPaymentStep["status"],
  evidence?: string,
): IssuanceOrderFiatPaymentStep {
  return { name, status, evidence: evidence ?? null };
}

function makePayment(
  overrides: Partial<IssuanceOrderFiatPayment> = {},
): IssuanceOrderFiatPayment {
  return {
    orderRef: "ORD-EUR-1",
    method: "SEPA_TRANSFER",
    status: "EURC_RECEIVED",
    amount: "1020.00",
    currency: "EUR",
    wireReference: "EXT2EBE1F767D4443F9A3",
    investorWallet: WALLET,
    steps: [
      step("EUR_PAYMENT", "DONE", "deposit-123"),
      step("EURC_CONVERSION", "DONE", EURC_TX),
      step("ESCROW_PAYMENT", "PENDING"),
      step("SETTLEMENT", "PENDING"),
    ],
    createdAt: "2026-12-04T12:00:00Z",
    updatedAt: "2026-12-04T12:01:00Z",
    ...overrides,
  };
}

function renderOptions(order = makeOrder()) {
  return render(
    <TooltipProvider>
      <OrderPaymentOptions
        order={order}
        onchainCheckout={<p>MetaMask checkout</p>}
      />
    </TooltipProvider>,
  );
}

beforeEach(() => {
  state.custody = "custodial";
  state.verified = true;
  state.payment = null;
  state.start.mockReset();
});

describe("OrderPaymentOptions", () => {
  it("selects the euro payment for a platform wallet, MetaMask one click away", async () => {
    state.start.mockResolvedValue(makePayment());
    renderOptions();

    expect(screen.getByRole("radio", { name: /pay in euros/i })).toBeChecked();
    expect(screen.queryByText("MetaMask checkout")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /by SEPA transfer/i }));
    await waitFor(() => expect(state.start).toHaveBeenCalledWith("ORD-EUR-1"));

    fireEvent.click(screen.getByRole("radio", { name: /crypto wallet/i }));
    expect(screen.getByText("MetaMask checkout")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /by SEPA transfer/i }),
    ).not.toBeInTheDocument();
  });

  it("selects the investor's own wallet when it is ready", () => {
    state.custody = "external";
    renderOptions();

    expect(screen.getByRole("radio", { name: /crypto wallet/i })).toBeChecked();
    expect(screen.getByText("MetaMask checkout")).toBeInTheDocument();
  });

  it.each([
    ["an external wallet", { custody: "external" as const }, makeOrder()],
    ["an unverified wallet", { verified: false }, makeOrder()],
    ["a non-euro order", {}, makeOrder({ currencyCode: "USD" })],
    [
      "a lapsed reservation",
      {},
      makeOrder({ reservationExpiresAt: "2026-12-04T11:59:00Z" }),
    ],
  ])("does not offer euros for %s", (_, wallet, order) => {
    Object.assign(state, wallet);
    renderOptions(order);

    expect(
      screen.queryByRole("radio", { name: /pay in euros/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /by SEPA transfer/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("MetaMask checkout")).toBeInTheDocument();
  });

  it("follows the steps and hides the other ways to pay once started", () => {
    state.payment = makePayment();
    renderOptions();

    expect(screen.queryByText("MetaMask checkout")).not.toBeInTheDocument();
    expect(screen.getByText("deposit-123")).toBeInTheDocument();
    expect(screen.getByText(/conversion to eurc/i)).toBeInTheDocument();
    expect(
      screen.getByText("Your wallet pays the DvP escrow in EURC."),
    ).toBeInTheDocument();
  });

  it("keeps the other ways to pay hidden after a failure", () => {
    state.payment = makePayment({
      status: "FAILED",
      lastError: "Circle refused the transfer",
      steps: [
        step("EUR_PAYMENT", "DONE", "deposit-123"),
        step("EURC_CONVERSION", "FAILED"),
        step("ESCROW_PAYMENT", "PENDING"),
        step("SETTLEMENT", "PENDING"),
      ],
    });
    renderOptions();

    expect(screen.queryByText("MetaMask checkout")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Circle refused the transfer",
    );
  });
});

describe("isFiatPaymentFinished", () => {
  it.each([
    ["no payment", null, false],
    ["a running payment", makePayment(), false],
    ["a failed payment", makePayment({ status: "FAILED" }), true],
    [
      "a failed settlement",
      makePayment({
        status: "ESCROW_DEPOSITED",
        steps: [
          step("EUR_PAYMENT", "DONE"),
          step("EURC_CONVERSION", "DONE"),
          step("ESCROW_PAYMENT", "DONE"),
          step("SETTLEMENT", "FAILED"),
        ],
      }),
      true,
    ],
    [
      "a settled order",
      makePayment({
        status: "ESCROW_DEPOSITED",
        steps: [
          step("EUR_PAYMENT", "DONE"),
          step("EURC_CONVERSION", "DONE"),
          step("ESCROW_PAYMENT", "DONE"),
          step("SETTLEMENT", "DONE"),
        ],
      }),
      true,
    ],
  ])("%s", (_, payment, finished) => {
    expect(isFiatPaymentFinished(payment)).toBe(finished);
  });
});

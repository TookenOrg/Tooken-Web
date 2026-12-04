import { describe, expect, it } from "vitest";
import type { IssuanceOrder, OrderStatusCode } from "@/lib/api/types";
import {
  canInvestorCancelOrder,
  getAdminOrderActions,
  paymentProviderLabel,
  refundReasonLabel,
} from "./order-book";
import {
  isOrderActivelySettling,
  isOrderInFlight,
  isOrderSettled,
  ORDER_STATUS,
  orderStatusMeta,
} from "./status";

const ALL_THIRTEEN_STATUSES: OrderStatusCode[] = [
  "CREATED",
  "AWAITING_PAYMENT",
  "PAYMENT_CONFIRMED",
  "DELIVERY_IN_PROGRESS",
  "DELIVERY_FAILED",
  "DELIVERED",
  "CLOSED",
  "CANCELLED",
  "EXPIRED",
  "REFUND_PENDING",
  "REVERSAL_IN_PROGRESS",
  "REVERSAL_FAILED",
  "REFUNDED",
];

const NOW = Date.parse("2026-12-04T12:00:00Z");

function makeOrder(overrides: Partial<IssuanceOrder> = {}): IssuanceOrder {
  return {
    userId: 10,
    orderRef: "ORD-100",
    tokenQuantity: 5,
    realEstateId: 1,
    statusCode: "AWAITING_PAYMENT",
    unitPrice: "100.00000000",
    currencyCode: "EUR",
    grossAmount: "500.00",
    amountDue: "510.00",
    feeAmount: "10.00",
    fees: [],
    reservationExpiresAt: "2026-12-04T12:10:00Z",
    createdAt: "2026-12-04T11:55:00Z",
    updatedAt: "2026-12-04T11:55:00Z",
    paymentProvider: null,
    paymentTxHash: null,
    ...overrides,
  };
}

describe("13 issuance order statuses and settlement polling", () => {
  it("defines explicit labels for all 13 statuses and has no phantom COMPLETED entry", () => {
    expect(Object.keys(ORDER_STATUS)).toHaveLength(13);
    expect("COMPLETED" in ORDER_STATUS).toBe(false);
    for (const code of ALL_THIRTEEN_STATUSES) {
      const meta = orderStatusMeta(code);
      expect(meta.label).not.toBe("Unknown");
      expect(meta.label.length).toBeGreaterThan(0);
    }
  });

  it("stops polling once DELIVERED or CLOSED, and polls active settlement/refund states", () => {
    expect(isOrderSettled("DELIVERED")).toBe(true);
    expect(isOrderSettled("CLOSED")).toBe(true);
    expect(isOrderInFlight("DELIVERED")).toBe(false);
    expect(isOrderInFlight("CLOSED")).toBe(false);
    expect(isOrderInFlight("DELIVERY_FAILED")).toBe(false);
    expect(isOrderInFlight("REFUNDED")).toBe(false);

    expect(isOrderActivelySettling("PAYMENT_CONFIRMED")).toBe(true);
    expect(isOrderActivelySettling("DELIVERY_IN_PROGRESS")).toBe(true);
    expect(isOrderActivelySettling("REFUND_PENDING")).toBe(true);
    expect(isOrderActivelySettling("REVERSAL_IN_PROGRESS")).toBe(true);
    expect(isOrderActivelySettling("AWAITING_PAYMENT", false)).toBe(false);
    expect(isOrderActivelySettling("AWAITING_PAYMENT", true)).toBe(true);
  });

  it("formats paymentProvider and refundReason labels", () => {
    expect(paymentProviderLabel("ONCHAIN")).toBe("Stablecoin on Base");
    expect(paymentProviderLabel("MANUAL")).toBe("Bank transfer");
    expect(paymentProviderLabel(null)).toBe("Pending");
    expect(refundReasonLabel("PLATFORM")).toBe("Platform-initiated");
    expect(refundReasonLabel("INVESTOR_REQUEST")).toBe("Requested by investor");
    expect(refundReasonLabel(null)).toBeNull();
  });
});

describe("investor cancellation eligibility", () => {
  it("allows cancellation strictly while unpaid and before reservation expiry", () => {
    expect(canInvestorCancelOrder(makeOrder(), NOW)).toBe(true);
    expect(
      canInvestorCancelOrder(makeOrder({ paymentProvider: "ONCHAIN" }), NOW),
    ).toBe(false);
    expect(
      canInvestorCancelOrder(makeOrder({ paymentTxHash: "0xabc" }), NOW),
    ).toBe(false);
    expect(
      canInvestorCancelOrder(
        makeOrder({ reservationExpiresAt: "2026-12-04T11:59:59Z" }),
        NOW,
      ),
    ).toBe(false);
    expect(
      canInvestorCancelOrder(
        makeOrder({ statusCode: "PAYMENT_CONFIRMED" }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("admin order actions matrix", () => {
  it("blocks all mutations for MANAGER accounts", () => {
    const matrix = getAdminOrderActions(makeOrder(), {
      isAdmin: false,
      now: NOW,
    });
    expect(matrix).toMatchObject({
      canConfirmManualPayment: false,
      canRetryDelivery: false,
      canRefund: false,
      canCancelUnpaid: false,
    });
  });

  it("enables confirm-payment and cancel only for unpaid AWAITING_PAYMENT orders", () => {
    const unpaid = getAdminOrderActions(makeOrder(), {
      isAdmin: true,
      now: NOW,
    });
    expect(unpaid.canConfirmManualPayment).toBe(true);
    expect(unpaid.canCancelUnpaid).toBe(true);

    const alreadyOnChain = getAdminOrderActions(
      makeOrder({ paymentProvider: "ONCHAIN" }),
      { isAdmin: true, now: NOW },
    );
    expect(alreadyOnChain.canConfirmManualPayment).toBe(false);
    expect(alreadyOnChain.canCancelUnpaid).toBe(false);
  });

  it("enables retry-delivery on DELIVERY_FAILED and PAYMENT_CONFIRMED", () => {
    for (const statusCode of ["DELIVERY_FAILED", "PAYMENT_CONFIRMED"]) {
      const m = getAdminOrderActions(
        makeOrder({ statusCode, paymentProvider: "ONCHAIN" }),
        { isAdmin: true, now: NOW },
      );
      expect(m.canRetryDelivery).toBe(true);
      expect(m.canRefund).toBe(true);
    }
  });

  it("allows post-delivery refund ONLY for MANUAL orders before asset is funded, and blocks settled ONCHAIN orders with explanation", () => {
    const settledOnChain = getAdminOrderActions(
      makeOrder({ statusCode: "CLOSED", paymentProvider: "ONCHAIN" }),
      { isAdmin: true, now: NOW, assetStatus: "fundraising" },
    );
    expect(settledOnChain.canRefund).toBe(false);
    expect(settledOnChain.onChainSettledRefundBlockedReason).toMatch(
      /Atomic DvP settlement/,
    );

    const settledManualOpen = getAdminOrderActions(
      makeOrder({ statusCode: "CLOSED", paymentProvider: "MANUAL" }),
      { isAdmin: true, now: NOW, assetStatus: "fundraising" },
    );
    expect(settledManualOpen.canRefund).toBe(true);

    const settledManualUnknownAsset = getAdminOrderActions(
      makeOrder({ statusCode: "CLOSED", paymentProvider: "MANUAL" }),
      { isAdmin: true, now: NOW, assetStatus: undefined },
    );
    expect(settledManualUnknownAsset.canRefund).toBe(false);

    const settledManualClosed = getAdminOrderActions(
      makeOrder({ statusCode: "CLOSED", paymentProvider: "MANUAL" }),
      { isAdmin: true, now: NOW, assetStatus: "closed" },
    );
    expect(settledManualClosed.canRefund).toBe(false);

    const reversalFailedManual = getAdminOrderActions(
      makeOrder({ statusCode: "REVERSAL_FAILED", paymentProvider: "MANUAL" }),
      { isAdmin: true, now: NOW, assetStatus: "fundraising" },
    );
    expect(reversalFailedManual.canRefund).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  canInvest,
  isOrderInFlight,
  isOrderSettled,
  orderPollInterval,
  orderStatusMeta,
  orderTimeline,
} from "./status";

const states = (code: string) => orderTimeline(code).map((s) => s.state);

describe("orderTimeline", () => {
  it("tracks the happy path", () => {
    expect(states("AWAITING_PAYMENT")).toEqual([
      "done",
      "current",
      "upcoming",
      "upcoming",
    ]);
    expect(states("PAYMENT_CONFIRMED")).toEqual([
      "done",
      "done",
      "current",
      "upcoming",
    ]);
    expect(states("CLOSED")).toEqual(["done", "done", "done", "done"]);
  });

  it("marks the failing step", () => {
    expect(states("EXPIRED")).toEqual([
      "done",
      "failed",
      "upcoming",
      "upcoming",
    ]);
    expect(states("DELIVERY_FAILED")).toEqual([
      "done",
      "done",
      "failed",
      "upcoming",
    ]);
  });
});

describe("order status helpers", () => {
  it("knows which orders still move", () => {
    expect(isOrderInFlight("AWAITING_PAYMENT")).toBe(true);
    expect(isOrderInFlight("PAYMENT_CONFIRMED")).toBe(true);
    expect(isOrderInFlight("CLOSED")).toBe(false);
    expect(isOrderInFlight(undefined)).toBe(false);
  });

  it("treats delivered and closed orders as settled", () => {
    expect(isOrderSettled("CLOSED")).toBe(true);
    expect(isOrderSettled("DELIVERED")).toBe(true);
    expect(isOrderSettled("AWAITING_PAYMENT")).toBe(false);
  });

  it("falls back to a neutral label for unknown codes", () => {
    expect(orderStatusMeta("SOMETHING_NEW").tone).toBe("neutral");
  });
});

describe("orderPollInterval", () => {
  const reservationExpiresAt = "2026-12-18T07:54:06.923Z";
  const deadline = Date.parse(reservationExpiresAt);

  it.each([
    ["stops for closed orders", { statusCode: "CLOSED" }, -60_000, 2500, false],
    ["stops for expired orders", { statusCode: "EXPIRED" }, 5000, 2500, false],
    ["slows down unpaid orders", {}, -600_000, 2500, 30_000],
    ["targets the grace deadline", {}, -16_500, 2500, 18_000],
    ["waits past the expiry", {}, -1000, 2500, 2500],
    ["slows down once grace has passed", {}, 2000, 2500, 30_000],
    ["enforces the minimum delay", {}, 1000, 2500, 1000],
    [
      "slows down with an invalid expiry",
      { reservationExpiresAt: "invalid" },
      0,
      2500,
      30_000,
    ],
    [
      "stays fast with a provider",
      { paymentProvider: "CIRCLE" },
      -600_000,
      2500,
      2500,
    ],
    [
      "stays fast with a tx hash",
      { paymentTxHash: "0xabc" },
      -600_000,
      4000,
      4000,
    ],
    [
      "stays fast after payment confirmation",
      { statusCode: "PAYMENT_CONFIRMED" },
      -600_000,
      4000,
      4000,
    ],
    [
      "stays fast for pending refunds",
      { statusCode: "REFUND_PENDING" },
      3_600_000,
      2500,
      2500,
    ],
  ] as const)("%s", (_name, overrides, offsetMs, fastMs, expected) => {
    const order = {
      statusCode: "AWAITING_PAYMENT" as const,
      reservationExpiresAt,
      ...overrides,
    };

    expect(orderPollInterval(order, fastMs, deadline + offsetMs)).toBe(
      expected,
    );
  });
});

describe("canInvest", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");

  it("requires a verified KYC", () => {
    expect(canInvest("approved", null, now)).toBe(false);
    expect(canInvest("submitted", null, now)).toBe(false);
    expect(canInvest("verified", null, now)).toBe(true);
  });

  it("rejects an expired KYC", () => {
    expect(canInvest("verified", "2025-12-31T23:59:59Z", now)).toBe(false);
    expect(canInvest("verified", "2027-01-01T00:00:00Z", now)).toBe(true);
  });
});

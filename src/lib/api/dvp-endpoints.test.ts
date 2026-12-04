import Cookies from "js-cookie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_COOKIE, REFRESH_COOKIE } from "@/lib/auth/session";
import { ApiError, apiRequest } from "./client";
import { orderApi, platformApi, usersApi } from "./endpoints";

function jwt(payload: object): string {
  const encode = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${encode({ alg: "HS256" })}.${encode(payload)}.sig`;
}

const future = Math.floor(Date.now() / 1000) + 3600;
const ACCESS = jwt({
  userId: 42,
  role: "USER",
  tokenUse: "access",
  exp: future,
});
const REFRESH = jwt({ userId: 42, tokenUse: "refresh", exp: future + 7200 });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  Cookies.set(ACCESS_COOKIE, ACCESS);
  Cookies.set(REFRESH_COOKIE, REFRESH);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  Cookies.remove(ACCESS_COOKIE);
  Cookies.remove(REFRESH_COOKIE);
});

describe("API envelope conventions and strict JSON payloads", () => {
  it("reads /users/me/wallet, /users/me/wallet/challenge and POST /users/me/wallet at JSON root without .data", async () => {
    const walletStatus = {
      user_id: 42,
      has_wallet: true,
      wallet_address: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
      custody: "external" as const,
      is_verified: true,
      can_pay_onchain: true,
    };
    fetchMock.mockResolvedValueOnce(json(200, walletStatus));
    await expect(usersApi.myWallet()).resolves.toEqual(walletStatus);

    const challenge = {
      wallet_address: walletStatus.wallet_address,
      nonce: `0x${"aa".repeat(32)}`,
      message: "Tooken Wallet Ownership Verification\nNonce: 123",
      expires_at: "2026-12-04T11:45:00Z",
    };
    fetchMock.mockResolvedValueOnce(json(200, challenge));
    await expect(
      usersApi.createWalletChallenge(
        "  0x71C7656EC7ab88b098defB751B7401B5f6d8976F  ",
      ),
    ).resolves.toEqual(challenge);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      wallet_address: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
    });

    // Blank label is omitted so strict decoding sees no empty/extra field
    fetchMock.mockResolvedValueOnce(json(200, walletStatus));
    await expect(
      usersApi.linkWallet({
        wallet_address: walletStatus.wallet_address,
        signature: `0x${"bb".repeat(65)}`,
        label: "   ",
      }),
    ).resolves.toEqual(walletStatus);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual({
      wallet_address: walletStatus.wallet_address,
      signature: `0x${"bb".repeat(65)}`,
    });
  });

  it("reads GET /orders/{orderRef} at root while reading quote, submit-authorization, cancel, retry-delivery and refund from .data", async () => {
    const order = {
      userId: 42,
      orderRef: "ORD-1",
      tokenQuantity: 10,
      realEstateId: 1,
      statusCode: "PAYMENT_CONFIRMED",
      unitPrice: "100.00000000",
      currencyCode: "EUR",
      grossAmount: "1000.00",
      amountDue: "1020.00",
      feeAmount: "20.00",
      fees: [],
      reservationExpiresAt: "2099-01-01T00:00:00Z",
      createdAt: "2026-12-04T10:00:00Z",
      updatedAt: "2026-12-04T10:01:00Z",
    };

    // GET /orders/{orderRef} -> root
    fetchMock.mockResolvedValueOnce(json(200, order));
    await expect(orderApi.get("ORD-1")).resolves.toEqual(order);

    // GET /payment-quote -> .data
    const quotePayload = { orderRef: "ORD-1", chainId: 84532 };
    fetchMock.mockResolvedValueOnce(
      json(200, { message: "Quote generated", data: quotePayload }),
    );
    await expect(orderApi.paymentQuote("ORD-1")).resolves.toEqual(quotePayload);

    // POST /submit-authorization -> .data + message, strict 4 keys
    fetchMock.mockResolvedValueOnce(
      json(200, {
        message: "Escrow deposit confirmed",
        data: { txHash: "0xdeadbeef", order },
      }),
    );
    await expect(
      orderApi.submitAuthorization("ORD-1", {
        validAfter: 0,
        validBefore: 1764849000,
        nonce: `0x${"cc".repeat(32)}`,
        signature: `0x${"dd".repeat(65)}`,
      }),
    ).resolves.toEqual({
      txHash: "0xdeadbeef",
      order,
      message: "Escrow deposit confirmed",
    });
    expect(
      Object.keys(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).sort(),
    ).toEqual(["nonce", "signature", "validAfter", "validBefore"]);

    // POST /cancel & /retry-delivery send no body and unwrap .data
    fetchMock.mockResolvedValueOnce(
      json(200, {
        message: "Cancelled",
        data: { ...order, statusCode: "CANCELLED" },
      }),
    );
    const cancelled = await orderApi.cancel("ORD-1");
    expect(cancelled.statusCode).toBe("CANCELLED");
    expect(fetchMock.mock.calls[3][1]?.body).toBeUndefined();

    fetchMock.mockResolvedValueOnce(
      json(200, { message: "Retrying", data: order }),
    );
    await expect(orderApi.retryDelivery("ORD-1")).resolves.toEqual(order);
    expect(fetchMock.mock.calls[4][1]?.body).toBeUndefined();

    // POST /refund sends strict { reason } and unwraps .data
    fetchMock.mockResolvedValueOnce(
      json(200, {
        message: "Refunded",
        data: { ...order, statusCode: "REFUNDED", refundReason: "PLATFORM" },
      }),
    );
    const refunded = await orderApi.refund("ORD-1", "PLATFORM");
    expect(refunded.statusCode).toBe("REFUNDED");
    expect(JSON.parse(String(fetchMock.mock.calls[5][1]?.body))).toEqual({
      reason: "PLATFORM",
    });
  });

  it("omits blank ownerAddress on POST /trex/init/dvp-escrow", async () => {
    fetchMock.mockResolvedValueOnce(json(202, { message: "Queued" }));
    await platformApi.deployDvPEscrow({
      eurcAddress: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42",
      usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      feeTreasuryAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      ownerAddress: "   ",
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      eurcAddress: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42",
      usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      feeTreasuryAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    });
  });

  it("maps exceeded timeoutMs to ApiError(408)", async () => {
    fetchMock.mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        }),
    );

    const err = await apiRequest("/slow-onchain", { timeoutMs: 15 }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 408 });
  });
});

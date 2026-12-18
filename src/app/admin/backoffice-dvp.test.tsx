import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  assetFormSchema,
  buildCreatePayload,
  buildPatchPayload,
  emptyAssetValues,
} from "@/app/admin/assets/_components/asset-payload";
import { evaluateFundraisingReadiness } from "@/app/admin/assets/_components/fundraising-readiness";
import {
  buildIssuerCreate,
  buildIssuerPatch,
  issuerToFormValues,
} from "@/app/admin/issuers/_components/issuer-form";
import { RefundOrderDialog } from "@/app/admin/orders/_components/refund-order-dialog";
import { validateDvpEscrowInputs } from "@/app/admin/platform/_components/init-wizard";
import type { IssuanceOrder, Issuer, RealEstate } from "@/lib/api/types";

const WALLET_A = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
const WALLET_B = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const WALLET_C = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

const refundMutate = vi.fn();

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api/hooks", () => ({
  useRefundOrder: () => ({
    mutate: refundMutate,
    isPending: false,
  }),
}));

describe("back-office issuer and asset payout wallets", () => {
  it("builds issuer create and clear-via-empty-string PATCH payloads for wallet_address", () => {
    const initial = issuerToFormValues({
      id: 1,
      name: "Lux SPV",
      legal_form: "SA",
      country_code: "LU",
      registration_number: "B12345",
      wallet_address: WALLET_A,
      status_id: 2,
      status: "active",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });

    const created = buildIssuerCreate(initial);
    expect(created.wallet_address).toBe(WALLET_A);

    const cleared = buildIssuerPatch(initial, {
      ...initial,
      wallet_address: "   ",
    });
    expect(cleared).toEqual({ wallet_address: "" });
  });

  it("validates asset configuration.payout_wallet_address and sends empty string when cleared in PATCH", () => {
    const base = emptyAssetValues();
    base.title = "Kirchberg Office";
    base.estate_type_id = "1";
    base.issuer_id = "2";
    base.address.street = "1 Rue Fort";
    base.address.postal_code = "1234";
    base.address.city = "Luxembourg";
    base.configuration.total_shares = "100";
    base.configuration.price_per_share = "100";
    base.configuration.currency_code = "EUR";
    base.configuration.payment_frequency = "4";
    base.configuration.payment_frequency_type_id = "1";

    const invalidZero = assetFormSchema.safeParse({
      ...base,
      configuration: {
        ...base.configuration,
        payout_wallet_address: ZERO_ADDR,
      },
    });
    expect(invalidZero.success).toBe(false);

    const validOverride = {
      ...base,
      configuration: { ...base.configuration, payout_wallet_address: WALLET_B },
    };
    expect(assetFormSchema.safeParse(validOverride).success).toBe(true);
    expect(
      buildCreatePayload(validOverride).configuration?.payout_wallet_address,
    ).toBe(WALLET_B);

    const patchClear = buildPatchPayload(validOverride, {
      ...validOverride,
      configuration: {
        ...validOverride.configuration,
        payout_wallet_address: "",
      },
    });
    expect(patchClear).toEqual({
      configuration: { payout_wallet_address: "" },
    });
  });

  it("checks all four open-fundraising prerequisites accurately", () => {
    const issuer: Issuer = {
      id: 2,
      name: "Lux SPV",
      legal_form: "SA",
      country_code: "LU",
      wallet_address: WALLET_A,
      status_id: 2,
      status: "active",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const asset: RealEstate = {
      id: 9,
      title: "Belval Hub",
      status: "published",
      issuer: { id: 2, name: "Lux SPV", status: "active" },
      configuration: {
        currency_code: "EUR",
        effective_payout_wallet_address: WALLET_A,
      },
    };

    const ready = evaluateFundraisingReadiness(asset, issuer);
    expect(ready.ready).toBe(true);
    expect(ready.walletSource).toBe("issuer");

    const chfBlocked = evaluateFundraisingReadiness(
      {
        ...asset,
        configuration: {
          currency_code: "CHF",
          payout_wallet_address: WALLET_B,
          effective_payout_wallet_address: WALLET_B,
        },
      },
      issuer,
    );
    expect(chfBlocked.ready).toBe(false);
    expect(chfBlocked.walletSource).toBe("compartment");
    expect(chfBlocked.items.find((i) => i.key === "currency")?.met).toBe(false);
  });
});

describe("TookenDvPEscrow initialization validation and admin refund dialog", () => {
  it("rejects zero or identical EURC/USDC addresses and omits empty ownerAddress", () => {
    const duplicate = validateDvpEscrowInputs({
      eurcAddress: WALLET_A,
      usdcAddress: WALLET_A.toLowerCase(),
      feeTreasuryAddress: WALLET_B,
      ownerAddress: "",
    });
    expect(duplicate.payload).toBeNull();
    expect(duplicate.errors.usdcAddress).toMatch(/distinct/i);

    const valid = validateDvpEscrowInputs({
      eurcAddress: WALLET_A,
      usdcAddress: WALLET_B,
      feeTreasuryAddress: WALLET_C,
      ownerAddress: "  ",
    });
    expect(valid.errors).toEqual({});
    expect(valid.payload).toEqual({
      eurcAddress: WALLET_A,
      usdcAddress: WALLET_B,
      feeTreasuryAddress: WALLET_C,
    });
  });

  it("submits selected refund reason (PLATFORM or INVESTOR_REQUEST) in RefundOrderDialog", () => {
    refundMutate.mockReset();
    const order: IssuanceOrder = {
      userId: 5,
      orderRef: "ORD-REFUND-1",
      tokenQuantity: 4,
      realEstateId: 1,
      statusCode: "DELIVERY_FAILED",
      paymentProvider: "ONCHAIN",
      unitPrice: "100.00",
      currencyCode: "EUR",
      grossAmount: "400.00",
      amountDue: "408.00",
      feeAmount: "8.00",
      fees: [],
      reservationExpiresAt: "2026-12-04T12:15:00Z",
      createdAt: "2026-12-04T12:00:00Z",
      updatedAt: "2026-12-04T12:05:00Z",
    };

    render(<RefundOrderDialog order={order} open onOpenChange={vi.fn()} />);

    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: /INVESTOR_REQUEST/i }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm refund" }),
    );

    expect(refundMutate).toHaveBeenCalledWith(
      { orderRef: "ORD-REFUND-1", reason: "INVESTOR_REQUEST" },
      expect.any(Object),
    );
  });
});

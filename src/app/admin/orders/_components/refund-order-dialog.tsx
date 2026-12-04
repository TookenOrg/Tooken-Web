"use client";

import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { KeyValueList } from "@/components/app/key-value";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { errorMessage } from "@/lib/api/client";
import { useRefundOrder } from "@/lib/api/hooks";
import type { IssuanceOrder, RefundReason } from "@/lib/api/types";
import { formatNumber, formatRecordedMoney } from "@/lib/format";
import { paymentProviderLabel } from "@/lib/order-book";

export function RefundOrderDialog({
  order,
  investorLabel,
  open,
  onOpenChange,
  onRefunded,
}: {
  order: IssuanceOrder | null;
  investorLabel?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRefunded?: (order: IssuanceOrder) => void;
}) {
  const refund = useRefundOrder();
  const [reason, setReason] = useState<RefundReason>("PLATFORM");

  const isPostDeliveryManual =
    order?.paymentProvider === "MANUAL" &&
    (order.statusCode === "DELIVERED" ||
      order.statusCode === "CLOSED" ||
      order.statusCode === "REVERSAL_FAILED");

  const run = () => {
    if (!order) return;
    refund.mutate(
      { orderRef: order.orderRef, reason },
      {
        onSuccess: (updated) => {
          toast.success("Refund initiated", {
            description: `${updated.orderRef} is now ${updated.statusCode}.`,
          });
          onOpenChange(false);
          onRefunded?.(updated);
        },
        onError: (err) => {
          toast.error("Order could not be refunded", {
            description: errorMessage(err),
          });
        },
      },
    );
  };

  return (
    <ConfirmDialog
      open={open && !!order}
      onOpenChange={(next) => {
        if (refund.isPending) return;
        onOpenChange(next);
      }}
      title="Refund this order?"
      description={
        isPostDeliveryManual
          ? "Delivered ERC-3643 shares will be burned on-chain before marking this manual wire order as refunded. This operation may take up to 120 seconds."
          : order?.paymentProvider === "ONCHAIN"
            ? "100% of the escrowed stablecoins will be returned on-chain from TookenDvPEscrow to the investor's wallet (up to 120 seconds)."
            : "This paid order will be reversed and marked as refunded."
      }
      confirmLabel="Confirm refund"
      destructive
      pending={refund.isPending}
      onConfirm={run}
    >
      {order ? (
        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 px-4 py-1">
            <KeyValueList
              items={[
                { label: "Order reference", value: order.orderRef, mono: true },
                ...(investorLabel
                  ? [{ label: "Investor", value: investorLabel }]
                  : []),
                {
                  label: "Payment mode",
                  value: paymentProviderLabel(order.paymentProvider),
                },
                {
                  label: "Quantity",
                  value: `${formatNumber(order.tokenQuantity)} shares`,
                },
                {
                  label: "Amount paid",
                  value: (
                    <span className="font-semibold">
                      {formatRecordedMoney(order.amountDue, order.currencyCode)}
                    </span>
                  ),
                },
              ]}
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-ink">
              Refund reason
            </legend>
            <RadioGroup
              value={reason}
              onValueChange={(v) => setReason(v as RefundReason)}
              disabled={refund.isPending}
              className="space-y-2"
            >
              <Label
                htmlFor="refund-reason-platform"
                className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-3 text-xs font-normal has-[[data-state=checked]]:border-ink has-[[data-state=checked]]:bg-muted/40"
              >
                <RadioGroupItem
                  id="refund-reason-platform"
                  value="PLATFORM"
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium text-ink">
                    Platform-initiated (PLATFORM)
                  </span>
                  <span className="block text-muted-foreground">
                    Technical obstacle, compliance check, or offering issue.
                  </span>
                </span>
              </Label>
              <Label
                htmlFor="refund-reason-investor"
                className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-3 text-xs font-normal has-[[data-state=checked]]:border-ink has-[[data-state=checked]]:bg-muted/40"
              >
                <RadioGroupItem
                  id="refund-reason-investor"
                  value="INVESTOR_REQUEST"
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium text-ink">
                    Requested by investor (INVESTOR_REQUEST)
                  </span>
                  <span className="block text-muted-foreground">
                    Commercial withdrawal or cancellation requested by the
                    subscriber.
                  </span>
                </span>
              </Label>
            </RadioGroup>
          </fieldset>

          {refund.isPending ? (
            <output className="flex items-center gap-2 rounded-md border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs text-cyan-950">
              <Loader2
                className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden
              />
              <span>
                Executing on-chain transaction on Base (may take up to 120s)…
              </span>
            </output>
          ) : null}
        </div>
      ) : null}
    </ConfirmDialog>
  );
}

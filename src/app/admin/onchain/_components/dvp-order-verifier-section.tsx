"use client";

import { useQuery } from "@tanstack/react-query";
import { ReceiptText, Search } from "lucide-react";
import { useState } from "react";
import { FormField } from "@/components/app/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { orderApi } from "@/lib/api/endpoints";
import { queryKeys } from "@/lib/api/hooks";
import type { IssuanceOrder, PlatformContracts } from "@/lib/api/types";
import {
  errField,
  fetchDvpOrderOnChain,
  okField,
  type RpcField,
  summarizeSectionStatus,
} from "@/lib/web3/onchain-health";
import {
  CollapsibleHealthSection,
  HealthCheckTable,
  HealthStatusBadge,
} from "./health-check-table";

export function DvpOrderVerifierSection({
  platform,
  isDirectoryLoading = false,
  onRequestDirectory,
  open,
  onOpenChange,
  disabled = false,
}: {
  platform: PlatformContracts | undefined;
  isDirectoryLoading?: boolean;
  onRequestDirectory: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const [orderInput, setOrderInput] = useState("");
  const [submittedOrderRef, setSubmittedOrderRef] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();

  const recentOrdersQuery = useQuery({
    queryKey: queryKeys.orders,
    queryFn: orderApi.list,
    enabled: Boolean(open) && Boolean(platform) && !disabled,
    staleTime: 15_000,
    retry: false,
  });

  const orderCheckQuery = useQuery({
    queryKey: [
      "onchain-health",
      "dvp-order",
      platform?.chainId,
      submittedOrderRef,
    ],
    queryFn: async () => {
      if (!platform || !submittedOrderRef) return [];
      let backendOrder: RpcField<IssuanceOrder>;
      try {
        const ord = await orderApi.get(submittedOrderRef);
        backendOrder = okField(ord);
      } catch (err) {
        backendOrder = errField(err);
      }
      return fetchDvpOrderOnChain({
        platform,
        orderRef: submittedOrderRef,
        backendOrder,
      });
    },
    enabled: Boolean(platform) && Boolean(submittedOrderRef) && !disabled,
    staleTime: 15_000,
    retry: false,
  });

  const rows = orderCheckQuery.data ?? [];
  const sectionStatus =
    rows.length > 0 ? summarizeSectionStatus(rows) : undefined;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = orderInput.trim();
    if (!trimmed) {
      setFieldError("Enter an order reference (for example ORD-…).");
      return;
    }
    setFieldError(undefined);
    if (!platform) {
      onRequestDirectory();
    }
    if (trimmed === submittedOrderRef && platform) {
      void orderCheckQuery.refetch();
    } else {
      setSubmittedOrderRef(trimmed);
    }
  };

  const recentOrders = (recentOrdersQuery.data ?? []).slice(0, 5);

  return (
    <CollapsibleHealthSection
      id="section-order"
      title="DvP order verifier"
      description="Compute keccak256(orderRef), read escrow.getDeposit(orderKey) directly on-chain, check emergency unlock timing, and cross-verify against the backend order status."
      icon={ReceiptText}
      status={sectionStatus}
      disabled={disabled}
      isRefreshing={isDirectoryLoading || orderCheckQuery.isFetching}
      onRefresh={
        submittedOrderRef ? () => void orderCheckQuery.refetch() : undefined
      }
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="space-y-4 p-4 sm:p-5">
        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <FormField
              label="Order reference (orderRef)"
              htmlFor="dvp-order-ref-input"
              error={fieldError}
            >
              <Input
                id="dvp-order-ref-input"
                placeholder="ORD-2026-…"
                value={orderInput}
                onChange={(e) => {
                  setOrderInput(e.target.value);
                  if (fieldError) setFieldError(undefined);
                }}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs sm:text-sm"
              />
            </FormField>

            <Button type="submit" className="w-full gap-1.5 sm:w-auto">
              <Search className="size-4" aria-hidden />
              <span>Inspect order</span>
            </Button>
          </div>

          {recentOrders.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>Recent orders:</span>
              {recentOrders.map((order) => (
                <button
                  key={order.orderRef}
                  type="button"
                  onClick={() => {
                    setOrderInput(order.orderRef);
                    setFieldError(undefined);
                    setSubmittedOrderRef(order.orderRef);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 font-mono text-xs text-ink transition hover:bg-muted"
                >
                  <span>{order.orderRef}</span>
                  <span className="text-[10px] text-muted-foreground">
                    ({order.statusCode})
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </form>
      </div>

      {submittedOrderRef ? (
        <div className="border-t border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/25 px-4 py-2.5 text-xs sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">Order reference</span>
              <span className="font-mono font-semibold text-ink">
                {submittedOrderRef}
              </span>
            </div>
            {sectionStatus ? (
              <HealthStatusBadge status={sectionStatus} />
            ) : null}
          </div>

          {orderCheckQuery.isPending ? (
            <div className="px-4 py-6 text-xs text-muted-foreground sm:px-5">
              Reading escrow deposit and backend order state…
            </div>
          ) : orderCheckQuery.error ? (
            <div
              className="px-4 py-6 text-xs text-red-700 sm:px-5"
              role="alert"
            >
              Failed to inspect order:{" "}
              {orderCheckQuery.error instanceof Error
                ? orderCheckQuery.error.message
                : "RPC error"}
            </div>
          ) : (
            <HealthCheckTable
              rows={rows}
              chainId={platform?.chainId}
              ariaLabel={`DvP order checks for ${submittedOrderRef}`}
            />
          )}
        </div>
      ) : null}
    </CollapsibleHealthSection>
  );
}

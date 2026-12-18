"use client";

import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CircleAlert,
  FileQuestion,
  RefreshCw,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { ExecutionNoticeButton } from "@/components/app/execution-notice-button";
import { HashValue } from "@/components/app/hash-value";
import { ImageWithLoader } from "@/components/app/image-with-loader";
import { KeyValueList } from "@/components/app/key-value";
import { PageHeader } from "@/components/app/page-header";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { estateCover } from "@/components/app/real-estate-card";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/app/states";
import {
  OrderStatusBadge,
  RealEstateStatusBadge,
} from "@/components/app/status-badges";
import { TookenLoader } from "@/components/app/tooken-loader";
import { Button } from "@/components/ui/button";
import { ApiError, errorMessage } from "@/lib/api/client";
import { useCancelOrder, useOrder, useRealEstate } from "@/lib/api/hooks";
import { useSession } from "@/lib/auth/session-context";
import {
  formatDateTime,
  formatNumber,
  formatPercent,
  formatRecordedMoney,
} from "@/lib/format";
import {
  canInvestorCancelOrder,
  hasPaymentCurrency,
  paymentProviderLabel,
  refundReasonLabel,
  reservationDeadlineState,
} from "@/lib/order-book";
import { isOrderInFlight, isOrderSettled, orderStatusMeta } from "@/lib/status";
import { cn } from "@/lib/utils";
import {
  DvpCheckoutPanel,
  DvpSettlementTracker,
} from "../../_components/dvp-checkout-panel";
import { EmergencyReclaimPanel } from "../../_components/emergency-reclaim-panel";
import { OrderPaymentOptions } from "../../_components/order-payment-options";
import { OrderTimeline } from "../../_components/order-timeline";
import { useNow } from "../../_components/use-now";

const FEE_LABEL: Record<string, string> = { ENTRY: "Entry fee" };

export default function OrderDetailPage() {
  const params = useParams<{ orderRef: string }>();
  const orderRef = params.orderRef ?? "";
  const { user, refreshUser } = useSession();
  const [directDepositTxHash, setDirectDepositTxHash] = useState<string | null>(
    null,
  );
  const [reclaimTxHash, setReclaimTxHash] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const query = useOrder(orderRef || undefined, {
    forcePoll: Boolean(directDepositTxHash || reclaimTxHash),
  });
  const cancelOrder = useCancelOrder();
  const order = query.data;
  const estate = useRealEstate(order?.realEstateId);
  const now = useNow(1000, order?.statusCode === "AWAITING_PAYMENT");

  const crumbs = [
    { label: "Dashboard", href: "/dashboard" },
    { label: "My orders", href: "/orders" },
    { label: orderRef },
  ];

  if (query.isLoading) return <PageSkeleton />;

  if (query.isError || !order) {
    const status =
      query.error instanceof ApiError ? query.error.status : undefined;
    return (
      <div>
        <PageHeader breadcrumbs={crumbs} title="Order" />
        <Panel>
          {status === 404 || status === 403 || !query.isError ? (
            <EmptyState
              icon={FileQuestion}
              title="Order not found"
              description={`No order with reference ${orderRef} is associated with your account.`}
              action={
                <Button asChild variant="outline" size="sm">
                  <Link href="/orders">
                    <ArrowLeft /> Back to my orders
                  </Link>
                </Button>
              }
            />
          ) : (
            <ErrorState error={query.error} onRetry={() => query.refetch()} />
          )}
        </Panel>
      </div>
    );
  }

  const meta = orderStatusMeta(order.statusCode);
  const awaiting = order.statusCode === "AWAITING_PAYMENT";
  const settled = isOrderSettled(order.statusCode);
  const live =
    isOrderInFlight(order.statusCode) ||
    Boolean(directDepositTxHash || reclaimTxHash);
  const canCancel = canInvestorCancelOrder(order, now);
  const refundReason = refundReasonLabel(order.refundReason);

  const handleConfirmCancel = () => {
    setCancelError(null);
    cancelOrder.mutate(order.orderRef, {
      onSuccess: () => {
        setCancelOpen(false);
        toast.success("Your order has been cancelled.");
      },
      onError: (err) => {
        setCancelOpen(false);
        setCancelError(errorMessage(err));
        if (err instanceof ApiError && err.status === 409) {
          void query.refetch();
        }
      },
    });
  };
  const title =
    estate.data?.title ??
    order.realEstateTitle ??
    `Offering #${order.realEstateId}`;
  const cover = estate.data ? estateCover(estate.data) : undefined;
  const tokenAddress =
    estate.data?.token?.address ?? estate.data?.contract_address;
  const cur = order.currencyCode;
  const deadline = reservationDeadlineState(order.reservationExpiresAt, now);
  const summary = awaiting
    ? deadline === "active"
      ? hasPaymentCurrency(order)
        ? `Payment of ${formatRecordedMoney(order.amountDue, cur)} is required by ${formatDateTime(order.reservationExpiresAt)}.`
        : "The payment currency is unavailable. Do not send a transfer until the order details can be confirmed."
      : deadline === "lapsed"
        ? "The reservation has ended. Wait for the order status to update before taking any action."
        : "The reservation deadline is unavailable. Check the order status before taking any action."
    : order.statusCode === "PAYMENT_CONFIRMED" ||
        order.statusCode === "DELIVERY_IN_PROGRESS"
      ? "Payment has been recorded. Delivery is being processed; no further payment is required."
      : settled
        ? "Your shares have been delivered."
        : order.statusCode === "REFUND_PENDING" ||
            order.statusCode === "REVERSAL_IN_PROGRESS"
          ? "A reversal or refund is being processed."
          : (meta.description ??
            "See the order status below for its progress.");

  return (
    <div>
      <PageHeader
        breadcrumbs={crumbs}
        eyebrow="Subscription order"
        title={<span className="font-mono">{order.orderRef}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <OrderStatusBadge code={order.statusCode} />
            <span>
              {formatNumber(order.tokenQuantity)} shares of {title} · placed{" "}
              {formatDateTime(order.createdAt)}
            </span>
          </span>
        }
        actions={
          <>
            {live ? (
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <RefreshCw
                  className={cn(
                    "size-3.5",
                    query.isFetching &&
                      "animate-spin motion-reduce:animate-none",
                  )}
                  aria-hidden
                />
                Auto-refreshing
              </span>
            ) : null}
            {canCancel ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCancelOpen(true)}
                disabled={cancelOrder.isPending}
              >
                <XCircle /> Cancel my order
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm">
              <Link href="/orders">
                <ArrowLeft /> All orders
              </Link>
            </Button>
          </>
        }
      />

      <div className="space-y-6">
        {cancelError ? (
          <div
            role="alert"
            className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-950"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{cancelError}</span>
          </div>
        ) : null}

        <Panel>
          <PanelHeader
            title="Order progress"
            actions={
              settled ? (
                <ExecutionNoticeButton orderRef={order.orderRef} />
              ) : null
            }
            description={
              order.statusCode === "DELIVERY_FAILED" ||
              order.statusCode === "REVERSAL_FAILED"
                ? undefined
                : summary
            }
          />
          <PanelBody>
            <OrderTimeline status={order.statusCode} />
            {order.statusCode === "DELIVERY_FAILED" ||
            order.statusCode === "REVERSAL_FAILED" ? (
              <div
                role="alert"
                className="mt-5 flex gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                {meta.description ?? "This order requires investigation."}
              </div>
            ) : null}
          </PanelBody>
        </Panel>

        <DvpSettlementTracker
          order={order}
          directDepositTxHash={directDepositTxHash}
        />

        <OrderPaymentOptions
          order={order}
          onchainCheckout={
            <DvpCheckoutPanel
              order={order}
              user={user}
              refreshUser={refreshUser}
              onOrderRefresh={() => void query.refetch()}
              onDirectDepositMined={(tx) => setDirectDepositTxHash(tx)}
            />
          }
        />

        <EmergencyReclaimPanel
          order={order}
          onReclaimed={(tx) => {
            setReclaimTxHash(tx);
            void query.refetch();
          }}
        />

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="min-w-0 space-y-6 lg:col-span-7">
            <Panel>
              <PanelHeader
                title="Amount breakdown"
                description={
                  hasPaymentCurrency(order)
                    ? `All amounts in ${cur}. Unit price fixed when the order was placed.`
                    : "Currency unavailable. Unit price fixed when the order was placed."
                }
              />
              <PanelBody>
                <KeyValueList
                  items={[
                    {
                      label: "Quantity",
                      value: `${formatNumber(order.tokenQuantity)} shares`,
                    },
                    {
                      label: "Unit price",
                      value: formatRecordedMoney(order.unitPrice, cur),
                    },
                    {
                      label: "Gross amount",
                      value: formatRecordedMoney(order.grossAmount, cur),
                    },
                    ...(order.fees?.length
                      ? order.fees.map((f) => ({
                          label: `${FEE_LABEL[f.code] ?? f.code} (${formatPercent(f.rate)})`,
                          hint: `on ${formatRecordedMoney(f.baseAmount, cur)}`,
                          value: formatRecordedMoney(f.amount, cur),
                        }))
                      : [
                          {
                            label: "Fees",
                            value: formatRecordedMoney("0", cur),
                          },
                        ]),
                  ]}
                />
                <div className="mt-2 flex items-center justify-between border-t border-border pt-3">
                  <span className="text-sm font-semibold text-ink">
                    Amount due
                  </span>
                  <span className="text-lg font-semibold text-ink tabular">
                    {formatRecordedMoney(order.amountDue, cur)}
                  </span>
                </div>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title="On-chain delivery"
                description="ERC-3643 security tokens and escrow settlement transactions."
              />
              <PanelBody>
                <KeyValueList
                  items={[
                    {
                      label: "Payment mode",
                      value: paymentProviderLabel(order.paymentProvider),
                    },
                    ...(order.paymentTxHash
                      ? [
                          {
                            label: "Escrow deposit tx",
                            value: (
                              <HashValue
                                value={order.paymentTxHash}
                                explorerKind="tx"
                              />
                            ),
                          },
                        ]
                      : []),
                    {
                      label: "Delivery transaction",
                      value: order.deliveryTxHash ? (
                        <HashValue
                          value={order.deliveryTxHash}
                          explorerKind="tx"
                        />
                      ) : (
                        <span className="text-muted-foreground">
                          {live ? "Pending" : "—"}
                        </span>
                      ),
                    },
                    ...(order.refundTxHash
                      ? [
                          {
                            label: "Refund transaction",
                            value: (
                              <HashValue
                                value={order.refundTxHash}
                                explorerKind="tx"
                              />
                            ),
                          },
                        ]
                      : []),
                    ...(order.reversalTxHash
                      ? [
                          {
                            label: "Share reversal tx",
                            value: (
                              <HashValue
                                value={order.reversalTxHash}
                                explorerKind="tx"
                              />
                            ),
                          },
                        ]
                      : []),
                    ...(refundReason
                      ? [
                          {
                            label: "Refund reason",
                            value: refundReason,
                          },
                        ]
                      : []),
                    {
                      label: "Token contract",
                      value: tokenAddress ? (
                        <HashValue
                          value={tokenAddress}
                          explorerKind="address"
                        />
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      ),
                    },
                    {
                      label: "Token symbol",
                      value: estate.data?.token?.symbol ?? "—",
                    },
                    {
                      label: "Last update",
                      value: formatDateTime(order.updatedAt),
                    },
                  ]}
                />
              </PanelBody>
            </Panel>
          </div>

          <div className="min-w-0 space-y-6 lg:col-span-5">
            <Panel className="overflow-hidden">
              <PanelHeader title="Offering" />
              <Link
                href={`/real-estate/${order.realEstateId}`}
                className="group relative block aspect-[16/9] overflow-hidden border-b border-border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                aria-label={`View ${title}`}
              >
                {estate.isLoading ? (
                  <span
                    aria-hidden
                    className="flex size-full items-center justify-center"
                  >
                    <TookenLoader size={32} />
                  </span>
                ) : cover ? (
                  <ImageWithLoader
                    src={cover}
                    alt={title}
                    fill
                    sizes="(min-width: 1024px) 460px, 100vw"
                    className="object-cover transition duration-500 group-hover:scale-[1.02] motion-reduce:transition-none"
                    loaderSize={32}
                  />
                ) : (
                  <span
                    aria-hidden
                    className="flex size-full items-center justify-center bg-ink"
                  >
                    <Building2 className="size-9 text-white/25" />
                  </span>
                )}
              </Link>
              <PanelBody className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-ink">{title}</div>
                    {estate.data?.location?.city ? (
                      <div className="text-xs text-muted-foreground">
                        {estate.data.location.city}
                      </div>
                    ) : null}
                  </div>
                  {estate.data ? (
                    <RealEstateStatusBadge status={estate.data.status} />
                  ) : null}
                </div>
                {estate.data?.configuration ? (
                  <KeyValueList
                    items={[
                      {
                        label: "Current share price",
                        value: formatRecordedMoney(
                          estate.data.configuration.price_per_share,
                          estate.data.configuration.currency_code,
                        ),
                      },
                      {
                        label: "Target yield",
                        value: formatPercent(estate.data.configuration.yield),
                      },
                    ]}
                  />
                ) : null}
                <Button asChild variant="outline" size="sm" className="w-full">
                  <Link href={`/real-estate/${order.realEstateId}`}>
                    View offering <ArrowUpRight />
                  </Link>
                </Button>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader title="Record" />
              <PanelBody>
                <KeyValueList
                  items={[
                    {
                      label: "Reference",
                      value: <HashValue value={order.orderRef} full />,
                    },
                    {
                      label: "Status",
                      value: meta.label,
                    },
                    {
                      label: "Created",
                      value: formatDateTime(order.createdAt),
                    },
                    {
                      label: "Reservation end",
                      value: formatDateTime(order.reservationExpiresAt),
                    },
                  ]}
                />
              </PanelBody>
            </Panel>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancel this reservation?"
        description="Your reserved shares will be released immediately so other investors can subscribe. This cannot be undone."
        confirmLabel="Cancel my order"
        destructive
        pending={cancelOrder.isPending}
        onConfirm={handleConfirmCancel}
      />
    </div>
  );
}

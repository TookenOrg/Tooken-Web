"use client";

import {
  Check,
  CircleAlert,
  Euro,
  Landmark,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { HashValue } from "@/components/app/hash-value";
import { KeyValueList } from "@/components/app/key-value";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { Button } from "@/components/ui/button";
import { ApiError, errorMessage } from "@/lib/api/client";
import {
  useMyWallet,
  useOrderFiatPayment,
  useStartFiatPayment,
} from "@/lib/api/hooks";
import type {
  IssuanceOrder,
  IssuanceOrderFiatPayment,
  IssuanceOrderFiatPaymentStep,
  UserWalletStatus,
} from "@/lib/api/types";
import { isFiatPaymentFinished } from "@/lib/fiat-payment";
import { formatRecordedMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { resolveExplorerChainId } from "@/lib/web3/explorer";
import { useNow } from "./use-now";

const STEP_LABELS: Record<
  IssuanceOrderFiatPaymentStep["name"],
  { title: string; pending: string; evidence: string }
> = {
  EUR_PAYMENT: {
    title: "Euro payment",
    pending: "Your SEPA transfer is on its way to Circle (up to 15 minutes).",
    evidence: "Circle deposit",
  },
  EURC_CONVERSION: {
    title: "Conversion to EURC",
    pending: "Circle converts your euros and sends the EURC to your wallet.",
    evidence: "EURC transfer to your wallet",
  },
  ESCROW_PAYMENT: {
    title: "EURC payment into the escrow",
    pending: "Your wallet pays the DvP escrow in EURC.",
    evidence: "Escrow deposit",
  },
  SETTLEMENT: {
    title: "Settlement",
    pending: "The escrow swaps your EURC for your shares.",
    evidence: "Settlement",
  },
};

/** Whether the order can start a euro payment, wallet aside. */
function orderAcceptsEuros(order: IssuanceOrder, now: number): boolean {
  const expires = Date.parse(order.reservationExpiresAt);
  return (
    order.statusCode === "AWAITING_PAYMENT" &&
    !order.paymentProvider &&
    order.currencyCode === "EUR" &&
    Number.isFinite(expires) &&
    expires > now
  );
}

/** Only a verified wallet created by the platform can pay in euros. */
export function walletPaysInEuros(
  wallet: UserWalletStatus | undefined,
): boolean {
  return wallet?.custody === "custodial" && wallet.is_verified === true;
}

/**
 * True once a euro payment exists for the order: the other ways to pay are
 * then hidden so the investor cannot pay twice. A failed one stays blocking,
 * because the euros may already have been received.
 */
function useHasFiatPayment(order: IssuanceOrder): boolean {
  const query = useOrderFiatPayment(
    order.orderRef,
    order.currencyCode === "EUR",
  );
  return !!query.data;
}

/**
 * Offers the euro payment next to the other ways to pay (MetaMask, bank
 * details), passed as children, and hides them once a euro payment exists.
 */
export function OrderPaymentOptions({
  order,
  children,
}: {
  order: IssuanceOrder;
  children: React.ReactNode;
}) {
  const hasFiatPayment = useHasFiatPayment(order);
  return (
    <>
      <FiatPaymentPanel order={order} />
      {hasFiatPayment ? null : children}
    </>
  );
}

/**
 * Pays an order in euros for an investor without a wallet of their own: a
 * simulated SEPA transfer is converted to EURC by Circle, sent to the
 * investor's platform wallet, then paid into the DvP escrow. Once started,
 * the panel follows the four steps with their evidence.
 */
export function FiatPaymentPanel({ order }: { order: IssuanceOrder }) {
  const now = useNow(1000, order.statusCode === "AWAITING_PAYMENT");
  const isEuro = order.currencyCode === "EUR";
  const paymentQuery = useOrderFiatPayment(order.orderRef, isEuro);
  const payment = paymentQuery.data;
  const acceptsEuros = orderAcceptsEuros(order, now);
  const walletQuery = useMyWallet({ enabled: isEuro && acceptsEuros });
  const start = useStartFiatPayment();

  if (payment) {
    return (
      <FiatPaymentTracker
        payment={payment}
        refreshing={paymentQuery.isFetching}
        onRefresh={() => void paymentQuery.refetch()}
      />
    );
  }

  if (
    !acceptsEuros ||
    paymentQuery.isLoading ||
    paymentQuery.isError ||
    !walletPaysInEuros(walletQuery.data)
  ) {
    return null;
  }

  const handleStart = async () => {
    try {
      await start.mutateAsync(order.orderRef);
      toast.success("Euro payment started. Follow each step below.");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        void paymentQuery.refetch();
      }
    }
  };

  return (
    <Panel className="border-brand/40">
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Euro className="size-4 text-brand" aria-hidden />
            <span>Pay in euros</span>
          </span>
        }
        description="No crypto wallet needed: your euros are converted to EURC and paid into the escrow for you."
        actions={<StatusBadge tone="info">Test money</StatusBadge>}
      />
      <PanelBody className="space-y-4">
        <KeyValueList
          items={[
            {
              label: "Amount",
              value: (
                <span className="text-base font-semibold text-ink tabular">
                  {formatRecordedMoney(order.amountDue, order.currencyCode)}
                </span>
              ),
            },
            { label: "Method", value: "SEPA transfer (simulated)" },
          ]}
        />
        <p className="text-sm text-muted-foreground">
          Card payments are not available yet. This demo sends a simulated SEPA
          transfer: no real money moves, and the shares are delivered on Base
          Sepolia.
        </p>
        {start.isError ? (
          <div
            role="alert"
            className="flex gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {errorMessage(start.error)}
          </div>
        ) : null}
        <Button
          type="button"
          className="w-full bg-brand text-brand-foreground hover:bg-brand-light sm:w-auto"
          disabled={start.isPending}
          onClick={() => void handleStart()}
        >
          {start.isPending ? (
            <Loader2 className="animate-spin" aria-hidden />
          ) : (
            <Landmark aria-hidden />
          )}
          Pay {formatRecordedMoney(order.amountDue, order.currencyCode)} by SEPA
          transfer
        </Button>
      </PanelBody>
    </Panel>
  );
}

function FiatPaymentTracker({
  payment,
  refreshing,
  onRefresh,
}: {
  payment: IssuanceOrderFiatPayment;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const chainId = resolveExplorerChainId();
  const finished = isFiatPaymentFinished(payment);
  const failed =
    payment.status === "FAILED" ||
    payment.steps.some((s) => s.status === "FAILED");
  const current = payment.steps.findIndex((s) => s.status === "PENDING");

  return (
    <Panel
      className={cn(
        failed
          ? "border-red-300"
          : finished
            ? "border-emerald-300"
            : "border-brand/40",
      )}
    >
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Euro className="size-4 text-brand" aria-hidden />
            <span>Euro payment</span>
          </span>
        }
        description={`${formatRecordedMoney(payment.amount, payment.currency)} by SEPA transfer · reference ${payment.wireReference}`}
        actions={
          failed ? (
            <StatusBadge tone="danger">Needs attention</StatusBadge>
          ) : finished ? (
            <StatusBadge tone="success">Completed</StatusBadge>
          ) : (
            <StatusBadge tone="info" pulse>
              In progress
            </StatusBadge>
          )
        }
      />
      <PanelBody className="space-y-4">
        <ol className="space-y-3" aria-label="Euro payment steps">
          {payment.steps.map((step, i) => {
            const label = STEP_LABELS[step.name];
            const active = !failed && i === current;
            return (
              <li key={step.name} className="flex gap-3">
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                    step.status === "DONE" && "bg-emerald-100 text-emerald-700",
                    step.status === "FAILED" && "bg-red-100 text-red-700",
                    step.status === "PENDING" &&
                      (active
                        ? "bg-ink text-white"
                        : "bg-muted text-muted-foreground"),
                  )}
                  aria-hidden
                >
                  {step.status === "DONE" ? (
                    <Check className="size-4" />
                  ) : step.status === "FAILED" ? (
                    <CircleAlert className="size-4" />
                  ) : active ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    i + 1
                  )}
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium text-ink">
                    {label.title}
                    <span className="sr-only">
                      {" "}
                      ({step.status.toLowerCase()})
                    </span>
                  </p>
                  {step.evidence ? (
                    <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                      {label.evidence}:{" "}
                      {step.name === "EUR_PAYMENT" ? (
                        <span className="break-all font-mono text-ink">
                          {step.evidence}
                        </span>
                      ) : (
                        <HashValue
                          value={step.evidence}
                          chainId={chainId}
                          explorerKind="tx"
                        />
                      )}
                    </p>
                  ) : active ? (
                    <p className="text-xs text-muted-foreground">
                      {label.pending}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>

        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          Your wallet, managed by Tooken:{" "}
          <HashValue
            value={payment.investorWallet}
            chainId={chainId}
            explorerKind="address"
          />
        </p>

        {failed ? (
          <div
            role="alert"
            className="flex gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              The euro payment stopped and our team has been notified. Do not
              pay this order again.
              {payment.lastError ? ` Detail: ${payment.lastError}` : ""}
            </span>
          </div>
        ) : !finished && payment.lastError ? (
          <p className="text-xs text-muted-foreground">
            Waiting: {payment.lastError}
          </p>
        ) : null}

        {!finished ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw className={cn(refreshing && "animate-spin")} /> Refresh
          </Button>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

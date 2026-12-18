"use client";

import { Euro, Landmark, Wallet } from "lucide-react";
import { useState } from "react";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { useMyWallet } from "@/lib/api/hooks";
import type { IssuanceOrder, UserWalletStatus } from "@/lib/api/types";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";
import { stablecoinSymbolForCurrency } from "@/lib/web3/dvp";
import {
  FiatPaymentPanel,
  orderAcceptsEuros,
  useHasFiatPayment,
  walletPaysInEuros,
} from "./fiat-payment-panel";
import { OrderPaymentSection } from "./order-payment-section";
import { ReservationCountdown } from "./reservation-countdown";
import { useNow } from "./use-now";

export type PaymentMethod = "wallet" | "euros" | "bank";

/**
 * The method selected first: the investor's own wallet when it is ready, the
 * euro payment when Tooken manages their wallet, otherwise their own wallet,
 * whose panel guides them through linking it.
 */
export function defaultPaymentMethod(
  available: PaymentMethod[],
  wallet: UserWalletStatus | undefined,
): PaymentMethod {
  if (available.includes("wallet") && wallet?.can_pay_onchain) return "wallet";
  if (available.includes("euros")) return "euros";
  return available[0] ?? "bank";
}

/**
 * Lets the investor pick one way to pay an order awaiting payment, and shows
 * only that one. Once a euro payment exists, it alone is shown, so the order
 * cannot be paid twice. onchainCheckout is the MetaMask checkout: it also
 * renders the expired reservation notice, so it stays when nothing is payable.
 */
export function OrderPaymentOptions({
  order,
  onchainCheckout,
}: {
  order: IssuanceOrder;
  onchainCheckout: React.ReactNode;
}) {
  const awaiting =
    order.statusCode === "AWAITING_PAYMENT" && !order.paymentProvider;
  const now = useNow(1000, awaiting);
  const hasFiatPayment = useHasFiatPayment(order);
  const walletQuery = useMyWallet({ enabled: awaiting });
  const wallet = walletQuery.data;

  const stablecoin = stablecoinSymbolForCurrency(order.currencyCode);
  const reservationActive =
    awaiting && Date.parse(order.reservationExpiresAt) > now;
  const available: PaymentMethod[] = [];
  if (stablecoin) available.push("wallet");
  if (orderAcceptsEuros(order, now) && walletPaysInEuros(wallet))
    available.push("euros");
  available.push("bank");

  // A method picked by the investor sticks while it stays available; until
  // then the default follows the wallet, e.g. once MetaMask gets verified.
  const [chosen, setChosen] = useState<PaymentMethod | null>(null);
  const walletKnown = !walletQuery.isLoading;
  const selected =
    chosen && available.includes(chosen)
      ? chosen
      : defaultPaymentMethod(available, wallet);

  if (hasFiatPayment) return <FiatPaymentPanel order={order} />;

  if (!reservationActive) {
    return (
      <>
        {onchainCheckout}
        <OrderPaymentSection order={order} />
      </>
    );
  }

  const options: Record<
    PaymentMethod,
    {
      icon: React.ReactNode;
      title: string;
      description: string;
      badge?: { tone: Tone; label: string };
    }
  > = {
    wallet: {
      icon: <Wallet className="size-4" aria-hidden />,
      title: `Pay with my crypto wallet (${stablecoin ?? "stablecoin"})`,
      description:
        "Instant 1-click payment from your own Base wallet, such as MetaMask. No gas fees.",
      badge: wallet?.can_pay_onchain
        ? { tone: "success", label: "Wallet ready" }
        : { tone: "neutral", label: "Wallet to link" },
    },
    euros: {
      icon: <Euro className="size-4" aria-hidden />,
      title: "Pay in euros",
      description:
        "SEPA transfer, converted to EURC and paid into the escrow for you. No crypto wallet needed.",
      badge: { tone: "info", label: "Simplest" },
    },
    bank: {
      icon: <Landmark className="size-4" aria-hidden />,
      title: "Manual bank transfer",
      description:
        "Wire the amount yourself; shares are delivered once our team confirms the payment.",
    },
  };

  return (
    <>
      <Panel>
        <PanelHeader
          title="How would you like to pay?"
          description="Choose one method. You can switch until you start paying."
        />
        <PanelBody className="space-y-4">
          <ReservationCountdown expiresAt={order.reservationExpiresAt} />
          {walletKnown ? (
            <RadioGroup
              value={selected}
              onValueChange={(v) => setChosen(v as PaymentMethod)}
              aria-label="Payment method"
              className="gap-3"
            >
              {available.map((method) => {
                const o = options[method];
                const id = `payment-method-${method}`;
                return (
                  <label
                    key={method}
                    htmlFor={id}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                      selected === method
                        ? "border-brand bg-brand/5 ring-1 ring-brand"
                        : "border-border hover:bg-muted/40",
                    )}
                  >
                    <RadioGroupItem
                      value={method}
                      id={id}
                      aria-labelledby={`${id}-title`}
                      aria-describedby={`${id}-description`}
                      className="mt-1"
                    />
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-full",
                        selected === method
                          ? "bg-brand text-brand-foreground"
                          : "bg-muted text-ink",
                      )}
                    >
                      {o.icon}
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        <span
                          id={`${id}-title`}
                          className="text-sm font-medium text-ink"
                        >
                          {o.title}
                        </span>
                        {o.badge ? (
                          <StatusBadge tone={o.badge.tone}>
                            {o.badge.label}
                          </StatusBadge>
                        ) : null}
                      </span>
                      <span
                        id={`${id}-description`}
                        className="block text-xs text-muted-foreground"
                      >
                        {o.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </RadioGroup>
          ) : (
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
        </PanelBody>
      </Panel>

      {walletKnown ? (
        selected === "wallet" ? (
          onchainCheckout
        ) : selected === "euros" ? (
          <FiatPaymentPanel order={order} />
        ) : (
          <OrderPaymentSection order={order} showCountdown={false} />
        )
      ) : null}
    </>
  );
}

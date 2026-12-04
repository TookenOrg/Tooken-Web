"use client";

import { CheckCircle2, CircleAlert } from "lucide-react";
import Link from "next/link";
import { HashValue } from "@/components/app/hash-value";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { useIssuer } from "@/lib/api/hooks";
import type { Issuer, RealEstate } from "@/lib/api/types";
import { isValidNonZeroEvmAddress } from "@/lib/web3/dvp";

export type FundraisingPrerequisite = {
  key: "status" | "issuer" | "payout_wallet" | "currency";
  label: string;
  met: boolean;
  detail: string;
  fixHref?: string;
  fixLabel?: string;
};

export function evaluateFundraisingReadiness(
  asset: RealEstate,
  issuer?: Issuer | null,
): {
  ready: boolean;
  effectiveWallet: string | null;
  walletSource: "compartment" | "issuer" | "none";
  items: FundraisingPrerequisite[];
} {
  const isPublished = asset.status === "published";
  const issuerStatus = issuer?.status ?? asset.issuer?.status;
  const isIssuerActive = issuerStatus === "active";

  const compartmentOverride =
    asset.configuration?.payout_wallet_address?.trim() || "";
  const issuerDefault = issuer?.wallet_address?.trim() || "";
  const serverEffective =
    asset.configuration?.effective_payout_wallet_address?.trim() || "";

  const effectiveWallet =
    serverEffective || compartmentOverride || issuerDefault || null;
  const walletSource: "compartment" | "issuer" | "none" = compartmentOverride
    ? "compartment"
    : effectiveWallet
      ? "issuer"
      : "none";
  const hasValidPayoutWallet = Boolean(
    effectiveWallet && isValidNonZeroEvmAddress(effectiveWallet),
  );

  const currency =
    asset.configuration?.currency_code?.trim().toUpperCase() ?? "";
  const isSupportedCurrency = currency === "EUR" || currency === "USD";

  const items: FundraisingPrerequisite[] = [
    {
      key: "status",
      label: "Asset is published and tokenized",
      met: isPublished,
      detail: isPublished
        ? "Status is published."
        : `Current status is ${asset.status || "unknown"} (must be published).`,
    },
    {
      key: "issuer",
      label: "Attached issuer is active",
      met: isIssuerActive,
      detail: isIssuerActive
        ? `${issuer?.name ?? asset.issuer?.name ?? "Issuer"} is active.`
        : `Issuer status is ${issuerStatus || "unavailable"} (must be active).`,
      fixHref: asset.issuer?.id
        ? `/admin/issuers/${asset.issuer.id}`
        : `/admin/assets/${asset.id}/edit#general`,
      fixLabel: asset.issuer?.id ? "Open issuer" : "Select issuer",
    },
    {
      key: "payout_wallet",
      label: "Effective DvP payout wallet configured",
      met: hasValidPayoutWallet,
      detail: hasValidPayoutWallet
        ? walletSource === "compartment"
          ? `Using compartment override (${effectiveWallet}).`
          : `Inheriting issuer default wallet (${effectiveWallet}).`
        : "Neither the compartment nor the attached issuer has a payout wallet configured.",
      fixHref: `/admin/assets/${asset.id}/edit#configuration`,
      fixLabel: "Set payout wallet",
    },
    {
      key: "currency",
      label: "DvP-compatible currency (EUR or USD)",
      met: isSupportedCurrency,
      detail: isSupportedCurrency
        ? `${currency} settles on Base in ${currency === "EUR" ? "EURC" : "USDC"}.`
        : `Current currency is ${currency || "unset"} (only EUR and USD have configured EIP-3009 stablecoins).`,
      fixHref: `/admin/assets/${asset.id}/edit#configuration`,
      fixLabel: "Change currency",
    },
  ];

  return {
    ready: items.every((i) => i.met),
    effectiveWallet,
    walletSource,
    items,
  };
}

export function FundraisingReadinessChecklist({
  asset,
}: {
  asset: RealEstate;
}) {
  const issuerQuery = useIssuer(asset.issuer?.id);
  const readiness = evaluateFundraisingReadiness(asset, issuerQuery.data);

  return (
    <Panel>
      <PanelHeader
        title="Fundraising prerequisites"
        description="All four checks are enforced by the backend before opening primary-market subscriptions."
        actions={
          <StatusBadge tone={readiness.ready ? "success" : "warning"}>
            {readiness.ready ? "Ready to open" : "Action required"}
          </StatusBadge>
        }
      />
      <PanelBody className="space-y-4">
        <ul className="space-y-2.5" aria-label="Fundraising prerequisites">
          {readiness.items.map((item) => (
            <li
              key={item.key}
              className="flex flex-col gap-1 rounded-md border border-border px-3.5 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-2.5">
                {item.met ? (
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0 text-emerald-600"
                    aria-hidden
                  />
                ) : (
                  <CircleAlert
                    className="mt-0.5 size-4 shrink-0 text-amber-600"
                    aria-hidden
                  />
                )}
                <div>
                  <div className="font-medium text-ink">{item.label}</div>
                  <div className="text-xs text-muted-foreground">
                    {item.detail}
                  </div>
                </div>
              </div>
              {!item.met && item.fixHref ? (
                <Link
                  href={item.fixHref}
                  className="shrink-0 text-xs font-medium text-ink underline underline-offset-4"
                >
                  {item.fixLabel ?? "Configure"}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
        {readiness.effectiveWallet ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3.5 py-2 text-xs">
            <span className="text-muted-foreground">
              Effective DvP payout wallet (
              {readiness.walletSource === "compartment"
                ? "compartment override"
                : "inherited from issuer"}
              )
            </span>
            <HashValue value={readiness.effectiveWallet} />
          </div>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

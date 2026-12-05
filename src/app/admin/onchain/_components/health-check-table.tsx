"use client";

import { ChevronDown, type LucideIcon, Play, RefreshCw } from "lucide-react";
import { useState } from "react";
import { HashValue } from "@/components/app/hash-value";
import { Panel } from "@/components/app/panel";
import { ErrorState, TableSkeleton } from "@/components/app/states";
import { StatusBadge } from "@/components/app/status-badge";
import { Button } from "@/components/ui/button";
import { shortenHash } from "@/lib/format";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";
import {
  type HealthCheckRow,
  type HealthStatus,
  sameAddress,
} from "@/lib/web3/onchain-health";

const STATUS_META: Record<HealthStatus, { tone: Tone; label: string }> = {
  ok: { tone: "success", label: "OK" },
  warning: { tone: "warning", label: "Review" },
  error: { tone: "danger", label: "Error" },
  info: { tone: "neutral", label: "Info" },
};

const EMBEDDED_ADDRESS_RE = /0x[0-9a-fA-F]{40}/g;

/** Shortens inline 42-character hex addresses inside expected descriptions to prevent overflow on narrow screens. */
export function formatExpectedText(expected: string | undefined): string {
  if (!expected) return "—";
  return expected.replace(EMBEDDED_ADDRESS_RE, (match) =>
    shortenHash(match, 6),
  );
}

export function HealthStatusBadge({
  status,
  className,
}: {
  status: HealthStatus;
  className?: string;
}) {
  const meta = STATUS_META[status];
  return (
    <StatusBadge tone={meta.tone} className={className}>
      {meta.label}
    </StatusBadge>
  );
}

export function CollapsibleHealthSection({
  id,
  title,
  description,
  icon: Icon,
  status,
  disabled = false,
  isLoaded = true,
  isLoading = false,
  isRefreshing = false,
  error = null,
  onLoad,
  onRefresh,
  open: controlledOpen,
  onOpenChange,
  defaultOpen = false,
  headerBadge,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  icon?: LucideIcon;
  status?: HealthStatus;
  disabled?: boolean;
  isLoaded?: boolean;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: unknown;
  onLoad?: () => void;
  onRefresh?: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  headerBadge?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };
  const contentId = `${id}-content`;

  return (
    <Panel id={id} className="overflow-hidden scroll-mt-20">
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 bg-card px-4 py-4 sm:px-5",
          open && "border-b border-border",
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen(!open)}
          className="group flex min-w-0 flex-1 items-start gap-2.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-ink",
              !open && "-rotate-90",
            )}
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {Icon ? (
                <Icon
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              ) : null}
              <h2 className="text-sm font-semibold text-ink">{title}</h2>
              {headerBadge}
            </div>
            {description ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {description}
              </p>
            ) : null}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-2 pl-6 sm:pl-0">
          {disabled ? (
            <StatusBadge tone="neutral">Unavailable</StatusBadge>
          ) : !isLoaded ? (
            <StatusBadge tone="neutral">Not loaded</StatusBadge>
          ) : status ? (
            <HealthStatusBadge status={status} />
          ) : null}

          {!isLoaded && onLoad ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || isLoading || isRefreshing}
              onClick={onLoad}
              aria-label={`Load ${title}`}
              className="h-8 gap-1.5 px-2.5 text-xs"
            >
              {isLoading || isRefreshing ? (
                <RefreshCw className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Play className="size-3.5" aria-hidden />
              )}
              <span>Load</span>
            </Button>
          ) : onRefresh ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || isRefreshing}
              onClick={onRefresh}
              aria-label={`Refresh ${title}`}
              className="h-8 gap-1.5 px-2.5 text-xs"
            >
              <RefreshCw
                className={cn("size-3.5", isRefreshing && "animate-spin")}
                aria-hidden
              />
              <span>Refresh</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div id={contentId} hidden={!open}>
        {disabled ? (
          <div className="px-4 py-6 text-xs text-muted-foreground sm:px-5">
            Section disabled until the backend contract directory responds.
          </div>
        ) : !isLoaded && !isLoading ? (
          <div className="flex flex-col items-start justify-between gap-3 px-4 py-5 sm:flex-row sm:items-center sm:px-5">
            <p className="text-xs text-muted-foreground">
              On-chain data has not been loaded for this section yet.
            </p>
            {onLoad ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onLoad}
                className="h-8 gap-1.5 text-xs"
              >
                <Play className="size-3.5" aria-hidden />
                <span>Load section data</span>
              </Button>
            ) : null}
          </div>
        ) : isLoading ? (
          <TableSkeleton rows={4} cols={4} />
        ) : error ? (
          <ErrorState
            error={error}
            title={`Unable to read ${title.toLowerCase()}`}
            onRetry={onRefresh ?? onLoad}
            className="py-8"
          />
        ) : (
          children
        )}
      </div>
    </Panel>
  );
}

export function HealthCheckTable({
  rows,
  chainId,
  ariaLabel,
}: {
  rows: readonly HealthCheckRow[];
  chainId: number | null | undefined;
  ariaLabel?: string;
}) {
  if (rows.length === 0) {
    return (
      <p className="px-4 py-6 text-xs text-muted-foreground sm:px-5">
        No checks to display.
      </p>
    );
  }

  return (
    <table aria-label={ariaLabel} className="block w-full text-sm">
      <thead className="hidden border-b border-border bg-muted/35 text-[11px] font-medium uppercase tracking-wider text-muted-foreground md:block">
        <tr className="grid md:grid-cols-[minmax(0,1.35fr)_minmax(0,1.25fr)_minmax(0,1fr)_auto] md:items-center md:gap-4 md:px-5 md:py-2.5">
          <th scope="col" className="text-left font-medium">
            Check
          </th>
          <th scope="col" className="text-left font-medium">
            On-chain value
          </th>
          <th scope="col" className="text-left font-medium">
            Expected
          </th>
          <th scope="col" className="text-right font-medium">
            Status
          </th>
        </tr>
      </thead>

      <tbody className="block divide-y divide-border">
        {rows.map((row) => {
          const isAddressPrimary = Boolean(
            row.address && sameAddress(row.value, row.address),
          );
          const isOrderKey = row.id === "order-key";

          return (
            <tr
              key={row.id}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 px-4 py-3.5 transition-colors sm:px-5 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1.25fr)_minmax(0,1fr)_auto] md:items-center md:gap-4",
                row.status === "error" && "bg-red-50/40",
                row.status === "warning" && "bg-amber-50/35",
              )}
            >
              <td className="col-start-1 row-start-1 block min-w-0 space-y-1">
                <div className="break-words text-xs font-medium text-ink sm:text-sm">
                  {row.label}
                </div>
                {row.message ? (
                  <p
                    className={cn(
                      "break-words text-xs leading-relaxed",
                      row.status === "error"
                        ? "font-medium text-red-700"
                        : row.status === "warning"
                          ? "text-amber-800"
                          : "text-muted-foreground",
                    )}
                  >
                    {row.message}
                  </p>
                ) : null}
              </td>

              <td className="col-span-2 block min-w-0 md:col-span-1 md:col-start-2 md:row-start-1">
                <span className="mb-0.5 block text-[11px] font-medium uppercase tracking-wider text-muted-foreground md:hidden">
                  On-chain
                </span>
                {isOrderKey ? (
                  <HashValue
                    value={row.value}
                    size={8}
                    explorerKind="none"
                    chainId={chainId}
                  />
                ) : isAddressPrimary ? (
                  <HashValue
                    value={row.address}
                    explorerKind="address"
                    chainId={chainId}
                  />
                ) : (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 break-words font-mono text-xs text-ink">
                      {row.value}
                    </span>
                    {row.address ? (
                      <HashValue
                        value={row.address}
                        explorerKind="address"
                        chainId={chainId}
                        className="text-muted-foreground"
                      />
                    ) : null}
                  </div>
                )}
              </td>

              <td className="col-span-2 block min-w-0 md:col-span-1 md:col-start-3 md:row-start-1">
                <span className="mb-0.5 block text-[11px] font-medium uppercase tracking-wider text-muted-foreground md:hidden">
                  Expected
                </span>
                <span
                  className="block break-words text-xs text-muted-foreground"
                  title={row.expected}
                >
                  {formatExpectedText(row.expected)}
                </span>
              </td>

              <td className="col-start-2 row-start-1 block justify-self-end self-start md:col-start-4 md:self-center">
                <HealthStatusBadge status={row.status} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

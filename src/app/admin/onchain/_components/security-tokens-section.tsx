"use client";

import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Coins,
  Search,
  UserSearch,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { HashValue } from "@/components/app/hash-value";
import { EmptyState } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { realEstateApi } from "@/lib/api/endpoints";
import { queryKeys } from "@/lib/api/hooks";
import type {
  PlatformContracts,
  RealEstate,
  RealEstateSummary,
} from "@/lib/api/types";
import { useOptionalSession } from "@/lib/auth/session-context";
import { shortenHash } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  fetchTokenHealth,
  type HealthCheckRow,
  type HealthStatus,
  sameAddress,
  summarizeSectionStatus,
  type TokenInspectionResult,
} from "@/lib/web3/onchain-health";
import {
  CollapsibleHealthSection,
  HealthCheckTable,
  HealthStatusBadge,
} from "./health-check-table";

type TokenFilterMode = "all" | "attention" | "healthy";

type EnrichedTokenItem = {
  item: TokenInspectionResult;
  addressKey: string;
  status: HealthStatus;
  issueRows: HealthCheckRow[];
  passedCount: number;
  supplyText: string | null;
  isPaused: boolean;
  originalIndex: number;
};

const STATUS_SEVERITY_ORDER: Record<HealthStatus, number> = {
  error: 0,
  warning: 1,
  ok: 2,
  info: 3,
};

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await mapper(items[idx], idx);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function resolveAssetForToken(
  tokenAddress: string,
  summaries: readonly RealEstateSummary[],
): Promise<RealEstate | null> {
  const matched = summaries.find((item) =>
    sameAddress(item.contract_address, tokenAddress),
  );
  if (!matched) return null;
  try {
    return await realEstateApi.get(matched.id);
  } catch {
    return matched as RealEstate;
  }
}

export function SecurityTokensSection({
  platform,
  isLoaded,
  isDirectoryLoading = false,
  onLoad,
  open,
  onOpenChange,
  disabled = false,
  refreshNonce,
  onInspectInvestorForToken,
  onRowsChange,
}: {
  platform: PlatformContracts | undefined;
  isLoaded: boolean;
  isDirectoryLoading?: boolean;
  onLoad: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  refreshNonce: number;
  onInspectInvestorForToken: (tokenAddress: string) => void;
  onRowsChange?: (rows: HealthCheckRow[]) => void;
}) {
  const session = useOptionalSession();
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<TokenFilterMode>("all");
  const [manualExpanded, setManualExpanded] = useState<Record<string, boolean>>(
    {},
  );

  const catalogQuery = useQuery({
    queryKey: [...queryKeys.realEstates, session?.role ?? "staff"],
    queryFn: realEstateApi.list,
    enabled: isLoaded && Boolean(platform) && !disabled,
    staleTime: 15_000,
    retry: false,
  });

  const tokensQuery = useQuery({
    queryKey: [
      "onchain-health",
      "tokens",
      platform?.chainId,
      platform?.tokens.map((t) => t.address).join(",") ?? "",
      catalogQuery.dataUpdatedAt,
      refreshNonce,
    ],
    queryFn: async (): Promise<TokenInspectionResult[]> => {
      if (!platform || platform.tokens.length === 0) {
        return [];
      }
      const summaries = catalogQuery.data ?? [];
      return mapWithConcurrency(platform.tokens, 4, async (token) => {
        const linkedAsset = await resolveAssetForToken(
          token.address,
          summaries,
        );
        return fetchTokenHealth({ platform, token, linkedAsset });
      });
    },
    enabled:
      isLoaded && Boolean(platform) && !disabled && !catalogQuery.isPending,
    staleTime: 15_000,
    retry: false,
  });

  useEffect(() => {
    if (!isLoaded || !tokensQuery.data) return;
    onRowsChange?.(tokensQuery.data.flatMap((r) => r.rows));
  }, [isLoaded, tokensQuery.data, onRowsChange]);

  const enrichedItems = useMemo<EnrichedTokenItem[]>(() => {
    const raw = tokensQuery.data ?? [];
    return raw
      .map((item, originalIndex) => {
        const status = summarizeSectionStatus(item.rows);
        const issueRows = item.rows.filter(
          (r) => r.status === "error" || r.status === "warning",
        );
        const passedCount = item.rows.length - issueRows.length;
        const supplyRow = item.rows.find((r) => r.id === "token-supply");
        const pausedRow = item.rows.find((r) => r.id === "token-paused");
        return {
          item,
          addressKey: item.token.address.toLowerCase(),
          status,
          issueRows,
          passedCount,
          supplyText:
            supplyRow && supplyRow.status !== "error" ? supplyRow.value : null,
          isPaused: pausedRow?.value === "true",
          originalIndex,
        };
      })
      .sort((a, b) => {
        const diff =
          STATUS_SEVERITY_ORDER[a.status] - STATUS_SEVERITY_ORDER[b.status];
        return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
      });
  }, [tokensQuery.data]);

  const totalTokenCount = enrichedItems.length;
  const attentionCount = enrichedItems.filter(
    (e) => e.status === "error" || e.status === "warning",
  ).length;
  const healthyCount = totalTokenCount - attentionCount;

  const filteredItems = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase();
    return enrichedItems.filter((entry) => {
      if (filterMode === "attention" && entry.issueRows.length === 0) {
        return false;
      }
      if (filterMode === "healthy" && entry.issueRows.length > 0) {
        return false;
      }
      if (!normalizedSearch) return true;
      const { token, linkedAsset } = entry.item;
      const assetTitle = linkedAsset?.title?.toLowerCase() ?? "";
      const assetIdText = linkedAsset ? `#${linkedAsset.id}` : "";
      return (
        token.symbol.toLowerCase().includes(normalizedSearch) ||
        token.name.toLowerCase().includes(normalizedSearch) ||
        token.address.toLowerCase().includes(normalizedSearch) ||
        assetTitle.includes(normalizedSearch) ||
        assetIdText.includes(normalizedSearch)
      );
    });
  }, [enrichedItems, filterMode, searchQuery]);

  const isTokenExpanded = (addressKey: string): boolean =>
    Boolean(manualExpanded[addressKey]);

  const toggleTokenExpanded = (addressKey: string) => {
    const current = isTokenExpanded(addressKey);
    setManualExpanded((prev) => ({
      ...prev,
      [addressKey]: !current,
    }));
  };

  const allVisibleExpanded =
    filteredItems.length > 0 &&
    filteredItems.every((entry) => isTokenExpanded(entry.addressKey));

  const handleToggleAllVisible = () => {
    const nextValue = !allVisibleExpanded;
    setManualExpanded((prev) => {
      const next = { ...prev };
      for (const entry of filteredItems) {
        next[entry.addressKey] = nextValue;
      }
      return next;
    });
  };

  const allRows = isLoaded
    ? (tokensQuery.data?.flatMap((item) => item.rows) ?? [])
    : [];
  const sectionStatus =
    isLoaded && platform && platform.tokens.length === 0
      ? "info"
      : allRows.length > 0
        ? summarizeSectionStatus(allRows)
        : undefined;

  const handleRefresh = () => {
    void catalogQuery.refetch().then(() => tokensQuery.refetch());
  };

  return (
    <CollapsibleHealthSection
      id="section-tokens"
      title="Security tokens"
      description="Per-compartment ERC-3643 (T-REX) token roles, compliance registries, shared identity storage, and fundraising payout wallets."
      icon={Coins}
      status={sectionStatus}
      headerBadge={
        platform ? (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
            {platform.tokens.length}
          </span>
        ) : null
      }
      disabled={disabled}
      isLoaded={isLoaded}
      isLoading={
        isLoaded &&
        (isDirectoryLoading ||
          (Boolean(platform) &&
            (catalogQuery.isPending || tokensQuery.isPending)))
      }
      isRefreshing={
        isDirectoryLoading || catalogQuery.isFetching || tokensQuery.isFetching
      }
      error={tokensQuery.error}
      onLoad={onLoad}
      onRefresh={handleRefresh}
      open={open}
      onOpenChange={onOpenChange}
    >
      {!platform || platform.tokens.length === 0 ? (
        <EmptyState
          icon={Coins}
          title="No security tokens deployed"
          description="Tokenized real-estate compartments will appear here automatically once published."
          className="py-10"
        />
      ) : (
        <div>
          {totalTokenCount > 1 ? (
            <div className="flex flex-col gap-3 border-b border-border bg-muted/20 px-4 py-3 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="relative min-w-0 flex-1 lg:max-w-sm">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by symbol, name, asset, or 0x address…"
                  aria-label="Filter security tokens"
                  className="h-8 pl-8 pr-8 text-xs"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear token filter"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                <fieldset
                  aria-label="Filter tokens by health status"
                  className="inline-flex items-center rounded-md border border-border bg-card p-0.5 text-xs"
                >
                  <button
                    type="button"
                    aria-pressed={filterMode === "all"}
                    onClick={() => setFilterMode("all")}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium tabular-nums transition-colors",
                      filterMode === "all"
                        ? "bg-muted text-ink"
                        : "text-muted-foreground hover:text-ink",
                    )}
                  >
                    All ({totalTokenCount})
                  </button>
                  <button
                    type="button"
                    aria-pressed={filterMode === "attention"}
                    onClick={() => setFilterMode("attention")}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium tabular-nums transition-colors",
                      filterMode === "attention"
                        ? "bg-amber-500/15 text-amber-900"
                        : attentionCount > 0
                          ? "text-amber-800 hover:bg-amber-50"
                          : "text-muted-foreground hover:text-ink",
                    )}
                  >
                    Attention ({attentionCount})
                  </button>
                  <button
                    type="button"
                    aria-pressed={filterMode === "healthy"}
                    onClick={() => setFilterMode("healthy")}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium tabular-nums transition-colors",
                      filterMode === "healthy"
                        ? "bg-emerald-500/15 text-emerald-900"
                        : "text-muted-foreground hover:text-ink",
                    )}
                  >
                    Healthy ({healthyCount})
                  </button>
                </fieldset>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleToggleAllVisible}
                  disabled={filteredItems.length === 0}
                  className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-ink"
                >
                  {allVisibleExpanded ? (
                    <>
                      <ChevronsDownUp className="size-3.5" aria-hidden />
                      <span>Collapse all</span>
                    </>
                  ) : (
                    <>
                      <ChevronsUpDown className="size-3.5" aria-hidden />
                      <span>Expand all</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          ) : null}

          {filteredItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
              <p className="text-xs text-muted-foreground">
                No security tokens match the active filter.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  setSearchQuery("");
                  setFilterMode("all");
                }}
              >
                Reset filters
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {filteredItems.map((entry) => {
                const { item, addressKey, status, issueRows, passedCount } =
                  entry;
                const expanded = isTokenExpanded(addressKey);
                const panelId = `token-details-${addressKey}`;
                const primaryIssue = issueRows[0];
                const extraIssuesCount = Math.max(0, issueRows.length - 1);

                return (
                  <div
                    key={item.token.address}
                    className={cn(
                      "transition-colors",
                      status === "error" && "border-l-2 border-l-red-500",
                      status === "warning" && "border-l-2 border-l-amber-500",
                    )}
                  >
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={panelId}
                      onClick={() => toggleTokenExpanded(addressKey)}
                      className={cn(
                        "group flex w-full items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:items-center sm:px-5",
                        expanded && "bg-muted/25",
                        !expanded && status === "error" && "bg-red-50/25",
                        !expanded && status === "warning" && "bg-amber-50/20",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
                        {expanded ? (
                          <ChevronDown
                            className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-ink sm:mt-0"
                            aria-hidden
                          />
                        ) : (
                          <ChevronRight
                            className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-ink sm:mt-0"
                            aria-hidden
                          />
                        )}

                        <div className="min-w-0 flex-1 space-y-1 sm:space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold text-ink">
                              {item.token.symbol}
                            </span>
                            <span className="truncate text-sm font-medium text-ink">
                              {item.token.name}
                            </span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {shortenHash(item.token.address)}
                            </span>
                            {entry.isPaused ? (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                                Paused
                              </span>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            <span>
                              {item.linkedAsset
                                ? `Asset #${item.linkedAsset.id}${
                                    item.linkedAsset.title
                                      ? ` · ${item.linkedAsset.title}`
                                      : ""
                                  }`
                                : "Unlinked catalog asset"}
                            </span>
                            {entry.supplyText ? (
                              <span className="font-mono text-[11px] tabular-nums">
                                Supply: {entry.supplyText}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                        {primaryIssue ? (
                          <span
                            className={cn(
                              "max-w-[11rem] truncate rounded px-2 py-0.5 text-[11px] font-medium sm:max-w-[16rem]",
                              primaryIssue.status === "error"
                                ? "bg-red-100/80 text-red-800"
                                : "bg-amber-100/80 text-amber-900",
                            )}
                          >
                            {primaryIssue.label}
                            {extraIssuesCount > 0
                              ? ` +${extraIssuesCount}`
                              : ""}
                          </span>
                        ) : (
                          <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">
                            {passedCount}/{item.rows.length} checks OK
                          </span>
                        )}

                        <HealthStatusBadge status={status} />
                      </div>
                    </button>

                    {expanded ? (
                      <div
                        id={panelId}
                        className="border-t border-border bg-card"
                      >
                        <div className="flex flex-col gap-2.5 border-b border-border bg-muted/15 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] uppercase tracking-wider">
                                Token
                              </span>
                              <HashValue
                                value={item.token.address}
                                explorerKind="address"
                                chainId={platform.chainId}
                                className="text-ink"
                              />
                            </div>

                            {item.linkedAsset ? (
                              <Link
                                href={`/admin/assets/${item.linkedAsset.id}`}
                                className="inline-flex items-center gap-1 font-medium text-ink underline decoration-border underline-offset-4 hover:decoration-ink"
                              >
                                <span>
                                  Asset #{item.linkedAsset.id}
                                  {item.linkedAsset.title
                                    ? ` · ${item.linkedAsset.title}`
                                    : ""}
                                </span>
                                <ArrowUpRight className="size-3" aria-hidden />
                              </Link>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 gap-1.5 text-xs"
                              onClick={() =>
                                onInspectInvestorForToken(item.token.address)
                              }
                            >
                              <UserSearch className="size-3.5" aria-hidden />
                              <span>
                                Verify investor on {item.token.symbol}
                              </span>
                            </Button>
                          </div>
                        </div>

                        <HealthCheckTable
                          rows={item.rows}
                          chainId={platform.chainId}
                          ariaLabel={`On-chain checks for ${item.token.symbol}`}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </CollapsibleHealthSection>
  );
}

"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Coins, UserSearch } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { HashValue } from "@/components/app/hash-value";
import { EmptyState } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import { realEstateApi } from "@/lib/api/endpoints";
import { queryKeys } from "@/lib/api/hooks";
import type {
  PlatformContracts,
  RealEstate,
  RealEstateSummary,
} from "@/lib/api/types";
import { useOptionalSession } from "@/lib/auth/session-context";
import {
  fetchTokenHealth,
  type HealthCheckRow,
  sameAddress,
  summarizeSectionStatus,
  type TokenInspectionResult,
} from "@/lib/web3/onchain-health";
import {
  CollapsibleHealthSection,
  HealthCheckTable,
  HealthStatusBadge,
} from "./health-check-table";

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
  disabled = false,
  refreshNonce,
  onInspectInvestorForToken,
  onRowsChange,
}: {
  platform: PlatformContracts | undefined;
  disabled?: boolean;
  refreshNonce: number;
  onInspectInvestorForToken: (tokenAddress: string) => void;
  onRowsChange?: (rows: HealthCheckRow[]) => void;
}) {
  const session = useOptionalSession();
  const catalogQuery = useQuery({
    queryKey: [...queryKeys.realEstates, session?.role ?? "staff"],
    queryFn: realEstateApi.list,
    enabled: Boolean(platform) && !disabled,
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
      return Promise.all(
        platform.tokens.map(async (token) => {
          const linkedAsset = await resolveAssetForToken(
            token.address,
            summaries,
          );
          return fetchTokenHealth({ platform, token, linkedAsset });
        }),
      );
    },
    enabled: Boolean(platform) && !disabled && !catalogQuery.isPending,
    staleTime: 15_000,
    retry: false,
  });

  useEffect(() => {
    if (!tokensQuery.data) return;
    onRowsChange?.(tokensQuery.data.flatMap((r) => r.rows));
  }, [tokensQuery.data, onRowsChange]);

  const allRows = tokensQuery.data?.flatMap((item) => item.rows) ?? [];
  const sectionStatus =
    platform && platform.tokens.length === 0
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
      disabled={disabled}
      isLoading={
        Boolean(platform) && (catalogQuery.isPending || tokensQuery.isPending)
      }
      isRefreshing={catalogQuery.isFetching || tokensQuery.isFetching}
      error={tokensQuery.error}
      onRefresh={handleRefresh}
    >
      {!platform || platform.tokens.length === 0 ? (
        <EmptyState
          icon={Coins}
          title="No security tokens deployed"
          description="Tokenized real-estate compartments will appear here automatically once published."
          className="py-10"
        />
      ) : (
        <div className="divide-y divide-border">
          {(tokensQuery.data ?? []).map((item) => {
            const tokenStatus = summarizeSectionStatus(item.rows);
            return (
              <div key={item.token.address} className="space-y-0">
                <div className="flex flex-col gap-3 bg-muted/25 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-ink">
                        {item.token.symbol}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {item.token.name}
                      </span>
                      <HealthStatusBadge status={tokenStatus} />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <HashValue
                        value={item.token.address}
                        explorerKind="address"
                        chainId={platform.chainId}
                      />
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
                      <span>Verify investor on {item.token.symbol}</span>
                    </Button>
                  </div>
                </div>

                <HealthCheckTable
                  rows={item.rows}
                  chainId={platform.chainId}
                  ariaLabel={`On-chain checks for ${item.token.symbol}`}
                />
              </div>
            );
          })}
        </div>
      )}
    </CollapsibleHealthSection>
  );
}

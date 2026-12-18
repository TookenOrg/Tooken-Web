"use client";

import { useQuery } from "@tanstack/react-query";
import { Play, RefreshCw, Search, UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { FormField } from "@/components/app/form-field";
import { HashValue } from "@/components/app/hash-value";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usersApi } from "@/lib/api/endpoints";
import { queryKeys } from "@/lib/api/hooks";
import type { PlatformContracts } from "@/lib/api/types";
import { useOptionalSession } from "@/lib/auth/session-context";
import { shortenHash } from "@/lib/format";
import { isValidNonZeroEvmAddress } from "@/lib/web3/dvp";
import {
  fetchInvestorHealth,
  type HealthCheckRow,
  sameAddress,
  summarizeSectionStatus,
} from "@/lib/web3/onchain-health";
import {
  CollapsibleHealthSection,
  HealthCheckTable,
  HealthStatusBadge,
} from "./health-check-table";

export function InvestorVerifierSection({
  platform,
  isDirectoryLoading = false,
  onRequestDirectory,
  open,
  onOpenChange,
  disabled = false,
  selectedTokenAddress,
  onSelectedTokenChange,
}: {
  platform: PlatformContracts | undefined;
  isDirectoryLoading?: boolean;
  onRequestDirectory: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  selectedTokenAddress: string;
  onSelectedTokenChange: (address: string) => void;
}) {
  const session = useOptionalSession();
  const [walletInput, setWalletInput] = useState("");
  const [submittedWallet, setSubmittedWallet] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();

  useEffect(() => {
    if (
      !selectedTokenAddress &&
      platform?.tokens &&
      platform.tokens.length > 0
    ) {
      onSelectedTokenChange(platform.tokens[0].address);
    }
  }, [platform?.tokens, selectedTokenAddress, onSelectedTokenChange]);

  const activeToken =
    platform?.tokens.find((t) =>
      sameAddress(t.address, selectedTokenAddress),
    ) ?? platform?.tokens[0];

  const myWalletQuery = useQuery({
    queryKey: queryKeys.myWallet,
    queryFn: usersApi.myWallet,
    enabled:
      Boolean(open) &&
      Boolean(platform) &&
      Boolean(session?.isAuthenticated) &&
      !disabled,
    staleTime: 15_000,
    retry: false,
  });

  const myLinkedAddress = myWalletQuery.data?.wallet_address?.trim() || "";
  const isCurrentUsersWallet = Boolean(
    submittedWallet &&
      myLinkedAddress &&
      sameAddress(submittedWallet, myLinkedAddress),
  );

  const myKycOnChainQuery = useQuery({
    queryKey: queryKeys.kycOnChain,
    queryFn: usersApi.myKycOnChain,
    enabled:
      Boolean(session?.isAuthenticated) && isCurrentUsersWallet && !disabled,
    staleTime: 15_000,
    retry: false,
  });

  const investorQuery = useQuery({
    queryKey: [
      "onchain-health",
      "investor",
      platform?.chainId,
      activeToken?.address ?? "",
      submittedWallet.toLowerCase(),
    ],
    queryFn: async () => {
      if (!platform || !activeToken || !submittedWallet) return [];
      return fetchInvestorHealth({
        platform,
        token: activeToken,
        walletAddress: submittedWallet,
      });
    },
    enabled:
      Boolean(platform) &&
      Boolean(activeToken) &&
      Boolean(submittedWallet) &&
      !disabled,
    staleTime: 15_000,
    retry: false,
  });

  const backendRows: HealthCheckRow[] = [];
  if (isCurrentUsersWallet && myWalletQuery.data) {
    const walletVerified = Boolean(myWalletQuery.data.is_verified);
    backendRows.push({
      id: "investor-backend-wallet",
      label: "Backend wallet status (/users/me/wallet)",
      value: `is_verified = ${String(walletVerified)} · can_pay_onchain = ${String(Boolean(myWalletQuery.data.can_pay_onchain))}`,
      address: myLinkedAddress,
      expected: "is_verified = true",
      status: walletVerified ? "ok" : "warning",
      message: walletVerified
        ? undefined
        : "Current account wallet is not marked verified by the backend.",
    });
  }
  if (isCurrentUsersWallet && myKycOnChainQuery.data) {
    const kycVerified = Boolean(myKycOnChainQuery.data.is_verified);
    backendRows.push({
      id: "investor-backend-kyc",
      label: "Backend KYC verdict (/users/me/kyc/onchain)",
      value: `is_verified = ${String(kycVerified)}`,
      address:
        myWalletQuery.data?.identity_address ||
        myKycOnChainQuery.data.wallet_address ||
        undefined,
      expected: "is_verified = true",
      status: kycVerified ? "ok" : "warning",
      message: kycVerified
        ? undefined
        : "Backend on-chain KYC check reports this account is not yet verified.",
    });
  }

  const combinedRows = [...(investorQuery.data ?? []), ...backendRows];
  const sectionStatus =
    combinedRows.length > 0 ? summarizeSectionStatus(combinedRows) : undefined;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = walletInput.trim();
    if (!isValidNonZeroEvmAddress(trimmed)) {
      setFieldError("Enter a valid non-zero EVM wallet address (0x…).");
      return;
    }
    if (!activeToken) {
      setFieldError(
        "Deploy at least one security token before verifying an investor.",
      );
      return;
    }
    setFieldError(undefined);
    if (sameAddress(trimmed, submittedWallet)) {
      void investorQuery.refetch();
      if (isCurrentUsersWallet) {
        void myWalletQuery.refetch();
        void myKycOnChainQuery.refetch();
      }
    } else {
      setSubmittedWallet(trimmed);
    }
  };

  const handleRefresh = () => {
    if (!submittedWallet) return;
    void investorQuery.refetch();
    if (isCurrentUsersWallet) {
      void myWalletQuery.refetch();
      void myKycOnChainQuery.refetch();
    }
  };

  return (
    <CollapsibleHealthSection
      id="section-investor"
      title="Investor verifier"
      description="Inspect any investor wallet on-chain: IdentityRegistry registration, KYC claim 7 verification, share balance, freeze status, and stablecoin liquidity."
      icon={UserCheck}
      status={sectionStatus}
      disabled={disabled}
      isRefreshing={investorQuery.isFetching || myKycOnChainQuery.isFetching}
      onRefresh={submittedWallet ? handleRefresh : undefined}
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="space-y-4 p-4 sm:p-5">
        {!platform ? (
          <div className="flex flex-col items-start justify-between gap-3 rounded-md border border-border bg-muted/20 p-3.5 sm:flex-row sm:items-center">
            <p className="text-xs text-muted-foreground">
              Load the platform contract directory first to fetch deployed
              security tokens.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isDirectoryLoading}
              onClick={onRequestDirectory}
              className="h-8 shrink-0 gap-1.5 text-xs"
            >
              {isDirectoryLoading ? (
                <RefreshCw className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Play className="size-3.5" aria-hidden />
              )}
              <span>Load token directory</span>
            </Button>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_auto] sm:items-end">
            <FormField
              label="Investor wallet address"
              htmlFor="investor-wallet-input"
              error={fieldError}
            >
              <Input
                id="investor-wallet-input"
                placeholder="0x…"
                value={walletInput}
                onChange={(e) => {
                  setWalletInput(e.target.value);
                  if (fieldError) setFieldError(undefined);
                }}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs sm:text-sm"
              />
            </FormField>

            <FormField label="Security token" htmlFor="investor-token-select">
              {platform && platform.tokens.length > 0 ? (
                <Select
                  value={activeToken?.address ?? ""}
                  onValueChange={(val) => onSelectedTokenChange(val)}
                >
                  <SelectTrigger
                    id="investor-token-select"
                    aria-label="Security token"
                  >
                    <SelectValue placeholder="Select a token" />
                  </SelectTrigger>
                  <SelectContent>
                    {platform.tokens.map((t) => (
                      <SelectItem key={t.address} value={t.address}>
                        {t.symbol} — {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="investor-token-select"
                  value="No security token available"
                  disabled
                />
              )}
            </FormField>

            <Button
              type="submit"
              disabled={!platform || platform.tokens.length === 0}
              className="w-full gap-1.5 sm:w-auto"
            >
              <Search className="size-4" aria-hidden />
              <span>Verify wallet</span>
            </Button>
          </div>

          {myLinkedAddress && isValidNonZeroEvmAddress(myLinkedAddress) ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>Quick fill:</span>
              <button
                type="button"
                onClick={() => {
                  setWalletInput(myLinkedAddress);
                  setFieldError(undefined);
                  setSubmittedWallet(myLinkedAddress);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 font-mono text-xs text-ink transition hover:bg-muted"
              >
                My wallet ({shortenHash(myLinkedAddress, 4)})
              </button>
            </div>
          ) : null}
        </form>
      </div>

      {submittedWallet && activeToken ? (
        <div className="border-t border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/25 px-4 py-2.5 text-xs sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">Inspecting wallet</span>
              <HashValue
                value={submittedWallet}
                explorerKind="address"
                chainId={platform?.chainId}
              />
              <span className="text-muted-foreground">on</span>
              <span className="font-mono font-semibold text-ink">
                {activeToken.symbol}
              </span>
            </div>
            {sectionStatus ? (
              <HealthStatusBadge status={sectionStatus} />
            ) : null}
          </div>

          {investorQuery.isPending ? (
            <div className="px-4 py-6 text-xs text-muted-foreground sm:px-5">
              Reading IdentityRegistry and token state on-chain…
            </div>
          ) : investorQuery.error ? (
            <div
              className="px-4 py-6 text-xs text-red-700 sm:px-5"
              role="alert"
            >
              Failed to inspect wallet:{" "}
              {investorQuery.error instanceof Error
                ? investorQuery.error.message
                : "RPC error"}
            </div>
          ) : (
            <HealthCheckTable
              rows={combinedRows}
              chainId={platform?.chainId}
              ariaLabel={`Investor checks for ${submittedWallet}`}
            />
          )}
        </div>
      ) : null}
    </CollapsibleHealthSection>
  );
}

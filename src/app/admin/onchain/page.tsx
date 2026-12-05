"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Banknote,
  Globe,
  RefreshCw,
  Shield,
  Wallet,
} from "lucide-react";
import { useCallback, useState } from "react";
import { HashValue } from "@/components/app/hash-value";
import { PageHeader } from "@/components/app/page-header";
import { Panel, PanelBody } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api/client";
import { usePlatformContracts } from "@/lib/api/hooks";
import { cn } from "@/lib/utils";
import { getChainLabel } from "@/lib/web3/explorer";
import {
  CONTRACT_ROLE_NAMES,
  fetchEscrowHealth,
  fetchNetworkHealth,
  fetchStablecoinsHealth,
  fetchWalletsHealth,
  findPlatformContract,
  type HealthCheckRow,
  summarizeSectionStatus,
  summarizeStatusCounts,
} from "@/lib/web3/onchain-health";
import { DvpOrderVerifierSection } from "./_components/dvp-order-verifier-section";
import {
  CollapsibleHealthSection,
  HealthCheckTable,
  HealthStatusBadge,
} from "./_components/health-check-table";
import { InvestorVerifierSection } from "./_components/investor-verifier-section";
import { SecurityTokensSection } from "./_components/security-tokens-section";

const SECTION_LINKS = [
  { href: "#section-network", label: "Network" },
  { href: "#section-escrow", label: "DvP escrow" },
  { href: "#section-wallets", label: "Wallets" },
  { href: "#section-tokens", label: "Security tokens" },
  { href: "#section-investor", label: "Investor verifier" },
  { href: "#section-order", label: "Order verifier" },
  { href: "#section-stablecoins", label: "Stablecoins" },
] as const;

export default function OnchainHealthPage() {
  const [selectedTokenAddress, setSelectedTokenAddress] = useState("");
  const [tokensRefreshNonce, setTokensRefreshNonce] = useState(0);
  const [tokenRows, setTokenRows] = useState<HealthCheckRow[]>([]);

  const contractsQuery = usePlatformContracts();
  const platform = contractsQuery.data;
  const isBackendUnavailable = contractsQuery.isError;
  const is503 =
    contractsQuery.error instanceof ApiError &&
    contractsQuery.error.status === 503;

  const networkQuery = useQuery({
    queryKey: ["onchain-health", "network", platform?.chainId],
    queryFn: () => {
      if (!platform) return [];
      return fetchNetworkHealth(platform);
    },
    enabled: Boolean(platform) && !isBackendUnavailable,
    staleTime: 15_000,
    retry: false,
  });

  const escrowQuery = useQuery({
    queryKey: [
      "onchain-health",
      "escrow",
      platform?.chainId,
      findPlatformContract(platform?.contracts, CONTRACT_ROLE_NAMES.DVP_ESCROW),
    ],
    queryFn: () => {
      if (!platform) return [];
      return fetchEscrowHealth(platform);
    },
    enabled: Boolean(platform) && !isBackendUnavailable,
    staleTime: 15_000,
    retry: false,
  });

  const walletsQuery = useQuery({
    queryKey: [
      "onchain-health",
      "wallets",
      platform?.chainId,
      platform?.operatorAddress,
    ],
    queryFn: () => {
      if (!platform) return [];
      return fetchWalletsHealth(platform);
    },
    enabled: Boolean(platform) && !isBackendUnavailable,
    staleTime: 15_000,
    retry: false,
  });

  const stablecoinsQuery = useQuery({
    queryKey: ["onchain-health", "stablecoins", platform?.chainId],
    queryFn: () => {
      if (!platform) return [];
      return fetchStablecoinsHealth(platform);
    },
    enabled: Boolean(platform) && !isBackendUnavailable,
    staleTime: 15_000,
    retry: false,
  });

  const handleRefreshAll = () => {
    void contractsQuery.refetch();
    if (platform) {
      void networkQuery.refetch();
      void escrowQuery.refetch();
      void walletsQuery.refetch();
      void stablecoinsQuery.refetch();
      setTokensRefreshNonce((n) => n + 1);
    }
  };

  const handleInspectInvestorForToken = useCallback((tokenAddress: string) => {
    setSelectedTokenAddress(tokenAddress);
    const el = document.getElementById("section-investor");
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const isAnyRefreshing =
    contractsQuery.isFetching ||
    networkQuery.isFetching ||
    escrowQuery.isFetching ||
    walletsQuery.isFetching ||
    stablecoinsQuery.isFetching;

  const networkRows = networkQuery.data ?? [];
  const escrowRows = escrowQuery.data ?? [];
  const walletRows = walletsQuery.data ?? [];
  const stablecoinRows = stablecoinsQuery.data ?? [];

  const networkChainErrorRow = networkRows.find(
    (r) => r.id === "network-chain-id" && r.status === "error",
  );

  const aggregatedRows = [
    ...networkRows,
    ...escrowRows,
    ...walletRows,
    ...tokenRows,
    ...stablecoinRows,
  ];
  const counts = summarizeStatusCounts(aggregatedRows);

  const escrowAddress = findPlatformContract(
    platform?.contracts,
    CONTRACT_ROLE_NAMES.DVP_ESCROW,
  );
  const treasuryAddress = findPlatformContract(
    platform?.contracts,
    CONTRACT_ROLE_NAMES.TOOKEN_TREASURY,
  );

  return (
    <>
      <PageHeader
        eyebrow="Infrastructure"
        title="On-chain health"
        description="Read-only live verification of platform smart contracts, wallets, security tokens, investor KYC claims, and DvP escrow deposits directly on-chain. No wallet connection or transactions."
        breadcrumbs={[
          { label: "Back office", href: "/admin" },
          { label: "On-chain health" },
        ]}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRefreshAll}
            disabled={isAnyRefreshing}
            className="gap-1.5"
          >
            <RefreshCw
              className={cn("size-3.5", isAnyRefreshing && "animate-spin")}
              aria-hidden
            />
            <span>Refresh all</span>
          </Button>
        }
      />

      <div className="space-y-6">
        {isBackendUnavailable ? (
          <Alert
            variant="destructive"
            className="border-red-200 bg-red-50/70 text-red-900 [&>svg]:text-red-700"
          >
            <AlertTriangle className="size-4" aria-hidden />
            <AlertTitle>
              {is503
                ? "Platform blockchain connection unavailable (HTTP 503)"
                : "Unable to load platform contract directory"}
            </AlertTitle>
            <AlertDescription className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-red-800 sm:text-sm">
                {is503
                  ? "The backend is currently not connected to the blockchain node. On-chain checks are suspended until connectivity is restored."
                  : errorMessage(contractsQuery.error)}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void contractsQuery.refetch()}
                className="w-fit shrink-0 border-red-300 bg-white text-red-900 hover:bg-red-100"
              >
                <RefreshCw className="size-3.5" aria-hidden />
                <span>Retry</span>
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {networkChainErrorRow ? (
          <Alert
            variant="destructive"
            className="border-red-300 bg-red-50 text-red-900 [&>svg]:text-red-700"
          >
            <AlertTriangle className="size-4" aria-hidden />
            <AlertTitle>Network mismatch detected</AlertTitle>
            <AlertDescription className="mt-1 text-xs text-red-800 sm:text-sm">
              {networkChainErrorRow.message ??
                "RPC network does not match the configured chain."}{" "}
              (RPC:{" "}
              <span className="font-mono">{networkChainErrorRow.value}</span>
              {" · "}Expected:{" "}
              <span className="font-mono">
                {networkChainErrorRow.expected ?? "—"}
              </span>
              )
            </AlertDescription>
          </Alert>
        ) : null}

        {contractsQuery.isPending ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {["net", "sum", "esc", "ops"].map((key) => (
              <Panel key={key}>
                <PanelBody className="space-y-2.5 p-4">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-6 w-36" />
                  <Skeleton className="h-3.5 w-28" />
                </PanelBody>
              </Panel>
            ))}
          </div>
        ) : platform ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Panel>
              <PanelBody className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Target network</span>
                  <Globe className="size-3.5 shrink-0" aria-hidden />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-semibold text-ink">
                    {getChainLabel(platform.chainId)}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    #{platform.chainId}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {platform.contracts.length} singleton contract(s) ·{" "}
                  {platform.tokens.length} token(s)
                </p>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelBody className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Diagnostic summary</span>
                  <Activity className="size-3.5 shrink-0" aria-hidden />
                </div>
                <div className="flex items-center gap-2">
                  <HealthStatusBadge status={counts.overall} />
                  <span className="text-xs text-muted-foreground">
                    {aggregatedRows.length} checks evaluated
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="font-medium text-emerald-700">
                    {counts.ok} OK
                  </span>
                  <span className="font-medium text-amber-700">
                    {counts.warning} Review
                  </span>
                  <span className="font-medium text-red-700">
                    {counts.error} Error
                  </span>
                </div>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelBody className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>DvP escrow</span>
                  <Shield className="size-3.5 shrink-0" aria-hidden />
                </div>
                {escrowAddress ? (
                  <HashValue
                    value={escrowAddress}
                    explorerKind="address"
                    chainId={platform.chainId}
                    className="text-sm"
                  />
                ) : (
                  <StatusBadge tone="warning">Not deployed</StatusBadge>
                )}
                <p className="text-xs text-muted-foreground">
                  Role: <span className="font-mono">DVP_ESCROW</span>
                </p>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelBody className="space-y-1.5 p-4">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Operator & treasury</span>
                  <Wallet className="size-3.5 shrink-0" aria-hidden />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">Operator</span>
                  <HashValue
                    value={platform.operatorAddress}
                    explorerKind="address"
                    chainId={platform.chainId}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">Treasury</span>
                  {treasuryAddress ? (
                    <HashValue
                      value={treasuryAddress}
                      explorerKind="address"
                      chainId={platform.chainId}
                    />
                  ) : (
                    <span className="text-amber-700">Unset</span>
                  )}
                </div>
              </PanelBody>
            </Panel>
          </div>
        ) : null}

        <nav
          aria-label="On-chain health sections"
          className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1"
        >
          {SECTION_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="shrink-0 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-ink/30 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {link.label}
            </a>
          ))}
        </nav>

        {/* 1. Network */}
        <CollapsibleHealthSection
          id="section-network"
          title="Network"
          description="Verify that the frontend RPC endpoint matches the configured chain ID and is synced to a fresh block."
          icon={Globe}
          status={
            networkRows.length > 0
              ? summarizeSectionStatus(networkRows)
              : undefined
          }
          disabled={isBackendUnavailable}
          isLoading={Boolean(platform) && networkQuery.isPending}
          isRefreshing={networkQuery.isFetching}
          error={networkQuery.error}
          onRefresh={() => void networkQuery.refetch()}
        >
          <HealthCheckTable
            rows={networkRows}
            chainId={platform?.chainId}
            ariaLabel="Network checks"
          />
        </CollapsibleHealthSection>

        {/* 2. DvP Escrow */}
        <CollapsibleHealthSection
          id="section-escrow"
          title="DvP escrow (TookenDvPEscrow)"
          description="Contract bytecode, ownership, backend operator, fee treasury, pause state, allowed stablecoins, EIP-712 domain, and locked balances."
          icon={Shield}
          status={
            escrowRows.length > 0
              ? summarizeSectionStatus(escrowRows)
              : undefined
          }
          disabled={isBackendUnavailable}
          isLoading={Boolean(platform) && escrowQuery.isPending}
          isRefreshing={escrowQuery.isFetching}
          error={escrowQuery.error}
          onRefresh={() => void escrowQuery.refetch()}
        >
          <HealthCheckTable
            rows={escrowRows}
            chainId={platform?.chainId}
            ariaLabel="DvP escrow checks"
          />

          {platform && platform.contracts.length > 0 ? (
            <details className="border-t border-border bg-muted/15 px-4 py-3 text-xs sm:px-5">
              <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-ink">
                Recorded singleton roles in blk.contract_role (
                {platform.contracts.length})
              </summary>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {platform.contracts.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-2 rounded border border-border bg-card px-3 py-2"
                  >
                    <span className="truncate font-mono text-[11px] font-medium text-ink">
                      {item.name}
                    </span>
                    <HashValue
                      value={item.address}
                      explorerKind="address"
                      chainId={platform.chainId}
                    />
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </CollapsibleHealthSection>

        {/* 3. Platform wallets */}
        <CollapsibleHealthSection
          id="section-wallets"
          title="Platform wallets"
          description="Backend operator ETH gas reserve, pending mempool transactions, and collected fee balances on TOOKEN_TREASURY."
          icon={Wallet}
          status={
            walletRows.length > 0
              ? summarizeSectionStatus(walletRows)
              : undefined
          }
          disabled={isBackendUnavailable}
          isLoading={Boolean(platform) && walletsQuery.isPending}
          isRefreshing={walletsQuery.isFetching}
          error={walletsQuery.error}
          onRefresh={() => void walletsQuery.refetch()}
        >
          <HealthCheckTable
            rows={walletRows}
            chainId={platform?.chainId}
            ariaLabel="Platform wallet checks"
          />
        </CollapsibleHealthSection>

        {/* 4. Security tokens */}
        <SecurityTokensSection
          platform={platform}
          disabled={isBackendUnavailable}
          refreshNonce={tokensRefreshNonce}
          onInspectInvestorForToken={handleInspectInvestorForToken}
          onRowsChange={setTokenRows}
        />

        {/* 5. Investor verifier */}
        <InvestorVerifierSection
          platform={platform}
          disabled={isBackendUnavailable}
          selectedTokenAddress={selectedTokenAddress}
          onSelectedTokenChange={setSelectedTokenAddress}
        />

        {/* 6. DvP order verifier */}
        <DvpOrderVerifierSection
          platform={platform}
          disabled={isBackendUnavailable}
        />

        {/* 7. Stablecoins */}
        <CollapsibleHealthSection
          id="section-stablecoins"
          title="Stablecoins (EURC & USDC)"
          description="Verify contract bytecode, token decimals (must equal 6), and EIP-712 version() strings used for gasless EIP-3009 signatures."
          icon={Banknote}
          status={
            stablecoinRows.length > 0
              ? summarizeSectionStatus(stablecoinRows)
              : undefined
          }
          disabled={isBackendUnavailable}
          isLoading={Boolean(platform) && stablecoinsQuery.isPending}
          isRefreshing={stablecoinsQuery.isFetching}
          error={stablecoinsQuery.error}
          onRefresh={() => void stablecoinsQuery.refetch()}
        >
          <HealthCheckTable
            rows={stablecoinRows}
            chainId={platform?.chainId}
            ariaLabel="Stablecoin checks"
          />
        </CollapsibleHealthSection>
      </div>
    </>
  );
}

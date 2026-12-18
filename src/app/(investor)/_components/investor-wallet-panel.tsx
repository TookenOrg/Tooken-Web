"use client";

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Hex } from "viem";
import type { Connector } from "wagmi";
import { HashValue } from "@/components/app/hash-value";
import { KeyValueList } from "@/components/app/key-value";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api/client";
import {
  useCreateWalletChallenge,
  useLinkWallet,
  useMyWallet,
} from "@/lib/api/hooks";
import type { User, UserWalletStatus } from "@/lib/api/types";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";
import {
  isProviderNotFoundError,
  useBrowserWallet,
} from "@/lib/web3/browser-wallet";
import { stablecoinSymbolForCurrency } from "@/lib/web3/dvp";
import { resolveExplorerChainId } from "@/lib/web3/explorer";

export type InvestorWalletKind =
  | "no_external_wallet"
  | "kyc_required"
  | "activation_required"
  | "ready";

export type InvestorWalletViewState = {
  kind: InvestorWalletKind;
  isCustodial: boolean;
  badgeLabel: string;
  badgeTone: Tone;
  title: string;
  description: string;
  canSyncViaWalletLink: boolean;
};

/**
 * Computes the four investor wallet onboarding states from `/users/me/wallet`
 * and the investor's account KYC status.
 */
export function deriveInvestorWalletState(
  wallet: UserWalletStatus | undefined,
  user: Pick<User, "kyc_status"> | undefined,
): InvestorWalletViewState {
  if (!wallet?.has_wallet || wallet.custody === "custodial") {
    const isCustodial = wallet?.custody === "custodial";
    return {
      kind: "no_external_wallet",
      isCustodial,
      badgeLabel: isCustodial ? "Temporary custodial wallet" : "Not linked",
      badgeTone: isCustodial ? "warning" : "neutral",
      title: "No personal wallet linked",
      description: isCustodial
        ? "A temporary platform wallet was created during your KYC approval. Connecting your own wallet will automatically transfer your on-chain identity and any existing ERC-3643 shares to your personal address."
        : "Connect and verify ownership of your personal Base wallet with a free signature (0 ETH) to unlock instant gasless purchases.",
      canSyncViaWalletLink: false,
    };
  }

  if (
    wallet.can_pay_onchain ||
    (wallet.custody === "external" && wallet.is_verified)
  ) {
    return {
      kind: "ready",
      isCustodial: false,
      badgeLabel: "Verified on Base",
      badgeTone: "success",
      title: "Wallet verified and ready for instant gasless purchase",
      description:
        "Your personal wallet is linked to your ERC-3643 ONCHAINID and authorized for 1-click gasless settlement in EURC or USDC.",
      canSyncViaWalletLink: false,
    };
  }

  const kycStatus = user?.kyc_status ?? "none";
  const kycApprovedOrVerified =
    kycStatus === "approved" || kycStatus === "verified";

  if (!kycApprovedOrVerified) {
    return {
      kind: "kyc_required",
      isCustodial: false,
      badgeLabel: "KYC required",
      badgeTone: "warning",
      title: "Wallet linked — identity verification (KYC) required",
      description:
        kycStatus === "pending"
          ? "Your external wallet is saved. Once compliance approves and registers your KYC declaration, this wallet will be activated on-chain automatically."
          : "Your external wallet is linked. Submit and complete identity verification so your wallet can hold ERC-3643 security tokens.",
      canSyncViaWalletLink: false,
    };
  }

  const alreadyHasIdentity =
    Boolean(wallet.identity_address) || kycStatus === "verified";
  return {
    kind: "activation_required",
    isCustodial: false,
    badgeLabel: "On-chain activation pending",
    badgeTone: "info",
    title: "Wallet linked — on-chain identity activation required",
    description: alreadyHasIdentity
      ? "Your KYC is approved, but this wallet is not yet active in the on-chain identity registry. Synchronize your wallet on-chain or check the latest registry status."
      : "Your KYC declaration is approved by compliance. On-chain identity registration for your linked wallet is pending.",
    canSyncViaWalletLink: alreadyHasIdentity,
  };
}

export type LinkErrorDetail = {
  tone: "warning" | "danger";
  title: string;
  message: string;
  offerRetryChallenge: boolean;
};

export function classifyWalletLinkError(error: unknown): LinkErrorDetail {
  const code = (error as { code?: number })?.code;
  const rawMessage = errorMessage(error);
  if (
    code === 4001 ||
    /user rejected|user denied|rejected the request|cancelled/i.test(rawMessage)
  ) {
    return {
      tone: "warning",
      title: "Signature cancelled",
      message:
        "The signature request was declined in your wallet. You can request a fresh challenge whenever you are ready.",
      offerRetryChallenge: true,
    };
  }

  if (isProviderNotFoundError(error)) {
    return {
      tone: "warning",
      title: "Wallet app or extension not detected",
      message:
        "No wallet extension was detected in this browser. Choose MetaMask or Coinbase Wallet to open your mobile wallet app, or open this page inside the MetaMask browser.",
      offerRetryChallenge: false,
    };
  }

  if (error instanceof ApiError) {
    if (error.status === 400) {
      return {
        tone: "warning",
        title: "Signature or challenge invalid",
        message:
          error.message ||
          "The signature was rejected, the wallet address is malformed, or the 10-minute challenge expired.",
        offerRetryChallenge: true,
      };
    }
    if (error.status === 409) {
      return {
        tone: "danger",
        title: "Cannot link this wallet right now",
        message: error.message,
        offerRetryChallenge: false,
      };
    }
    if (error.status === 503 || error.status === 408) {
      return {
        tone: "warning",
        title: "Blockchain node temporarily unavailable",
        message:
          error.message ||
          "The Base node is momentarily unreachable. Please wait a few moments and try again.",
        offerRetryChallenge: true,
      };
    }
  }

  return {
    tone: "danger",
    title: "Wallet linking failed",
    message: rawMessage,
    offerRetryChallenge: true,
  };
}

export function InvestorWalletPanel({
  user,
  refreshUser,
  compact = false,
  className,
}: {
  user: User;
  refreshUser?: () => Promise<unknown>;
  compact?: boolean;
  className?: string;
}) {
  const poll = user.kyc_status === "approved" || user.kyc_status === "pending";
  const walletQuery = useMyWallet({
    refetchInterval: poll ? 5000 : false,
  });
  const challengeMutation = useCreateWalletChallenge();
  const linkMutation = useLinkWallet();
  const browserWallet = useBrowserWallet();

  const [linkDrawerOpen, setLinkDrawerOpen] = useState(false);
  const [labelInput, setLabelInput] = useState("");
  const [stage, setStage] = useState<
    "idle" | "connecting" | "challenging" | "signing" | "syncing"
  >("idle");
  const [linkError, setLinkError] = useState<LinkErrorDetail | null>(null);

  useEffect(() => {
    if (browserWallet.connectorName && !labelInput) {
      setLabelInput(browserWallet.connectorName);
    }
  }, [browserWallet.connectorName, labelInput]);

  const wallet = walletQuery.data;
  const viewState = deriveInvestorWalletState(wallet, user);
  const busy =
    stage !== "idle" || challengeMutation.isPending || linkMutation.isPending;

  const signAndBindAddress = async (
    targetAddress: Hex,
    explicitLabel?: string,
  ) => {
    setLinkError(null);
    try {
      setStage("challenging");
      const challenge = await challengeMutation.mutateAsync(targetAddress);

      setStage("signing");
      // Pass challenge.message character-for-character without any modification.
      const signature = await browserWallet.signPersonalChallenge({
        account: targetAddress,
        message: challenge.message,
      });

      setStage("syncing");
      const chosenLabel = (explicitLabel ?? labelInput).trim();
      const updated = await linkMutation.mutateAsync({
        wallet_address: challenge.wallet_address || targetAddress,
        signature,
        ...(chosenLabel ? { label: chosenLabel } : {}),
      });

      if (refreshUser) {
        void refreshUser();
      }
      setStage("idle");
      setLinkDrawerOpen(false);
      toast.success(
        updated.can_pay_onchain
          ? "Personal wallet verified and synchronized on Base."
          : "Personal wallet linked to your account.",
      );
    } catch (err) {
      setStage("idle");
      setLinkError(classifyWalletLinkError(err));
    }
  };

  const handleConnectorClick = async (connector: Connector) => {
    setLinkError(null);
    try {
      setStage("connecting");
      const connected = await browserWallet.connectConnector(connector);
      setStage("idle");
      if (!connected.address) {
        setLinkError({
          tone: "warning",
          title: "No wallet account found",
          message:
            "Unlock your wallet extension and authorize at least one account.",
          offerRetryChallenge: false,
        });
        return;
      }
      if (connected.connectorName && !labelInput) {
        setLabelInput(connected.connectorName);
      }
      // On mobile browsers without an injected provider, connecting already
      // bounced to the wallet app via deep link. Stop here so the user triggers
      // the EIP-191 signature from a fresh tap rather than getting blocked by
      // mobile user-gesture guards after an async challenge fetch.
      if (browserWallet.isMobileWithoutInjected) {
        return;
      }
      await signAndBindAddress(
        connected.address,
        labelInput.trim() || connected.connectorName,
      );
    } catch (err) {
      setStage("idle");
      setLinkError(classifyWalletLinkError(err));
    }
  };

  const handleRefreshAll = () => {
    void walletQuery.refetch();
    if (refreshUser) void refreshUser();
  };

  if (walletQuery.isLoading) {
    return (
      <Panel className={className}>
        <PanelHeader title="Web3 wallet" />
        <PanelBody className="space-y-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-full" />
        </PanelBody>
      </Panel>
    );
  }

  if (walletQuery.isError) {
    return (
      <Panel className={className}>
        <PanelHeader
          title="Web3 wallet"
          actions={
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => void walletQuery.refetch()}
              disabled={walletQuery.isFetching}
              aria-label="Refresh wallet status"
            >
              <RefreshCw
                className={cn(
                  walletQuery.isFetching &&
                    "animate-spin motion-reduce:animate-none",
                )}
              />
            </Button>
          }
        />
        <PanelBody className="space-y-3">
          <p className="text-sm text-muted-foreground" role="alert">
            Wallet status unavailable: {errorMessage(walletQuery.error)}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void walletQuery.refetch()}
            disabled={walletQuery.isFetching}
          >
            Retry wallet check
          </Button>
        </PanelBody>
      </Panel>
    );
  }

  return (
    <Panel className={className}>
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Wallet className="size-4 text-muted-foreground" aria-hidden />
            <span>Web3 wallet</span>
          </span>
        }
        description={
          compact
            ? undefined
            : "Personal EVM wallet on Base for ERC-3643 share custody & gasless settlement"
        }
        actions={
          <div className="flex items-center gap-1.5">
            <StatusBadge tone={viewState.badgeTone}>
              {viewState.badgeLabel}
            </StatusBadge>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={handleRefreshAll}
              disabled={walletQuery.isFetching || busy}
              aria-label="Refresh wallet status"
            >
              <RefreshCw
                className={cn(
                  walletQuery.isFetching &&
                    "animate-spin motion-reduce:animate-none",
                )}
              />
            </Button>
          </div>
        }
      />
      <PanelBody className="space-y-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-ink">{viewState.title}</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {viewState.description}
          </p>
        </div>

        {wallet?.has_wallet && wallet.wallet_address ? (
          <KeyValueList
            items={[
              {
                label:
                  wallet.custody === "custodial"
                    ? "Temporary wallet"
                    : wallet.label
                      ? `Linked wallet (${wallet.label})`
                      : "Linked wallet",
                value: (
                  <HashValue
                    value={wallet.wallet_address}
                    chainId={resolveExplorerChainId() ?? browserWallet.chainId}
                  />
                ),
              },
              ...(wallet.identity_address
                ? [
                    {
                      label: "ONCHAINID",
                      value: (
                        <HashValue
                          value={wallet.identity_address}
                          chainId={
                            resolveExplorerChainId() ?? browserWallet.chainId
                          }
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        ) : null}

        {/* Primary & secondary CTAs per state */}
        {!linkDrawerOpen ? (
          <div className="flex flex-wrap gap-2">
            {viewState.kind === "no_external_wallet" ? (
              <Button
                type="button"
                size="sm"
                className="bg-brand text-brand-foreground hover:bg-brand-light"
                onClick={() => {
                  setLinkError(null);
                  setLinkDrawerOpen(true);
                }}
                disabled={busy}
              >
                <Wallet /> Connect and link my wallet
              </Button>
            ) : null}

            {viewState.kind === "kyc_required" ? (
              <>
                <Button
                  asChild
                  size="sm"
                  className="bg-brand text-brand-foreground hover:bg-brand-light"
                >
                  <Link href="/verification">
                    <ShieldCheck />{" "}
                    {user.kyc_status === "pending"
                      ? "Track KYC verification"
                      : "Complete identity verification"}{" "}
                    <ArrowRight />
                  </Link>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setLinkError(null);
                    setLinkDrawerOpen(true);
                  }}
                  disabled={busy}
                >
                  Change wallet
                </Button>
              </>
            ) : null}

            {viewState.kind === "activation_required" ? (
              <>
                {viewState.canSyncViaWalletLink ? (
                  <Button
                    type="button"
                    size="sm"
                    className="bg-brand text-brand-foreground hover:bg-brand-light"
                    onClick={() => {
                      setLinkError(null);
                      setLinkDrawerOpen(true);
                    }}
                    disabled={busy}
                  >
                    <CheckCircle2 /> Activate my identity on-chain
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleRefreshAll}
                    disabled={walletQuery.isFetching || busy}
                  >
                    <RefreshCw
                      className={cn(
                        walletQuery.isFetching &&
                          "animate-spin motion-reduce:animate-none",
                      )}
                    />
                    Check on-chain activation
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setLinkError(null);
                    setLinkDrawerOpen(true);
                  }}
                  disabled={busy}
                >
                  Change wallet
                </Button>
              </>
            ) : null}

            {viewState.kind === "ready" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setLinkError(null);
                  setLinkDrawerOpen(true);
                }}
                disabled={busy}
              >
                Change wallet
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* Interactive wallet connection & EIP-191 ownership signing panel */}
        {linkDrawerOpen ? (
          <div className="space-y-3 rounded-md border border-border bg-muted/40 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-ink">
                {wallet?.custody === "external"
                  ? "Link or synchronize external wallet"
                  : "Connect & prove wallet ownership"}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setLinkDrawerOpen(false);
                  setLinkError(null);
                }}
                disabled={busy}
              >
                Cancel
              </Button>
            </div>

            {wallet?.custody === "external" && wallet.is_verified ? (
              <p className="text-xs text-muted-foreground">
                Linking a new wallet will automatically migrate your ONCHAINID
                and transfer any ERC-3643 shares you already hold on Base.
              </p>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="wallet-label-input" className="text-xs">
                Wallet label (optional)
              </Label>
              <Input
                id="wallet-label-input"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder="e.g. MetaMask, Rabby, Ledger"
                maxLength={64}
                disabled={busy}
                className="h-8 text-xs"
              />
            </div>

            {browserWallet.isConnected && browserWallet.address ? (
              <div className="space-y-2.5 rounded-md border border-border bg-background p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    Active browser wallet
                    {browserWallet.connectorName
                      ? ` (${browserWallet.connectorName})`
                      : ""}
                  </span>
                  <HashValue
                    value={browserWallet.address}
                    chainId={browserWallet.chainId}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="bg-brand text-brand-foreground hover:bg-brand-light"
                    disabled={busy}
                    onClick={() =>
                      browserWallet.address &&
                      void signAndBindAddress(browserWallet.address)
                    }
                  >
                    {busy ? (
                      <Loader2 className="animate-spin motion-reduce:animate-none" />
                    ) : (
                      <Wallet />
                    )}
                    Sign & link this wallet (0 ETH)
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void browserWallet.disconnectWallet()}
                  >
                    Switch wallet
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Choose your wallet provider to sign a free EIP-191 ownership
                  message:
                </p>
                <div className="flex flex-wrap gap-2">
                  {browserWallet.connectors.map((connector) => (
                    <Button
                      key={connector.uid}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleConnectorClick(connector)}
                    >
                      <Wallet /> {connector.name}
                    </Button>
                  ))}
                </div>
                {browserWallet.isMobileWithoutInjected &&
                browserWallet.metaMaskDeepLink ? (
                  <p className="text-xs text-muted-foreground">
                    Prefer MetaMask&apos;s built-in browser?{" "}
                    <a
                      href={browserWallet.metaMaskDeepLink}
                      className="inline-flex items-center gap-1 font-medium text-ink underline underline-offset-4 hover:text-brand"
                    >
                      Open in MetaMask app
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                  </p>
                ) : null}
              </div>
            )}

            {busy ? (
              <output className="flex items-start gap-2 rounded-md border border-cyan-200 bg-cyan-50 px-3 py-2.5 text-xs text-cyan-950">
                <Loader2
                  className="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
                <span>
                  {stage === "connecting"
                    ? "Waiting for wallet connection…"
                    : stage === "challenging"
                      ? "Generating single-use ownership challenge…"
                      : stage === "signing"
                        ? "Confirm the free ownership signature in your wallet…"
                        : "Verifying your signature and synchronizing your identity on Base (this may take up to 20 seconds)…"}
                </span>
              </output>
            ) : null}

            {linkError ? (
              <div
                role="alert"
                className={cn(
                  "space-y-2 rounded-md border px-3 py-2.5 text-xs",
                  linkError.tone === "danger"
                    ? "border-red-200 bg-red-50 text-red-900"
                    : "border-amber-200 bg-amber-50 text-amber-950",
                )}
              >
                <div className="flex items-start gap-2">
                  {linkError.tone === "danger" ? (
                    <CircleAlert
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden
                    />
                  ) : (
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden
                    />
                  )}
                  <div className="space-y-0.5">
                    <div className="font-semibold">{linkError.title}</div>
                    <p>{linkError.message}</p>
                  </div>
                </div>
                {linkError.offerRetryChallenge &&
                browserWallet.isConnected &&
                browserWallet.address &&
                !busy ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="bg-background"
                    onClick={() =>
                      browserWallet.address &&
                      void signAndBindAddress(browserWallet.address)
                    }
                  >
                    Request new challenge & sign again
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

/**
 * Compact readiness indicator shown on fundraising offering cards and checkout
 * pages so investors can link or synchronize their external wallet in-place
 * without leaving the subscription journey.
 */
export function OfferingWalletReadiness({
  user,
  refreshUser,
  currencyCode,
}: {
  user: User;
  refreshUser?: () => Promise<unknown>;
  currencyCode?: string | null;
}) {
  const walletQuery = useMyWallet();
  const [modalOpen, setModalOpen] = useState(false);

  if (walletQuery.isLoading || walletQuery.isError || !walletQuery.data) {
    return null;
  }

  const wallet = walletQuery.data;
  const stablecoin = stablecoinSymbolForCurrency(currencyCode);

  if (wallet.can_pay_onchain) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
        <CheckCircle2
          className="size-3.5 shrink-0 text-emerald-600"
          aria-hidden
        />
        <span>
          Instant gasless {stablecoin ?? "stablecoin"} payment ready on Base.
        </span>
      </div>
    );
  }

  const state = deriveInvestorWalletState(wallet, user);

  return (
    <>
      <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-xs">
        <div className="flex items-start gap-2">
          <Wallet className="mt-0.5 size-3.5 shrink-0 text-ink" aria-hidden />
          <div className="space-y-0.5">
            <div className="font-medium text-ink">{state.title}</div>
            <p className="text-muted-foreground">
              Link a verified personal Base wallet for 1-click gasless{" "}
              {stablecoin ?? "stablecoin"} DvP settlement, or continue with bank
              transfer.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 w-full text-xs"
          onClick={() => setModalOpen(true)}
        >
          <Wallet /> Set up external wallet
        </Button>
      </div>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>External Web3 wallet setup</DialogTitle>
            <DialogDescription>
              Link your personal Base wallet to pay instantly in{" "}
              {stablecoin ?? "EURC/USDC"} with zero gas fees and receive
              ERC-3643 shares atomically.
            </DialogDescription>
          </DialogHeader>
          <InvestorWalletPanel
            user={user}
            refreshUser={refreshUser}
            compact
            className="border-0 shadow-none"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

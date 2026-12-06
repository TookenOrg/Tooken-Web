"use client";

import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Hex } from "viem";
import { HashValue } from "@/components/app/hash-value";
import { KeyValueList } from "@/components/app/key-value";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api/client";
import {
  useMyWallet,
  useOrderPaymentQuote,
  useSubmitOrderAuthorization,
} from "@/lib/api/hooks";
import type {
  IssuanceOrder,
  IssuanceOrderPaymentQuote,
  User,
} from "@/lib/api/types";
import { formatNumber, formatPercent, formatRecordedMoney } from "@/lib/format";
import { clearOrderIntent } from "@/lib/order-intent";
import { isOrderSettled } from "@/lib/status";
import { cn } from "@/lib/utils";
import {
  approveErc20AndWait,
  executeDirectEscrowDepositAndWait,
  formatWalletConnectionError,
  readErc20Allowance,
  readErc20Balance,
  useBrowserWallet,
} from "@/lib/web3/browser-wallet";
import {
  buildSubmitAuthorizationPayload,
  formatTokenUnits,
  MIN_SIGNING_WINDOW_SECONDS,
  parseBaseUnits,
  rememberEscrowAddress,
  stablecoinSymbolForCurrency,
} from "@/lib/web3/dvp";
import {
  getChainLabel,
  rememberPlatformChainId,
  resolveExplorerChainId,
} from "@/lib/web3/explorer";
import { InvestorWalletPanel } from "./investor-wallet-panel";
import { useNow } from "./use-now";

export type PreSignGuardResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "window_closing"
        | "wallet_disconnected"
        | "wallet_mismatch"
        | "insufficient_balance";
      message: string;
    };

/**
 * Pure pre-signature guard check enforcing:
 * 1. Remaining reservation time >= 15s
 * 2. Connected wallet == quote.payer
 * 3. Sufficient stablecoin balance (exact BigInt comparison)
 */
export function evaluateDvpPreSignGuards(params: {
  msRemaining: number;
  connectedAddress: string | undefined;
  quoteData: IssuanceOrderPaymentQuote;
  tokenBalance: bigint | null;
}): PreSignGuardResult {
  if (params.msRemaining < MIN_SIGNING_WINDOW_SECONDS * 1000) {
    return {
      ok: false,
      code: "window_closing",
      message:
        "Less than 15 seconds remain on this reservation. Gasless signing is disabled so your authorization cannot expire during block mining.",
    };
  }

  if (!params.connectedAddress) {
    return {
      ok: false,
      code: "wallet_disconnected",
      message: "Connect your verified wallet in this browser before signing.",
    };
  }

  if (
    params.connectedAddress.toLowerCase() !==
    params.quoteData.quote.payer.toLowerCase()
  ) {
    return {
      ok: false,
      code: "wallet_mismatch",
      message: `Your active wallet (${params.connectedAddress}) does not match your verified Tooken wallet (${params.quoteData.quote.payer}). Select the right account in your wallet.`,
    };
  }

  const required = parseBaseUnits(params.quoteData.totalAmount);
  if (params.tokenBalance !== null && params.tokenBalance < required) {
    const have = formatTokenUnits(
      params.tokenBalance,
      params.quoteData.paymentToken.decimals,
    );
    const need = formatTokenUnits(
      required,
      params.quoteData.paymentToken.decimals,
    );
    const sym = params.quoteData.paymentToken.symbol;
    return {
      ok: false,
      code: "insufficient_balance",
      message: `Insufficient ${sym} balance: your wallet holds ${have} ${sym}, whereas ${need} ${sym} is required.`,
    };
  }

  return { ok: true };
}

function isUserRejectedSignature(error: unknown): boolean {
  const code = (error as { code?: number })?.code;
  const msg = errorMessage(error);
  return (
    code === 4001 ||
    /user rejected|user denied|rejected the request|cancelled/i.test(msg)
  );
}

export function DvpCheckoutPanel({
  order,
  user,
  refreshUser,
  onOrderRefresh,
  onDirectDepositMined,
  onCreateNewOrder,
}: {
  order: IssuanceOrder;
  user?: User;
  refreshUser?: () => Promise<unknown>;
  onOrderRefresh?: () => void;
  onDirectDepositMined?: (txHash: Hex) => void;
  onCreateNewOrder?: () => void;
}) {
  const awaiting =
    order.statusCode === "AWAITING_PAYMENT" && !order.paymentProvider;
  const alreadyExpired = order.statusCode === "EXPIRED";
  const now = useNow(1000, awaiting);
  const stablecoin = stablecoinSymbolForCurrency(order.currencyCode);
  const expiresMs = Date.parse(order.reservationExpiresAt);
  const hasValidDeadline = Number.isFinite(expiresMs);
  const msRemaining = hasValidDeadline ? expiresMs - now : -1;
  const isExpiredByClock = hasValidDeadline && msRemaining <= 0;
  const isClosingWindow =
    hasValidDeadline &&
    msRemaining > 0 &&
    msRemaining < MIN_SIGNING_WINDOW_SECONDS * 1000;

  const expiredNotifiedRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      awaiting &&
      isExpiredByClock &&
      expiredNotifiedRef.current !== order.orderRef
    ) {
      expiredNotifiedRef.current = order.orderRef;
      onOrderRefresh?.();
    }
  }, [awaiting, isExpiredByClock, order.orderRef, onOrderRefresh]);

  const walletQuery = useMyWallet({ enabled: awaiting && !!stablecoin });
  const canPayOnChain = walletQuery.data?.can_pay_onchain === true;

  const quoteQuery = useOrderPaymentQuote(
    order.orderRef,
    awaiting && !isExpiredByClock && !!stablecoin && canPayOnChain,
  );
  const quoteData = quoteQuery.data;

  const browserWallet = useBrowserWallet();
  const submitAuth = useSubmitOrderAuthorization();

  const [tokenBalance, setTokenBalance] = useState<bigint | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [actionStage, setActionStage] = useState<
    | "idle"
    | "switching_chain"
    | "checking_balance"
    | "signing_eip3009"
    | "relaying"
    | "approving_erc20"
    | "depositing_direct"
  >("idle");
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [relayBanner, setRelayBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!quoteData) return;
    rememberPlatformChainId(quoteData.chainId);
    rememberEscrowAddress(quoteData.escrowAddress);
  }, [quoteData]);

  const refreshTokenBalance = useCallback(
    async (q: IssuanceOrderPaymentQuote): Promise<bigint | null> => {
      try {
        setBalanceError(null);
        const bal = await readErc20Balance({
          chainId: q.chainId,
          tokenAddress: q.paymentToken.address as Hex,
          ownerAddress: q.quote.payer as Hex,
        });
        setTokenBalance(bal);
        return bal;
      } catch (err) {
        setBalanceError(errorMessage(err));
        return null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!quoteData) {
      setTokenBalance(null);
      return;
    }
    void refreshTokenBalance(quoteData);
  }, [quoteData, refreshTokenBalance]);

  // Reservation reached 00:00 or order transitioned to EXPIRED: prompt user to create a fresh order
  if (alreadyExpired || (awaiting && isExpiredByClock)) {
    return (
      <Panel>
        <PanelHeader
          title="Reservation expired"
          description="The 15-minute reservation window has ended."
        />
        <PanelBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            Do not submit a payment for this expired reservation. Start a new
            subscription to lock a fresh 15-minute reservation.
          </p>
          <div className="flex flex-wrap gap-2">
            {awaiting && onOrderRefresh ? (
              <Button variant="outline" size="sm" onClick={onOrderRefresh}>
                <RefreshCw /> Refresh status
              </Button>
            ) : null}
            {onCreateNewOrder ? (
              <Button
                type="button"
                size="sm"
                className="bg-brand text-brand-foreground hover:bg-brand-light"
                onClick={onCreateNewOrder}
              >
                Create a new order <ArrowRight />
              </Button>
            ) : (
              <Button
                asChild
                size="sm"
                className="bg-brand text-brand-foreground hover:bg-brand-light"
              >
                <Link
                  href={`/real-estate/${order.realEstateId}/buy`}
                  onClick={() => {
                    clearOrderIntent(order.userId, order.realEstateId);
                  }}
                >
                  Create a new order <ArrowRight />
                </Link>
              </Button>
            )}
          </div>
        </PanelBody>
      </Panel>
    );
  }

  if (!awaiting) return null;

  if (!hasValidDeadline || !stablecoin) {
    return null;
  }

  const busy = actionStage !== "idle" || submitAuth.isPending;

  const handleGaslessPay = async () => {
    if (!quoteData) return;
    setCheckoutError(null);

    try {
      const preCheck = evaluateDvpPreSignGuards({
        msRemaining: Date.parse(order.reservationExpiresAt) - Date.now(),
        connectedAddress: browserWallet.address,
        quoteData,
        tokenBalance,
      });
      if (!preCheck.ok) {
        setCheckoutError(preCheck.message);
        return;
      }

      if (browserWallet.chainId !== quoteData.chainId) {
        setActionStage("switching_chain");
        await browserWallet.ensureChain(quoteData.chainId);
      }

      setActionStage("checking_balance");
      const freshBalance = await refreshTokenBalance(quoteData);
      if (freshBalance === null) {
        setActionStage("idle");
        setCheckoutError(
          `Unable to verify your ${quoteData.paymentToken.symbol} balance on ${getChainLabel(quoteData.chainId)}. Check your RPC connection and retry.`,
        );
        return;
      }

      const finalGuard = evaluateDvpPreSignGuards({
        msRemaining: Date.parse(order.reservationExpiresAt) - Date.now(),
        connectedAddress: browserWallet.address,
        quoteData,
        tokenBalance: freshBalance,
      });
      if (!finalGuard.ok) {
        setActionStage("idle");
        setCheckoutError(finalGuard.message);
        return;
      }

      setActionStage("signing_eip3009");
      const signature = await browserWallet.signEip3009Authorization(quoteData);

      setActionStage("relaying");
      const result = await submitAuth.mutateAsync({
        orderRef: order.orderRef,
        input: buildSubmitAuthorizationPayload(quoteData, signature),
      });

      setActionStage("idle");
      if (result.message) {
        setRelayBanner(result.message);
      }
      onOrderRefresh?.();
      toast.success(
        result.message || "Escrow deposit confirmed. Delivering shares…",
      );
    } catch (err) {
      setActionStage("idle");
      if (isUserRejectedSignature(err)) {
        setCheckoutError(
          "Payment authorization was cancelled in your wallet. No funds were moved.",
        );
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        onOrderRefresh?.();
      }
      setCheckoutError(errorMessage(err));
    }
  };

  const handleDirectDeposit = async () => {
    if (!quoteData || !browserWallet.address) return;
    setCheckoutError(null);

    try {
      const preCheck = evaluateDvpPreSignGuards({
        msRemaining: Date.parse(order.reservationExpiresAt) - Date.now(),
        connectedAddress: browserWallet.address,
        quoteData,
        tokenBalance,
      });
      if (!preCheck.ok) {
        setCheckoutError(preCheck.message);
        return;
      }

      if (browserWallet.chainId !== quoteData.chainId) {
        setActionStage("switching_chain");
        await browserWallet.ensureChain(quoteData.chainId);
      }

      setActionStage("checking_balance");
      const freshBalance = await refreshTokenBalance(quoteData);
      const required = parseBaseUnits(quoteData.totalAmount);
      if (freshBalance === null || freshBalance < required) {
        setActionStage("idle");
        setCheckoutError(
          freshBalance === null
            ? `Unable to verify your ${quoteData.paymentToken.symbol} balance.`
            : `Insufficient ${quoteData.paymentToken.symbol} balance (${formatTokenUnits(freshBalance, quoteData.paymentToken.decimals)} available, ${formatTokenUnits(required, quoteData.paymentToken.decimals)} required).`,
        );
        return;
      }

      const payer = quoteData.quote.payer as Hex;
      const tokenAddr = quoteData.paymentToken.address as Hex;
      const escrowAddr = quoteData.escrowAddress as Hex;
      const allowance = await readErc20Allowance({
        chainId: quoteData.chainId,
        tokenAddress: tokenAddr,
        ownerAddress: payer,
        spenderAddress: escrowAddr,
      });

      if (allowance < required) {
        setActionStage("approving_erc20");
        await approveErc20AndWait({
          chainId: quoteData.chainId,
          account: payer,
          tokenAddress: tokenAddr,
          spenderAddress: escrowAddr,
          amount: required,
        });
      }

      setActionStage("depositing_direct");
      const txHash = await executeDirectEscrowDepositAndWait(quoteData);
      setActionStage("idle");
      onDirectDepositMined?.(txHash);
      onOrderRefresh?.();
      toast.success(
        "Direct escrow deposit mined. Waiting for 2 block confirmations…",
      );
    } catch (err) {
      setActionStage("idle");
      if (isUserRejectedSignature(err)) {
        setCheckoutError("Transaction cancelled in your wallet.");
        return;
      }
      setCheckoutError(errorMessage(err));
    }
  };

  const guardPreview = quoteData
    ? evaluateDvpPreSignGuards({
        msRemaining,
        connectedAddress: browserWallet.address,
        quoteData,
        tokenBalance,
      })
    : null;

  return (
    <Panel className="border-brand/40">
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Zap className="size-4 text-brand" aria-hidden />
            <span>Instant 1-click DvP payment ({stablecoin} on Base)</span>
          </span>
        }
        description="Atomic Delivery-versus-Payment via TookenDvPEscrow — zero ETH gas required."
        actions={<StatusBadge tone="success">0 ETH gas</StatusBadge>}
      />
      <PanelBody className="space-y-4">
        <KeyValueList
          items={[
            ...(order.realEstateTitle
              ? [{ label: "Offering", value: order.realEstateTitle }]
              : []),
            {
              label: "Quantity",
              value: `${formatNumber(order.tokenQuantity)} shares (${formatRecordedMoney(order.unitPrice, order.currencyCode)} / share)`,
            },
            {
              label: "Amount before fees",
              value: formatRecordedMoney(order.grossAmount, order.currencyCode),
            },
            ...(order.fees?.length
              ? order.fees.map((f) => ({
                  label: `${f.code === "ENTRY" ? "Entry fee" : f.code} (${formatPercent(f.rate)})`,
                  value: formatRecordedMoney(f.amount, order.currencyCode),
                }))
              : [
                  {
                    label: "Entry fee",
                    value: formatRecordedMoney(
                      order.feeAmount,
                      order.currencyCode,
                    ),
                  },
                ]),
            {
              label: "Total to settle",
              value: (
                <span className="text-base font-semibold text-ink tabular">
                  {formatRecordedMoney(order.amountDue, order.currencyCode)} (
                  {quoteData
                    ? `${formatTokenUnits(quoteData.totalAmount, quoteData.paymentToken.decimals)} ${quoteData.paymentToken.symbol}`
                    : stablecoin}
                  )
                </span>
              ),
            },
          ]}
        />

        {walletQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : !canPayOnChain ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                Connect and verify your personal Base wallet below to pay
                instantly in {stablecoin} with zero gas fees, or use the bank
                transfer option underneath.
              </p>
            </div>
            {user ? (
              <InvestorWalletPanel
                user={user}
                refreshUser={refreshUser}
                compact
              />
            ) : null}
          </div>
        ) : quoteQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : quoteQuery.isError || !quoteData ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
          >
            <span>
              On-chain payment quote unavailable:{" "}
              {errorMessage(quoteQuery.error)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-background"
              onClick={() => void quoteQuery.refetch()}
              disabled={quoteQuery.isFetching}
            >
              <RefreshCw
                className={cn(
                  quoteQuery.isFetching &&
                    "animate-spin motion-reduce:animate-none",
                )}
              />
              Retry quote
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Connected wallet & balance check bar */}
            <div className="rounded-md border border-border bg-muted/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  Verified payer wallet ({getChainLabel(quoteData.chainId)})
                </span>
                <HashValue
                  value={quoteData.quote.payer}
                  chainId={quoteData.chainId}
                />
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
                <span className="text-muted-foreground">
                  Available {quoteData.paymentToken.symbol} balance
                </span>
                <span className="font-mono font-medium text-ink tabular">
                  {tokenBalance !== null
                    ? `${formatTokenUnits(tokenBalance, quoteData.paymentToken.decimals)} ${quoteData.paymentToken.symbol}`
                    : balanceError
                      ? "Balance check unavailable"
                      : "Checking…"}
                </span>
              </div>
            </div>

            {!browserWallet.isConnected || !browserWallet.address ? (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="text-xs text-muted-foreground">
                  Connect your wallet ({quoteData.quote.payer.slice(0, 8)}…) in
                  this browser to sign the free payment authorization:
                </p>
                <div className="flex flex-wrap gap-2">
                  {browserWallet.connectors.map((connector) => (
                    <Button
                      key={connector.uid}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void browserWallet
                          .connectConnector(connector)
                          .catch((e) =>
                            setCheckoutError(formatWalletConnectionError(e)),
                          )
                      }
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
            ) : null}

            {browserWallet.isConnected &&
            browserWallet.chainId !== quoteData.chainId ? (
              <div className="flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  Your wallet is on {getChainLabel(browserWallet.chainId)}.
                  Switch to {getChainLabel(quoteData.chainId)} before signing.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="bg-background"
                  disabled={busy}
                  onClick={() =>
                    void browserWallet
                      .ensureChain(quoteData.chainId)
                      .catch((e) => setCheckoutError(errorMessage(e)))
                  }
                >
                  Switch to {getChainLabel(quoteData.chainId)}
                </Button>
              </div>
            ) : null}

            {guardPreview &&
            !guardPreview.ok &&
            guardPreview.code !== "wallet_disconnected" ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>{guardPreview.message}</span>
              </div>
            ) : null}

            {checkoutError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>{checkoutError}</span>
              </div>
            ) : null}

            {relayBanner ? (
              <output className="block rounded-md border border-cyan-200 bg-cyan-50 px-3 py-2.5 text-xs text-cyan-950">
                {relayBanner}
              </output>
            ) : null}

            {busy ? (
              <output className="flex items-start gap-2 rounded-md border border-cyan-200 bg-cyan-50 px-3 py-2.5 text-xs text-cyan-950">
                <Loader2
                  className="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
                <span>
                  {actionStage === "switching_chain"
                    ? `Switching wallet network to ${getChainLabel(quoteData.chainId)}…`
                    : actionStage === "checking_balance"
                      ? `Verifying ${quoteData.paymentToken.symbol} balance on ${getChainLabel(quoteData.chainId)}…`
                      : actionStage === "signing_eip3009"
                        ? `Sign the free ${quoteData.paymentToken.symbol} ReceiveWithAuthorization message in your wallet (0 ETH)…`
                        : actionStage === "relaying"
                          ? "Relaying your authorization and mining escrow deposit on Base (this may take up to 120 seconds)…"
                          : actionStage === "approving_erc20"
                            ? `Confirming ${quoteData.paymentToken.symbol} allowance transaction on Base…`
                            : "Confirming direct escrow deposit transaction on Base…"}
                </span>
              </output>
            ) : null}

            <Button
              type="button"
              className="h-11 w-full bg-brand text-brand-foreground hover:bg-brand-light"
              disabled={
                busy ||
                isClosingWindow ||
                !browserWallet.isConnected ||
                (guardPreview !== null && !guardPreview.ok)
              }
              onClick={() => void handleGaslessPay()}
            >
              {busy &&
              (actionStage === "signing_eip3009" ||
                actionStage === "relaying") ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" />
              ) : (
                <Sparkles />
              )}
              Pay{" "}
              {formatTokenUnits(
                quoteData.totalAmount,
                quoteData.paymentToken.decimals,
              )}{" "}
              {quoteData.paymentToken.symbol} gas-free
            </Button>

            {/* Collapsible fallback for smart wallets / direct deposit */}
            <details className="rounded-md border border-border bg-background px-3.5 py-2.5 text-xs">
              <summary className="cursor-pointer font-medium text-ink">
                Alternative: direct on-chain deposit (requires ETH for gas)
              </summary>
              <div className="mt-2.5 space-y-2.5 text-muted-foreground">
                <p>
                  Use this option if your smart-contract wallet does not support
                  off-chain EIP-3009 signatures. It submits{" "}
                  <code>ERC20.approve</code> followed by{" "}
                  <code>TookenDvPEscrow.deposit</code> directly from your wallet
                  and settles automatically after 2 block confirmations.
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>Escrow contract</span>
                  <HashValue
                    value={quoteData.escrowAddress}
                    chainId={quoteData.chainId}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    busy ||
                    isClosingWindow ||
                    !browserWallet.isConnected ||
                    (guardPreview !== null && !guardPreview.ok)
                  }
                  onClick={() => void handleDirectDeposit()}
                >
                  {busy &&
                  (actionStage === "approving_erc20" ||
                    actionStage === "depositing_direct") ? (
                    <Loader2 className="animate-spin motion-reduce:animate-none" />
                  ) : null}
                  Approve & deposit directly on-chain
                </Button>
              </div>
            </details>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

/**
 * Real-time DvP settlement tracker shown as soon as an on-chain deposit is
 * broadcast/confirmed, displaying the 3-step atomic settlement progress and
 * terminal delivery/failure/refund outcomes.
 */
export function DvpSettlementTracker({
  order,
  directDepositTxHash,
  chainId,
}: {
  order: IssuanceOrder;
  directDepositTxHash?: string | null;
  chainId?: number | null;
}) {
  const resolvedChainId = resolveExplorerChainId(chainId);
  const paymentTx = order.paymentTxHash ?? directDepositTxHash ?? null;
  const isOnChainFlow =
    order.paymentProvider === "ONCHAIN" || Boolean(directDepositTxHash);

  const code = order.statusCode;
  const showTracker =
    isOnChainFlow &&
    (Boolean(directDepositTxHash && code === "AWAITING_PAYMENT") ||
      code === "PAYMENT_CONFIRMED" ||
      code === "DELIVERY_IN_PROGRESS" ||
      code === "DELIVERED" ||
      code === "CLOSED" ||
      code === "DELIVERY_FAILED" ||
      code === "REFUND_PENDING" ||
      code === "REFUNDED");

  if (!showTracker) return null;

  if (isOrderSettled(code)) {
    return (
      <Panel className="border-emerald-300 bg-emerald-50/40">
        <PanelBody className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <CheckCircle2 className="size-5" aria-hidden />
            </span>
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-ink">
                Your shares have been delivered to your wallet
              </h3>
              <p className="text-sm text-muted-foreground">
                Atomic DvP settlement completed on Base:{" "}
                {formatNumber(order.tokenQuantity)} ERC-3643 shares have been
                minted to your verified wallet.
              </p>
            </div>
          </div>
          <KeyValueList
            items={[
              ...(paymentTx
                ? [
                    {
                      label: "Escrow deposit transaction",
                      value: (
                        <HashValue
                          value={paymentTx}
                          chainId={resolvedChainId}
                          explorerKind="tx"
                        />
                      ),
                    },
                  ]
                : []),
              ...(order.deliveryTxHash
                ? [
                    {
                      label: "DvP settlement transaction",
                      value: (
                        <HashValue
                          value={order.deliveryTxHash}
                          chainId={resolvedChainId}
                          explorerKind="tx"
                        />
                      ),
                    },
                  ]
                : []),
            ]}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              asChild
              size="sm"
              className="bg-brand text-brand-foreground hover:bg-brand-light"
            >
              <Link href="/dashboard">
                View my portfolio <ArrowRight />
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/real-estate/${order.realEstateId}`}>
                View offering
              </Link>
            </Button>
          </div>
        </PanelBody>
      </Panel>
    );
  }

  if (code === "DELIVERY_FAILED") {
    return (
      <Panel className="border-amber-300 bg-amber-50/50">
        <PanelBody className="space-y-3">
          <div className="flex items-start gap-3" role="alert">
            <AlertTriangle
              className="mt-0.5 size-5 shrink-0 text-amber-700"
              aria-hidden
            />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-amber-950">
                Automatic delivery encountered a technical obstacle
              </h3>
              <p className="text-xs leading-relaxed text-amber-900">
                Your funds are fully protected in the escrow contract and will
                be delivered or refunded automatically.
              </p>
            </div>
          </div>
          {paymentTx ? (
            <KeyValueList
              items={[
                {
                  label: "Escrow deposit transaction",
                  value: (
                    <HashValue
                      value={paymentTx}
                      chainId={resolvedChainId}
                      explorerKind="tx"
                    />
                  ),
                },
              ]}
            />
          ) : null}
        </PanelBody>
      </Panel>
    );
  }

  if (code === "REFUND_PENDING") {
    return (
      <Panel className="border-amber-300 bg-amber-50/40">
        <PanelBody className="flex items-start gap-3">
          <Loader2
            className="mt-0.5 size-5 shrink-0 animate-spin text-amber-700 motion-reduce:animate-none"
            aria-hidden
          />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">
              Automatic refund from escrow in progress…
            </h3>
            <p className="text-xs text-muted-foreground">
              100% of your escrowed funds are being returned to your wallet on
              Base. Status updates every 2.5 seconds.
            </p>
          </div>
        </PanelBody>
      </Panel>
    );
  }

  if (code === "REFUNDED") {
    return (
      <Panel>
        <PanelBody className="space-y-3">
          <div className="flex items-start gap-3">
            <CheckCircle2
              className="mt-0.5 size-5 shrink-0 text-emerald-600"
              aria-hidden
            />
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-ink">
                Escrow refund completed
              </h3>
              <p className="text-xs text-muted-foreground">
                Your escrowed payment has been refunded to your wallet.
              </p>
            </div>
          </div>
          {order.refundTxHash ? (
            <KeyValueList
              items={[
                {
                  label: "Refund transaction",
                  value: (
                    <HashValue
                      value={order.refundTxHash}
                      chainId={resolvedChainId}
                      explorerKind="tx"
                    />
                  ),
                },
              ]}
            />
          ) : null}
        </PanelBody>
      </Panel>
    );
  }

  // Active settlement in progress: AWAITING_PAYMENT (after direct deposit), PAYMENT_CONFIRMED, DELIVERY_IN_PROGRESS
  const waitingDepositConfirmations = code === "AWAITING_PAYMENT";
  const steps = [
    {
      key: "reserved",
      label: "Order reserved",
      state: "done" as const,
      tx: null as string | null,
    },
    {
      key: "escrow",
      label: waitingDepositConfirmations
        ? "Confirming escrow deposit (waiting 2 blocks)…"
        : "Funds secured in escrow",
      state: waitingDepositConfirmations
        ? ("current" as const)
        : ("done" as const),
      tx: paymentTx,
    },
    {
      key: "mint",
      label: "Atomic minting of your ERC-3643 shares on Base…",
      state: waitingDepositConfirmations
        ? ("upcoming" as const)
        : ("current" as const),
      tx: order.deliveryTxHash ?? null,
    },
  ];

  return (
    <Panel className="border-cyan-200 bg-cyan-50/30">
      <PanelHeader
        title="Live DvP settlement"
        description="Refreshing automatically every 2.5 seconds until your shares are delivered."
      />
      <PanelBody>
        <ol className="space-y-3" aria-label="Live DvP settlement steps">
          {steps.map((step, index) => (
            <li key={step.key} className="flex items-start gap-3">
              <span
                className={cn(
                  "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                  step.state === "done" &&
                    "border-emerald-500 bg-emerald-500 text-white",
                  step.state === "current" &&
                    "border-brand bg-amber-50 text-amber-800",
                  step.state === "upcoming" &&
                    "border-border bg-background text-muted-foreground",
                )}
              >
                {step.state === "done" ? (
                  <Check className="size-3.5" aria-hidden />
                ) : step.state === "current" ? (
                  <Loader2
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                ) : (
                  index + 1
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div
                  className={cn(
                    "text-sm",
                    step.state === "upcoming"
                      ? "text-muted-foreground"
                      : "font-medium text-ink",
                  )}
                >
                  {step.label}
                </div>
                {step.tx ? (
                  <div className="text-xs text-muted-foreground">
                    Tx:{" "}
                    <HashValue
                      value={step.tx}
                      chainId={resolvedChainId}
                      explorerKind="tx"
                    />
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </PanelBody>
    </Panel>
  );
}

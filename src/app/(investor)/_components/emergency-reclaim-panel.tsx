"use client";

import {
  AlertTriangle,
  CircleAlert,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { Hex } from "viem";
import { HashValue } from "@/components/app/hash-value";
import { KeyValueList } from "@/components/app/key-value";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/api/client";
import type { IssuanceOrder } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  type EscrowOnChainDeposit,
  executeEmergencyReclaimAndWait,
  formatWalletConnectionError,
  readEscrowDeposit,
  useBrowserWallet,
} from "@/lib/web3/browser-wallet";
import {
  computeOrderKey,
  ESCROW_DEPOSIT_STATUS,
  evaluateEmergencyReclaim,
  isValidNonZeroEvmAddress,
  rememberEscrowAddress,
  resolveEscrowAddress,
} from "@/lib/web3/dvp";
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  getChainLabel,
  LOCAL_HARDHAT_CHAIN_ID,
  resolveExplorerChainId,
} from "@/lib/web3/explorer";
import { useNow } from "./use-now";

const ELIGIBLE_STATUSES = new Set(["PAYMENT_CONFIRMED", "DELIVERY_FAILED"]);
const SUPPORTED_DVP_CHAIN_IDS = new Set([
  BASE_MAINNET_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  LOCAL_HARDHAT_CHAIN_ID,
]);

/**
 * Autonomous 72-hour self-custody recovery panel (`TookenDvPEscrow.emergencyReclaim`).
 * Shown for unsettled `ONCHAIN` orders so an investor can reclaim 100% of their
 * escrowed funds directly from the smart contract once 72 hours have elapsed.
 */
export function EmergencyReclaimPanel({
  order,
  onReclaimed,
}: {
  order: IssuanceOrder;
  onReclaimed?: (txHash: Hex) => void;
}) {
  const eligible =
    order.paymentProvider === "ONCHAIN" &&
    ELIGIBLE_STATUSES.has(order.statusCode);
  const browserWallet = useBrowserWallet();
  const nowMs = useNow(10_000, eligible);

  const [escrowInput, setEscrowInput] = useState<string>(
    () => resolveEscrowAddress() ?? "",
  );
  const [depositInfo, setDepositInfo] = useState<EscrowOnChainDeposit | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const [reclaiming, setReclaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const platformChainId = resolveExplorerChainId();
  const walletSupportedChainId =
    browserWallet.chainId && SUPPORTED_DVP_CHAIN_IDS.has(browserWallet.chainId)
      ? browserWallet.chainId
      : undefined;
  const targetChainId =
    platformChainId ?? walletSupportedChainId ?? BASE_SEPOLIA_CHAIN_ID;
  const validEscrow = isValidNonZeroEvmAddress(escrowInput)
    ? (escrowInput.trim() as Hex)
    : null;

  const inspectDeposit = useCallback(async () => {
    if (!eligible || !validEscrow) return;
    setChecking(true);
    setError(null);
    try {
      rememberEscrowAddress(validEscrow);
      const info = await readEscrowDeposit({
        chainId: targetChainId,
        escrowAddress: validEscrow,
        orderRef: order.orderRef,
      });
      setDepositInfo(info);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setChecking(false);
    }
  }, [eligible, validEscrow, targetChainId, order.orderRef]);

  useEffect(() => {
    if (eligible && validEscrow) {
      void inspectDeposit();
    }
  }, [eligible, validEscrow, inspectDeposit]);

  if (!eligible) return null;

  const orderKey = computeOrderKey(order.orderRef);
  const createdMs = Date.parse(order.createdAt);
  const over72hSinceCreated =
    Number.isFinite(createdMs) && nowMs - createdMs >= 72 * 3600 * 1000;

  const evaluation = depositInfo
    ? evaluateEmergencyReclaim({
        depositStatus: depositInfo.status,
        depositedAt: depositInfo.depositedAt,
        unlockDelaySeconds: depositInfo.unlockDelaySeconds,
        nowSeconds: Math.floor(nowMs / 1000),
      })
    : null;

  const handleReclaim = async () => {
    if (!validEscrow || !depositInfo) return;
    setError(null);
    if (!browserWallet.isConnected || !browserWallet.address) {
      setError("Connect the payer wallet in this browser first.");
      return;
    }
    if (
      browserWallet.address.toLowerCase() !== depositInfo.payer.toLowerCase()
    ) {
      setError(
        `Your connected wallet (${browserWallet.address}) does not match the deposit payer (${depositInfo.payer}).`,
      );
      return;
    }

    try {
      setReclaiming(true);
      if (browserWallet.chainId !== targetChainId) {
        await browserWallet.ensureChain(targetChainId);
      }
      const txHash = await executeEmergencyReclaimAndWait({
        chainId: targetChainId,
        escrowAddress: validEscrow,
        account: depositInfo.payer,
        orderRef: order.orderRef,
      });
      setReclaiming(false);
      onReclaimed?.(txHash);
      toast.success("Emergency reclaim mined on Base. Updating order status…");
      void inspectDeposit();
    } catch (err) {
      setReclaiming(false);
      setError(errorMessage(err));
    }
  };

  return (
    <Panel
      className={cn(
        over72hSinceCreated || evaluation?.canReclaimNow
          ? "border-amber-300 bg-amber-50/40"
          : undefined,
      )}
    >
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-amber-700" aria-hidden />
            <span>Autonomous 72-hour escrow recovery</span>
          </span>
        }
        description="Self-custody safety net: if an on-chain deposit remains unsettled after 72 hours, you can reclaim 100% directly from TookenDvPEscrow."
        actions={
          validEscrow ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => void inspectDeposit()}
              disabled={checking || reclaiming}
              aria-label="Check escrow deposit on-chain"
            >
              <RefreshCw
                className={cn(
                  checking && "animate-spin motion-reduce:animate-none",
                )}
              />
            </Button>
          ) : null
        }
      />
      <PanelBody className="space-y-4">
        <KeyValueList
          items={[
            {
              label: "Order key (keccak256)",
              value: <HashValue value={orderKey} explorerKind="none" />,
            },
            {
              label: "Network",
              value: getChainLabel(targetChainId),
            },
            ...(depositInfo &&
            depositInfo.status === ESCROW_DEPOSIT_STATUS.DEPOSITED
              ? [
                  {
                    label: "Deposited payer",
                    value: (
                      <HashValue
                        value={depositInfo.payer}
                        chainId={targetChainId}
                      />
                    ),
                  },
                  {
                    label: "Self-reclaim unlock time",
                    value: evaluation
                      ? formatDateTime(
                          new Date(
                            evaluation.unlockAtSeconds * 1000,
                          ).toISOString(),
                        )
                      : "—",
                  },
                ]
              : []),
          ]}
        />

        {!resolveEscrowAddress() ? (
          <div className="space-y-1.5">
            <Label htmlFor="escrow-contract-address" className="text-xs">
              TookenDvPEscrow contract address
            </Label>
            <div className="flex gap-2">
              <Input
                id="escrow-contract-address"
                value={escrowInput}
                onChange={(e) => setEscrowInput(e.target.value)}
                placeholder="0x..."
                className="h-8 font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!validEscrow || checking}
                onClick={() => void inspectDeposit()}
              >
                Inspect
              </Button>
            </div>
          </div>
        ) : null}

        {evaluation?.isDeposited && !evaluation.canReclaimNow ? (
          <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Your funds are currently locked in escrow awaiting settlement or
            automatic platform refund. Direct contract reclaim unlocks in{" "}
            {Math.ceil(evaluation.secondsRemaining / 3600)} hour(s) if still
            unsettled.
          </p>
        ) : null}

        {evaluation &&
        !evaluation.isDeposited &&
        depositInfo &&
        depositInfo.status !== ESCROW_DEPOSIT_STATUS.DEPOSITED ? (
          <p className="text-xs text-muted-foreground">
            On-chain escrow status:{" "}
            {depositInfo.status === ESCROW_DEPOSIT_STATUS.SETTLED
              ? "Already settled"
              : depositInfo.status === ESCROW_DEPOSIT_STATUS.REFUNDED
                ? "Already refunded"
                : "No active deposit found"}
            .
          </p>
        ) : null}

        {evaluation?.canReclaimNow ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                72 hours have elapsed since your deposit. You may reclaim 100%
                of your funds directly from the smart contract using wallet{" "}
                <span className="font-mono">{depositInfo?.payer}</span>.
              </span>
            </div>

            {!browserWallet.isConnected ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {browserWallet.connectors.map((connector) => (
                    <Button
                      key={connector.uid}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={reclaiming}
                      onClick={() =>
                        void browserWallet
                          .connectConnector(connector)
                          .catch((e) =>
                            setError(formatWalletConnectionError(e)),
                          )
                      }
                    >
                      <Wallet /> Connect {connector.name}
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
            ) : (
              <Button
                type="button"
                className="w-full bg-brand text-brand-foreground hover:bg-brand-light"
                disabled={reclaiming}
                onClick={() => void handleReclaim()}
              >
                {reclaiming ? (
                  <Loader2 className="animate-spin motion-reduce:animate-none" />
                ) : null}
                Reclaim my funds directly from the contract (72h elapsed)
              </Button>
            )}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{error}</span>
          </div>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

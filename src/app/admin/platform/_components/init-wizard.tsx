"use client";

import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, Play, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { FormField } from "@/components/app/form-field";
import { Panel, PanelBody, PanelHeader } from "@/components/app/panel";
import { StatusBadge } from "@/components/app/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/client";
import { platformApi } from "@/lib/api/endpoints";
import type { DeployDvPEscrowRequest } from "@/lib/api/types";
import { isValidNonZeroEvmAddress } from "@/lib/web3/dvp";
import { ResultPanel } from "./result-panel";

type InitStep = {
  key: string;
  title: string;
  description: string;
  endpoint: string;
  async: boolean;
  run: () => Promise<unknown>;
};

const STEPS: InitStep[] = [
  {
    key: "implementations",
    title: "Deploy contract implementations",
    description:
      "Deploys the T-REX logic contracts (token, identity registry, storage, compliance, trusted issuers, claim topics) behind which every proxy points.",
    endpoint: "POST /trex/init/implementations",
    async: true,
    run: platformApi.deployImplementations,
  },
  {
    key: "identity-factory",
    title: "Deploy identity factory",
    description:
      "Deploys the ONCHAINID factory used to create one identity contract per investor.",
    endpoint: "POST /trex/init/contract/factory/identity",
    async: false,
    run: platformApi.deployIdentityFactory,
  },
  {
    key: "authority",
    title: "Configure implementation authority",
    description:
      "Registers the implementation addresses in the Authority contract so proxies resolve to the right version.",
    endpoint: "POST /trex/init/authority/configure",
    async: false,
    run: platformApi.configureAuthority,
  },
  {
    key: "trex-factory",
    title: "Deploy T-REX factory",
    description:
      "Deploys the factory that instantiates a complete ERC-3643 suite for every tokenized asset.",
    endpoint: "POST /trex/init/contract/factory/trexFactory",
    async: true,
    run: platformApi.deployTrexFactory,
  },
  {
    key: "suite",
    title: "Deploy the platform T-REX suite",
    description:
      "Deploys the shared identity registry, compliance and claim registries used by the platform.",
    endpoint: "POST /trex/init/suite/deploy",
    async: true,
    run: platformApi.deploySuite,
  },
];

export function InitWizard() {
  return (
    <div className="space-y-4">
      <Alert className="border-amber-200 bg-amber-50">
        <AlertTriangle />
        <AlertTitle>Verify prerequisites before bootstrap</AlertTitle>
        <AlertDescription>
          <p>
            Verify the target network and environment independently, then
            confirm each preceding step has completed before continuing. These
            operations are not idempotent: repeating a step may deploy duplicate
            contracts or disconnect existing tokens.
          </p>
          <p>
            After a partial failure, use deployment records to identify
            unfinished steps before resuming. The suite lookup cannot verify
            every bootstrap step. HTTP 202 means a request was accepted, not
            that its on-chain work succeeded.
          </p>
        </AlertDescription>
      </Alert>
      <ol className="space-y-3">
        {STEPS.map((step, i) => (
          <li key={step.key}>
            <InitStepCard step={step} index={i + 1} />
          </li>
        ))}
        <li>
          <DvpEscrowInitCard index={STEPS.length + 1} />
        </li>
      </ol>
    </div>
  );
}

function InitStepCard({ step, index }: { step: InitStep; index: number }) {
  const [open, setOpen] = useState(false);
  const mutation = useMutation({ mutationFn: step.run });

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex items-center gap-3">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-[11px] font-semibold text-white tabular">
              {index}
            </span>
            {step.title}
          </span>
        }
        actions={
          <>
            <StatusBadge tone={step.async ? "info" : "neutral"}>
              {step.async ? "Asynchronous" : "Synchronous response"}
            </StatusBadge>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setOpen(true)}
              disabled={mutation.isPending}
            >
              <Play /> Run
            </Button>
          </>
        }
      />
      <PanelBody className="space-y-3 py-4">
        <p className="text-sm text-muted-foreground">{step.description}</p>
        <ResultPanel
          data={mutation.isSuccess ? (mutation.data ?? null) : undefined}
          error={mutation.error}
          endpoint={step.endpoint}
          status={
            step.async
              ? "Request accepted. HTTP 202 does not confirm on-chain completion; verify the outcome before continuing or retrying."
              : "Response received. Verify the outcome before continuing."
          }
        />
      </PanelBody>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Run step ${index}: ${step.title}?`}
        description={
          <div className="space-y-2">
            <p>
              <strong>
                Verify the target and prerequisites independently.
              </strong>{" "}
              Run this only for a new deployment or to resume a verified
              unfinished step after a partial failure. This operation is not
              idempotent and sends real blockchain transactions.
            </p>
            <p>
              Network and environment are not provided by this console. Confirm
              them before proceeding.
            </p>
          </div>
        }
        confirmLabel="I understand, run"
        destructive
        pending={mutation.isPending}
        onConfirm={() =>
          mutation.mutate(undefined, { onSettled: () => setOpen(false) })
        }
      />
    </Panel>
  );
}

export function validateDvpEscrowInputs(inputs: {
  eurcAddress: string;
  usdcAddress: string;
  feeTreasuryAddress: string;
  ownerAddress: string;
}): {
  payload: DeployDvPEscrowRequest | null;
  errors: Partial<Record<keyof typeof inputs, string>>;
} {
  const errors: Partial<Record<keyof typeof inputs, string>> = {};
  const eurc = inputs.eurcAddress.trim();
  const usdc = inputs.usdcAddress.trim();
  const treasury = inputs.feeTreasuryAddress.trim();
  const owner = inputs.ownerAddress.trim();

  if (!isValidNonZeroEvmAddress(eurc)) {
    errors.eurcAddress = "Enter a valid non-zero EVM address for EURC.";
  }
  if (!isValidNonZeroEvmAddress(usdc)) {
    errors.usdcAddress = "Enter a valid non-zero EVM address for USDC.";
  } else if (eurc && eurc.toLowerCase() === usdc.toLowerCase()) {
    errors.usdcAddress = "EURC and USDC contract addresses must be distinct.";
  }
  if (!isValidNonZeroEvmAddress(treasury)) {
    errors.feeTreasuryAddress =
      "Enter a valid non-zero EVM address for the fee treasury.";
  }
  if (owner !== "" && !isValidNonZeroEvmAddress(owner)) {
    errors.ownerAddress =
      "Leave empty or enter a valid non-zero EVM address for the owner multisig.";
  }

  if (Object.keys(errors).length > 0) {
    return { payload: null, errors };
  }

  return {
    errors: {},
    payload: {
      eurcAddress: eurc,
      usdcAddress: usdc,
      feeTreasuryAddress: treasury,
      ...(owner ? { ownerAddress: owner } : {}),
    },
  };
}

function DvpEscrowInitCard({ index }: { index: number }) {
  const [eurcAddress, setEurcAddress] = useState("");
  const [usdcAddress, setUsdcAddress] = useState("");
  const [feeTreasuryAddress, setFeeTreasuryAddress] = useState("");
  const [ownerAddress, setOwnerAddress] = useState("");
  const [fieldErrors, setFieldErrors] = useState<
    Partial<
      Record<
        "eurcAddress" | "usdcAddress" | "feeTreasuryAddress" | "ownerAddress",
        string
      >
    >
  >({});
  const [pendingPayload, setPendingPayload] =
    useState<DeployDvPEscrowRequest | null>(null);

  const mutation = useMutation({
    mutationFn: (body: DeployDvPEscrowRequest) =>
      platformApi.deployDvPEscrow(body),
  });

  const handleReview = () => {
    const validated = validateDvpEscrowInputs({
      eurcAddress,
      usdcAddress,
      feeTreasuryAddress,
      ownerAddress,
    });
    setFieldErrors(validated.errors);
    if (!validated.payload) return;
    setPendingPayload(validated.payload);
  };

  const isForbidden =
    mutation.error instanceof ApiError && mutation.error.status === 403;

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex items-center gap-3">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-[11px] font-semibold text-white tabular">
              {index}
            </span>
            Deploy and configure DvP escrow (TookenDvPEscrow)
          </span>
        }
        actions={
          <>
            <StatusBadge tone="info">Asynchronous · Idempotent</StatusBadge>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleReview}
              disabled={mutation.isPending}
            >
              <ShieldCheck /> Deploy DvP escrow
            </Button>
          </>
        }
      />
      <PanelBody className="space-y-4 py-4">
        <p className="text-sm text-muted-foreground">
          Deploys the platform <code>TookenDvPEscrow</code> singleton,
          allow-lists EURC and USDC EIP-3009 stablecoins, registers platform
          treasury, and authorizes existing tokens. Replaying with the same
          addresses is idempotent.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="EURC contract address"
            htmlFor="dvp-eurc-address"
            required
            error={fieldErrors.eurcAddress}
          >
            <Input
              id="dvp-eurc-address"
              value={eurcAddress}
              onChange={(e) => setEurcAddress(e.target.value)}
              placeholder="0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42"
              className="font-mono text-xs"
              aria-invalid={!!fieldErrors.eurcAddress}
            />
          </FormField>

          <FormField
            label="USDC contract address"
            htmlFor="dvp-usdc-address"
            required
            error={fieldErrors.usdcAddress}
          >
            <Input
              id="dvp-usdc-address"
              value={usdcAddress}
              onChange={(e) => setUsdcAddress(e.target.value)}
              placeholder="0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
              className="font-mono text-xs"
              aria-invalid={!!fieldErrors.usdcAddress}
            />
          </FormField>

          <FormField
            label="Fee treasury wallet"
            htmlFor="dvp-treasury-address"
            required
            error={fieldErrors.feeTreasuryAddress}
          >
            <Input
              id="dvp-treasury-address"
              value={feeTreasuryAddress}
              onChange={(e) => setFeeTreasuryAddress(e.target.value)}
              placeholder="0x..."
              className="font-mono text-xs"
              aria-invalid={!!fieldErrors.feeTreasuryAddress}
            />
          </FormField>

          <FormField
            label="Cold wallet / multisig owner (optional)"
            htmlFor="dvp-owner-address"
            error={fieldErrors.ownerAddress}
            hint="Omit to keep administrative ownership on the backend signer."
          >
            <Input
              id="dvp-owner-address"
              value={ownerAddress}
              onChange={(e) => setOwnerAddress(e.target.value)}
              placeholder="0x... (optional)"
              className="font-mono text-xs"
              aria-invalid={!!fieldErrors.ownerAddress}
            />
          </FormField>
        </div>

        {isForbidden ? (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>Initialisation forbidden (HTTP 403)</AlertTitle>
            <AlertDescription>
              This route requires a MANAGER or ADMIN account and{" "}
              <code>TREX_INIT_ENABLED=true</code> on the backend server.
            </AlertDescription>
          </Alert>
        ) : null}

        <ResultPanel
          data={mutation.isSuccess ? (mutation.data ?? null) : undefined}
          error={mutation.error}
          endpoint="POST /trex/init/dvp-escrow"
          status="Request accepted (HTTP 202). Escrow deployment, EURC/USDC allow-listing and token authorization continue in the background."
        />
      </PanelBody>

      <ConfirmDialog
        open={!!pendingPayload}
        onOpenChange={(open) => !open && setPendingPayload(null)}
        title={`Run step ${index}: Deploy DvP escrow?`}
        description={
          pendingPayload ? (
            <div className="space-y-2 text-xs">
              <p>
                Confirm the contract and treasury addresses for the target
                network before submitting:
              </p>
              <ul className="space-y-1 font-mono break-all">
                <li>EURC: {pendingPayload.eurcAddress}</li>
                <li>USDC: {pendingPayload.usdcAddress}</li>
                <li>Treasury: {pendingPayload.feeTreasuryAddress}</li>
                {pendingPayload.ownerAddress ? (
                  <li>Owner transfer: {pendingPayload.ownerAddress}</li>
                ) : null}
              </ul>
            </div>
          ) : null
        }
        confirmLabel="Deploy DvP escrow"
        pending={mutation.isPending}
        onConfirm={() => {
          if (!pendingPayload) return;
          mutation.mutate(pendingPayload, {
            onSettled: () => setPendingPayload(null),
          });
        }}
      />
    </Panel>
  );
}

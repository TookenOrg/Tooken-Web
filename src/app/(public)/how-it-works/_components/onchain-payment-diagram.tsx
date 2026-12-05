"use client";

import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Coins,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { useDiagramMotion } from "./use-diagram-motion";

type PaymentRailId = "gasless" | "direct";
type OutcomeId = "settled" | "refunded" | "reclaimed";

interface WalkthroughStep {
  code: string;
  title: string;
  shortLabel: string;
  apiOrContractCall: string;
  orderState: string;
  escrowState: string;
  explanation: string;
}

const RAIL_SPECS: Record<
  PaymentRailId,
  {
    label: string;
    badge: string;
    gasNote: string;
    wireLabel: string;
    callSignature: string;
    stepDetail: string;
  }
> = {
  gasless: {
    label: "Gasless EIP-3009 relay",
    badge: "0 ETH gas for investor",
    gasNote: "Investor signs off-chain; Tooken relayer pays Base L2 gas",
    wireLabel: "Sign ReceiveWithAuthorization → POST /submit-authorization",
    callSignature:
      "escrow.depositWithAuthorization(quote, quoteSig, validAfter, validBefore, orderKey, authSig)",
    stepDetail:
      "Alice signs an EIP-712 ReceiveWithAuthorization message in her wallet (to = escrow, value = 1,275,000,000, nonce = orderKey) without spending ETH. Tooken verifies the signature via POST /orders/ORD-2026-0142/submit-authorization and relays depositWithAuthorization on Base.",
  },
  direct: {
    label: "Direct ERC-20 wallet deposit",
    badge: "Self-broadcast on Base",
    gasNote: "Investor broadcasts approve + deposit directly from wallet",
    wireLabel: "EURC.approve(escrow, 1,275e6) → escrow.deposit(quote, sig)",
    callSignature:
      "EURC.approve(escrow, 1_275_000_000) → escrow.deposit(quote, quoteSig)",
    stepDetail:
      "Alice approves 1,275.00 EURC on the stablecoin contract and broadcasts escrow.deposit(quote, quoteSig) directly from 0x71C…9A4. Tooken's blockchain watcher observes the Deposited(orderKey, …) event and reconciles the order automatically.",
  },
};

const OUTCOME_SPECS: Record<
  OutcomeId,
  {
    label: string;
    shortBadge: string;
    accentColor: string;
    escrowFinalStatus: string;
    orderFinalStatus: string;
    summary: string;
    callSignature: string;
    stepTitle: string;
    stepDetail: string;
    investorNet: string;
    issuerNet: string;
    treasuryNet: string;
  }
> = {
  settled: {
    label: "Atomic DvP settle",
    shortBadge: "ATOMIC DVP SETTLED",
    accentColor: "#10b981",
    escrowFinalStatus: "SETTLED (2)",
    orderFinalStatus: "DELIVERED",
    summary:
      "One atomic transaction mints 100 TKN-VILLA to Alice, sends 1,250.00 EURC to the property compartment, and routes 25.00 EURC to Tooken treasury.",
    callSignature:
      "escrow.settle(orderKey) → Token.mint(100) + EURC.transfer(payout, 1250e6) + EURC.transfer(treasury, 25e6)",
    stepTitle: "Atomic 3-leg Delivery-versus-Payment settlement",
    stepDetail:
      "Tooken's operator calls escrow.settle(orderKey). Because TookenDvPEscrow holds the ERC-3643 TokenAgent role, it mints 100 TKN-VILLA directly to 0x71C…9A4 (enforcing IdentityRegistry Topic 7 and ModularCompliance caps live), transfers 1,250.00 EURC to the issuer payoutWallet, and transfers 25.00 EURC to feeTreasury. Any failure reverts all three legs.",
    investorNet: "+100 TKN-VILLA shares",
    issuerNet: "+1,250.00 EURC (100% gross)",
    treasuryNet: "+25.00 EURC (2% entry fee)",
  },
  refunded: {
    label: "Compliance fail → Refund",
    shortBadge: "FULL DEPOSIT REFUNDED",
    accentColor: "#f59e0b",
    escrowFinalStatus: "REFUNDED (3)",
    orderFinalStatus: "REFUNDED",
    summary:
      "If compliance rejects the mint or the offering closes before settlement, escrow.refund(orderKey) returns the full 1,275.00 EURC (gross + fee) to Alice.",
    callSignature:
      "escrow.refund(orderKey) → EURC.transfer(0x71C…9A4, 1_275_000_000)",
    stepTitle: "Operator-triggered full refund (gross + entry fee)",
    stepDetail:
      "Suppose Alice's KYC claim expires or the offering cap fills before settle runs: Token.mint would revert, leaving funds safely in DEPOSITED state. The operator (or contract owner) calls escrow.refund(orderKey), returning the entire 1,275.00 EURC — including the 25.00 EURC entry fee — back to 0x71C…9A4.",
    investorNet: "+1,275.00 EURC returned",
    issuerNet: "0.00 EURC",
    treasuryNet: "0.00 EURC",
  },
  reclaimed: {
    label: "72h investor escape hatch",
    shortBadge: "72H EMERGENCY RECLAIMED",
    accentColor: "#0ea5e9",
    escrowFinalStatus: "REFUNDED (3)",
    orderFinalStatus: "REFUNDED",
    summary:
      "Unilateral trustless guarantee: after 72 hours unsettled, Alice can call emergencyReclaim(orderKey) herself — even if the operator is offline or the contract is paused.",
    callSignature:
      "escrow.emergencyReclaim(orderKey) // require(now >= depositedAt + 72 hours)",
    stepTitle: "Trustless 72-hour investor self-recovery",
    stepDetail:
      "Investors never rely on blind trust in Tooken's backend liveness. If a deposit remains in DEPOSITED state for 72 hours, Alice can call escrow.emergencyReclaim(orderKey) directly from her wallet (callable even while paused) to recover all 1,275.00 EURC unconditionally.",
    investorNet: "+1,275.00 EURC self-reclaimed",
    issuerNet: "0.00 EURC",
    treasuryNet: "0.00 EURC",
  },
};

function buildWalkthroughSteps(
  rail: PaymentRailId,
  outcome: OutcomeId,
): WalkthroughStep[] {
  const railSpec = RAIL_SPECS[rail];
  const outcomeSpec = OUTCOME_SPECS[outcome];

  return [
    {
      code: "01",
      shortLabel: "Wallet & KYC",
      title: "Link external wallet & verify OnchainID Claim Topic 7",
      apiOrContractCall:
        "POST /users/me/wallet/challenge → POST /users/me/wallet → IdentityRegistry.isVerified(0x71C…9A4)",
      orderState: "PRE-CHECK READY",
      escrowState: "NONE (0)",
      explanation:
        "Alice links her self-custody wallet (0x71C…9A4) by signing a challenge. Tooken checks that custody is EXTERNAL and that her wallet resolves to an OnchainID holding a valid Claim Topic 7 in Shared IdentityRegistryStorage (CanPayOnchain = true).",
    },
    {
      code: "02",
      shortLabel: "Signed quote",
      title: "Reserve 100 shares & obtain operator EIP-712 OrderQuote",
      apiOrContractCall:
        "POST /assets/real-estate/issuance/orders → GET /issuance/orders/ORD-2026-0142/payment-quote",
      orderState: "AWAITING_PAYMENT (15m lock)",
      escrowState: "NONE (0)",
      explanation:
        'Ordering 100 shares of Villa Bellecour at €12.50 (+2% entry fee) locks inventory for 15 minutes and computes grossAmount = 1,250.00 EURC, feeAmount = 25.00 EURC, amountDue = 1,275.00 EURC (1,275,000,000 base units). The backend signs an EIP-712 OrderQuote bound to orderKey = keccak256("ORD-2026-0142").',
    },
    {
      code: "03",
      shortLabel: "Escrow lock",
      title: `Lock 1,275.00 EURC in TookenDvPEscrow (${railSpec.label})`,
      apiOrContractCall: railSpec.callSignature,
      orderState: "PAYMENT_CONFIRMED",
      escrowState: "DEPOSITED (1)",
      explanation: railSpec.stepDetail,
    },
    {
      code: "04",
      shortLabel:
        outcome === "settled"
          ? "Atomic settle"
          : outcome === "refunded"
            ? "Full refund"
            : "72h reclaim",
      title: outcomeSpec.stepTitle,
      apiOrContractCall: outcomeSpec.callSignature,
      orderState:
        outcome === "settled"
          ? "DELIVERING → DELIVERED"
          : outcomeSpec.orderFinalStatus,
      escrowState: outcomeSpec.escrowFinalStatus,
      explanation: outcomeSpec.stepDetail,
    },
    {
      code: "05",
      shortLabel: "Audit receipt",
      title: "Verify mined EVM logs & close immutable audit trail",
      apiOrContractCall:
        outcome === "settled"
          ? "Logs: Deposited(orderKey) + Transfer(0x0, 0x71C…9A4, 100) + Settled(orderKey)"
          : outcome === "refunded"
            ? "Logs: Deposited(orderKey) + Refunded(orderKey, 0x71C…9A4, 1_275_000_000)"
            : "Logs: Deposited(orderKey) + EmergencyReclaimed(orderKey, 0x71C…9A4, 1_275_000_000)",
      orderState: outcomeSpec.orderFinalStatus,
      escrowState: outcomeSpec.escrowFinalStatus,
      explanation:
        outcome === "settled"
          ? "Tooken's delivery worker and event watcher verify the mined Settled receipt and ERC-3643 Transfer event from 0x0 before marking ORD-2026-0142 as DELIVERED with verifiable BaseScan transaction hashes."
          : "Tooken's event watcher observes the on-chain refund event, releases the reserved shares back to the offering pool, and records the refund transaction hash on ORD-2026-0142.",
    },
  ];
}

export function OnchainPaymentDiagram() {
  const { reducedMotion } = useDiagramMotion();
  const [rail, setRail] = useState<PaymentRailId>("gasless");
  const [outcome, setOutcome] = useState<OutcomeId>("settled");
  const [activeStepIndex, setActiveStepIndex] = useState<number>(3);
  const [userAnimate, setUserAnimate] = useState<boolean | null>(null);

  const animating = userAnimate ?? !reducedMotion;
  const railSpec = RAIL_SPECS[rail];
  const outcomeSpec = OUTCOME_SPECS[outcome];
  const steps = buildWalkthroughSteps(rail, outcome);
  const activeStep = steps[activeStepIndex] ?? steps[0];

  const isSettled = outcome === "settled";
  const settleStroke = isSettled ? "#10b981" : "#d6d3d1";
  const refundStroke = !isSettled ? outcomeSpec.accentColor : "#e7e5e4";

  return (
    <figure
      aria-label="On-chain DvP payment architecture and worked example"
      className={cn(
        "border border-border bg-white p-5 sm:p-8",
        !animating && "motion-paused",
        userAnimate === true && "motion-opt-in",
      )}
    >
      {/* Top interactive controls: deposit rail + settlement outcome + motion toggle */}
      <div className="flex flex-col gap-4 border-b border-border pb-5 xl:flex-row xl:items-end xl:justify-between">
        <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end">
          <fieldset
            aria-label="On-chain payment deposit rail"
            className="space-y-1.5"
          >
            <legend className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              1. Deposit rail (Investor → Escrow)
            </legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(RAIL_SPECS) as PaymentRailId[]).map((id) => {
                const selected = rail === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setRail(id);
                      setActiveStepIndex(2);
                    }}
                    className={cn(
                      "inline-flex items-center gap-2 border px-3 py-2 text-xs font-medium transition-colors",
                      selected
                        ? "border-ink bg-ink text-white"
                        : "border-border bg-background text-muted-foreground hover:border-ink/40 hover:text-ink",
                    )}
                  >
                    <Sparkles
                      className={cn(
                        "size-3.5",
                        selected ? "text-brand-light" : "text-amber-700",
                      )}
                      aria-hidden
                    />
                    {RAIL_SPECS[id].label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <fieldset
            aria-label="DvP escrow settlement outcome"
            className="space-y-1.5"
          >
            <legend className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              2. Escrow resolution (Escrow → Final state)
            </legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(OUTCOME_SPECS) as OutcomeId[]).map((id) => {
                const selected = outcome === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setOutcome(id);
                      setActiveStepIndex(3);
                    }}
                    className={cn(
                      "inline-flex items-center gap-2 border px-3 py-2 text-xs font-medium transition-colors",
                      selected
                        ? "border-ink bg-ink text-white"
                        : "border-border bg-background text-muted-foreground hover:border-ink/40 hover:text-ink",
                    )}
                  >
                    {id === "settled" ? (
                      <CheckCircle2
                        className={cn(
                          "size-3.5",
                          selected ? "text-emerald-400" : "text-emerald-600",
                        )}
                        aria-hidden
                      />
                    ) : id === "refunded" ? (
                      <RotateCcw
                        className={cn(
                          "size-3.5",
                          selected ? "text-amber-300" : "text-amber-600",
                        )}
                        aria-hidden
                      />
                    ) : (
                      <Clock
                        className={cn(
                          "size-3.5",
                          selected ? "text-sky-300" : "text-sky-600",
                        )}
                        aria-hidden
                      />
                    )}
                    {OUTCOME_SPECS[id].label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </div>

        <button
          type="button"
          onClick={() => setUserAnimate(!animating)}
          className="inline-flex items-center gap-2 self-start border border-border bg-background px-3 py-1.5 font-mono text-[11px] text-ink hover:bg-muted xl:self-auto"
        >
          {animating ? (
            <>
              <Pause className="size-3" aria-hidden /> Pause flow
            </>
          ) : (
            <>
              <Play className="size-3" aria-hidden /> Animate flow
            </>
          )}
        </button>
      </div>

      {/* Concrete Worked Example Ledger Card */}
      <div className="mt-5 border border-border bg-background p-4 sm:p-5">
        <div className="flex flex-col gap-2 border-b border-border pb-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bg-ink px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-brand-light">
              Worked Example
            </span>
            <span className="text-sm font-semibold text-ink">
              Villa Bellecour (TKN-VILLA) · Order{" "}
              <code className="font-mono text-xs">ORD-2026-0142</code>
            </span>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">
            Payment token: EURC on Base (6 decimals) · Entry fee added on top
          </span>
        </div>

        <div className="mt-3.5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="border border-border bg-white p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Order subscription
            </p>
            <p className="mt-1 font-mono text-base font-semibold tabular-nums text-ink">
              100 TKN-VILLA
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              100 shares × €12.50 unit price
            </p>
          </div>

          <div className="border border-border bg-white p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Gross share price (Issuer)
            </p>
            <p className="mt-1 font-mono text-base font-semibold tabular-nums text-ink">
              1,250.00 EURC
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              1,250,000,000 units → payoutWallet
            </p>
          </div>

          <div className="border border-border bg-white p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Platform entry fee (+2.00%)
            </p>
            <p className="mt-1 font-mono text-base font-semibold tabular-nums text-amber-800">
              +25.00 EURC
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              25,000,000 units → feeTreasury
            </p>
          </div>

          <div className="border border-ink bg-ink p-3 text-white">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-brand-light">
              Total locked in DvP Escrow
            </p>
            <p className="mt-1 font-mono text-base font-semibold tabular-nums text-white">
              1,275.00 EURC
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-white/75">
              1,275,000,000 units (gross + fee)
            </p>
          </div>
        </div>
      </div>

      {/* Animated SVG Smart-Contract DvP Schematic */}
      <div className="mt-6 overflow-x-auto border border-border bg-[#faf9f6] p-3 sm:p-5">
        <div className="min-w-[780px]">
          <svg
            viewBox="0 0 980 410"
            role="img"
            aria-label={`TookenDvPEscrow flow: ${railSpec.label}, outcome ${outcomeSpec.shortBadge}`}
            className="h-auto w-full"
          >
            {/* Top status header strip inside canvas */}
            <rect
              x="16"
              y="12"
              width="948"
              height="34"
              rx="2"
              fill="#ffffff"
              stroke="#e5e5e5"
            />
            <text
              x="30"
              y="33"
              className="fill-muted-foreground font-mono text-[10px]"
            >
              ORDERKEY = keccak256(&quot;ORD-2026-0142&quot;) = 0x8f4c…31b9 ·{" "}
              {railSpec.badge.toUpperCase()}
            </text>
            <rect
              x="742"
              y="18"
              width="214"
              height="22"
              rx="2"
              fill={outcomeSpec.accentColor}
            />
            <text
              x="849"
              y="33"
              textAnchor="middle"
              className="fill-white font-mono text-[10px] font-semibold"
            >
              {outcomeSpec.shortBadge}
            </text>

            {/* NODE 1 (Left): Verified Investor Wallet */}
            <rect
              x="20"
              y="128"
              width="216"
              height="164"
              rx="3"
              fill="#ffffff"
              stroke="#2d2b3d"
              strokeWidth="1.5"
            />
            <rect
              x="20"
              y="128"
              width="216"
              height="28"
              rx="2"
              fill="#2d2b3d"
            />
            <text
              x="34"
              y="146"
              className="fill-white font-mono text-[10px] font-semibold"
            >
              INVESTOR WALLET · 0x71C…9A4
            </text>
            <text x="34" y="176" className="fill-ink text-[11px] font-semibold">
              Alice (External Self-Custody)
            </text>
            <text
              x="34"
              y="196"
              className="fill-emerald-700 font-mono text-[10px]"
            >
              OnchainID Topic 7 = OK
            </text>
            <text
              x="34"
              y="214"
              className="fill-muted-foreground font-mono text-[9.5px]"
            >
              CanPayOnchain: true (Base)
            </text>
            <line
              x1="34"
              y1="228"
              x2="222"
              y2="228"
              stroke="#e5e5e5"
              strokeWidth="1"
            />
            <text
              x="34"
              y="248"
              className="fill-muted-foreground font-mono text-[9.5px]"
            >
              Out: -1,275.00 EURC
            </text>
            <text
              x="34"
              y="268"
              fill={isSettled ? "#047857" : outcomeSpec.accentColor}
              className="font-mono text-[10.5px] font-semibold"
            >
              Result: {outcomeSpec.investorNet}
            </text>

            {/* NODE 2 (Top Center): Tooken Backend & Operator Relayer */}
            <rect
              x="326"
              y="62"
              width="284"
              height="82"
              rx="3"
              fill="#ffffff"
              stroke="#d6d3d1"
              strokeWidth="1.25"
            />
            <text
              x="342"
              y="83"
              className="fill-amber-700 font-mono text-[9.5px] font-semibold"
            >
              TOOKEN GO API · OPERATOR &amp; RELAYER
            </text>
            <text x="342" y="102" className="fill-ink text-[11px] font-medium">
              Signs EIP-712 OrderQuote (15m deadline)
            </text>
            <text
              x="342"
              y="120"
              className="fill-muted-foreground font-mono text-[9.5px]"
            >
              {rail === "gasless"
                ? "Relays depositWithAuthorization + calls settle()"
                : "Watches Deposited log + calls settle(orderKey)"}
            </text>

            {/* Deposit flow lines: Investor -> Relayer/Escrow */}
            {rail === "gasless" ? (
              <>
                <path
                  d="M 136 128 L 136 96 L 320 96"
                  fill="none"
                  stroke="#f59e0b"
                  strokeWidth="2.5"
                  className="animate-dash-flow"
                />
                <polygon points="318,91 326,96 318,101" fill="#f59e0b" />
                <rect
                  x="146"
                  y="70"
                  width="164"
                  height="20"
                  rx="2"
                  fill="#fffbeb"
                  stroke="#fde68a"
                />
                <text
                  x="228"
                  y="83"
                  textAnchor="middle"
                  className="fill-amber-900 font-mono text-[8.5px]"
                >
                  EIP-3009 off-chain sig (0 gas)
                </text>

                <line
                  x1="468"
                  y1="144"
                  x2="468"
                  y2="180"
                  stroke="#f59e0b"
                  strokeWidth="2.5"
                  className="animate-dash-flow"
                />
                <polygon points="463,178 468,186 473,178" fill="#f59e0b" />
              </>
            ) : (
              <line
                x1="468"
                y1="144"
                x2="468"
                y2="180"
                stroke="#78716c"
                strokeWidth="1.75"
                strokeDasharray="4 4"
              />
            )}

            {/* Main EURC pull line from Investor into Escrow */}
            <line
              x1="236"
              y1="214"
              x2="320"
              y2="214"
              stroke="#f59e0b"
              strokeWidth="3"
              className="animate-dash-flow"
            />
            <polygon points="318,208 328,214 318,220" fill="#f59e0b" />
            <rect
              x="241"
              y="186"
              width="76"
              height="20"
              rx="2"
              fill="#2d2b3d"
            />
            <text
              x="279"
              y="199"
              textAnchor="middle"
              className="fill-white font-mono text-[8.5px]"
            >
              1,275 EURC
            </text>

            {/* NODE 3 (Center Vault): TookenDvPEscrow */}
            <rect
              x="328"
              y="186"
              width="280"
              height="152"
              rx="3"
              fill="#2d2b3d"
              stroke="#f59e0b"
              strokeWidth="1.75"
            />
            <text
              x="346"
              y="209"
              className="fill-brand-light font-mono text-[10px] font-semibold"
            >
              TOOKENDVPESCROW · DVP_ESCROW
            </text>
            <text
              x="346"
              y="229"
              className="fill-white text-[12px] font-semibold"
            >
              Vault custody: 1,275.00 EURC locked
            </text>
            <text
              x="346"
              y="249"
              className="fill-white/80 font-mono text-[9.5px]"
            >
              sharesAmount: 100 · gross: 1,250 · fee: 25
            </text>
            <text
              x="346"
              y="267"
              className="fill-white/75 font-mono text-[9.5px]"
            >
              Role: TokenAgent on TKN-VILLA
            </text>
            <rect
              x="346"
              y="281"
              width="244"
              height="22"
              rx="2"
              fill="rgba(255,255,255,0.09)"
            />
            <text
              x="356"
              y="296"
              className="fill-amber-300 font-mono text-[9.5px]"
            >
              Status: DEPOSITED → {outcomeSpec.escrowFinalStatus}
            </text>
            <text
              x="346"
              y="322"
              className="fill-white/65 font-mono text-[9px]"
            >
              Safety net: emergencyReclaim() after 72h
            </text>

            {/* 3 Atomic Settlement Legs (Escrow -> Right Nodes) */}
            {/* Leg A: ERC-3643 Share Mint */}
            <path
              d="M 608 220 L 664 220 L 664 106 L 706 106"
              fill="none"
              stroke={settleStroke}
              strokeWidth={isSettled ? "2.75" : "1.5"}
              className={isSettled ? "animate-dash-flow" : undefined}
              strokeDasharray={isSettled ? undefined : "4 4"}
            />
            <polygon points="704,101 714,106 704,111" fill={settleStroke} />

            {/* Leg B: Gross EURC -> Compartment payoutWallet */}
            <line
              x1="608"
              y1="242"
              x2="706"
              y2="242"
              stroke={settleStroke}
              strokeWidth={isSettled ? "2.75" : "1.5"}
              className={isSettled ? "animate-dash-flow" : undefined}
              strokeDasharray={isSettled ? undefined : "4 4"}
            />
            <polygon points="704,237 714,242 704,247" fill={settleStroke} />

            {/* Leg C: Fee EURC -> Tooken feeTreasury */}
            <path
              d="M 608 266 L 664 266 L 664 352 L 706 352"
              fill="none"
              stroke={settleStroke}
              strokeWidth={isSettled ? "2.75" : "1.5"}
              className={isSettled ? "animate-dash-flow" : undefined}
              strokeDasharray={isSettled ? undefined : "4 4"}
            />
            <polygon points="704,347 714,352 704,357" fill={settleStroke} />

            {/* NODE 4A (Top Right): ERC-3643 Property Token */}
            <rect
              x="714"
              y="62"
              width="246"
              height="92"
              rx="3"
              fill="#ffffff"
              stroke={isSettled ? "#10b981" : "#d6d3d1"}
              strokeWidth="1.5"
            />
            <text
              x="728"
              y="82"
              className="fill-emerald-800 font-mono text-[9.5px] font-semibold"
            >
              1. ERC-3643 TOKEN · TKN-VILLA
            </text>
            <text
              x="728"
              y="101"
              className="fill-ink text-[11px] font-semibold"
            >
              {isSettled
                ? "mint(0x71C…9A4, 100 shares)"
                : "No shares minted (0)"}
            </text>
            <text
              x="728"
              y="119"
              className="fill-muted-foreground font-mono text-[9px]"
            >
              Checks IdentityRegistry + Compliance
            </text>
            <text
              x="728"
              y="137"
              className="fill-emerald-700 font-mono text-[9.5px] font-medium"
            >
              {isSettled ? "→ +100 TKN-VILLA to Alice" : "→ Unchanged"}
            </text>

            {/* NODE 4B (Middle Right): Issuer Compartment Payout Wallet */}
            <rect
              x="714"
              y="198"
              width="246"
              height="88"
              rx="3"
              fill="#ffffff"
              stroke={isSettled ? "#10b981" : "#d6d3d1"}
              strokeWidth="1.5"
            />
            <text
              x="728"
              y="218"
              className="fill-ink font-mono text-[9.5px] font-semibold"
            >
              2. COMPARTMENT PAYOUT WALLET
            </text>
            <text
              x="728"
              y="238"
              className="fill-ink text-[11px] font-semibold"
            >
              {outcomeSpec.issuerNet}
            </text>
            <text
              x="728"
              y="256"
              className="fill-muted-foreground font-mono text-[9px]"
            >
              EURC.transfer(payoutWallet, 1250e6)
            </text>
            <text
              x="728"
              y="272"
              className="fill-muted-foreground font-mono text-[9px]"
            >
              100% of gross share principal
            </text>

            {/* NODE 4C (Bottom Right): Tooken Fee Treasury */}
            <rect
              x="714"
              y="308"
              width="246"
              height="84"
              rx="3"
              fill="#ffffff"
              stroke={isSettled ? "#10b981" : "#d6d3d1"}
              strokeWidth="1.5"
            />
            <text
              x="728"
              y="328"
              className="fill-amber-800 font-mono text-[9.5px] font-semibold"
            >
              3. TOOKEN FEE TREASURY
            </text>
            <text
              x="728"
              y="348"
              className="fill-ink text-[11px] font-semibold"
            >
              {outcomeSpec.treasuryNet}
            </text>
            <text
              x="728"
              y="366"
              className="fill-muted-foreground font-mono text-[9px]"
            >
              EURC.transfer(feeTreasury, 25e6)
            </text>

            {/* Return / Refund Arc (Bottom: Escrow -> Investor Wallet) */}
            <path
              d="M 468 338 L 468 376 L 128 376 L 128 298"
              fill="none"
              stroke={refundStroke}
              strokeWidth={!isSettled ? "3" : "1.25"}
              className={!isSettled ? "animate-dash-flow-reverse" : undefined}
              strokeDasharray={!isSettled ? undefined : "4 4"}
            />
            <polygon points="123,302 128,292 133,302" fill={refundStroke} />
            <rect
              x="178"
              y="363"
              width="256"
              height="22"
              rx="2"
              fill={!isSettled ? outcomeSpec.accentColor : "#f5f5f4"}
            />
            <text
              x="306"
              y="378"
              textAnchor="middle"
              className={cn(
                "font-mono text-[9px] font-medium",
                !isSettled ? "fill-white" : "fill-muted-foreground",
              )}
            >
              {outcome === "refunded"
                ? "refund(orderKey) → +1,275.00 EURC to Alice"
                : outcome === "reclaimed"
                  ? "emergencyReclaim(orderKey) → +1,275.00 EURC"
                  : "Fallback path: refund() / 72h emergencyReclaim()"}
            </text>
          </svg>
        </div>
      </div>

      {/* Outcome summary strip */}
      <div className="mt-4 flex flex-col gap-2 border border-border bg-background px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5 text-xs sm:items-center sm:text-sm">
          <ShieldCheck
            className="mt-0.5 size-4 shrink-0 text-emerald-700 sm:mt-0"
            aria-hidden
          />
          <p className="text-ink">
            <strong className="font-medium">Atomicity guarantee:</strong>{" "}
            <span className="text-muted-foreground">{outcomeSpec.summary}</span>
          </p>
        </div>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {railSpec.gasNote}
        </span>
      </div>

      {/* Interactive 5-Step Protocol Walkthrough */}
      <div className="mt-6">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
            Step-by-step protocol execution (click any step to inspect)
          </p>
          <span className="font-mono text-[11px] text-amber-700">
            Step {activeStep.code} / 05
          </span>
        </div>

        <div
          role="tablist"
          aria-label="On-chain DvP payment steps"
          className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-5"
        >
          {steps.map((step, index) => {
            const isSelected = index === activeStepIndex;
            return (
              <button
                key={step.code}
                type="button"
                role="tab"
                id={`dvp-step-tab-${step.code}`}
                aria-selected={isSelected}
                aria-controls={`dvp-step-panel-${step.code}`}
                onClick={() => setActiveStepIndex(index)}
                className={cn(
                  "flex items-center justify-between gap-2 border px-3 py-2.5 text-left transition-colors sm:flex-col sm:items-start sm:justify-start",
                  isSelected
                    ? "border-ink bg-ink text-white"
                    : "border-border bg-background text-ink hover:border-ink/40",
                )}
              >
                <span
                  className={cn(
                    "font-mono text-[10px]",
                    isSelected ? "text-brand-light" : "text-amber-700",
                  )}
                >
                  STEP {step.code}
                </span>
                <span className="text-xs font-medium">{step.shortLabel}</span>
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`dvp-step-panel-${activeStep.code}`}
          aria-labelledby={`dvp-step-tab-${activeStep.code}`}
          className="mt-3 border border-border bg-white p-4 sm:p-5"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-amber-700">
                  STEP {activeStep.code}
                </span>
                <h3 className="text-base font-medium text-ink">
                  {activeStep.title}
                </h3>
              </div>
              <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
                {activeStep.explanation}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap gap-2">
              <div className="border border-border bg-background px-2.5 py-1.5">
                <span className="block font-mono text-[9px] uppercase tracking-wider text-muted-foreground">
                  Off-chain order
                </span>
                <span className="font-mono text-xs font-medium text-ink">
                  {activeStep.orderState}
                </span>
              </div>
              <div className="border border-ink bg-ink px-2.5 py-1.5 text-white">
                <span className="block font-mono text-[9px] uppercase tracking-wider text-brand-light">
                  Escrow status
                </span>
                <span className="font-mono text-xs font-medium text-white">
                  {activeStep.escrowState}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
            <code className="block overflow-x-auto bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-ink">
              {activeStep.apiOrContractCall}
            </code>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={activeStepIndex === 0}
                onClick={() => setActiveStepIndex((i) => Math.max(0, i - 1))}
                className="border border-border bg-background px-2.5 py-1 font-mono text-[11px] text-ink transition-colors hover:bg-muted disabled:opacity-40"
              >
                ← Prev
              </button>
              <button
                type="button"
                disabled={activeStepIndex === steps.length - 1}
                onClick={() =>
                  setActiveStepIndex((i) => Math.min(steps.length - 1, i + 1))
                }
                className="inline-flex items-center gap-1 border border-ink bg-ink px-2.5 py-1 font-mono text-[11px] text-white transition-colors hover:bg-ink/90 disabled:opacity-40"
              >
                Next <ArrowRight className="size-3" aria-hidden />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom quick-reference cards for mobile & non-technical readers */}
      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <div className="flex items-start gap-2.5 border border-border bg-background p-3.5">
          <Wallet
            className="mt-0.5 size-4 shrink-0 text-amber-700"
            aria-hidden
          />
          <div className="text-xs leading-relaxed">
            <p className="font-medium text-ink">Zero gas friction (EIP-3009)</p>
            <p className="mt-0.5 text-muted-foreground">
              EURC and USDC support signed{" "}
              <code className="font-mono text-[11px]">
                receiveWithAuthorization
              </code>
              , letting investors pay without holding ETH.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 border border-border bg-background p-3.5">
          <Coins
            className="mt-0.5 size-4 shrink-0 text-emerald-700"
            aria-hidden
          />
          <div className="text-xs leading-relaxed">
            <p className="font-medium text-ink">No counterparty risk (DvP)</p>
            <p className="mt-0.5 text-muted-foreground">
              Shares are minted and EURC/USDC split in the exact same
              transaction — neither side can move without the other.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 border border-border bg-background p-3.5">
          <Clock className="mt-0.5 size-4 shrink-0 text-sky-700" aria-hidden />
          <div className="text-xs leading-relaxed">
            <p className="font-medium text-ink">72-hour unilateral reclaim</p>
            <p className="mt-0.5 text-muted-foreground">
              If an order stays unsettled for 72 hours, the payer can call{" "}
              <code className="font-mono text-[11px]">emergencyReclaim</code>{" "}
              directly, even while paused.
            </p>
          </div>
        </div>
      </div>
    </figure>
  );
}

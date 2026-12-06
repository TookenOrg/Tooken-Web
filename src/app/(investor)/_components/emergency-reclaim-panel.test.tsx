import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { IssuanceOrder } from "@/lib/api/types";
import { rememberEscrowAddress } from "@/lib/web3/dvp";
import { EmergencyReclaimPanel } from "./emergency-reclaim-panel";

const PAYER = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
const ESCROW = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const RECLAIM_TX = `0x${"ee".repeat(32)}` as const;

const clock = vi.hoisted(() => ({
  now: Date.parse("2026-12-08T12:00:00Z"),
}));

const state = vi.hoisted(() => ({
  connectedAddress: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F" as
    | `0x${string}`
    | undefined,
  chainId: 84532,
  depositedAt: Math.floor(Date.parse("2026-12-04T10:00:00Z") / 1000),
  depositStatus: 1,
  reclaimMock: vi.fn<(...args: unknown[]) => Promise<`0x${string}`>>(
    async () => `0x${"ee".repeat(32)}`,
  ),
  ensureChain: vi.fn(async () => {}),
}));

vi.mock("./use-now", () => ({ useNow: () => clock.now }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/web3/browser-wallet", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/web3/browser-wallet")>();
  return {
    ...actual,
    useBrowserWallet: () => ({
      address: state.connectedAddress,
      chainId: state.chainId,
      connectorName: "MetaMask",
      isConnected: Boolean(state.connectedAddress),
      isConnecting: false,
      connectors: [{ uid: "mm", name: "MetaMask" }],
      connectConnector: vi.fn(),
      disconnectWallet: vi.fn(),
      ensureChain: state.ensureChain,
      signPersonalChallenge: vi.fn(),
      signEip3009Authorization: vi.fn(),
    }),
    readEscrowDeposit: vi.fn(async () => ({
      payer: PAYER,
      securityToken: "0xCafac3dD18aC6c6e92c921884f9E4176737C052c",
      paymentToken: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
      payoutWallet: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      sharesAmount: 10000000000000000000n,
      grossAmount: 1000000000n,
      feeAmount: 20000000n,
      depositedAt: state.depositedAt,
      status: state.depositStatus,
      unlockDelaySeconds: 72 * 3600,
    })),
    executeEmergencyReclaimAndWait: (...args: unknown[]) =>
      state.reclaimMock(...args),
  };
});

function makeStuckOnchainOrder(): IssuanceOrder {
  return {
    userId: 42,
    orderRef: "ORD-STUCK-72H",
    tokenQuantity: 10,
    realEstateId: 1,
    statusCode: "DELIVERY_FAILED",
    paymentProvider: "ONCHAIN",
    paymentTxHash: `0x${"11".repeat(32)}`,
    unitPrice: "100.00",
    currencyCode: "EUR",
    grossAmount: "1000.00",
    amountDue: "1020.00",
    feeAmount: "20.00",
    fees: [],
    reservationExpiresAt: "2026-12-04T10:15:00Z",
    createdAt: "2026-12-04T10:00:00Z",
    updatedAt: "2026-12-04T10:05:00Z",
  };
}

beforeEach(() => {
  window.localStorage.clear();
  rememberEscrowAddress(ESCROW);
  clock.now = Date.parse("2026-12-08T12:00:00Z"); // > 72h after Dec 4
  state.connectedAddress = PAYER;
  state.chainId = 84532;
  state.depositedAt = Math.floor(Date.parse("2026-12-04T10:00:00Z") / 1000);
  state.depositStatus = 1;
  state.reclaimMock.mockClear();
  state.ensureChain.mockClear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("EmergencyReclaimPanel", () => {
  it("switches to the platform chain if wallet is on another network and executes emergencyReclaim after 72h", async () => {
    state.chainId = 1; // Wallet currently on Ethereum Mainnet while platform is on 84532
    const onReclaimed = vi.fn();
    render(
      <TooltipProvider>
        <EmergencyReclaimPanel
          order={makeStuckOnchainOrder()}
          onReclaimed={onReclaimed}
        />
      </TooltipProvider>,
    );

    const button = await screen.findByRole("button", {
      name: /Reclaim my funds directly from the contract \(72h elapsed\)/i,
    });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => expect(state.ensureChain).toHaveBeenCalledWith(84532));
    await waitFor(() => expect(state.reclaimMock).toHaveBeenCalledOnce());
    expect(state.reclaimMock).toHaveBeenCalledWith({
      chainId: 84532,
      escrowAddress: ESCROW,
      account: PAYER,
      orderRef: "ORD-STUCK-72H",
    });
    expect(onReclaimed).toHaveBeenCalledWith(RECLAIM_TX);
  });

  it("hides the reclaim button when fewer than 72 hours have elapsed", async () => {
    clock.now = Date.parse("2026-12-05T10:00:00Z"); // 24h after deposit
    render(
      <TooltipProvider>
        <EmergencyReclaimPanel order={makeStuckOnchainOrder()} />
      </TooltipProvider>,
    );

    expect(
      await screen.findByText(/Direct contract reclaim unlocks in 48 hour/i),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: /Reclaim my funds directly from the contract/i,
      }),
    ).toBeNull();
  });
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api/client";
import type { User, UserWalletStatus } from "@/lib/api/types";
import {
  deriveInvestorWalletState,
  InvestorWalletPanel,
} from "./investor-wallet-panel";

const ADDRESS_1 = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
const IDENTITY_1 = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";

const state = vi.hoisted(() => ({
  wallet: undefined as UserWalletStatus | undefined,
  challengeMutate: vi.fn(),
  linkMutate: vi.fn(),
  refetchWallet: vi.fn(),
  signPersonalChallenge: vi.fn(),
  connectConnector: vi.fn(),
  disconnectWallet: vi.fn(),
  browserAddress: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F" as
    | `0x${string}`
    | undefined,
  isConnected: true,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api/hooks", () => ({
  useMyWallet: () => ({
    data: state.wallet,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: state.refetchWallet,
  }),
  useCreateWalletChallenge: () => ({
    mutateAsync: state.challengeMutate,
    isPending: false,
  }),
  useLinkWallet: () => ({
    mutateAsync: state.linkMutate,
    isPending: false,
  }),
}));

vi.mock("@/lib/web3/browser-wallet", () => ({
  useBrowserWallet: () => ({
    address: state.browserAddress,
    chainId: 84532,
    connectorName: "MetaMask",
    isConnected: state.isConnected,
    isConnecting: false,
    connectors: [{ uid: "mm", name: "MetaMask" }],
    connectConnector: state.connectConnector,
    disconnectWallet: state.disconnectWallet,
    ensureChain: vi.fn(),
    signPersonalChallenge: state.signPersonalChallenge,
    signEip3009Authorization: vi.fn(),
  }),
}));

function makeUser(kycStatus = "verified"): User {
  return {
    id: 42,
    full_name: "Claire Investor",
    email: "claire@invest.lu",
    role: "USER",
    kyc_status: kycStatus as User["kyc_status"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function renderPanel(user = makeUser()) {
  return render(
    <TooltipProvider>
      <InvestorWalletPanel user={user} />
    </TooltipProvider>,
  );
}

beforeEach(() => {
  state.wallet = {
    user_id: 42,
    has_wallet: false,
    is_verified: false,
    can_pay_onchain: false,
  };
  state.browserAddress = ADDRESS_1;
  state.isConnected = true;
  state.challengeMutate.mockReset();
  state.linkMutate.mockReset();
  state.signPersonalChallenge.mockReset();
  state.refetchWallet.mockReset();
});

describe("deriveInvestorWalletState", () => {
  it("covers all four onboarding states accurately", () => {
    expect(
      deriveInvestorWalletState(
        {
          user_id: 42,
          has_wallet: true,
          custody: "custodial",
          wallet_address: ADDRESS_1,
          is_verified: true,
          can_pay_onchain: false,
        },
        makeUser("verified"),
      ),
    ).toMatchObject({ kind: "no_external_wallet", isCustodial: true });

    expect(
      deriveInvestorWalletState(
        {
          user_id: 42,
          has_wallet: true,
          custody: "external",
          wallet_address: ADDRESS_1,
          is_verified: false,
          can_pay_onchain: false,
        },
        makeUser("none"),
      ).kind,
    ).toBe("kyc_required");

    expect(
      deriveInvestorWalletState(
        {
          user_id: 42,
          has_wallet: true,
          custody: "external",
          wallet_address: ADDRESS_1,
          is_verified: false,
          can_pay_onchain: false,
        },
        makeUser("approved"),
      ).kind,
    ).toBe("activation_required");

    expect(
      deriveInvestorWalletState(
        {
          user_id: 42,
          has_wallet: true,
          custody: "external",
          wallet_address: ADDRESS_1,
          identity_address: IDENTITY_1,
          is_verified: true,
          can_pay_onchain: true,
        },
        makeUser("verified"),
      ).kind,
    ).toBe("ready");
  });
});

describe("InvestorWalletPanel", () => {
  it("signs the exact unmodified EIP-191 challenge message and binds the external wallet", async () => {
    const exactChallenge =
      "Tooken Wallet Ownership Verification\nAddress: 0x71C7656EC7ab88b098defB751B7401B5f6d8976F\nNonce: 0x1234";
    state.challengeMutate.mockResolvedValueOnce({
      wallet_address: ADDRESS_1,
      nonce: "0x1234",
      message: exactChallenge,
      expires_at: "2026-12-04T12:00:00Z",
    });
    state.signPersonalChallenge.mockResolvedValueOnce("0xsigned191");
    state.linkMutate.mockResolvedValueOnce({
      user_id: 42,
      has_wallet: true,
      wallet_address: ADDRESS_1,
      custody: "external",
      identity_address: IDENTITY_1,
      is_verified: true,
      can_pay_onchain: true,
    });

    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: /Connect and link my wallet/i }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Sign & link this wallet/i }),
    );

    await waitFor(() =>
      expect(state.signPersonalChallenge).toHaveBeenCalledWith({
        account: ADDRESS_1,
        message: exactChallenge,
      }),
    );
    expect(state.linkMutate).toHaveBeenCalledWith({
      wallet_address: ADDRESS_1,
      signature: "0xsigned191",
      label: "MetaMask",
    });
  });

  it("displays backend 409 conflict messages clearly when wallet is bound elsewhere or order is in flight", async () => {
    state.challengeMutate.mockRejectedValueOnce(
      new ApiError(
        409,
        "This wallet address is already bound to another Tooken account.",
      ),
    );

    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: /Connect and link my wallet/i }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Sign & link this wallet/i }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This wallet address is already bound to another Tooken account.",
    );
  });
});

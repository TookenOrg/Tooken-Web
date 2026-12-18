import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api/client";
import type { IssuanceOrder, RealEstate } from "@/lib/api/types";
import { rememberPlatformChainId } from "@/lib/web3/explorer";
import OrderDetailPage from "./page";

const clock = vi.hoisted(() => ({ now: Date.parse("2026-01-01T10:00:00Z") }));
const state = vi.hoisted(() => ({
  order: {
    data: undefined as IssuanceOrder | undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
  estate: {
    data: undefined as RealEstate | undefined,
    isLoading: false,
  },
  cancelMutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ orderRef: "ORD-1001" }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({
    user: { id: 1, full_name: "Claire", email: "c@test.lu", role: "USER" },
    refreshUser: vi.fn(),
  }),
}));

vi.mock("@/lib/api/hooks", () => ({
  useOrderFiatPayment: () => ({
    data: null,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useStartFiatPayment: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  }),
  useOrder: () => state.order,
  useRealEstate: () => state.estate,
  useCancelOrder: () => ({
    mutate: state.cancelMutate,
    isPending: false,
  }),
  useMyWallet: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useCreateWalletChallenge: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useLinkWallet: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useOrderPaymentQuote: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useSubmitOrderAuthorization: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("../../_components/use-now", () => ({ useNow: () => clock.now }));

const baseOrder: IssuanceOrder = {
  userId: 1,
  orderRef: "ORD-1001",
  tokenQuantity: 5,
  realEstateId: 42,
  realEstateTitle: "Villa Aurora",
  statusCode: "DELIVERED",
  unitPrice: "100.00",
  currencyCode: "EUR",
  grossAmount: "500.00",
  amountDue: "505.00",
  feeAmount: "5.00",
  fees: [
    {
      code: "ENTRY",
      rate: "1",
      baseAmount: "500.00",
      amount: "5.00",
    },
  ],
  deliveryTxHash:
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  reservationExpiresAt: "2026-01-01T10:15:00Z",
  createdAt: "2026-01-01T09:50:00Z",
  updatedAt: "2026-01-01T10:05:00Z",
};

const baseEstate: RealEstate = {
  id: 42,
  title: "Villa Aurora",
  status: "fundraising",
  imageurl: "/villa-aurora.jpg",
  location: { city: "Paris" },
  token: {
    address: "0x1111111111111111111111111111111111111111",
    symbol: "AUR",
  },
  configuration: {
    price_per_share: "100.00",
    currency_code: "EUR",
    yield: 6.5,
  },
};

function renderPage() {
  return render(
    <TooltipProvider>
      <OrderDetailPage />
    </TooltipProvider>,
  );
}

describe("OrderDetailPage balanced layout", () => {
  beforeEach(() => {
    window.localStorage.clear();
    rememberPlatformChainId(84532);
    clock.now = Date.parse("2026-01-01T10:00:00Z");
    state.order.data = { ...baseOrder };
    state.order.isLoading = false;
    state.order.isError = false;
    state.order.refetch.mockReset();
    state.cancelMutate.mockReset();
    state.estate.data = { ...baseEstate };
    state.estate.isLoading = false;
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("pairs Amount breakdown with On-chain delivery on the left and Offering with Record on the right", () => {
    renderPage();

    expect(
      screen.getByRole("heading", { name: "Order progress" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Your shares have been delivered."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Download execution notice (PDF)" }),
    ).toBeEnabled();

    const amountHeading = screen.getByRole("heading", {
      name: "Amount breakdown",
    });
    const leftColumn = amountHeading.closest(".lg\\:col-span-7");
    expect(leftColumn).not.toBeNull();
    expect(
      within(leftColumn as HTMLElement).getByRole("heading", {
        name: "On-chain delivery",
      }),
    ).toBeInTheDocument();
    expect(
      within(leftColumn as HTMLElement).getByRole("link", {
        name: "0xaaaaaa…aaaaaa",
      }),
    ).toHaveAttribute(
      "href",
      `https://sepolia.basescan.org/tx/${baseOrder.deliveryTxHash}`,
    );
    expect(
      within(leftColumn as HTMLElement).getByRole("link", {
        name: "0x111111…111111",
      }),
    ).toHaveAttribute(
      "href",
      `https://sepolia.basescan.org/address/${baseEstate.token?.address}`,
    );

    const offeringHeading = screen.getByRole("heading", { name: "Offering" });
    const rightColumn = offeringHeading.closest(".lg\\:col-span-5");
    expect(rightColumn).not.toBeNull();
    expect(
      within(rightColumn as HTMLElement).getByRole("heading", {
        name: "Record",
      }),
    ).toBeInTheDocument();
    expect(
      within(rightColumn as HTMLElement).getByAltText("Villa Aurora"),
    ).toBeInTheDocument();
  });

  it("warns about missing currency or lapsed reservations when awaiting payment", () => {
    state.order.data = {
      ...baseOrder,
      statusCode: "AWAITING_PAYMENT",
      currencyCode: "",
    };
    const { rerender } = renderPage();
    expect(
      screen.getAllByText(/payment currency is unavailable/i).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Download execution notice (PDF)" }),
    ).not.toBeInTheDocument();

    clock.now = Date.parse("2026-01-01T10:20:00Z");
    state.order.data = {
      ...baseOrder,
      statusCode: "AWAITING_PAYMENT",
      currencyCode: "EUR",
    };
    rerender(
      <TooltipProvider>
        <OrderDetailPage />
      </TooltipProvider>,
    );
    expect(
      screen.getAllByText(/The reservation has ended\./).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: /Cancel my order/i }),
    ).toBeNull();
  });

  it("shows a single alert message without header duplication when delivery fails", () => {
    state.order.data = {
      ...baseOrder,
      statusCode: "DELIVERY_FAILED",
    };
    renderPage();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      /Automatic delivery encountered a technical obstacle/,
    );
    expect(
      screen.getAllByText(
        /Automatic delivery encountered a technical obstacle/,
      ),
    ).toHaveLength(1);
  });

  it("generates a PDF on demand for a closed order and downloads it with the attachment name", async () => {
    state.order.data = { ...baseOrder, statusCode: "CLOSED" };
    let respond: (response: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const createObjectURL = vi.fn(() => "blob:execution-notice");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      },
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe("execution-notice-ORD-1001.pdf");
        expect(this.href).toBe("blob:execution-notice");
      });

    renderPage();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Download execution notice (PDF)" }),
    );
    expect(
      screen.getByRole("button", { name: "Generating PDF…" }),
    ).toBeDisabled();
    respond(
      new Response("%PDF-1.4", {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition":
            'attachment; filename="execution-notice-ORD-1001.pdf"',
        },
      }),
    );

    await waitFor(() => {
      expect(click).toHaveBeenCalledOnce();
      expect(
        screen.getByRole("button", { name: "Download execution notice (PDF)" }),
      ).toBeEnabled();
    });
    expect(createObjectURL).toHaveBeenCalledWith(
      expect.objectContaining({ size: 8, type: "application/pdf" }),
    );
    await waitFor(
      () =>
        expect(revokeObjectURL).toHaveBeenCalledWith("blob:execution-notice"),
      { timeout: 2000 },
    );
  });

  it("shows the backend error and allows another attempt when the notice is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ message: "Order is not executed" }, { status: 409 }),
      ),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    renderPage();
    fireEvent.click(
      screen.getByRole("button", { name: "Download execution notice (PDF)" }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Could not download the execution notice",
        { description: "Order is not executed" },
      );
      expect(
        screen.getByRole("button", { name: "Download execution notice (PDF)" }),
      ).toBeEnabled();
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("offers investor cancellation only while unpaid and refetches on 409 conflict", async () => {
    state.order.data = {
      ...baseOrder,
      statusCode: "AWAITING_PAYMENT",
      paymentProvider: null,
      paymentTxHash: null,
      reservationExpiresAt: "2026-01-01T10:15:00Z",
    };
    state.cancelMutate.mockImplementation(
      (_ref: string, cb: { onError: (e: Error) => void }) => {
        cb.onError(new ApiError(409, "Escrow deposit already detected"));
      },
    );

    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Cancel my order/i }));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel my order" }),
    );

    await waitFor(() => expect(state.order.refetch).toHaveBeenCalledOnce());
    expect(
      screen.getByText("Escrow deposit already detected"),
    ).toBeInTheDocument();
  });
});

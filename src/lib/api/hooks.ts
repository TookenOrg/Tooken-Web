"use client";

import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useSession } from "@/lib/auth/session-context";
import { isFiatPaymentFinished } from "@/lib/fiat-payment";
import { orderPollInterval } from "@/lib/status";
import {
  contractApi,
  healthApi,
  issuerApi,
  type KycListFilter,
  kycApi,
  orderApi,
  platformApi,
  realEstateApi,
  type SubmittedAuthorizationResult,
  usersApi,
} from "./endpoints";
import type {
  DeployDvPEscrowRequest,
  IssuanceOrder,
  IssuerPatchRequest,
  IssuerWriteRequest,
  RealEstatePatchRequest,
  RealEstateWriteRequest,
  RefundReason,
  Role,
  SubmitIssuanceOrderAuthorizationRequest,
  UserWalletLinkRequest,
} from "./types";

export const queryKeys = {
  health: ["health"] as const,
  me: ["me"] as const,
  myWallet: ["me", "wallet"] as const,
  realEstates: ["real-estates"] as const,
  realEstate: (id: number) => ["real-estates", id] as const,
  issuers: ["issuers"] as const,
  issuer: (id: number) => ["issuers", id] as const,
  orders: ["orders"] as const,
  order: (ref: string) => ["orders", ref] as const,
  orderPaymentQuote: (ref: string) => ["orders", ref, "payment-quote"] as const,
  orderFiatPayment: (ref: string) => ["orders", ref, "fiat-payment"] as const,
  kycList: (filter: KycListFilter) => ["kyc", "list", filter] as const,
  kyc: (id: number) => ["kyc", id] as const,
  kycAll: ["kyc"] as const,
  kycOnChain: ["kyc", "onchain"] as const,
  favorites: (userId: number) => ["favorites", userId] as const,
  platformContracts: ["platform-contracts"] as const,
  trexSuite: (salt?: string) => ["trex-suite", salt ?? ""] as const,
  tokenInfos: (address: string) => ["token-infos", address] as const,
};

export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: healthApi.get,
    refetchInterval: 30_000,
    retry: false,
  });
}

// --- Real estate -----------------------------------------------------------

export function useRealEstates() {
  const { role } = useSession();
  return useQuery({
    // Staff receive drafts too, so the cache is split per audience.
    queryKey: [...queryKeys.realEstates, role ?? "anonymous"],
    queryFn: realEstateApi.list,
  });
}

export function useRealEstate(id: number | undefined) {
  return useQuery({
    queryKey: queryKeys.realEstate(id ?? 0),
    queryFn: () => realEstateApi.get(id as number),
    enabled: typeof id === "number" && id > 0,
  });
}

function invalidateRealEstates(qc: QueryClient, id?: number) {
  qc.invalidateQueries({ queryKey: queryKeys.realEstates });
  if (id) qc.invalidateQueries({ queryKey: queryKeys.realEstate(id) });
  qc.invalidateQueries({ queryKey: queryKeys.issuers });
}

export function useCreateRealEstate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: RealEstateWriteRequest) => realEstateApi.create(body),
    onSuccess: (re) => invalidateRealEstates(qc, re.id),
  });
}

export function useUpdateRealEstate(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: RealEstatePatchRequest) =>
      realEstateApi.update(id, body),
    onSuccess: (re) => {
      qc.setQueryData(queryKeys.realEstate(id), re);
      invalidateRealEstates(qc, id);
    },
  });
}

export function useDeleteRealEstate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => realEstateApi.remove(id),
    onSuccess: (_, id) => {
      qc.removeQueries({ queryKey: queryKeys.realEstate(id) });
      invalidateRealEstates(qc);
    },
  });
}

export function usePublishRealEstate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => realEstateApi.publish(id),
    onSuccess: (re, id) => {
      qc.setQueryData(queryKeys.realEstate(id), re);
      invalidateRealEstates(qc, id);
    },
  });
}

export function useOpenFundraising() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => realEstateApi.openFundraising(id),
    onSuccess: (re, id) => {
      qc.setQueryData(queryKeys.realEstate(id), re);
      invalidateRealEstates(qc, id);
    },
  });
}

// --- Issuers ---------------------------------------------------------------

export function useIssuers(enabled = true) {
  return useQuery({
    queryKey: queryKeys.issuers,
    queryFn: issuerApi.list,
    enabled,
  });
}

export function useIssuer(id: number | undefined) {
  return useQuery({
    queryKey: queryKeys.issuer(id ?? 0),
    queryFn: () => issuerApi.get(id as number),
    enabled: typeof id === "number" && id > 0,
  });
}

export function useCreateIssuer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: IssuerWriteRequest) => issuerApi.create(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.issuers }),
  });
}

export function useUpdateIssuer(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: IssuerPatchRequest) => issuerApi.update(id, body),
    onSuccess: (issuer) => {
      qc.setQueryData(queryKeys.issuer(id), issuer);
      qc.invalidateQueries({ queryKey: queryKeys.issuers });
    },
  });
}

export function useDeleteIssuer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => issuerApi.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.issuers }),
  });
}

// --- Orders ----------------------------------------------------------------

/** Lists orders; polls at the shortest delay any order needs. */
export function useOrders(enabled = true) {
  return useQuery({
    queryKey: queryKeys.orders,
    queryFn: orderApi.list,
    enabled,
    refetchInterval: (q) => {
      const now = Date.now();
      let minInterval: number | false = false;
      for (const order of q.state.data ?? []) {
        const interval = orderPollInterval(order, 4000, now);
        if (
          interval !== false &&
          (minInterval === false || interval < minInterval)
        ) {
          minInterval = interval;
        }
      }
      return minInterval;
    },
  });
}

/** Fetches one order and polls it until it reaches a stable status. */
export function useOrder(
  orderRef: string | undefined,
  options?: { forcePoll?: boolean },
) {
  const forcePoll = options?.forcePoll ?? false;
  return useQuery({
    queryKey: queryKeys.order(orderRef ?? ""),
    queryFn: () => orderApi.get(orderRef as string),
    enabled: !!orderRef,
    refetchInterval: (q) => {
      const order = q.state.data;
      if (!order?.statusCode) return forcePoll ? 2500 : false;
      if (forcePoll && order.statusCode === "AWAITING_PAYMENT") return 2500;
      return orderPollInterval(order, 2500);
    },
  });
}

export function useCreateOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      realEstateId: number;
      quantity: number;
      idempotencyKey: string;
    }) =>
      orderApi.create(
        { realEstateId: v.realEstateId, quantity: v.quantity },
        v.idempotencyKey,
      ),
    onSuccess: (order) => {
      qc.setQueryData(queryKeys.order(order.orderRef), order);
      qc.invalidateQueries({ queryKey: queryKeys.orders });
      invalidateRealEstates(qc, order.realEstateId);
    },
  });
}

function syncOrderCache(qc: QueryClient, order: IssuanceOrder) {
  qc.setQueryData(queryKeys.order(order.orderRef), order);
  qc.invalidateQueries({ queryKey: queryKeys.orders });
  qc.invalidateQueries({ queryKey: queryKeys.order(order.orderRef) });
  invalidateRealEstates(qc, order.realEstateId);
}

/**
 * Stores the order carried by a euro payment answer. Unlike syncOrderCache it
 * invalidates exact keys only: a prefix match on ["orders", ref] would also
 * hit the euro payment query and make it refetch itself forever.
 */
function syncOrderFromFiatPayment(qc: QueryClient, order: IssuanceOrder) {
  const previous = qc.getQueryData<IssuanceOrder>(
    queryKeys.order(order.orderRef),
  );
  qc.setQueryData(queryKeys.order(order.orderRef), order);
  if (previous?.statusCode !== order.statusCode) {
    qc.invalidateQueries({ queryKey: queryKeys.orders, exact: true });
    invalidateRealEstates(qc, order.realEstateId);
  }
}

/**
 * Follows the euro payment of an order (null when none was started) and polls
 * it while it runs. The order embedded in each answer refreshes the order
 * cache, so the rest of the page follows the settlement too.
 */
export function useOrderFiatPayment(
  orderRef: string | undefined,
  enabled = true,
) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: queryKeys.orderFiatPayment(orderRef ?? ""),
    queryFn: async () => {
      const payment = await orderApi.fiatPayment(orderRef as string);
      if (payment?.order) syncOrderFromFiatPayment(qc, payment.order);
      return payment;
    },
    enabled: !!orderRef && enabled,
    retry: false,
    refetchInterval: (q) =>
      q.state.data && !isFiatPaymentFinished(q.state.data) ? 5000 : false,
  });
}

export function useStartFiatPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderRef: string) => orderApi.startFiatPayment(orderRef),
    onSuccess: (payment) => {
      qc.setQueryData(queryKeys.orderFiatPayment(payment.orderRef), payment);
      if (payment.order) syncOrderFromFiatPayment(qc, payment.order);
    },
  });
}

export function useOrderPaymentQuote(
  orderRef: string | undefined,
  enabled = false,
) {
  return useQuery({
    queryKey: queryKeys.orderPaymentQuote(orderRef ?? ""),
    queryFn: () => orderApi.paymentQuote(orderRef as string),
    enabled: !!orderRef && enabled,
    staleTime: 0,
    gcTime: 30_000,
    retry: false,
  });
}

export function useSubmitOrderAuthorization() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      orderRef: string;
      input: SubmitIssuanceOrderAuthorizationRequest;
    }): Promise<SubmittedAuthorizationResult> =>
      orderApi.submitAuthorization(v.orderRef, v.input),
    onSuccess: (res) => {
      syncOrderCache(qc, res.order);
    },
  });
}

export function useCancelOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderRef: string) => orderApi.cancel(orderRef),
    onSuccess: (order) => syncOrderCache(qc, order),
  });
}

export function useConfirmPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderRef: string) => orderApi.confirmPayment(orderRef),
    onSuccess: (order: IssuanceOrder) => syncOrderCache(qc, order),
  });
}

export function useRetryOrderDelivery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderRef: string) => orderApi.retryDelivery(orderRef),
    onSuccess: (order) => syncOrderCache(qc, order),
  });
}

export function useRefundOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { orderRef: string; reason: RefundReason }) =>
      orderApi.refund(v.orderRef, v.reason),
    onSuccess: (order) => syncOrderCache(qc, order),
  });
}

// --- KYC -------------------------------------------------------------------

export function useKycList(filter: KycListFilter = {}, enabled = true) {
  return useQuery({
    queryKey: queryKeys.kycList(filter),
    queryFn: () => kycApi.list(filter),
    enabled,
  });
}

export function useKyc(id: number | undefined) {
  return useQuery({
    queryKey: queryKeys.kyc(id ?? 0),
    queryFn: () => kycApi.get(id as number),
    enabled: typeof id === "number" && id > 0,
  });
}

function useKycMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.kycAll });
      qc.invalidateQueries({ queryKey: queryKeys.me });
      qc.invalidateQueries({ queryKey: queryKeys.myWallet });
    },
  });
}

export function useSubmitKyc() {
  return useKycMutation(kycApi.submit);
}

export function useApproveKyc() {
  return useKycMutation((v: { id: number; expiresAt: string }) =>
    kycApi.approve(v.id, v.expiresAt),
  );
}

export function useRejectKyc() {
  return useKycMutation((v: { id: number; reason: string }) =>
    kycApi.reject(v.id, v.reason),
  );
}

export function useRevokeKyc() {
  return useKycMutation((v: { id: number; reason: string }) =>
    kycApi.revoke(v.id, v.reason),
  );
}

export function useSyncKycOnChain() {
  return useKycMutation((id: number) => kycApi.syncOnChain(id));
}

/** Current user's verification as read from the identity registry. */
export function useMyKycOnChain(refetchInterval: number | false = false) {
  return useQuery({
    queryKey: queryKeys.kycOnChain,
    queryFn: usersApi.myKycOnChain,
    refetchInterval,
    retry: false,
  });
}

// --- Users & Wallets -------------------------------------------------------

export function useMyWallet(
  options: { enabled?: boolean; refetchInterval?: number | false } = {},
) {
  const { isAuthenticated } = useSession();
  return useQuery({
    queryKey: queryKeys.myWallet,
    queryFn: usersApi.myWallet,
    enabled: (options.enabled ?? true) && isAuthenticated,
    refetchInterval: options.refetchInterval ?? false,
    retry: false,
  });
}

export function useCreateWalletChallenge() {
  return useMutation({
    mutationFn: (walletAddress: string) =>
      usersApi.createWalletChallenge(walletAddress),
  });
}

export function useLinkWallet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UserWalletLinkRequest) => usersApi.linkWallet(input),
    onSuccess: (status) => {
      qc.setQueryData(queryKeys.myWallet, status);
      qc.invalidateQueries({ queryKey: queryKeys.myWallet });
      qc.invalidateQueries({ queryKey: queryKeys.kycOnChain });
      qc.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
}

export function useUpdateUserRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { userId: number; role: Role }) =>
      usersApi.updateRole(v.userId, v.role),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.kycAll }),
  });
}

export function useDeployDvPEscrow() {
  return useMutation({
    mutationFn: (input: DeployDvPEscrowRequest) =>
      platformApi.deployDvPEscrow(input),
  });
}

// --- Blockchain ------------------------------------------------------------

export function usePlatformContracts(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.platformContracts,
    queryFn: platformApi.getContracts,
    enabled: options.enabled ?? true,
    staleTime: 15_000,
    retry: false,
  });
}

export function useTrexSuite(salt?: string) {
  return useQuery({
    queryKey: queryKeys.trexSuite(salt),
    queryFn: () => platformApi.getSuite(salt),
    retry: false,
  });
}

export function useTokenInfos(address: string | undefined) {
  return useQuery({
    queryKey: queryKeys.tokenInfos(address ?? ""),
    queryFn: () => contractApi.tokenInfos(address as string),
    enabled: !!address,
    retry: false,
  });
}

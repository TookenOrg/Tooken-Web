import {
  ApiError,
  apiData,
  apiRequest,
  apiResponse,
  newIdempotencyKey,
  ONCHAIN_TIMEOUT_MS,
} from "./client";
import type {
  AddClaimRequest,
  ApiMessage,
  BurnTokenRequest,
  ContractDetails,
  CreateIdentityRequest,
  CreateTokenRequest,
  DeployDvPEscrowRequest,
  Envelope,
  HealthResponse,
  IdentityInfos,
  IssuanceOrder,
  IssuanceOrderFiatPayment,
  IssuanceOrderPaymentQuote,
  Issuer,
  IssuerPatchRequest,
  IssuerWriteRequest,
  JwtToken,
  KycOnChainStatus,
  KycOnChainSyncResponse,
  KycVerification,
  KycVerificationRequest,
  PlatformContracts,
  RealEstate,
  RealEstatePatchRequest,
  RealEstateSummary,
  RealEstateWriteRequest,
  RefundReason,
  Role,
  SignInRequest,
  SignUpRequest,
  SubmitIssuanceOrderAuthorizationData,
  SubmitIssuanceOrderAuthorizationRequest,
  TokenInfos,
  TrexSuiteInfos,
  TxHashName,
  User,
  UserWalletChallengeResponse,
  UserWalletLinkRequest,
  UserWalletStatus,
} from "./types";

const enc = encodeURIComponent;

export const healthApi = {
  get: () => apiRequest<HealthResponse>("/health", { auth: false }),
};

export const authApi = {
  signIn: (body: SignInRequest) =>
    apiData<JwtToken>("/auth/sign-in", { method: "POST", body, auth: false }),
  signUp: (body: SignUpRequest) =>
    apiData<JwtToken>("/auth/sign-up", { method: "POST", body, auth: false }),
  refresh: (refreshToken: string) =>
    apiData<JwtToken>("/auth/refresh", {
      method: "POST",
      body: { refreshToken },
      auth: false,
    }),
};

export const usersApi = {
  me: () => apiRequest<User>("/users/me"),
  /** Live identity-registry verdict; no wallet means not verified. */
  myKycOnChain: () => apiRequest<KycOnChainStatus>("/users/me/kyc/onchain"),
  /** Active wallet status returned at the JSON root. */
  myWallet: () =>
    apiRequest<UserWalletStatus>("/users/me/wallet", { timeoutMs: 15_000 }),
  /** Issues a 10-minute single-use EIP-191 challenge at the JSON root. */
  createWalletChallenge: (walletAddress: string) =>
    apiRequest<UserWalletChallengeResponse>("/users/me/wallet/challenge", {
      method: "POST",
      body: { wallet_address: walletAddress.trim() },
      timeoutMs: 15_000,
    }),
  /**
   * Binds an external wallet and migrates any existing ONCHAINID and ERC-3643
   * share balances on-chain before responding at the JSON root.
   */
  linkWallet: (input: UserWalletLinkRequest) => {
    const trimmedLabel = input.label?.trim();
    const body: UserWalletLinkRequest = {
      wallet_address: input.wallet_address.trim(),
      signature: input.signature.trim(),
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    };
    return apiRequest<UserWalletStatus>("/users/me/wallet", {
      method: "POST",
      body,
      timeoutMs: ONCHAIN_TIMEOUT_MS,
    });
  },
  /** ADMIN only. The new role reaches the target's JWT on its next refresh. */
  updateRole: (userId: number, role: Role) =>
    apiRequest<User>(`/users/${userId}/role`, {
      method: "PATCH",
      body: { role },
    }),
  /** Owner only, even for administrators. */
  favorites: (userId: number) =>
    apiRequest<RealEstateSummary[] | null>(
      `/users/${userId}/favorites/real-estates`,
    ).then((rows) => rows ?? []),
  addFavorite: (userId: number, realEstateId: number) =>
    apiRequest<ApiMessage>(
      `/users/${userId}/favorites/real-estates/${realEstateId}`,
      { method: "POST" },
    ),
  removeFavorite: (userId: number, realEstateId: number) =>
    apiRequest<ApiMessage>(
      `/users/${userId}/favorites/real-estates/${realEstateId}`,
      { method: "DELETE" },
    ),
};

export type KycListFilter = {
  status?: "submitted" | "approved";
  userId?: number;
};

export const kycApi = {
  submit: (body: KycVerificationRequest) =>
    apiRequest<ApiMessage>("/users/kyc/verifications", {
      method: "POST",
      body,
    }),
  list: (filter: KycListFilter = {}) =>
    apiRequest<KycVerification[] | null>("/users/kyc/verifications", {
      query: filter,
    }).then((rows) => rows ?? []),
  get: (id: number) =>
    apiRequest<KycVerification>(`/users/kyc/verifications/${id}`),
  approve: (id: number, expiresAt: string) =>
    apiRequest<KycVerification>(`/users/kyc/verifications/${id}/approve`, {
      method: "POST",
      body: { expires_at: expiresAt },
    }),
  reject: (id: number, reason: string) =>
    apiRequest<KycVerification>(`/users/kyc/verifications/${id}/reject`, {
      method: "POST",
      body: { reason },
    }),
  revoke: (id: number, reason: string) =>
    apiRequest<KycVerification>(`/users/kyc/verifications/${id}/revoke`, {
      method: "POST",
      body: { reason },
    }),
  syncOnChain: (id: number) =>
    apiRequest<KycOnChainSyncResponse>(
      `/users/kyc/verifications/${id}/sync-onchain`,
      { method: "POST", timeoutMs: ONCHAIN_TIMEOUT_MS },
    ),
};

export const realEstateApi = {
  /** Public catalogue; staff also receive drafts. The backend sends null when empty. */
  list: () =>
    apiRequest<RealEstateSummary[] | null>("/assets/real-estates/active").then(
      (rows) => rows ?? [],
    ),
  get: (id: number) => apiRequest<RealEstate>(`/assets/real-estates/${id}`),
  create: (body: RealEstateWriteRequest) =>
    apiRequest<RealEstate>("/assets/real-estates", { method: "POST", body }),
  update: (id: number, body: RealEstatePatchRequest) =>
    apiRequest<RealEstate>(`/assets/real-estates/${id}`, {
      method: "PATCH",
      body,
    }),
  remove: (id: number) =>
    apiRequest<void>(`/assets/real-estates/${id}`, { method: "DELETE" }),
  publish: (id: number) =>
    apiRequest<RealEstate>(`/assets/real-estates/${id}/publish`, {
      method: "POST",
    }),
  openFundraising: (id: number) =>
    apiRequest<RealEstate>(`/assets/real-estates/${id}/open-fundraising`, {
      method: "POST",
    }),
};

export const issuerApi = {
  list: () =>
    apiRequest<Issuer[] | null>("/assets/issuers").then((rows) => rows ?? []),
  get: (id: number) => apiRequest<Issuer>(`/assets/issuers/${id}`),
  create: (body: IssuerWriteRequest) =>
    apiRequest<Issuer>("/assets/issuers", { method: "POST", body }),
  update: (id: number, body: IssuerPatchRequest) =>
    apiRequest<Issuer>(`/assets/issuers/${id}`, { method: "PATCH", body }),
  remove: (id: number) =>
    apiRequest<void>(`/assets/issuers/${id}`, { method: "DELETE" }),
};

export type SubmittedAuthorizationResult =
  SubmitIssuanceOrderAuthorizationData & {
    message?: string;
  };

export const orderApi = {
  /**
   * Places an order. Pass the same key to retry the same intent safely: the
   * backend replays the original order instead of creating a second one.
   */
  create: (
    body: { realEstateId: number; quantity: number },
    idempotencyKey: string = newIdempotencyKey(),
  ) =>
    apiData<IssuanceOrder>("/assets/real-estate/issuance/orders", {
      method: "POST",
      body: { realEstateId: body.realEstateId, quantity: body.quantity },
      headers: { "Idempotency-Key": idempotencyKey },
      timeoutMs: 15_000,
    }),
  list: () =>
    apiData<IssuanceOrder[] | null>("/assets/real-estate/issuance/orders", {
      timeoutMs: 15_000,
    }).then((rows) => rows ?? []),
  /** Single order detail is returned directly at the JSON root (no `.data`). */
  get: (orderRef: string) =>
    apiRequest<IssuanceOrder>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}`,
      { timeoutMs: 15_000 },
    ),
  executionNotice: async (orderRef: string) => {
    const response = await apiResponse(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/execution-notice`,
      { headers: { Accept: "application/pdf" } },
    );
    const contentType = response.headers.get("Content-Type")?.split(";", 1)[0];
    if (contentType?.trim().toLowerCase() !== "application/pdf") {
      throw new Error("The server did not return an execution notice PDF.");
    }
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const filename =
      /;\s*filename="([a-z0-9_-]+\.pdf)"/i.exec(disposition)?.[1] ??
      "execution-notice.pdf";
    return { blob: await response.blob(), filename };
  },
  /**
   * Euro payment of the order, or null when none was started (404). Test
   * networks only: a simulated SEPA wire converted to EURC by Circle.
   */
  fiatPayment: (orderRef: string) =>
    apiData<IssuanceOrderFiatPayment>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/fiat-payment`,
      { timeoutMs: 15_000 },
    ).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }),
  /** Starts the euro payment; calling it again returns the one in progress. */
  startFiatPayment: (orderRef: string) =>
    apiData<IssuanceOrderFiatPayment>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/fiat-payment`,
      {
        method: "POST",
        body: { method: "SEPA_TRANSFER" },
        timeoutMs: ONCHAIN_TIMEOUT_MS,
      },
    ),
  paymentQuote: (orderRef: string) =>
    apiData<IssuanceOrderPaymentQuote>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/payment-quote`,
      { timeoutMs: 20_000 },
    ),
  submitAuthorization: (
    orderRef: string,
    input: SubmitIssuanceOrderAuthorizationRequest,
  ) =>
    apiRequest<Envelope<SubmitIssuanceOrderAuthorizationData>>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/submit-authorization`,
      {
        method: "POST",
        body: {
          validAfter: input.validAfter,
          validBefore: input.validBefore,
          nonce: input.nonce,
          signature: input.signature,
        },
        timeoutMs: ONCHAIN_TIMEOUT_MS,
      },
    ).then(
      (res): SubmittedAuthorizationResult => ({
        txHash: res.data.txHash,
        order: res.data.order,
        message: res.message,
      }),
    ),
  cancel: (orderRef: string) =>
    apiData<IssuanceOrder>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/cancel`,
      { method: "POST", timeoutMs: 20_000 },
    ),
  confirmPayment: (orderRef: string) =>
    apiData<IssuanceOrder>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/confirm-payment`,
      { method: "POST", timeoutMs: 30_000 },
    ),
  retryDelivery: (orderRef: string) =>
    apiData<IssuanceOrder>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/retry-delivery`,
      { method: "POST", timeoutMs: ONCHAIN_TIMEOUT_MS },
    ),
  refund: (orderRef: string, reason: RefundReason) =>
    apiData<IssuanceOrder>(
      `/assets/real-estate/issuance/orders/${enc(orderRef)}/refund`,
      {
        method: "POST",
        body: { reason },
        timeoutMs: ONCHAIN_TIMEOUT_MS,
      },
    ),
};

export const platformApi = {
  deployImplementations: () =>
    apiRequest<ApiMessage>("/trex/init/implementations", { method: "POST" }),
  deployIdentityFactory: () =>
    apiData<ContractDetails>("/trex/init/contract/factory/identity", {
      method: "POST",
    }),
  configureAuthority: () =>
    apiData<TxHashName>("/trex/init/authority/configure", { method: "POST" }),
  deployTrexFactory: () =>
    apiRequest<ApiMessage>("/trex/init/contract/factory/trexFactory", {
      method: "POST",
    }),
  deploySuite: () =>
    apiRequest<ApiMessage>("/trex/init/suite/deploy", { method: "POST" }),
  deployDvPEscrow: (input: DeployDvPEscrowRequest) => {
    const trimmedOwner = input.ownerAddress?.trim();
    const body: DeployDvPEscrowRequest = {
      eurcAddress: input.eurcAddress.trim(),
      usdcAddress: input.usdcAddress.trim(),
      feeTreasuryAddress: input.feeTreasuryAddress.trim(),
      ...(trimmedOwner ? { ownerAddress: trimmedOwner } : {}),
    };
    return apiRequest<ApiMessage>("/trex/init/dvp-escrow", {
      method: "POST",
      body,
      timeoutMs: 30_000,
    });
  },
  /** The current backend may answer with a bare message: callers must cope with missing fields. */
  getSuite: (salt?: string) =>
    apiRequest<Partial<TrexSuiteInfos> & { message?: string; data?: unknown }>(
      "/trex/suite",
      { query: { salt } },
    ),
  getContracts: () =>
    apiRequest<PlatformContracts>("/trex/platform/contracts", {
      timeoutMs: 20_000,
    }),
};

export const contractApi = {
  createIdentity: (body: CreateIdentityRequest) =>
    apiData<IdentityInfos>("/contract/identity", { method: "POST", body }),
  addClaim: (body: AddClaimRequest) =>
    apiData<TxHashName>("/contract/identity/claims/add", {
      method: "POST",
      body,
    }),
  createToken: (body: CreateTokenRequest) =>
    apiData<TokenInfos>("/contract/token", { method: "POST", body }),
  /** The backend may answer with an empty `data`: callers must cope with it. */
  tokenInfos: (tokenAddress: string) =>
    apiData<TokenInfos | "" | null>(
      `/contract/token/${enc(tokenAddress)}/infos`,
    ),
  burn: (body: BurnTokenRequest) =>
    apiRequest<ApiMessage>("/contract/token/burn", { method: "POST", body }),
};

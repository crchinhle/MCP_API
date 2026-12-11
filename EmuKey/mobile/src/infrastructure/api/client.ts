/**
 * Tầng infrastructure/api: HTTP client trung tâm giao tiếp với backend EmuKey.
 * Quản lý phiên đăng nhập trên SecureStore, tự động làm mới access token, idempotency tạo đơn, lưu activation key và push token.
 */
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { clearCheckoutIntent, readCheckoutIntent, writeCheckoutIntent } from '../checkout-intent';
import type {
  AiAnswerDto,
  CatalogSourceDto,
  ChangePasswordDto,
  KnowledgeChunkDto,
  CitationDetailDto,
  ActivationChallengeDto,
  ActivationKeyDto,
  CreateConversationDto,
  DeviceChallengeDto,
  CheckoutSessionDto,
  PaymentHistoryDto,
  PaymentRetryDecisionDto,
  ComparePlansResponseDto,
  CreateOrderDto,
  OrderTermsDto,
  Phase6CommandDto,
  Phase6CommandStatusDto,
  LicenseDeviceDto,
  ProfileDto,
  PublicAiAnswerDto,
  PublicAiAskDto,
  PublicCatalogProductDto,
  PublicKnowledgeDetailDto,
  PublicKnowledgeListResponseDto,
  RegisterDto,
  RevokeDeviceDto,
  RotateActivationKeyDto,
  LicenseProjectionDto,
  OrderDto,
  PublicLicenseVerificationDto,
  RenewalPreviewDto,
} from './generated';

const PUSH_TOKEN_KEY = 'emukey_mobile_push_token';
let pushRegistrationGeneration = 0;
let pushRegistrationWork: Promise<void> = Promise.resolve();

const SESSION_KEY = 'emukey_mobile_session_v1';
const ACTIVATION_KEY_PREFIX = 'emukey_activation_key_v1_';
const IDEMPOTENCY_PREFIX = 'emukey_order_intent_v1_';
// Expo only embeds statically referenced process.env.EXPO_PUBLIC_* values.
const API_URL = (process.env.EXPO_PUBLIC_API_URL as string | undefined) ?? 'http://localhost:3000/api/v1';
const REQUEST_TIMEOUT_MS = 8_000;

export type PromotionDiscountType = 'PERCENT' | 'FIXED';
export type PromotionAppliesTo = 'ALL' | 'NEW_PURCHASE' | 'RENEWAL';

export interface MobileProductPromotion {
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly discountType: PromotionDiscountType;
  readonly discountValue: number;
  readonly maxDiscountVnd?: number | null;
  readonly minOrderVnd: number;
  readonly planId?: string | null;
  readonly appliesTo: PromotionAppliesTo;
  readonly endsAt?: string | null;
}

export interface PromotionQuoteRequest {
  readonly planId: string;
  readonly code: string;
  readonly targetLicenseId?: string;
  readonly deviceQuantity?: number;
  readonly durationMonths?: 1 | 2 | 3 | 6 | 12;
}

export interface MobilePromotionQuote {
  readonly code: string;
  readonly listPriceVnd: number;
  readonly discountVnd: number;
  readonly payableVnd: number;
  readonly promotion: {
    readonly name: string;
    readonly discountType: PromotionDiscountType;
    readonly discountValue: number;
  };
}

export type MobileCreateOrderInput = CreateOrderDto & {
  readonly promotionCode?: string;
};

export interface MobileOrderPromotionFields {
  readonly listPriceVnd?: number | null;
  readonly discountVnd?: number | null;
  readonly promotionCode?: string | null;
}

export type MobileOrderSummary = OrderDto & MobileOrderPromotionFields;
export type MobileOrderDetail = OrderDto & MobileOrderPromotionFields;
export type MobileProduct = PublicCatalogProductDto;
export type MobilePlanComparison = ComparePlansResponseDto;
export type MobileCheckoutSession = CheckoutSessionDto;
export type MobileOrderTerms = OrderTermsDto;
export type MobileRenewalPreview = RenewalPreviewDto;
export type MobileLicense = LicenseProjectionDto;
export type MobileLicenseVerification = PublicLicenseVerificationDto;
export type MobileDevice = {
  displayName?: string | null;
  platform?: string;
  id: string;
  deviceRef: string;
  status: 'ACTIVE' | 'REVOKED';
  bindingGeneration: number;
  activatedAt: string | null;
  revokedAt: string | null;
};
export interface MobileUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
  customerType?: 'BUSINESS' | 'INDIVIDUAL' | 'STUDENT' | null;
  phone?: string | null;
  address?: string | null;
  organizationName?: string | null;
}
export interface MobileSession {
  accessToken: string;
  refreshToken?: string;
  user: MobileUser;
}

export interface MobileConversation {
  id: string;
  claimVersion?: number;
  claimExpiresAt?: string | null;
  customerUserId: string;
  assignedSupportUserId: string | null;
  status: 'AI_ACTIVE' | 'WAITING_SUPPORT' | 'SUPPORT_ACTIVE' | 'CLOSED';
  contextType: string;
  contextId: string | null;
  title: string | null;
}

export interface MobileConversationMessage {
  createdAt?: string;
  intent?: string;
  outcome?: string;
  catalogSources?: CatalogSourceDto[];
  recommendations?: CatalogSourceDto[];
  citationDetails?: CitationDetailDto[];
  id: string;
  conversationId: string;
  clientMessageId: string;
  serverSequence: number;
  senderType: 'CUSTOMER' | 'SUPPORT' | 'AI' | 'SYSTEM';
  content: string;
  grounded?: boolean;
  sources?: string[];
}

export interface MobileNotification {
  id: string;
  title: string;
  content: string;
  isRead: boolean;
  createdAt?: string;
  readAt?: string | null;
  target?: { kind: 'LICENSE' | 'ORDER' | 'CONVERSATION' | 'PAYMENT' | 'SYSTEM'; id: string | null } | null;
}

export interface CursorPaginationParams {
  limit?: number;
  cursor?: string | null;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface MobileNotificationPage {
  unreadCount: number;
  items: MobileNotification[];
  nextCursor: string | null;
}

/** Lấy chi tiết một thông báo theo `id` (dùng khi người dùng chạm push notification). */
export async function getNotification(id:string):Promise<MobileNotification> {
  return json(await request(`/notifications/${encodeURIComponent(id)}`));
}

/** Lấy nội dung một đoạn tri thức (knowledge chunk) cụ thể để hiển thị trích dẫn AI. */
export async function getKnowledgeChunk(documentId: string, chunkId: string): Promise<KnowledgeChunkDto> {
  return json(await request(`/knowledge/documents/${encodeURIComponent(documentId)}/chunks/${encodeURIComponent(chunkId)}`));
}

// Bộ đếm thế hệ phiên/tài khoản giúp hủy kết quả của các request cũ nếu người dùng đã đăng xuất hoặc đổi tài khoản giữa chừng.
let activeSession: MobileSession | null = null;
const sessionListeners = new Set<(session: MobileSession | null) => void>();
let refreshWork: { session: MobileSession; promise: Promise<void> } | null = null;
let refreshRequest: { session: MobileSession; id: string } | null = null;
const logoutOperations = new Map<MobileSession, Promise<void>>();
let sessionGeneration = 0;
let accountGeneration = 0;
let storageWork: Promise<void> = Promise.resolve();

/** Chuỗi hóa các thao tác đọc-ghi SecureStore để tránh ghi đè lẫn nhau khi nhiều tác vụ chạy song song. */
function serializeStorage(work: () => Promise<void>): Promise<void> {
  storageWork = storageWork.catch(() => undefined).then(work);
  return storageWork;
}

function privateIndex(userId: string): string { return `emukey_private_index_${userId}`; }
/** Lưu dữ liệu nhạy cảm của `userId` vào SecureStore và ghi chỉ mục khóa để có thể dọn sạch khi đăng xuất. */
async function savePrivateValue(userId: string, key: string, value: string): Promise<void> {
  await serializeStorage(async () => {
    if ((activeSession?.user.id ?? 'anonymous') !== userId) throw new MobileApiError(401);
    const index = JSON.parse(await SecureStore.getItemAsync(privateIndex(userId)) ?? '[]') as string[];
    // Register before storing: interruption can leave an empty entry, never an unindexed secret.
    if (!index.includes(key)) await SecureStore.setItemAsync(privateIndex(userId), JSON.stringify([...index, key]));
    await SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  });
}
/** Xóa toàn bộ các khóa nhạy cảm đã đánh chỉ mục của `userId` khỏi SecureStore. */
async function clearPrivateValues(userId: string): Promise<void> {
  await serializeStorage(async () => {
    const index = JSON.parse(await SecureStore.getItemAsync(privateIndex(userId)) ?? '[]') as string[];
    for (const key of index) await SecureStore.deleteItemAsync(key);
    await SecureStore.deleteItemAsync(privateIndex(userId));
  });
}
/** Đăng ký listener nhận thông báo mỗi khi phiên đăng nhập thay đổi; trả về hàm hủy đăng ký. */
export function subscribeSession(listener: (session: MobileSession | null) => void): () => void {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}

/** Lỗi chuẩn hóa từ HTTP API kèm mã trạng thái, mã lỗi nghiệp vụ và thời gian chờ `Retry-After` (nếu có). */
export class MobileApiError extends Error {
  constructor(
    readonly status: number,
    message = 'Yêu cầu API thất bại.',
    readonly code?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'MobileApiError';
  }
}

/**
 * Khôi phục phiên đăng nhập đã lưu từ SecureStore khi mở app.
 * Bỏ qua dữ liệu nếu không phải vai trò `CUSTOMER` hoặc phiên đã bị thay đổi trong lúc đang đọc.
 */
export async function restoreSession(): Promise<MobileSession | null> {
  if (activeSession) return activeSession;
  const generation = sessionGeneration;
  try {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (generation !== sessionGeneration || activeSession) return activeSession;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MobileSession;
    if (!parsed.accessToken || parsed.user?.role !== 'CUSTOMER') return null;
    activeSession = parsed;
    return parsed;
  } catch {
    return null;
  }
}

/** Cập nhật phiên trong bộ nhớ, phát sự kiện tới các subscriber và đồng bộ xuống SecureStore. */
async function saveSession(session: MobileSession | null): Promise<void> {
  activeSession = session;
  refreshRequest = null;
  sessionGeneration += 1;
  for (const listener of sessionListeners) listener(session);
  await serializeStorage(async () => {
    if (session) await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
    else await SecureStore.deleteItemAsync(SESSION_KEY);
  });
}

/** Vô hiệu hóa phiên hiện tại khi token không còn hợp lệ và xóa sạch dữ liệu nhạy cảm của user đó khỏi SecureStore. */
async function invalidateSession(session: MobileSession): Promise<void> {
  if (activeSession !== session) return;
  accountGeneration += 1;
  try { await saveSession(null); }
  finally { await clearPrivateValues(session.user.id); }
}

/**
 * Gửi HTTP request tới backend với timeout 8 giây, tự gắn Bearer token và xử lý làm mới phiên khi gặp HTTP 401.
 * Gộp chung tác vụ refresh cho các request 401 đồng thời và chặn tự động replay request ghi không có `Idempotency-Key`.
 */
async function request(path: string, init: RequestInit = {}, authenticated = true, retried = false): Promise<Response> {
  const sessionAtStart = activeSession;
  // Chặn request mới khi phiên đang trong quá trình đăng xuất để tránh gửi token sắp bị thu hồi.
  if (authenticated && sessionAtStart && logoutOperations.has(sessionAtStart)) throw new MobileApiError(401);
  const accountAtStart = accountGeneration;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  if (authenticated && activeSession?.accessToken) {
    headers.set('authorization', `Bearer ${activeSession.accessToken}`);
  }
  try {
    const response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers,
      signal: init.signal ?? controller.signal,
    });
    if (authenticated && accountAtStart !== accountGeneration) throw new MobileApiError(401);
    if (authenticated && response.status === 401 && !retried && sessionAtStart) {
      if (accountAtStart !== accountGeneration || activeSession?.user.id !== sessionAtStart.user.id) throw new MobileApiError(401);
      const replay = () => {
        if (accountAtStart !== accountGeneration || activeSession?.user.id !== sessionAtStart.user.id) throw new MobileApiError(401);
        // Không tự động gửi lại request thay đổi dữ liệu thiếu Idempotency-Key để tránh thực thi trùng lặp phía server.
        if (!['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase()) && !headers.has('Idempotency-Key')) {
          throw new MobileApiError(409, 'Phiên đã được làm mới. Vui lòng thực hiện lại thao tác.');
        }
        return request(path, init, authenticated, true);
      };
      // Nếu một request khác đã làm mới phiên thành công trước đó thì dùng ngay token mới để replay.
      if (activeSession !== sessionAtStart) return replay();
      if (!sessionAtStart.refreshToken) { await invalidateSession(sessionAtStart); return response; }
      if (refreshWork?.session !== sessionAtStart) {
        // Giữ cùng X-Refresh-Request-Id cho cùng phiên để server nhận diện retry refresh an toàn khi mạng chập chờn.
        if (refreshRequest?.session !== sessionAtStart) {
          refreshRequest = { session: sessionAtStart, id: Crypto.randomUUID() };
        }
        const requestId = refreshRequest.id;
        const generation = sessionGeneration;
        const promise = (async () => {
          const refreshed = await request('/auth/mobile/refresh', {
            method: 'POST',
            headers: { 'X-Refresh-Request-Id': requestId },
            body: JSON.stringify({ refreshToken: sessionAtStart.refreshToken }),
          }, false);
          if (refreshed.status === 401 || refreshed.status === 403) {
            if (generation === sessionGeneration) await invalidateSession(sessionAtStart);
            throw new MobileApiError(401);
          }
          const next = await json<MobileSession>(refreshed);
          if (generation !== sessionGeneration) throw new MobileApiError(401);
          if (!next.refreshToken || next.user.id !== sessionAtStart.user.id || next.user.role !== 'CUSTOMER') {
            await invalidateSession(sessionAtStart);
            throw new MobileApiError(401);
          }
          await saveSession(next);
        })().finally(() => {
          if (refreshWork?.promise === promise) refreshWork = null;
        });
        refreshWork = { session: sessionAtStart, promise };
      }
      await refreshWork.promise;
      return replay();
    }
    if (authenticated && response.status === 401 && retried && activeSession && activeSession.user.id === sessionAtStart?.user.id) await invalidateSession(activeSession);
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

/** Giải mã JSON từ Response; ném `MobileApiError` kèm mã lỗi và header `Retry-After` nếu HTTP status không thành công. */
async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message: string | undefined;
    let code: string | undefined;
    try {
      const body = (await response.json()) as {
        error?: { code?: string; message?: string };
        code?: string;
        message?: string;
      };
      message = body.error?.message ?? body.message;
      code = body.error?.code ?? body.code;
    } catch {
      // The presentation layer provides a status-based fallback.
    }
    const retryAfterRaw = response.headers?.get?.('retry-after');
    const retryAfterNum = retryAfterRaw ? Number(retryAfterRaw) : NaN;
    const retryAfterSeconds = Number.isFinite(retryAfterNum) && retryAfterNum > 0 ? retryAfterNum : undefined;
    throw new MobileApiError(response.status, message, code, retryAfterSeconds);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/** Đăng ký tài khoản khách hàng mới (không yêu cầu đăng nhập). */
export async function register(input: RegisterDto): Promise<void> {
  await json<unknown>(
    await request(
      '/auth/register',
      {
        method: 'POST',
        body: JSON.stringify({
          ...input,
          email: input.email.trim(),
          displayName: input.displayName.trim(),
        }),
      },
      false,
    ),
  );
}

/** Xác minh địa chỉ email bằng mã token từ đường dẫn xác thực. */
export async function verifyEmail(token: string): Promise<void> {
  await json<void>(
    await request('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token: token.trim() }) }, false),
  );
}

/** Yêu cầu gửi lại email xác minh tài khoản. */
export async function resendVerification(email: string): Promise<{ accepted: boolean }> {
  return json(
    await request('/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email: email.trim() }) }, false),
  );
}

/** Gửi yêu cầu đặt lại mật khẩu qua email. */
export async function forgotPassword(email: string): Promise<void> {
  await json<void>(await request('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email: email.trim() }) }, false));
}

/** Đặt mật khẩu mới bằng token khôi phục đã nhận qua email. */
export async function resetPassword(token: string, password: string): Promise<void> {
  await json<void>(
    await request('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token: token.trim(), password }) }, false),
  );
}

/** Đổi mật khẩu cho tài khoản đang đăng nhập. */
export async function changePassword(input: ChangePasswordDto): Promise<{ changed: boolean }> {
  return json(await request('/auth/password', { method: 'PUT', body: JSON.stringify(input) }));
}

/**
 * Đăng nhập tài khoản khách hàng trên mobile và lưu phiên vào SecureStore.
 * Chờ các thao tác đăng xuất đang chạy cho cùng email hoàn tất, chỉ cho phép vai trò `CUSTOMER` và xóa dữ liệu riêng nếu đổi tài khoản.
 */
export async function login(email: string, password: string): Promise<MobileSession> {
  const generation = ++accountGeneration;
  sessionGeneration += 1;
  const normalizedEmail = email.trim();
  // Logout invalidates all credentials for this customer on the server.
  for (const [session, work] of logoutOperations) {
    if (session.user.email?.toLowerCase() === normalizedEmail.toLowerCase()) {
      await work.catch(() => undefined);
    }
  }
  if (generation !== accountGeneration) throw new MobileApiError(401);
  const session = await json<MobileSession>(
    await request(
      '/auth/mobile/login',
      { method: 'POST', body: JSON.stringify({ email: normalizedEmail, password }) },
      false,
    ),
  );
  if (session.user.role !== 'CUSTOMER') {
    throw new MobileApiError(403, 'Ứng dụng này dành cho tài khoản người mua.');
  }
  if (generation !== accountGeneration) throw new MobileApiError(401);
  if (activeSession && activeSession.user.id !== session.user.id) await clearPrivateValues(activeSession.user.id);
  if (generation !== accountGeneration) throw new MobileApiError(401);
  await saveSession(session);
  return session;
}

/**
 * Đăng xuất phiên hiện tại theo thứ tự an toàn: gỡ push token, thu hồi refresh token trên server, xóa dữ liệu nhạy cảm, checkout intent và phiên cục bộ.
 * Gộp các lần gọi đồng thời trên cùng phiên bằng `logoutOperations` để tránh thu hồi trùng lặp.
 */
export async function logout(): Promise<void> {
  const session = activeSession;
  if (!session) return;
  const current = logoutOperations.get(session);
  if (current) return current;

  accountGeneration += 1;
  sessionGeneration += 1;
  pushRegistrationGeneration += 1;
  const work = (async () => {
    await pushRegistrationWork.catch(() => undefined);
    try {
      const token = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
      if (token && activeSession === session) {
        await json<void>(await request('/notifications/push-tokens/remove', {
          method: 'POST',
          headers: { authorization: `Bearer ${session.accessToken}` },
          body: JSON.stringify({ token }),
        }, false));
      }
    } finally {
      try {
        if (session.refreshToken) {
          await json<void>(await request('/auth/mobile/logout', {
            method: 'POST',
            body: JSON.stringify({ refreshToken: session.refreshToken }),
          }, false));
        }
      } finally {
        try {
          await clearPrivateValues(session.user.id);
        } finally {
          await clearCheckoutIntent(session.user.id);
          if (activeSession === session) {
            const clearPushToken = serializeStorage(() => SecureStore.deleteItemAsync(PUSH_TOKEN_KEY));
            await Promise.all([clearPushToken, saveSession(null)]);
          }
        }
      }
    }
  })().finally(() => { logoutOperations.delete(session); });
  logoutOperations.set(session, work);
  return work;
}

/** Gắn các tham số truy vấn hợp lệ (bỏ qua `null`, `undefined`, chuỗi rỗng) vào đường dẫn API. */
function buildQueryPath(
  basePath: string,
  params: Record<string, string | number | null | undefined>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      searchParams.set(key, String(value));
    }
  }
  const qs = searchParams.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/** Gọi endpoint phân trang kiểu cursor và đọc con trỏ trang kế tiếp từ header `X-Next-Cursor`. */
async function requestCursorPage<T>(
  basePath: string,
  params: Record<string, string | number | null | undefined> = {},
  authenticated = true,
): Promise<CursorPage<T>> {
  const response = await request(buildQueryPath(basePath, params), {}, authenticated);
  const items = await json<T[]>(response);
  const rawCursor =
    (response.headers?.get?.('X-Next-Cursor') ?? response.headers?.get?.('x-next-cursor'))?.trim() ||
    null;
  return {
    items: Array.isArray(items) ? items : [],
    nextCursor: rawCursor,
  };
}

/** Lấy danh sách đơn hàng của khách hàng hiện tại. */
export async function listOrders(): Promise<MobileOrderSummary[]> {
  return json(await request('/orders'));
}

/** Lấy một trang đơn hàng theo phân trang cursor. */
export async function listOrdersPage(
  params?: CursorPaginationParams,
): Promise<CursorPage<MobileOrderSummary>> {
  return requestCursorPage<MobileOrderSummary>('/orders', {
    limit: params?.limit,
    cursor: params?.cursor,
  });
}

/** Lấy thông tin chi tiết một đơn hàng theo `id`. */
export async function getOrder(id: string): Promise<MobileOrderDetail> {
  return json(await request(`/orders/${encodeURIComponent(id)}`));
}

/** Lấy hồ sơ tài khoản mới nhất từ server. */
export async function getProfile(): Promise<MobileUser> {
  return json(await request('/auth/profile'));
}

/** Cập nhật hồ sơ người dùng trên server và đồng bộ lại thông tin `user` trong phiên SecureStore. */
export async function updateProfile(input: ProfileDto): Promise<MobileUser> {
  const profile = await json<MobileUser>(
    await request('/auth/profile', { method: 'PUT', body: JSON.stringify(input) }),
  );
  if (activeSession) await saveSession({ ...activeSession, user: profile });
  return profile;
}

/** Lấy danh mục sản phẩm công khai (không cần đăng nhập). */
export async function listProducts(): Promise<MobileProduct[]> {
  return json(await request('/products', {}, false));
}

/** Lấy danh sách chương trình khuyến mãi đang áp dụng cho một sản phẩm. */
export async function getProductPromotions(
  productId: string,
): Promise<MobileProductPromotion[]> {
  return json(
    await request(`/products/${encodeURIComponent(productId)}/promotions`, {}, false),
  );
}

/** Tính thử mức giảm giá và số tiền phải trả khi áp dụng mã khuyến mãi cho cấu hình gói. */
export async function quotePromotion(
  input: PromotionQuoteRequest,
): Promise<MobilePromotionQuote> {
  return json(
    await request('/promotions/quote', {
      method: 'POST',
      body: JSON.stringify({
        ...input,
        code: input.code.trim().toUpperCase(),
      }),
    }),
  );
}

/** So sánh thông số giữa các gói dịch vụ theo danh sách `ids`. */
export async function comparePlans(ids: readonly string[]): Promise<MobilePlanComparison> {
  return json(
    await request(
      `/plans/compare?ids=${encodeURIComponent(ids.join(','))}`,
      {},
      false,
    ),
  );
}

// Chống bấm đúp/gọi trùng tạo cùng một đơn hàng trong khi request đầu tiên chưa hoàn tất.
const pendingOrderCreations = new Map<string, Promise<MobileOrderDetail>>();

/**
 * Tạo đơn hàng mới có bảo vệ idempotency bằng SHA-256 trên `(userId, payload)` lưu trong SecureStore.
 * Tự động tái sử dụng đơn đang chờ từ `checkout-intent` (nếu chưa hủy/hết hạn) và lưu lại intent sau khi tạo thành công.
 */
export async function createOrder(
  input: MobileCreateOrderInput,
  licenseKey?: string,
  checkout?: { readonly userId: string; readonly draftId?: string },
): Promise<MobileOrderDetail> {
  const userId = activeSession?.user.id;
  const generation = accountGeneration;
  if (!userId || (checkout && checkout.userId !== userId)) throw new MobileApiError(401);

  const assertAccount = () => {
    if (accountGeneration !== generation || activeSession?.user.id !== userId) {
      throw new MobileApiError(401);
    }
  };
  const payload = JSON.stringify(input);
  const storageKey = `${IDEMPOTENCY_PREFIX}${bytesToHex(sha256(`${userId}:${payload}`))}`;
  const operation = `${generation}:${storageKey}`;
  const activeCreation = pendingOrderCreations.get(operation);
  if (activeCreation) return activeCreation;

  const selection = {
    planId: input.planId,
    draftId: checkout?.draftId,
    targetLicenseId: input.targetLicenseId,
    deviceQuantity: input.deviceQuantity,
    durationMonths: input.durationMonths,
  };
  const creation = (async () => {
    let key = await SecureStore.getItemAsync(storageKey);
    assertAccount();
    const pending = await readCheckoutIntent(userId, selection);
    assertAccount();
    if (pending) {
      const order = await getOrder(pending.orderId);
      assertAccount();
      if (order.orderStatus !== 'CANCELLED' && order.orderStatus !== 'EXPIRED') return order;
      await clearCheckoutIntent(userId, pending.orderId);
      assertAccount();
    }
    if (!key) {
      key = Crypto.randomUUID();
      await SecureStore.setItemAsync(storageKey, key, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      assertAccount();
    }

    const order = await json<MobileOrderDetail>(
      await request('/orders', {
        method: 'POST',
        headers: {
          'Idempotency-Key': key,
          ...(licenseKey ? { 'X-License-Key': licenseKey } : {}),
        },
        body: payload,
      }),
    );
    assertAccount();
    try {
      await writeCheckoutIntent(userId, {
        orderId: order.id,
        planId: order.planId,
        productId: order.productId,
        ...(checkout?.draftId ? { draftId: checkout.draftId } : {}),
        ...(input.targetLicenseId ? { targetLicenseId: input.targetLicenseId } : {}),
        ...(typeof input.deviceQuantity === 'number' ? { deviceQuantity: input.deviceQuantity } : {}),
        ...(typeof input.durationMonths === 'number' ? { durationMonths: input.durationMonths } : {}),
      });
      assertAccount();
      await SecureStore.deleteItemAsync(storageKey);
    } catch {
      // The known order can proceed. Retaining the key makes a later retry replay it.
    }
    assertAccount();
    return order;
  })();

  pendingOrderCreations.set(operation, creation);
  try {
    return await creation;
  } finally {
    pendingOrderCreations.delete(operation);
  }
}

/** Lấy nội dung và hash điều khoản dịch vụ cần chấp nhận cho đơn hàng. */
export async function getOrderTerms(id: string): Promise<MobileOrderTerms> {
  return json(await request(`/orders/${encodeURIComponent(id)}/service-terms`));
}

/** Xem trước thông tin và chi phí gia hạn cho một bản quyền. */
export async function getRenewalPreview(licenseId: string): Promise<MobileRenewalPreview> {
  return json(await request(`/orders/renewal-preview/${encodeURIComponent(licenseId)}`));
}

/** Ghi nhận người dùng đã chấp nhận đúng phiên bản và hash điều khoản dịch vụ của đơn hàng. */
export async function acceptServiceTerms(order: MobileOrderDetail, terms: Pick<MobileOrderTerms, 'version' | 'hash'>): Promise<MobileOrderDetail> {
  return json(
      await request(`/orders/${encodeURIComponent(order.id)}/accept-service-terms`, {
      method: 'POST',
      body: JSON.stringify({
        accepted: true,
        version: terms.version,
        hash: terms.hash,
      }),
    }),
  );
}

/** Kiểm tra xem đơn hàng có được phép thử thanh toán lại hay không. */
export async function getPaymentRetryDecision(id: string): Promise<PaymentRetryDecisionDto> {
  return json(await request(`/orders/${encodeURIComponent(id)}/payment-retry`));
}

/** Khởi tạo phiên thanh toán (checkout session / QR) cho đơn hàng. */
export async function createCheckout(id: string): Promise<MobileCheckoutSession> {
  return json(
    await request(`/orders/${encodeURIComponent(id)}/checkout`, { method: 'POST' }),
  );
}

/** Hủy một đơn hàng chưa hoàn tất thanh toán. */
export async function cancelOrder(id: string): Promise<MobileOrderDetail> {
  return json(
    await request(`/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  );
}

/** Lấy lịch sử thanh toán (tùy chọn lọc theo `orderId`). */
export async function listPaymentHistory(options?: {
  orderId?: string;
}): Promise<PaymentHistoryDto[]> {
  return json(await request(buildQueryPath('/payments/history', { orderId: options?.orderId })));
}

/** Lấy một trang lịch sử thanh toán theo phân trang cursor. */
export async function listPaymentHistoryPage(
  params?: CursorPaginationParams & { orderId?: string },
): Promise<CursorPage<PaymentHistoryDto>> {
  return requestCursorPage<PaymentHistoryDto>('/payments/history', {
    orderId: params?.orderId,
    limit: params?.limit,
    cursor: params?.cursor,
  });
}

/** Lấy danh sách bản quyền thuộc tài khoản hiện tại. */
export async function listLicenses(): Promise<MobileLicense[]> {
  return json(await request('/licenses'));
}
/** Lấy thông tin chi tiết một bản quyền theo `id`. */
export async function getLicense(id:string):Promise<MobileLicense> {return json(await request(`/licenses/${encodeURIComponent(id)}`));}

/**
 * Nhận activation key một lần từ server với `Idempotency-Key` (`deliveryId`) lưu trong SecureStore.
 * Lưu khóa cục bộ trước khi gửi xác nhận đã nhận (`ack`) để tránh mất khóa nếu app bị gián đoạn giữa chừng.
 */
export async function retrieveActivationKey(id: string, keyVersion?: number): Promise<ActivationKeyDto> {
  const userId = activeSession?.user.id ?? 'anonymous';
  const intentKey = `emukey_key_delivery_${userId}_${id}_${keyVersion ?? 'current'}`;
  const deliveryId = await SecureStore.getItemAsync(intentKey) ?? Crypto.randomUUID();
  await savePrivateValue(userId, intentKey, deliveryId);
  const result = await json<ActivationKeyDto>(
    await request(`/licenses/${encodeURIComponent(id)}/activation-key/retrieve`, {
      method: 'POST', headers: { 'Idempotency-Key': deliveryId }, body: JSON.stringify({ deliveryId }),
    }),
  );
  if ((activeSession?.user.id ?? 'anonymous') !== userId || (keyVersion !== undefined && result.keyVersion !== keyVersion)) throw new MobileApiError(409);
  const receipt: SavedActivationKey = { ...result, acknowledged: false };
  await savePrivateValue(userId, activationStorageKey(userId, id), JSON.stringify(receipt));
  await acknowledgeSavedKey(userId, id, receipt);
  return result;
}

interface SavedActivationKey { activationKey: string; keyVersion?: number; deliveryId?: string; acknowledged: boolean }
function activationStorageKey(userId: string, licenseId: string): string { return `${ACTIVATION_KEY_PREFIX}${userId}_${licenseId}`; }

/** Gửi xác nhận (`ack`) tới server cho activation key đã lưu cục bộ và đánh dấu `acknowledged = true`. */
async function acknowledgeSavedKey(userId: string, licenseId: string, receipt: SavedActivationKey): Promise<void> {
  if (!receipt.deliveryId || !receipt.keyVersion || receipt.acknowledged) return;
  if ((activeSession?.user.id ?? 'anonymous') !== userId) throw new MobileApiError(401);
  await json(await request(`/licenses/${encodeURIComponent(licenseId)}/activation-key/ack`, {
    method: 'POST', headers: { 'Idempotency-Key': receipt.deliveryId },
    body: JSON.stringify({ deliveryId: receipt.deliveryId, keyVersion: receipt.keyVersion }),
  }));
  await savePrivateValue(userId, activationStorageKey(userId, licenseId), JSON.stringify({ ...receipt, acknowledged: true }));
}

/** Lưu thủ công activation key vào SecureStore cho `licenseId` thuộc người dùng hiện tại. */
export async function storeActivationKey(licenseId: string, key: string): Promise<void> {
  const userId = activeSession?.user.id ?? 'anonymous';
  await savePrivateValue(userId, activationStorageKey(userId, licenseId), JSON.stringify({ activationKey: key, acknowledged: true } satisfies SavedActivationKey));
}

/**
 * Đọc activation key đã lưu trong SecureStore; tự xóa nếu dữ liệu hỏng hoặc lệch `keyVersion`.
 * Nếu bản ghi cũ chưa gửi `ack` thành công, tự động gửi lại xác nhận trước khi trả khóa về.
 */
export async function loadActivationKey(licenseId: string, keyVersion?: number): Promise<string | null> {
  const userId = activeSession?.user.id ?? 'anonymous';
  const storageKey = activationStorageKey(userId, licenseId);
  const raw = await SecureStore.getItemAsync(storageKey);
  if (!raw) return null;
  let receipt: SavedActivationKey;
  try { receipt = JSON.parse(raw) as SavedActivationKey; }
  catch { await SecureStore.deleteItemAsync(storageKey); return null; }
  if (keyVersion !== undefined && receipt.keyVersion !== keyVersion) {
    await SecureStore.deleteItemAsync(storageKey); return null;
  }
  await acknowledgeSavedKey(userId, licenseId, receipt);
  if ((activeSession?.user.id ?? 'anonymous') !== userId) throw new MobileApiError(401);
  return receipt.activationKey;
}

/**
 * Yêu cầu xác minh hành động nhạy cảm trên bản quyền (xoay khóa, thu hồi thiết bị, khôi phục khóa).
 * Lưu lại trạng thái chờ vào SecureStore để `RootNavigator` tự điều hướng lại màn bản quyền khi quay về app.
 */
export async function requestLicensingActionVerification(licenseId: string, action: 'ROTATE_KEY' | 'REVOKE_DEVICE' | 'REMOTE_REVOKE_DEVICE' | 'KEY_RECOVERY', deviceId?: string): Promise<{ accepted: boolean }> {
  const userId = activeSession?.user.id ?? 'anonymous';
  const license = await getLicense(licenseId);
  await savePrivateValue(userId, `emukey_pending_license_action_${userId}`, JSON.stringify({ licenseId, action, deviceId, keyVersion: license.keyVersion, createdAt: Date.now() }));
  return json(await request('/licenses/action-verification', { method: 'POST', body: JSON.stringify({ action, ...(deviceId ? { deviceId } : {}), licenseId }) }));
}

/**
 * Kiểm tra hành động bản quyền đang chờ xác minh (hết hạn sau 24 giờ) và đối chiếu trạng thái thực tế từ server.
 * Tự xóa intent khỏi SecureStore khi hành động đã hoàn tất (tăng `keyVersion` hoặc thiết bị đã `REVOKED`).
 */
export async function pendingLicensingAction(): Promise<{ licenseId: string } | null> {
  if (!activeSession) return null;
  const userId = activeSession.user.id;
  const key = `emukey_pending_license_action_${userId}`;
  const raw = await SecureStore.getItemAsync(key);
  if (!raw) return null;
  const intent = JSON.parse(raw) as { licenseId: string; deviceId?: string; action: string; keyVersion: number; createdAt: number };
  if (intent.createdAt + 86_400_000 < Date.now()) { await SecureStore.deleteItemAsync(key); return null; }
  const license = await getLicense(intent.licenseId);
  if (activeSession?.user.id !== userId) return null;
  let completed = license.keyVersion > intent.keyVersion;
  if (intent.deviceId) completed = (await listDevices(intent.licenseId)).some((device) => device.id === intent.deviceId && device.status === 'REVOKED');
  if (completed) await SecureStore.deleteItemAsync(key);
  return { licenseId: intent.licenseId };
}

/** Cập nhật tên hiển thị cho thiết bị đã kích hoạt trong một bản quyền. */
export async function updateDeviceMetadata(licenseId: string, deviceId: string, displayName: string): Promise<LicenseDeviceDto> {
  return json(await request(`/licenses/${encodeURIComponent(licenseId)}/devices/${encodeURIComponent(deviceId)}`, {
    method: 'PATCH', body: JSON.stringify({ displayName }),
  }));
}

/** Tra cứu trạng thái thực thi bất đồng bộ của một lệnh bản quyền (xoay khóa / khôi phục khóa). */
export async function getCommandStatus(commandId: string): Promise<Phase6CommandStatusDto> {
  return json(await request(`/commands/${encodeURIComponent(commandId)}`));
}

/** Lấy danh sách thiết bị đang gắn với một bản quyền. */
export async function listDevices(licenseId: string): Promise<MobileDevice[]> {
  return json(await request(`/licenses/${encodeURIComponent(licenseId)}/devices`));
}

/** Yêu cầu server tạo challenge để thiết bị ký bằng private key secp256k1 khi kích hoạt hoặc xác thực. */
export async function createActivationChallenge(input: ActivationChallengeDto, authenticated = true): Promise<DeviceChallengeDto> {
  return json(await request('/activations/challenge', { method: 'POST', body: JSON.stringify(input) }, authenticated));
}

/** Thu hồi thiết bị hiện tại gắn với bản quyền (có chữ ký xác thực từ thiết bị). */
export async function revokeDevice(licenseId: string, deviceId: string, input: RevokeDeviceDto): Promise<LicenseDeviceDto> {
  return json(await request(`/licenses/${encodeURIComponent(licenseId)}/devices/${encodeURIComponent(deviceId)}/revoke`, { method: 'POST', body: JSON.stringify(input) }));
}

/** Thu hồi thiết bị từ xa bằng `actionToken` xác minh email và mật khẩu hiện tại. */
export async function remoteRevokeDevice(licenseId: string, deviceId: string, input: { actionToken: string; currentPassword: string }): Promise<LicenseDeviceDto> {
  return json(await request(`/licenses/${encodeURIComponent(licenseId)}/devices/${encodeURIComponent(deviceId)}/remote-revoke`, { method: 'POST', body: JSON.stringify(input) }));
}

/** Khởi tạo lệnh xoay (rotate) activation key cho bản quyền. */
export async function rotateActivationKey(licenseId: string, input: RotateActivationKeyDto): Promise<Phase6CommandDto> {
  return json(await request(`/licenses/${encodeURIComponent(licenseId)}/activation-key/rotate`, { method: 'POST', body: JSON.stringify(input) }));
}

/** Khởi tạo lệnh khôi phục activation key khi bị mất bằng `actionToken` và mật khẩu hiện tại. */
export async function recoverActivationKey(licenseId: string, input: { actionToken: string; currentPassword: string }): Promise<Phase6CommandDto> {
  return json(await request(`/licenses/${encodeURIComponent(licenseId)}/activation-key/recover`, { method: 'POST', body: JSON.stringify(input) }));
}

/** Tra cứu xác thực công khai một bản quyền theo `publicId` (không cần đăng nhập). */
export async function verifyPublicLicense(
  publicId: string,
): Promise<PublicLicenseVerificationDto> {
  return json(
    await request(`/public/licenses/${encodeURIComponent(publicId)}/verify`, {}, false),
  );
}

/** Lấy danh sách hội thoại hỗ trợ của khách hàng. */
export async function listConversations(): Promise<MobileConversation[]> {
  return json(await request('/conversations'));
}

/** Lấy thông tin chi tiết một hội thoại hỗ trợ. */
export async function getConversation(conversationId: string): Promise<MobileConversation> {
  return json(await request(`/conversations/${encodeURIComponent(conversationId)}`));
}

/** Lấy toàn bộ tin nhắn trong một hội thoại hỗ trợ. */
export async function listConversationMessages(conversationId: string): Promise<MobileConversationMessage[]> {
  return json(await request(`/conversations/${encodeURIComponent(conversationId)}/messages`));
}

/** Lấy một trang tin nhắn hội thoại theo phân trang cursor. */
export async function listConversationMessagesPage(
  conversationId: string,
  params?: CursorPaginationParams,
): Promise<CursorPage<MobileConversationMessage>> {
  return requestCursorPage<MobileConversationMessage>(
    `/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      limit: params?.limit,
      cursor: params?.cursor,
    },
  );
}

/** Đóng hội thoại hỗ trợ hiện tại. */
export async function closeConversation(conversationId: string): Promise<MobileConversation> {
  return json(
    await request(`/conversations/${encodeURIComponent(conversationId)}/close`, {
      method: 'POST',
    }),
  );
}

/** Tạo mới hội thoại hỗ trợ (chấp nhận tiêu đề đơn giản kèm `orderId` hoặc DTO đầy đủ). */
export async function createConversation(
  titleOrInput: string | CreateConversationDto = 'Hội thoại hỗ trợ',
  orderId?: string,
): Promise<MobileConversation> {
  const payload: CreateConversationDto =
    typeof titleOrInput === 'string'
      ? {
          contextType: orderId ? 'ORDER' : 'GENERAL',
          ...(orderId ? { contextId: orderId } : {}),
          title: titleOrInput,
        }
      : titleOrInput;
  return json(
    await request('/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

/** Gửi thêm một tin nhắn từ khách hàng vào hội thoại với `clientMessageId` chống trùng lặp. */
export async function appendConversationMessage(conversationId: string, clientMessageId: string, content: string): Promise<{ serverSequence: number; content: string }> {
  return json(await request(`/conversations/${encodeURIComponent(conversationId)}/messages`, { method: 'POST', body: JSON.stringify({ clientMessageId, content }) }));
}

/** Gửi câu hỏi tới trợ lý AI trong ngữ cảnh một hội thoại đã tạo. */
export async function askConversationAi(conversationId: string, question: string, clientMessageId?: string): Promise<AiAnswerDto> {
  return json(await request(`/conversations/${encodeURIComponent(conversationId)}/ai-ask`, { method: 'POST', body: JSON.stringify({ question, ...(clientMessageId ? { clientMessageId } : {}) }) }));
}

/** Chuyển hội thoại từ chế độ AI sang chờ nhân viên hỗ trợ xử lý. */
export async function requestConversationSupport(conversationId: string, reason: string): Promise<MobileConversation> {
  return json(
    await request(`/conversations/${encodeURIComponent(conversationId)}/request-support`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  );
}

/** Hỏi trợ lý AI công khai dành cho khách chưa đăng nhập. */
export async function askPublicAi(input: PublicAiAskDto): Promise<PublicAiAnswerDto> {
  return json(
    await request('/public/assistant/ask', { method: 'POST', body: JSON.stringify(input) }, false),
  );
}

/** Tìm kiếm và lọc danh sách tài liệu trợ giúp công khai. */
export async function listPublicKnowledgeDocuments(params: {
  search?: string;
  tag?: string;
  productId?: string;
  page?: number;
  limit?: number;
} = {}): Promise<PublicKnowledgeListResponseDto> {
  const searchParams = new URLSearchParams();
  if (params.search?.trim()) searchParams.set('search', params.search.trim());
  if (params.tag?.trim() && params.tag.trim() !== 'Tất cả') searchParams.set('tag', params.tag.trim());
  if (params.productId) searchParams.set('productId', params.productId);
  if (params.page) searchParams.set('page', String(params.page));
  if (params.limit) searchParams.set('limit', String(params.limit));
  const qs = searchParams.toString();
  return json(await request(`/knowledge/public/documents${qs ? `?${qs}` : ''}`, {}, false));
}

/** Lấy nội dung chi tiết một tài liệu trợ giúp công khai theo `id`. */
export async function getPublicKnowledgeDocument(id: string): Promise<PublicKnowledgeDetailDto> {
  return json(await request(`/knowledge/public/documents/${encodeURIComponent(id)}`, {}, false));
}

/** Lấy danh sách thông báo của người dùng kèm hỗ trợ phân trang cursor. */
export async function listNotifications(cursor?: string, limit = 20): Promise<MobileNotificationPage | MobileNotification[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  return json(await request(`/notifications?${params.toString()}`));
}

/** Đánh dấu một thông báo đã đọc trên server. */
export async function markNotificationRead(notificationId: string): Promise<MobileNotification> {
  return json(await request(`/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'POST' }));
}

/** Đăng ký push token với backend và lưu lại trong SecureStore để dọn dẹp khi đổi token hoặc đăng xuất. */
export async function registerPushToken(token: string, provider: 'FCM' | 'EXPO'): Promise<void> {
  await json<void>(await request('/notifications/push-tokens', { method: 'POST', body: JSON.stringify({ provider, token }) }));
  await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
}

/** Gỡ bỏ một push token đã đăng ký khỏi backend. */
export async function removePushToken(token: string): Promise<void> {
  await json<void>(await request('/notifications/push-tokens/remove', { method: 'POST', body: JSON.stringify({ token }) }));
}

// Native tokens from Expo Notifications are FCM on Android, APNs on iOS.
// The installed backend adapter supports FCM; never label an APNs token as FCM.
/**
 * Xin quyền thông báo trên Android, đăng ký FCM push token và lắng nghe khi token xoay vòng.
 * Dùng `pushRegistrationGeneration` để hủy đăng ký cũ khi phiên thay đổi; lỗi thiết lập không làm gián đoạn truy cập tài khoản.
 */
export function observeDevicePushTokens(): () => void {
  const generation = ++pushRegistrationGeneration;
  let subscription: { remove(): void } | undefined;
  const active = () => generation === pushRegistrationGeneration;
  const register = (token: string) => {
    pushRegistrationWork = pushRegistrationWork.catch(() => undefined).then(async () => {
      if (!active()) return;
      const previous = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
      if (!active()) return;
      if (previous && previous !== token) await removePushToken(previous);
      if (active()) await registerPushToken(token, 'FCM');
    });
    void pushRegistrationWork.catch(() => undefined);
  };
  void (async () => {
    const { Platform } = await import('react-native');
    if (Platform.OS !== 'android' || !active()) return;
    const notifications = await import('expo-notifications');
    await notifications.setNotificationChannelAsync('default', { name: 'EmuKey', importance: notifications.AndroidImportance.DEFAULT });
    const existing = await notifications.getPermissionsAsync();
    if (!active()) return;
    const permission = existing.granted ? existing : await notifications.requestPermissionsAsync();
    if (!permission.granted || !active()) return;
    const token = await notifications.getDevicePushTokenAsync();
    if (!active()) return;
    register(String(token.data));
    subscription = notifications.addPushTokenListener((next) => { if (active()) register(String(next.data)); });
  })().catch(() => { /* Push setup must not block account access; retried on next login. */ });
  return () => { if (active()) pushRegistrationGeneration += 1; subscription?.remove(); };
}

/**
 * Lắng nghe sự kiện người dùng chạm vào push notification (cả lúc đang mở app lẫn cold-start) và gọi `onNotification`.
 * Chỉ chuyển tiếp `notificationId` đúng định dạng UUID và xóa phản hồi cuối sau khi đã xử lý.
 */
export function observeNotificationResponses(onNotification:(id:string)=>void):()=>void {
  let active=true;
  let subscription:{remove():void}|undefined;
  void import('expo-notifications').then(async (notifications)=>{
    const handle=(response:import('expo-notifications').NotificationResponse|null)=>{
      const id=response?.notification.request.content.data?.notificationId;
      if (active && typeof id==='string' && /^[0-9a-f-]{36}$/i.test(id)) onNotification(id);
    };
    if (!active) return;
    subscription=notifications.addNotificationResponseReceivedListener(handle);
    handle(await notifications.getLastNotificationResponseAsync());
    if (active) await notifications.clearLastNotificationResponseAsync();
  }).catch(()=>undefined);
  return ()=>{active=false;subscription?.remove();};
}

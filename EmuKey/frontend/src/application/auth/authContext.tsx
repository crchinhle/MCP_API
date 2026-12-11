/**
 * Tầng application (module auth): quản lý vòng đời phiên đăng nhập, access token trong bộ nhớ,
 * đồng bộ đăng xuất/refresh đa tab, HTTP client (`api`, `requestJson`, `getPage`) và `AuthProvider`.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type CustomerType = 'BUSINESS' | 'INDIVIDUAL' | 'STUDENT';
export type AuthUser = { id: string; email: string; displayName: string; role: string; status: string; customerType?: CustomerType | null; emailVerifiedAt?: string | null; phone?: string | null; address?: string | null; organizationName?: string | null };
export type RegisterInput = { customerType: CustomerType; displayName: string; email: string; password: string };
export type ProfileInput = { displayName: string; phone?: string; address?: string; organizationName?: string };
const API_URL = (import.meta.env as Record<string, string | undefined>).VITE_API_URL ?? '/api/v1';
// Readiness, catalog and first-query paths can cross a cold database/RPC start;
// avoid treating a slow but healthy request as an expired authentication session.
const REQUEST_TIMEOUT_MS = 10_000;
const UNAUTHORIZED_EVENT = 'emukey:session-expired';
const LOGOUT_INTENT_KEY = 'emukey:logged-out';
const AUTH_CHANNEL = 'emukey-auth';
const REFRESH_LOCK_KEY = 'emukey:refresh-lock';
const REFRESH_LOCK_TTL_MS = REQUEST_TIMEOUT_MS + 5_000;
const AUTH_TAB_ID = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random()}`;
// Lưu access token thuần trong bộ nhớ (không lưu localStorage) để giảm rủi ro XSS;
// refresh token nằm ở HttpOnly cookie do backend quản lý.
let accessToken: string | null = null;
export type RefreshResult =
  | { kind: 'success'; accessToken: string; user: AuthUser | undefined }
  | { kind: 'invalid'; stale?: boolean }
  | { kind: 'transient'; error?: unknown };
// Promise dùng chung để gộp các yêu cầu refresh đồng thời trong cùng một tab,
// kết hợp `authGeneration` để hủy kết quả refresh trễ sau khi đăng nhập mới hoặc đăng xuất.
let refreshPromise: Promise<RefreshResult> | null = null;
let authGeneration = 0;
let refreshRequest: { generation: number; id: string } | null = null;
let authChannel: BroadcastChannel | null | undefined;
let authStorageListenerInstalled = false;
/** Thực thi thao tác storage an toàn, bỏ qua lỗi khi trình duyệt chặn storage (chế độ ẩn danh). */
function storageSafe(action: () => void): boolean {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}
/** Đọc cờ ý định đã đăng xuất để không tự động gọi refresh lại phiên sau khi người dùng chủ động logout. */
function readLogoutIntent(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  let value: string | null = null;
  storageSafe(() => {
    value = window.localStorage.getItem(LOGOUT_INTENT_KEY);
  });
  return value === '1';
}
function writeLogoutIntent(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  storageSafe(() => window.localStorage.setItem(LOGOUT_INTENT_KEY, '1'));
}
function clearLogoutIntent(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  storageSafe(() => window.localStorage.removeItem(LOGOUT_INTENT_KEY));
}
/** Khởi tạo (lười) kênh `BroadcastChannel` để đồng bộ tín hiệu đăng xuất/hết phiên giữa các tab cùng origin. */
function authChannelInstance(): BroadcastChannel | null {
  if (authChannel !== undefined) return authChannel;
  if (typeof BroadcastChannel === 'undefined') {
    authChannel = null;
    return authChannel;
  }
  try {
    authChannel = new BroadcastChannel(AUTH_CHANNEL);
  } catch {
    authChannel = null;
  }
  if (authChannel) {
    authChannel.onmessage = (event: MessageEvent<{ type?: unknown }>) => {
      const type = event.data && typeof event.data === 'object' ? event.data.type : undefined;
      if (type === 'LOGOUT' || type === 'SESSION_INVALID') {
        applyRemoteLogout();
      }
    };
  }
  return authChannel;
}
/** Phát tín hiệu trạng thái phiên sang các tab khác qua BroadcastChannel và fallback `localStorage`. */
function postAuthSignal(type: 'LOGOUT' | 'SESSION_INVALID' | 'SESSION_REFRESHED'): void {
  try {
    authChannelInstance()?.postMessage({ type });
  } catch {
    // Cross-tab messaging is best effort; local auth state is authoritative.
  }
  // Touch the same key so tabs without BroadcastChannel still learn about
  // explicit sign-out through the storage event. The stored value itself is
  // only the signal type and timestamp; it never contains a credential.
  if (type === 'LOGOUT' || type === 'SESSION_INVALID') {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.setItem(AUTH_CHANNEL, `${type}:${Date.now()}`);
    } catch {
      // storage can fail in privacy mode; BroadcastChannel or local timeout
      // still applies on the tab that initiated the action.
    }
  }
}
/** Đăng ký listener sự kiện `storage` một lần duy nhất làm fallback đồng bộ logout cho trình duyệt không có BroadcastChannel. */
function ensureStorageAuthListener(): void {
  if (authStorageListenerInstalled || typeof window === 'undefined') return;
  authStorageListenerInstalled = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== AUTH_CHANNEL || typeof event.newValue !== 'string') return;
    if (event.newValue.startsWith('LOGOUT') || event.newValue.startsWith('SESSION_INVALID')) {
      applyRemoteLogout();
    }
  });
}
/** Tăng `authGeneration` để vô hiệu hóa mọi kết quả refresh/login đang bay trước đó. */
function invalidateAuthOperations(): void {
  authGeneration += 1;
  refreshRequest = null;
}
// Cross-tab refresh coordination. navigator.locks is the preferred primitive;
// the localStorage lease is a best-effort fallback for browsers without it.
// Neither path transfers a token: the lock only serialises who may call
// POST /auth/refresh, because the refresh cookie rotates once per use and a
// concurrent replay would revoke the whole session family.
/**
 * Khóa đồng bộ thao tác refresh token giữa nhiều tab bằng Web Locks API (`navigator.locks`),
 * fallback sang lease trên `localStorage` để tránh xoay vòng refresh cookie trùng lặp làm thu hồi cả chuỗi phiên.
 */
async function withRefreshLock<T>(task: () => Promise<T>, fallback: T): Promise<T> {
  const lockManager = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { locks?: { request: <R>(name: string, callback: () => Promise<R>) => Promise<R> } }).locks
    : undefined;
  if (lockManager?.request) return lockManager.request('emukey-auth-refresh', task);
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  const deadline = Date.now() + REFRESH_LOCK_TTL_MS;
  let acquired = false;
  while (!acquired && Date.now() < deadline) {
    try {
      const now = Date.now();
      const raw = window.localStorage.getItem(REFRESH_LOCK_KEY);
      const held = raw ? JSON.parse(raw) as { expiresAt?: number; id?: string } : null;
      if (typeof held?.expiresAt !== 'number' || held.expiresAt <= now) {
        const lease = { expiresAt: now + REFRESH_LOCK_TTL_MS, id: AUTH_TAB_ID };
        window.localStorage.setItem(REFRESH_LOCK_KEY, JSON.stringify(lease));
        // Allow a competing tab's claim to win before verifying ownership.
        await new Promise((resolve) => setTimeout(resolve, 50));
        const confirmed = JSON.parse(window.localStorage.getItem(REFRESH_LOCK_KEY) ?? 'null') as { expiresAt?: number; id?: string } | null;
        acquired = confirmed?.id === lease.id && confirmed.expiresAt === lease.expiresAt;
      }
    } catch {
      return fallback;
    }
    if (!acquired) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!acquired) return fallback;
  try {
    return await task();
  } finally {
    try {
      const raw = window.localStorage.getItem(REFRESH_LOCK_KEY);
      const held = raw ? JSON.parse(raw) as { id?: string } : null;
      if (held?.id === AUTH_TAB_ID) window.localStorage.removeItem(REFRESH_LOCK_KEY);
    } catch {
      // Ignore cleanup failures; the lease expires on its own.
    }
  }
}
/** Áp dụng trạng thái đăng xuất nhận từ tab khác: xóa token bộ nhớ, vô hiệu tác vụ đang chạy và bắn sự kiện hết phiên. */
function applyRemoteLogout(): void {
  // Never trust the message payload beyond this signal type: tokens must
  // never traverse BroadcastChannel or localStorage.
  writeLogoutIntent();
  invalidateAuthOperations();
  accessToken = null;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
  }
}

/** Lớp lỗi chuẩn hóa cho các phản hồi HTTP không thành công từ API, kèm `code`, `status`, `traceId` và `retryAfterSeconds`. */
export class ApiRequestError extends Error {
  readonly code: string | undefined;
  readonly status: number;
  readonly traceId: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code?: string, message?: string, traceId?: string, retryAfterSeconds?: number) {
    super(message ?? `API request failed (${status})`);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
    this.traceId = traceId;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Trích xuất `code`, `message`, `traceId` từ cấu trúc lỗi trả về của API (hỗ trợ cả dạng bọc `{ error }` và phẳng). */
function readErrorEnvelope(body: unknown): { code: string | undefined; message: string | undefined; traceId: string | undefined } {
  const envelope = body && typeof body === 'object' && 'error' in body
    ? (body as { error?: unknown }).error
    : body;
  const error = envelope && typeof envelope === 'object'
    ? envelope as { code?: unknown; message?: unknown; traceId?: unknown }
    : {};
  return {
    code: typeof error.code === 'string' ? error.code : undefined,
    message: typeof error.message === 'string' ? error.message : undefined,
    traceId: typeof error.traceId === 'string' ? error.traceId : undefined,
  };
}

// AUTH-01: only a confirmed refresh 401 invalidates the session;
// offline, timeout and 5xx failures keep the current user and surface a retry.
/** Đánh dấu phiên đã hết hạn trên tab hiện tại và phát tín hiệu đồng bộ sang các tab khác. */
function notifySessionExpired(): void {
  writeLogoutIntent();
  invalidateAuthOperations();
  accessToken = null;
  postAuthSignal('SESSION_INVALID');
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
  }
}

/**
 * Làm mới phiên đăng nhập bằng refresh cookie (`POST /auth/refresh`) dưới khóa đa tab.
 * Phân loại rõ kết quả `success`, `invalid` (401 thật sự) và `transient` (lỗi mạng/5xx) để tránh đăng xuất nhầm.
 */
async function refreshSession(): Promise<RefreshResult> {
  if (readLogoutIntent()) return { kind: 'invalid' };
  if (refreshPromise) return refreshPromise;
  const captured = authGeneration;
  refreshPromise = (async (): Promise<RefreshResult> => {
    let outcome: RefreshResult;
    try {
      outcome = await withRefreshLock(async () => {
        if (captured !== authGeneration) return { kind: 'invalid', stale: true } as const;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
          if (refreshRequest?.generation !== captured) {
            const bytes = crypto.getRandomValues(new Uint8Array(16));
            const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
            refreshRequest = { generation: captured, id };
          }
          const headers = new Headers({
            'content-type': 'application/json',
            'X-Refresh-Request-Id': refreshRequest.id,
          });
          const response = await fetch(`${API_URL}/auth/refresh`, {
            method: 'POST',
            headers,
            credentials: 'include',
            signal: controller.signal,
          });
          if (response.status === 401) return { kind: 'invalid' as const };
          if (response.status >= 500 && response.status < 600) return { kind: 'transient' as const, error: `HTTP ${response.status}` };
          if (!response.ok) return { kind: 'transient' as const, error: `HTTP ${response.status}` };
          const result = await response.json() as { accessToken?: string; user?: AuthUser };
          if (typeof result.accessToken !== 'string') return { kind: 'transient' as const, error: 'Malformed refresh response' };
          postAuthSignal('SESSION_REFRESHED');
          return { kind: 'success' as const, accessToken: result.accessToken, user: result.user };
        } catch (error) {
          return { kind: 'transient' as const, error };
        } finally {
          clearTimeout(timeout);
        }
      }, { kind: 'transient', error: 'Refresh coordination unavailable' });
    } catch (error) {
      outcome = { kind: 'transient', error };
    }
    // A late response is discarded instead of being applied to a newer login
    // or to a tab that explicitly logged out while refresh was in flight.
    if (captured !== authGeneration) return { kind: 'invalid', stale: true };
    if (outcome.kind !== 'transient') refreshRequest = null;
    return outcome;
  })().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

/**
 * Wrapper `fetch` cốt lõi: tự gắn `Authorization: Bearer`, `credentials: 'include'`, timeout 10s,
 * và tự động refresh + retry đúng 1 lần khi gặp 401 (trả 503 tạm thời nếu refresh gặp lỗi mạng/server).
 */
export async function api(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  // Refresh is cookie-based; sending an expired bearer token makes the API
  // reject an otherwise valid rotated refresh session before it can recover.
  if (accessToken && path !== '/auth/refresh') headers.set('authorization', `Bearer ${accessToken}`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      cache: 'no-store',
      headers,
      credentials: 'include',
      signal: init.signal ?? controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  // AUTH-09: an authenticated 403 means "wrong role/permission", never "log in".
  if (response.status === 403 && accessToken) return response;
  if (response.status === 401 && retry && path !== '/auth/refresh') {
    const outcome = await refreshSession();
    if (outcome.kind === 'success') {
      accessToken = outcome.accessToken;
      return api(path, init, false);
    }
    if (outcome.kind === 'invalid' && !outcome.stale) {
      notifySessionExpired();
    }
    if (outcome.kind === 'transient') {
      return new Response(JSON.stringify({ error: { code: 'SESSION_CHECK_UNAVAILABLE', message: 'Session refresh is temporarily unavailable.' } }), {
        headers: { 'content-type': 'application/json' },
        status: 503,
        statusText: 'Session refresh unavailable',
      });
    }
  }
  return response;
}

/** Đọc header `Retry-After` (tính theo giây) để hiển thị thời gian chờ khi gặp lỗi 429 rate limit. */
function parseRetryAfter(response: Response): number | undefined {
  const header = response.headers?.get?.('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export interface PageResult<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PageParams {
  limit?: number;
  cursor?: string | null;
  [key: string]: string | number | boolean | null | undefined;
}

/**
 * Gọi API danh sách phân trang theo cursor: ghép `params` vào query string, ném `ApiRequestError` nếu lỗi
 * và đọc con trỏ trang kế tiếp từ header `X-Next-Cursor`.
 */
export async function getPage<T>(
  path: string,
  params?: PageParams,
  init: RequestInit = {},
): Promise<PageResult<T>> {
  const [pathname = path, existingQuery] = path.split('?');
  const search = new URLSearchParams(existingQuery ?? '');
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') {
        search.set(key, String(value));
      }
    }
  }
  const queryString = search.toString();
  const fullPath = queryString ? `${pathname}?${queryString}` : pathname;
  const requestInit = init.method ? { ...init, method: 'GET' } : init;
  const response = await api(fullPath, requestInit);
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const { code, message, traceId } = readErrorEnvelope(body);
    throw new ApiRequestError(response.status, code, message, traceId, parseRetryAfter(response));
  }
  const items = response.status === 204 ? [] : ((await response.json()) as T[]);
  const rawCursor = response.headers?.get?.('x-next-cursor') ?? response.headers?.get?.('X-Next-Cursor') ?? null;
  const nextCursor = rawCursor && rawCursor.trim() !== '' ? rawCursor : null;
  return { items, nextCursor };
}

/** Gọi API và parse JSON; tự động ném `ApiRequestError` khi HTTP không ok và trả `undefined` với HTTP 204. */
export async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await api(path, init);
  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const { code, message, traceId } = readErrorEnvelope(body);
    throw new ApiRequestError(response.status, code, message, traceId, parseRetryAfter(response));
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

/** Ánh xạ lỗi API (`ApiRequestError`) sang thông báo tiếng Việt thân thiện với người dùng theo mã HTTP, có `fallback`. */
export function describeApiError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiRequestError)) return fallback;
  if (error.status === 401) return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
  if (error.status === 403) return error.message || 'Bạn không có quyền thực hiện thao tác này.';
  if (error.status === 400) return error.message || 'Dữ liệu chưa hợp lệ.';
  if (error.status === 404) return error.message || 'Không tìm thấy dữ liệu yêu cầu.';
  if (error.status === 409) return error.message || 'Thao tác xung đột với trạng thái hiện tại.';
  if (error.status === 429) return error.message || 'Quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.';
  if (error.status >= 500) return 'Máy chủ đang gặp sự cố. Vui lòng thử lại sau.';
  return error.message || fallback;
}
type AuthValue = {
  user: AuthUser | null;
  loading: boolean;
  sessionCheckError: boolean;
  retrySessionCheck: () => void;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (input: RegisterInput) => Promise<void>;
  verifyEmail: (token: string) => Promise<void>;
  resendVerification: (email: string) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  resetPassword: (token: string, password: string) => Promise<void>;
  updateProfile: (input: ProfileInput) => Promise<AuthUser>;
  logout: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
};
const Context = createContext<AuthValue | null>(null);
interface AuthProviderProps {
  readonly children: ReactNode;
  readonly initialUser?: AuthUser | null;
  readonly skipBootstrap?: boolean;
}

/**
 * Provider quản lý trạng thái xác thực toàn ứng dụng: tự khôi phục phiên lúc khởi động (bootstrap),
 * lắng nghe sự kiện hết phiên và cung cấp các thao tác đăng nhập, đăng ký, xác minh email, đổi mật khẩu, đăng xuất.
 */
export function AuthProvider({ children, initialUser, skipBootstrap = false }: AuthProviderProps) {
  const [user, setUser] = useState<AuthUser | null>(initialUser ?? null);
  const [loading, setLoading] = useState(!skipBootstrap);
  const [sessionCheckError, setSessionCheckError] = useState(false);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);

  useEffect(() => {
    ensureStorageAuthListener();
    authChannelInstance();
  }, []);

  useEffect(() => {
    if (skipBootstrap) return;
    let active = true;
    const captured = authGeneration;
    setLoading(true);
    setSessionCheckError(false);
    if (readLogoutIntent()) {
      accessToken = null;
      setUser(null);
      setLoading(false);
      return () => { active = false; };
    }
    void refreshSession().then((result) => {
      if (!active || captured !== authGeneration) return;
      if (result.kind === 'success') {
        accessToken = result.accessToken;
        if (result.user) setUser(result.user);
      } else if (result.kind === 'invalid' && !result.stale) {
        notifySessionExpired();
        setUser(null);
      } else if (result.kind === 'transient') {
        setSessionCheckError(true);
      }
    }).finally(() => {
      // Logout or a cross-tab invalidation may advance the generation while the
      // request is pending; the late result is ignored, but bootstrap must still
      // leave its loading state so the logged-out UI can render.
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [bootstrapAttempt, skipBootstrap]);

  useEffect(() => {
    const handleExpiry = () => {
      accessToken = null;
      setUser(null);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(UNAUTHORIZED_EVENT, handleExpiry);
      return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleExpiry);
    }
  }, []);

  const retrySessionCheck = useCallback(() => {
    setBootstrapAttempt((attempt) => attempt + 1);
  }, []);
  const post = useCallback(async (path: string, body: object) => {
    const response = await api(path, { method: 'POST', body: JSON.stringify(body) }, false);
    if (!response.ok) {
      let payload: unknown;
      try { payload = await response.json(); } catch { payload = undefined; }
      const { code, message, traceId } = readErrorEnvelope(payload);
      throw new ApiRequestError(response.status, code, message, traceId);
    }
  }, []);
  const login = useCallback(async (email: string, password: string) => {
    const operationGeneration = ++authGeneration;
    const response = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: email.trim(), password }) }, false);
    if (!response.ok) {
      let payload: unknown;
      try { payload = await response.json(); } catch { payload = undefined; }
      const { code, message, traceId } = readErrorEnvelope(payload);
      throw new ApiRequestError(response.status, code, message, traceId);
    }
    const result = await response.json() as { accessToken: string; user: AuthUser };
    if (operationGeneration !== authGeneration) throw new Error('Authentication operation was superseded.');
    clearLogoutIntent();
    accessToken = result.accessToken;
    setUser(result.user);
    return result.user;
  }, []);
  const register = useCallback((input: RegisterInput) => post('/auth/register', {
    customerType: input.customerType,
    displayName: input.displayName,
    email: input.email.trim(),
    password: input.password,
  }), [post]);
  const verifyEmail = useCallback((token: string) => post('/auth/verify-email', { token }), [post]);
  const resendVerification = useCallback((email: string) => post('/auth/resend-verification', { email: email.trim() }), [post]);
  const forgotPassword = useCallback((email: string) => post('/auth/forgot-password', { email }), [post]);
  const resetPassword = useCallback((token: string, password: string) => post('/auth/reset-password', { token, password }), [post]);
  const updateProfile = useCallback(async (input: ProfileInput) => {
    const updated = await requestJson<AuthUser>('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    setUser(updated);
    return updated;
  }, []);
  const logout = useCallback(async () => {
    writeLogoutIntent();
    invalidateAuthOperations();
    accessToken = null;
    setUser(null);
    postAuthSignal('LOGOUT');
    try {
      await api('/auth/logout', { method: 'POST' }, false);
    } catch {
      // The local intent remains authoritative when the server is offline.
    }
  }, []);
  const value = useMemo<AuthValue>(() => ({
    user,
    loading,
    sessionCheckError,
    retrySessionCheck,
    login,
    register,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    updateProfile,
    logout,
    setUser,
  }), [
    user,
    loading,
    sessionCheckError,
    retrySessionCheck,
    login,
    register,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    updateProfile,
    logout,
  ]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
/** Hook lấy AuthContext bắt buộc; ném lỗi nếu gọi bên ngoài `AuthProvider`. */
export function useAuth() { const value = useContext(Context); if (!value) throw new Error('AuthProvider is required'); return value; }
/** Hook lấy AuthContext tùy chọn, trả về `null` nếu không nằm trong `AuthProvider` (hữu ích cho các query dùng chung). */
export function useOptionalAuth() { return useContext(Context); }

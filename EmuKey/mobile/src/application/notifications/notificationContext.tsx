// Quản lý ngữ cảnh thông báo khách hàng: tải phân trang, polling định kỳ, đồng bộ số chưa đọc và đánh dấu đã đọc ở tầng application.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import {
  listNotifications,
  markNotificationRead,
  type MobileNotification,
  type MobileNotificationPage,
} from '../../infrastructure/api/client';
import { useCustomerSession } from '../auth/useCustomerSession';
import { describeRequestError } from '../requestError';

// Chu kỳ polling thông báo mới (15 giây) khi ứng dụng đang mở trên foreground.
const POLL_INTERVAL_MS = 15_000;

export interface NotificationContextValue {
  readonly items: readonly MobileNotification[];
  readonly unreadCount: number;
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
  readonly loadMoreError: string | null;
  readonly readError: string | null;
  readonly refresh: () => Promise<void>;
  readonly loadMore: () => Promise<void>;
  readonly markRead: (notificationId: string) => Promise<void>;
  readonly clearReadError: () => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

/** Chuẩn hóa phản hồi API (mảng cũ hoặc trang có cursor) về cùng cấu trúc `MobileNotificationPage`. */
function normalizePage(
  result: MobileNotificationPage | MobileNotification[],
): MobileNotificationPage {
  if (Array.isArray(result)) {
    return {
      items: result,
      nextCursor: null,
      unreadCount: result.filter((item) => !item.isRead).length,
    };
  }
  return result;
}

/** Loại bỏ thông báo trùng `id` nhưng vẫn giữ nguyên thứ tự xuất hiện đầu tiên. */
function dedupById(items: readonly MobileNotification[]): MobileNotification[] {
  const seen = new Set<string>();
  const out: MobileNotification[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** So sánh sâu danh sách thông báo để tránh re-render không cần thiết sau mỗi lượt polling. */
function notificationsEqual(
  left: readonly MobileNotification[],
  right: readonly MobileNotification[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.content !== b.content ||
      a.isRead !== b.isRead ||
      a.createdAt !== b.createdAt ||
      a.readAt !== b.readAt ||
      (a.target?.kind ?? null) !== (b.target?.kind ?? null) ||
      (a.target?.id ?? null) !== (b.target?.id ?? null)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Provider quản lý danh sách thông báo theo tài khoản đang đăng nhập, tự reset khi đổi người dùng,
 * polling nền và cung cấp các thao tác làm mới, tải thêm, đánh dấu đã đọc.
 */
export function NotificationProvider({ children }: { readonly children: ReactNode }) {
  const { user, isAuthenticated } = useCustomerSession();
  const userId = isAuthenticated ? user?.id ?? null : null;

  const [items, setItems] = useState<MobileNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const refreshingRef = useRef(false);
  const inFlightPollRef = useRef(false);
  const activePollSeqRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const itemsRef = useRef<MobileNotification[]>([]);
  itemsRef.current = items;

  const fetchFirstPage = useCallback(
    async (mode: 'initial' | 'refresh' | 'poll', forcePoll = false) => {
      if (!userId) return;
      if (mode === 'refresh' && refreshingRef.current) return;
      if (mode === 'poll' && !forcePoll && inFlightPollRef.current) return;
      const gen = generationRef.current;
      const seq = ++requestSeqRef.current;
      if (mode === 'initial') setLoading(true);
      if (mode === 'refresh') {
        refreshingRef.current = true;
        setRefreshing(true);
      }
      if (mode === 'poll') {
        inFlightPollRef.current = true;
        activePollSeqRef.current = seq;
      }
      if (mode !== 'poll') setError(null);
      try {
        const page = normalizePage(await listNotifications());
        if (gen !== generationRef.current || seq < appliedSeqRef.current) return;
        // Bỏ qua response đến trễ hơn một bản cập nhật mới hơn để không ghi đè trạng thái đã đọc hoặc trang mới.
        appliedSeqRef.current = seq;
        setItems((current) => {
          const next =
            mode === 'poll' ? dedupById([...page.items, ...current]) : dedupById(page.items);
          return notificationsEqual(current, next) ? current : next;
        });
        setUnreadCount(
          Number.isFinite(page.unreadCount) ? Math.max(0, Number(page.unreadCount)) : 0,
        );
        if (mode !== 'poll') {
          setNextCursor(page.nextCursor ?? null);
          setLoadMoreError(null);
        }
        setError(null);
      } catch (cause) {
        if (gen !== generationRef.current || seq < appliedSeqRef.current) return;
        if (mode !== 'poll') {
          setError(
            describeRequestError(cause, 'Không thể tải thông báo. Vui lòng thử lại.'),
          );
        }
      } finally {
        if (mode === 'refresh') {
          refreshingRef.current = false;
        }
        if (mode === 'poll' && activePollSeqRef.current === seq) {
          inFlightPollRef.current = false;
          activePollSeqRef.current = null;
        }
        if (gen === generationRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [userId],
  );

  useEffect(() => {
    generationRef.current += 1;
    refreshingRef.current = false;
    inFlightPollRef.current = false;
    activePollSeqRef.current = null;
    requestSeqRef.current = 0;
    appliedSeqRef.current = 0;
    setItems([]);
    setUnreadCount(0);
    setNextCursor(null);
    setError(null);
    setLoadMoreError(null);
    setReadError(null);
    setLoading(false);
    setRefreshing(false);
    setLoadingMore(false);

    if (!userId) return undefined;

    void fetchFirstPage('initial');
    const timer = setInterval(() => {
      if (AppState.currentState !== 'background') {
        void fetchFirstPage('poll');
      }
    }, POLL_INTERVAL_MS);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void fetchFirstPage('poll');
      }
    });
    return () => {
      generationRef.current += 1;
      inFlightPollRef.current = false;
      activePollSeqRef.current = null;
      clearInterval(timer);
      appSub?.remove?.();
    };
  }, [fetchFirstPage, userId]);

  const refresh = useCallback(async () => {
    await fetchFirstPage('refresh');
  }, [fetchFirstPage]);

  const loadMore = useCallback(async () => {
    if (!userId || !nextCursor || loadingMore) return;
    const gen = generationRef.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = normalizePage(await listNotifications(nextCursor));
      if (gen !== generationRef.current) return;
      setItems((current) => dedupById([...current, ...page.items]));
      setUnreadCount(Number.isFinite(page.unreadCount) ? Math.max(0, Number(page.unreadCount)) : 0);
      setNextCursor(page.nextCursor ?? null);
      setLoadMoreError(null);
    } catch (cause) {
      if (gen !== generationRef.current) return;
      setLoadMoreError(
        describeRequestError(cause, 'Không thể tải thêm thông báo. Vui lòng thử lại.'),
      );
    } finally {
      if (gen === generationRef.current) setLoadingMore(false);
    }
  }, [loadingMore, nextCursor, userId]);

  const markRead = useCallback(
    async (notificationId: string) => {
      if (!userId) return;
      const gen = generationRef.current;
      const target = itemsRef.current.find((item) => item.id === notificationId);
      const wasUnread = target ? !target.isRead : false;
      setReadError(null);
      try {
        const updated = await markNotificationRead(notificationId);
        if (gen !== generationRef.current) return;
        // Advance appliedSeq so any older in-flight poll cannot overwrite this read state.
        appliedSeqRef.current = ++requestSeqRef.current;
        setItems((current) =>
          current.map((item) =>
            item.id === notificationId ? { ...item, ...updated, isRead: true } : item,
          ),
        );
        if (wasUnread) {
          setUnreadCount((current) => Math.max(0, current - 1));
        }
        // Sync canonical global unreadCount from server without flashing loading spinner.
        void fetchFirstPage('poll', true);
      } catch {
        if (gen !== generationRef.current) return;
        setReadError('Không thể đánh dấu thông báo đã đọc. Vui lòng thử lại.');
      }
    },
    [fetchFirstPage, userId],
  );

  const clearReadError = useCallback(() => setReadError(null), []);

  const value = useMemo<NotificationContextValue>(
    () => ({
      items,
      unreadCount,
      nextCursor,
      loading,
      refreshing,
      loadingMore,
      error,
      loadMoreError,
      readError,
      refresh,
      loadMore,
      markRead,
      clearReadError,
    }),
    [
      clearReadError,
      error,
      items,
      loadMore,
      loadMoreError,
      loading,
      loadingMore,
      markRead,
      nextCursor,
      readError,
      refresh,
      refreshing,
      unreadCount,
    ],
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}

/**
 * Hook truy cập ngữ cảnh thông báo; trả về fallback rỗng an toàn nếu dùng ngoài NotificationProvider.
 */
export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    return {
      items: [],
      unreadCount: 0,
      nextCursor: null,
      loading: false,
      refreshing: false,
      loadingMore: false,
      error: null,
      loadMoreError: null,
      readError: null,
      refresh: () => Promise.resolve(),
      loadMore: () => Promise.resolve(),
      markRead: () => Promise.resolve(),
      clearReadError: () => undefined,
    };
  }
  return ctx;
}

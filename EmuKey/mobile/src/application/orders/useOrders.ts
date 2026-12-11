// Các hook tải danh sách đơn hàng phân trang kèm danh sách bản quyền liên quan, xem chi tiết và hủy đơn hàng ở tầng application.
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  cancelOrder as apiCancelOrder,
  getOrder,
  listLicenses,
  listOrdersPage,
  MobileApiError,
  type MobileLicense,
  type MobileOrderDetail,
  type MobileOrderSummary,
} from '../../infrastructure/api/client';
import { markFocusRefreshStale } from '../navigation/useSafeFocusRefresh';
import { describeRequestError } from '../requestError';

// Số lượng đơn hàng tải mỗi trang khi phân trang danh sách đơn.
export const ORDERS_PAGE_LIMIT = 20;

/**
 * Hook tải danh sách đơn hàng theo cursor (hỗ trợ refresh, loadMore) cùng danh sách bản quyền để đối chiếu.
 */
export function useOrders() {
  const [orders, setOrders] = useState<MobileOrderSummary[]>([]);
  const [licenses, setLicenses] = useState<MobileLicense[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const inFlightFirstPageRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const nextCursorRef = useRef<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    const gen = ++generationRef.current;
    inFlightFirstPageRef.current = true;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setLoadMoreError(null);
    if (isRefresh) {
      setRefreshing(true);
      setRefreshError(null);
    } else {
      setLoading(true);
      setError(null);
      setRefreshError(null);
    }
    try {
      const [orderPage, licenseRows] = await Promise.all([
        listOrdersPage({ limit: ORDERS_PAGE_LIMIT }),
        // Nếu tải danh sách bản quyền lỗi vẫn cho phép hiển thị danh sách đơn hàng bình thường.
        listLicenses().catch(() => [] as MobileLicense[]),
      ]);
      if (gen !== generationRef.current) return;
      hasLoadedRef.current = true;
      nextCursorRef.current = orderPage.nextCursor;
      setOrders(orderPage.items);
      setNextCursor(orderPage.nextCursor);
      setLicenses(licenseRows);
      setError(null);
      setRefreshError(null);
      setLoadMoreError(null);
    } catch (cause) {
      if (gen !== generationRef.current) return;
      const message = describeRequestError(cause, 'Không thể tải danh sách đơn hàng.');
      if (isRefresh && hasLoadedRef.current) {
        setRefreshError(message);
      } else {
        setError(message);
      }
    } finally {
      if (gen === generationRef.current) {
        inFlightFirstPageRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const loadMore = useCallback(async () => {
    const cursor = nextCursorRef.current;
    if (!cursor || loadingMoreRef.current || inFlightFirstPageRef.current) {
      return;
    }
    const gen = generationRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = await listOrdersPage({ limit: ORDERS_PAGE_LIMIT, cursor });
      if (gen !== generationRef.current) return;
      nextCursorRef.current = page.nextCursor;
      setNextCursor(page.nextCursor);
      setOrders((current) => {
        const seen = new Set(current.map((item) => item.id));
        const appended = page.items.filter((item) => !seen.has(item.id));
        return appended.length > 0 ? [...current, ...appended] : current;
      });
    } catch (cause) {
      if (gen !== generationRef.current) return;
      setLoadMoreError(describeRequestError(cause, 'Không thể tải thêm đơn hàng.'));
    } finally {
      if (gen === generationRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      generationRef.current += 1;
    };
  }, [load]);

  return {
    orders,
    licenses,
    loading,
    refreshing,
    loadingMore,
    hasMore: Boolean(nextCursor),
    error,
    refreshError,
    loadMoreError,
    reload: () => load(false),
    refresh: () => load(true),
    loadMore,
  };
}

/**
 * Hook tải chi tiết một đơn hàng và hỗ trợ hủy đơn (tự tải lại nếu gặp lỗi 409 do trạng thái đơn đã đổi).
 */
export function useOrderDetail(orderId: string) {
  const [order, setOrder] = useState<MobileOrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const generationRef = useRef(0);

  const load = useCallback(async () => {
    const gen = ++generationRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await getOrder(orderId);
      if (gen !== generationRef.current) return;
      setOrder(data);
    } catch {
      if (gen !== generationRef.current) return;
      setError('Không thể tải đơn hàng.');
    } finally {
      if (gen === generationRef.current) setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
    return () => {
      generationRef.current += 1;
    };
  }, [load]);

  const cancel = useCallback(async (): Promise<MobileOrderDetail | null> => {
    if (!order || cancelling) return null;
    setCancelling(true);
    setCancelError(null);
    try {
      const updated = await apiCancelOrder(order.id);
      markFocusRefreshStale();
      setOrder(updated);
      return updated;
    } catch (cause) {
      if (cause instanceof MobileApiError && cause.status === 409) {
        // Đơn đã chuyển trạng thái trên máy chủ nên tải lại để hiển thị trạng thái mới nhất.
        setCancelError(
          'Trạng thái đơn hàng đã thay đổi. Đang cập nhật lại trạng thái mới nhất.',
        );
        await load();
      } else {
        setCancelError('Không thể hủy đơn hàng. Vui lòng thử lại.');
      }
      return null;
    } finally {
      setCancelling(false);
    }
  }, [cancelling, load, order]);

  return {
    order,
    loading,
    error,
    cancelling,
    cancelError,
    clearCancelError: () => setCancelError(null),
    reload: load,
    cancel,
  };
}

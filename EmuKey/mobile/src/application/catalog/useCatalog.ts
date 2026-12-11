// Quản lý cache danh mục sản phẩm và các hook tải danh sách, chi tiết sản phẩm, so sánh gói ở tầng application.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  comparePlans,
  listProducts,
  type MobilePlanComparison,
  type MobileProduct,
} from '../../infrastructure/api/client';

export type CatalogSort = 'default' | 'price-asc';

// Thời gian sống của cache danh mục sản phẩm trong bộ nhớ (30 giây) để giảm gọi API lặp lại khi chuyển màn hình.
export const CATALOG_PRODUCTS_CACHE_TTL_MS = 30_000;

let cachedProducts: { data: MobileProduct[]; fetchedAt: number } | null = null;
let inFlightProductsPromise: Promise<MobileProduct[]> | null = null;

/** Xóa cache danh mục sản phẩm và bỏ tham chiếu request đang chạy. */
export function clearCatalogProductsCache(): void {
  cachedProducts = null;
  inFlightProductsPromise = null;
}

/** Đặt lại cache danh mục sản phẩm phục vụ unit test. */
export function resetProductCatalogCacheForTests(): void {
  clearCatalogProductsCache();
}

/**
 * Tải danh mục sản phẩm có áp dụng cache theo TTL và gộp request đang chạy (in-flight deduplication);
 * truyền `force: true` để bỏ qua cache và gọi API trực tiếp.
 */
export async function fetchCatalogProducts(options?: {
  force?: boolean;
}): Promise<MobileProduct[]> {
  const force = Boolean(options?.force);
  if (
    !force &&
    cachedProducts &&
    Date.now() - cachedProducts.fetchedAt < CATALOG_PRODUCTS_CACHE_TTL_MS
  ) {
    return cachedProducts.data;
  }
  if (!force && inFlightProductsPromise) {
    // Tái sử dụng promise đang gọi API để tránh gửi nhiều request trùng lặp cùng lúc.
    return inFlightProductsPromise;
  }
  const requestPromise = listProducts().then((result) => {
    cachedProducts = { data: result, fetchedAt: Date.now() };
    return result;
  });
  inFlightProductsPromise = requestPromise;
  try {
    return await requestPromise;
  } finally {
    if (inFlightProductsPromise === requestPromise) {
      inFlightProductsPromise = null;
    }
  }
}

/**
 * Hook tải danh sách sản phẩm cho màn hình danh mục, hỗ trợ reload và pull-to-refresh.
 */
export function useCatalogProducts() {
  const [products, setProducts] = useState<MobileProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);

  const load = useCallback(async (mode: 'initial' | 'reload' | 'refresh' = 'initial') => {
    const gen = ++generationRef.current;
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await fetchCatalogProducts({ force: mode !== 'initial' });
      if (gen !== generationRef.current) return;
      setProducts(result);
    } catch {
      if (gen !== generationRef.current) return;
      setError('Không thể tải danh mục sản phẩm.');
    } finally {
      if (gen === generationRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load('initial');
    return () => {
      generationRef.current += 1;
    };
  }, [load]);

  return {
    products,
    loading,
    refreshing,
    error,
    reload: () => load('reload'),
    refresh: () => load('refresh'),
  };
}

/**
 * Hook tìm một sản phẩm cụ thể theo `productId` từ dữ liệu danh mục đã tải.
 */
export function useCatalogProduct(productId: string | undefined) {
  const catalog = useCatalogProducts();
  const product = useMemo(
    () => (productId ? catalog.products.find((item) => item.id === productId) ?? null : null),
    [catalog.products, productId],
  );
  return {
    ...catalog,
    product,
  };
}

/**
 * Hook gọi API so sánh tối đa 4 gói bản quyền khi danh sách `ids` có ít nhất 2 gói hợp lệ.
 */
export function useComparePlans(ids: readonly string[]) {
  const [comparison, setComparison] = useState<MobilePlanComparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const key = ids.join(',');

  const load = useCallback(async () => {
    // Giới hạn tối đa 4 gói theo ràng buộc so sánh và chỉ gọi API khi có từ 2 gói trở lên.
    const cleanIds = ids.filter(Boolean).slice(0, 4);
    if (cleanIds.length < 2) {
      setComparison(null);
      setError(null);
      setLoading(false);
      return;
    }
    const gen = ++generationRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await comparePlans(cleanIds);
      if (gen !== generationRef.current) return;
      setComparison(data);
    } catch {
      if (gen !== generationRef.current) return;
      setError('Không thể so sánh các gói đã chọn.');
    } finally {
      if (gen === generationRef.current) setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    void load();
    return () => {
      generationRef.current += 1;
    };
  }, [load]);

  return {
    comparison,
    loading,
    error,
    reload: load,
  };
}

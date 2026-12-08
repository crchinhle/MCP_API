import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  comparePlans,
  listProducts,
  type MobilePlanComparison,
  type MobileProduct,
} from '../../infrastructure/api/client';

export type CatalogSort = 'default' | 'price-asc';

export const CATALOG_PRODUCTS_CACHE_TTL_MS = 30_000;

let cachedProducts: { data: MobileProduct[]; fetchedAt: number } | null = null;
let inFlightProductsPromise: Promise<MobileProduct[]> | null = null;

export function clearCatalogProductsCache(): void {
  cachedProducts = null;
  inFlightProductsPromise = null;
}

export function resetProductCatalogCacheForTests(): void {
  clearCatalogProductsCache();
}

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

export function useComparePlans(ids: readonly string[]) {
  const [comparison, setComparison] = useState<MobilePlanComparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const key = ids.join(',');

  const load = useCallback(async () => {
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

/**
 * Tầng application (module catalog): các React Query hook đọc danh mục sản phẩm/gói bản quyền
 * (công khai & quản trị), tìm kiếm ngữ nghĩa, so sánh gói và bộ mutation CRUD danh mục.
 */
import type { Product } from '../../domain/product';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  AdminPlanDto,
  AdminProductDto,
  CreatePlanDto,
  CreateProductDto,
  ComparePlansResponseDto,
  PublicCatalogProductDto,
  PublicCatalogSearchResultDto,
  UpdatePlanDto,
  UpdateProductDto,
} from '../../infrastructure/api/generated';
import { requestJson } from '../auth/authContext';

export type AdminProduct = AdminProductDto;
export type AdminPlan = AdminPlanDto;

/** Ánh xạ DTO sản phẩm công khai từ API sang mô hình domain `Product` dùng trong UI. */
function mapProduct(product: PublicCatalogProductDto): Product {
  return {
    id: product.id,
    providerDisplayName: product.providerDisplayName,
    imageUrl: product.imageUrl ?? null,
    slug: product.slug,
    name: product.name,
    summary: product.summary,
    tone: 'brand',
    plans: product.plans.map((plan) => ({
      id: plan.id,
      devices: plan.maxActiveDevices,
      label: plan.name,
      priceVnd: plan.priceVnd,
      durationMonths: plan.durationMonths,
      entitlements: plan.entitlements,
    })),
  };
}

/** Lấy toàn bộ danh mục sản phẩm công khai đã được ánh xạ sang domain `Product`. */
export function useProducts(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['products', 'public'],
    queryFn: async () =>
      (await requestJson<PublicCatalogProductDto[]>('/products')).map(mapProduct),
  });
}

/**
 * Tìm kiếm danh mục bằng ngữ nghĩa qua trợ lý AI công khai; chỉ kích hoạt khi chuỗi có 3–160 ký tự
 * và chứa ít nhất một chữ cái Unicode, tắt `retry` và giữ cache 60 giây để tránh gọi AI thừa.
 */
export function useSemanticCatalogSearch(query: string, enabled: boolean) {
  return useQuery({
    queryKey: ['products', 'public', 'semantic', query],
    enabled: enabled && query.length >= 3 && query.length <= 160 && /\p{L}/u.test(query),
    retry: false,
    staleTime: 60_000,
    queryFn: () => requestJson<PublicCatalogSearchResultDto>('/public/assistant/catalog-search', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),
  });
}

/** Lấy chi tiết một sản phẩm công khai theo `productId` (ưu tiên nếu có) hoặc `slug`. */
export function useProduct(slug: string, productId?: string) {
  return useQuery({
    queryKey: ['products', 'public', productId ?? slug],
    queryFn: async () =>
      mapProduct(
        await requestJson<PublicCatalogProductDto>(productId ? `/products/by-id/${encodeURIComponent(productId)}` : `/products/${encodeURIComponent(slug)}`),
      ),
    enabled: Boolean(productId ?? slug),
  });
}

/** So sánh thông số giữa 2 đến 4 gói bản quyền theo danh sách `ids`; chỉ gọi API khi số lượng hợp lệ. */
export function useComparePlans(ids: readonly string[]) {
  const comparisonKey = ids.join(',');
  return useQuery({
    queryKey: ['plans', 'compare', comparisonKey],
    queryFn: () =>
      requestJson<ComparePlansResponseDto>(
        `/plans/compare?ids=${encodeURIComponent(comparisonKey)}`,
      ),
    enabled: ids.length >= 2 && ids.length <= 4,
  });
}

/** Lấy danh sách sản phẩm trong khu vực quản trị/nhà cung cấp (bao gồm cả bản nháp/lưu trữ). */
export function useAdminProducts(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['products', 'admin'],
    queryFn: () => requestJson<AdminProduct[]>('/products/admin'),
  });
}

/** Lấy danh sách gói bản quyền quản trị, có thể lọc theo `productId` (mặc định `'all'` trong query key). */
export function useAdminPlans(productId?: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['plans', 'admin', productId ?? 'all'],
    queryFn: () =>
      requestJson<AdminPlan[]>(
        productId ? `/plans?productId=${encodeURIComponent(productId)}` : '/plans',
      ),
  });
}

export type ProductInput = CreateProductDto;
export type ProductUpdateInput = UpdateProductDto;
export type PlanInput = CreatePlanDto;
export type PlanUpdateInput = UpdatePlanDto;

/** Helper gửi mutation JSON cho các endpoint quản trị sản phẩm và gói bản quyền. */
async function mutateCatalog<T>(
  path: string,
  method: string,
  body?: unknown,
): Promise<T> {
  return requestJson<T>(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/**
 * Tập hợp các mutation CRUD và vòng đời (publish/archive) cho sản phẩm và gói bản quyền;
 * mọi thao tác thành công đều `invalidateQueries` cả cache quản trị và cache công khai.
 */
export function useCatalogMutations() {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['products', 'admin'] });
    void queryClient.invalidateQueries({ queryKey: ['plans', 'admin'] });
    void queryClient.invalidateQueries({ queryKey: ['products', 'public'] });
  };
  return {
    createProduct: useMutation({
      mutationFn: (input: ProductInput) =>
        mutateCatalog<AdminProduct>('/products', 'POST', input),
      onSuccess: refresh,
    }),
    updateProduct: useMutation({
      mutationFn: ({ id, input }: { id: string; input: ProductUpdateInput }) =>
        mutateCatalog<AdminProduct>(`/products/${id}`, 'PUT', input),
      onSuccess: refresh,
    }),
    deleteProduct: useMutation({
      mutationFn: (id: string) =>
        mutateCatalog<{ deleted: boolean }>(`/products/${id}`, 'DELETE'),
      onSuccess: refresh,
    }),
    publishProduct: useMutation({
      mutationFn: (id: string) =>
        mutateCatalog<AdminProduct>(`/products/${id}/publish`, 'POST'),
      onSuccess: refresh,
    }),
    archiveProduct: useMutation({
      mutationFn: (id: string) =>
        mutateCatalog<AdminProduct>(`/products/${id}/archive`, 'POST'),
      onSuccess: refresh,
    }),
    createPlan: useMutation({
      mutationFn: (input: PlanInput) => mutateCatalog<AdminPlan>('/plans', 'POST', input),
      onSuccess: refresh,
    }),
    updatePlan: useMutation({
      mutationFn: ({ id, input }: { id: string; input: PlanUpdateInput }) =>
        mutateCatalog<AdminPlan>(`/plans/${id}`, 'PUT', input),
      onSuccess: refresh,
    }),
    deletePlan: useMutation({
      mutationFn: (id: string) =>
        mutateCatalog<{ deleted: boolean }>(`/plans/${id}`, 'DELETE'),
      onSuccess: refresh,
    }),
    publishPlan: useMutation({
      mutationFn: (id: string) =>
        mutateCatalog<AdminPlan>(`/plans/${id}/publish`, 'POST'),
      onSuccess: refresh,
    }),
    archivePlan: useMutation({
      mutationFn: (id: string) =>
        mutateCatalog<AdminPlan>(`/plans/${id}/archive`, 'POST'),
      onSuccess: refresh,
    }),
  };
}

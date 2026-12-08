import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { requestJson } from '../auth/authContext';

export type PromotionDiscountType = 'PERCENT' | 'FIXED';
export type PromotionAppliesTo = 'ALL' | 'NEW_PURCHASE' | 'RENEWAL';
export type PromotionStatus = 'ACTIVE' | 'PAUSED' | 'ARCHIVED';

export interface PublicProductPromotion {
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

export interface PromotionQuoteInput {
  readonly planId: string;
  readonly code: string;
  readonly targetLicenseId?: string;
  readonly deviceQuantity?: number;
  readonly durationMonths?: number;
}

export interface PromotionQuoteResult {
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

export interface ProviderPromotion {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly discountType: PromotionDiscountType;
  readonly discountValue: number;
  readonly maxDiscountVnd?: number | null;
  readonly minOrderVnd: number;
  readonly productId?: string | null;
  readonly planId?: string | null;
  readonly productName?: string | null;
  readonly planName?: string | null;
  readonly appliesTo: PromotionAppliesTo;
  readonly startsAt: string;
  readonly endsAt?: string | null;
  readonly usageLimit?: number | null;
  readonly perCustomerLimit?: number | null;
  readonly isPublic: boolean;
  readonly status: PromotionStatus;
  readonly usedCount: number;
  readonly discountTotalVnd: number;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface AdminPromotion extends ProviderPromotion {
  readonly providerUserId?: string;
  readonly providerName?: string | null;
  readonly providerDisplayName?: string | null;
  readonly providerEmail?: string | null;
}

export interface CreateProviderPromotionInput {
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly discountType: PromotionDiscountType;
  readonly discountValue: number;
  readonly maxDiscountVnd?: number | null;
  readonly minOrderVnd?: number;
  readonly productId?: string | null;
  readonly planId?: string | null;
  readonly appliesTo: PromotionAppliesTo;
  readonly startsAt: string;
  readonly endsAt?: string | null;
  readonly usageLimit?: number | null;
  readonly perCustomerLimit?: number | null;
  readonly isPublic: boolean;
}

export type UpdateProviderPromotionInput = Partial<CreateProviderPromotionInput> & {
  readonly status?: PromotionStatus;
};

export const promotionQueryKeys = {
  provider: ['promotions', 'provider'] as const,
  admin: ['promotions', 'admin'] as const,
  product: (productId: string) => ['promotions', 'product', productId] as const,
};

export function useProviderPromotions(enabled = true) {
  return useQuery({
    enabled,
    queryKey: promotionQueryKeys.provider,
    queryFn: () => requestJson<ProviderPromotion[]>('/provider/promotions'),
  });
}

export function useCreateProviderPromotion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateProviderPromotionInput) =>
      requestJson<ProviderPromotion>('/provider/promotions', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: promotionQueryKeys.provider });
    },
  });
}

export function useUpdateProviderPromotion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateProviderPromotionInput }) =>
      requestJson<ProviderPromotion>(`/provider/promotions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: promotionQueryKeys.provider });
    },
  });
}

export function useAdminPromotions(enabled = true) {
  return useQuery({
    enabled,
    queryKey: promotionQueryKeys.admin,
    queryFn: () => requestJson<AdminPromotion[]>('/admin/promotions'),
  });
}

export function useUpdateAdminPromotionStatus() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'ACTIVE' | 'PAUSED' }) =>
      requestJson<AdminPromotion>(`/admin/promotions/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: promotionQueryKeys.admin });
    },
  });
}

export function useProductPromotions(productId?: string) {
  return useQuery({
    enabled: Boolean(productId),
    queryKey: promotionQueryKeys.product(productId ?? ''),
    queryFn: () =>
      requestJson<PublicProductPromotion[]>(
        `/products/${encodeURIComponent(productId!)}/promotions`,
      ),
  });
}

export function useQuotePromotion() {
  return useMutation({
    mutationFn: (input: PromotionQuoteInput) =>
      requestJson<PromotionQuoteResult>('/promotions/quote', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
  });
}

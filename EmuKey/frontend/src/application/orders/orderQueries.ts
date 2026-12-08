import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { getPage, requestJson, useAuth, useOptionalAuth } from '../auth/authContext';
import {
  clearOrderIdempotencyKey,
  createOrderIdempotencyKey,
} from './checkoutIntent';
import type {
  CheckoutSessionDto,
  CreateOrderDto,
  OrderDto,
  OrderTermsDto,
  PaymentHistoryDto,
  PaymentRetryDecisionDto,
  PaymentReviewDto,
  ReviewPaymentDto,
  RenewalPreviewDto,
} from '../../infrastructure/api/generated';

export type CreateOrderInput = CreateOrderDto & {
  promotionCode?: string;
};

export interface OrderPromotionFields {
  listPriceVnd?: number | null;
  discountVnd?: number | null;
  promotionCode?: string | null;
}

export type OrderSummary = OrderDto & OrderPromotionFields;
export type OrderDetail = OrderDto & OrderPromotionFields;
export type PaymentAttempt = CheckoutSessionDto;

export function paymentNeedsReview(payment: Pick<PaymentHistoryDto, 'classification' | 'reviewStatus'>) {
  // Matches the backend review queue. DUPLICATE/null is already handled;
  // MATCHED can still require review when the backend explicitly marks it OPEN.
  return payment.reviewStatus === 'OPEN';
}

export type RenewalPreview = Omit<RenewalPreviewDto, 'pendingOrder'> & {
  pendingOrder?: OrderDetail | null;
};

export function useRenewalPreview(licenseId: string) {
  return useQuery({
    queryKey: ['orders', 'renewal-preview', licenseId],
    queryFn: () => requestJson<RenewalPreview>(`/orders/renewal-preview/${encodeURIComponent(licenseId)}`),
    enabled: Boolean(licenseId),
    refetchInterval: 15_000,
  });
}

export function usePaymentReviews(enabled = true) {
  return useQuery({ enabled, queryKey: ['payments', 'review'], queryFn: () => requestJson<PaymentReviewDto[]>('/payments/review') });
}

export function useInfinitePaymentReviews(enabled = true) {
  return useInfiniteQuery({
    enabled,
    queryKey: ['payments', 'review', 'infinite'],
    queryFn: ({ pageParam }) =>
      getPage<PaymentReviewDto>('/payments/review', { limit: 20, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export function useReviewPayment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ReviewPaymentDto }) => requestJson<PaymentReviewDto>(`/payments/review/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['payments'] });
      void client.invalidateQueries({ queryKey: ['admin', 'overview-counts'] });
    },
  });
}

export function useOrders() {
  return useQuery({
    queryKey: ['orders'],
    queryFn: () => requestJson<OrderSummary[]>('/orders'),
    refetchInterval: (query) => query.state.data?.some((order) =>
      ['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(order.orderStatus)) ? 15_000 : false,
  });
}

export function useInfiniteOrders() {
  return useInfiniteQuery({
    queryKey: ['orders', 'infinite'],
    queryFn: ({ pageParam }) =>
      getPage<OrderSummary>('/orders', { limit: 20, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.items.some((order) =>
          ['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(order.orderStatus),
        ),
      )
        ? 15_000
        : false,
  });
}

export function usePaymentHistory(enabled = true, poll = false) {
  const auth = useOptionalAuth();
  const userScope = auth?.user?.id ?? (auth ? 'anonymous' : 'default');
  return useQuery({
    enabled: enabled && (!auth || Boolean(auth.user?.id)),
    queryKey: ['payments', 'history', userScope],
    queryFn: () => requestJson<PaymentHistoryDto[]>('/payments/history'),
    refetchInterval: poll ? 2_000 : false,
  });
}

export function usePaymentRetryDecision(id: string, enabled = true) {
  return useQuery({
    enabled: Boolean(id) && enabled,
    queryKey: ['orders', id, 'payment-retry'],
    queryFn: () => requestJson<PaymentRetryDecisionDto>(`/orders/${encodeURIComponent(id)}/payment-retry`),
    staleTime: 0,
  });
}

const TERMINAL_RENEWAL_STATUSES = new Set([
  'CONFIRMED',
  'DEAD_LETTER',
  'ABANDONED',
  'SUPERSEDED',
]);

export function useOrder(id: string) {
  return useQuery({
    queryKey: ['orders', id],
    queryFn: () => requestJson<OrderDetail>(`/orders/${encodeURIComponent(id)}`),
    enabled: Boolean(id),
    // Keep the return page in sync until the payment callback projects the
    // accepted state. Downstream chain state is polled by useOrderLicense.
    refetchInterval: (query) => {
      const order = query.state.data;
      if (['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(order?.orderStatus ?? '')) return 2_000;
      // Stop observing renewal commands once they reach a terminal state.
      if (order?.orderType === 'RENEWAL' && order.orderStatus === 'PAYMENT_ACCEPTED') {
        return TERMINAL_RENEWAL_STATUSES.has(order.renewalStatus ?? '') ? false : 2_000;
      }
      return false;
    },
    refetchIntervalInBackground: false,
  });
}

export function useOrderTerms(id: string) {
  return useQuery({
    queryKey: ['orders', id, 'terms'],
    queryFn: () =>
      requestJson<OrderTermsDto>(`/orders/${encodeURIComponent(id)}/service-terms`),
    enabled: Boolean(id),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useOrderMutations() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const userId = user?.id;
  // Retain uncertain keys across retries and page reloads until acknowledged.
  const pendingCreates = useRef(new Map<string, string>());
  const refresh = (order?: OrderSummary) => {
    if (order) queryClient.setQueryData(['orders', order.id], order);
    void queryClient.invalidateQueries({ queryKey: ['orders'], exact: true });
    void queryClient.invalidateQueries({ queryKey: ['orders', 'infinite'] });
  };
  return {
    create: useMutation({
      mutationFn: async (body: CreateOrderInput) => {
        const operation = JSON.stringify(body);
        const idempotencyKey = pendingCreates.current.get(operation)
          ?? createOrderIdempotencyKey(userId, body);
        pendingCreates.current.set(operation, idempotencyKey);
        const order = await requestJson<OrderDetail>('/orders', {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(body),
        });
        pendingCreates.current.delete(operation);
        clearOrderIdempotencyKey(userId);
        return order;
      },
      onSuccess: refresh,
    }),
    acceptServiceTerms: useMutation({
      mutationFn: ({ order, terms }: { order: OrderDetail; terms: Pick<OrderTermsDto, 'version' | 'hash'> }) =>
        requestJson<OrderDetail>(
          `/orders/${encodeURIComponent(order.id)}/accept-service-terms`,
          {
            method: 'POST',
            body: JSON.stringify({
              accepted: true,
              version: terms.version,
              hash: terms.hash,
            }),
          },
        ),
      onSuccess: refresh,
    }),
    checkout: useMutation({
      mutationFn: (id: string) =>
        requestJson<PaymentAttempt>(
          `/orders/${encodeURIComponent(id)}/checkout`,
          {
            method: 'POST',
            headers: { 'X-Checkout-Presentation': 'web' },
          },
        ),
    }),
    simulatePayment: useMutation({
      mutationFn: ({ orderId, attemptId }: { orderId: string; attemptId: string }) =>
        requestJson<void>(`/orders/${encodeURIComponent(orderId)}/payment-attempts/${encodeURIComponent(attemptId)}/simulate`, { method: 'POST' }),
    }),
    cancel: useMutation({
      mutationFn: (id: string) =>
        requestJson<OrderDetail>(`/orders/${encodeURIComponent(id)}/cancel`, {
          method: 'POST',
        }),
      onSuccess: refresh,
    }),
  };
}

export function orderStatusLabel(
  order: Pick<OrderSummary, 'orderStatus'>,
): string {
  if (order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE')
    return 'Chờ đồng ý điều khoản';
  if (order.orderStatus === 'WAITING_PAYMENT') return 'Chờ thanh toán';
  if (order.orderStatus === 'PAYMENT_ACCEPTED') return 'Đã nhận thanh toán';
  if (order.orderStatus === 'CANCELLED') return 'Đã hủy';
  return 'Đã hết hạn';
}

export function orderStatusTone(
  order: Pick<OrderSummary, 'orderStatus'>,
): 'success' | 'warning' | 'error' | 'neutral' {
  if (order.orderStatus === 'PAYMENT_ACCEPTED') return 'success';
  if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'EXPIRED')
    return 'error';
  if (order.orderStatus === 'WAITING_PAYMENT') return 'warning';
  return 'neutral';
}

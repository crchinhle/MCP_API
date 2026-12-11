/**
 * Tầng application (module notifications): chuẩn hóa bản ghi thông báo từ API,
 * cung cấp infinite query có polling theo vai trò và mutation đánh dấu đã đọc.
 */
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { requestJson, useOptionalAuth } from '../auth/authContext';

export interface NotificationRecord {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly isRead: boolean;
  readonly createdAt?: string;
  readonly readAt?: string | null;
  readonly target: { kind: 'LICENSE' | 'ORDER' | 'CONVERSATION' | 'PAYMENT' | 'SYSTEM'; id: string | null } | null;
  readonly type?: string;
}

export interface NotificationApiRecord {
  readonly id: string;
  readonly body?: string | null;
  readonly content?: string | null;
  readonly eventType?: string;
  readonly isRead?: boolean;
  readonly metadata?: Record<string, unknown> | null;
  readonly occurredAt?: string | null;
  readonly createdAt?: string | null;
  readonly target?: NotificationRecord['target'];
  readonly readAt?: string | null;
  readonly title?: string | null;
}

export interface NotificationPage {
  readonly items: NotificationApiRecord[];
  readonly nextCursor: string | null;
  readonly unreadCount: number;
}

export const notificationTypeLabels: Record<string, string> = {
  LICENSE_ACTIVATED: 'Bản quyền đã kích hoạt',
  LICENSE_EXPIRING: 'Bản quyền sắp hết hạn',
  LICENSE_REVOKED: 'Bản quyền đã thu hồi',
  ORDER_CONFIRMED: 'Đơn hàng đã xác nhận',
  PAYMENT_CONFIRMED: 'Thanh toán đã xác nhận',
  SUPPORT_REPLY: 'Nhân viên hỗ trợ đã phản hồi',
};

// The HTTP contract may send either the stable canonical fields or the
// older title/body aliases. Map both into one display record.
/** Chuẩn hóa bản ghi thông báo từ API (hỗ trợ cả trường mới và alias cũ `title`/`body`) sang mô hình hiển thị thống nhất. */
export function mapNotificationRecord(source: NotificationApiRecord): NotificationRecord {
  const type = typeof source.eventType === 'string' ? source.eventType : undefined;
  const title = source.title
    ?? (type ? notificationTypeLabels[type] : undefined)
    ?? 'Thông báo';
  const createdAt = source.createdAt ?? source.occurredAt ?? undefined;
  return {
    id: source.id,
    title,
    content: source.content ?? source.body ?? '',
    isRead: source.isRead === true,
    ...(createdAt ? { createdAt } : {}),
    ...(source.readAt !== undefined ? { readAt: source.readAt } : {}),
    target: source.target ?? (source.metadata && typeof source.metadata.target === 'object' ? source.metadata.target as NotificationRecord['target'] : null),
    ...(type ? { type } : {}),
  };
}

/**
 * Lấy danh sách thông báo phân trang cursor theo từng `user.id` (tách cache khi đổi tài khoản).
 * Tự polling nhanh hơn (5 giây) cho `SUPPORT_STAFF` và 15 giây cho các vai trò khác khi tab đang hiển thị.
 */
export function useNotifications() {
  const user = useOptionalAuth()?.user;
  return useInfiniteQuery({
    queryKey: ['notifications', user?.id],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams();
      if (pageParam) params.set('cursor', pageParam);
      const page = await requestJson<NotificationPage>(`/notifications${params.size ? `?${params.toString()}` : ''}`);
      return { items: page.items.map(mapNotificationRecord), nextCursor: page.nextCursor, unreadCount: page.unreadCount };
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: user?.role === 'SUPPORT_STAFF' ? 5_000 : 15_000,
    refetchIntervalInBackground: false,
  });
}

/** Đánh dấu một thông báo là đã đọc và `invalidateQueries` nhóm `['notifications']` để đồng bộ `unreadCount`. */
export function useMarkNotificationRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => requestJson<NotificationApiRecord>(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }).then(mapNotificationRecord),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
}

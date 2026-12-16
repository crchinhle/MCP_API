/**
 * Tầng application (module assistance): các React Query hook phục vụ quy trình hàng đợi
 * và xử lý hội thoại của nhân viên hỗ trợ (claim, release, trả lời, đóng phiên).
 */
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, getPage, requestJson, useOptionalAuth } from '../auth/authContext';
import {
  useLatestMessagePolling,
  type ConversationDto,
  type MessageDto,
} from './assistanceQueries';

/**
 * Lấy hàng đợi hội thoại cần hỗ trợ (`resolved = false`) hoặc danh sách hội thoại đã xử lý (`resolved = true`),
 * tự polling mỗi 3 giây khi tab đang hiển thị và tự retry lỗi tạm thời để tránh báo mất kết nối thoáng qua.
 */
export function useSupportQueue(resolved = false) {
  // Đưa `resolved` và `account` vào query key để tách cache giữa 2 tab hàng đợi và giữa các tài khoản.
  const account = useOptionalAuth()?.user?.id;
  return useInfiniteQuery({
    queryKey: ['assistance', 'support-queue', 'infinite', resolved, account],
    queryFn: ({ pageParam }) =>
      getPage<ConversationDto>(resolved ? '/conversations' : '/conversations/queue', {
        limit: 20,
        cursor: pageParam,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    // Retry tối đa 2 lần cho lỗi tạm thời (mạng, 429, >=500); không retry các lỗi 4xx khác.
    retry: (failureCount, error) => {
      if (failureCount >= 2) return false;
      if (error instanceof ApiRequestError) {
        return error.status === 429 || error.status >= 500;
      }
      return true;
    },
    // Tôn trọng `Retry-After` khi gặp 429 (tối đa 30s); còn lại lùi 1s rồi 2s.
    retryDelay: (attemptIndex, error) => {
      const baseDelay = attemptIndex === 0 ? 1_000 : 2_000;
      if (
        error instanceof ApiRequestError &&
        error.status === 429 &&
        error.retryAfterSeconds
      ) {
        return Math.min(Math.max(baseDelay, error.retryAfterSeconds * 1_000), 30_000);
      }
      return baseDelay;
    },
    refetchInterval: 3_000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchIntervalInBackground: false,
  });
}

/**
 * Khách hàng yêu cầu chuyển hội thoại từ AI sang nhân viên hỗ trợ;
 * sau khi thành công sẽ làm mới cache hội thoại, tin nhắn và hàng đợi hỗ trợ.
 */
export function useRequestSupport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, reason }: { conversationId: string; reason: string }) => requestJson<ConversationDto>(`/conversations/${encodeURIComponent(conversationId)}/request-support`, { body: JSON.stringify({ reason }), method: 'POST' }),
    onSuccess: (_conversation, input) => {
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'conversation', input.conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'messages', input.conversationId] });
    },
  });
}

/**
 * Nhân viên hỗ trợ nhận xử lý (claim) một hội thoại từ hàng đợi.
 * Nếu lỗi (ví dụ đã bị nhân viên khác claim trước), vẫn `invalidateQueries` hàng đợi để đồng bộ lại trạng thái mới nhất.
 */
export function useClaimConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (conversationId: string) => requestJson<ConversationDto>(`/conversations/${encodeURIComponent(conversationId)}/claim`, { method: 'POST' }),
    onError: () => { void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] }); },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['assistance'] });
    },
  });
}

/**
 * Lấy tin nhắn của hội thoại cho giao diện nhân viên hỗ trợ; hỗ trợ chế độ `preview`
 * (xem trước hàng đợi không phân trang) và polling trang mới nhất qua `useLatestMessagePolling`.
 */
export function useSupportConversationMessages(
  conversationId: string | undefined,
  preview = false,
  conversationStatus?: ConversationDto['status'],
) {
  const account = useOptionalAuth()?.user?.id;
  const path = conversationId
    ? `/conversations/${encodeURIComponent(conversationId)}/messages${preview ? '/queue-preview' : ''}`
    : '';
  const queryKey = [
    'assistance',
    preview ? 'queue-preview' : 'messages',
    conversationId,
    'infinite',
    account,
  ] as const;

  const query = useInfiniteQuery({
    enabled: Boolean(conversationId),
    queryKey,
    queryFn: async ({ pageParam }) =>
      preview
        ? { items: await requestJson<MessageDto[]>(path), nextCursor: null }
        : getPage<MessageDto>(path, { limit: 20, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => (preview ? null : lastPage.nextCursor),
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useLatestMessagePolling({
    enabled: Boolean(conversationId),
    path,
    queryKey,
    paginated: !preview,
    getStatus: () => conversationStatus,
  });

  return query;
}

/**
 * Trả lại hội thoại về hàng đợi chung kèm `claimVersion` (khóa lạc quan tránh ghi đè xung đột);
 * làm mới hàng đợi ngay cả khi lỗi để phản ánh đúng chủ sở hữu hiện tại.
 */
export function useReleaseSupportConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, claimVersion }: { conversationId: string; claimVersion: number }) =>
      requestJson<ConversationDto>(`/conversations/${encodeURIComponent(conversationId)}/release`, { method: 'POST', body: JSON.stringify({ claimVersion }) }),
    onError: () => { void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] }); },
    onSuccess: (_conversation, { conversationId }) => {
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'messages', conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'queue-preview', conversationId] });
    },
  });
}

/**
 * Nhân viên hỗ trợ gửi tin nhắn phản hồi kèm `claimVersion` để đảm bảo vẫn đang giữ quyền xử lý;
 * làm mới cache tin nhắn và hàng đợi sau khi gửi.
 */
export function useAppendSupportMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, clientMessageId, content, claimVersion }: { conversationId: string; clientMessageId: string; content: string; claimVersion: number }) =>
      requestJson<MessageDto>(`/conversations/${conversationId}/messages`, {
        body: JSON.stringify({ clientMessageId, content, claimVersion }),
        method: 'POST',
      }),
    onError: () => { void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] }); },
    onSuccess: (_message, input) => {
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'messages', input.conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] });
    },
  });
}

/**
 * Đóng hội thoại hỗ trợ kèm `claimVersion`; sau khi đóng sẽ làm mới cache hội thoại,
 * hàng đợi và tin nhắn (đồng thời dừng polling ở phía đọc).
 */
export function useCloseSupportConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, claimVersion }: { conversationId: string; claimVersion: number }) =>
      requestJson<ConversationDto>(`/conversations/${conversationId}/close`, { method: 'POST', body: JSON.stringify({ claimVersion }) }),
    onError: () => { void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] }); },
    onSuccess: (_conversation, { conversationId }) => {
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'support-queue'] });
      void queryClient.invalidateQueries({ queryKey: ['assistance', 'messages', conversationId] });
    },
  });
}

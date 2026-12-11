/**
 * Tầng application (module assistance): định nghĩa các React Query hook,
 * helper hợp nhất trang tin nhắn và cơ chế polling hội thoại cho khách hàng và AI.
 */
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { getPage, requestJson, useOptionalAuth, type PageResult } from '../auth/authContext';
import type {
  AiAnswerDto,
  CatalogSourceDto,
  CitationDetailDto,
} from '../../infrastructure/api/generated';

export type CatalogSource = CatalogSourceDto;
export type AssistantMetadata = Required<Pick<AiAnswerDto, 'catalogSources' | 'recommendations' | 'outcome' | 'intent'>>;

// Enhanced orchestration always supplies the additive metadata fields.
export type AssistantAnswer = AiAnswerDto & AssistantMetadata;

export interface ConversationDto {
  id: string;
  claimVersion?: number;
  claimExpiresAt?: string | null;
  customerUserId: string;
  assignedSupportUserId: string | null;
  status: 'AI_ACTIVE' | 'WAITING_SUPPORT' | 'SUPPORT_ACTIVE' | 'CLOSED';
  contextType: 'GENERAL' | 'PRODUCT' | 'PLAN' | 'ORDER' | 'LICENSE';
  contextId: string | null;
  title: string | null;
}

export interface MessageDto extends Partial<AssistantMetadata> {
  createdAt?: string;
  citationDetails?: CitationDetailDto[];
  id: string;
  conversationId: string;
  clientMessageId: string;
  serverSequence: number;
  senderType: 'CUSTOMER' | 'SUPPORT' | 'AI' | 'SYSTEM';
  content: string;
}

export const conversationStatusLabels: Record<
  ConversationDto['status'],
  string
> = {
  AI_ACTIVE: 'Trợ lý AI đang hỗ trợ',
  WAITING_SUPPORT: 'Chờ nhân viên hỗ trợ',
  SUPPORT_ACTIVE: 'Nhân viên đang xử lý',
  CLOSED: 'Đã hoàn tất',
};

export const conversationContextLabels: Record<
  ConversationDto['contextType'],
  string
> = {
  GENERAL: 'Hỗ trợ chung',
  PRODUCT: 'Sản phẩm',
  PLAN: 'Gói bản quyền',
  ORDER: 'Đơn hàng',
  LICENSE: 'Bản quyền',
};

/** Hợp nhất danh sách item từ nhiều trang infinite query và loại bỏ bản ghi trùng theo `id`. */
export function mergeUniqueById<T extends { id: string }>(
  pages: readonly PageResult<T>[] | undefined,
): T[] {
  if (!pages?.length) return [];
  const seen = new Set<string>();
  const items: T[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }
  return items;
}

/**
 * Hợp nhất các trang tin nhắn theo thứ tự thời gian (từ trang cũ đến trang mới nhất)
 * và sắp xếp lại theo `serverSequence` để tránh đảo thứ tự khi có tin nhắn đồng thời.
 */
export function mergeMessagePages(
  pages: readonly PageResult<MessageDto>[] | undefined,
): MessageDto[] {
  if (!pages?.length) return [];
  const order: string[] = [];
  const byId = new Map<string, MessageDto>();
  for (let i = pages.length - 1; i >= 0; i -= 1) {
    const page = pages[i];
    if (!page) continue;
    for (const message of page.items) {
      if (!byId.has(message.id)) {
        order.push(message.id);
      }
      byId.set(message.id, message);
    }
  }
  const merged = order.map((id) => byId.get(id)!);
  if (merged.every((message) => typeof message.serverSequence === 'number')) {
    merged.sort((a, b) => a.serverSequence - b.serverSequence);
  }
  return merged;
}

/**
 * Gộp trang tin nhắn mới nhất (từ polling) vào cache của `useInfiniteQuery`
 * mà vẫn giữ nguyên `nextCursor` và các trang lịch sử cũ người dùng đã cuộn tải.
 */
export function mergeLatestMessagePage(
  current: InfiniteData<PageResult<MessageDto>, string | null> | undefined,
  latestPage: PageResult<MessageDto>,
): InfiniteData<PageResult<MessageDto>, string | null> {
  if (!current || current.pages.length === 0) {
    return { pages: [latestPage], pageParams: [null] };
  }
  if (current.pages.length === 1) {
    return { pages: [latestPage], pageParams: [null] };
  }
  const existingFirst = current.pages[0];
  if (!existingFirst) {
    return { pages: [latestPage], pageParams: [null] };
  }
  const order: string[] = [];
  const byId = new Map<string, MessageDto>();
  for (const message of existingFirst.items) {
    if (!byId.has(message.id)) order.push(message.id);
    byId.set(message.id, message);
  }
  for (const message of latestPage.items) {
    if (!byId.has(message.id)) order.push(message.id);
    byId.set(message.id, message);
  }
  const mergedItems = order.map((id) => byId.get(id)!);
  if (mergedItems.every((message) => typeof message.serverSequence === 'number')) {
    mergedItems.sort((a, b) => a.serverSequence - b.serverSequence);
  }
  return {
    ...current,
    pages: [
      { items: mergedItems, nextCursor: existingFirst.nextCursor },
      ...current.pages.slice(1),
    ],
  };
}

/**
 * Hook polling định kỳ trang tin nhắn mới nhất rồi cập nhật trực tiếp vào cache React Query
 * thay vì refetch toàn bộ các trang lịch sử; tự tạm dừng khi tab ẩn hoặc hội thoại đã `CLOSED`.
 */
export function useLatestMessagePolling(options: {
  enabled: boolean;
  path: string;
  queryKey: readonly unknown[];
  getStatus: () => ConversationDto['status'] | undefined;
  paginated: boolean;
}) {
  const { enabled, path, queryKey, getStatus, paginated } = options;
  const queryClient = useQueryClient();
  const getStatusRef = useRef(getStatus);
  const queryKeyRef = useRef(queryKey);
  useEffect(() => {
    getStatusRef.current = getStatus;
    queryKeyRef.current = queryKey;
  });
  const keyHash = JSON.stringify(queryKey);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let inFlight = false;

    // Dùng ref và keyHash để timer polling luôn đọc được status/queryKey mới nhất
    // mà không phải tạo lại interval mỗi lần component re-render.
    const pollLatest = async () => {
      if (!active || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (getStatusRef.current() === 'CLOSED') return;
      const key = queryKeyRef.current;
      if (!queryClient.getQueryData(key)) return;
      inFlight = true;
      try {
        const latestPage = paginated
          ? await getPage<MessageDto>(path, { limit: 20 })
          : { items: await requestJson<MessageDto[]>(path), nextCursor: null };
        if (!active) return;
        queryClient.setQueryData<InfiniteData<PageResult<MessageDto>, string | null>>(
          key,
          (current) => mergeLatestMessagePage(current, latestPage),
        );
      } catch {
        // Keep existing messages visible on transient polling errors.
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void pollLatest();
    }, 2_000);
    const onFocusOrOnline = () => {
      void pollLatest();
    };
    window.addEventListener('focus', onFocusOrOnline);
    window.addEventListener('online', onFocusOrOnline);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', onFocusOrOnline);
      window.removeEventListener('online', onFocusOrOnline);
    };
  }, [enabled, path, paginated, keyHash, queryClient]);
}

/**
 * Lấy danh sách hội thoại của tài khoản hiện tại theo phân trang cursor (infinite query),
 * tự polling mỗi 2 giây để cập nhật trạng thái hội thoại theo thời gian thực.
 */
export function useConversations() {
  // Gắn `account` vào query key để tách biệt cache giữa các tài khoản khi đổi phiên đăng nhập.
  const account = useOptionalAuth()?.user?.id;
  return useInfiniteQuery({
    queryKey: ['assistance', 'conversations', 'infinite', account],
    queryFn: ({ pageParam }) =>
      getPage<ConversationDto>('/conversations', { limit: 20, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    refetchInterval: 2_000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchIntervalInBackground: false,
  });
}

/**
 * Tạo hội thoại hỗ trợ mới (chế độ AI hoặc SUPPORT); chèn ngay bản ghi vừa tạo vào đầu cache
 * danh sách hội thoại (optimistic update) rồi `invalidateQueries` để đồng bộ với server.
 */
export function useCreateConversation() {
  const account = useOptionalAuth()?.user?.id;
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      mode?: 'AI' | 'SUPPORT';
      initialMessage?: string;
      clientRequestId?: string;
      title?: string;
      contextType?: ConversationDto['contextType'];
      contextId?: string;
    }) =>
      requestJson<ConversationDto>('/conversations', {
        body: JSON.stringify(input),
        method: 'POST',
      }),
    onSuccess: (created) => {
      queryClient.setQueryData<InfiniteData<PageResult<ConversationDto>, string | null>>(
        ['assistance', 'conversations', 'infinite', account],
        (current) => {
          if (!current || current.pages.length === 0) {
            return { pages: [{ items: [created], nextCursor: null }], pageParams: [null] };
          }
          const [first, ...rest] = current.pages;
          if (!first) {
            return { pages: [{ items: [created], nextCursor: null }], pageParams: [null] };
          }
          return {
            ...current,
            pages: [
              {
                nextCursor: first.nextCursor,
                items: [created, ...first.items.filter((item) => item.id !== created.id)],
              },
              ...rest,
            ],
          };
        },
      );
      void queryClient.invalidateQueries({
        queryKey: ['assistance', 'conversations'],
      });
    },
  });
}

/**
 * Lấy chi tiết một hội thoại theo `conversationId`; tự polling mỗi 2 giây
 * và dừng polling khi hội thoại chuyển sang trạng thái `CLOSED`.
 */
export function useConversation(conversationId: string | undefined) {
  const account = useOptionalAuth()?.user?.id;
  return useQuery({
    enabled: Boolean(conversationId),
    queryKey: ['assistance', 'conversation', conversationId, account],
    queryFn: () =>
      requestJson<ConversationDto>(
        `/conversations/${encodeURIComponent(conversationId!)}`,
      ),
    refetchInterval: (query) =>
      query.state.data?.status === 'CLOSED' ? false : 2_000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchIntervalInBackground: false,
  });
}

/**
 * Lấy danh sách tin nhắn phân trang của hội thoại; tắt auto-refetch mặc định của infinite query
 * và ủy quyền cho `useLatestMessagePolling` để chỉ tải trang mới nhất, tránh refetch lại lịch sử cũ.
 */
export function useConversationMessages(
  conversationId: string | undefined,
  conversationStatus?: ConversationDto['status'],
) {
  const account = useOptionalAuth()?.user?.id;
  const queryClient = useQueryClient();
  const path = conversationId
    ? `/conversations/${encodeURIComponent(conversationId)}/messages`
    : '';
  const queryKey = ['assistance', 'messages', conversationId, 'infinite', account] as const;

  const query = useInfiniteQuery({
    enabled: Boolean(conversationId),
    queryKey,
    queryFn: ({ pageParam }) =>
      getPage<MessageDto>(path, { limit: 20, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useLatestMessagePolling({
    enabled: Boolean(conversationId),
    path,
    queryKey,
    paginated: true,
    getStatus: () =>
      conversationStatus ??
      queryClient.getQueryData<ConversationDto>([
        'assistance',
        'conversation',
        conversationId,
        account,
      ])?.status,
  });

  return query;
}

/**
 * Gửi tin nhắn mới của khách hàng vào hội thoại (`clientMessageId` giúp backend chống gửi trùng),
 * sau đó `invalidateQueries` cho chi tiết hội thoại, tin nhắn và danh sách hội thoại.
 */
export function useAppendConversationMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      conversationId,
      clientMessageId,
      content,
    }: {
      conversationId: string;
      clientMessageId: string;
      content: string;
    }) =>
      requestJson<MessageDto>(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ clientMessageId, content }),
      }),
    onSuccess: (_message, input) => {
      void queryClient.invalidateQueries({
        queryKey: ['assistance', 'conversation', input.conversationId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['assistance', 'messages', input.conversationId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['assistance', 'conversations'],
      });
    },
  });
}

/**
 * Gửi câu hỏi tới trợ lý AI trong ngữ cảnh một hội thoại; tắt `retry` để tránh gọi AI lặp lại
 * gây trùng tin nhắn, và làm mới cache hội thoại + tin nhắn sau khi có câu trả lời.
 */
export function useAskAi() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({
      conversationId,
      question,
      clientMessageId,
    }: {
      conversationId: string;
      question: string;
      clientMessageId: string;
    }) =>
      requestJson<AssistantAnswer>(
        `/conversations/${encodeURIComponent(conversationId)}/ai-ask`,
        { method: 'POST', body: JSON.stringify({ clientMessageId, question }) },
      ),
    onSuccess: (_answer, input) => {
      void queryClient.invalidateQueries({
        queryKey: ['assistance', 'conversation', input.conversationId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['assistance', 'messages', input.conversationId],
      });
    },
  });
}

/**
 * Gửi câu hỏi tới trợ lý AI công khai (không cần đăng nhập); tắt `retry` để tránh
 * lặp yêu cầu suy luận AI và giữ nguyên `sessionId` phía client.
 */
export function useAskPublicAi() {
  return useMutation({
    retry: false,
    mutationFn: (input: {
      question: string;
      clientMessageId: string;
      sessionId?: string;
    }) =>
      requestJson<AssistantAnswer & { sessionId: string }>(
        '/public/assistant/ask',
        { method: 'POST', body: JSON.stringify(input) },
      ),
  });
}

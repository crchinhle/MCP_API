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

export function useConversations() {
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

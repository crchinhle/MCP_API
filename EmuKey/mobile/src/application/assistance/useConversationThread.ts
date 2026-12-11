// Quản lý trạng thái luồng hội thoại hỗ trợ/AI, polling tin nhắn mới và các thao tác gửi, hỏi AI, chuyển nhân viên, đóng luồng ở tầng application.
import * as Crypto from 'expo-crypto';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  appendConversationMessage,
  askConversationAi,
  closeConversation,
  getConversation,
  listConversationMessagesPage,
  MobileApiError,
  requestConversationSupport,
  type MobileConversation,
  type MobileConversationMessage,
} from '../../infrastructure/api/client';
import { useSafeIsFocused } from '../navigation/useSafeFocusRefresh';

// Chu kỳ polling tin nhắn mới khi màn hình đang focus và ứng dụng còn hoạt động.
const POLL_INTERVAL_MS = 5_000;
export const MESSAGES_PAGE_LIMIT = 30;

/**
 * Hợp nhất danh sách tin nhắn, loại trùng theo id hoặc cặp senderType/clientMessageId
 * và sắp xếp tăng dần theo thứ tự serverSequence.
 */
function mergeSortedMessages(
  incoming: readonly MobileConversationMessage[],
): MobileConversationMessage[] {
  const byKey = new Map<string, MobileConversationMessage>();
  for (const msg of incoming) {
    const dedupKey = msg.id || `${msg.senderType}:${msg.clientMessageId}`;
    byKey.set(dedupKey, msg);
  }
  return [...byKey.values()].sort((a, b) => a.serverSequence - b.serverSequence);
}

/**
 * Hook quản lý chi tiết một luồng hội thoại: tải lịch sử phân trang, tự động polling,
 * lưu bản nháp theo từng hội thoại và cung cấp các thao tác gửi tin, hỏi AI, chuyển hỗ trợ, đóng luồng.
 */
export function useConversationThread(conversationId: string | undefined) {
  const [conversation, setConversation] = useState<MobileConversation | null>(null);
  const [messages, setMessages] = useState<MobileConversationMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(Boolean(conversationId));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const [escalating, setEscalating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadOlderError, setLoadOlderError] = useState<string | null>(null);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);

  const isFocused = useSafeIsFocused();
  // Bộ đếm generation và thứ tự load để bỏ qua kết quả cũ khi đổi conversationId hoặc response về không đúng thứ tự.
  const requestGenerationRef = useRef(0);
  const nextLoadRef = useRef(0);
  const appliedLoadRef = useRef(0);
  const loadedGenerationRef = useRef<number | null>(null);
  const olderCursorRef = useRef<string | null>(null);
  const loadingOlderRef = useRef(false);
  const outgoingIdsRef = useRef<Record<string, { body: string; id: string }>>({});
  const sendLockRef = useRef(false);

  const activeId = conversation?.id ?? conversationId;
  const draft = activeId ? drafts[activeId] ?? '' : '';

  const setDraft = useCallback(
    (value: string) => {
      if (!activeId) return;
      setDrafts((current) => ({ ...current, [activeId]: value }));
    },
    [activeId],
  );

  const loadThread = useCallback(
    async (targetId: string, gen: number, isInitial = false) => {
      if (gen !== requestGenerationRef.current) return;
      const load = ++nextLoadRef.current;
      const canApply = () =>
        gen === requestGenerationRef.current && load > appliedLoadRef.current;
      if (isInitial) setLoading(true);
      try {
        const [conv, page] = await Promise.all([
          getConversation(targetId),
          listConversationMessagesPage(targetId, { limit: MESSAGES_PAGE_LIMIT }),
        ]);
        if (gen !== requestGenerationRef.current) return;
        if (load <= appliedLoadRef.current) {
          // Response đến trễ hơn lần load đã áp dụng: chỉ trộn thêm tin nhắn để không ghi đè trạng thái mới hơn.
          setMessages((current) => mergeSortedMessages([...page.items, ...current]));
          return;
        }
        const isFirstSuccessForGen = loadedGenerationRef.current !== gen;
        appliedLoadRef.current = load;
        loadedGenerationRef.current = gen;
        setConversation(conv);
        if (isFirstSuccessForGen) {
          olderCursorRef.current = page.nextCursor;
          setOlderCursor(page.nextCursor);
          setMessages(mergeSortedMessages(page.items));
        } else {
          setMessages((current) => mergeSortedMessages([...current, ...page.items]));
        }
        setError(null);
        setSyncWarning(null);
      } catch {
        if (!canApply()) return;
        appliedLoadRef.current = load;
        if (loadedGenerationRef.current !== gen) {
          setError('Không thể tải nội dung hội thoại.');
        } else {
          // Đã có dữ liệu ban đầu nên chỉ cảnh báo mất đồng bộ nhẹ thay vì chặn toàn màn hình.
          setSyncWarning('Mất kết nối tạm thời — đang tự động kết nối lại.');
        }
      } finally {
        if (gen === requestGenerationRef.current && load === appliedLoadRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const gen = ++requestGenerationRef.current;
    olderCursorRef.current = null;
    loadingOlderRef.current = false;
    setConversation(null);
    setMessages([]);
    setOlderCursor(null);
    setLoadingOlder(false);
    setError(null);
    setLoadOlderError(null);
    setSyncWarning(null);
    if (!conversationId) {
      setLoading(false);
      return;
    }
    void loadThread(conversationId, gen, true);
    return () => {
      requestGenerationRef.current += 1;
    };
  }, [conversationId, loadThread]);

  useEffect(() => {
    // Dừng polling khi không focus hoặc hội thoại đã đóng để tiết kiệm tài nguyên và tránh gọi API thừa.
    if (!conversationId || !isFocused || conversation?.status === 'CLOSED') {
      return undefined;
    }
    const gen = requestGenerationRef.current;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled) return;
      timer = setTimeout(() => {
        if (cancelled) return;
        if (AppState.currentState !== 'background') {
          void loadThread(conversationId, gen, false);
        }
        scheduleNext();
      }, POLL_INTERVAL_MS);
    };

    scheduleNext();

    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void loadThread(conversationId, gen, false);
      }
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      appSub?.remove?.();
    };
  }, [conversation?.status, conversationId, isFocused, loadThread]);

  const sendMessage = useCallback(async (): Promise<boolean> => {
    const target = conversation;
    const content = draft.trim();
    if (
      !target ||
      !content ||
      content.length > 8000 ||
      target.status === 'CLOSED' ||
      target.status === 'AI_ACTIVE' ||
      sendLockRef.current
    ) {
      return false;
    }
    const gen = requestGenerationRef.current;
    const prevOutgoing = outgoingIdsRef.current[target.id];
    // Giữ nguyên clientMessageId khi gửi lại đúng nội dung vừa lỗi để backend khử trùng (idempotency).
    const clientMessageId =
      prevOutgoing?.body === content ? prevOutgoing.id : Crypto.randomUUID();
    outgoingIdsRef.current[target.id] = { body: content, id: clientMessageId };

    sendLockRef.current = true;
    setSending(true);
    setError(null);
    try {
      await appendConversationMessage(target.id, clientMessageId, content);
      delete outgoingIdsRef.current[target.id];
      setDrafts((current) => ({ ...current, [target.id]: '' }));
      await loadThread(target.id, gen, false);
      return true;
    } catch {
      if (gen === requestGenerationRef.current) {
        setError('Không thể gửi tin nhắn. Nội dung được giữ lại để thử lại.');
      }
      return false;
    } finally {
      sendLockRef.current = false;
      if (gen === requestGenerationRef.current) setSending(false);
    }
  }, [conversation, draft, loadThread]);

  const askAi = useCallback(
    async (explicitQuestion?: string): Promise<boolean> => {
      const target = conversation;
      const question = (explicitQuestion ?? draft).trim();
      if (
        !target ||
        !question ||
        question.length > 4000 ||
        target.status !== 'AI_ACTIVE' ||
        sendLockRef.current
      ) {
        return false;
      }
      const gen = requestGenerationRef.current;
      const prevOutgoing = outgoingIdsRef.current[target.id];
      // Tái sử dụng clientMessageId nếu hỏi lại cùng câu hỏi bị lỗi để tránh tạo yêu cầu AI trùng lặp.
      const clientMessageId =
        prevOutgoing?.body === question ? prevOutgoing.id : Crypto.randomUUID();
      outgoingIdsRef.current[target.id] = { body: question, id: clientMessageId };

      sendLockRef.current = true;
      setSending(true);
      setError(null);
      try {
        await askConversationAi(target.id, question, clientMessageId);
        delete outgoingIdsRef.current[target.id];
        if (!explicitQuestion) {
          setDrafts((current) => ({ ...current, [target.id]: '' }));
        }
        await loadThread(target.id, gen, false);
        return true;
      } catch (cause) {
        if (gen === requestGenerationRef.current) {
          if (cause instanceof MobileApiError && cause.code === 'AI_REQUEST_IN_PROGRESS') {
            setError('Yêu cầu AI đang được xử lý. Vui lòng chờ rồi thử lại.');
          } else {
            setError(
              'Không thể hỏi AI lúc này. Bạn có thể thử gửi lại hoặc chuyển cho nhân viên.',
            );
          }
        }
        return false;
      } finally {
        sendLockRef.current = false;
        if (gen === requestGenerationRef.current) setSending(false);
      }
    },
    [conversation, draft, loadThread],
  );

  const escalateToSupport = useCallback(
    async (reason = 'Khách hàng yêu cầu nhân viên hỗ trợ.'): Promise<boolean> => {
      const target = conversation;
      if (!target || target.status !== 'AI_ACTIVE' || escalating) return false;
      const gen = requestGenerationRef.current;
      setEscalating(true);
      setError(null);
      try {
        const updated = await requestConversationSupport(target.id, reason);
        if (gen !== requestGenerationRef.current) return false;
        setConversation(updated);
        await loadThread(target.id, gen, false);
        return true;
      } catch {
        if (gen === requestGenerationRef.current) {
          setError('Chưa chuyển được sang nhân viên hỗ trợ. Vui lòng thử lại.');
        }
        return false;
      } finally {
        if (gen === requestGenerationRef.current) setEscalating(false);
      }
    },
    [conversation, escalating, loadThread],
  );

  const closeThread = useCallback(async (): Promise<boolean> => {
    const target = conversation;
    if (!target || target.status === 'CLOSED' || closing) return false;
    const gen = requestGenerationRef.current;
    setClosing(true);
    setError(null);
    try {
      const closed = await closeConversation(target.id);
      if (gen !== requestGenerationRef.current) return false;
      setConversation(closed);
      return true;
    } catch {
      if (gen === requestGenerationRef.current) {
        setError('Không thể đóng hội thoại.');
      }
      return false;
    } finally {
      if (gen === requestGenerationRef.current) setClosing(false);
    }
  }, [closing, conversation]);

  const loadOlderMessages = useCallback(async (): Promise<boolean> => {
    const cursor = olderCursorRef.current;
    if (!activeId || !cursor || loadingOlderRef.current) {
      return false;
    }
    const gen = requestGenerationRef.current;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    setLoadOlderError(null);
    try {
      const page = await listConversationMessagesPage(activeId, {
        limit: MESSAGES_PAGE_LIMIT,
        cursor,
      });
      if (gen !== requestGenerationRef.current) return false;
      olderCursorRef.current = page.nextCursor;
      setOlderCursor(page.nextCursor);
      setMessages((current) => mergeSortedMessages([...page.items, ...current]));
      return true;
    } catch {
      if (gen === requestGenerationRef.current) {
        setLoadOlderError('Không thể tải tin nhắn cũ hơn. Vui lòng thử lại.');
      }
      return false;
    } finally {
      if (gen === requestGenerationRef.current) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, [activeId]);

  return {
    conversation,
    messages,
    draft,
    setDraft,
    loading,
    loadingOlder,
    hasOlderMessages: Boolean(olderCursor),
    sending,
    closing,
    escalating,
    error,
    loadOlderError,
    syncWarning,
    reload: () => {
      if (!conversationId) return Promise.resolve();
      return loadThread(conversationId, requestGenerationRef.current, !conversation);
    },
    loadOlderMessages,
    sendMessage,
    askAi,
    escalateToSupport,
    closeThread,
  };
}

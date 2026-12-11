// Quản lý phiên hỏi đáp trợ lý AI công khai dành cho khách chưa đăng nhập ở tầng application.
import * as Crypto from 'expo-crypto';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  askPublicAi,
  type MobileConversationMessage,
} from '../../infrastructure/api/client';
import { describeRequestError } from '../requestError';

/**
 * Hook quản lý hội thoại AI chế độ khách (guest): giữ sessionId tạm, gửi câu hỏi tới API công khai,
 * cập nhật tin nhắn cục bộ và hỗ trợ reset phiên.
 */
export function useGuestAssistant() {
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<MobileConversationMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failedIntentRef = useRef<{ question: string; id: string } | undefined>(undefined);
  const lockRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
    };
  }, []);

  const ask = useCallback(
    async (explicitQuestion?: string): Promise<boolean> => {
      const question = (explicitQuestion ?? draft).trim();
      if (!question || question.length > 4000 || lockRef.current) return false;

      const gen = generationRef.current;
      // Giữ nguyên clientMessageId nếu người dùng thử gửi lại đúng câu hỏi trước đó bị lỗi để đảm bảo idempotency.
      const intent =
        failedIntentRef.current?.question === question
          ? failedIntentRef.current
          : { question, id: Crypto.randomUUID() };
      failedIntentRef.current = intent;

      const userMessage: MobileConversationMessage = {
        id: intent.id,
        conversationId: sessionId ?? 'guest',
        clientMessageId: intent.id,
        serverSequence: messages.length + 1,
        senderType: 'CUSTOMER',
        content: question,
      };

      setMessages((current) =>
        current.some((item) => item.clientMessageId === intent.id)
          ? current
          : [...current, userMessage],
      );

      lockRef.current = true;
      setPending(true);
      setError(null);
      try {
        const result = await askPublicAi({
          question,
          clientMessageId: intent.id,
          ...(sessionId ? { sessionId } : {}),
        });
        if (gen !== generationRef.current) return false;
        if (result.sessionId) setSessionId(result.sessionId);
        const aiMessage: MobileConversationMessage = {
          id: `${intent.id}:ai`,
          conversationId: result.sessionId || sessionId || 'guest',
          clientMessageId: intent.id,
          serverSequence: messages.length + 2,
          senderType: 'AI',
          content: result.answer,
          grounded: result.grounded,
          citationDetails: result.citationDetails,
          ...(result.intent ? { intent: result.intent } : {}),
          ...(result.outcome ? { outcome: result.outcome } : {}),
          ...(result.catalogSources ? { catalogSources: result.catalogSources } : {}),
          ...(result.recommendations ? { recommendations: result.recommendations } : {}),
        };
        setMessages((current) => [
          ...current.filter((item) => item.id !== aiMessage.id),
          aiMessage,
        ]);
        if (result.outcome === 'PROVIDER_UNAVAILABLE') {
          // Giữ lại failedIntentRef và bản nháp khi AI tạm ngưng để người dùng có thể bấm gửi lại ngay.
          setError('Dịch vụ AI tạm thời không khả dụng. Bạn có thể thử gửi lại.');
        } else {
          failedIntentRef.current = undefined;
          if (!explicitQuestion) setDraft('');
        }
        return true;
      } catch (cause) {
        if (gen !== generationRef.current) return false;
        setError(
          describeRequestError(cause, 'Không thể hỏi trợ lý AI lúc này. Vui lòng thử lại.', {
            rateLimited: 'Bạn gửi quá nhiều yêu cầu. Vui lòng chờ một chút rồi thử lại.',
          }),
        );
        return false;
      } finally {
        lockRef.current = false;
        if (gen === generationRef.current) {
          setPending(false);
        }
      }
    },
    [draft, messages.length, sessionId],
  );

  const reset = useCallback(() => {
    // Tăng generation để hủy hiệu lực các request đang chờ phản hồi trước khi reset.
    generationRef.current += 1;
    lockRef.current = false;
    setSessionId(undefined);
    setMessages([]);
    setDraft('');
    setPending(false);
    setError(null);
    failedIntentRef.current = undefined;
  }, []);

  return {
    sessionId,
    messages,
    draft,
    setDraft,
    pending,
    error,
    ask,
    reset,
  };
}

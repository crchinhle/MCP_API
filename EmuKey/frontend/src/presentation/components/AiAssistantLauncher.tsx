/**
 * Tầng presentation: Widget trợ lý AI nổi ở góc màn hình.
 * Hỗ trợ hai chế độ: khách vãng lai (lưu phiên tạm trong `sessionStorage`) và khách hàng đã đăng nhập
 * (lưu hội thoại trên server, tải lịch sử phân trang và cho phép chuyển tiếp sang nhân viên hỗ trợ).
 */
import {
  CloseOutlined,
  CustomerServiceOutlined,
  PlusOutlined,
  SendOutlined,
} from '@ant-design/icons';
import { Button, FloatButton } from 'antd';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Link } from 'react-router-dom';
import {
  mergeMessagePages,
  useAppendConversationMessage,
  useAskAi,
  useAskPublicAi,
  useConversation,
  useConversationMessages,
  useCreateConversation,
  type AssistantMetadata,
  type CatalogSource,
  type MessageDto,
} from '../../application/assistance/assistanceQueries';
import { useRequestSupport } from '../../application/assistance/supportQueries';
import {
  useOptionalAuth,
  type ApiRequestError,
} from '../../application/auth/authContext';
import { KnowledgeCitations } from './KnowledgeCitations';
import './AiAssistant.css';

const panelId = 'emukey-ai-assistant-panel';
// Định dạng UUID dùng để xác thực `sessionId` của khách vãng lai trước khi khôi phục hoặc lưu.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type ChatMessage = Pick<
  MessageDto,
  'id' | 'clientMessageId' | 'senderType' | 'content' | 'citationDetails' | 'createdAt'
> &
  Partial<AssistantMetadata>;
type GuestSession = { sessionId?: string | undefined; messages: ChatMessage[] };
type FailedIntent = { question: string; id: string };

function readStorage(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value?: string) {
  try {
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    /* Chat remains usable when browser storage is disabled. */
  }
}
// Khôi phục phiên chat của khách vãng lai từ `sessionStorage`, chỉ giữ tối đa 40 tin nhắn gần nhất.
function restoreGuest(key: string): GuestSession {
  try {
    const saved = JSON.parse(readStorage(key) ?? 'null') as GuestSession | null;
    if (
      saved?.sessionId &&
      uuid.test(saved.sessionId) &&
      Array.isArray(saved.messages)
    ) {
      return {
        sessionId: saved.sessionId,
        messages: saved.messages.slice(-40),
      };
    }
  } catch {
    /* Invalid or unavailable storage starts a new session. */
  }
  return { messages: [] };
}

/**
 * Kiểm tra một tin nhắn cục bộ (optimistic) đã xuất hiện trong lịch sử trả về từ server hay chưa,
 * tránh hiển thị trùng lặp khi gộp `serverMessages` với `localMessages`.
 */
function isPersisted(message: ChatMessage, history: MessageDto[]) {
  if (
    history.some(
      (saved) =>
        saved.clientMessageId === message.clientMessageId &&
        saved.senderType === message.senderType,
    )
  )
    return true;
  if (message.senderType !== 'AI') return false;
  // The backend derives a different idempotency UUID for the AI response.
  // Match it to the answer following this customer turn, never by answer text.
  const questionIndex = history.findIndex(
    (saved) =>
      saved.senderType === 'CUSTOMER' &&
      saved.clientMessageId === message.clientMessageId,
  );
  if (questionIndex < 0) return false;
  for (const saved of history.slice(questionIndex + 1)) {
    if (saved.senderType === 'CUSTOMER') return false;
    if (saved.senderType === 'AI') return true;
  }
  return false;
}

/**
 * Hiển thị danh sách nút liên kết nguồn sản phẩm đã loại bỏ trùng theo `productCode`.
 */
function CatalogSources({ sources }: { sources: CatalogSource[] }) {
  const unique = sources.filter(
    (source, index) =>
      sources.findIndex((item) => item.productCode === source.productCode) ===
      index,
  );
  return unique.length ? (
    <nav className="emu-ai-sources" aria-label="Nguồn sản phẩm">
      {unique.map((source) => (
        <Button
          key={source.productCode}
          href={`/products/${encodeURIComponent(source.productCode)}`}
        >
          Xem nguồn: {source.productName}
        </Button>
      ))}
    </nav>
  ) : null;
}

/**
 * Render một bong bóng tin nhắn (hệ thống, khách hàng, trợ lý AI hoặc hỗ trợ) kèm nguồn tham khảo nếu là AI.
 */
function MessageBubble({ message }: { message: ChatMessage }) {
  const ai = message.senderType === 'AI';
  if (message.senderType === 'SYSTEM') return <article className="emu-ai-system"><small>Thông báo hệ thống</small><p>{message.content}</p>{message.createdAt ? <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</time> : null}</article>;
  return (
    <article
      className={`emu-ai-message ${message.senderType === 'CUSTOMER' ? 'emu-ai-message-user' : ''}`}
    >
      <span className="emu-ai-speaker">
        {message.senderType === 'CUSTOMER'
          ? 'Bạn'
          : ai
            ? 'Trợ lý AI'
            : 'Hỗ trợ'}
      </span>
      <div className="emu-ai-bubble">
        <p>{message.content}</p>
        {message.createdAt ? <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</time> : null}
        {ai ? (
          <>
            <CatalogSources
              sources={[
                ...(message.recommendations ?? []),
                ...(message.catalogSources ?? []),
              ]}
            />
            {message.citationDetails?.length ? (
              <KnowledgeCitations citations={message.citationDetails} />
            ) : null}
          </>
        ) : null}
      </div>
    </article>
  );
}

/**
 * Component bọc ngoài widget trợ lý AI; đổi `key` theo `user.id` và `user.role`
 * để tự động reset toàn bộ state hội thoại khi người dùng đăng nhập, đăng xuất hoặc đổi tài khoản.
 */
export function AiAssistantLauncher() {
  const auth = useOptionalAuth();
  return (
    <AssistantSession
      key={`${auth?.user?.id ?? 'guest'}:${auth?.user?.role ?? 'guest'}`}
    />
  );
}

/**
 * Phiên làm việc chính của hộp thoại trợ lý AI: quản lý gửi câu hỏi, retry khi lỗi,
 * tải thêm tin nhắn cũ mà không giật cuộn và bàn giao hội thoại sang nhân viên hỗ trợ.
 */
function AssistantSession() {
  const auth = useOptionalAuth();
  const customer = auth?.user?.role === 'CUSTOMER';
  const account = auth?.user?.id ?? 'guest';
  const conversationKey = `emukey-ai-conversation:${account}`;
  const guestKey = `emukey-ai-guest-session:${account}`;
  const [guest, setGuest] = useState(() => restoreGuest(guestKey));
  const [conversationId, setConversationId] = useState<string | undefined>(
    () => (customer ? (readStorage(conversationKey) ?? undefined) : undefined),
  );
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [localMessages, setLocalMessages] = useState<ChatMessage[]>([]);
  const [failed, setFailed] = useState<FailedIntent>();
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [handedOff, setHandedOff] = useState(false);
  const [busy, setBusy] = useState(false);
  // Synchronous guard: state updates alone cannot lock same-tick submissions.
  // https://react.dev/reference/react/useRef#referencing-a-value-with-a-ref
  const lock = useRef(false);
  const active = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<ComponentRef<typeof FloatButton>>(null);
  const messageArea = useRef<HTMLDivElement>(null);
  const prependAnchor = useRef<{ scrollHeight: number; scrollTop: number; firstId: string | undefined } | null>(null);
  const previousLastId = useRef<string | undefined>(undefined);
  const composing = useRef(false);
  const create = useCreateConversation();
  const askCustomer = useAskAi();
  const askPublic = useAskPublicAi();
  const append = useAppendConversationMessage();
  const support = useRequestSupport();
  const activeConversationId = open && customer ? conversationId : undefined;
  const conversation = useConversation(activeConversationId);
  const history = useConversationMessages(
    activeConversationId,
    conversation.data?.status,
  );
  const conversationStatus = conversation.data?.status;
  const closed = conversationStatus === 'CLOSED';
  const handed =
    handedOff ||
    Boolean(conversationStatus && conversationStatus !== 'AI_ACTIVE');
  // Chế độ nhắn trực tiếp với nhân viên hỗ trợ sau khi hội thoại đã chuyển và chưa đóng.
  const staffChat = handed && !closed;
  const historyFailed = customer && (history.isError || conversation.isError);
  const restoring =
    customer &&
    Boolean(conversationId) &&
    (history.isPending || conversation.isPending);
  const serverMessages = useMemo(
    () => mergeMessagePages(history.data?.pages),
    [history.data?.pages],
  );
  // Bỏ hẳn tin cục bộ đã được server lưu; nếu không, khi tin đó trôi khỏi trang mới nhất nó sẽ hiện lại ở cuối.
  useEffect(() => {
    setLocalMessages((current) => {
      const pending = current.filter(
        (message) => !isPersisted(message, serverMessages),
      );
      return pending.length === current.length ? current : pending;
    });
  }, [serverMessages]);
  const messages = customer
    ? [
        ...serverMessages,
        ...localMessages.filter(
          (message) => !isPersisted(message, serverMessages),
        ),
      ]
    : guest.messages;
  const lastAi = [...messages]
    .reverse()
    .find((message) => message.senderType === 'AI');
  // Khi đã có tin nhắn AI với outcome cần hỗ trợ thêm, hiển thị nút chuyển sang nhân viên hỗ trợ.
  const canSupport =
    lastAi?.outcome &&
    ['SUPPORT_REQUIRED', 'NO_SOURCES', 'PROVIDER_UNAVAILABLE'].includes(
      lastAi.outcome,
    );

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (open && !busy) input.current?.focus();
  }, [open, busy]);
  const firstMessageId = messages[0]?.id;
  const lastMessageId = messages.at(-1)?.id;
  // Giữ nguyên vị trí cuộn hiện tại khi prepend các trang tin nhắn cũ hơn vào đầu danh sách.
  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    if (!anchor || !messageArea.current) return;
    if (firstMessageId && firstMessageId !== anchor.firstId) {
      const delta = messageArea.current.scrollHeight - anchor.scrollHeight;
      messageArea.current.scrollTop = anchor.scrollTop + Math.max(0, delta);
      prependAnchor.current = null;
    } else if (!history.isFetchingNextPage) {
      prependAnchor.current = null;
    }
  }, [firstMessageId, messages.length, history.isFetchingNextPage]);
  // Tự động cuộn xuống cuối khi có tin nhắn mới, đang xử lý hoặc vừa mở hộp thoại (trừ lúc đang tải tin cũ).
  useEffect(() => {
    const area = messageArea.current;
    if (!area) return;
    if (lastMessageId !== previousLastId.current || busy || open) {
      if (!prependAnchor.current) {
        area.scrollTop = area.scrollHeight;
      }
      previousLastId.current = lastMessageId;
    }
  }, [lastMessageId, busy, open]);
  // Đồng bộ chiều cao panel với `visualViewport` để bàn phím ảo trên di động không che mất khung nhập liệu.
  useEffect(() => {
    if (!open || !window.visualViewport) return;
    const viewport = window.visualViewport;
    const resize = () => {
      document
        .getElementById(panelId)
        ?.style.setProperty('--emu-ai-viewport', `${viewport.height}px`);
      document
        .getElementById(panelId)
        ?.style.setProperty('--emu-ai-top', `${viewport.offsetTop}px`);
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    launcher.current?.focus();
  };
  // Bắt đầu hội thoại mới: xóa phiên đã lưu trong sessionStorage và reset toàn bộ trạng thái cục bộ.
  const newChat = () => {
    if (lock.current) return;
    store(customer ? conversationKey : guestKey);
    setConversationId(undefined);
    setGuest({ messages: [] });
    setLocalMessages([]);
    setFailed(undefined);
    setError('');
    setBlocked(false);
    setHandedOff(false);
    setQuestion('');
    input.current?.focus();
  };
  // Gửi câu hỏi tới AI hoặc tin nhắn trực tiếp cho nhân viên hỗ trợ; tái sử dụng `clientMessageId` khi retry để đảm bảo idempotent.
  const submit = async (retry?: FailedIntent) => {
    const text = (retry?.question ?? question).trim();
    const sendingToStaff = customer && handed;
    if (
      !text ||
      text.length > 4000 ||
      lock.current ||
      closed ||
      blocked ||
      restoring ||
      historyFailed ||
      auth?.loading ||
      (sendingToStaff && !conversationId)
    )
      return;
    lock.current = true;
    setBusy(true);
    setError('');
    const intent =
      retry ??
      (failed?.question === text
        ? failed
        : { question: text, id: crypto.randomUUID() });
    const userMessage: ChatMessage = {
      id: intent.id,
      clientMessageId: intent.id,
      senderType: 'CUSTOMER',
      content: text,
    };
    const appendUser = (current: ChatMessage[]) =>
      current.some((message) => message.clientMessageId === intent.id)
        ? current
        : [...current, userMessage];
    if (customer) setLocalMessages(appendUser);
    else
      setGuest((current) => ({
        ...current,
        messages: appendUser(current.messages),
      }));
    try {
      if (sendingToStaff) {
        await append.mutateAsync({
          conversationId: conversationId!,
          clientMessageId: intent.id,
          content: text,
        });
        if (!active.current) return;
        setQuestion('');
        setFailed(undefined);
        return;
      }
      let result;
      let activeId = conversationId;
      if (customer) {
        const id =
          conversationId ??
          (
            await create.mutateAsync({
              contextType: 'GENERAL',
              title: 'Hỏi trợ lý AI',
            })
          ).id;
        if (!active.current) return;
        activeId = id;
        setConversationId(id);
        store(conversationKey, id);
        result = await askCustomer.mutateAsync({
          conversationId: id,
          question: text,
          clientMessageId: intent.id,
        });
      } else {
        result = await askPublic.mutateAsync({
          question: text,
          clientMessageId: intent.id,
          ...(guest.sessionId ? { sessionId: guest.sessionId } : {}),
        });
      }
      if (!active.current) return;
      const response: ChatMessage = {
        ...result,
        id: `${intent.id}:ai`,
        clientMessageId: intent.id,
        senderType: 'AI',
        content: result.answer,
      };
      if (customer) setLocalMessages((current) => [...current, response]);
      else {
        const sessionId =
          'sessionId' in result &&
          typeof result.sessionId === 'string' &&
          uuid.test(result.sessionId)
            ? result.sessionId
            : guest.sessionId;
        setGuest((current) => {
          const next = {
            sessionId,
            messages: [
              ...current.messages.filter(
                (message) => message.id !== response.id,
              ),
              response,
            ].slice(-40),
          };
          if (sessionId) store(guestKey, JSON.stringify(next));
          return next;
        });
      }
      if (!customer && result.outcome === 'PROVIDER_UNAVAILABLE') {
        setQuestion(text);
        setFailed(intent);
        setError('Dịch vụ AI tạm thời không khả dụng. Bạn có thể thử gửi lại.');
      } else {
        setQuestion('');
        setFailed(undefined);
      }
      // Tự chuyển sang nhân viên ngay khi AI xác định cần hỗ trợ trực tiếp cho khách đã đăng nhập.
      if (customer && activeId && result.outcome === 'SUPPORT_REQUIRED') {
        try {
          await support.mutateAsync({
            conversationId: activeId,
            reason: 'Khách hàng cần nhân viên hỗ trợ trực tiếp.',
          });
          if (active.current) setHandedOff(true);
        } catch {
          if (active.current) {
            setError('Chưa thể chuyển sang nhân viên hỗ trợ. Vui lòng thử lại.');
          }
        }
      }
    } catch (cause) {
      if (!active.current) return;
      const status = Number((cause as ApiRequestError)?.status);
      const code = (cause as ApiRequestError)?.code;
      setFailed(intent);
      setBlocked(false);
      if (
        !sendingToStaff &&
        customer &&
        status === 409 &&
        code === 'CONVERSATION_STATE_INVALID'
      ) {
        // Hội thoại vừa được chuyển ở tab khác: đồng bộ lại trạng thái và giữ nội dung để gửi cho nhân viên.
        setFailed(undefined);
        setLocalMessages((current) =>
          current.filter((message) => message.clientMessageId !== intent.id),
        );
        setQuestion(text);
        setError('Hội thoại đã chuyển sang nhân viên. Vui lòng gửi lại.');
        void conversation.refetch();
      } else if (!sendingToStaff && code === 'AI_REQUEST_IN_PROGRESS') {
        setError(
          'Yêu cầu AI đang được xử lý. Vui lòng chờ một chút rồi thử gửi lại.',
        );
      } else if (!sendingToStaff && code === 'AI_SOURCES_CHANGED') {
        // This intent can no longer be replayed against its original sources.
        setFailed(undefined);
        setQuestion(text);
        setError(
          'Nguồn tham khảo đã thay đổi. Vui lòng gửi lại câu hỏi để nhận câu trả lời mới.',
        );
        if (!customer)
          setGuest((current) => {
            const next = {
              ...current,
              messages: current.messages.filter(
                (message) => message.id !== `${intent.id}:ai`,
              ),
            };
            if (next.sessionId) store(guestKey, JSON.stringify(next));
            return next;
          });
      } else if (
        [401, 403, 404].includes(status) ||
        [
          'CONVERSATION_STATE_INVALID',
          'CONVERSATION_CLOSED',
          'CONVERSATION_ACCESS_DENIED',
          'CONVERSATION_NOT_FOUND',
        ].includes(code ?? '')
      ) {
        if (sendingToStaff && code === 'CONVERSATION_CLOSED') {
          void conversation.refetch();
        }
        setBlocked(true);
        setError(
          status === 401
            ? 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
            : status === 403
              ? 'Bạn không có quyền truy cập hội thoại này.'
              : status === 404
                ? 'Phiên hội thoại không còn khả dụng hoặc đã hết hạn. Hãy bắt đầu hội thoại mới.'
                : sendingToStaff
                  ? 'Hội thoại đã kết thúc. Hãy bắt đầu hội thoại mới.'
                  : 'Hội thoại đã kết thúc hoặc chuyển sang hỗ trợ.',
        );
      } else if (sendingToStaff) {
        setError(
          status === 429
            ? 'Bạn gửi quá nhiều yêu cầu. Vui lòng chờ một chút rồi thử lại.'
            : status === 409
              ? 'Chưa thể gửi tin nhắn. Vui lòng thử gửi lại.'
              : status === 400
                ? 'Tin nhắn chưa hợp lệ. Vui lòng chỉnh sửa và gửi lại.'
                : status >= 500
                  ? 'Không thể gửi tin nhắn lúc này. Bạn có thể thử gửi lại.'
                  : 'Không thể kết nối. Kiểm tra mạng và thử gửi lại.',
        );
      } else
        setError(
          status === 429
            ? 'Bạn gửi quá nhiều yêu cầu. Vui lòng chờ một chút rồi thử lại.'
            : status === 409
              ? 'Yêu cầu AI chưa thể hoàn tất. Vui lòng thử gửi lại.'
              : status === 400
                ? 'Câu hỏi chưa hợp lệ. Vui lòng chỉnh sửa và gửi lại.'
                : status >= 500
                  ? 'Dịch vụ AI tạm thời không khả dụng. Bạn có thể thử gửi lại.'
                  : 'Không thể kết nối. Kiểm tra mạng và thử gửi lại.',
        );
    } finally {
      lock.current = false;
      if (active.current) {
        setBusy(false);
        input.current?.focus();
      }
    }
  };
  // Gọi API yêu cầu nhân viên hỗ trợ tiếp quản hội thoại hiện tại của khách hàng.
  const requestSupport = async () => {
    if (!conversationId || !canSupport || handed || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await support.mutateAsync({
        conversationId,
        reason: 'Khách hàng yêu cầu nhân viên hỗ trợ sau tư vấn AI.',
      });
      if (active.current) setHandedOff(true);
    } catch {
      if (active.current)
        setError('Chưa thể chuyển sang nhân viên hỗ trợ. Vui lòng thử lại.');
    } finally {
      lock.current = false;
      if (active.current) setBusy(false);
    }
  };

  return (
    <>
      <FloatButton
        ref={launcher}
        className="ai-assistant-launcher"
        aria-label="Mở trợ lý AI"
        aria-controls={panelId}
        aria-expanded={open}
        icon={<CustomerServiceOutlined />}
        content={<span className="ai-launcher-label" aria-hidden="true">Trợ lý AI</span>}
        shape="square"
        type="primary"
        onClick={() => (open ? close() : setOpen(true))}
      />
      {open ? (
        <section
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby="emu-ai-title"
          className="emu-ai-panel"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
        >
          <header className="emu-ai-header">
            <div>
              <h2 id="emu-ai-title">Trợ lý AI EmuKey</h2>
              <p>
                {staffChat
                  ? 'Đang trò chuyện với nhân viên hỗ trợ'
                  : 'Tư vấn sản phẩm và hướng dẫn sử dụng'}
              </p>
            </div>
            <Button
              aria-label="Hội thoại mới"
              title="Hội thoại mới"
              type="text"
              icon={<PlusOutlined />}
              disabled={busy}
              onClick={newChat}
            />
            <Button
              aria-label="Đóng trợ lý AI"
              type="text"
              icon={<CloseOutlined />}
              onClick={close}
            />
          </header>
          <div
            className="emu-ai-messages"
            ref={messageArea}
            role="log"
            aria-label="Tin nhắn hội thoại"
            aria-live="polite"
            aria-relevant="additions"
            aria-busy={busy || restoring}
          >
            {!messages.length && !restoring ? (
              <div className="emu-ai-welcome">
                <CustomerServiceOutlined aria-hidden="true" />
                <h3>Tôi có thể giúp gì cho bạn?</h3>
                <p>
                  Hỏi về sản phẩm, so sánh gói bản quyền hoặc tìm hướng dẫn sử
                  dụng từ nguồn đã xác thực.
                </p>
                <Link to="/products">Khám phá sản phẩm</Link>
              </div>
            ) : null}
            {restoring ? <p role="status">Đang khôi phục hội thoại…</p> : null}
            {customer && history.hasNextPage ? (
              <div className="emu-ai-load-older">
                <Button
                  size="small"
                  loading={history.isFetchingNextPage}
                  onClick={() => {
                    if (messageArea.current) {
                      prependAnchor.current = {
                        scrollHeight: messageArea.current.scrollHeight,
                        scrollTop: messageArea.current.scrollTop,
                        firstId: firstMessageId,
                      };
                    }
                    void history.fetchNextPage();
                  }}
                >
                  Tải tin cũ hơn
                </Button>
              </div>
            ) : null}
            {messages.map((message) => (
              <MessageBubble
                key={`${message.id}:${message.senderType}`}
                message={message}
              />
            ))}
            {busy ? (
              <p className="emu-ai-working" role="status">
                {support.isPending
                  ? 'Đang chuyển yêu cầu hỗ trợ…'
                  : staffChat || append.isPending
                    ? 'Đang gửi tin nhắn…'
                    : 'Trợ lý đang xử lý…'}
              </p>
            ) : null}
          </div>
          <footer className="emu-ai-footer">
            {historyFailed ? (
              <div role="alert">
                <p>
                  Không thể khôi phục hội thoại. Vui lòng tải lại lịch sử hoặc
                  bắt đầu hội thoại mới.
                </p>
                <Button
                  onClick={() => {
                    void history.refetch();
                    void conversation.refetch();
                  }}
                >
                  Tải lại lịch sử
                </Button>
              </div>
            ) : null}
            {error ? (
              <div role="alert" className="emu-ai-error">
                <p>{error}</p>
                {failed && !blocked ? (
                  <Button disabled={busy} onClick={() => void submit(failed)}>
                    Thử gửi lại
                  </Button>
                ) : null}
                {blocked && !closed ? (
                  <Button disabled={busy} onClick={newChat}>
                    Bắt đầu hội thoại mới
                  </Button>
                ) : null}
              </div>
            ) : null}
            {handed ? (
              <div className="emu-ai-handoff" role="status">
                {closed ? (
                  <p>Hội thoại đã hoàn tất.</p>
                ) : conversationStatus === 'SUPPORT_ACTIVE' ? (
                  <p>Nhân viên hỗ trợ đang trò chuyện với bạn.</p>
                ) : (
                  <>
                    <p>Đã chuyển sang nhân viên hỗ trợ.</p>
                    <p className="emu-ai-handoff-hint">
                      Bạn có thể nhắn tiếp tại đây.
                    </p>
                  </>
                )}
                <div className="emu-ai-handoff-actions">
                  {closed ? (
                    <Button size="small" disabled={busy} onClick={newChat}>
                      Bắt đầu hội thoại mới
                    </Button>
                  ) : null}
                  {conversationId ? (
                    <Link
                      to={`/buyer/support?conversationId=${encodeURIComponent(conversationId)}`}
                      onClick={() => setOpen(false)}
                    >
                      Mở hội thoại hỗ trợ
                    </Link>
                  ) : null}
                </div>
              </div>
            ) : canSupport ? (
              <div className="emu-ai-support">
                {customer ? (
                  <Button
                    disabled={busy || blocked}
                    onClick={() => void requestSupport()}
                  >
                    Liên hệ nhân viên hỗ trợ
                  </Button>
                ) : (
                  <Link to="/auth" onClick={() => setOpen(false)}>
                    Liên hệ nhân viên hỗ trợ
                  </Link>
                )}
              </div>
            ) : null}
            <form
              className="emu-ai-composer"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <label htmlFor="emu-ai-question">
                {staffChat
                  ? 'Tin nhắn cho nhân viên hỗ trợ'
                  : 'Câu hỏi cho trợ lý AI'}
              </label>
              <div>
                <textarea
                  id="emu-ai-question"
                  ref={input}
                  rows={2}
                  maxLength={4000}
                  placeholder={
                    staffChat
                      ? 'Nhập tin nhắn cho nhân viên…'
                      : 'Nhập câu hỏi của bạn…'
                  }
                  value={question}
                  disabled={
                    busy ||
                    closed ||
                    blocked ||
                    restoring ||
                    historyFailed ||
                    auth?.loading
                  }
                  onChange={(event) => {
                    setQuestion(event.target.value);
                    if (failed && event.target.value.trim() !== failed.question)
                      setFailed(undefined);
                  }}
                  onCompositionStart={() => {
                    composing.current = true;
                  }}
                  onCompositionEnd={() => {
                    composing.current = false;
                  }}
                  // Bỏ qua phím Enter khi đang gõ tổ hợp bộ gõ tiếng Việt/IME (`composing` hoặc `keyCode === 229`).
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !composing.current &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                />
                <Button
                  type="primary"
                  htmlType="submit"
                  icon={<SendOutlined />}
                  aria-label={staffChat ? 'Gửi tin nhắn' : 'Gửi câu hỏi'}
                  loading={busy}
                  disabled={
                    !question.trim() ||
                    busy ||
                    closed ||
                    blocked ||
                    restoring ||
                    historyFailed ||
                    Boolean(auth?.loading)
                  }
                />
              </div>
              <small>Enter để gửi · Shift+Enter để xuống dòng</small>
            </form>
          </footer>
        </section>
      ) : null}
    </>
  );
}

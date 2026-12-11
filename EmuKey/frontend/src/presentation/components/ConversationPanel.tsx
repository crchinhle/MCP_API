/**
 * Tầng presentation: Khung hội thoại dùng chung cho màn hình hỗ trợ khách hàng và console hỗ trợ.
 * Quản lý lịch sử tin nhắn phân trang, lưu bản nháp vào `sessionStorage`, gửi tin nhắn idempotent
 * theo `clientMessageId`, theo dõi trạng thái mạng online/offline và hỗ trợ trả lời nhanh.
 */
import { DownOutlined, MessageOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, Button, Dropdown, Input, type GetRef } from 'antd';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import type { ConversationMessage } from '../../domain/workspace';
import type { CatalogSourceDto, CitationDetailDto } from '../../infrastructure/api/generated';
import { KnowledgeCitations } from './KnowledgeCitations';
import { EmptyState } from './WorkspacePrimitives';

interface ConversationPanelProps {
  readonly initialMessages: readonly (ConversationMessage & {
    citationDetails?: CitationDetailDto[];
    catalogSources?: CatalogSourceDto[];
  })[];
  readonly draftKey?: string;
  readonly inputLabel: string;
  readonly loading?: boolean;
  readonly loadError?: boolean;
  readonly onRetryLoad?: () => void;
  readonly hasOlderMessages?: boolean;
  readonly loadingOlderMessages?: boolean;
  readonly onLoadOlderMessages?: () => void;
  readonly submitLabel: string;
  readonly author: ConversationMessage['author'];
  readonly suggestion?: string;
  readonly quickReplies?: readonly { label: string; text: string }[];
  readonly onSubmit?: (content: string, clientMessageId: string) => Promise<unknown>;
  readonly onAskAi?: (question: string, clientMessageId: string) => Promise<unknown>;
  readonly readOnly?: boolean;
  readonly readOnlyReason?: string | undefined;
}

/**
 * Hiển thị dòng thời gian hội thoại và khung soạn thảo tin nhắn (hỗ trợ cả gửi cho nhân viên và hỏi AI).
 * Lưu nháp kèm `draftRequest` theo `draftKey` để tránh gửi trùng khi người dùng thử lại sau lỗi mạng.
 */
export function ConversationPanel({
  initialMessages,
  author,
  inputLabel,
  loading = false,
  loadError = false,
  onRetryLoad,
  hasOlderMessages = false,
  loadingOlderMessages = false,
  onLoadOlderMessages,
  submitLabel,
  suggestion,
  quickReplies,
  onSubmit,
  onAskAi,
  readOnly = false,
  readOnlyReason = 'Hội thoại đã hoàn tất. Không thể gửi thêm tin nhắn ở trạng thái này.',
  draftKey,
}: ConversationPanelProps) {
  const inputId = useId();
  const input = useRef<GetRef<typeof Input.TextArea>>(null);
  const [draft, setDraft] = useState(() => {
    try {
      return draftKey ? sessionStorage.getItem(draftKey) ?? '' : '';
    } catch {
      return '';
    }
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const draftRequest = useRef<{ askAi: boolean; body: string; id: string } | undefined>(undefined);
  const lock = useRef(false);
  const area = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const previousLast = useRef<string | undefined>(undefined);
  const prependAnchor = useRef<{ scrollHeight: number; scrollTop: number; firstId: string | undefined } | null>(null);
  const [newMessages, setNewMessages] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const firstMessageId = initialMessages[0]?.id;
  const lastMessageId = initialMessages.at(-1)?.id;
  // Giới hạn độ dài tin nhắn chặt hơn (4000 ký tự) khi panel có chế độ hỏi AI.
  const maxLength = onAskAi ? 4000 : 8000;

  // Theo dõi trạng thái kết nối mạng của trình duyệt để cảnh báo và khóa gửi tin khi ngoại tuyến.
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  // Bù `scrollTop` theo mức tăng `scrollHeight` khi prepend tin cũ để màn hình không bị nhảy lên đầu.
  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    if (!anchor || !area.current) return;
    if (firstMessageId && firstMessageId !== anchor.firstId) {
      const delta = area.current.scrollHeight - anchor.scrollHeight;
      area.current.scrollTop = anchor.scrollTop + Math.max(0, delta);
      prependAnchor.current = null;
    } else if (!loadingOlderMessages) {
      prependAnchor.current = null;
    }
  }, [firstMessageId, initialMessages.length, loadingOlderMessages]);

  // Nếu người dùng đang đứng gần đáy thì tự cuộn xuống tin mới; ngược lại hiện nút nhảy nhanh.
  useLayoutEffect(() => {
    if (!lastMessageId || lastMessageId === previousLast.current) return;
    if (area.current && atBottom.current) area.current.scrollTop = area.current.scrollHeight;
    else if (previousLast.current) setNewMessages(true);
    previousLast.current = lastMessageId;
  }, [lastMessageId]);

  // Lưu mốc vị trí cuộn hiện tại trước khi tải thêm trang tin nhắn cũ hơn.
  const handleLoadOlder = () => {
    if (area.current) {
      prependAnchor.current = {
        scrollHeight: area.current.scrollHeight,
        scrollTop: area.current.scrollTop,
        firstId: firstMessageId,
      };
    }
    onLoadOlderMessages?.();
  };

  const scrollToLatest = () => {
    if (area.current) area.current.scrollTop = area.current.scrollHeight;
    atBottom.current = true;
    setNewMessages(false);
  };

  // Cập nhật nội dung nháp và đồng bộ vào `sessionStorage` nếu có `draftKey`.
  const updateDraft = (value: string) => {
    setDraft(value);
    try {
      if (draftKey) {
        if (value) sessionStorage.setItem(draftKey, value);
        else sessionStorage.removeItem(draftKey);
      }
    } catch {
      /* Storage is optional. */
    }
  };

  // Gửi tin nhắn hoặc câu hỏi AI; tái sử dụng cùng `clientMessageId` nếu nội dung và chế độ không đổi để đảm bảo idempotent khi retry.
  const sendMessage = async (askAi = false) => {
    const body = draft.trim();
    if (!body || lock.current || readOnly || !online || !(askAi ? onAskAi : onSubmit)) return;
    if (!draftRequest.current && draftKey) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(`${draftKey}:request`) ?? 'null') as unknown;
        if (
          saved &&
          typeof saved === 'object' &&
          'askAi' in saved &&
          'body' in saved &&
          'id' in saved &&
          typeof saved.askAi === 'boolean' &&
          typeof saved.body === 'string' &&
          typeof saved.id === 'string'
        ) {
          draftRequest.current = { askAi: saved.askAi, body: saved.body, id: saved.id };
        }
      } catch {
        /* Ignore malformed storage. */
      }
    }
    if (draftRequest.current?.body !== body || draftRequest.current.askAi !== askAi) {
      draftRequest.current = { askAi, body, id: crypto.randomUUID() };
    }
    const clientMessageId = draftRequest.current.id;
    try {
      if (draftKey) sessionStorage.setItem(`${draftKey}:request`, JSON.stringify(draftRequest.current));
    } catch {
      /* Storage is optional. */
    }
    lock.current = true;
    setPending(true);
    setError('');
    try {
      if (askAi) await onAskAi?.(body, clientMessageId);
      else await onSubmit?.(body, clientMessageId);
      updateDraft('');
      draftRequest.current = undefined;
      try {
        if (draftKey) sessionStorage.removeItem(`${draftKey}:request`);
      } catch {
        /* Storage is optional. */
      }
      scrollToLatest();
    } catch {
      setError('Chưa gửi được yêu cầu. Nội dung được giữ lại để bạn thử lại.');
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  return (
    <section className="conversation-panel" aria-label="Nội dung hội thoại">
      {!online ? (
        <Alert
          showIcon
          type="warning"
          title="Bạn đang ngoại tuyến. Tin nhắn nháp được giữ lại; kết nối lại để tiếp tục."
        />
      ) : null}
      <div className="conversation-timeline">
        <div
          className="message-list"
          role="log"
          aria-label="Lịch sử tin nhắn"
          aria-live="polite"
          aria-busy={loading}
          tabIndex={0}
          ref={area}
          onScroll={() => {
            const element = area.current;
            // Coi người dùng đang ở đáy danh sách nếu khoảng cách tới cuối nhỏ hơn 64px.
            if (element) {
              atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
            }
            if (atBottom.current) setNewMessages(false);
          }}
        >
          {hasOlderMessages && onLoadOlderMessages ? (
            <div className="conversation-load-older">
              <Button
                size="small"
                loading={loadingOlderMessages}
                onClick={handleLoadOlder}
              >
                Tải tin cũ hơn
              </Button>
            </div>
          ) : null}

          {initialMessages.length === 0 && !loadError ? (
            loading ? (
              <p className="conversation-empty">Đang tải tin nhắn…</p>
            ) : (
              <div className="conversation-empty">
                <EmptyState compact icon={<MessageOutlined />} title="Hội thoại chưa có tin nhắn." />
              </div>
            )
          ) : null}

          {initialMessages.map((message) => (
            <article
              className={`message message--${message.author.toLowerCase()}${message.author === author ? ' message--outgoing' : ''}`}
              key={message.id}
            >
              <div className="message-header">
                <small>
                  {message.author === 'Buyer'
                    ? 'Người mua'
                    : message.author === 'Support'
                      ? 'Nhân viên hỗ trợ'
                      : message.author === 'System'
                        ? 'Thông báo hệ thống'
                        : 'Trợ lý AI'}
                </small>
                {message.createdAt ? (
                  <time dateTime={message.createdAt}>
                    {new Date(message.createdAt).toLocaleString('vi-VN', {
                      hour: '2-digit',
                      minute: '2-digit',
                      day: '2-digit',
                      month: '2-digit',
                    })}
                  </time>
                ) : null}
              </div>
              <p>{message.body}</p>
              {message.author === 'AI' ? (
                <KnowledgeCitations citations={message.citationDetails ?? []} />
              ) : null}
              {message.author === 'AI' && message.catalogSources?.length ? (
                <nav className="message-catalog-sources" aria-label="Nguồn sản phẩm">
                  {message.catalogSources.map((source) => (
                    <a key={source.id} href={`/products/${encodeURIComponent(source.productCode)}`}>
                      {source.productName} — {source.planName}
                    </a>
                  ))}
                </nav>
              ) : null}
            </article>
          ))}
        </div>

        {loadError ? (
          <Alert
            className={`conversation-load-error${initialMessages.length ? '' : ' conversation-load-error--empty'}`}
            showIcon
            type="error"
            title="Không thể tải tin nhắn"
            action={
              <Button size="small" onClick={onRetryLoad}>
                Thử lại
              </Button>
            }
          />
        ) : null}

        {newMessages ? (
          <Button
            className="conversation-jump"
            type="primary"
            onClick={() => {
              scrollToLatest();
              area.current?.focus({ preventScroll: true });
            }}
          >
            Có tin nhắn mới — Xem cuối hội thoại
          </Button>
        ) : null}
      </div>

      {error ? <Alert showIcon type="error" title={error} /> : null}

      {readOnly ? (
        <p className="muted-copy conversation-readonly">{readOnlyReason}</p>
      ) : (
        <div className="message-composer">
          <label htmlFor={inputId}>{inputLabel}</label>
          <Input.TextArea
            id={inputId}
            ref={input}
            placeholder={
              onAskAi
                ? 'Nhập câu hỏi để hỏi trợ lý AI có nguồn dẫn...'
                : 'Nhập nội dung tin nhắn...'
            }
            onChange={(event) => updateDraft(event.target.value)}
            maxLength={maxLength}
            rows={3}
            disabled={pending}
            value={draft}
          />
          <span className="composer-actions">
            {quickReplies?.length ? (
              <Dropdown
                autoFocus
                placement="topLeft"
                trigger={['click']}
                menu={{
                  'aria-label': 'Trả lời nhanh',
                  items: quickReplies.map(({ label, text }) => ({
                    key: text,
                    label,
                    disabled: text.length > maxLength,
                  })),
                  onClick: ({ key }) => {
                    if (lock.current) return;
                    updateDraft(key);
                    input.current?.focus({ cursor: 'end' });
                  },
                }}
              >
                <Button
                  className="composer-quick-replies"
                  aria-haspopup="menu"
                  icon={<DownOutlined aria-hidden="true" />}
                  iconPlacement="end"
                  disabled={pending}
                >
                  Trả lời nhanh
                </Button>
              </Dropdown>
            ) : null}
            {suggestion ? (
              <Button onClick={() => updateDraft(suggestion)}>Chèn gợi ý AI</Button>
            ) : null}
            {onAskAi ? (
              <Button
                className="composer-submit-btn"
                icon={<SendOutlined aria-hidden="true" />}
                type="primary"
                loading={pending}
                disabled={!draft.trim() || pending || !online}
                onClick={() => void sendMessage(true)}
              >
                Hỏi AI có nguồn
              </Button>
            ) : null}
            {onSubmit ? (
              <Button
                className="composer-submit-btn"
                icon={<SendOutlined aria-hidden="true" />}
                loading={pending}
                disabled={!draft.trim() || pending || !online}
                onClick={() => void sendMessage()}
                type="primary"
              >
                {submitLabel}
              </Button>
            ) : null}
          </span>
        </div>
      )}
    </section>
  );
}

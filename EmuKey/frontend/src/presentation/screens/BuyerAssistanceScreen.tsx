/**
 * Màn hình hội thoại hỗ trợ của khách hàng (tầng presentation).
 * Cho phép trao đổi với trợ lý AI có trích dẫn tài liệu và chuyển tiếp sang nhân viên hỗ trợ.
 */
import {
  ArrowLeftOutlined,
  CustomerServiceOutlined,
  MessageOutlined,
  PlusOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { Alert, Button, Input, Modal } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  conversationContextLabels,
  conversationStatusLabels,
  mergeMessagePages,
  mergeUniqueById,
  useAppendConversationMessage,
  useAskAi,
  useConversationMessages,
  useConversations,
  useCreateConversation,
} from '../../application/assistance/assistanceQueries';
import { useRequestSupport } from '../../application/assistance/supportQueries';
import { useOptionalAuth } from '../../application/auth/authContext';
import { ConversationPanel } from '../components/ConversationPanel';
import { useMediaQuery } from '../hooks/useMediaQuery';
import {
  EmptyState,
  ErrorState,
  FormActions,
  LoadingOverlay,
  LoadingState,
  PageHeader,
  Section,
  StatusChip,
  type ExtendedStatusTone,
} from '../components/WorkspacePrimitives';

type SupportDraft = {
  title: string;
  description: string;
  request: { body: string; id: string } | undefined;
};

/** Đọc bản nháp yêu cầu hỗ trợ và `clientRequestId` từ `sessionStorage` để khôi phục khi tải lại trang hoặc thử gửi lại. */
function readSupportDraft(key: string): SupportDraft {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as unknown;
    if (
      value &&
      typeof value === 'object' &&
      'title' in value &&
      'description' in value &&
      typeof value.title === 'string' &&
      typeof value.description === 'string'
    ) {
      const request = 'request' in value ? value.request : null;
      return {
        title: value.title,
        description: value.description,
        request:
          request &&
          typeof request === 'object' &&
          'body' in request &&
          'id' in request &&
          typeof request.body === 'string' &&
          typeof request.id === 'string'
            ? { body: request.body, id: request.id }
            : undefined,
      };
    }
  } catch {
    /* An unavailable browser store does not prevent support. */
  }
  return { title: '', description: '', request: undefined };
}

/** Ánh xạ trạng thái hội thoại sang tone màu hiển thị của `StatusChip`. */
function conversationStatusTone(status: string): ExtendedStatusTone {
  if (status === 'CLOSED') return 'success';
  if (status === 'WAITING_SUPPORT') return 'warning';
  if (status === 'SUPPORT_ACTIVE') return 'primary';
  return 'info';
}

/**
 * Hiển thị danh sách hội thoại và khung chat hỗ trợ của khách hàng, hỗ trợ mở sẵn form tạo yêu cầu theo ngữ cảnh URL (`orderId`, `licenseId`, `productId`, `planId`).
 * Tác dụng phụ: đọc/ghi bản nháp vào `sessionStorage`, gọi mutation tạo hội thoại, hỏi AI, gửi tin nhắn và yêu cầu nhân viên hỗ trợ.
 */
export function BuyerAssistanceScreen() {
  const auth = useOptionalAuth();
  const isCompact = useMediaQuery('(max-width: 768px)');
  const conversations = useConversations();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeContextType = (['ORDER', 'LICENSE', 'PRODUCT', 'PLAN'] as const).find((type) =>
    searchParams.get(`${type.toLowerCase()}Id`),
  );
  const activeContextId = activeContextType
    ? searchParams.get(`${activeContextType.toLowerCase()}Id`) ?? undefined
    : undefined;
  const draftContextType = activeContextType ?? 'GENERAL';
  const draftContextId = activeContextType && activeContextId ? activeContextId : '';
  // Khóa lưu nháp tách biệt theo người dùng và ngữ cảnh đính kèm để không ghi đè giữa các yêu cầu khác nhau.
  const creationKey = `support-create:${auth?.user?.id ?? 'anonymous'}:${draftContextType}:${draftContextId}`;
  const [restored] = useState(() => readSupportDraft(creationKey));
  const [creating, setCreating] = useState(() =>
    Boolean((activeContextType && activeContextId) || restored.description),
  );
  const [title, setTitle] = useState(restored.title);
  const [description, setDescription] = useState(restored.description);
  const createIntent = useRef<{ body: string; id: string } | undefined>(restored.request);
  const loadedKeyRef = useRef(creationKey);
  const createLock = useRef(false);

  const selectedId = searchParams.get('conversationId') ?? searchParams.get('conversation');
  const [mobilePane, setMobilePane] = useState<'list' | 'chat'>(() =>
    selectedId ? 'chat' : 'list',
  );

  useEffect(() => {
    if (selectedId) setMobilePane('chat');
  }, [selectedId]);

  useEffect(() => {
    if (loadedKeyRef.current !== creationKey) {
      loadedKeyRef.current = creationKey;
      const nextDraft = readSupportDraft(creationKey);
      setTitle(nextDraft.title);
      setDescription(nextDraft.description);
      createIntent.current = nextDraft.request;
      if (activeContextType && activeContextId) {
        setCreating(true);
      }
      return;
    }
    if (activeContextType && activeContextId) {
      setCreating(true);
    }
  }, [creationKey, activeContextType, activeContextId]);

  useEffect(() => {
    if (loadedKeyRef.current !== creationKey) return;
    try {
      sessionStorage.setItem(
        creationKey,
        JSON.stringify({ title, description, request: createIntent.current }),
      );
    } catch {
      /* Storage is optional. */
    }
  }, [creationKey, title, description]);

  const setSelectedId = (id: string) => setSearchParams({ conversationId: id });
  const append = useAppendConversationMessage();
  const askAi = useAskAi();
  const create = useCreateConversation();
  const requestSupport = useRequestSupport();
  const conversationItems = useMemo(
    () => mergeUniqueById(conversations.data?.pages),
    [conversations.data?.pages],
  );
  const conversation = selectedId
    ? conversationItems.find((item) => item.id === selectedId)
    : conversationItems[0];
  const messages = useConversationMessages(conversation?.id, conversation?.status);
  const messageItems = useMemo(
    () => mergeMessagePages(messages.data?.pages),
    [messages.data?.pages],
  );

  const clearContextParams = () => {
    if (!activeContextType) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        ['licenseId', 'orderId', 'productId', 'planId'].forEach((key) => next.delete(key));
        return next;
      },
      { replace: true },
    );
  };

  /**
   * Tạo hội thoại hỗ trợ mới với cơ chế idempotent (`clientRequestId`) và khóa `createLock` chống gửi trùng.
   * Giữ nguyên `createIntent` nếu gọi API lỗi để lần thử lại dùng cùng `clientRequestId`.
   */
  const startConversation = async () => {
    if (createLock.current || !description.trim()) return;
    const input = {
      mode: 'SUPPORT' as const,
      contextType: activeContextType ?? ('GENERAL' as const),
      ...(activeContextType && activeContextId ? { contextId: activeContextId } : {}),
      title: title.trim() || 'Yêu cầu hỗ trợ',
      initialMessage: description.trim(),
    };
    const body = JSON.stringify(input);
    if (createIntent.current?.body !== body) {
      createIntent.current = { body, id: crypto.randomUUID() };
    }
    try {
      sessionStorage.setItem(
        creationKey,
        JSON.stringify({ title, description, request: createIntent.current }),
      );
    } catch {
      /* Storage is optional. */
    }
    createLock.current = true;
    try {
      const created = await create.mutateAsync({ ...input, clientRequestId: createIntent.current.id });
      try {
        sessionStorage.removeItem(creationKey);
      } catch {
        /* Storage is optional. */
      }
      setSelectedId(created.id);
      setMobilePane('chat');
      askAi.reset();
      setCreating(false);
      setTitle('');
      setDescription('');
      createIntent.current = undefined;
    } catch {
      /* The form and intent remain available for retry. */
    } finally {
      createLock.current = false;
    }
  };

  const createForm = (
    <Modal
      title="Tạo yêu cầu hỗ trợ"
      open={creating}
      onCancel={() => {
        if (!create.isPending) {
          setCreating(false);
          clearContextParams();
        }
      }}
      footer={null}
    >
      <form
        className="support-request-form"
        onSubmit={(event) => {
          event.preventDefault();
          void startConversation();
        }}
      >
        {activeContextType && activeContextId ? (
          <Alert
            type="info"
            showIcon
            title={`Yêu cầu gắn với ${conversationContextLabels[activeContextType].toLocaleLowerCase('vi')} (${activeContextId})`}
          />
        ) : null}
        <label className="buyer-support-field">
          <span>Chủ đề</span>
          <Input
            aria-label="Chủ đề hỗ trợ"
            placeholder="Ví dụ: Cần hỗ trợ kích hoạt hoặc gia hạn bản quyền"
            value={title}
            maxLength={255}
            disabled={create.isPending}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="buyer-support-field">
          <span>Mô tả vấn đề</span>
          <Input.TextArea
            aria-label="Mô tả vấn đề"
            placeholder="Mô tả chi tiết vấn đề bạn đang gặp phải..."
            value={description}
            maxLength={8000}
            rows={4}
            required
            disabled={create.isPending}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        {create.isError ? (
          <Alert showIcon type="error" title="Không thể tạo hội thoại. Vui lòng thử lại." />
        ) : null}
        <FormActions>
          <Button
            onClick={() => {
              if (!create.isPending) {
                setCreating(false);
                clearContextParams();
              }
            }}
            disabled={create.isPending}
          >
            Hủy
          </Button>
          <Button
            type="primary"
            htmlType="submit"
            loading={create.isPending}
            disabled={!description.trim()}
          >
            Gửi yêu cầu hỗ trợ
          </Button>
        </FormActions>
      </form>
    </Modal>
  );

  if (conversations.isLoading) {
    return (
      <div className="buyer-support buyer-account-page">
        <PageHeader
          title="Hội thoại hỗ trợ"
          description="Trao đổi với trợ lý AI có nguồn dẫn hoặc chuyển tiếp tới nhân viên hỗ trợ."
        />
        <LoadingState variant="detail" label="Đang tải hội thoại hỗ trợ" />
      </div>
    );
  }

  if (conversations.isError) {
    return (
      <div className="buyer-support buyer-account-page">
        <PageHeader
          title="Hội thoại hỗ trợ"
          description="Trao đổi với trợ lý AI có nguồn dẫn hoặc chuyển tiếp tới nhân viên hỗ trợ."
        />
        <ErrorState
          title="Không thể tải hội thoại"
          message="Kết nối tới trung tâm hỗ trợ tạm thời gián đoạn. Vui lòng thử lại."
          onRetry={() => void conversations.refetch()}
        />
      </div>
    );
  }

  if (selectedId && !conversation) {
    return (
      <div className="buyer-support buyer-account-page">
        <PageHeader
          title="Hội thoại hỗ trợ"
          description="Trao đổi với trợ lý AI có nguồn dẫn hoặc chuyển tiếp tới nhân viên hỗ trợ."
        />
        <Section>
          <Alert
            showIcon
            type="warning"
            title="Không tìm thấy hội thoại được yêu cầu."
            description="Hội thoại có thể chưa tải xong hoặc bạn không có quyền truy cập."
            action={
              <div className="buyer-support-alert-actions">
                <Button size="small" onClick={() => void conversations.refetch()}>
                  Thử lại
                </Button>
                <Button size="small" type="primary" onClick={() => setSearchParams({})}>
                  Xem các hội thoại của tôi
                </Button>
              </div>
            }
          />
        </Section>
      </div>
    );
  }

  if (!conversation) {
    return (
      <div className="buyer-support buyer-account-page">
        <PageHeader
          title="Hội thoại hỗ trợ"
          description="Trao đổi với trợ lý AI có nguồn dẫn hoặc chuyển tiếp tới nhân viên hỗ trợ."
        />
        {createForm}
        <Section>
          <EmptyState
            compact
            icon={<CustomerServiceOutlined />}
            title="Bạn chưa có hội thoại hỗ trợ."
            description="Tạo yêu cầu mới để hỏi trợ lý AI hoặc kết nối trực tiếp với nhân viên hỗ trợ EmuKey."
            action={
              <>
                <Button
                  disabled={create.isPending}
                  icon={<PlusOutlined aria-hidden="true" />}
                  onClick={() => setCreating(true)}
                  type="primary"
                >
                  Tạo yêu cầu mới
                </Button>
                <LoadingOverlay active={create.isPending} label="Đang xử lý yêu cầu: Bắt đầu hội thoại" />
              </>
            }
          />
        </Section>
      </div>
    );
  }

  const threadList = conversationItems.length ? conversationItems : [conversation];
  const showThreads = !isCompact || mobilePane === 'list';
  const showChat = !isCompact || mobilePane === 'chat';

  return (
    <div className="buyer-support buyer-account-page">
      <PageHeader
        title="Hội thoại hỗ trợ"
        description="Trao đổi với trợ lý AI có nguồn dẫn hoặc chuyển tiếp tới nhân viên hỗ trợ."
        actions={
          <Button
            icon={<PlusOutlined aria-hidden="true" />}
            onClick={() => setCreating(true)}
            type="primary"
          >
            Tạo yêu cầu mới
          </Button>
        }
      />
      {createForm}
      <div className={`buyer-support__layout${isCompact ? ' buyer-support__layout--mobile' : ''}`}>
        {showThreads ? (
          <nav className="buyer-support__threads" aria-label="Danh sách hội thoại">
            <div className="buyer-support__threads-header">
              <h2 className="heading-display">Hội thoại của bạn</h2>
              <span className="buyer-support__thread-count">{threadList.length}</span>
            </div>
            <ul>
              {threadList.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={item.id === conversation.id ? 'true' : undefined}
                    onClick={() => {
                      setSelectedId(item.id);
                      setMobilePane('chat');
                      askAi.reset();
                    }}
                  >
                    <span className="buyer-support__thread-icon" aria-hidden="true">
                      <MessageOutlined />
                    </span>
                    <span className="buyer-support__thread-copy">
                      <strong>{item.title ?? 'Hội thoại hỗ trợ'}</strong>
                      <span className="buyer-support__thread-meta">
                        <StatusChip tone={conversationStatusTone(item.status)}>
                          {conversationStatusLabels[item.status]}
                        </StatusChip>
                      </span>
                    </span>
                    {isCompact ? (
                      <RightOutlined className="buyer-support__thread-chevron" aria-hidden="true" />
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
            {conversations.hasNextPage ? (
              <div className="buyer-support__load-more">
                <Button
                  block
                  loading={conversations.isFetchingNextPage}
                  onClick={() => void conversations.fetchNextPage()}
                >
                  Tải thêm
                </Button>
              </div>
            ) : null}
          </nav>
        ) : null}

        {showChat ? (
          <section
            className="buyer-support__chat"
            aria-labelledby="buyer-support-title"
            key={conversation.id}
          >
            <header className="buyer-support__chat-header">
              {isCompact ? (
                <Button
                  className="buyer-support__mobile-back"
                  icon={<ArrowLeftOutlined aria-hidden="true" />}
                  onClick={() => setMobilePane('list')}
                  size="small"
                >
                  Danh sách hội thoại
                </Button>
              ) : null}
              <div className="buyer-support__chat-identity">
                <span className="buyer-support__icon" aria-hidden="true">
                  <CustomerServiceOutlined />
                </span>
                <div className="buyer-support__title">
                  <h2 id="buyer-support-title" className="heading-display">
                    {conversation.title ?? 'Hội thoại hỗ trợ'}
                  </h2>
                  <div className="conversation-context">
                    <span>{conversationContextLabels[conversation.contextType]}</span>
                    <StatusChip tone={conversationStatusTone(conversation.status)}>
                      {conversationStatusLabels[conversation.status]}
                    </StatusChip>
                  </div>
                </div>
              </div>
              {conversation.status === 'AI_ACTIVE' ? (
                <Button
                  loading={requestSupport.isPending}
                  disabled={askAi.isPending}
                  onClick={() =>
                    requestSupport.mutate({
                      conversationId: conversation.id,
                      reason: 'Khách hàng yêu cầu nhân viên hỗ trợ.',
                    })
                  }
                >
                  Chuyển cho nhân viên
                </Button>
              ) : null}
            </header>

            {requestSupport.isError && requestSupport.variables?.conversationId === conversation.id ? (
              <Alert showIcon type="error" title="Chưa chuyển được yêu cầu. Vui lòng thử lại." />
            ) : null}
            {requestSupport.isSuccess && requestSupport.variables.conversationId === conversation.id ? (
              <Alert showIcon type="success" title="Đã gửi yêu cầu đến nhân viên hỗ trợ." />
            ) : null}

            <ConversationPanel
              author="Buyer"
              draftKey={`support-draft:${auth?.user?.id}:${conversation.id}`}
              loading={messages.isLoading}
              loadError={messages.isError}
              onRetryLoad={() => void messages.refetch()}
              hasOlderMessages={Boolean(messages.hasNextPage)}
              loadingOlderMessages={messages.isFetchingNextPage}
              onLoadOlderMessages={() => void messages.fetchNextPage()}
              initialMessages={messageItems.map((message) => ({
                body: message.content,
                citationDetails: message.citationDetails ?? [],
                id: message.id,
                ...(message.createdAt ? { createdAt: message.createdAt } : {}),
                catalogSources: [
                  ...(message.catalogSources ?? []),
                  ...(message.recommendations ?? []),
                ].filter(
                  (source, index, all) => all.findIndex((item) => item.id === source.id) === index,
                ),
                author:
                  message.senderType === 'CUSTOMER'
                    ? ('Buyer' as const)
                    : message.senderType === 'AI'
                      ? ('AI' as const)
                      : message.senderType === 'SYSTEM'
                        ? ('System' as const)
                        : ('Support' as const),
              }))}
              inputLabel="Tin nhắn hỗ trợ"
              {...(conversation.status === 'WAITING_SUPPORT' ||
              conversation.status === 'SUPPORT_ACTIVE'
                ? {
                    onSubmit: (content: string, clientMessageId: string) =>
                      append.mutateAsync({
                        clientMessageId,
                        content,
                        conversationId: conversation.id,
                      }),
                  }
                : {})}
              {...(conversation.status === 'AI_ACTIVE'
                ? {
                    onAskAi: async (question: string, clientMessageId: string) => {
                      const result = await askAi.mutateAsync({
                        conversationId: conversation.id,
                        question,
                        clientMessageId,
                      });
                      // Tự động chuyển sang nhân viên khi AI xác định cần hỗ trợ trực tiếp; lỗi chuyển không làm hỏng lượt hỏi AI.
                      if (result.outcome === 'SUPPORT_REQUIRED') {
                        try {
                          await requestSupport.mutateAsync({
                            conversationId: conversation.id,
                            reason: 'Khách hàng cần nhân viên hỗ trợ trực tiếp.',
                          });
                        } catch {
                          /* Alert lỗi chuyển hỗ trợ sẽ tự hiển thị theo trạng thái của `requestSupport`. */
                        }
                      }
                      return result;
                    },
                  }
                : {})}
              readOnly={conversation.status === 'CLOSED'}
              submitLabel="Gửi tin nhắn"
            />
          </section>
        ) : null}
      </div>
    </div>
  );
}

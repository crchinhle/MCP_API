import { CustomerServiceOutlined, MessageOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Empty, Input, Modal } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useOptionalAuth } from '../../application/auth/authContext';

import { conversationContextLabels, conversationStatusLabels, useAppendConversationMessage, useAskAi, useConversationMessages, useConversations, useCreateConversation } from '../../application/assistance/assistanceQueries';
import { useRequestSupport } from '../../application/assistance/supportQueries';
import { ConversationPanel } from '../components/ConversationPanel';
import {
  PageLoading,
  LoadingOverlay,
  PageHeader,
  StatusChip,
} from '../components/WorkspacePrimitives';

type SupportDraft = {
  title: string;
  description: string;
  request: { body: string; id: string } | undefined;
};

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

export function BuyerAssistanceScreen() {
  const auth = useOptionalAuth();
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
      sessionStorage.setItem(creationKey, JSON.stringify({ title, description, request: createIntent.current }));
    } catch {
      /* Storage is optional. */
    }
  }, [creationKey, title, description]);
  const selectedId = searchParams.get('conversationId') ?? searchParams.get('conversation');
  const setSelectedId = (id: string) => setSearchParams({ conversationId: id });
  const append = useAppendConversationMessage();
  const askAi = useAskAi();
  const create = useCreateConversation();
  const requestSupport = useRequestSupport();
  const conversation = selectedId ? conversations.data?.find((item) => item.id === selectedId) : conversations.data?.[0];
  const messages = useConversationMessages(conversation?.id);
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
  const startConversation = async () => {
    if (createLock.current || !description.trim()) return;
    const input = { mode: 'SUPPORT' as const, contextType: activeContextType ?? 'GENERAL' as const,
      ...(activeContextType && activeContextId ? { contextId: activeContextId } : {}),
      title: title.trim() || 'Yêu cầu hỗ trợ', initialMessage: description.trim() };
    const body = JSON.stringify(input);
    if (createIntent.current?.body !== body) createIntent.current = { body, id: crypto.randomUUID() };
    try { sessionStorage.setItem(creationKey, JSON.stringify({ title, description, request: createIntent.current })); } catch { /* Storage is optional. */ }
    createLock.current = true;
    try {
      const created = await create.mutateAsync({ ...input, clientRequestId: createIntent.current.id });
      try { sessionStorage.removeItem(creationKey); } catch { /* Storage is optional. */ }
      setSelectedId(created.id); askAi.reset(); setCreating(false); setTitle(''); setDescription(''); createIntent.current = undefined;
    } catch { /* The form and intent remain available for retry. */ }
    finally { createLock.current = false; }
  };
  const createForm = <Modal title="Tạo yêu cầu hỗ trợ" open={creating} onCancel={() => { if (!create.isPending) { setCreating(false); clearContextParams(); } }} footer={null}>
    <form className="support-request-form" onSubmit={event => { event.preventDefault(); void startConversation(); }}>
      {activeContextType && activeContextId ? (
        <Alert
          type="info"
          showIcon
          title={`Yêu cầu gắn với ${conversationContextLabels[activeContextType].toLocaleLowerCase('vi')} (${activeContextId})`}
        />
      ) : null}
      <label>Chủ đề<Input aria-label="Chủ đề hỗ trợ" value={title} maxLength={255} disabled={create.isPending} onChange={event => setTitle(event.target.value)} /></label>
      <label>Mô tả vấn đề<Input.TextArea aria-label="Mô tả vấn đề" value={description} maxLength={8000} rows={4} required disabled={create.isPending} onChange={event => setDescription(event.target.value)} /></label>
      {create.isError ? <Alert type="error" title="Không thể tạo hội thoại. Vui lòng thử lại." /> : null}
      <Button type="primary" htmlType="submit" loading={create.isPending} disabled={!description.trim()}>Gửi yêu cầu hỗ trợ</Button>
    </form>
  </Modal>;
  if (conversations.isLoading) return <PageLoading />;
  if (conversations.isError) return <Alert type="error" title="Không thể tải hội thoại" action={<Button onClick={() => void conversations.refetch()}>Thử lại</Button>} />;
  if (selectedId && !conversation) return <Alert type="warning" title="Không tìm thấy hội thoại được yêu cầu." description="Hội thoại có thể chưa tải xong hoặc bạn không có quyền truy cập." action={<><Button onClick={() => void conversations.refetch()}>Thử lại</Button><Button onClick={() => setSearchParams({})}>Xem các hội thoại của tôi</Button></>} />;
  if (!conversation) {
    return (
      <div className="buyer-support">
        <PageHeader title="Hội thoại hỗ trợ" />
        {createForm}
        <Empty description="Bạn chưa có hội thoại hỗ trợ." image={Empty.PRESENTED_IMAGE_SIMPLE}>
          <><Button disabled={create.isPending} onClick={() => setCreating(true)} type="primary">
            Tạo yêu cầu mới
          </Button><LoadingOverlay active={create.isPending} label="Đang xử lý yêu cầu: Bắt đầu hội thoại" /></>
        </Empty>
      </div>
    );
  }
  return (
    <div className="buyer-support">
      <PageHeader
        title="Hội thoại hỗ trợ"
        action={<Button icon={<PlusOutlined aria-hidden="true" />} onClick={() => setCreating(true)} type="primary">Tạo yêu cầu mới</Button>}
      />
      {createForm}
      <div className="buyer-support__layout">
        <nav className="buyer-support__threads" aria-label="Danh sách hội thoại">
          <h2>Hội thoại của bạn</h2>
          <ul>
            {(conversations.data ?? [conversation]).map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={item.id === conversation.id ? 'true' : undefined}
                  onClick={() => { setSelectedId(item.id); askAi.reset(); }}
                >
                  <MessageOutlined aria-hidden="true" />
                  <span>
                    <strong>{item.title ?? 'Hội thoại hỗ trợ'}</strong>
                    <small>{conversationStatusLabels[item.status]}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <section className="buyer-support__chat" aria-labelledby="buyer-support-title" key={conversation.id}>
          <header className="buyer-support__chat-header">
            <span className="buyer-support__icon"><CustomerServiceOutlined aria-hidden="true" /></span>
            <div className="buyer-support__title">
              <h2 id="buyer-support-title">{conversation.title ?? 'Hội thoại hỗ trợ'}</h2>
              <div className="conversation-context">
                <span>{conversationContextLabels[conversation.contextType]}</span>
                <StatusChip tone={conversation.status === 'CLOSED' ? 'success' : conversation.status === 'WAITING_SUPPORT' ? 'warning' : 'info'}>
                  {conversationStatusLabels[conversation.status]}
                </StatusChip>
              </div>
            </div>
            {conversation.status === 'AI_ACTIVE' ? (
              <Button loading={requestSupport.isPending} disabled={askAi.isPending} onClick={() => requestSupport.mutate({ conversationId: conversation.id, reason: 'Khách hàng yêu cầu nhân viên hỗ trợ.' })}>
                Chuyển cho nhân viên
              </Button>
            ) : null}
          </header>
          {requestSupport.isError && requestSupport.variables?.conversationId === conversation.id ? <Alert type="error" title="Chưa chuyển được yêu cầu. Vui lòng thử lại." /> : null}
          {requestSupport.isSuccess && requestSupport.variables.conversationId === conversation.id ? <Alert type="success" title="Đã gửi yêu cầu đến nhân viên hỗ trợ." /> : null}
          <ConversationPanel
            author="Buyer"
            draftKey={`support-draft:${auth?.user?.id}:${conversation.id}`}
            loading={messages.isLoading}
            loadError={messages.isError}
            onRetryLoad={() => void messages.refetch()}
            initialMessages={(messages.data ?? []).map((message) => ({
              body: message.content,
              citationDetails:message.citationDetails??[],
              id: message.id,
              ...(message.createdAt ? { createdAt: message.createdAt } : {}),
              catalogSources: [...(message.catalogSources ?? []), ...(message.recommendations ?? [])].filter((source, index, all) => all.findIndex(item => item.id === source.id) === index),
              author: message.senderType === 'CUSTOMER' ? ('Buyer' as const) : message.senderType === 'AI' ? ('AI' as const) : message.senderType === 'SYSTEM' ? ('System' as const) : ('Support' as const),
            }))}
            inputLabel="Tin nhắn hỗ trợ"
            {...(conversation.status === 'WAITING_SUPPORT' || conversation.status === 'SUPPORT_ACTIVE' ? { onSubmit: (content: string, clientMessageId: string) => append.mutateAsync({ clientMessageId, content, conversationId: conversation.id }) } : {})}
            {...(conversation.status === 'AI_ACTIVE' ? { onAskAi: (question: string, clientMessageId: string) => askAi.mutateAsync({ conversationId: conversation.id, question, clientMessageId }) } : {})}
            readOnly={conversation.status === 'CLOSED'}
            submitLabel="Gửi tin nhắn"
          />
        </section>
      </div>
    </div>
  );
}

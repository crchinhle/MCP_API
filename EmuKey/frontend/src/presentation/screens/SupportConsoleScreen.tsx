/**
 * Màn hình hàng đợi và xử lý hội thoại hỗ trợ khách hàng dành cho nhân viên Support (tầng presentation).
 */
import { LoadingOverlay } from '../components/WorkspacePrimitives';
import { Alert, Button } from 'antd';
import { DownOutlined, UpOutlined } from '@ant-design/icons';
import { useEffect, useMemo, useState } from 'react';
import { requestJson } from '../../application/auth/authContext';
import { useSearchParams } from 'react-router-dom';
import { useOptionalAuth } from '../../application/auth/authContext';

import { useAppendSupportMessage, useClaimConversation, useCloseSupportConversation, useReleaseSupportConversation, useSupportConversationMessages, useSupportQueue } from '../../application/assistance/supportQueries';
import { conversationContextLabels, conversationStatusLabels, mergeMessagePages, mergeUniqueById } from '../../application/assistance/assistanceQueries';
import { ConversationPanel } from '../components/ConversationPanel';
import { ProviderDeliveryPanel } from '../components/ProviderDeliveryPanel';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';

// Danh sách mẫu câu trả lời nhanh dùng sẵn cho nhân viên hỗ trợ trong khung trò chuyện.
const quickReplies = [
  { label: 'Chào khách', text: 'Em chào anh/chị ạ. Em là nhân viên tư vấn và hỗ trợ của EmuKey. Em có thể giúp gì cho mình ạ?' },
  { label: 'Xin chờ kiểm tra', text: 'Anh/chị chờ em một chút để em kiểm tra thông tin nhé. Em sẽ phản hồi ngay tại đây ạ.' },
  { label: 'Xin mã đơn hàng', text: 'Anh/chị cho em xin mã đơn hàng để em kiểm tra giúp mình nhé.' },
  { label: 'Xin mô tả lỗi', text: 'Anh/chị cho em biết mình gặp lỗi ở bước nào và hệ thống báo gì để em kiểm tra nhé.' },
  { label: 'Cập nhật tiến độ', text: 'Em vẫn đang kiểm tra trường hợp của mình. Khi có kết quả, em sẽ cập nhật ngay tại đây ạ. Cảm ơn anh/chị đã chờ.' },
  { label: 'Nhờ thử lại', text: 'Anh/chị thử lại thao tác vừa rồi giúp em nhé. Nếu vẫn gặp lỗi, anh/chị nhắn lại tại đây để em kiểm tra tiếp ạ.' },
  { label: 'Kết thúc hỗ trợ', text: 'Cảm ơn anh/chị đã liên hệ EmuKey. Nếu cần hỗ trợ thêm, anh/chị cứ nhắn lại cho bên em nhé.' },
];

/**
 * Màn hình điều phối hàng đợi hỗ trợ.
 * Cho phép lọc hội thoại theo trạng thái, nhận xử lý (claim), duy trì phiên bằng heartbeat, trả về hàng đợi hoặc hoàn tất.
 */
export function SupportConsoleScreen() {
  const [showDeliveries,setShowDeliveries]=useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const auth = useOptionalAuth();
  const queue = useSupportQueue(searchParams.get('view') === 'resolved');
  const selectedId = searchParams.get('conversationId') ?? undefined;
  const setSelectedId = (id: string | undefined) => setSearchParams(current => {
    const next = new URLSearchParams(current);
    if (id) next.set('conversationId', id); else next.delete('conversationId');
    return next;
  });
  const [refreshing, setRefreshing] = useState(false);
  const [lease, setLease] = useState<{ key: string; state: 'ACTIVE' | 'CHECKING' | 'LOST' | 'UNAVAILABLE' } | null>(null);
  const [leaseRevision, setLeaseRevision] = useState(0);
  const claim = useClaimConversation();
  const append = useAppendSupportMessage();
  const close = useCloseSupportConversation();
  const release = useReleaseSupportConversation();
  const view = searchParams.get('view') ?? 'all';
  const queueTitle = view === 'active' ? 'Đang xử lý' : view === 'resolved' ? 'Đã giải quyết' : 'Hội thoại';
  const queueItems = useMemo(
    () => mergeUniqueById(queue.data?.pages),
    [queue.data?.pages],
  );
  const queueData = queueItems.filter((conversation) =>
    view === 'active'
      ? conversation.status === 'SUPPORT_ACTIVE'
      : view === 'resolved'
        ? conversation.status === 'CLOSED'
        : true,
  );
  const selected = selectedId ? queueData.find((item) => item.id === selectedId) : queueData[0];
  const assignedToMe = selected?.assignedSupportUserId === auth?.user?.id;
  const leaseKey = `${selected?.id}:${selected?.claimVersion}`;
  // Chỉ cho phép gửi phản hồi hoặc thao tác khi hội thoại đang được gán cho mình và lease heartbeat còn hiệu lực.
  const mayHandle = selected?.status === 'SUPPORT_ACTIVE' && assignedToMe && lease?.key === leaseKey && lease.state === 'ACTIVE';
  const refetchQueue = queue.refetch;
  const messages = useSupportConversationMessages(selected?.id, Boolean(selected && !assignedToMe && selected.status === 'WAITING_SUPPORT'), selected?.status);
  const messageItems = useMemo(
    () => mergeMessagePages(messages.data?.pages),
    [messages.data?.pages],
  );
  // Duy trì lease phiên xử lý (hạn 120s trên server) bằng heartbeat mỗi 30 giây;
  // nếu lỗi tạm thời trong cửa sổ 90s kể từ lần gia hạn gần nhất thì giữ ACTIVE và thử lại sau 5 giây.
  useEffect(() => {
    if (!selected || !assignedToMe || selected.status!=='SUPPORT_ACTIVE' || !selected.claimVersion) return;
    let active = true;
    let generation = 0;
    let resuming = false;
    let lastHeartbeatAt: number | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const clearRetry = () => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };
    const isVisible = () => document.visibilityState !== 'hidden';
    const heartbeat=async () => {
      if (!isVisible()) return;
      clearRetry();
      const request = ++generation;
      try {
        await requestJson(`/conversations/${selected.id}/heartbeat`,{method:'POST',body:JSON.stringify({claimVersion:selected.claimVersion})});
        if (active && request === generation && isVisible()) {
          lastHeartbeatAt = Date.now();
          setLease({ key: leaseKey, state: 'ACTIVE' });
        }
      } catch (error) {
        if (active && request === generation) {
          const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
          if ([401, 403, 404, 409].includes(status)) {
            lastHeartbeatAt = null;
            setLease({ key: leaseKey, state: 'LOST' });
            void refetchQueue();
            return;
          }
          const withinGrace = lastHeartbeatAt !== null && Date.now() - lastHeartbeatAt <= 90_000;
          setLease({ key: leaseKey, state: withinGrace ? 'ACTIVE' : 'UNAVAILABLE' });
          if (isVisible()) {
            retryTimer = setTimeout(() => {
              retryTimer = undefined;
              if (active && !resuming) void heartbeat();
            }, 5_000);
          }
          if (!withinGrace) {
            void refetchQueue();
          }
        }
      }
    };
    const visibility = () => {
      clearRetry();
      lastHeartbeatAt = null;
      const request = ++generation;
      setLease({ key: leaseKey, state: 'CHECKING' });
      if (document.visibilityState === 'hidden') return;
      resuming = true;
      void refetchQueue().then((result) => {
        if (!active || request !== generation) return;
        resuming = false;
        const current = mergeUniqueById(result.data?.pages).find((item) => item.id === selected.id);
        if (result.isError || current?.status !== 'SUPPORT_ACTIVE' || current.assignedSupportUserId !== selected.assignedSupportUserId || current.claimVersion !== selected.claimVersion) {
          setLease({ key: leaseKey, state: 'LOST' }); return;
        }
        void heartbeat();
      });
    };
    void heartbeat();
    const timer=setInterval(() => { if (!resuming) void heartbeat(); },30_000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', visibility);
    return () => { active = false; clearRetry(); clearInterval(timer); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', visibility); };
  },[selected?.id,selected?.claimVersion,selected?.status,selected?.assignedSupportUserId,assignedToMe,leaseKey,leaseRevision,refetchQueue]);

  if (queue.isLoading && !queue.data) return <LoadingState variant="detail" label="Đang tải hàng đợi hỗ trợ" />;
  return (
    <div className="ops-screen ops-support-screen">
      <PageHeader
        title="Hàng đợi hỗ trợ"
        description="Tiếp nhận hội thoại, theo dõi tiến độ và phản hồi khách hàng tại một nơi."
        action={<div className="workspace-actions"><Button aria-expanded={showDeliveries} aria-controls="support-deliveries" icon={showDeliveries ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />} iconPlacement="end" onClick={()=>setShowDeliveries(!showDeliveries)}>Theo dõi bàn giao bản quyền</Button><Button onClick={() => { setRefreshing(true); setLease({ key: leaseKey, state: 'CHECKING' }); void queue.refetch().finally(() => { setRefreshing(false); setLeaseRevision((value) => value + 1); }); }} disabled={refreshing}>Làm mới</Button><LoadingOverlay active={refreshing} label="Đang tải lại hàng đợi hỗ trợ" /></div>}
      />
      {showDeliveries ? <div id="support-deliveries"><ProviderDeliveryPanel scope="operations" /></div> : null}
      {queue.isError && !selected ? <Section title={queueTitle}><ErrorState title="Không thể tải hàng đợi hỗ trợ." message="Kiểm tra kết nối và tải lại danh sách hội thoại." onRetry={() => void queue.refetch()} /></Section> : null}
      {selectedId && !selected && !queue.isLoading && !queue.isError ? <Alert type="warning" title="Hội thoại không có trong hàng đợi hiện tại hoặc quyền truy cập đã thay đổi." action={<Button onClick={() => setSelectedId(undefined)}>Xem hàng đợi</Button>} /> : null}
      {claim.isError ? <Alert type="warning" title="Không thể nhận hội thoại. Yêu cầu có thể đã được nhân viên khác tiếp nhận; hàng đợi đang được cập nhật." /> : null}
      {close.isError || release.isError ? <Alert type="error" title="Không thể cập nhật hội thoại. Phiên xử lý có thể đã hết hạn; vui lòng làm mới." /> : null}
      {!queue.isLoading && !queue.isError && !selected ? <Section title={queueTitle} description={view === 'resolved' ? 'Lịch sử các yêu cầu đã hoàn tất hỗ trợ.' : view === 'active' ? 'Các hội thoại đang được nhân viên tiếp nhận.' : 'Các yêu cầu đang chờ nhân viên hỗ trợ tiếp nhận.'}><EmptyState title={view === 'resolved' ? 'Chưa có hội thoại đã giải quyết' : view === 'active' ? 'Không có hội thoại đang xử lý' : 'Hàng đợi trống'} description="Hội thoại sẽ xuất hiện tại đây khi có yêu cầu phù hợp. Bạn có thể tải lại để kiểm tra cập nhật." action={<Button onClick={() => void queue.refetch()}>Làm mới hội thoại</Button>} /></Section> : null}
      {selected ? <div className="console-grid support-console">
        <Section className="queue-panel" title={<span id="support-queue-title">{queueTitle}</span>} description={`${queueData.length} hội thoại trong danh sách`}>
          <nav aria-labelledby="support-queue-title">
          {queue.isError ? <ErrorState title="Không thể tải hàng đợi hỗ trợ." message="Danh sách hiện tại có thể chưa cập nhật." onRetry={() => void queue.refetch()} /> : null}
          <ul className="support-queue-list">
            {queueData.map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  className="queue-item"
                  aria-current={conversation.id === selected.id ? 'true' : undefined}
                  onClick={() => setSelectedId(conversation.id)}
                >
                  <strong>{conversation.title ?? 'Yêu cầu hỗ trợ'}</strong>
                  <StatusChip tone={conversation.status === 'CLOSED' ? 'success' : conversation.status === 'WAITING_SUPPORT' ? 'warning' : 'info'}>{conversationStatusLabels[conversation.status]}</StatusChip>
                  {conversation.claimExpiresAt ? <time dateTime={conversation.claimExpiresAt}>Hạn phiên xử lý: {new Date(conversation.claimExpiresAt).toLocaleString('vi-VN')}</time> : null}
                </button>
              </li>
            ))}
          </ul>
          {queue.hasNextPage ? (
            <div className="support-queue-load-more">
              <Button
                block
                loading={queue.isFetchingNextPage}
                onClick={() => void queue.fetchNextPage()}
              >
                Tải thêm
              </Button>
            </div>
          ) : null}
          </nav>
        </Section>
        <Section className="conversation-card" ariaLabel={selected.title ?? 'Hội thoại hỗ trợ'} key={selected.id}>
          <div aria-labelledby="support-conversation-title">
          <header className="support-conversation-header">
            <div className="support-conversation-title">
              <h2 id="support-conversation-title">{selected.title ?? 'Hội thoại hỗ trợ'}</h2>
              <div className="conversation-context">
                <span>{conversationContextLabels[selected.contextType]}</span>
                <StatusChip tone={selected.status === 'CLOSED' ? 'success' : selected.status === 'WAITING_SUPPORT' ? 'warning' : 'info'}>
                  {conversationStatusLabels[selected.status]}
                </StatusChip>
              </div>
            </div>
            {selected.status !== 'CLOSED' ? (
              <div className="conversation-actions">
                <Button type="primary" disabled={selected.status === 'SUPPORT_ACTIVE' || claim.isPending} onClick={() => claim.mutate(selected.id)}>
                  {selected.status === 'SUPPORT_ACTIVE' ? assignedToMe ? 'Đang xử lý bởi bạn' : 'Đã có người xử lý' : 'Nhận xử lý'}
                </Button>
                <LoadingOverlay active={claim.isPending} label="Đang xử lý yêu cầu" />
                {selected.status === 'SUPPORT_ACTIVE' && assignedToMe ? (
                  <>
                    <Button disabled={!mayHandle || release.isPending} onClick={() => release.mutate({ conversationId: selected.id, claimVersion: selected.claimVersion ?? 0 })}>
                      Trả về hàng đợi
                    </Button>
                    <LoadingOverlay active={release.isPending} label="Đang xử lý yêu cầu: Trả về hàng đợi" />
                  </>
                ) : null}
                <Button
                  disabled={!mayHandle || close.isPending}
                  onClick={() => close.mutate({ conversationId: selected.id, claimVersion: selected.claimVersion ?? 0 }, {
                    onSuccess: () => setSearchParams({ view: 'resolved', conversationId: selected.id }),
                  })}
                >
                  Hoàn tất
                </Button>
                <LoadingOverlay active={close.isPending} label="Đang xử lý yêu cầu: Hoàn tất" />
              </div>
            ) : null}
          </header>
          <ConversationPanel
            author="Support"
            draftKey={`support-draft:${auth?.user?.id}:${selected.id}`}
            loading={messages.isLoading}
            loadError={messages.isError}
            onRetryLoad={() => void messages.refetch()}
            hasOlderMessages={Boolean(messages.hasNextPage)}
            loadingOlderMessages={messages.isFetchingNextPage}
            onLoadOlderMessages={() => void messages.fetchNextPage()}
            initialMessages={messageItems.map((message) => ({
              author: message.senderType === 'CUSTOMER' ? ('Buyer' as const) : message.senderType === 'AI' ? ('AI' as const) : message.senderType === 'SYSTEM' ? ('System' as const) : ('Support' as const),
              body: message.content,
              id: message.id,
              ...(message.createdAt ? { createdAt: message.createdAt } : {}),
              citationDetails: message.citationDetails ?? [],
              catalogSources: [...(message.catalogSources ?? []), ...(message.recommendations ?? [])].filter((source, index, all) => all.findIndex(item => item.id === source.id) === index),
            }))}
            inputLabel="Phản hồi hỗ trợ"
            quickReplies={quickReplies}
            onSubmit={(content, clientMessageId) => append.mutateAsync({ clientMessageId, content, conversationId: selected.id, claimVersion: selected.claimVersion ?? 0 })}
            readOnly={!mayHandle}
            readOnlyReason={selected.status === 'CLOSED' ? undefined : !assignedToMe || selected.status !== 'SUPPORT_ACTIVE'
              ? 'Nhận xử lý hội thoại để gửi phản hồi.' : lease?.state === 'LOST'
                ? 'Phiên xử lý không còn hiệu lực. Vui lòng nhận lại hội thoại từ hàng đợi.' : lease?.state === 'UNAVAILABLE'
                  ? 'Chưa xác minh được phiên xử lý. Kiểm tra kết nối rồi bấm Làm mới.' : 'Đang xác minh phiên xử lý...'}
            submitLabel={selected.status === 'CLOSED' ? 'Đã hoàn tất' : selected.assignedSupportUserId === auth?.user?.id ? 'Gửi phản hồi' : 'Nhận xử lý để trả lời'}
          />
          </div>
        </Section>
      </div> : null}
    </div>
  );
}

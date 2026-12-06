import { Button, Skeleton } from 'antd';
import { BankOutlined, DownOutlined, FileTextOutlined, TeamOutlined, UpOutlined } from '@ant-design/icons';
import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useProviderInvitations, useSystemUsers } from '../../application/auth/identityQueries';
import { usePaymentReviews } from '../../application/orders/orderQueries';
import { knowledgeDocumentState, useKnowledgeDocuments } from '../../application/assistance/knowledgeQueries';
import { EmptyState, ErrorState, KeyValueList, LoadingState, PageHeader, Section, StatCard } from '../components/WorkspacePrimitives';
import { SystemUsersPanel } from '../components/SystemUsersPanel';
import { SystemBlockchainPanel } from '../components/SystemBlockchainPanel';
import { PaymentReviewPanel } from '../components/PaymentReviewPanel';
import { PaymentHistorySection } from '../components/PaymentHistorySection';
import { ProviderDeliveryPanel } from '../components/ProviderDeliveryPanel';

interface CountQuery {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

function OverviewCount({ title, count, query }: { title: string; count: number | undefined; query: CountQuery }) {
  if (query.isPending) return <span role="status" aria-label={`Đang tải ${title.toLocaleLowerCase('vi')}`}><Skeleton.Input active size="small" /></span>;
  return <div className="system-count">
    <strong aria-label={`${title}: ${query.isError ? '—' : count ?? '—'}`}>{query.isError ? '—' : count ?? '—'}</strong>
    {query.isError ? <Button size="small" aria-label={`Thử lại: ${title}`} loading={query.isFetching} onClick={() => void query.refetch()}>Thử lại</Button> : null}
  </div>;
}

function SystemOverview() {
  const accounts = useSystemUsers();
  const invitations = useProviderInvitations();
  const reviews = usePaymentReviews();
  const documents = useKnowledgeDocuments();
  const pendingDocuments = documents.data?.filter((document) => knowledgeDocumentState(document, documents.data ?? []) === 'READY').length;
  const publishedDocuments = documents.data ? new Set(documents.data.filter((document) => document.status === 'READY' && document.isCurrent).map((document) => JSON.stringify([document.providerUserId, document.logicalDocumentKey]))).size : undefined;
  const metrics = [
    { title: 'Tổng tài khoản', count: accounts.data?.length, query: accounts, to: '/system/console?view=users', link: 'Xem người dùng' },
    { title: 'Tài khoản quản trị nhà cung cấp', supporting: 'Đang hoạt động', count: accounts.data?.filter((account) => account.role === 'PROVIDER_ADMIN' && account.status === 'ACTIVE').length, query: accounts, to: '/system/console?view=users&role=PROVIDER_ADMIN&status=ACTIVE', link: 'Xem nhà cung cấp' },
    { title: 'Tài liệu đã công bố', count: publishedDocuments, query: documents, to: '/system/console/knowledge?status=PUBLISHED', link: 'Xem tài liệu' },
  ];
  const work = [
    { title: 'Tài liệu chờ duyệt', count: pendingDocuments, query: documents, to: '/system/console/knowledge?status=READY', link: 'Duyệt tài liệu', description: 'Các phiên bản đã xử lý, đang chờ công bố.' },
    { title: 'Thanh toán cần kiểm tra', count: reviews.data?.filter((review) => review.reviewStatus === 'OPEN').length, query: reviews, to: '/system/console?view=payments', link: 'Kiểm tra thanh toán', description: 'Các giao dịch chưa có kết luận rà soát.' },
  ];
  const noWork = work.every((item) => item.query.isSuccess && item.count === 0);
  const invitationCounts = [
    { title: 'Đang chờ chấp nhận', status: 'PENDING' },
    { title: 'Hết hạn', status: 'EXPIRED' },
    { title: 'Đã chấp nhận', status: 'ACCEPTED' },
  ];
  return <div className="system-screen ops-screen ops-overview-screen">
    <PageHeader title="Tổng quan hệ thống" description="Theo dõi tài khoản, tài liệu và các công việc quản trị cần xử lý." />
    <section className="stat-grid ops-overview-stats" aria-label="Thống kê quản trị">
      {metrics.map((metric, index) => <StatCard key={metric.title} label={metric.title} value={<OverviewCount title={metric.title} count={metric.count} query={metric.query} />} helper={metric.supporting} icon={index === 2 ? <FileTextOutlined /> : <TeamOutlined />} footer={<Link to={metric.to}>{metric.link}</Link>} />)}
    </section>
    {accounts.isError ? <ErrorState title="Không thể tải thống kê tài khoản." message="Các số liệu tài khoản hiện chưa khả dụng." /> : null}
    {documents.isError ? <ErrorState title="Không thể tải thống kê tài liệu." message="Các số liệu tài liệu hiện chưa khả dụng." /> : null}
    <div className="ops-overview-sections">
    <Section ariaLabel="Công việc cần xử lý" title="Công việc cần xử lý" description="Ưu tiên tài liệu chờ duyệt và giao dịch chưa có kết luận.">
      {noWork ? <EmptyState title="Không có công việc đang chờ xử lý" description="Chưa ghi nhận tài liệu hoặc giao dịch cần quản trị viên xử lý." action={<Link to="/system/console?view=payments">Xem thanh toán</Link>} /> : <div className="ops-work-grid">{work.filter((item) => !item.query.isSuccess || item.count !== 0).map((item, index) => <StatCard key={item.title} label={item.title} helper={item.description} value={<OverviewCount title={item.title} count={item.count} query={item.query} />} icon={index === 0 ? <FileTextOutlined /> : <BankOutlined />} tone="warning" footer={<Link to={item.to}>{item.link}</Link>} />)}</div>}
      {documents.isError ? <ErrorState title="Không thể tải số tài liệu chờ duyệt." message="Chọn Thử lại ở chỉ số tài liệu để tải lại." /> : null}
      {reviews.isError ? <ErrorState title="Không thể tải số thanh toán cần kiểm tra." message="Chọn Thử lại ở chỉ số thanh toán để tải lại." /> : null}
    </Section>
    <Section ariaLabel="Lời mời nhà cung cấp" title="Lời mời nhà cung cấp" actions={<Link to="/system/console?view=users#provider-invitations">Quản lý lời mời</Link>}>
      {invitations.isPending ? <LoadingState variant="list" rows={2} label="Đang tải lời mời" /> : invitations.isError ? <ErrorState title="Không thể tải lời mời nhà cung cấp." message="Tải lại để kiểm tra trạng thái lời mời." action={<Button loading={invitations.isFetching} onClick={() => void invitations.refetch()}>Thử lại</Button>} /> : <>
        {invitations.data.length ? <KeyValueList compact items={invitationCounts.map((item) => { const count = invitations.data.filter((invitation) => invitation.status === item.status).length; return { label: item.title, value: <span aria-label={`${item.title}: ${count}`}>{count}</span> }; })} /> : null}
        {!invitations.data.some((invitation) => invitation.status === 'PENDING') ? <EmptyState compact title="Chưa có lời mời đang chờ." description="Mời nhà cung cấp và theo dõi phản hồi trong mục Quản lý lời mời." /> : null}
      </>}
    </Section>
    </div>
  </div>;
}

function SystemPayments() {
  const [showDeliveries, setShowDeliveries] = useState(false);
  return <div className="system-screen ops-screen ops-payments-screen">
    <PageHeader title="Thanh toán & đối soát" description="Kiểm tra giao dịch, theo dõi bàn giao và tra cứu lịch sử thanh toán." action={<div className="workspace-actions"><Button aria-expanded={showDeliveries} aria-controls="system-deliveries" icon={showDeliveries ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />} iconPlacement="end" onClick={() => setShowDeliveries(!showDeliveries)}>Theo dõi bàn giao bản quyền</Button></div>} />
    {showDeliveries ? <div id="system-deliveries"><ProviderDeliveryPanel scope="operations" canRetry /></div> : null}
    <PaymentReviewPanel />
    <Section title="Lịch sử thanh toán" ariaLabel="Lịch sử giao dịch thanh toán">
      <div className="ops-payment-history"><PaymentHistorySection isSystem filterLabels={{ search: 'Tìm dữ liệu vận hành', type: 'Lọc kết quả đối soát', range: 'Lọc khoảng thời gian' }} /></div>
    </Section>
  </div>;
}

export function SystemConsoleScreen() {
  const view = new URLSearchParams(useLocation().search).get('view');
  if (view === 'audit') return <Navigate to="/system/console" replace />;
  if (view === 'users') return <SystemUsersPanel />;
  if (view === 'payments') return <SystemPayments />;
  if (view === 'blockchain') return <SystemBlockchainPanel />;
  return <SystemOverview />;
}

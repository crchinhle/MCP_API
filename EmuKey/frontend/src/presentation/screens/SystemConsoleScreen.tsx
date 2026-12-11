/**
 * Màn hình bảng điều khiển quản trị hệ thống (tầng presentation).
 * Điều phối các phân hệ tổng quan, người dùng, thanh toán và blockchain theo query param view.
 */
import { Button, Skeleton } from 'antd';
import { BankOutlined, DownOutlined, FileTextOutlined, TeamOutlined, UpOutlined } from '@ant-design/icons';
import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAdminOverviewCounts } from '../../application/operations/operationsQueries';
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

/**
 * Hiển thị một chỉ số đếm quản trị kèm trạng thái tải và nút thử lại khi truy vấn lỗi.
 */
function OverviewCount({ title, count, query }: { title: string; count: number | undefined; query: CountQuery }) {
  if (query.isPending) return <span role="status" aria-label={`Đang tải ${title.toLocaleLowerCase('vi')}`}><Skeleton.Input active size="small" /></span>;
  return <div className="system-count">
    <strong aria-label={`${title}: ${query.isError ? '—' : count ?? '—'}`}>{query.isError ? '—' : count ?? '—'}</strong>
    {query.isError ? <Button size="small" aria-label={`Thử lại: ${title}`} loading={query.isFetching} onClick={() => void query.refetch()}>Thử lại</Button> : null}
  </div>;
}

/**
 * Trang tổng quan hệ thống gồm chỉ số tài khoản/tài liệu, danh sách công việc cần xử lý và tình trạng lời mời nhà cung cấp.
 */
function SystemOverview() {
  const overview = useAdminOverviewCounts();
  const counts = overview.data;
  const metrics = [
    { title: 'Tổng tài khoản', count: counts?.totalUsers, query: overview, to: '/system/console?view=users', link: 'Xem người dùng' },
    { title: 'Tài khoản quản trị nhà cung cấp', supporting: 'Đang hoạt động', count: counts?.activeProviderAdmins, query: overview, to: '/system/console?view=users&role=PROVIDER_ADMIN&status=ACTIVE', link: 'Xem nhà cung cấp' },
    { title: 'Tài liệu đã công bố', count: counts?.publishedDocuments, query: overview, to: '/system/console/knowledge?status=PUBLISHED', link: 'Xem tài liệu' },
  ];
  const work = [
    { title: 'Tài liệu chờ duyệt', count: counts?.pendingDocuments, query: overview, to: '/system/console/knowledge?status=READY', link: 'Duyệt tài liệu', description: 'Các phiên bản đã xử lý, đang chờ công bố.' },
    { title: 'Thanh toán cần kiểm tra', count: counts?.openPaymentReviews, query: overview, to: '/system/console?view=payments', link: 'Kiểm tra thanh toán', description: 'Các giao dịch chưa có kết luận rà soát.' },
  ];
  const noWork = overview.isSuccess && work.every((item) => item.count === 0);
  const invitationCounts = [
    { title: 'Đang chờ chấp nhận', status: 'PENDING' as const },
    { title: 'Hết hạn', status: 'EXPIRED' as const },
    { title: 'Đã chấp nhận', status: 'ACCEPTED' as const },
  ];
  const totalInvitations = counts
    ? (counts.invitations.PENDING ?? 0) + (counts.invitations.EXPIRED ?? 0) + (counts.invitations.ACCEPTED ?? 0)
    : 0;
  return <div className="system-screen ops-screen ops-overview-screen">
    <PageHeader title="Tổng quan hệ thống" description="Theo dõi tài khoản, tài liệu và các công việc quản trị cần xử lý." />
    <section className="stat-grid ops-overview-stats" aria-label="Thống kê quản trị">
      {metrics.map((metric, index) => <StatCard key={metric.title} label={metric.title} value={<OverviewCount title={metric.title} count={metric.count} query={metric.query} />} helper={metric.supporting} icon={index === 2 ? <FileTextOutlined /> : <TeamOutlined />} footer={<Link to={metric.to}>{metric.link}</Link>} />)}
    </section>
    {overview.isError ? <ErrorState title="Không thể tải thống kê tổng quan." message="Các số liệu quản trị hiện chưa khả dụng." /> : null}
    <div className="ops-overview-sections">
    <Section ariaLabel="Công việc cần xử lý" title="Công việc cần xử lý" description="Ưu tiên tài liệu chờ duyệt và giao dịch chưa có kết luận.">
      {noWork ? <EmptyState title="Không có công việc đang chờ xử lý" description="Chưa ghi nhận tài liệu hoặc giao dịch cần quản trị viên xử lý." action={<Link to="/system/console?view=payments">Xem thanh toán</Link>} /> : <div className="ops-work-grid">{work.filter((item) => !overview.isSuccess || item.count !== 0).map((item, index) => <StatCard key={item.title} label={item.title} helper={item.description} value={<OverviewCount title={item.title} count={item.count} query={item.query} />} icon={index === 0 ? <FileTextOutlined /> : <BankOutlined />} tone="warning" footer={<Link to={item.to}>{item.link}</Link>} />)}</div>}
      {overview.isError ? <ErrorState title="Không thể tải công việc cần xử lý." message="Chọn Thử lại ở chỉ số tương ứng để tải lại." /> : null}
    </Section>
    <Section ariaLabel="Lời mời nhà cung cấp" title="Lời mời nhà cung cấp" actions={<Link to="/system/console?view=users#provider-invitations">Quản lý lời mời</Link>}>
      {overview.isPending ? <LoadingState variant="list" rows={2} label="Đang tải lời mời" /> : overview.isError ? <ErrorState title="Không thể tải lời mời nhà cung cấp." message="Tải lại để kiểm tra trạng thái lời mời." action={<Button loading={overview.isFetching} onClick={() => void overview.refetch()}>Thử lại</Button>} /> : <>
        {totalInvitations > 0 ? <KeyValueList compact items={invitationCounts.map((item) => { const count = counts?.invitations[item.status] ?? 0; return { label: item.title, value: <span aria-label={`${item.title}: ${count}`}>{count}</span> }; })} /> : null}
        {(counts?.invitations.PENDING ?? 0) === 0 ? <EmptyState compact title="Chưa có lời mời đang chờ." description="Mời nhà cung cấp và theo dõi phản hồi trong mục Quản lý lời mời." /> : null}
      </>}
    </Section>
    </div>
  </div>;
}

/**
 * Phân hệ thanh toán & đối soát cho quản trị viên hệ thống: theo dõi bàn giao, rà soát giao dịch và lịch sử thanh toán.
 */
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

/**
 * Bộ điều hướng nội bộ của console hệ thống dựa trên query param ?view= (users, payments, blockchain hoặc tổng quan).
 */
export function SystemConsoleScreen() {
  const view = new URLSearchParams(useLocation().search).get('view');
  // Chuyển hướng đường dẫn cũ ?view=audit về trang tổng quan quản trị.
  if (view === 'audit') return <Navigate to="/system/console" replace />;
  if (view === 'users') return <SystemUsersPanel />;
  if (view === 'payments') return <SystemPayments />;
  if (view === 'blockchain') return <SystemBlockchainPanel />;
  return <SystemOverview />;
}

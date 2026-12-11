/**
 * Màn hình tổng quan (dashboard) của nhà cung cấp (tầng presentation).
 * Tổng hợp chỉ số sản phẩm, bản quyền, giao dịch cần kiểm tra, danh sách việc cần làm và bản quyền mới nhất.
 */
import { Button } from 'antd';
import { Link } from 'react-router-dom';
import { AppstoreOutlined, ArrowRightOutlined, AuditOutlined, ClockCircleOutlined, FileDoneOutlined } from '@ant-design/icons';

import { useAdminProducts } from '../../application/catalog/catalogQueries';
import {
  paymentNeedsReview,
  usePaymentHistory,
} from '../../application/orders/orderQueries';
import {
  providerLicenseDate,
  useProviderLicenses,
} from '../../application/licenses/licenseQueries';
import { DataTableFrame, EmptyState, ErrorState, LoadingState, PageHeader, Section, StatCard } from '../components/WorkspacePrimitives';
import {
  ProviderLicenseId,
  ProviderLicenseStatus,
  useCompactViewport,
} from '../components/ProviderLicenseSummary';

/**
 * Hiển thị tổng quan hoạt động của nhà cung cấp.
 * Kết hợp dữ liệu từ catalog, lịch sử thanh toán và danh sách bản quyền để dựng KPI, khối onboarding và bảng bản quyền gần đây.
 */
export function ProviderDashboardScreen() {
  const products = useAdminProducts();
  const payments = usePaymentHistory();
  const licenses = useProviderLicenses();
  const compact = useCompactViewport();
  const publishedProducts =
    products.data?.filter((product) => product.status === 'PUBLISHED') ?? [];
  const draftProducts =
    products.data?.filter((product) => product.status === 'DRAFT') ?? [];
  // The Provider projection returns raw event finality (CONFIRMED), not the public verification state.
  const activeLicenses =
    licenses.data?.filter(
      (license) =>
        license.status === 'ACTIVE' && license.finality === 'CONFIRMED',
    ) ?? [];
  const pendingLicenses =
    licenses.data?.filter((license) => license.status === 'PENDING_ONCHAIN') ??
    [];
  const paymentExceptions = payments.data?.filter(paymentNeedsReview) ?? [];
  // Chuyển chuỗi ngày tạo sang timestamp; fallback -Infinity nếu không hợp lệ để đẩy xuống cuối khi sắp xếp.
  const createdTime = (createdAt: string) =>
    Number.isFinite(Date.parse(createdAt)) ? Date.parse(createdAt) : -Infinity;
  const recentLicenses = [...(licenses.data ?? [])]
    .sort((a, b) => createdTime(b.createdAt) - createdTime(a.createdAt))
    .slice(0, 5);
  // Kích hoạt chế độ onboarding hướng dẫn tạo sản phẩm đầu tiên khi danh mục còn trống.
  const onboarding = products.isSuccess && products.data.length === 0;
  const metrics = [
    {
      label: 'Sản phẩm đã công bố',
      value: publishedProducts.length,
      query: products,
      to: '/provider/catalog?status=PUBLISHED',
      link: 'Xem sản phẩm',
      icon: <AppstoreOutlined />,
    },
    {
      label: 'Bản quyền có hiệu lực',
      value: activeLicenses.length,
      query: licenses,
      to: '/provider/licenses?status=ACTIVE&finality=CONFIRMED',
      link: 'Xem bản quyền',
      icon: <FileDoneOutlined />,
    },
    {
      label: 'Đang phát hành',
      value: pendingLicenses.length,
      query: licenses,
      to: '/provider/licenses?status=PENDING_ONCHAIN',
      link: 'Xem tiến độ',
      icon: <ClockCircleOutlined />,
    },
    {
      label: 'Giao dịch cần kiểm tra',
      value: paymentExceptions.length,
      query: payments,
      to: '/provider/operations?classification=exceptions',
      link: 'Xem giao dịch',
      icon: <AuditOutlined />,
    },
  ];

  return (
    <div className="provider-dashboard-screen provider-workspace">
      <PageHeader title="Tổng quan nhà cung cấp" description="Theo dõi sản phẩm, bản quyền và những việc cần xử lý trong một nơi." />
      <section className="stat-grid provider-summary-metrics" aria-label="Chỉ số hoạt động">
        {metrics.map(({ label, value, query, to, link, icon }) => (
          <StatCard key={label} label={label} icon={icon} tone="primary"
            value={<strong aria-label={query.isError ? 'Không tải được dữ liệu' : undefined}>{query.isError ? '—' : value}</strong>}
            loading={query.isPending}
            helper={query.isPending ? <span role="status" aria-label={`Đang tải ${label.toLocaleLowerCase('vi')}`} aria-busy="true" /> : undefined}
            footer={query.isError ? (
              <ErrorState title="Không thể tải dữ liệu." message={label} action={
                <Button disabled={query.isFetching} onClick={() => void query.refetch()} aria-label={`Thử lại ${label.toLocaleLowerCase('vi')}`}>Thử lại</Button>
              } />
            ) : <Link to={to}>{link} <ArrowRightOutlined aria-hidden="true" /></Link>}
          />
        ))}
      </section>

      {products.isPending || licenses.isPending || onboarding || draftProducts.length > 0 || pendingLicenses.length > 0 ? (
        <Section title="Việc cần làm" className="provider-task-section">
          <ul className="provider-task-list">
            {products.isPending ? <li><LoadingState label="Đang tải công việc sản phẩm" rows={2} /></li> : onboarding ? (
              <li aria-labelledby="provider-onboarding-title">
                <span className="provider-task-icon" aria-hidden="true"><AppstoreOutlined /></span>
                <div><h3 id="provider-onboarding-title">Bạn chưa có sản phẩm nào</h3><p>Tạo sản phẩm đầu tiên để bắt đầu cấu hình gói bán.</p></div>
                <Link className="provider-action-link provider-action-link--primary" to="/provider/catalog?create=product">Thêm sản phẩm <ArrowRightOutlined aria-hidden="true" /></Link>
              </li>
            ) : products.isSuccess && draftProducts.length > 0 ? (
              <li aria-labelledby="provider-work-title">
                <span className="provider-task-icon" aria-hidden="true"><AppstoreOutlined /></span>
                <div><h3 id="provider-work-title">Công việc cần hoàn thiện</h3><strong>{draftProducts.length} sản phẩm chưa công bố</strong><p>Hoàn thiện thông tin và gói bán để sẵn sàng công bố.</p></div>
                <Link className="provider-action-link" to="/provider/catalog?status=DRAFT">Xem sản phẩm nháp <ArrowRightOutlined aria-hidden="true" /></Link>
              </li>
            ) : null}
            {licenses.isPending ? <li><LoadingState label="Đang tải tiến trình phát hành" rows={2} /></li> : licenses.isSuccess && pendingLicenses.length > 0 ? (
              <li aria-label="Tiến trình hệ thống đang xử lý">
                <span className="provider-task-icon" aria-hidden="true"><ClockCircleOutlined /></span>
                <div><h3>{pendingLicenses.length} bản quyền đang chờ hoàn tất phát hành</h3><p>Hệ thống đang xử lý xác nhận blockchain.</p></div>
                <Link className="provider-action-link" to="/provider/licenses?status=PENDING_ONCHAIN">Xem tiến độ <ArrowRightOutlined aria-hidden="true" /></Link>
              </li>
            ) : null}
          </ul>
        </Section>
      ) : null}

      {!(onboarding && licenses.isSuccess && recentLicenses.length === 0) ? (
        <Section title={<span id="provider-recent-title">Bản quyền mới nhất</span>} ariaLabel="Bản quyền mới nhất"
          actions={<Link className="provider-action-link" to="/provider/licenses">Xem tất cả <ArrowRightOutlined aria-hidden="true" /></Link>}>
          {licenses.isPending ? <LoadingState variant="table" label="Đang tải bản quyền mới nhất" rows={5} /> : licenses.isError ? (
            <ErrorState title="Không thể tải bản quyền mới nhất." message="Thử tải lại để xem dữ liệu mới nhất." action={<Button loading={licenses.isFetching} onClick={() => void licenses.refetch()}>Thử lại</Button>} />
          ) : recentLicenses.length === 0 ? (
            <EmptyState title="Chưa có bản quyền nào được phát hành" description="Các bản quyền mới sẽ xuất hiện tại đây sau khi hệ thống ghi nhận phát hành." />
          ) : compact ? (
            <ul className="provider-card-list provider-recent-cards" aria-labelledby="provider-recent-title">
              {recentLicenses.map((license) => (
                <li key={license.id} className="provider-card">
                  <div className="provider-card-head provider-card-head--split">
                    <strong className="provider-card-title">{license.productName}</strong>
                    <ProviderLicenseStatus license={license} secondary={false} />
                  </div>
                  <dl className="provider-card-grid">
                    <div>
                      <dt>Ngày tạo</dt>
                      <dd><span className="provider-nowrap">{providerLicenseDate(license.createdAt)}</span></dd>
                    </div>
                    <div>
                      <dt>Gói</dt>
                      <dd>{license.plan.name} · v{license.plan.version}</dd>
                    </div>
                    <div className="provider-card-grid-full">
                      <dt>Mã tra cứu</dt>
                      <dd><ProviderLicenseId value={license.publicLicenseId} /></dd>
                    </div>
                  </dl>
                  <div className="provider-card-actions">
                    <Link className="provider-action-link" aria-label={`Xem chi tiết bản quyền ${license.productName}`} to={`/provider/licenses?licenseId=${encodeURIComponent(license.id)}`}>Xem chi tiết</Link>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <DataTableFrame ariaLabel="Bản quyền mới nhất" className="provider-recent-frame">
              <table className="provider-recent-table">
                <thead><tr><th scope="col">Ngày tạo</th><th scope="col">Sản phẩm / gói</th><th scope="col">Mã tra cứu</th><th scope="col">Trạng thái</th><th scope="col">Thao tác</th></tr></thead>
                <tbody>{recentLicenses.map((license) => (
                  <tr key={license.id}>
                    <td className="provider-recent-date">{providerLicenseDate(license.createdAt)}</td>
                    <td className="provider-recent-product"><strong>{license.productName}</strong><small>{license.plan.name} · v{license.plan.version}</small></td>
                    <td className="provider-recent-code"><ProviderLicenseId value={license.publicLicenseId} /></td>
                    <td className="provider-recent-status"><ProviderLicenseStatus license={license} secondary={false} /></td>
                    <td className="provider-recent-action"><Link className="provider-action-link provider-action-link--table" aria-label={`Xem chi tiết bản quyền ${license.productName}`} to={`/provider/licenses?licenseId=${encodeURIComponent(license.id)}`}>Xem chi tiết</Link></td>
                  </tr>
                ))}</tbody>
              </table>
            </DataTableFrame>
          )}
        </Section>
      ) : null}
    </div>
  );
}

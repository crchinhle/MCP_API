/**
 * Màn hình tổng quan tài khoản khách hàng (tầng presentation).
 * Hiển thị chỉ số bản quyền, thiết bị đang dùng, danh sách bản quyền sắp hết hạn và đơn hàng gần đây.
 */
import {
  BookOutlined,
  CalendarOutlined,
  DesktopOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ShoppingOutlined,
} from '@ant-design/icons';
import { Button } from 'antd';
import { Link, useNavigate } from 'react-router-dom';

import { useLicenses } from '../../application/licenses/licenseQueries';
import {
  orderStatusLabel,
  orderStatusTone,
  useOrders,
} from '../../application/orders/orderQueries';
import {
  selectBuyerHomeMetrics,
  selectExpiringLicenses,
} from '../../domain/buyerHome';
import {
  CodeValue,
  EmptyState,
  ErrorState,
  LoadingState,
  MoneyValue,
  PageHeader,
  Section,
  StatCard,
  StatusChip,
  formatMoney,
} from '../components/WorkspacePrimitives';
import { licenseManagePath } from '../components/licenseDisplay';
import { formatDateVi } from '../formatters';

function formatMetric(value: number): string {
  return String(value);
}

/**
 * Tổng hợp dữ liệu song song từ `useLicenses` và `useOrders` để dựng bảng điều khiển trang chủ khách hàng.
 * Tách trạng thái lỗi riêng từng khối để một nguồn dữ liệu gặp sự cố không chặn hiển thị phần còn lại.
 */
export function BuyerHomeScreen() {
  const navigate = useNavigate();
  const licenses = useLicenses();
  const orders = useOrders();
  const licenseRows = licenses.data ?? [];
  const orderRows = orders.data ?? [];
  const now = new Date();
  const metrics = selectBuyerHomeMetrics(orderRows, licenseRows, now);
  const expiringLicenses = selectExpiringLicenses(licenseRows, now).slice(0, 3);
  // Sắp xếp đơn hàng mới nhất lên đầu; dùng `-Infinity` làm fallback khi `createdAt` không hợp lệ.
  const recentOrders = [...orderRows]
    .sort((left, right) => {
      const leftTime = Date.parse(left.createdAt);
      const rightTime = Date.parse(right.createdAt);
      return (Number.isFinite(rightTime) ? rightTime : -Infinity) - (Number.isFinite(leftTime) ? leftTime : -Infinity);
    })
    .slice(0, 3);

  // Chỉ chặn toàn màn hình khi cả 2 nguồn dữ liệu cùng đang tải hoặc cùng lỗi mà chưa có cache.
  const initialLoading = licenses.isLoading && orders.isLoading;
  const bothFailed = licenses.isError && orders.isError && !licenses.data && !orders.data;

  if (initialLoading) {
    return (
      <div className="buyer-home-screen buyer-account-page">
        <main className="buyer-home-main" id="main-content" tabIndex={-1}>
          <PageHeader
            title="Tổng quan tài khoản"
            description="Theo dõi bản quyền, thiết bị đang dùng và các đơn hàng gần đây."
          />
          <LoadingState variant="cards" rows={3} label="Đang tải tổng quan tài khoản" />
          <div className="buyer-home-overview-grid">
            <LoadingState variant="list" rows={3} label="Đang tải bản quyền sắp hết hạn" />
            <LoadingState variant="list" rows={3} label="Đang tải đơn hàng gần đây" />
          </div>
        </main>
      </div>
    );
  }

  if (bothFailed) {
    return (
      <div className="buyer-home-screen buyer-account-page">
        <main className="buyer-home-main" id="main-content" tabIndex={-1}>
          <PageHeader
            title="Tổng quan tài khoản"
            description="Theo dõi bản quyền, thiết bị đang dùng và các đơn hàng gần đây."
          />
          <ErrorState
            title="Không thể tải dữ liệu trang chủ."
            message="Kết nối tạm thời gián đoạn. Thử tải lại để cập nhật bản quyền và đơn hàng của bạn."
            onRetry={() => {
              void licenses.refetch();
              void orders.refetch();
            }}
          />
        </main>
      </div>
    );
  }

  const licensesReady = !licenses.isLoading && !licenses.isError;
  const hasExpiring = licensesReady && metrics.licensesExpiringWithin30Days > 0;
  const deviceHelper =
    licensesReady && metrics.activeDevices === null
      ? 'Số thiết bị do bên bán quản lý chưa được xác minh.'
      : 'Thiết bị đang kích hoạt trên các bản quyền hiện có.';

  return (
    <div className="buyer-home-screen buyer-account-page">
      <main className="buyer-home-main" id="main-content" tabIndex={-1}>
        <PageHeader
          title="Tổng quan tài khoản"
          description="Theo dõi bản quyền, thiết bị đang dùng và các đơn hàng gần đây."
        />

        <section aria-label="Tóm tắt tài khoản" className="stat-grid buyer-home-stat-grid">
          <button
            type="button"
            className="buyer-home-stat-trigger"
            onClick={() => void navigate('/buyer/licenses?filter=ACTIVE')}
            aria-label={`Bản quyền đang hoạt động: ${!licensesReady ? 'chưa có dữ liệu' : metrics.activeLicenses}`}
          >
            <StatCard
              icon={<SafetyCertificateOutlined />}
              tone="primary"
              label="Bản quyền đang hoạt động"
              value={!licensesReady ? '—' : formatMetric(metrics.activeLicenses)}
              helper="Xem danh sách bản quyền còn hiệu lực."
              loading={licenses.isLoading}
            />
          </button>

          <button
            type="button"
            className="buyer-home-stat-trigger"
            onClick={() => void navigate('/buyer/licenses')}
            aria-label={`Thiết bị đang sử dụng: ${!licensesReady || metrics.activeDevices === null ? 'chưa có dữ liệu' : metrics.activeDevices}`}
          >
            <StatCard
              icon={<DesktopOutlined />}
              tone="neutral"
              label="Thiết bị đang sử dụng"
              value={!licensesReady || metrics.activeDevices === null ? '—' : formatMetric(metrics.activeDevices)}
              helper={deviceHelper}
              loading={licenses.isLoading}
            />
          </button>

          <button
            type="button"
            className={`buyer-home-stat-trigger${hasExpiring ? ' buyer-home-stat-trigger--attention' : ''}`}
            onClick={() => void navigate('/buyer/licenses?filter=expiring')}
            aria-label={`Sắp hết hạn trong 30 ngày: ${!licensesReady ? 'chưa có dữ liệu' : metrics.licensesExpiringWithin30Days}`}
          >
            <StatCard
              icon={<CalendarOutlined />}
              tone={hasExpiring ? 'warning' : 'neutral'}
              label="Sắp hết hạn trong 30 ngày"
              value={!licensesReady ? '—' : formatMetric(metrics.licensesExpiringWithin30Days)}
              badge={hasExpiring ? <StatusChip tone="warning">Cần chú ý</StatusChip> : undefined}
              helper={hasExpiring ? 'Gia hạn sớm để tránh gián đoạn sử dụng.' : 'Chưa có bản quyền nào sắp hết hạn.'}
              loading={licenses.isLoading}
            />
          </button>
        </section>

        <section aria-label="Hoạt động gần đây" className="buyer-home-overview-grid">
          <Section
            className="buyer-home-section"
            title={<span id="buyer-expiring-title">Bản quyền sắp hết hạn</span>}
            description="Tối đa 3 bản quyền gần ngày hết hạn nhất."
            actions={
              <Link className="buyer-home-section-link" to="/buyer/licenses?filter=expiring">
                Xem tất cả
              </Link>
            }
          >
            {licenses.isLoading ? (
              <LoadingState variant="list" rows={2} label="Đang tải bản quyền sắp hết hạn" />
            ) : licenses.isError ? (
              <ErrorState
                title="Không thể tải danh sách bản quyền."
                message="Vui lòng thử lại để kiểm tra hạn sử dụng bản quyền."
                onRetry={() => void licenses.refetch()}
              />
            ) : licenseRows.length === 0 ? (
              <EmptyState
                compact
                icon={<SafetyCertificateOutlined />}
                title="Bạn chưa có bản quyền nào."
                description="Chọn gói phần mềm phù hợp để nhận mã bản quyền."
                action={
                  <Button type="primary" onClick={() => void navigate('/buyer/products')}>
                    Khám phá sản phẩm
                  </Button>
                }
              />
            ) : expiringLicenses.length === 0 ? (
              <EmptyState
                compact
                icon={<CalendarOutlined />}
                title="Không có bản quyền sắp hết hạn trong 30 ngày tới."
                description="Các bản quyền đang hoạt động của bạn đều còn thời hạn dài."
              />
            ) : (
              <ul className="buyer-home-list">
                {expiringLicenses.map((license) => {
                  const canRenew = ['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(license.status);
                  return (
                    <li className="buyer-home-list-item" key={license.id}>
                      <div className="buyer-home-list-main">
                        <strong className="buyer-home-list-title">{license.productName}</strong>
                        {license.plan?.name ? (
                          <span className="buyer-home-list-sub">{license.plan.name}</span>
                        ) : null}
                      </div>
                      <div className="buyer-home-list-aside">
                        <span className="buyer-home-list-date">
                          Hết hạn {formatDateVi(license.expiresAt)}
                        </span>
                        <div className="buyer-home-list-actions">
                          <Link
                            className="buyer-home-item-link"
                            to={licenseManagePath(license.id)}
                          >
                            Xem chi tiết
                          </Link>
                          {canRenew ? (
                            <Link
                              className="buyer-home-item-link buyer-home-item-link--primary"
                              to={`/buyer/licenses/${encodeURIComponent(license.id)}/renew`}
                            >
                              Gia hạn
                            </Link>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section
            className="buyer-home-section"
            title={<span id="buyer-recent-orders-title">Đơn hàng gần đây</span>}
            description="3 đơn mua mới hoặc gia hạn mới nhất."
            actions={
              <Link className="buyer-home-section-link" to="/buyer/orders">
                Xem tất cả
              </Link>
            }
          >
            {orders.isLoading ? (
              <LoadingState variant="list" rows={3} label="Đang tải đơn hàng gần đây" />
            ) : orders.isError ? (
              <ErrorState
                title="Không thể tải đơn hàng gần đây."
                message="Vui lòng thử lại để xem lịch sử giao dịch của bạn."
                onRetry={() => void orders.refetch()}
              />
            ) : orderRows.length === 0 ? (
              <EmptyState
                compact
                icon={<ShoppingOutlined />}
                title="Bạn chưa có đơn hàng."
                description="Đơn mua mới và gia hạn bản quyền sẽ xuất hiện tại đây."
                action={
                  <Button type="primary" onClick={() => void navigate('/buyer/products')}>
                    Khám phá sản phẩm
                  </Button>
                }
              />
            ) : (
              <ul className="buyer-home-list">
                {recentOrders.map((order) => {
                  const tone = orderStatusTone({ orderStatus: order.orderStatus });
                  const label = orderStatusLabel({ orderStatus: order.orderStatus });
                  return (
                    <li className="buyer-home-list-item buyer-home-list-item--order" key={order.id}>
                      <div className="buyer-home-list-main">
                        <div className="buyer-home-order-top">
                          <CodeValue copyLabel="Sao chép mã đơn" value={order.orderNumber} />
                          <StatusChip tone={tone}>{label}</StatusChip>
                        </div>
                        <span className="buyer-home-list-sub">
                          {order.productNameSnapshot} · {formatDateVi(order.createdAt ?? '')}
                        </span>
                      </div>
                      <div className="buyer-home-list-aside">
                        <MoneyValue
                          amount={formatMoney(order.priceVndSnapshot)}
                          className="buyer-home-order-amount"
                          strong
                        />
                        <Link
                          className="buyer-home-item-link"
                          to={`/buyer/orders?orderId=${encodeURIComponent(order.id)}`}
                        >
                          Chi tiết
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </section>

        <Section
          className="buyer-home-shortcuts-section"
          title={<span id="buyer-shortcuts-title">Lối tắt</span>}
          description="Truy cập nhanh các thao tác thường dùng."
        >
          <div className="buyer-home-shortcut-grid" role="group" aria-labelledby="buyer-shortcuts-title">
            <button
              type="button"
              className="buyer-home-shortcut-card"
              onClick={() => void navigate('/buyer/licenses')}
              aria-label="Quản lý bản quyền: Xem và gia hạn"
            >
              <span className="buyer-home-shortcut-badge buyer-home-shortcut-badge--primary" aria-hidden="true">
                <SafetyCertificateOutlined />
              </span>
              <span className="buyer-home-shortcut-copy">
                <h3>Quản lý bản quyền</h3>
                <p>Xem và gia hạn</p>
              </span>
              <RightOutlined className="buyer-home-shortcut-arrow" aria-hidden="true" />
            </button>

            <button
              type="button"
              className="buyer-home-shortcut-card"
              onClick={() => void navigate('/help')}
              aria-label="Đọc hướng dẫn: Cài đặt và sử dụng"
            >
              <span className="buyer-home-shortcut-badge buyer-home-shortcut-badge--info" aria-hidden="true">
                <BookOutlined />
              </span>
              <span className="buyer-home-shortcut-copy">
                <h3>Đọc hướng dẫn</h3>
                <p>Cài đặt và sử dụng</p>
              </span>
              <RightOutlined className="buyer-home-shortcut-arrow" aria-hidden="true" />
            </button>

            <button
              type="button"
              className="buyer-home-shortcut-card"
              onClick={() => void navigate('/verify')}
              aria-label="Xác minh: Kiểm tra bản quyền"
            >
              <span className="buyer-home-shortcut-badge buyer-home-shortcut-badge--neutral" aria-hidden="true">
                <SearchOutlined />
              </span>
              <span className="buyer-home-shortcut-copy">
                <h3>Xác minh</h3>
                <p>Kiểm tra bản quyền</p>
              </span>
              <RightOutlined className="buyer-home-shortcut-arrow" aria-hidden="true" />
            </button>
          </div>
        </Section>
      </main>
    </div>
  );
}

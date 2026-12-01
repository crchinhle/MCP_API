import {
  CopyableId,
  PageHeader,
  PageLoading,
  StatusChip,
  formatMoney,
} from '../components/WorkspacePrimitives';
import { Alert, Button, Spin } from 'antd';
import { Link, useNavigate } from 'react-router-dom';
import {
  SafetyCertificateOutlined,
  DesktopOutlined,
  CalendarOutlined,
  BookOutlined,
  SearchOutlined,
} from '@ant-design/icons';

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

function formatMetric(value: number): string {
  return String(value);
}

function formatDateVi(value: string | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

export function BuyerHomeScreen() {
  const navigate = useNavigate();
  const licenses = useLicenses();
  const orders = useOrders();
  const licenseRows = licenses.data ?? [];
  const orderRows = orders.data ?? [];
  const now = new Date();
  const metrics = selectBuyerHomeMetrics(orderRows, licenseRows, now);
  const expiringLicenses = selectExpiringLicenses(licenseRows, now).slice(0, 3);
  const recentOrders = [...orderRows]
    .sort((left, right) => {
      const leftTime = Date.parse(left.createdAt);
      const rightTime = Date.parse(right.createdAt);
      return (Number.isFinite(rightTime) ? rightTime : -Infinity) - (Number.isFinite(leftTime) ? leftTime : -Infinity);
    })
    .slice(0, 3);

  const initialLoading = licenses.isLoading && orders.isLoading;
  const bothFailed = licenses.isError && orders.isError && !licenses.data && !orders.data;

  if (initialLoading) return <PageLoading />;
  if (bothFailed) {
    return (
      <div className="buyer-home-screen">
        <main className="buyer-home-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Tổng quan tài khoản" />
          <Alert
            showIcon
            title="Không thể tải dữ liệu trang chủ."
            type="error"
            action={
              <Button onClick={() => { void licenses.refetch(); void orders.refetch(); }}>
                Thử lại
              </Button>
            }
          />
        </main>
      </div>
    );
  }

  const licensesReady = !licenses.isLoading && !licenses.isError;
  const hasExpiring = licensesReady && metrics.licensesExpiringWithin30Days > 0;

  return (
    <div className="buyer-home-screen">
      <main className="buyer-home-main" id="main-content" tabIndex={-1}>
        <PageHeader title="Tổng quan tài khoản" />

        <section aria-label="Tóm tắt tài khoản" className="buyer-home-metrics">
          <button
            type="button"
            className="buyer-home-metric"
            onClick={() => void navigate('/buyer/licenses?filter=ACTIVE')}
            aria-label={`Bản quyền đang hoạt động: ${!licensesReady ? 'chưa có dữ liệu' : metrics.activeLicenses}`}
          >
            <div className="buyer-home-metric-icon buyer-home-metric-icon--primary">
              <SafetyCertificateOutlined />
            </div>
            <strong>{!licensesReady ? '—' : formatMetric(metrics.activeLicenses)}</strong>
            <span>Bản quyền đang hoạt động</span>
          </button>

          <button
            type="button"
            className="buyer-home-metric"
            onClick={() => void navigate('/buyer/licenses')}
            aria-label={`Thiết bị đang sử dụng: ${!licensesReady || metrics.activeDevices === null ? 'chưa có dữ liệu' : metrics.activeDevices}`}
          >
            <div className="buyer-home-metric-icon buyer-home-metric-icon--neutral">
              <DesktopOutlined />
            </div>
            <strong>{!licensesReady || metrics.activeDevices === null ? '—' : formatMetric(metrics.activeDevices)}</strong>
            <span>Thiết bị đang sử dụng</span>
            {licensesReady && metrics.activeDevices === null && (
              <small>Số thiết bị do bên bán quản lý chưa được xác minh.</small>
            )}
          </button>

          <button
            type="button"
            className={`buyer-home-metric ${hasExpiring ? 'buyer-home-metric--attention' : ''}`}
            onClick={() => void navigate('/buyer/licenses?filter=expiring')}
            aria-label={`Sắp hết hạn trong 30 ngày: ${!licensesReady ? 'chưa có dữ liệu' : metrics.licensesExpiringWithin30Days}`}
          >
            <div className="buyer-home-metric-icon buyer-home-metric-icon--warning">
              <CalendarOutlined />
            </div>
            <strong>{!licensesReady ? '—' : formatMetric(metrics.licensesExpiringWithin30Days)}</strong>
            <span>Sắp hết hạn trong 30 ngày</span>
            {hasExpiring ? <span className="buyer-home-attention-chip">Cần chú ý</span> : null}
          </button>
        </section>

        <section aria-label="Hoạt động gần đây" className="buyer-home-overview-grid">
          <article aria-labelledby="buyer-expiring-title" className="workspace-card buyer-home-panel">
            <header className="buyer-home-panel-header">
              <h2 id="buyer-expiring-title">Bản quyền sắp hết hạn</h2>
              <Link className="buyer-home-panel-link" to="/buyer/licenses?filter=expiring">
                Xem tất cả
              </Link>
            </header>

            {licenses.isLoading ? (
              <div className="buyer-home-panel-state" role="status" aria-label="Đang tải bản quyền sắp hết hạn">
                <Spin size="small" />
                <span>Đang tải bản quyền...</span>
              </div>
            ) : licenses.isError ? (
              <Alert
                showIcon
                type="error"
                title="Không thể tải danh sách bản quyền."
                action={
                  <Button size="small" onClick={() => void licenses.refetch()}>
                    Thử lại
                  </Button>
                }
              />
            ) : licenseRows.length === 0 ? (
              <div className="buyer-home-panel-empty">
                <p>Bạn chưa có bản quyền nào.</p>
                <Button size="small" type="primary" onClick={() => void navigate('/buyer/products')}>
                  Khám phá sản phẩm
                </Button>
              </div>
            ) : expiringLicenses.length === 0 ? (
              <p className="buyer-home-panel-empty-text">
                Không có bản quyền sắp hết hạn trong 30 ngày tới.
              </p>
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
                            className="buyer-home-item-action"
                            to={`/buyer/licenses?licenseId=${encodeURIComponent(license.id)}`}
                          >
                            Xem chi tiết
                          </Link>
                          {canRenew ? (
                            <Link
                              className="buyer-home-item-action buyer-home-item-action--primary"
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
          </article>

          <article aria-labelledby="buyer-recent-orders-title" className="workspace-card buyer-home-panel">
            <header className="buyer-home-panel-header">
              <h2 id="buyer-recent-orders-title">Đơn hàng gần đây</h2>
              <Link className="buyer-home-panel-link" to="/buyer/orders">
                Xem tất cả
              </Link>
            </header>

            {orders.isLoading ? (
              <div className="buyer-home-panel-state" role="status" aria-label="Đang tải đơn hàng gần đây">
                <Spin size="small" />
                <span>Đang tải đơn hàng...</span>
              </div>
            ) : orders.isError ? (
              <Alert
                showIcon
                type="error"
                title="Không thể tải đơn hàng gần đây."
                action={
                  <Button size="small" onClick={() => void orders.refetch()}>
                    Thử lại
                  </Button>
                }
              />
            ) : orderRows.length === 0 ? (
              <div className="buyer-home-panel-empty">
                <p>Bạn chưa có đơn hàng.</p>
                <Button size="small" type="primary" onClick={() => void navigate('/buyer/products')}>
                  Khám phá sản phẩm
                </Button>
              </div>
            ) : (
              <ul className="buyer-home-list">
                {recentOrders.map((order) => {
                  const tone = orderStatusTone({ orderStatus: order.orderStatus });
                  const label = orderStatusLabel({ orderStatus: order.orderStatus });
                  return (
                    <li className="buyer-home-list-item buyer-home-list-item--order" key={order.id}>
                      <div className="buyer-home-list-main">
                        <div className="buyer-home-order-top">
                          <CopyableId copyLabel="Sao chép mã đơn" value={order.orderNumber} />
                          <StatusChip tone={tone}>{label}</StatusChip>
                        </div>
                        <span className="buyer-home-list-sub">
                          {order.productNameSnapshot} · {formatDateVi(order.createdAt)}
                        </span>
                      </div>
                      <div className="buyer-home-list-aside">
                        <strong className="buyer-home-order-amount">
                          {formatMoney(order.priceVndSnapshot)}
                        </strong>
                        <Link
                          className="buyer-home-item-action"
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
          </article>
        </section>

        <section aria-labelledby="buyer-shortcuts-title" className="buyer-home-shortcuts buyer-home-shortcuts--compact">
          <h2 id="buyer-shortcuts-title">Lối tắt</h2>
          <div className="buyer-home-shortcut-grid">
            <button
              type="button"
              className="buyer-home-shortcut"
              onClick={() => void navigate('/buyer/licenses')}
              aria-label="Quản lý bản quyền: Xem và gia hạn"
            >
              <div className="buyer-home-shortcut-icon">
                <SafetyCertificateOutlined />
              </div>
              <div>
                <h3>Quản lý bản quyền</h3>
                <p>Xem và gia hạn</p>
              </div>
            </button>
            <button
              type="button"
              className="buyer-home-shortcut"
              onClick={() => void navigate('/help')}
              aria-label="Đọc hướng dẫn: Cài đặt và sử dụng"
            >
              <div className="buyer-home-shortcut-icon">
                <BookOutlined />
              </div>
              <div>
                <h3>Đọc hướng dẫn</h3>
                <p>Cài đặt và sử dụng</p>
              </div>
            </button>
            <button
              type="button"
              className="buyer-home-shortcut"
              onClick={() => void navigate('/verify')}
              aria-label="Xác minh: Kiểm tra bản quyền"
            >
              <div className="buyer-home-shortcut-icon">
                <SearchOutlined />
              </div>
              <div>
                <h3>Xác minh</h3>
                <p>Kiểm tra bản quyền</p>
              </div>
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

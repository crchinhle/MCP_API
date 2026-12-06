import { DownloadOutlined, HistoryOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Pagination, Select } from 'antd';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';

import { describeApiError } from '../../application/auth/authContext';
import {
  providerHandoffStatus,
  useLicenses,
} from '../../application/licenses/licenseQueries';
import {
  orderStatusLabel,
  orderStatusTone,
  type OrderSummary,
  useOrderMutations,
  useOrders,
} from '../../application/orders/orderQueries';
import { OrderCancelModal } from '../components/OrderCancelModal';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  formatMoney,
  LoadingState,
  MoneyValue,
  PageHeader,
  Section,
  StatusChip,
  useDebouncedValue,
} from '../components/WorkspacePrimitives';
import { paginationTextControls } from '../theme';

type OrderTab = 'all' | 'sign' | 'payment' | 'complete';

const mobileQuery = '(max-width: 767px)';
const subscribeMobile = (notify: () => void) => {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};

function tableStatus(orderStatus: OrderSummary['orderStatus']) {
  return { label: orderStatusLabel({ orderStatus }), tone: orderStatusTone({ orderStatus }) };
}

function matchesTab(status: string, tab: OrderTab): boolean {
  if (tab === 'all') return true;
  if (tab === 'sign') return status === 'WAITING_SERVICE_TERMS_ACCEPTANCE';
  if (tab === 'payment') return status === 'WAITING_PAYMENT';
  return status === 'PAYMENT_ACCEPTED';
}

function downloadOrdersCsv(orders: readonly OrderSummary[]) {
  const rows = [
    ['Mã đơn', 'Sản phẩm / gói', 'Thành tiền', 'Trạng thái'],
    ...orders.map((order) => [
      order.orderNumber,
      order.productNameSnapshot,
      String(order.priceVndSnapshot),
      tableStatus(order.orderStatus).label,
    ]),
  ];
  const csv = rows
    .map((row) => row.map((value) => `"${value.replaceAll('"', '""')}"`).join(','))
    .join('\n');
  const url = URL.createObjectURL(
    new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'emukey-orders.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

export function BuyerOrdersScreen() {
  const isMobile = useSyncExternalStore(
    subscribeMobile,
    () => window.matchMedia(mobileQuery).matches,
    () => false,
  );
  const [searchParams] = useSearchParams();
  const deepLinkOrderId = searchParams.get('orderId');
  const [tab, setTab] = useState<OrderTab>('all');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query);
  const [status, setStatus] = useState('all');
  const [cancelTarget, setCancelTarget] = useState<OrderSummary>();
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [query, status, tab]);
  const navigate = useNavigate();
  const ordersQuery = useOrders();
  const licensesQuery = useLicenses();
  const mutations = useOrderMutations();
  const orders = ordersQuery.data ?? [];
  const data = useMemo(
    () =>
      orders.filter((order) => {
        const normalized = debouncedQuery.trim().toLocaleLowerCase('vi');
        const matchesSearch =
          !normalized ||
          `${order.orderNumber} ${order.productNameSnapshot} ${order.planNameSnapshot}`
            .toLocaleLowerCase('vi')
            .includes(normalized);
        const matchesStatus = status === 'all' || order.orderStatus === status;
        return matchesSearch && matchesStatus && matchesTab(order.orderStatus, tab);
      }),
    [orders, debouncedQuery, status, tab],
  );
  const currentPage = Math.min(page, Math.max(1, Math.ceil(data.length / 10)));
  const pageItems = data.slice((currentPage - 1) * 10, currentPage * 10);

  if (deepLinkOrderId) {
    return <Navigate replace to={`/buyer/orders/${encodeURIComponent(deepLinkOrderId)}`} />;
  }

  if (ordersQuery.isLoading) {
    return (
      <div className="buyer-orders-screen">
        <main className="buyer-orders-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Đơn hàng của tôi" />
          <LoadingState variant="table" rows={5} label="Đang tải danh sách đơn hàng" />
        </main>
      </div>
    );
  }

  if (ordersQuery.isError) {
    return (
      <div className="buyer-orders-screen">
        <main className="buyer-orders-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Đơn hàng của tôi" />
          <ErrorState
            title="Không thể tải đơn hàng"
            message={describeApiError(
              ordersQuery.error,
              'Lịch sử đơn hàng đang tạm thời không khả dụng.',
            )}
            onRetry={() => void ordersQuery.refetch()}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="buyer-orders-screen">
      <main className="buyer-orders-main" id="main-content" tabIndex={-1}>
        <PageHeader
          title="Đơn hàng của tôi"
          description="Theo dõi trạng thái đơn mua, tiếp tục thanh toán và xem chi tiết gói bản quyền."
          actions={
            <Button
              icon={<HistoryOutlined aria-hidden="true" />}
              onClick={() => void navigate('/buyer/orders/history')}
            >
              Lịch sử thanh toán
            </Button>
          }
        />

        <nav aria-label="Bộ lọc đơn hàng" className="buyer-orders-tabs">
          <button
            className={tab === 'all' ? 'active' : ''}
            aria-pressed={tab === 'all'}
            onClick={() => setTab('all')}
            type="button"
          >
            Tất cả {orders.length}
          </button>
          <button
            className={tab === 'sign' ? 'active' : ''}
            aria-pressed={tab === 'sign'}
            onClick={() => {
              setTab('sign');
              setPage(1);
            }}
            type="button"
          >
            Chờ đồng ý điều khoản
          </button>
          <button
            className={tab === 'payment' ? 'active' : ''}
            aria-pressed={tab === 'payment'}
            onClick={() => setTab('payment')}
            type="button"
          >
            Chờ thanh toán
          </button>
          <button
            className={tab === 'complete' ? 'active' : ''}
            aria-pressed={tab === 'complete'}
            onClick={() => {
              setTab('complete');
              setPage(1);
            }}
            type="button"
          >
            Đã thanh toán
          </button>
        </nav>

        <Section ariaLabel="Danh sách đơn hàng" className="buyer-orders-section">
          <FilterBar
            ariaLabel="Công cụ đơn hàng"
            actions={
              <Button
                icon={<DownloadOutlined aria-hidden="true" />}
                onClick={() => downloadOrdersCsv(data)}
              >
                Xuất CSV
              </Button>
            }
          >
            <Input
              aria-label="Tìm đơn hàng"
              prefix={<SearchOutlined aria-hidden="true" />}
              allowClear
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Mã đơn hoặc sản phẩm"
              value={query}
            />
            <Select
              aria-label="Lọc trạng thái đơn hàng"
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              options={[
                { label: 'Tất cả trạng thái', value: 'all' },
                ...(
                  [
                    'WAITING_SERVICE_TERMS_ACCEPTANCE',
                    'WAITING_PAYMENT',
                    'PAYMENT_ACCEPTED',
                    'CANCELLED',
                    'EXPIRED',
                  ] as const
                ).map((orderStatus) => ({
                  label: orderStatusLabel({ orderStatus }),
                  value: orderStatus,
                })),
              ]}
              value={status}
            />
          </FilterBar>

          {data.length === 0 ? (
            <EmptyState
              compact
              title={orders.length ? 'Không tìm thấy đơn hàng' : 'Chưa có đơn hàng'}
              description={
                orders.length
                  ? 'Không có đơn hàng phù hợp bộ lọc.'
                  : 'Bạn chưa có đơn hàng nào.'
              }
              action={
                !orders.length ? (
                  <Button type="primary" href="/buyer/products">
                    Khám phá sản phẩm
                  </Button>
                ) : undefined
              }
            />
          ) : isMobile ? (
            <div className="buyer-card-list" role="list" aria-label="Danh sách đơn hàng">
              {pageItems.map((order) => {
                const state = tableStatus(order.orderStatus);
                const license = licensesQuery.data?.find(
                  (item) => item.originOrderId === order.id || item.id === order.targetLicenseId,
                );
                const progress = license ? providerHandoffStatus(license) : null;
                return (
                  <article className="buyer-order-card" key={order.id} role="listitem">
                    <div className="buyer-order-card__top">
                      <CodeValue
                        copyLabel="Nhấn để sao chép mã đơn"
                        value={order.orderNumber}
                      />
                      <StatusChip tone={state.tone}>{state.label}</StatusChip>
                    </div>

                    <div className="buyer-order-card__product">
                      <span className="buyer-cell-title">{order.productNameSnapshot}</span>
                      <span className="buyer-cell-sub">{order.planNameSnapshot}</span>
                      {progress ? (
                        <span className="buyer-cell-sub">{progress.label}</span>
                      ) : null}
                    </div>

                    <div className="buyer-order-card__amount">
                      <span className="buyer-order-card__label">Thành tiền</span>
                      <MoneyValue amount={formatMoney(order.priceVndSnapshot)} strong />
                    </div>

                    <div className="buyer-order-card__actions">
                      {order.orderStatus === 'WAITING_PAYMENT' ? (
                        <>
                          <Button
                            href={`/buyer/orders/${encodeURIComponent(order.id)}/payment`}
                            type="primary"
                          >
                            Thanh toán
                          </Button>
                          <Button
                            onClick={() =>
                              void navigate(`/buyer/orders/${encodeURIComponent(order.id)}`)
                            }
                          >
                            Chi tiết
                          </Button>
                        </>
                      ) : (
                        <Button
                          onClick={() =>
                            void navigate(`/buyer/orders/${encodeURIComponent(order.id)}`)
                          }
                        >
                          Xem chi tiết
                        </Button>
                      )}
                      {['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(
                        order.orderStatus,
                      ) ? (
                        <Button
                          danger
                          disabled={mutations.cancel.isPending}
                          onClick={() => {
                            mutations.cancel.reset();
                            setCancelTarget(order);
                          }}
                        >
                          Hủy đơn
                        </Button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <DataTableFrame ariaLabel="Bảng danh sách đơn hàng">
              <table className="buyer-orders-table">
                <thead>
                  <tr>
                    <th scope="col">Mã đơn</th>
                    <th scope="col">Sản phẩm / gói</th>
                    <th scope="col" className="buyer-orders-col-money">
                      Thành tiền
                    </th>
                    <th scope="col">Trạng thái</th>
                    <th scope="col">Hành động</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((order) => {
                    const state = tableStatus(order.orderStatus);
                    const license = licensesQuery.data?.find(
                      (item) =>
                        item.originOrderId === order.id || item.id === order.targetLicenseId,
                    );
                    const progress = license ? providerHandoffStatus(license) : null;
                    return (
                      <tr key={order.id}>
                        <td className="buyer-orders-col-code">
                          <CodeValue
                            copyLabel="Nhấn để sao chép mã đơn"
                            value={order.orderNumber}
                          />
                        </td>
                        <td>
                          <div className="buyer-cell-stack">
                            <span className="buyer-cell-title">{order.productNameSnapshot}</span>
                            <span className="buyer-cell-sub">{order.planNameSnapshot}</span>
                          </div>
                        </td>
                        <td className="buyer-orders-col-money">
                          <MoneyValue amount={formatMoney(order.priceVndSnapshot)} strong />
                        </td>
                        <td>
                          <div className="buyer-cell-stack">
                            <StatusChip tone={state.tone}>{state.label}</StatusChip>
                            {progress ? (
                              <span className="buyer-cell-sub">{progress.label}</span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <div className="buyer-orders-actions">
                            {order.orderStatus === 'WAITING_PAYMENT' ? (
                              <>
                                <Button
                                  href={`/buyer/orders/${encodeURIComponent(order.id)}/payment`}
                                  type="primary"
                                >
                                  Thanh toán
                                </Button>
                                <Button
                                  onClick={() =>
                                    void navigate(`/buyer/orders/${encodeURIComponent(order.id)}`)
                                  }
                                >
                                  Chi tiết
                                </Button>
                              </>
                            ) : (
                              <Button
                                onClick={() =>
                                  void navigate(`/buyer/orders/${encodeURIComponent(order.id)}`)
                                }
                              >
                                Xem chi tiết
                              </Button>
                            )}
                            {['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(
                              order.orderStatus,
                            ) ? (
                              <Button
                                danger
                                disabled={mutations.cancel.isPending}
                                onClick={() => {
                                  mutations.cancel.reset();
                                  setCancelTarget(order);
                                }}
                              >
                                Hủy đơn
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableFrame>
          )}

          {data.length > 10 ? (
            <div className="buyer-pagination-bar">
              <Pagination
                {...paginationTextControls}
                current={currentPage}
                pageSize={10}
                total={data.length}
                onChange={setPage}
                hideOnSinglePage
                showSizeChanger={false}
                showLessItems
              />
            </div>
          ) : null}
        </Section>
      </main>

      <OrderCancelModal
        order={cancelTarget}
        cancelMutation={mutations.cancel}
        onClose={() => setCancelTarget(undefined)}
      />
    </div>
  );
}

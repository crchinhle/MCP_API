/**
 * Màn hình lịch sử thanh toán của khách hàng (tầng presentation).
 * Hiển thị các giao dịch chuyển khoản và kết quả đối soát từ cổng SePay.
 */
import { ArrowLeftOutlined } from '@ant-design/icons';
import { Alert, Button, Pagination, Table } from 'antd';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { describeApiError } from '../../application/auth/authContext';
import { usePaymentHistory } from '../../application/orders/orderQueries';
import type { PaymentHistoryDto } from '../../infrastructure/api/generated';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  formatMoney,
  KeyValueList,
  LoadingState,
  MoneyValue,
  PageHeader,
  paymentClassificationLabels,
  paymentClassificationTone,
  paymentReviewLabels,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { paginationTextControls } from '../theme';

const mobileQuery = '(max-width: 767px)';

/** Định dạng thời điểm giao dịch SePay sang ngày giờ `vi-VN`, trả về chuỗi fallback nếu timestamp không hợp lệ. */
function formatPaymentTime(value: string) {
  return Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString('vi-VN')
    : 'Chưa xác định';
}

/**
 * Tải và hiển thị danh sách giao dịch thanh toán SePay với phân trang phía client (10 dòng/trang) ở cả dạng bảng và thẻ mobile.
 */
export function BuyerPaymentHistoryScreen() {
  const isMobile = useMediaQuery(mobileQuery);
  const navigate = useNavigate();
  const payments = usePaymentHistory();
  const rows = payments.data ?? [];
  const [page, setPage] = useState(1);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / 10)));
  const pageRows = rows.slice((currentPage - 1) * 10, currentPage * 10);

  if (payments.isLoading) {
    return (
      <div className="buyer-orders-screen">
        <main className="buyer-orders-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Lịch sử thanh toán" />
          <LoadingState variant="table" rows={5} label="Đang tải lịch sử thanh toán" />
        </main>
      </div>
    );
  }

  if (payments.isError) {
    return (
      <div className="buyer-orders-screen">
        <main className="buyer-orders-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Lịch sử thanh toán" />
          <ErrorState
            title="Không thể tải lịch sử thanh toán"
            message={describeApiError(
              payments.error,
              'Lịch sử thanh toán đang tạm thời không khả dụng.',
            )}
            onRetry={() => void payments.refetch()}
          />
        </main>
      </div>
    );
  }

  return (
    <div className="buyer-orders-screen">
      <main className="buyer-orders-main" id="main-content" tabIndex={-1}>
        <PageHeader
          breadcrumb={[
            { label: 'Đơn hàng của tôi', to: '/buyer/orders' },
            { label: 'Lịch sử thanh toán' },
          ]}
          title="Lịch sử thanh toán"
          description="Tra cứu các giao dịch chuyển khoản và trạng thái đối soát từ SePay."
          actions={
            <Button
              icon={<ArrowLeftOutlined aria-hidden="true" />}
              onClick={() => void navigate('/buyer/orders')}
            >
              Quay lại đơn hàng
            </Button>
          }
        />

        <Section ariaLabel="Danh sách giao dịch thanh toán" className="buyer-history-section">
          {rows.length === 0 ? (
            <EmptyState
              compact
              title="Chưa có giao dịch thanh toán"
              description="Chưa có giao dịch thanh toán nào."
              action={
                <Button type="primary" onClick={() => void navigate('/buyer/orders')}>
                  Quay lại đơn hàng
                </Button>
              }
            />
          ) : (
            <>
              {isMobile ? (
                <div
                  className="buyer-card-list"
                  role="list"
                  aria-label="Danh sách giao dịch thanh toán"
                >
                  {pageRows.map((item) => (
                    <article className="buyer-payment-card" key={item.transactionId} role="listitem">
                      <div className="buyer-order-card__top">
                        <div className="buyer-cell-stack">
                          {item.orderNumber ? (
                            <CodeValue
                              value={item.orderNumber}
                              head={6}
                              tail={4}
                              copyLabel="Sao chép mã đơn"
                            />
                          ) : (
                            <span className="buyer-cell-muted">Chưa gắn đơn</span>
                          )}
                          {item.orderType ? (
                            <span className="buyer-cell-sub">
                              {item.orderType === 'RENEWAL' ? 'Gia hạn' : 'Mua mới'}
                            </span>
                          ) : null}
                        </div>
                        <StatusChip tone={paymentClassificationTone(item.classification)}>
                          {paymentClassificationLabels[item.classification] ?? item.classification}
                        </StatusChip>
                      </div>

                      <div className="buyer-order-card__product">
                        <span className="buyer-cell-title">
                          {item.productNameSnapshot ?? 'Chưa xác định'}
                        </span>
                        {item.planNameSnapshot ? (
                          <span className="buyer-cell-sub">{item.planNameSnapshot}</span>
                        ) : null}
                      </div>

                      <KeyValueList
                        compact
                        items={[
                          {
                            key: 'amount',
                            label: 'Số tiền',
                            value: <MoneyValue amount={formatMoney(item.amountVnd)} strong />,
                          },
                          {
                            key: 'time',
                            label: 'Thời điểm giao dịch',
                            value: formatPaymentTime(item.providerOccurredAt),
                          },
                          {
                            key: 'ref',
                            label: 'Mã tham chiếu',
                            value: item.providerTransactionReference ? (
                              <CodeValue
                                value={item.providerTransactionReference}
                                copyLabel="Sao chép mã tham chiếu"
                              />
                            ) : (
                              'Không có'
                            ),
                          },
                          ...(item.reviewStatus
                            ? [
                                {
                                  key: 'review',
                                  label: 'Trạng thái kiểm tra',
                                  value:
                                    paymentReviewLabels[item.reviewStatus] ?? item.reviewStatus,
                                },
                              ]
                            : []),
                        ]}
                      />

                      <div className="buyer-order-card__actions">
                        {item.orderId ? (
                          <Link
                            className="ant-btn ant-btn-default buyer-card-link-btn"
                            to={`/buyer/orders?orderId=${encodeURIComponent(item.orderId)}`}
                          >
                            Xem đơn hàng
                          </Link>
                        ) : (
                          <span className="buyer-cell-muted">Không có</span>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <DataTableFrame
                  ariaLabel="Bảng lịch sử thanh toán"
                  className="buyer-history-table-frame"
                >
                  <Table<PaymentHistoryDto>
                    className="buyer-history-table"
                    rowKey="transactionId"
                    dataSource={pageRows}
                    scroll={{ x: 'max-content' }}
                    pagination={false}
                    columns={[
                      {
                        title: 'Đơn hàng',
                        key: 'order',
                        render: (_, item) => (
                          <div className="buyer-cell-stack">
                            {item.orderNumber ? (
                              <CodeValue
                                value={item.orderNumber}
                                head={6}
                                tail={4}
                                copyLabel="Sao chép mã đơn"
                              />
                            ) : (
                              <span className="buyer-cell-muted">Chưa gắn đơn</span>
                            )}
                            {item.orderType ? (
                              <span className="buyer-cell-sub">
                                {item.orderType === 'RENEWAL' ? 'Gia hạn' : 'Mua mới'}
                              </span>
                            ) : null}
                          </div>
                        ),
                      },
                      {
                        title: 'Sản phẩm / gói',
                        key: 'product',
                        render: (_, item) => (
                          <div className="buyer-cell-stack">
                            <span className="buyer-cell-title">
                              {item.productNameSnapshot ?? 'Chưa xác định'}
                            </span>
                            {item.planNameSnapshot ? (
                              <span className="buyer-cell-sub">{item.planNameSnapshot}</span>
                            ) : null}
                          </div>
                        ),
                      },
                      {
                        title: 'Số tiền',
                        align: 'right',
                        dataIndex: 'amountVnd',
                        render: (value: number) => (
                          <MoneyValue amount={formatMoney(value)} strong />
                        ),
                      },
                      {
                        title: 'Thời điểm giao dịch',
                        dataIndex: 'providerOccurredAt',
                        render: (value: string) => (
                          <span className="buyer-cell-nowrap">{formatPaymentTime(value)}</span>
                        ),
                      },
                      {
                        title: 'Mã tham chiếu',
                        dataIndex: 'providerTransactionReference',
                        render: (value: string | null | undefined) =>
                          value ? (
                            <CodeValue
                              value={value}
                              head={6}
                              tail={4}
                              copyLabel="Sao chép mã tham chiếu"
                            />
                          ) : (
                            <span className="buyer-cell-muted">Không có</span>
                          ),
                      },
                      {
                        title: 'Kết quả',
                        dataIndex: 'classification',
                        render: (value: string, item) => (
                          <div className="buyer-cell-stack">
                            <StatusChip tone={paymentClassificationTone(value)}>
                              {paymentClassificationLabels[value] ?? value}
                            </StatusChip>
                            {item.reviewStatus ? (
                              <span className="buyer-cell-sub">
                                {paymentReviewLabels[item.reviewStatus] ?? item.reviewStatus}
                              </span>
                            ) : null}
                          </div>
                        ),
                      },
                      {
                        title: 'Hành động',
                        key: 'actions',
                        render: (_, item) =>
                          item.orderId ? (
                            <Link
                              className="buyer-table-link"
                              to={`/buyer/orders?orderId=${encodeURIComponent(item.orderId)}`}
                            >
                              Xem đơn hàng
                            </Link>
                          ) : (
                            <span className="buyer-cell-muted">Không có</span>
                          ),
                      },
                    ]}
                  />
                </DataTableFrame>
              )}
              {rows.length > 10 ? (
                <div className="buyer-pagination-bar">
                  <Pagination
                    {...paginationTextControls}
                    current={currentPage}
                    pageSize={10}
                    total={rows.length}
                    onChange={setPage}
                    hideOnSinglePage
                    showSizeChanger={false}
                    showLessItems
                  />
                </div>
              ) : null}
            </>
          )}
          {payments.isFetching && !payments.isLoading ? (
            <div className="buyer-history-updating">
              <Alert type="info" showIcon title="Đang cập nhật lịch sử thanh toán..." />
            </div>
          ) : null}
        </Section>
      </main>
    </div>
  );
}

/**
 * Tầng presentation: khu vực lịch sử giao dịch thanh toán (dùng chung cho người mua và quản trị hệ thống),
 * hỗ trợ lọc theo từ khóa/phân loại/khoảng thời gian, phân trang phía client và xem chi tiết bằng Drawer.
 */
import { Button, DatePicker, Drawer, Input, Pagination, Select, Table } from 'antd';
import { useLayoutEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  paymentNeedsReview,
  useInfinitePaymentReviews,
  usePaymentHistory,
} from '../../application/orders/orderQueries';
import type { PaymentHistoryDto } from '../../infrastructure/api/generated';
import { paginationTextControls } from '../theme';
import { useMediaQuery } from '../hooks/useMediaQuery';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  formatMoney,
  KeyValueList,
  LoadingState,
  MoneyValue,
  paymentClassificationLabels,
  paymentClassificationTone,
  paymentReviewLabels,
  Section,
  StatusChip,
} from './WorkspacePrimitives';

const mobileQuery = '(max-width: 767px)';

/** Định dạng thời gian giao dịch sang định dạng Việt Nam; fallback về `'Chưa xác định'` nếu chuỗi ngày không hợp lệ. */
function formatPaymentTime(value: string) {
  return Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString('vi-VN')
    : 'Chưa xác định';
}

/** Visible labels for the three filter controls (rendered as real `<label>` elements). */
export interface PaymentHistoryFilterLabels {
  readonly search: string;
  readonly type: string;
  readonly range: string;
}

export interface PaymentHistorySectionProps {
  readonly emptyDescription?: string | undefined;
  readonly introCopy?: string | undefined;
  readonly isSystem?: boolean;
  /**
   * Optional visible filter labels. When given, each control is wrapped in
   * `<label className="ops-filter-field"><span>…</span>{control}</label>`;
   * when omitted the filter markup is unchanged.
   */
  readonly filterLabels?: PaymentHistoryFilterLabels | undefined;
}

/**
 * Hiển thị danh sách lịch sử thanh toán dạng bảng (desktop) hoặc thẻ (mobile) và Drawer chi tiết giao dịch.
 * Đồng bộ tham số `classification` và `transactionId` với URL `searchParams`.
 */
export function PaymentHistorySection({
  emptyDescription,
  introCopy,
  isSystem = false,
  filterLabels,
}: PaymentHistorySectionProps) {
  const isMobile = useMediaQuery(mobileQuery);
  const payments = usePaymentHistory();
  const reviews = useInfinitePaymentReviews(isSystem);
  const [query, setQuery] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedClassification = searchParams.get('classification') ?? '';
  // Chỉ chấp nhận giá trị phân loại hợp lệ từ URL ('exceptions' hoặc key đã khai báo), tránh bộ lọc không tồn tại.
  const classification =
    requestedClassification === 'exceptions' ||
    Object.hasOwn(paymentClassificationLabels, requestedClassification)
      ? requestedClassification
      : '';
  const setClassification = (value: string) =>
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set('classification', value);
        else next.delete('classification');
        return next;
      },
      { replace: true },
    );
  const [manualSelected, setManualSelected] = useState<PaymentHistoryDto | null>(null);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [page, setPage] = useState(1);
  const normalized = query.trim().toLocaleLowerCase('vi');
  const requestedTransactionId = searchParams.get('transactionId') ?? '';

  useLayoutEffect(() => {
    if (requestedTransactionId) setManualSelected(null);
  }, [requestedTransactionId]);

  const visiblePayments = useMemo(
    () =>
      (payments.data ?? []).filter(
        (payment) =>
          (!classification ||
            (classification === 'exceptions'
              ? paymentNeedsReview(payment)
              : payment.classification === classification)) &&
          (!range ||
            (new Date(payment.providerOccurredAt).getTime() >= range[0] &&
              new Date(payment.providerOccurredAt).getTime() <= range[1])) &&
          `${payment.orderNumber ?? ''} ${payment.productNameSnapshot ?? ''} ${payment.planNameSnapshot ?? ''} ${payment.providerTransactionReference ?? ''} ${payment.providerEventId} ${payment.transactionId} ${payment.classification} ${payment.reviewStatus ?? ''}`
            .toLocaleLowerCase('vi')
            .includes(normalized),
      ),
    [normalized, payments.data, classification, range],
  );

  const currentPage = Math.min(page, Math.max(1, Math.ceil(visiblePayments.length / 10)));
  const pagePayments = visiblePayments.slice((currentPage - 1) * 10, currentPage * 10);

  // Trong chế độ hệ thống, nếu transactionId thuộc hàng đợi rà soát thì nhường cho PaymentReviewPanel mở Drawer để tránh mở trùng 2 Drawer.
  const ownedByReview = Boolean(
    isSystem &&
      requestedTransactionId &&
      (reviews.isLoading ||
        reviews.data?.pages.some((page) =>
          page.items.some((row) => row.id === requestedTransactionId),
        )),
  );
  const selected = requestedTransactionId
    ? ownedByReview
      ? null
      : ((payments.data ?? []).find((item) => item.transactionId === requestedTransactionId) ?? null)
    : manualSelected;

  if (payments.isLoading && !isSystem) {
    return <LoadingState variant="table" rows={5} label="Đang tải lịch sử thanh toán" />;
  }

  const openDetail = (item: PaymentHistoryDto) => {
    if (requestedTransactionId) {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.set('transactionId', item.transactionId);
          return next;
        },
        { replace: true },
      );
    } else {
      setManualSelected(item);
    }
  };

  const closeDrawer = () => {
    setManualSelected(null);
    if (searchParams.has('transactionId')) {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('transactionId');
          return next;
        },
        { replace: true },
      );
    }
  };

  const searchControl = (
    <Input.Search
      aria-label="Tìm dữ liệu vận hành"
      onChange={(event) => {
        setQuery(event.target.value);
        setPage(1);
      }}
      placeholder="Tìm mã đơn, sản phẩm hoặc giao dịch"
      value={query}
    />
  );
  const typeControl = (
    <Select
      aria-label="Lọc kết quả đối soát"
      value={classification}
      onChange={(value) => {
        setClassification(value);
        setPage(1);
      }}
      options={[
        { value: '', label: 'Tất cả giao dịch' },
        { value: 'exceptions', label: 'Giao dịch cần kiểm tra' },
        ...Object.entries(paymentClassificationLabels).map(([value, label]) => ({
          value,
          label,
        })),
      ]}
    />
  );
  const rangeControl = (
    <DatePicker.RangePicker
      placeholder={['Từ ngày', 'Đến ngày']}
      aria-label="Lọc khoảng thời gian"
      format="DD/MM/YYYY"
      onChange={(values) => {
        setRange(
          values?.[0] && values[1]
            ? [values[0].startOf('day').valueOf(), values[1].endOf('day').valueOf()]
            : null,
        );
        setPage(1);
      }}
    />
  );

  return (
    <>
      <Section className="buyer-history-section">
        {introCopy ? <p className="buyer-history-intro">{introCopy}</p> : null}

        <FilterBar ariaLabel="Bộ lọc giao dịch thanh toán" className="buyer-history-filter-bar">
          {filterLabels ? (
            <>
              <label className="ops-filter-field">
                <span>{filterLabels.search}</span>
                {searchControl}
              </label>
              <label className="ops-filter-field">
                <span>{filterLabels.type}</span>
                {typeControl}
              </label>
              <label className="ops-filter-field">
                <span>{filterLabels.range}</span>
                {rangeControl}
              </label>
            </>
          ) : (
            <>
              {searchControl}
              {typeControl}
              {rangeControl}
            </>
          )}
        </FilterBar>

        {payments.isError ? (
          <ErrorState
            title="Không thể tải lịch sử thanh toán."
            message="Vui lòng thử tải lại danh sách giao dịch."
            onRetry={() => void payments.refetch()}
          />
        ) : null}

        {payments.isLoading && isSystem ? (
          <LoadingState variant="table" rows={4} label="Đang tải lịch sử thanh toán…" />
        ) : null}

        {!payments.isLoading && !payments.isError && visiblePayments.length === 0 ? (
          <EmptyState
            compact
            title="Không có giao dịch"
            description={
              emptyDescription ??
              (isSystem && !query && !classification && !range
                ? 'Chưa có giao dịch thanh toán.'
                : 'Không có giao dịch đối soát phù hợp.')
            }
          />
        ) : null}

        {!payments.isError && visiblePayments.length > 0 ? (
          <>
            {isMobile ? (
              <div className="buyer-card-list" role="list" aria-label="Danh sách giao dịch">
                {pagePayments.map((item) => (
                  <article
                    className="buyer-payment-card"
                    key={item.transactionId}
                    role="listitem"
                  >
                    <div className="buyer-order-card__top">
                      <div className="buyer-cell-stack">
                        {item.orderNumber ? (
                          <CodeValue value={item.orderNumber} copyLabel="Sao chép mã đơn" />
                        ) : (
                          <span className="buyer-cell-muted">Chưa gắn đơn</span>
                        )}
                        {item.orderType ? (
                          <span className="buyer-cell-sub">
                            {item.orderType === 'RENEWAL'
                              ? 'Gia hạn'
                              : item.orderType === 'NEW_PURCHASE'
                                ? 'Mua mới'
                                : ''}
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
                          label: 'Thời gian',
                          value: formatPaymentTime(item.providerOccurredAt),
                        },
                      ]}
                    />

                    <div className="buyer-order-card__actions">
                      <Button onClick={() => openDetail(item)}>Xem</Button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <DataTableFrame
                ariaLabel="Bảng lịch sử giao dịch"
                className="buyer-history-table-frame"
              >
                <Table<PaymentHistoryDto>
                  className="buyer-history-table"
                  rowKey="transactionId"
                  dataSource={pagePayments}
                  scroll={{ x: 'max-content' }}
                  pagination={false}
                  columns={[
                    {
                      title: 'Đơn hàng',
                      key: 'order',
                      render: (_, item) => (
                        <div className="buyer-cell-stack">
                          {item.orderNumber ? (
                            <CodeValue value={item.orderNumber} copyLabel="Sao chép mã đơn" />
                          ) : (
                            <span className="buyer-cell-muted">Chưa gắn đơn</span>
                          )}
                          {item.orderType ? (
                            <span className="buyer-cell-sub">
                              {item.orderType === 'RENEWAL'
                                ? 'Gia hạn'
                                : item.orderType === 'NEW_PURCHASE'
                                  ? 'Mua mới'
                                  : ''}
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
                      render: (value: number) => <MoneyValue amount={formatMoney(value)} strong />,
                    },
                    {
                      title: 'Thời gian',
                      dataIndex: 'providerOccurredAt',
                      render: (value: string) => (
                        <span className="buyer-cell-nowrap">{formatPaymentTime(value)}</span>
                      ),
                    },
                    {
                      title: 'Đối soát',
                      dataIndex: 'classification',
                      render: (value: string) => (
                        <StatusChip tone={paymentClassificationTone(value)}>
                          {paymentClassificationLabels[value] ?? value}
                        </StatusChip>
                      ),
                    },
                    {
                      title: 'Chi tiết',
                      key: 'detail',
                      render: (_, item) => <Button onClick={() => openDetail(item)}>Xem</Button>,
                    },
                  ]}
                />
              </DataTableFrame>
            )}
            {visiblePayments.length > 10 ? (
              <div className="buyer-pagination-bar">
                <Pagination
                  {...paginationTextControls}
                  current={currentPage}
                  pageSize={10}
                  total={visiblePayments.length}
                  onChange={setPage}
                  hideOnSinglePage
                  showSizeChanger={false}
                  showLessItems
                />
              </div>
            ) : null}
          </>
        ) : null}
      </Section>

      <Drawer
        title="Chi tiết giao dịch"
        size={560}
        className="provider-payment-drawer buyer-payment-drawer"
        open={Boolean(selected)}
        onClose={closeDrawer}
      >
        {selected ? (
          <div className="buyer-order-drawer__content">
            <section className="buyer-drawer-card">
              <h2 className="buyer-drawer-card__title">Đơn hàng</h2>
              <KeyValueList
                compact
                items={[
                  {
                    key: 'order',
                    label: 'Mã đơn',
                    value: selected.orderNumber ? (
                      <CodeValue value={selected.orderNumber} copyLabel="Sao chép mã đơn" />
                    ) : (
                      'Chưa gắn đơn'
                    ),
                  },
                  {
                    key: 'product',
                    label: 'Sản phẩm',
                    value: selected.productNameSnapshot ?? 'Chưa xác định',
                  },
                  {
                    key: 'plan',
                    label: 'Gói',
                    value: selected.planNameSnapshot ?? 'Chưa xác định',
                  },
                ]}
              />
            </section>

            <section className="buyer-drawer-card">
              <h2 className="buyer-drawer-card__title">Thanh toán</h2>
              <KeyValueList
                compact
                items={[
                  {
                    key: 'amount',
                    label: 'Số tiền',
                    value: <MoneyValue amount={formatMoney(selected.amountVnd)} strong />,
                  },
                  {
                    key: 'ref',
                    label: 'Mã giao dịch',
                    value: selected.providerTransactionReference ? (
                      <CodeValue
                        value={selected.providerTransactionReference}
                        copyLabel="Sao chép mã giao dịch"
                      />
                    ) : (
                      'Không có'
                    ),
                  },
                  {
                    key: 'event',
                    label: 'Mã sự kiện',
                    value: (
                      <CodeValue value={selected.providerEventId} copyLabel="Sao chép mã sự kiện" />
                    ),
                  },
                  {
                    key: 'occurred',
                    label: 'Thời gian SePay',
                    value: formatPaymentTime(selected.providerOccurredAt),
                  },
                  {
                    key: 'received',
                    label: 'Thời gian tiếp nhận',
                    value: formatPaymentTime(selected.receivedAt),
                  },
                ]}
              />
            </section>

            <section className="buyer-drawer-card">
              <h2 className="buyer-drawer-card__title">Kết quả đối soát</h2>
              <div className="buyer-drawer-reconciliation">
                <StatusChip tone={paymentClassificationTone(selected.classification)}>
                  {paymentClassificationLabels[selected.classification] ?? selected.classification}
                </StatusChip>
                {selected.reviewStatus ? (
                  <p className="buyer-drawer-card__note">
                    Trạng thái kiểm tra:{' '}
                    {paymentReviewLabels[selected.reviewStatus] ?? selected.reviewStatus}
                  </p>
                ) : null}
              </div>
            </section>
          </div>
        ) : null}
      </Drawer>
    </>
  );
}

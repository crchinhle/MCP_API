/**
 * Màn hình thống kê toàn hệ thống dành cho quản trị viên (tầng presentation).
 * Hiển thị KPI tổng hợp, biểu đồ/bảng theo ngày và bảng xếp hạng nhà cung cấp/sản phẩm dẫn đầu.
 */
import {
  BarChartOutlined,
  DollarOutlined,
  KeyOutlined,
  ShopOutlined,
  ShoppingCartOutlined,
  TableOutlined,
  TagOutlined,
  TeamOutlined,
  UserAddOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { Button } from 'antd';
import { useMemo, useState } from 'react';

import { ApiRequestError, describeApiError } from '../../application/auth/authContext';
import {
  rangeForPreset,
  useAdminStatistics,
  type DateRangeValue,
  type StatisticsPreset,
} from '../../application/statistics/statisticsQueries';
import {
  DailyBarChart,
  DailyStatisticsTable,
  formatCountVi,
  RevenueLineChart,
} from '../components/StatisticsCharts';
import { StatisticsDateFilter } from '../components/StatisticsDateFilter';
import { HorizontalRankingSection } from '../components/StatisticsRankings';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Section,
  StatCard,
} from '../components/WorkspacePrimitives';
import { formatVnd } from '../formatters';

/**
 * Kiểm tra lỗi API có phải lỗi khoảng ngày không hợp lệ (INVALID_RANGE / HTTP 400) hay không.
 */
function isInvalidRangeError(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.code === 'INVALID_RANGE' || error.status === 400)
  );
}

/**
 * Màn hình thống kê toàn nền tảng theo kỳ.
 * Cho phép lọc khoảng ngày, hiển thị lỗi khoảng ngày ngay cạnh bộ lọc và chuyển đổi giữa chế độ biểu đồ/bảng.
 */
export function SystemStatisticsScreen() {
  const [preset, setPreset] = useState<StatisticsPreset>('30d');
  const [range, setRange] = useState<DateRangeValue>(() => rangeForPreset('30d'));
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');

  const query = useAdminStatistics(range.from, range.to);
  const data = query.data;
  const invalidRangeError =
    query.isError && isInvalidRangeError(query.error)
      ? describeApiError(
          query.error,
          'Khoảng ngày không hợp lệ. Vui lòng chọn tối đa 366 ngày.',
        )
      : null;
  const fatalError = query.isError && !invalidRangeError;

  const orderBars = useMemo(
    () =>
      (data?.daily ?? []).map((item) => ({
        date: item.date,
        value: item.paidOrders,
        secondaryLabel: 'Doanh thu',
        secondaryValue: formatVnd(item.revenueVnd),
      })),
    [data?.daily],
  );

  const customerBars = useMemo(
    () =>
      (data?.daily ?? []).map((item) => ({
        date: item.date,
        value: item.newCustomers,
      })),
    [data?.daily],
  );

  const providerRankings = useMemo(
    () =>
      (data?.topProviders ?? []).map((item) => ({
        id: item.providerUserId,
        name: item.providerName,
        revenueVnd: item.revenueVnd,
        paidOrders: item.paidOrders,
      })),
    [data?.topProviders],
  );

  const productRankings = useMemo(
    () =>
      (data?.topProducts ?? []).map((item) => ({
        id: item.productId,
        name: item.productName,
        revenueVnd: item.revenueVnd,
        paidOrders: item.paidOrders,
      })),
    [data?.topProducts],
  );

  const summary = data?.summary;
  const isInitialLoading = query.isPending && !data;
  const isEmptyPeriod = Boolean(data && data.summary.paidOrders === 0);

  return (
    <main
      className={`system-screen ops-screen statistics-screen${query.isPlaceholderData ? ' is-refreshing' : ''}`}
      id="main-content"
      tabIndex={-1}
    >
      <PageHeader
        title="Thống kê"
        description="Tổng hợp doanh thu, đơn hàng, khách hàng mới và tăng trưởng nhà cung cấp toàn hệ thống."
      />

      <StatisticsDateFilter
        preset={preset}
        range={range}
        isFetching={query.isFetching && Boolean(data)}
        serverError={invalidRangeError}
        onChange={(nextPreset, nextRange) => {
          setPreset(nextPreset);
          setRange(nextRange);
        }}
      />

      {fatalError ? (
        <ErrorState
          title="Không thể tải dữ liệu thống kê"
          message={describeApiError(
            query.error,
            'Vui lòng thử lại sau để tải số liệu thống kê toàn hệ thống.',
          )}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          <section aria-label="Chỉ số tổng quan hệ thống" className="stat-grid statistics-kpi-grid">
            <StatCard
              icon={<DollarOutlined />}
              label="Doanh thu"
              loading={isInitialLoading}
              tone="primary"
              value={summary ? formatVnd(summary.revenueVnd) : '0 ₫'}
            />
            <StatCard
              icon={<ShoppingCartOutlined />}
              label="Đơn đã thanh toán"
              loading={isInitialLoading}
              tone="success"
              value={summary ? formatCountVi(summary.paidOrders) : '0'}
            />
            <StatCard
              icon={<WalletOutlined />}
              label="Giá trị đơn trung bình"
              loading={isInitialLoading}
              tone="info"
              value={summary ? formatVnd(summary.averageOrderVnd) : '0 ₫'}
            />
            <StatCard
              icon={<TeamOutlined />}
              label="Khách hàng mới"
              loading={isInitialLoading}
              tone="neutral"
              value={summary ? formatCountVi(summary.newCustomers) : '0'}
            />
            <StatCard
              icon={<KeyOutlined />}
              label="Bản quyền đang hoạt động"
              loading={isInitialLoading}
              tone="primary"
              value={summary ? formatCountVi(summary.activeLicenses) : '0'}
            />
            <StatCard
              icon={<TagOutlined />}
              label="Tổng giảm giá"
              loading={isInitialLoading}
              tone="commerce"
              value={summary ? formatVnd(summary.discountTotalVnd) : '0 ₫'}
            />
            <StatCard
              icon={<UserAddOutlined />}
              label="Nhà cung cấp mới"
              loading={isInitialLoading}
              tone="info"
              value={summary ? formatCountVi(summary.newProviders) : '0'}
            />
            <StatCard
              icon={<ShopOutlined />}
              label="Nhà cung cấp có doanh thu"
              loading={isInitialLoading}
              tone="success"
              value={summary ? formatCountVi(summary.activeProviders) : '0'}
            />
          </section>

          {isInitialLoading ? (
            <LoadingState variant="detail" label="Đang tải biểu đồ thống kê hệ thống" />
          ) : isEmptyPeriod ? (
            <Section ariaLabel="Trạng thái trống kỳ thống kê">
              <EmptyState
                icon={<BarChartOutlined />}
                title="Chưa có đơn hàng thanh toán trong kỳ này"
                description="Thử chọn khoảng thời gian khác để xem biểu đồ doanh thu và bảng xếp hạng."
              />
            </Section>
          ) : data ? (
            <>
              <Section
                title="Diễn biến theo ngày"
                ariaLabel="Biểu đồ diễn biến theo ngày"
                actions={
                  <Button
                    icon={
                      viewMode === 'chart' ? (
                        <TableOutlined aria-hidden="true" />
                      ) : (
                        <BarChartOutlined aria-hidden="true" />
                      )
                    }
                    onClick={() =>
                      setViewMode((current) => (current === 'chart' ? 'table' : 'chart'))
                    }
                  >
                    {viewMode === 'chart' ? 'Xem dạng bảng' : 'Xem biểu đồ'}
                  </Button>
                }
              >
                {viewMode === 'chart' ? (
                  <div className="statistics-charts-stack">
                    <RevenueLineChart data={data.daily} title="Doanh thu theo ngày" />
                    <DailyBarChart
                      data={orderBars}
                      metricLabel="Đơn đã thanh toán"
                      title="Đơn đã thanh toán theo ngày"
                      unitLabel="đơn"
                    />
                    <DailyBarChart
                      data={customerBars}
                      metricLabel="Khách hàng mới"
                      title="Khách hàng mới theo ngày"
                      unitLabel="khách hàng"
                    />
                  </div>
                ) : (
                  <DailyStatisticsTable data={data.daily} includeNewCustomers />
                )}
              </Section>

              <div className="statistics-rankings-grid">
                <HorizontalRankingSection
                  items={providerRankings}
                  title="Nhà cung cấp dẫn đầu"
                />
                <HorizontalRankingSection
                  items={productRankings}
                  title="Sản phẩm bán chạy"
                />
              </div>
            </>
          ) : null}
        </>
      )}
    </main>
  );
}

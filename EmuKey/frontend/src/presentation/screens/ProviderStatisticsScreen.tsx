/**
 * Màn hình thống kê kinh doanh dành cho nhà cung cấp (tầng presentation).
 * Hiển thị KPI tổng quan, biểu đồ/bảng theo ngày, xếp hạng sản phẩm/gói bán chạy và hiệu quả khuyến mãi.
 */
import {
  BarChartOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  DollarOutlined,
  KeyOutlined,
  ShoppingCartOutlined,
  TableOutlined,
  TagOutlined,
  TeamOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { Button } from 'antd';
import { useMemo, useState } from 'react';

import { ApiRequestError, describeApiError } from '../../application/auth/authContext';
import {
  rangeForPreset,
  useProviderStatistics,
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
import {
  HorizontalRankingSection,
  PromotionEffectivenessSection,
} from '../components/StatisticsRankings';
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
 * Màn hình thống kê theo kỳ của nhà cung cấp.
 * Cho phép lọc khoảng ngày, tách riêng lỗi khoảng ngày (hiển thị cạnh bộ lọc) với lỗi hệ thống và chuyển đổi giữa biểu đồ/bảng.
 */
export function ProviderStatisticsScreen() {
  const [preset, setPreset] = useState<StatisticsPreset>('30d');
  const [range, setRange] = useState<DateRangeValue>(() => rangeForPreset('30d'));
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');

  const query = useProviderStatistics(range.from, range.to);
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

  const planRankings = useMemo(
    () =>
      (data?.topPlans ?? []).map((item) => ({
        id: item.planId,
        name: item.planName,
        revenueVnd: item.revenueVnd,
        paidOrders: item.paidOrders,
      })),
    [data?.topPlans],
  );

  const summary = data?.summary;
  const isInitialLoading = query.isPending && !data;
  const isEmptyPeriod = Boolean(data && data.summary.paidOrders === 0);

  return (
    <main
      className={`provider-workspace statistics-screen${query.isPlaceholderData ? ' is-refreshing' : ''}`}
      id="main-content"
      tabIndex={-1}
    >
      <PageHeader
        title="Thống kê"
        description="Theo dõi doanh thu, đơn hàng, khách hàng mới và hiệu quả khuyến mãi theo kỳ."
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
            'Vui lòng thử lại sau để tải số liệu thống kê của nhà cung cấp.',
          )}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          <section aria-label="Chỉ số tổng quan" className="stat-grid statistics-kpi-grid">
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
              icon={<ClockCircleOutlined />}
              label="Đơn đang chờ"
              loading={isInitialLoading}
              tone="warning"
              value={summary ? formatCountVi(summary.pendingOrders) : '0'}
            />
            <StatCard
              icon={<CloseCircleOutlined />}
              label="Đơn đã hủy"
              loading={isInitialLoading}
              tone="error"
              value={summary ? formatCountVi(summary.cancelledOrders) : '0'}
            />
          </section>

          {isInitialLoading ? (
            <LoadingState variant="detail" label="Đang tải biểu đồ thống kê" />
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
                  </div>
                ) : (
                  <DailyStatisticsTable data={data.daily} />
                )}
              </Section>

              <div className="statistics-rankings-grid">
                <HorizontalRankingSection
                  items={productRankings}
                  title="Sản phẩm bán chạy"
                />
                <HorizontalRankingSection
                  items={planRankings}
                  title="Gói bán chạy"
                />
              </div>

              <PromotionEffectivenessSection promotions={data.promotions} />
            </>
          ) : null}
        </>
      )}
    </main>
  );
}

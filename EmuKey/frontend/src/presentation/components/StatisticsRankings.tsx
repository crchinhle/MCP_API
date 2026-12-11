/**
 * Các khối xếp hạng thống kê (top doanh thu dạng thanh ngang và bảng hiệu quả mã khuyến mãi)
 * dùng trong tầng presentation.
 */
import { Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';

import type { PromotionStatistics } from '../../application/statistics/statisticsQueries';
import { formatVnd } from '../formatters';
import { formatCountVi } from './StatisticsCharts';
import { CodeValue, DataTableFrame, EmptyState, MoneyValue, Section } from './WorkspacePrimitives';

export interface RankingItem {
  readonly id: string;
  readonly name: string;
  readonly revenueVnd: number;
  readonly paidOrders: number;
}

/**
 * Hiển thị tối đa 5 mục dẫn đầu theo doanh thu cùng thanh tiến độ tương đối so với mục cao nhất.
 */
export function HorizontalRankingSection({
  title,
  items,
  emptyMessage = 'Chưa có dữ liệu trong kỳ này.',
}: {
  readonly title: string;
  readonly items: readonly RankingItem[];
  readonly emptyMessage?: string;
}) {
  const topFive = items.slice(0, 5);
  const maxRevenue = topFive.reduce((acc, item) => Math.max(acc, item.revenueVnd), 0);

  return (
    <Section title={title} ariaLabel={title}>
      {topFive.length === 0 ? (
        <EmptyState compact title="Chưa có dữ liệu" description={emptyMessage} />
      ) : (
        <ol className="statistics-ranking-list">
          {topFive.map((item) => {
            // Giữ độ rộng tối thiểu 4% để mục có doanh thu nhỏ vẫn hiển thị rõ thanh tỷ lệ.
            const widthPercent =
              maxRevenue > 0 ? Math.max(4, Math.round((item.revenueVnd / maxRevenue) * 100)) : 0;
            return (
              <li key={item.id} className="statistics-ranking-item">
                <div className="statistics-ranking-head">
                  <span className="statistics-ranking-name">{item.name}</span>
                  <span className="statistics-ranking-meta">
                    <span className="statistics-ranking-value">{formatVnd(item.revenueVnd)}</span>
                    <span className="statistics-ranking-orders">
                      {formatCountVi(item.paidOrders)} đơn
                    </span>
                  </span>
                </div>
                <div className="statistics-ranking-track" aria-hidden="true">
                  <div
                    className="statistics-ranking-fill"
                    style={{ width: `${widthPercent}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}

/** Bảng thống kê số lượt dùng và tổng giá trị giảm giá của từng mã khuyến mãi trong kỳ. */
export function PromotionEffectivenessSection({
  promotions,
}: {
  readonly promotions: readonly PromotionStatistics[];
}) {
  const columns: ColumnsType<PromotionStatistics> = [
    {
      title: 'Mã khuyến mãi',
      dataIndex: 'code',
      key: 'code',
      render: (code: string) => (
        <CodeValue value={code} truncate={false} copyLabel="Sao chép mã khuyến mãi" />
      ),
    },
    {
      title: 'Lượt dùng',
      dataIndex: 'usedCount',
      key: 'usedCount',
      align: 'right',
      render: (usedCount: number) => formatCountVi(usedCount),
    },
    {
      title: 'Tổng giảm giá',
      dataIndex: 'discountTotalVnd',
      key: 'discountTotalVnd',
      align: 'right',
      render: (amount: number) => <MoneyValue amount={amount} />,
    },
  ];

  return (
    <Section title="Hiệu quả khuyến mãi" ariaLabel="Bảng hiệu quả khuyến mãi">
      {promotions.length === 0 ? (
        <EmptyState
          compact
          title="Chưa có mã khuyến mãi được sử dụng"
          description="Các mã khuyến mãi có đơn hàng thanh toán trong kỳ sẽ hiển thị tại đây."
        />
      ) : (
        <DataTableFrame ariaLabel="Bảng hiệu quả khuyến mãi">
          <Table<PromotionStatistics>
            rowKey="promotionId"
            columns={columns}
            dataSource={[...promotions]}
            pagination={false}
          />
        </DataTableFrame>
      )}
    </Section>
  );
}

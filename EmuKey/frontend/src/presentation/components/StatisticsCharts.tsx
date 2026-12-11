/**
 * Bộ biểu đồ SVG tự vẽ (đường doanh thu, cột chỉ số theo ngày) và bảng số liệu thống kê trong tầng presentation.
 * Kèm các tiện ích định dạng số kiểu Việt Nam và tính toán thang chia trục responsive.
 */
import { Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import {
  formatIsoDateFull,
  formatIsoDateShort,
  type AdminDailyStatistics,
  type DailyStatistics,
} from '../../application/statistics/statisticsQueries';
import { formatVnd } from '../formatters';
import { DataTableFrame, MoneyValue } from './WorkspacePrimitives';

const viNumber = new Intl.NumberFormat('vi-VN');

/** Định dạng số nguyên theo chuẩn ngăn cách hàng nghìn tiếng Việt. */
export function formatCountVi(value: number): string {
  return viNumber.format(value);
}

/** Rút gọn số tiền VND thành dạng `k`, `tr`, `tỷ` để hiển thị gọn trên trục Y biểu đồ. */
export function formatCompactVnd(value: number): string {
  if (value === 0) return '0';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const formatDecimal = (scaled: number) => {
    const rounded = Math.round(scaled * 10) / 10;
    return Number.isInteger(rounded)
      ? String(rounded)
      : rounded.toFixed(1).replace('.', ',');
  };
  if (abs >= 1_000_000_000) return `${sign}${formatDecimal(abs / 1_000_000_000)} tỷ`;
  if (abs >= 1_000_000) return `${sign}${formatDecimal(abs / 1_000_000)} tr`;
  if (abs >= 1_000) return `${sign}${formatDecimal(abs / 1_000)}k`;
  return `${sign}${viNumber.format(abs)}`;
}

/** Rút gọn số đếm lớn từ 10.000 trở lên thành hậu tố `k` cho trục biểu đồ. */
export function formatCompactCount(value: number): string {
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 10_000) {
    const rounded = Math.round((abs / 1_000) * 10) / 10;
    const text = Number.isInteger(rounded)
      ? String(rounded)
      : rounded.toFixed(1).replace('.', ',');
    return `${value < 0 ? '-' : ''}${text}k`;
  }
  return viNumber.format(value);
}

interface YScale {
  readonly max: number;
  readonly ticks: readonly number[];
}

/**
 * Tính giá trị trần và các mốc chia tròn đẹp (bước 1/2/5/10 theo bậc 10) cho trục Y biểu đồ.
 */
function buildYScale(maxRaw: number, tickCount = 4, integerOnly = false): YScale {
  if (maxRaw <= 0) {
    const top = integerOnly ? 4 : 4;
    const step = top / tickCount;
    return {
      max: top,
      ticks: Array.from({ length: tickCount + 1 }, (_, i) => Math.round(step * i)),
    };
  }
  const roughStep = maxRaw / tickCount;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const residual = roughStep / magnitude;
  const niceResidual =
    residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  let step = niceResidual * magnitude;
  if (integerOnly && step < 1) {
    step = 1;
  }
  const max = Math.ceil(maxRaw / step) * step;
  const count = Math.max(1, Math.round(max / step));
  const ticks: number[] = [];
  for (let i = 0; i <= count; i += 1) {
    ticks.push(step * i);
  }
  return { max, ticks };
}

/**
 * Chọn các chỉ số ngày hiển thị trên trục X sao cho khoảng cách tối thiểu giữa các nhãn là 58px,
 * tránh chồng chữ và luôn ưu tiên giữ lại mốc ngày cuối cùng.
 */
function computeXTickIndices(length: number, plotWidth: number): number[] {
  if (length <= 0) return [];
  if (length === 1) return [0];
  const minLabelSpacing = 58;
  const maxLabels = Math.max(2, Math.floor(plotWidth / minLabelSpacing));
  if (length <= maxLabels) {
    return Array.from({ length }, (_, index) => index);
  }
  const step = Math.ceil((length - 1) / (maxLabels - 1));
  const indices: number[] = [];
  for (let i = 0; i < length; i += step) {
    indices.push(i);
  }
  const lastIndex = length - 1;
  const previous = indices.at(-1);
  if (previous !== undefined && previous !== lastIndex) {
    if (lastIndex - previous < Math.max(1, Math.floor(step / 2))) {
      indices[indices.length - 1] = lastIndex;
    } else {
      indices.push(lastIndex);
    }
  }
  return indices;
}

/** Theo dõi chiều rộng thực tế của container biểu đồ qua `ResizeObserver` để tính lại tọa độ SVG. */
function useContainerWidth(defaultWidth = 640): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      if (next > 0) {
        setWidth((current) => (current === next ? current : next));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

/** Tạo đường dẫn SVG cho cột biểu đồ có hai góc trên bo tròn. */
function roundedTopBarPath(x: number, y: number, width: number, height: number, radius: number): string {
  if (height <= 0 || width <= 0) return '';
  const r = Math.min(radius, width / 2, height);
  const right = x + width;
  const bottom = y + height;
  return [
    `M ${x} ${bottom}`,
    `L ${x} ${y + r}`,
    `Q ${x} ${y} ${x + r} ${y}`,
    `L ${right - r} ${y}`,
    `Q ${right} ${y} ${right} ${y + r}`,
    `L ${right} ${bottom}`,
    'Z',
  ].join(' ');
}

export interface RevenueLineChartProps {
  readonly data: readonly DailyStatistics[];
  readonly title?: string;
}

/** Biểu đồ đường doanh thu theo ngày có vùng tô gradient và tooltip tương tác theo vị trí trỏ chuột. */
export function RevenueLineChart({
  data,
  title = 'Doanh thu theo ngày',
}: RevenueLineChartProps) {
  const [containerRef, containerWidth] = useContainerWidth(640);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const gradientId = useId();

  const height = 240;
  const margin = { top: 16, right: 16, bottom: 32, left: 60 };
  const svgWidth = Math.max(280, containerWidth);
  const plotWidth = Math.max(120, svgWidth - margin.left - margin.right);
  const plotHeight = height - margin.top - margin.bottom;

  const { scale, points, xTicks, totalRevenue } = useMemo(() => {
    const maxVal = data.reduce((acc, item) => Math.max(acc, item.revenueVnd), 0);
    const total = data.reduce((acc, item) => acc + item.revenueVnd, 0);
    const yScale = buildYScale(maxVal, 4, false);
    const count = data.length;
    const mapped = data.map((item, index) => {
      const x =
        count <= 1
          ? margin.left + plotWidth / 2
          : margin.left + (index / (count - 1)) * plotWidth;
      const y =
        margin.top +
        plotHeight -
        (yScale.max > 0 ? (item.revenueVnd / yScale.max) * plotHeight : 0);
      return { item, index, x, y };
    });
    return {
      scale: yScale,
      points: mapped,
      xTicks: computeXTickIndices(count, plotWidth),
      totalRevenue: total,
    };
  }, [data, margin.left, margin.top, plotHeight, plotWidth]);

  const linePath = useMemo(() => {
    if (points.length === 0) return '';
    return points
      .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
      .join(' ');
  }, [points]);

  const areaPath = useMemo(() => {
    if (points.length < 2) return '';
    const first = points[0];
    const last = points.at(-1);
    if (!first || !last) return '';
    const baseline = margin.top + plotHeight;
    return `${linePath} L ${last.x.toFixed(1)} ${baseline.toFixed(1)} L ${first.x.toFixed(1)} ${baseline.toFixed(1)} Z`;
  }, [linePath, margin.top, plotHeight, points]);

  const activePoint = hoveredIndex !== null ? (points[hoveredIndex] ?? null) : null;
  const firstDate = data[0]?.date;
  const lastDate = data.at(-1)?.date;
  const ariaLabel =
    firstDate && lastDate
      ? `${title} từ ${formatIsoDateFull(firstDate)} đến ${formatIsoDateFull(lastDate)}, tổng ${formatVnd(totalRevenue)}`
      : title;

  const bandStep = points.length > 1 ? plotWidth / (points.length - 1) : plotWidth;
  const hitWidth = Math.max(16, bandStep);

  return (
    <div className="statistics-chart-card">
      <h3 className="statistics-chart-title">{title}</h3>
      <div
        ref={containerRef}
        className="statistics-chart-stage"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        <svg
          aria-label={ariaLabel}
          className="statistics-svg"
          height={height}
          role="img"
          viewBox={`0 0 ${svgWidth} ${height}`}
          width={svgWidth}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.16" />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {scale.ticks.map((tick) => {
            const y = margin.top + plotHeight - (scale.max > 0 ? (tick / scale.max) * plotHeight : 0);
            return (
              <g key={tick}>
                <line
                  className="statistics-grid-line"
                  x1={margin.left}
                  x2={svgWidth - margin.right}
                  y1={y}
                  y2={y}
                />
                <text
                  className="statistics-axis-label"
                  dominantBaseline="middle"
                  textAnchor="end"
                  x={margin.left - 8}
                  y={y}
                >
                  {formatCompactVnd(tick)}
                </text>
              </g>
            );
          })}

          {areaPath ? <path d={areaPath} fill={`url(#${gradientId})`} /> : null}
          {linePath ? (
            <path
              className="statistics-line-path"
              d={linePath}
              fill="none"
              stroke="var(--primary)"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
            />
          ) : null}

          {activePoint ? (
            <g className="statistics-crosshair" pointerEvents="none">
              <line
                stroke="var(--border-hover)"
                strokeDasharray="3 3"
                strokeWidth={1}
                x1={activePoint.x}
                x2={activePoint.x}
                y1={margin.top}
                y2={margin.top + plotHeight}
              />
              <circle
                cx={activePoint.x}
                cy={activePoint.y}
                fill="var(--primary)"
                r={5}
                stroke="var(--surface)"
                strokeWidth={2}
              />
            </g>
          ) : null}

          {xTicks.map((index) => {
            const point = points[index];
            if (!point) return null;
            return (
              <text
                key={point.item.date}
                className="statistics-axis-label"
                textAnchor="middle"
                x={point.x}
                y={height - 10}
              >
                {formatIsoDateShort(point.item.date)}
              </text>
            );
          })}

          {points.map((point) => {
            const rectX = Math.max(margin.left, point.x - hitWidth / 2);
            const rectRight = Math.min(svgWidth - margin.right, point.x + hitWidth / 2);
            const rectWidth = Math.max(4, rectRight - rectX);
            return (
              <rect
                key={point.item.date}
                fill="transparent"
                height={plotHeight}
                onMouseEnter={() => setHoveredIndex(point.index)}
                width={rectWidth}
                x={rectX}
                y={margin.top}
              />
            );
          })}
        </svg>

        {activePoint ? (
          <div
            className="statistics-tooltip"
            role="status"
            style={{
              left: `${Math.min(Math.max(activePoint.x, 84), svgWidth - 110)}px`,
              top: `${Math.max(8, activePoint.y - 74)}px`,
            }}
          >
            <div className="statistics-tooltip-date">
              {formatIsoDateFull(activePoint.item.date)}
            </div>
            <div className="statistics-tooltip-row">
              <span>Doanh thu</span>
              <strong>{formatVnd(activePoint.item.revenueVnd)}</strong>
            </div>
            <div className="statistics-tooltip-row">
              <span>Đơn đã thanh toán</span>
              <strong>{formatCountVi(activePoint.item.paidOrders)} đơn</strong>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface DailyBarDatum {
  readonly date: string;
  readonly value: number;
  readonly secondaryLabel?: string;
  readonly secondaryValue?: string;
}

export interface DailyBarChartProps {
  readonly data: readonly DailyBarDatum[];
  readonly title: string;
  readonly metricLabel: string;
  readonly unitLabel: string;
}

/** Biểu đồ cột theo ngày cho các chỉ số đếm (đơn hàng, khách hàng mới...) kèm tooltip chi tiết. */
export function DailyBarChart({
  data,
  title,
  metricLabel,
  unitLabel,
}: DailyBarChartProps) {
  const [containerRef, containerWidth] = useContainerWidth(640);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const height = 220;
  const margin = { top: 16, right: 16, bottom: 32, left: 48 };
  const svgWidth = Math.max(280, containerWidth);
  const plotWidth = Math.max(120, svgWidth - margin.left - margin.right);
  const plotHeight = height - margin.top - margin.bottom;

  const { scale, bars, xTicks, totalValue, slotWidth } = useMemo(() => {
    const maxVal = data.reduce((acc, item) => Math.max(acc, item.value), 0);
    const total = data.reduce((acc, item) => acc + item.value, 0);
    const yScale = buildYScale(maxVal, 4, true);
    const count = data.length;
    const slot = count > 0 ? plotWidth / count : plotWidth;
    const gap = count > 1 ? Math.min(2, slot * 0.25) : 0;
    const barW = Math.max(1, Math.min(36, slot - gap));

    const mapped = data.map((item, index) => {
      const slotX = margin.left + index * slot;
      const barX = slotX + (slot - barW) / 2;
      const barHeight =
        yScale.max > 0 ? (item.value / yScale.max) * plotHeight : 0;
      const barY = margin.top + plotHeight - barHeight;
      return {
        item,
        index,
        slotX,
        barX,
        barY,
        barWidth: barW,
        barHeight,
        centerX: slotX + slot / 2,
      };
    });

    return {
      scale: yScale,
      bars: mapped,
      xTicks: computeXTickIndices(count, plotWidth),
      totalValue: total,
      slotWidth: slot,
    };
  }, [data, margin.left, margin.top, plotHeight, plotWidth]);

  const activeBar = hoveredIndex !== null ? (bars[hoveredIndex] ?? null) : null;
  const firstDate = data[0]?.date;
  const lastDate = data.at(-1)?.date;
  const ariaLabel =
    firstDate && lastDate
      ? `${title} từ ${formatIsoDateFull(firstDate)} đến ${formatIsoDateFull(lastDate)}, tổng ${formatCountVi(totalValue)} ${unitLabel}`
      : title;

  return (
    <div className="statistics-chart-card">
      <h3 className="statistics-chart-title">{title}</h3>
      <div
        ref={containerRef}
        className="statistics-chart-stage"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        <svg
          aria-label={ariaLabel}
          className="statistics-svg"
          height={height}
          role="img"
          viewBox={`0 0 ${svgWidth} ${height}`}
          width={svgWidth}
        >
          {scale.ticks.map((tick) => {
            const y = margin.top + plotHeight - (scale.max > 0 ? (tick / scale.max) * plotHeight : 0);
            return (
              <g key={tick}>
                <line
                  className="statistics-grid-line"
                  x1={margin.left}
                  x2={svgWidth - margin.right}
                  y1={y}
                  y2={y}
                />
                <text
                  className="statistics-axis-label"
                  dominantBaseline="middle"
                  textAnchor="end"
                  x={margin.left - 8}
                  y={y}
                >
                  {formatCompactCount(tick)}
                </text>
              </g>
            );
          })}

          {bars.map((bar) => {
            const path = roundedTopBarPath(
              bar.barX,
              bar.barY,
              bar.barWidth,
              bar.barHeight,
              4,
            );
            const isActive = hoveredIndex === bar.index;
            return (
              <g key={bar.item.date}>
                {path ? (
                  <path
                    className="statistics-bar"
                    d={path}
                    fill={isActive ? 'var(--primary-hover)' : 'var(--primary)'}
                  />
                ) : null}
                <rect
                  fill="transparent"
                  height={plotHeight}
                  onMouseEnter={() => setHoveredIndex(bar.index)}
                  width={Math.max(slotWidth, 8)}
                  x={bar.slotX}
                  y={margin.top}
                />
              </g>
            );
          })}

          {xTicks.map((index) => {
            const bar = bars[index];
            if (!bar) return null;
            return (
              <text
                key={bar.item.date}
                className="statistics-axis-label"
                textAnchor="middle"
                x={bar.centerX}
                y={height - 10}
              >
                {formatIsoDateShort(bar.item.date)}
              </text>
            );
          })}
        </svg>

        {activeBar ? (
          <div
            className="statistics-tooltip"
            role="status"
            style={{
              left: `${Math.min(Math.max(activeBar.centerX, 84), svgWidth - 110)}px`,
              top: `${Math.max(8, activeBar.barY - 68)}px`,
            }}
          >
            <div className="statistics-tooltip-date">
              {formatIsoDateFull(activeBar.item.date)}
            </div>
            <div className="statistics-tooltip-row">
              <span>{metricLabel}</span>
              <strong>
                {formatCountVi(activeBar.item.value)} {unitLabel}
              </strong>
            </div>
            {activeBar.item.secondaryLabel && activeBar.item.secondaryValue ? (
              <div className="statistics-tooltip-row">
                <span>{activeBar.item.secondaryLabel}</span>
                <strong>{activeBar.item.secondaryValue}</strong>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Bảng chi tiết số liệu thống kê theo từng ngày; bật `includeNewCustomers` ở màn hình quản trị hệ thống. */
export function DailyStatisticsTable({
  data,
  includeNewCustomers = false,
}: {
  readonly data: readonly (DailyStatistics | AdminDailyStatistics)[];
  readonly includeNewCustomers?: boolean;
}) {
  const columns: ColumnsType<DailyStatistics | AdminDailyStatistics> = [
    {
      title: 'Ngày',
      dataIndex: 'date',
      key: 'date',
      render: (date: string) => formatIsoDateFull(date),
    },
    {
      title: 'Doanh thu',
      dataIndex: 'revenueVnd',
      key: 'revenueVnd',
      align: 'right',
      render: (value: number) => <MoneyValue amount={value} />,
    },
    {
      title: 'Đơn đã thanh toán',
      dataIndex: 'paidOrders',
      key: 'paidOrders',
      align: 'right',
      render: (value: number) => formatCountVi(value),
    },
    ...(includeNewCustomers
      ? [
          {
            title: 'Khách hàng mới',
            dataIndex: 'newCustomers',
            key: 'newCustomers',
            align: 'right' as const,
            render: (value: number | undefined) => formatCountVi(value ?? 0),
          },
        ]
      : []),
  ];

  return (
    <DataTableFrame ariaLabel="Bảng số liệu theo ngày">
      <Table<DailyStatistics | AdminDailyStatistics>
        rowKey="date"
        columns={columns}
        dataSource={[...data]}
        pagination={data.length > 15 ? { pageSize: 15, showSizeChanger: false } : false}
        size="middle"
      />
    </DataTableFrame>
  );
}

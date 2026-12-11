/**
 * Thư viện các thành phần giao diện nền tảng (primitives) dùng chung trong tầng presentation:
 * bố cục trang/mục, thẻ chỉ số, bảng cuộn ngang, hiển thị tiền/mã, trạng thái tải/rỗng/lỗi và hộp thoại chờ.
 */
import {
  AppstoreOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  MinusCircleOutlined,
  ReloadOutlined,
  ShoppingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Button, Modal, Skeleton, Spin, Tooltip } from 'antd';
import { Link } from 'react-router-dom';

import type { MetricRecord, StatusTone } from '../../domain/workspace';
import { formatVnd } from '../formatters';

export type ExtendedStatusTone = StatusTone | 'primary';

/** Trì hoãn cập nhật chuỗi giá trị sau khoảng `delay` ms để tránh gọi API liên tục khi người dùng đang gõ. */
export function useDebouncedValue(value: string, delay = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** Hiển thị mã định danh có tooltip và hỗ trợ sao chép nhanh; tự rơi về ô nhập chỉ đọc nếu Clipboard API không khả dụng. */
export function CopyableId({
  value,
  copyLabel = 'Nhấn để sao chép ID',
}: {
  readonly value: string;
  readonly copyLabel?: string;
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  useEffect(() => {
    if (copyState !== 'copied') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 2500);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyState('error');
        return;
      }
      await navigator.clipboard.writeText(value);
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
  };

  return (
    <span className="copyable-id">
      <Tooltip title={`${value} · ${copyLabel}`}>
        <button
          aria-label={`${copyLabel}: ${value}`}
          className="copyable-id-trigger buyer-orders-id"
          onClick={(event) => {
            event.stopPropagation();
            void copy();
          }}
          type="button"
        >
          <span className="copyable-id-text">{value}</span>
        </button>
      </Tooltip>
      {copyState === 'copied' ? (
        <span className="copyable-id-status" role="status" aria-live="polite">
          Đã sao chép
        </span>
      ) : null}
      {copyState === 'error' ? (
        <span className="copyable-id-status copyable-id-status--error" role="alert">
          <span>Không thể sao chép. Vui lòng sao chép mã thủ công.</span>
          <input
            aria-label={`Giá trị đầy đủ: ${value}`}
            className="copyable-id-manual"
            onFocus={(event) => event.currentTarget.select()}
            readOnly
            value={value}
          />
        </span>
      ) : null}
    </span>
  );
}

/** Keep Tab at dialog boundaries, including when its final action is disabled.
 * The library restores escaped DOM focus, but Tab may otherwise reach browser
 * chrome before another focusin event. Leave portalled Selects/child dialogs alone.
 */
export function ModalFocusBoundary({ children }: { readonly children: ReactNode }) {
  return <div onKeyDown={(event) => {
    if (event.key !== 'Tab' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select, [tabindex]'))
      .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
    const first = elements[0];
    const last = elements.at(-1);
    const destination = event.shiftKey && document.activeElement === first ? last : !event.shiftKey && document.activeElement === last ? first : undefined;
    if (destination) { event.preventDefault(); destination.focus(); }
  }}>{children}</div>;
}

// Quản lý tập overlay đang chờ ở mức module để nhiều request đồng thời chỉ hiển thị một hộp thoại tải duy nhất.
const pendingOverlays = new Set<string>();
const overlayListeners = new Set<() => void>();
const subscribeToOverlays = (listener: () => void) => {
  overlayListeners.add(listener);
  return () => { overlayListeners.delete(listener); };
};
const firstOverlay = () => pendingOverlays.values().next().value ?? '';
const notifyOverlays = () => { overlayListeners.forEach((listener) => listener()); };

/**
 * Hộp thoại chặn tương tác toàn màn hình khi tác vụ kéo dài hơn 200ms.
 * Dùng `useSyncExternalStore` để đảm bảo tại một thời điểm chỉ có overlay đầu tiên được mở.
 */
export function LoadingOverlay({ active = true, label = 'Đang xử lý yêu cầu' }: {
  readonly active?: boolean;
  readonly label?: string;
}) {
  const id = useId();
  const visibleId = useSyncExternalStore(subscribeToOverlays, firstOverlay, () => '');
  useEffect(() => {
    if (!active) return;
    // Avoid flashing a dialog for fast requests; concurrent requests share one dialog.
    const timer = window.setTimeout(() => { pendingOverlays.add(id); notifyOverlays(); }, 200);
    return () => {
      window.clearTimeout(timer);
      pendingOverlays.delete(id);
      notifyOverlays();
    };
  }, [active, id]);
  return <Modal centered open={active && visibleId === id} title={label} footer={null}
    closable={false} keyboard={false} mask={{ closable: false }} zIndex={2000} width={420}>
    <div className="payment-processing" role="status" aria-live="polite" aria-busy="true">
      <Spin size="large" />
      <p>Vui lòng chờ trong giây lát.</p>
    </div>
  </Modal>;
}

/** Trạng thái chờ toàn trang có spinner lớn và thông báo accessibility (`aria-busy`). */
export function PageLoading({ label = 'Đang tải nội dung' }: { readonly label?: string }) {
  return (
    <div className="page-loading-state" role="status" aria-label={label} aria-busy="true">
      <div className="page-loading-indicator">
        <Spin size="large" />
        <p>{label}</p>
      </div>
    </div>
  );
}

/** Định dạng số tiền VND thông qua hàm `formatVnd` dùng chung. */
export function formatMoney(value: number): string {
  return formatVnd(value);
}

export const paymentClassificationLabels: Record<string, string> = {
  MATCHED: 'Đã khớp', DUPLICATE: 'Giao dịch trùng', UNMATCHED: 'Chưa khớp đơn hàng', AMOUNT_MISMATCH: 'Số tiền không khớp', INVALID: 'Không hợp lệ',
};

/** Ánh xạ phân loại đối soát thanh toán sang tông màu ngữ nghĩa của `StatusChip`. */
export function paymentClassificationTone(classification: string): StatusTone {
  if (classification === 'MATCHED') return 'success';
  if (classification === 'AMOUNT_MISMATCH' || classification === 'INVALID') return 'error';
  if (classification === 'DUPLICATE' || classification === 'UNMATCHED') return 'warning';
  return 'neutral';
}

export const paymentReviewLabels: Record<string, string> = { OPEN: 'Chờ kiểm tra', RESOLVED: 'Đã giải quyết', CLOSED_NO_ACTION: 'Đã đóng, không cần xử lý' };

export interface BreadcrumbItem {
  readonly label: string;
  readonly to?: string;
}

export interface PageHeaderProps {
  /** Main page heading (rendered as h1 in Bricolage Grotesque 28–32px). */
  readonly title: string;
  /** Optional breadcrumb trail above the title. */
  readonly breadcrumb?: readonly BreadcrumbItem[];
  /** Optional concise 15px subtitle below the title. */
  readonly description?: ReactNode;
  /** Legacy right-side action slot (preserved for backward compatibility). */
  readonly action?: ReactNode;
  /** Right-side action cluster (max 1 primary button). Takes precedence over `action`. */
  readonly actions?: ReactNode;
  readonly className?: string;
}

/**
 * Standard workspace page header (DESIGN 8.3).
 * Use at the top of every page inside AppShell for consistent heading hierarchy,
 * optional breadcrumb trail, subtitle, and right-aligned action buttons.
 */
export function PageHeader({
  title,
  breadcrumb,
  description,
  action,
  actions,
  className,
}: PageHeaderProps) {
  const trailing = actions ?? action;
  return (
    <header className={`workspace-page-header${className ? ` ${className}` : ''}`}>
      <div className="workspace-page-header-main">
        {breadcrumb && breadcrumb.length > 0 ? (
          <nav aria-label="Đường dẫn" className="workspace-breadcrumb">
            <ol>
              {breadcrumb.map((item, index) => {
                const isLast = index === breadcrumb.length - 1;
                return (
                  <li key={`${item.label}-${index}`}>
                    {item.to && !isLast ? (
                      <Link to={item.to}>{item.label}</Link>
                    ) : (
                      <span aria-current={isLast ? 'page' : undefined}>{item.label}</span>
                    )}
                  </li>
                );
              })}
            </ol>
          </nav>
        ) : null}
        <h1 className="heading-display">{title}</h1>
        {description ? <p className="workspace-page-description">{description}</p> : null}
      </div>
      {trailing ? <div className="workspace-page-actions">{trailing}</div> : null}
    </header>
  );
}

export interface SectionProps {
  /** Optional 18px section heading. */
  readonly title?: ReactNode;
  /** Optional helper copy below the section heading. */
  readonly description?: ReactNode;
  /** Optional right-aligned header controls (buttons, links, filters). */
  readonly actions?: ReactNode;
  /** Section body content. */
  readonly children: ReactNode;
  /** Visual padding density: default (24px), compact (16px), or none. */
  readonly padding?: 'default' | 'compact' | 'none';
  readonly id?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/**
 * White bordered card container (16px radius, 24px padding) for grouping page content (DESIGN 8.3).
 * Use to wrap tables, dashboards blocks, forms, and detail panels inside AppShell.
 */
export function Section({
  title,
  description,
  actions,
  children,
  padding = 'default',
  id,
  ariaLabel,
  className,
}: SectionProps) {
  const classes = [
    'ui-section',
    padding !== 'default' ? `ui-section--${padding}` : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section aria-label={ariaLabel} className={classes} id={id}>
      {title || description || actions ? (
        <div className="ui-section-header">
          <div className="ui-section-heading">
            {title ? <h2 className="heading-display">{title}</h2> : null}
            {description ? <p className="ui-section-description">{description}</p> : null}
          </div>
          {actions ? <div className="ui-section-actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="ui-section-body">{children}</div>
    </section>
  );
}

export interface StatCardProps {
  /** Metric label shown above or below the value. */
  readonly label: string;
  /** Primary metric number or short status text. */
  readonly value: ReactNode;
  /** Optional supporting context or delta line. */
  readonly helper?: ReactNode;
  /** Optional leading icon (20px). */
  readonly icon?: ReactNode;
  /** Optional accent tone for the icon badge. */
  readonly tone?: ExtendedStatusTone;
  /** Optional badge/chip rendered in the top-right corner. */
  readonly badge?: ReactNode;
  /** Optional footer link or action. */
  readonly footer?: ReactNode;
  /** Show skeleton placeholder while metric data is loading. */
  readonly loading?: boolean;
  readonly className?: string;
}

/**
 * KPI / summary metric card (DESIGN 8.3–8.4).
 * Place 2–4 StatCards inside a `.stat-grid` (auto-collapses to 1 column on mobile).
 */
export function StatCard({
  label,
  value,
  helper,
  icon,
  tone = 'neutral',
  badge,
  footer,
  loading = false,
  className,
}: StatCardProps) {
  return (
    <article className={`ui-stat-card${className ? ` ${className}` : ''}`}>
      <div className="ui-stat-card-top">
        {icon ? (
          <span aria-hidden="true" className={`ui-stat-card-icon ui-stat-card-icon--${tone}`}>
            {icon}
          </span>
        ) : null}
        <span className="ui-stat-card-label">{label}</span>
        {badge ? <span className="ui-stat-card-badge">{badge}</span> : null}
      </div>
      <div className="ui-stat-card-value heading-display">
        {loading ? <Skeleton.Input active size="small" style={{ width: 88, height: 32 }} /> : value}
      </div>
      {helper ? <p className="ui-stat-card-helper">{helper}</p> : null}
      {footer ? <div className="ui-stat-card-footer">{footer}</div> : null}
    </article>
  );
}

export interface FilterBarProps {
  /** Search input, selects, date pickers, and filter controls. */
  readonly children: ReactNode;
  /** Optional right-aligned secondary controls (reset, export, refresh). */
  readonly actions?: ReactNode;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/**
 * Standard horizontal filter toolbar placed inside a Section above a table or list (DESIGN 8.3).
 * Wraps gracefully and stacks to full-width inputs on mobile viewports.
 */
export function FilterBar({
  children,
  actions,
  ariaLabel = 'Bộ lọc dữ liệu',
  className,
}: FilterBarProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={`ui-filter-bar${className ? ` ${className}` : ''}`}
      role="search"
    >
      <div className="ui-filter-bar-controls">{children}</div>
      {actions ? <div className="ui-filter-bar-actions">{actions}</div> : null}
    </div>
  );
}

export interface DataTableFrameProps {
  /** Ant Design Table or semantic HTML table element. */
  readonly children: ReactNode;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/**
 * Responsive horizontal-scroll table container with edge shadow scroll cues and sticky header support (DESIGN 8.4).
 * Wrap wide tables so columns remain visible without clipping or hiding data on narrow screens.
 * Adds `is-overflowing` while the frame (or the antd table scroller inside it) is wider than its
 * visible box, so a "scroll horizontally" hint can be shown only when it is actually needed.
 */
export function DataTableFrame({ children, ariaLabel, className }: DataTableFrameProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const scrollers = [
        frame,
        ...Array.from(frame.querySelectorAll<HTMLElement>('.ant-table-content, .ant-table-body')),
      ];
      const next = scrollers.some((element) => element.scrollWidth > element.clientWidth + 1);
      setOverflowing((current) => (current === next ? current : next));
    };
    const resizeObserver = new ResizeObserver(measure);
    const observe = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(frame);
      frame.querySelectorAll('table').forEach((table) => resizeObserver.observe(table));
      measure();
    };
    observe();
    // Tables mount/replace their <table> after data loads; re-attach when the subtree changes.
    const mutationObserver =
      typeof MutationObserver === 'undefined' ? null : new MutationObserver(observe);
    mutationObserver?.observe(frame, { childList: true, subtree: true });
    return () => {
      resizeObserver.disconnect();
      mutationObserver?.disconnect();
    };
  }, []);

  return (
    <div
      ref={frameRef}
      aria-label={ariaLabel}
      className={`data-table-frame${overflowing ? ' is-overflowing' : ''}${className ? ` ${className}` : ''}`}
      role={ariaLabel ? 'region' : undefined}
      tabIndex={overflowing ? 0 : undefined}
    >
      {children}
    </div>
  );
}

export interface KeyValueItem {
  readonly key?: string;
  readonly label: ReactNode;
  readonly value: ReactNode;
}

export interface KeyValueListProps {
  /** Ordered label/value rows. Empty values (`null`, `undefined`, `''`) fall back to `emptyPlaceholder`. */
  readonly items: readonly KeyValueItem[];
  /** Placeholder rendered when a row's value is empty (defaults to `'—'`). */
  readonly emptyPlaceholder?: string;
  /** Tighter vertical spacing for drawers and summary sidebars. */
  readonly compact?: boolean;
  readonly className?: string;
}

/**
 * Label-left / value-right definition list (DESIGN 8.4).
 * Automatically stacks label above value at 768px and below.
 */
export function KeyValueList({
  items,
  emptyPlaceholder = '—',
  compact = false,
  className,
}: KeyValueListProps) {
  return (
    <dl className={`kv-list${compact ? ' kv-list--compact' : ''}${className ? ` ${className}` : ''}`}>
      {items.map((item, index) => {
        const isEmpty =
          item.value === null ||
          item.value === undefined ||
          (typeof item.value === 'string' && item.value.trim() === '');
        const rowKey =
          item.key ??
          (typeof item.label === 'string' || typeof item.label === 'number'
            ? `${item.label}-${index}`
            : `row-${index}`);
        return (
          <div className="kv-list-row" key={rowKey}>
            <dt className="kv-list-label">{item.label}</dt>
            <dd className={`kv-list-value${isEmpty ? ' kv-list-value--empty' : ''}`}>
              {isEmpty ? emptyPlaceholder : item.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export interface CodeValueProps {
  /** Full identifier, license key, transaction hash, or wallet address. */
  readonly value: string;
  /** Leading characters kept when middle-truncating (default 8). */
  readonly head?: number;
  /** Trailing characters kept when middle-truncating (default 6). */
  readonly tail?: number;
  /** Middle-truncate long strings (default true). Full value is always shown in Tooltip. */
  readonly truncate?: boolean;
  /** Show inline copy button (default true). */
  readonly copyable?: boolean;
  /** Accessible label prefix for the copy button. */
  readonly copyLabel?: string;
  /** Optional custom tooltip text (defaults to `value`). */
  readonly tooltipTitle?: string;
  /** Optional link URL (e.g. blockchain explorer transaction link). */
  readonly href?: string;
  /** Open `href` in a new tab with safe `rel="noopener noreferrer"`. */
  readonly external?: boolean;
  readonly className?: string;
}

/** Rút gọn phần giữa của chuỗi mã dài nhưng vẫn giữ `head` ký tự đầu và `tail` ký tự cuối để dễ đối chiếu. */
function truncateMiddle(value: string | undefined, head: number, tail: number): string {
  const normalized = value ?? '';
  if (normalized.length <= head + tail + 3) return normalized;
  return `${normalized.slice(0, head)}…${normalized.slice(-tail)}`;
}

/**
 * Monospace code/hash/ID display with middle truncation, full-value tooltip, and accessible copy button (DESIGN 8.4).
 * Use for license keys, order codes, transaction hashes, and wallet addresses.
 */
export function CodeValue({
  value,
  head = 8,
  tail = 6,
  truncate = true,
  copyable = true,
  copyLabel = 'Sao chép mã',
  tooltipTitle,
  href,
  external = false,
  className,
}: CodeValueProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  useEffect(() => {
    if (copyState !== 'copied') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 2500);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const safeValue = value ?? '';
  const display = truncate ? truncateMiddle(safeValue, head, tail) : safeValue;

  const handleCopy = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyState('error');
        return;
      }
      await navigator.clipboard.writeText(safeValue);
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
  };

  const codeNode = href ? (
    <a
      className="code-value-link"
      href={href}
      rel={external ? 'noopener noreferrer' : undefined}
      target={external ? '_blank' : undefined}
    >
      <code>{display}</code>
    </a>
  ) : (
    <code className="code-value-text">{display}</code>
  );

  return (
    <span className={`code-value${className ? ` ${className}` : ''}`}>
      <Tooltip title={tooltipTitle ?? safeValue}>{codeNode}</Tooltip>
      {copyable ? (
        <button
          aria-label={`${copyLabel}: ${safeValue}`}
          className="code-value-copy"
          onClick={(event) => {
            event.stopPropagation();
            void handleCopy();
          }}
          title={copyState === 'copied' ? 'Đã sao chép' : copyLabel}
          type="button"
        >
          {copyState === 'copied' ? (
            <CheckOutlined aria-hidden="true" />
          ) : (
            <CopyOutlined aria-hidden="true" />
          )}
        </button>
      ) : null}
      {copyState === 'copied' ? (
        <span className="code-value-status" role="status" aria-live="polite">
          Đã sao chép
        </span>
      ) : null}
      {copyState === 'error' ? (
        <span className="code-value-status code-value-status--error" role="alert">
          <input
            aria-label={`Giá trị đầy đủ: ${value}`}
            className="copyable-id-manual"
            onFocus={(event) => event.currentTarget.select()}
            readOnly
            value={value}
          />
        </span>
      ) : null}
    </span>
  );
}

export interface MoneyValueProps {
  /** Numeric VND amount (formatted with vi-VN separators) or pre-formatted string. */
  readonly amount: number | string;
  /** Currency suffix appended to numeric amounts (default `'₫'`). */
  readonly currency?: string;
  /** Optional prefix such as `'Từ '` or `'-'`. */
  readonly prefix?: string;
  /** Emphasize weight (600) for totals and primary prices. */
  readonly strong?: boolean;
  /** Text alignment inside tables/summaries (default `'right'`). */
  readonly align?: 'right' | 'left';
  readonly className?: string;
}

/**
 * Right-aligned, non-wrapping monetary value rendered with tabular numerals (DESIGN 8.4).
 * Use in tables, order summaries, invoices, and pricing cards.
 */
export function MoneyValue({
  amount,
  currency = '₫',
  prefix = '',
  strong = false,
  align = 'right',
  className,
}: MoneyValueProps) {
  const formatted =
    typeof amount === 'number'
      ? `${prefix}${new Intl.NumberFormat('vi-VN').format(amount)}\u00A0${currency}`
      : `${prefix}${amount}`;

  return (
    <span
      className={[
        'money-value',
        align === 'left' ? 'money-value--left' : 'money-value--right',
        strong ? 'money-value--strong' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {formatted}
    </span>
  );
}

/** Chọn biểu tượng tương ứng cho từng tông màu trạng thái để không phụ thuộc duy nhất vào màu sắc. */
function statusChipIcon(tone: ExtendedStatusTone): ReactNode {
  if (tone === 'success') return <CheckCircleOutlined aria-hidden="true" />;
  if (tone === 'warning') return <ExclamationCircleOutlined aria-hidden="true" />;
  if (tone === 'error') return <CloseCircleOutlined aria-hidden="true" />;
  if (tone === 'info' || tone === 'primary') return <InfoCircleOutlined aria-hidden="true" />;
  if (tone === 'realtime') return <SyncOutlined aria-hidden="true" />;
  if (tone === 'module') return <AppstoreOutlined aria-hidden="true" />;
  if (tone === 'commerce') return <ShoppingOutlined aria-hidden="true" />;
  return <MinusCircleOutlined aria-hidden="true" />;
}

/**
 * Pill status indicator with leading icon + non-wrapping text (DESIGN 4 & 8.4).
 * Never relies on color alone; always pairs semantic tone with a matching icon.
 */
export function StatusChip({
  children,
  tone = 'neutral',
}: {
  readonly children: ReactNode;
  readonly tone?: ExtendedStatusTone;
}) {
  return (
    <span className={`status-chip status-chip--${tone}`}>
      <span aria-hidden="true" className="status-chip-icon">{statusChipIcon(tone)}</span>
      {children}
    </span>
  );
}

/** Thẻ chỉ số gọn hiển thị `StatusChip`, giá trị chính và ghi chú phụ trợ từ `MetricRecord`. */
export function MetricCard({ metric }: { readonly metric: MetricRecord }) {
  return (
    <article className="metric-card">
      <StatusChip tone={metric.tone}>{metric.label}</StatusChip>
      <strong>{metric.value}</strong>
      {metric.helper ? <small>{metric.helper}</small> : null}
    </article>
  );
}

/** Danh sách cặp nhãn – giá trị đơn giản dùng cho khối thông tin tóm tắt. */
export function FactList({
  facts,
}: {
  readonly facts: readonly {
    readonly label: string;
    readonly value: ReactNode;
  }[];
}) {
  return (
    <dl className="fact-list">
      {facts.map((fact) => (
        <div key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Danh sách các bước tiến trình theo thứ tự, mỗi mục đi kèm một `StatusChip`. */
export function ProgressList({
  items,
}: {
  readonly items: readonly {
    readonly label: string;
    readonly status: string;
    readonly tone: StatusTone;
  }[];
}) {
  return (
    <ol className="progress-list">
      {items.map((item) => (
        <li key={item.label}>
          <StatusChip tone={item.tone}>{item.status}</StatusChip>
          <span>{item.label}</span>
        </li>
      ))}
    </ol>
  );
}

export interface EmptyStateProps {
  /** Optional heading (defaults to `'Không có dữ liệu'`). */
  readonly title?: string;
  /** Legacy body copy prop (preserved for backward compatibility). */
  readonly message?: string;
  /** Optional body description (takes precedence over `message` when provided). */
  readonly description?: ReactNode;
  /** Optional 40px stroke icon (defaults to `InboxOutlined`). */
  readonly icon?: ReactNode;
  /** Optional single follow-up action button or link. */
  readonly action?: ReactNode;
  /** Borderless compact mode for table placeholders, popovers, and dropdowns. */
  readonly compact?: boolean;
  readonly className?: string;
}

/**
 * Unified empty state (DESIGN 4, 8.4 & 8.5).
 * Replaces Ant Design's default multicolored Empty illustration globally via `ConfigProvider.renderEmpty`.
 */
export function EmptyState({
  title = 'Không có dữ liệu',
  message,
  description,
  icon,
  action,
  compact = false,
  className,
}: EmptyStateProps) {
  const body = description ?? message;
  return (
    <div
      className={`empty-state${compact ? ' empty-state--compact' : ''}${className ? ` ${className}` : ''}`}
      role="status"
    >
      <span aria-hidden="true" className="empty-state-icon">
        {icon ?? <InboxOutlined />}
      </span>
      <strong>{title}</strong>
      {body ? <p>{body}</p> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}

export interface LoadingStateProps {
  /** Content silhouette shape: `'cards' | 'table' | 'detail' | 'list' | 'form'`. */
  readonly variant?: 'cards' | 'table' | 'detail' | 'list' | 'form';
  /** Number of placeholder rows or cards (default 4). */
  readonly rows?: number;
  /** Accessible status label (default `'Đang tải nội dung'`). */
  readonly label?: string;
  readonly className?: string;
}

/**
 * Content-shaped Skeleton loading placeholder (DESIGN 4 & 8.4).
 * Prefer over full-page spinners so layout structure remains stable while queries resolve.
 */
export function LoadingState({
  variant = 'list',
  rows = 4,
  label = 'Đang tải nội dung',
  className,
}: LoadingStateProps) {
  const items = Array.from({ length: Math.max(1, rows) }, (_, index) => index);

  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={`ui-loading-state ui-loading-state--${variant}${className ? ` ${className}` : ''}`}
      role="status"
    >
      {variant === 'cards' ? (
        <div className="stat-grid">
          {items.map((item) => (
            <div className="ui-loading-card" key={item}>
              <Skeleton active paragraph={{ rows: 2 }} title={{ width: '48%' }} />
            </div>
          ))}
        </div>
      ) : variant === 'table' ? (
        <div className="ui-loading-table">
          <div className="ui-loading-table-header">
            <Skeleton.Input active size="small" style={{ width: 120 }} />
            <Skeleton.Input active size="small" style={{ width: 100 }} />
            <Skeleton.Input active size="small" style={{ width: 90 }} />
            <Skeleton.Input active size="small" style={{ width: 80 }} />
          </div>
          {items.map((item) => (
            <div className="ui-loading-table-row" key={item}>
              <Skeleton active paragraph={false} title={{ width: '100%' }} />
            </div>
          ))}
        </div>
      ) : variant === 'detail' ? (
        <div className="ui-loading-detail">
          <div className="ui-loading-card">
            <Skeleton active paragraph={{ rows: 5 }} title={{ width: '42%' }} />
          </div>
          <div className="ui-loading-card">
            <Skeleton active paragraph={{ rows: 3 }} title={{ width: '56%' }} />
          </div>
        </div>
      ) : (
        <div className="ui-loading-card">
          <Skeleton active paragraph={{ rows }} title={{ width: '36%' }} />
        </div>
      )}
    </div>
  );
}

export interface ErrorStateProps {
  /** Short error heading (default `'Không thể tải dữ liệu'`). */
  readonly title?: string;
  /** Clear explanation of what failed and what the user can do next. */
  readonly message: ReactNode;
  /** Optional retry callback; renders a secondary "Thử lại" button when provided. */
  readonly onRetry?: () => void;
  /** Custom label for the retry button (default `'Thử lại'`). */
  readonly retryLabel?: string;
  /** Optional custom action node (e.g. navigation link). */
  readonly action?: ReactNode;
  readonly className?: string;
}

/**
 * Standard inline/section error banner with optional retry action (DESIGN 8.4).
 * Use whenever a query or screen section fails to load.
 */
export function ErrorState({
  title = 'Không thể tải dữ liệu',
  message,
  onRetry,
  retryLabel = 'Thử lại',
  action,
  className,
}: ErrorStateProps) {
  const trailing =
    action ??
    (onRetry ? (
      <Button icon={<ReloadOutlined aria-hidden="true" />} onClick={onRetry}>
        {retryLabel}
      </Button>
    ) : null);

  return (
    <div className={`ui-error-state${className ? ` ${className}` : ''}`}>
      <Alert
        action={trailing}
        description={message}
        title={title}
        role="alert"
        showIcon
        type="error"
      />
    </div>
  );
}

export interface FormSectionProps {
  /** Section heading (18px Bricolage) rendered in the left column on desktop. */
  readonly title: ReactNode;
  /** Optional explanatory copy below the title. */
  readonly description?: ReactNode;
  /** Form fields rendered in the right column (full width on mobile). */
  readonly children: ReactNode;
  readonly id?: string;
  readonly className?: string;
}

/**
 * Two-column structured form group (title & guidance left, fields right; stacks vertically on < 992px) (DESIGN 4 & 8.4).
 * Use to break long forms into scannable sections with 32px rhythm.
 */
export function FormSection({
  title,
  description,
  children,
  id,
  className,
}: FormSectionProps) {
  return (
    <section className={`ui-form-section${className ? ` ${className}` : ''}`} id={id}>
      <div className="ui-form-section-intro">
        <h2 className="heading-display">{title}</h2>
        {description ? <p>{description}</p> : null}
      </div>
      <div className="ui-form-section-fields">{children}</div>
    </section>
  );
}

export interface FormActionsProps {
  /** Form action buttons (place secondary/cancel left of the primary submit button). */
  readonly children: ReactNode;
  /** Pin the bar to the bottom of the viewport for long forms. */
  readonly sticky?: boolean;
  /** Horizontal alignment: `'end'` (default) or `'between'`. */
  readonly align?: 'end' | 'between';
  readonly className?: string;
}

/**
 * Consistent form action footer bar with optional sticky bottom pinning (DESIGN 4 & 8.4).
 * Primary action sits on the right; cancel/secondary actions sit to its left.
 */
export function FormActions({
  children,
  sticky = false,
  align = 'end',
  className,
}: FormActionsProps) {
  return (
    <div
      className={[
        'ui-form-actions',
        sticky ? 'ui-form-actions--sticky' : '',
        align === 'between' ? 'ui-form-actions--between' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  );
}

import type { ReactNode } from 'react';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Modal, Spin, Tooltip } from 'antd';

import type { MetricRecord, StatusTone } from '../../domain/workspace';

export function useDebouncedValue(value: string, delay = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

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

const pendingOverlays = new Set<string>();
const overlayListeners = new Set<() => void>();
const subscribeToOverlays = (listener: () => void) => {
  overlayListeners.add(listener);
  return () => { overlayListeners.delete(listener); };
};
const firstOverlay = () => pendingOverlays.values().next().value ?? '';
const notifyOverlays = () => { overlayListeners.forEach((listener) => listener()); };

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

export function formatMoney(value: number): string {
  return `${new Intl.NumberFormat('vi-VN').format(value)} ₫`;
}

export const paymentClassificationLabels: Record<string, string> = {
  MATCHED: 'Đã khớp', DUPLICATE: 'Giao dịch trùng', UNMATCHED: 'Chưa khớp đơn hàng', AMOUNT_MISMATCH: 'Số tiền không khớp', INVALID: 'Không hợp lệ',
};

export function paymentClassificationTone(classification: string): StatusTone {
  if (classification === 'MATCHED') return 'success';
  if (classification === 'AMOUNT_MISMATCH' || classification === 'INVALID') return 'error';
  if (classification === 'DUPLICATE' || classification === 'UNMATCHED') return 'warning';
  return 'neutral';
}

export const paymentReviewLabels: Record<string, string> = { OPEN: 'Chờ kiểm tra', RESOLVED: 'Đã giải quyết', CLOSED_NO_ACTION: 'Đã đóng, không cần xử lý' };

interface PageHeaderProps {
  readonly title: string;
  readonly action?: ReactNode;
}

export function PageHeader({ title, action }: PageHeaderProps) {
  return (
    <header className="workspace-page-header">
      <div>
        <h1>{title}</h1>
      </div>
      {action}
    </header>
  );
}

export function StatusChip({
  children,
  tone = 'neutral',
}: {
  readonly children: ReactNode;
  readonly tone?: StatusTone;
}) {
  return <span className={`status-chip status-chip--${tone}`}>{children}</span>;
}

export function MetricCard({ metric }: { readonly metric: MetricRecord }) {
  return (
    <article className="metric-card">
      <StatusChip tone={metric.tone}>{metric.label}</StatusChip>
      <strong>{metric.value}</strong>
      {metric.helper ? <small>{metric.helper}</small> : null}
    </article>
  );
}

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

export function EmptyState({ message }: { readonly message: string }) {
  return (
    <div className="empty-state" role="status">
      <strong>Không có dữ liệu</strong>
      <p>{message}</p>
    </div>
  );
}

/**
 * Khối hiển thị nội dung điều khoản dịch vụ theo đúng phiên bản gắn với đơn hàng và checkbox chấp thuận
 * trong tầng presentation.
 */
import { FileTextOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Spin } from 'antd';
import { useId, type ReactNode, type RefObject } from 'react';

import type { OrderTermsDto } from '../../infrastructure/api/generated';

export interface ServiceTermsQueryState {
  readonly data: OrderTermsDto | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refetch: () => unknown;
}

export interface ServiceTermsAcceptanceProps {
  readonly terms: ServiceTermsQueryState;
  readonly accepted: boolean;
  readonly onAcceptedChange: (checked: boolean) => void;
  readonly title?: string;
  readonly alreadyAccepted?: boolean;
  readonly errorDescription?: string;
  readonly consentRef?: RefObject<HTMLDivElement | null>;
  readonly footer?: ReactNode;
}

/**
 * Hiển thị trạng thái tải/lỗi/nội dung điều khoản dịch vụ, mã hash đối chiếu và ô xác nhận đồng ý.
 * Khi `alreadyAccepted` là true, thay thế checkbox bằng thông báo đã chấp thuận.
 */
export function ServiceTermsAcceptance({
  terms,
  accepted,
  onAcceptedChange,
  title = 'Điều khoản dịch vụ',
  alreadyAccepted = false,
  errorDescription,
  consentRef,
  footer,
}: ServiceTermsAcceptanceProps) {
  const headingId = useId();

  if (terms.isPending) {
    return (
      <div className="service-terms__loading">
        <Spin aria-label="Đang tải điều khoản" />
        <span>Đang tải điều khoản…</span>
      </div>
    );
  }

  if (terms.isError) {
    return (
      <Alert
        showIcon
        type="error"
        title="Không thể tải điều khoản của đơn hàng"
        description={errorDescription}
        action={<Button onClick={() => void terms.refetch()}>Thử lại</Button>}
      />
    );
  }

  if (!terms.data) return null;

  return (
    <section aria-labelledby={headingId} className="service-terms">
      <header className="service-terms__header">
        <span className="service-terms__icon" aria-hidden="true">
          <FileTextOutlined />
        </span>
        <div className="service-terms__heading">
          <h3 id={headingId} className="service-terms__title">
            {title}
          </h3>
          {terms.data.version ? (
            <p className="service-terms__version">Phiên bản {terms.data.version}</p>
          ) : null}
        </div>
      </header>

      <div
        aria-label="Nội dung điều khoản"
        className="purchase-flow-modal__terms-scroll service-terms__scroll"
        role="region"
        tabIndex={0}
      >
        <div className="service-terms__content">{terms.data.content}</div>
      </div>

      {alreadyAccepted ? (
        <p className="service-terms__consent service-terms__consent--accepted">
          Điều khoản của đơn hàng này đã được chấp thuận.
        </p>
      ) : (
        <div className="service-terms__consent" ref={consentRef}>
          <Checkbox
            checked={accepted}
            onChange={(event) => onAcceptedChange(event.target.checked)}
          >
            Tôi đã đọc và đồng ý với đúng phiên bản điều khoản của đơn hàng này
          </Checkbox>
        </div>
      )}

      {terms.data.hash ? (
        <details className="service-terms__hash">
          <summary>Mã đối chiếu điều khoản</summary>
          <p className="service-terms__hash-value">Hash {terms.data.hash}</p>
        </details>
      ) : null}

      {footer ? <div className="service-terms__footer">{footer}</div> : null}
    </section>
  );
}

/**
 * Tầng presentation: hộp nhập, kiểm tra và hiển thị chi tiết giảm giá của mã khuyến mãi trước khi tạo đơn hàng.
 */
import { CloseOutlined, TagOutlined } from '@ant-design/icons';
import { Button, Input } from 'antd';
import { useEffect, useId, useState } from 'react';

import { describeApiError } from '../../application/auth/authContext';
import {
  useQuotePromotion,
  type PromotionQuoteResult,
} from '../../application/promotions/promotionQueries';
import { formatVnd } from '../formatters';
import { MoneyValue } from './WorkspacePrimitives';

export interface PromotionCodeBoxProps {
  readonly planId: string;
  readonly targetLicenseId?: string;
  readonly deviceQuantity?: number;
  readonly durationMonths?: number;
  readonly disabled?: boolean;
  readonly appliedQuote: PromotionQuoteResult | null;
  readonly onQuoteChange: (quote: PromotionQuoteResult | null) => void;
}

/**
 * Cho phép người mua nhập mã khuyến mãi, gọi API báo giá (`useQuotePromotion`) theo gói/số thiết bị/thời hạn
 * và thông báo kết quả về component cha qua `onQuoteChange`.
 */
export function PromotionCodeBox({
  planId,
  targetLicenseId,
  deviceQuantity,
  durationMonths,
  disabled = false,
  appliedQuote,
  onQuoteChange,
}: PromotionCodeBoxProps) {
  const inputId = useId();
  const errorId = useId();
  const quoteMutation = useQuotePromotion();
  const [codeInput, setCodeInput] = useState(appliedQuote?.code ?? '');
  const [quoteError, setQuoteError] = useState<string | null>(null);

  useEffect(() => {
    if (!appliedQuote) {
      setQuoteError(null);
    }
  }, [appliedQuote]);

  // Chuẩn hóa mã sang chữ hoa, gọi báo giá từ backend và xóa appliedQuote nếu mã không hợp lệ hoặc báo giá lỗi.
  const handleApply = async () => {
    const normalized = codeInput.trim().toUpperCase();
    if (!normalized) {
      setQuoteError('Vui lòng nhập mã khuyến mãi.');
      return;
    }
    if (!planId) return;
    setQuoteError(null);
    try {
      const result = await quoteMutation.mutateAsync({
        planId,
        code: normalized,
        ...(targetLicenseId ? { targetLicenseId } : {}),
        ...(deviceQuantity !== undefined ? { deviceQuantity } : {}),
        ...(durationMonths !== undefined ? { durationMonths } : {}),
      });
      setCodeInput(result.code);
      onQuoteChange(result);
    } catch (error) {
      onQuoteChange(null);
      setQuoteError(
        describeApiError(error, 'Mã khuyến mãi không hợp lệ hoặc không thể áp dụng.'),
      );
    }
  };

  const handleRemove = () => {
    setCodeInput('');
    setQuoteError(null);
    quoteMutation.reset();
    onQuoteChange(null);
  };

  return (
    <section className="promo-code-box" aria-label="Áp dụng mã khuyến mãi">
      <div className="promo-code-box__head">
        <label htmlFor={inputId} className="promo-code-box__label">
          <TagOutlined aria-hidden="true" />
          <span>Mã khuyến mãi</span>
        </label>
      </div>

      <div className="promo-code-box__controls">
        <Input
          id={inputId}
          aria-label="Mã khuyến mãi"
          aria-invalid={Boolean(quoteError)}
          aria-describedby={quoteError ? errorId : undefined}
          disabled={disabled || quoteMutation.isPending}
          maxLength={32}
          placeholder="Nhập mã khuyến mãi"
          value={codeInput}
          onChange={(event) => {
            setCodeInput(event.target.value.toUpperCase());
            if (quoteError) setQuoteError(null);
          }}
          onPressEnter={() => void handleApply()}
        />
        <Button
          disabled={disabled || !planId || quoteMutation.isPending}
          loading={quoteMutation.isPending}
          onClick={() => void handleApply()}
        >
          Áp dụng
        </Button>
        {appliedQuote ? (
          <Button
            icon={<CloseOutlined aria-hidden="true" />}
            disabled={disabled || quoteMutation.isPending}
            onClick={handleRemove}
          >
            Gỡ mã
          </Button>
        ) : null}
      </div>

      {quoteError ? (
        <p id={errorId} className="promo-code-box__error" role="alert">
          {quoteError}
        </p>
      ) : null}

      {appliedQuote ? (
        <div className="promo-code-box__summary" role="status" aria-live="polite">
          <div className="promo-code-box__applied-meta">
            <strong>{appliedQuote.code}</strong>
            <span>{appliedQuote.promotion.name}</span>
          </div>
          <dl className="promo-code-box__breakdown">
            <div>
              <dt>Giá gốc</dt>
              <dd>
                <MoneyValue amount={formatVnd(appliedQuote.listPriceVnd)} />
              </dd>
            </div>
            <div className="promo-code-box__discount-row">
              <dt>Giảm giá ({appliedQuote.code})</dt>
              <dd>
                <MoneyValue amount={formatVnd(appliedQuote.discountVnd)} prefix="-" />
              </dd>
            </div>
            <div className="promo-code-box__payable-row">
              <dt>Cần thanh toán</dt>
              <dd>
                <MoneyValue amount={formatVnd(appliedQuote.payableVnd)} strong />
              </dd>
            </div>
          </dl>
        </div>
      ) : null}
    </section>
  );
}

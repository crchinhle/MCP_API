/**
 * Tầng presentation: panel xác nhận điều khoản dịch vụ cho đơn hàng đang chờ đồng ý điều khoản trước khi thanh toán.
 */
import { Alert, Button } from 'antd';
import { useEffect, useState } from 'react';

import {
  type OrderDetail,
  useOrderMutations,
  useOrderTerms,
} from '../../application/orders/orderQueries';
import { ServiceTermsAcceptance } from './ServiceTermsAcceptance';
import { LoadingOverlay } from './WorkspacePrimitives';

/**
 * Tải điều khoản áp dụng cho đơn hàng và gửi mutation chấp nhận điều khoản (`acceptServiceTerms`).
 * Chỉ hiển thị khi `order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE'`.
 */
export function OrderTermsPanel({ order }: { readonly order: OrderDetail }) {
  const [accepted, setAccepted] = useState(false);
  const terms = useOrderTerms(
    order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ? order.id : '',
  );
  const { acceptServiceTerms } = useOrderMutations();

  // Đặt lại trạng thái đã đồng ý khi chuyển đơn hoặc khi phiên bản/hash điều khoản thay đổi để buộc xác nhận bản mới.
  useEffect(() => {
    setAccepted(false);
  }, [order.id, terms.data?.version, terms.data?.hash]);

  if (order.orderStatus !== 'WAITING_SERVICE_TERMS_ACCEPTANCE') return null;

  // Chỉ cho phép gửi khi điều khoản đã tải xong, không lỗi và không có mutation đang xử lý.
  const canSubmit = Boolean(
    accepted &&
      terms.data &&
      !terms.isFetching &&
      !terms.isError &&
      !acceptServiceTerms.isPending,
  );

  const acceptTerms = () => {
    if (canSubmit && terms.data) {
      acceptServiceTerms.mutate({ order, terms: terms.data });
    }
  };

  return (
    <div className="order-terms-panel">
      <ServiceTermsAcceptance
        terms={terms}
        accepted={accepted}
        onAcceptedChange={setAccepted}
        footer={
          <>
            <div className="payment-action-row">
              <Button type="primary" disabled={!canSubmit} onClick={acceptTerms}>
                Đồng ý và tiếp tục thanh toán
              </Button>
            </div>
            <LoadingOverlay
              active={acceptServiceTerms.isPending}
              label="Đang xử lý yêu cầu: Đồng ý và tiếp tục thanh toán"
            />
            {acceptServiceTerms.isError ? (
              <Alert
                showIcon
                type="error"
                title="Không thể xác nhận điều khoản. Vui lòng thử lại."
                action={
                  <Button disabled={!canSubmit} onClick={acceptTerms}>
                    Thử lại
                  </Button>
                }
              />
            ) : null}
          </>
        }
      />
    </div>
  );
}

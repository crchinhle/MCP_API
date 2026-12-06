import { Alert, Button } from 'antd';
import { useEffect, useState } from 'react';

import {
  type OrderDetail,
  useOrderMutations,
  useOrderTerms,
} from '../../application/orders/orderQueries';
import { ServiceTermsAcceptance } from './ServiceTermsAcceptance';
import { LoadingOverlay } from './WorkspacePrimitives';

export function OrderTermsPanel({ order }: { readonly order: OrderDetail }) {
  const [accepted, setAccepted] = useState(false);
  const terms = useOrderTerms(
    order.orderStatus === 'WAITING_SERVICE_TERMS_ACCEPTANCE' ? order.id : '',
  );
  const { acceptServiceTerms } = useOrderMutations();

  useEffect(() => {
    setAccepted(false);
  }, [order.id, terms.data?.version, terms.data?.hash]);

  if (order.orderStatus !== 'WAITING_SERVICE_TERMS_ACCEPTANCE') return null;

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

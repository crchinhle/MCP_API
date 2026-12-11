/**
 * Màn hình thanh toán và đối soát cho nhà cung cấp và quản trị hệ thống (tầng presentation).
 */
import { Button } from 'antd';
import { ProviderDeliveryPanel } from '../components/ProviderDeliveryPanel';
import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';

import { PageHeader, Section } from '../components/WorkspacePrimitives';
import { useAuth } from '../../application/auth/authContext';
import { PaymentReviewPanel } from '../components/PaymentReviewPanel';
import { PaymentHistorySection } from '../components/PaymentHistorySection';

export { paymentClassificationLabels, paymentClassificationTone } from '../components/WorkspacePrimitives';

/**
 * Hiển thị lịch sử thanh toán; với SYSTEM_ADMIN sẽ hiển thị thêm bảng rà soát giao dịch cần xử lý và bàn giao bản quyền.
 */
export function ProviderOperationsScreen() {
  const isSystem = useAuth().user?.role === 'SYSTEM_ADMIN';
  const [showDeliveries, setShowDeliveries] = useState(false);
  const [searchParams] = useSearchParams();
  // Chuyển hướng các liên kết cũ có ?tab=integration hoặc ?view=integration sang route /provider/integration mới.
  if (searchParams.get('tab') === 'integration' || searchParams.get('view') === 'integration') {
    return <Navigate replace to="/provider/integration" />;
  }

  return (
    <div className="provider-operations-screen provider-workspace">
      <PageHeader
        title="Thanh toán & đối soát"
        description={isSystem
          ? 'Rà soát giao dịch cần xử lý, bàn giao bản quyền và lịch sử thanh toán.'
          : 'Đối chiếu giao dịch thanh toán và lịch sử ghi nhận.'}
      />
      {isSystem ? <PaymentReviewPanel /> : null}
      {isSystem ? (
        <>
          <Button onClick={() => setShowDeliveries(!showDeliveries)}>Bàn giao bản quyền</Button>
          {showDeliveries ? <ProviderDeliveryPanel scope="operations" canRetry /> : null}
        </>
      ) : null}
      {isSystem ? <h2>Lịch sử thanh toán</h2> : null}
      <Section className="provider-payment-history" title={!isSystem ? 'Lịch sử thanh toán' : undefined}>
        <PaymentHistorySection
          isSystem={isSystem}
          introCopy={
            !isSystem
              ? 'Đối chiếu giao dịch theo mã đơn, số tiền và thời gian ghi nhận. Liên hệ bộ phận hỗ trợ khi có giao dịch cần kiểm tra.'
              : undefined
          }
        />
      </Section>
    </div>
  );
}

import { PaymentHistorySection } from '../components/PaymentHistorySection';
import { PageHeader, Section } from '../components/WorkspacePrimitives';

export function SupportPaymentsScreen() {
  return (
    <div className="ops-screen ops-payments-screen">
      <PageHeader title="Lịch sử thanh toán" description="Tra cứu đơn hàng và giao dịch để hỗ trợ khách hàng đối chiếu thanh toán." />
      <Section ariaLabel="Lịch sử giao dịch thanh toán">
      <div className="ops-payment-history">
      <PaymentHistorySection
        filterLabels={{ search: 'Tìm dữ liệu vận hành', type: 'Lọc kết quả đối soát', range: 'Lọc khoảng thời gian' }}
        emptyDescription="Chưa có giao dịch thanh toán phù hợp."
        introCopy="Tra cứu giao dịch thanh toán chỉ đọc để hỗ trợ khách hàng đối chiếu mã đơn, số tiền và kết quả đối soát."
      />
      </div>
      </Section>
    </div>
  );
}

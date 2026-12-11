/**
 * Màn hình cấu hình tích hợp webhook của nhà cung cấp (tầng presentation).
 */
import { ProviderIntegrationPanel } from '../components/ProviderIntegrationPanel';
import { PageHeader } from '../components/WorkspacePrimitives';

/**
 * Bao bọc bảng cấu hình tích hợp webhook nhận và xác thực bản quyền tự động sau thanh toán.
 */
export function ProviderIntegrationScreen() {
  return (
    <div className="provider-integration-screen provider-workspace">
      <PageHeader
        title="Tích hợp"
        description="Cấu hình kết nối webhook nhận và xác thực bản quyền tự động sau thanh toán."
      />
      <ProviderIntegrationPanel />
    </div>
  );
}

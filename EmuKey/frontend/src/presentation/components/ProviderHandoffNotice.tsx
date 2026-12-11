/**
 * Tầng presentation: thông báo trạng thái bàn giao khóa bản quyền sang hệ thống nhà cung cấp.
 */
import { Alert } from 'antd';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { providerHandoffStatus } from '../../application/licenses/licenseQueries';

/** Hiển thị Alert tiến độ bàn giao bản quyền; trả về `null` nếu bản quyền không thuộc chế độ bàn giao nhà cung cấp. */
export function ProviderHandoffNotice({
  license,
}: {
  readonly license: LicenseProjectionDto;
}) {
  const progress = providerHandoffStatus(license);
  if (!progress) return null;
  return (
    <Alert
      className="provider-handoff-notice"
      showIcon
      type={progress.tone}
      title={progress.label}
      description={progress.description}
    />
  );
}

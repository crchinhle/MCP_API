/**
 * Tầng presentation: Các hàm tiện ích tạo đường dẫn điều hướng và chuẩn hóa thông tin hiển thị bản quyền
 * (số thiết bị đang dùng, số ngày còn lại, màu sắc trạng thái).
 */
import type { StatusTone } from '../../domain/workspace';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { formatDateVi } from '../formatters';

/**
 * Tạo đường dẫn trang xem thông tin chi tiết của một bản quyền.
 */
export function licenseInfoPath(licenseId: string) {
  return `/buyer/licenses/${encodeURIComponent(licenseId)}`;
}

/**
 * Tạo đường dẫn trang quản lý thiết bị và mã kích hoạt của bản quyền.
 */
export function licenseManagePath(licenseId: string) {
  return `${licenseInfoPath(licenseId)}/manage`;
}

/**
 * Tạo đường dẫn mở sẵn khu vực khôi phục mã (`?recover=1#ma`), kèm `recoveryCommand` nếu đang theo dõi lệnh xử lý.
 */
export function licenseRecoveryPath(licenseId: string, commandId?: string | null) {
  const params = new URLSearchParams({ recover: '1' });
  if (commandId) {
    params.set('recoveryLicense', licenseId);
    params.set('recoveryCommand', commandId);
  }
  return `${licenseManagePath(licenseId)}?${params}#ma`;
}

/**
 * Tính số thiết bị đang hoạt động trên hạn mức tối đa; trả về `'HANDOFF_PENDING'` nếu bản quyền
 * cấp theo cơ chế `PROVIDER_HANDOFF` nhưng nhà cung cấp chưa bàn giao xong (`DELIVERED`).
 */
export function licenseDeviceUsage(license: LicenseProjectionDto): { used: number; max: number } | 'HANDOFF_PENDING' {
  if (license.fulfillmentMode === 'PROVIDER_HANDOFF' && license.providerDeliveryStatus !== 'DELIVERED') {
    return 'HANDOFF_PENDING';
  }
  return { used: license.activeDeviceCount ?? 0, max: license.maxActiveDevices };
}

/**
 * Tính số ngày còn lại tới `expiresAt` (86.400.000 ms/ngày), làm tròn lên và chặn dưới ở `0` nếu đã hết hạn.
 */
export function licenseDaysRemaining(expiresAt: string) {
  const expiry = Date.parse(expiresAt);
  return Number.isFinite(expiry) ? Math.max(0, Math.ceil((expiry - Date.now()) / 86_400_000)) : 0;
}

/**
 * Định dạng mốc ngày của bản quyền sang chuỗi ngày tiếng Việt (`dd/MM/yyyy`).
 */
export function licenseDateLabel(value: string) {
  return formatDateVi(value);
}

/**
 * Ánh xạ trạng thái bản quyền (`ACTIVE`, `PENDING_ONCHAIN`, `SUSPENDED`, `EXPIRED`, `REVOKED`) sang `StatusTone` cho chip hiển thị.
 */
export function licenseStatusTone(status: string): StatusTone {
  if (status === 'ACTIVE') return 'success';
  if (status === 'PENDING_ONCHAIN' || status === 'SUSPENDED') return 'warning';
  if (status === 'EXPIRED' || status === 'REVOKED') return 'error';
  return 'neutral';
}

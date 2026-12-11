// Các selector thuần tính chỉ số tổng quan trang chủ khách hàng và lọc bản quyền sắp hết hạn ở tầng application.
import type { MobileLicense, MobileOrderSummary } from '../../infrastructure/api/client';

export interface BuyerHomeMetrics {
  readonly activeLicenses: number;
  readonly activeDevices: number | null;
  readonly licensesExpiringWithin30Days: number;
  readonly recentOrders: number;
}

type LicenseLike = Pick<MobileLicense, 'expiresAt'> &
  Partial<
    Pick<
      MobileLicense,
      | 'status'
      | 'fulfillmentMode'
      | 'providerDeliveryStatus'
      | 'activationKeyTrustStatus'
      | 'finality'
    >
  >;

/**
 * Kiểm tra một bản quyền có đang hoạt động hợp lệ tại thời điểm `now` hay không,
 * loại trừ bản quyền hết hạn, bị reorg/mất đồng bộ blockchain hoặc lỗi bàn giao nhà cung cấp.
 */
export function isLicenseActive(license: LicenseLike, now: Date): boolean {
  const status = license.status ?? 'ACTIVE';
  if (status !== 'ACTIVE') return false;
  const expiresAt = new Date(license.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) return false;
  if (license.activationKeyTrustStatus === 'UNTRUSTED_REORG') return false;
  if (license.finality === 'PROJECTION_STALE' || license.finality === 'REORGED') return false;
  if (license.fulfillmentMode === 'PROVIDER_HANDOFF' && license.providerDeliveryStatus === 'FAILED') {
    return false;
  }
  return true;
}

// Ngưỡng cảnh báo bản quyền sắp hết hạn (30 ngày tính bằng mili giây).
export const EXPIRING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Kiểm tra bản quyền đang hoạt động có hết hạn trong vòng 30 ngày tới kể từ `now` hay không.
 */
export function isLicenseExpiringWithin30Days(license: LicenseLike, now: Date): boolean {
  if (!isLicenseActive(license, now)) return false;
  const start = now.getTime();
  const expiresAt = new Date(license.expiresAt).getTime();
  return Number.isFinite(expiresAt) && expiresAt > start && expiresAt <= start + EXPIRING_WINDOW_MS;
}

/**
 * Tổng hợp số liệu hiển thị trên màn hình chủ khách hàng (bản quyền hoạt động, thiết bị, sắp hết hạn, đơn gần đây).
 */
export function selectBuyerHomeMetrics(
  orders: readonly Pick<MobileOrderSummary, 'id'>[],
  licenses: readonly (LicenseLike & Pick<MobileLicense, 'activeDeviceCount'>)[],
  now: Date,
): BuyerHomeMetrics {
  const activeLicenses = licenses.filter((license) => isLicenseActive(license, now));
  const expiringLicenses = activeLicenses.filter((license) =>
    isLicenseExpiringWithin30Days(license, now),
  );

  return {
    activeLicenses: activeLicenses.length,
    // Trả về null nếu có bản quyền bàn giao nhà cung cấp hoặc số thiết bị không hợp lệ vì hệ thống không đếm chính xác được.
    activeDevices: activeLicenses.some(
      (license) =>
        license.fulfillmentMode === 'PROVIDER_HANDOFF' ||
        !Number.isFinite(license.activeDeviceCount) ||
        license.activeDeviceCount < 0,
    )
      ? null
      : activeLicenses.reduce((total, license) => total + license.activeDeviceCount, 0),
    licensesExpiringWithin30Days: expiringLicenses.length,
    recentOrders: orders.length,
  };
}

/**
 * Lọc các bản quyền sắp hết hạn trong 30 ngày và sắp xếp tăng dần theo thời điểm hết hạn.
 */
export function selectExpiringLicenses<T extends LicenseLike>(
  licenses: readonly T[],
  now: Date,
): T[] {
  return licenses
    .filter((license) => isLicenseExpiringWithin30Days(license, now))
    .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
}

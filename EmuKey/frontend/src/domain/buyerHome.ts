/**
 * Tầng domain (buyerHome): các hàm thuần tính toán chỉ số tổng quan trang chủ khách hàng
 * (bản quyền đang hoạt động, thiết bị đang dùng, bản quyền sắp hết hạn trong 30 ngày).
 */
import type { LicenseProjectionDto, OrderDto } from '../infrastructure/api/generated';

export interface BuyerHomeMetrics {
  readonly activeLicenses: number;
  readonly activeDevices: number | null;
  readonly licensesExpiringWithin30Days: number;
  readonly recentOrders: number;
}

/**
 * Xác định bản quyền còn hiệu lực thực sự tại thời điểm `now`: trạng thái `ACTIVE`, chưa quá `expiresAt`,
 * không bị reorg/stale trên blockchain và không ở trạng thái bàn giao nhà cung cấp thất bại (`FAILED`).
 */
export function isLicenseActive(
  license: Pick<LicenseProjectionDto, 'expiresAt'> &
    Partial<Pick<LicenseProjectionDto, 'status' | 'fulfillmentMode' | 'providerDeliveryStatus' | 'activationKeyTrustStatus' | 'finality'>>,
  now: Date,
): boolean {
  const status = license.status ?? 'ACTIVE';
  if (status !== 'ACTIVE') return false;
  const expiresAt = new Date(license.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) return false;
  if (license.activationKeyTrustStatus === 'UNTRUSTED_REORG') return false;
  if (license.finality === 'PROJECTION_STALE' || license.finality === 'REORGED') return false;
  if (license.fulfillmentMode === 'PROVIDER_HANDOFF' && license.providerDeliveryStatus === 'FAILED') return false;
  return true;
}

/**
 * Tổng hợp bộ chỉ số cho màn hình tổng quan khách hàng; trả `activeDevices = null` khi có bản quyền
 * `PROVIDER_HANDOFF` hoặc số đếm thiết bị chưa xác định để tránh hiển thị tổng sai lệch.
 */
export function selectBuyerHomeMetrics(
  orders: readonly Pick<OrderDto, 'id'>[],
  licenses: readonly (Pick<LicenseProjectionDto, 'expiresAt' | 'activeDeviceCount'> &
    Partial<Pick<LicenseProjectionDto, 'status' | 'fulfillmentMode' | 'providerDeliveryStatus' | 'activationKeyTrustStatus' | 'finality'>>)[],
  now: Date,
): BuyerHomeMetrics {
  const start = now.getTime();
  const end = start + 30 * 24 * 60 * 60 * 1000;

  const activeLicenses = licenses.filter((license) => isLicenseActive(license, now));

  const expiringLicenses = activeLicenses.filter((license) => {
    const expiresAt = new Date(license.expiresAt).getTime();
    return Number.isFinite(expiresAt) && expiresAt > start && expiresAt <= end;
  });

  return {
    activeLicenses: activeLicenses.length,
    activeDevices: activeLicenses.some((license) =>
      license.fulfillmentMode === 'PROVIDER_HANDOFF' ||
      !Number.isFinite(license.activeDeviceCount) || license.activeDeviceCount < 0,
    ) ? null : activeLicenses.reduce((total, license) => total + license.activeDeviceCount, 0),
    licensesExpiringWithin30Days: expiringLicenses.length,
    recentOrders: orders.length,
  };
}

/** Lọc các bản quyền đang hoạt động sẽ hết hạn trong vòng 30 ngày tới và sắp xếp tăng dần theo `expiresAt`. */
export function selectExpiringLicenses<
  T extends Pick<LicenseProjectionDto, 'expiresAt'> &
    Partial<Pick<LicenseProjectionDto, 'status' | 'fulfillmentMode' | 'providerDeliveryStatus' | 'activationKeyTrustStatus' | 'finality'>>,
>(licenses: readonly T[], now: Date): T[] {
  const start = now.getTime();
  const end = start + 30 * 24 * 60 * 60 * 1000;
  return licenses
    .filter((license) => {
      if (!isLicenseActive(license, now)) return false;
      const expiresAt = new Date(license.expiresAt).getTime();
      return Number.isFinite(expiresAt) && expiresAt > start && expiresAt <= end;
    })
    .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
}

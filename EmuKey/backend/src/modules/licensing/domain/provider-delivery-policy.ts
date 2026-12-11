// Tập trung quy tắc công bố khóa, kiểm tra biên nhận và giãn thời gian retry.
export type FulfillmentMode = 'LEGACY_DEVICE' | 'PROVIDER_HANDOFF';

export interface ProviderReceipt {
  deliveryId: string;
  licenseId: string;
  revision: number;
  receiptId: string;
  result: 'ACCEPTED';
}

export interface ProviderRegisteredDevice {
  id: string;
  registeredAt: string;
  deviceName?: string | null;
  lastSeenAt?: string | null;
}

export interface ProviderKeyActivation {
  licenseId: string;
  keyVersion: number;
  firstActivatedAt: string | null;
  trackingComplete: boolean | null;
  activeDevices: number | null;
  revision: number | null;
  devices?: ProviderRegisteredDevice[];
}

export interface ProviderLicenseMessage {
  schemaVersion: 1;
  deliveryId: string;
  eventType: string;
  revision: number;
  providerId: string;
  productId: string;
  licenseId: string;
  publicLicenseId: string;
  keyVersion: number;
  licenseKey: string;
  plan: {
    id: string;
    version: number;
    name?: string;
    entitlements: Record<string, unknown>;
    maxDevices: number;
  };
  periodStart: string;
  expiresAt: string;
  status: string;
  usable: boolean;
}

/** Kiểm tra trạng thái và phiên bản cần thiết trước khi cho khách nhận khóa. */
export function canReceiveProviderKey(
  license: {
    status: string;
    trust: string;
    expiresAt: Date;
    revision: number;
    acceptedRevision: number | null;
  },
  now = new Date(),
): boolean {
  return (
    license.status === 'ACTIVE' &&
    license.trust === 'TRUSTED' &&
    license.expiresAt > now &&
    license.revision > 0 &&
    license.acceptedRevision === license.revision
  );
}

/** Xác minh biên nhận phản ánh đúng thông điệp giao license đã gửi. */
export function validProviderReceipt(
  value: unknown,
  expected: Pick<ProviderReceipt, 'deliveryId' | 'licenseId' | 'revision'>,
): value is ProviderReceipt {
  if (!value || typeof value !== 'object') return false;
  const receipt = value as Record<string, unknown>;
  return (
    receipt.result === 'ACCEPTED' &&
    receipt.deliveryId === expected.deliveryId &&
    receipt.licenseId === expected.licenseId &&
    receipt.revision === expected.revision &&
    typeof receipt.receiptId === 'string' &&
    receipt.receiptId.length > 0 &&
    receipt.receiptId.length <= 200
  );
}

/** Tính backoff cho các lần giao còn có thể thử lại. */
export function deliveryRetryDelay(
  attempt: number,
  jitter = Math.random(),
): number | null {
  // Thêm jitter vào backoff để các lần giao lỗi không cùng quay lại hàng đợi một lúc.
  const delay = [
    5_000, 30_000, 120_000, 600_000, 1_800_000, 7_200_000, 21_600_000,
  ][attempt - 1];
  return delay === undefined
    ? null
    : Math.round(delay * (0.8 + Math.max(0, Math.min(1, jitter)) * 0.4));
}

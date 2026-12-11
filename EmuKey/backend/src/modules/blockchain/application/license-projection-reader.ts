// Interface công khai của module blockchain cho module Licensing đọc trạng thái license
// đã được chiếu (projection) từ sự kiện on-chain, không truy cập thẳng repository.

/** Ảnh chụp quyền sử dụng của một license trên một thiết bị, dùng khi kiểm tra/kích hoạt. */
export interface EntitlementContext {
  bindingGeneration: number;
  deviceStatus: string;
  entitlementVersion: number;
  entitlements: Record<string, unknown>;
  expiresAt: Date;
  licenseFinality: string;
  keyVersion: number;
  status: string;
}

/** Published canonical projection queries consumed by Licensing. */
export abstract class LicenseProjectionReader {
  /** Trả về quyền lợi hiện tại của license trên thiết bị, hoặc null nếu không tìm thấy. */
  abstract entitlementContext(licenseId: string, deviceId: string): Promise<EntitlementContext | null>;
}

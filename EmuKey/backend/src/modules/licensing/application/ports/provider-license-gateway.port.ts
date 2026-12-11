// Khai báo ranh giới gửi thông điệp license đến hệ thống nhà cung cấp.
/** Outbound HTTPS boundary; no HTTP client or DNS types escape this contract. */
/** Tách chính sách giao khóa khỏi cơ chế kiểm tra URL và gọi HTTP. */
export interface ProviderLicenseGatewayPort {
  /** Kiểm tra cấu hình đích trước khi sử dụng. */
  validateEndpoint(endpoint: string): void;
  /** Gửi thông điệp giao license và chờ biên nhận từ hệ thống đích. */
  send(
    endpoint: string,
    token: string,
    body: unknown,
    deliveryId: string,
  ): Promise<unknown>;
}

/** Mang thông tin lỗi kết nối và điều kiện retry về worker. */
export class ProviderTransportError extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
    readonly retryAfterMs?: number,
  ) {
    super(code);
  }
}

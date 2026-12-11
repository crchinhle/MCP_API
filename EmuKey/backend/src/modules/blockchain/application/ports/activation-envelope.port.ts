// Định nghĩa hợp đồng lưu ngắn hạn khóa kích hoạt cho luồng bàn giao.
import type { Hex } from 'viem';

export const ACTIVATION_ENVELOPE = Symbol('ACTIVATION_ENVELOPE');

export interface ActivationEnvelopeData {
  commandId: string;
  commitment: Hex;
  keyVersion: number;
  licenseId: string;
  secret: Hex;
}

/** Tách dịch vụ license khỏi cách lưu và mã hóa envelope. */
export interface ActivationEnvelopePort {
  /** Đọc thời gian envelope còn hiệu lực. */
  remainingTtl(commandId: string): Promise<number>;
  /** Loại bỏ envelope sau khi luồng bàn giao không còn cần đến. */
  consume(commandId: string): Promise<ActivationEnvelopeData | null>;
  /** Kiểm tra envelope của lệnh vẫn còn trong kho tạm. */
  exists(commandId: string): Promise<boolean>;
  /** Đọc dữ liệu bàn giao còn hiệu lực theo ID lệnh. */
  read(commandId: string): Promise<ActivationEnvelopeData | null>;
  /** Chuẩn bị envelope có thời hạn cho lệnh phát hành hoặc xoay khóa. */
  prepare(data: ActivationEnvelopeData, ttlSeconds: number): Promise<void>;
}

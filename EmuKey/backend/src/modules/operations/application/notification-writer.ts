// Interface công khai của module operations để module khác ghi/hủy thông báo
// trong cùng transaction nghiệp vụ của chúng (không truy cập thẳng repository).
import type { PoolClient } from 'pg';
import type { NotificationCreateInput, NotificationRecord } from './notification.service.js';

/** Published transactional interface. The caller owns commit/rollback. */
export abstract class NotificationWriter {
  /** Tạo thông báo + bản ghi gửi đi; idempotent theo (userId, eventKey) nên gọi lại không sinh bản trùng. */
  abstract enqueueInTransaction(client: PoolClient, input: NotificationCreateInput): Promise<NotificationRecord>;
  /** Ẩn thông báo và hủy các lượt gửi chưa hoàn tất gắn với một sự kiện blockchain (ví dụ sự kiện bị reorg). */
  abstract invalidateChainEventInTransaction(client: PoolClient, eventId: string): Promise<void>;
  /** Hủy nhắc hết hạn cũ của license khi hạn dùng/trạng thái đã đổi (gia hạn, thu hồi...). */
  abstract invalidateLicenseRemindersInTransaction(client: PoolClient, licenseId: string): Promise<void>;
}

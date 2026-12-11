// Lưu hộp thư, token push và vòng đời lượt gửi trong PostgreSQL.
import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { cursorTimestampKey } from '../../../platform/http/cursor-pagination.js';
import { Pool, type PoolClient } from 'pg';

import type { InboxNotificationWriter, NotificationCreateInput, NotificationRecord } from '../application/notification.service.js';
import { withTransaction } from '../../../platform/database/with-transaction.js';
import { insertNotificationsBatch, type NotificationInsert } from './notification-batch-writer.js';
import { mapNotification } from '../presentation/notification.dto.js';

interface NotificationRow {
  id: unknown;
  title: unknown;
  content: unknown;
  is_read: unknown;
  created_at: unknown;
  read_at: unknown;
  type: unknown;
  data: unknown;
}

const uuidPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const chainEventId = "n.data->>'chainEventId'";
const licenseId = "n.data->>'licenseId'";
const notificationIsCurrent = `
  (n.type = 'LICENSE_STATUS_RECHECK' OR NOT (n.data ? 'chainEventId') OR EXISTS (
    SELECT 1 FROM chain_events ce
    WHERE ce.id = CASE WHEN ${chainEventId} ~* '${uuidPattern}' THEN (${chainEventId})::uuid END
      AND ce.finality_status = 'CONFIRMED' AND ce.block_hash = n.data->>'canonicalBlockHash'
      AND ce.reorg_count::text = n.data->>'reorgCount'))
  AND (n.type <> 'LICENSE_EXPIRING' OR EXISTS (
    SELECT 1 FROM licenses l JOIN chain_events ce ON ce.id = l.last_applied_chain_event_id
    WHERE l.id = CASE WHEN ${licenseId} ~* '${uuidPattern}' THEN (${licenseId})::uuid END
      AND l.status = 'ACTIVE' AND ce.finality_status = 'CONFIRMED'
      AND l.expires_at > statement_timestamp() AND l.expires_at = (n.data->>'expiresAt')::timestamptz))`;
const tokenIsCurrent = `t.status='ACTIVE' AND t.provider='FCM'
  AND t.user_id=n.user_id AND t.generation=d.token_generation`;
const deliveryTargetIsCurrent = `d.channel='EMAIL' OR (${tokenIsCurrent})`;

// The changed-token CTE supplies the new generation in the same statement as
// cancellation. Another registration cannot race between those writes.
const cancelChangedTokenDeliveries = `
  UPDATE notification_deliveries d SET delivery_status='CANCELLED',
    lease_owner=NULL, lease_expires_at=NULL, next_attempt_at=NULL, updated_at=now()
  FROM changed t, notifications n
  WHERE d.push_token_id = t.id AND d.notification_id = n.id
    AND d.delivery_status IN ('PENDING', 'RETRYABLE_FAILED')
    AND NOT (${tokenIsCurrent})`;

interface SweepCursor { created_at: string; id: string }

/** Lưu hộp thư, token push và vòng đời lượt gửi trong PostgreSQL. */
export class NotificationRepository implements InboxNotificationWriter {
  constructor(private readonly pool: Pool) {}

  /** Vô hiệu hóa thông báo của sự kiện chain trong transaction hiện tại. */
  async invalidateChainEventInTransaction(client: PoolClient, eventId: string): Promise<void> {
    await client.query(`UPDATE notifications SET inbox_visible=false,updated_at=statement_timestamp()
      WHERE type <> 'LICENSE_STATUS_RECHECK' AND data->>'chainEventId' = $1`, [eventId]);
    await client.query(`UPDATE notification_deliveries d SET delivery_status='CANCELLED',lease_owner=NULL,
      lease_expires_at=NULL,next_attempt_at=NULL,updated_at=statement_timestamp()
      FROM notifications n WHERE d.notification_id=n.id AND n.type <> 'LICENSE_STATUS_RECHECK'
      AND n.data->>'chainEventId' = $1 AND d.delivery_status IN ('PENDING','RETRYABLE_FAILED')`, [eventId]);
  }

  /** Hủy nhắc hết hạn cũ của license trong transaction hiện tại. */
  async invalidateLicenseRemindersInTransaction(client: PoolClient, licenseId: string): Promise<void> {
    await client.query(`UPDATE notifications n SET inbox_visible=false,updated_at=statement_timestamp()
      WHERE n.type = 'LICENSE_EXPIRING' AND n.data->>'licenseId' = $1 AND NOT EXISTS(
        SELECT 1 FROM licenses l JOIN chain_events ce ON ce.id=l.last_applied_chain_event_id
        WHERE l.id=$1::uuid AND l.status='ACTIVE' AND ce.finality_status='CONFIRMED'
        AND l.expires_at>statement_timestamp() AND l.expires_at=(n.data->>'expiresAt')::timestamptz)`, [licenseId]);
    await client.query(`UPDATE notification_deliveries d SET delivery_status='CANCELLED',lease_owner=NULL,
      lease_expires_at=NULL,next_attempt_at=NULL,updated_at=statement_timestamp()
      FROM notifications n WHERE d.notification_id=n.id AND n.type = 'LICENSE_EXPIRING'
      AND n.data->>'licenseId' = $1 AND NOT n.inbox_visible AND d.delivery_status IN ('PENDING','RETRYABLE_FAILED')`, [licenseId]);
  }

  /** Đọc một thông báo theo cả ID và chủ hộp thư. */
  async find(userId:string,id:string) {
    const result=await this.pool.query<NotificationRow>(`SELECT id,type,title,content,(read_at IS NOT NULL) AS is_read,
      created_at,read_at,data FROM notifications WHERE user_id=$1 AND id=$2 AND inbox_visible`,[userId,id]);
    return result.rows[0]?mapNotification(result.rows[0]):null;
  }

  /** Ghi thông báo và dữ liệu gửi trong transaction của bên gọi. */
  async enqueueInTransaction(client: PoolClient, input: NotificationCreateInput): Promise<NotificationRecord> {
    // Lock the logical event so retries never add devices registered after its creation.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`notification:${input.userId}:${input.eventKey}`]);
    const existing = await client.query<NotificationRecord>(`SELECT id, (read_at IS NOT NULL) AS "isRead" FROM notifications WHERE user_id=$1 AND event_key=$2`, [input.userId, input.eventKey]);
    if (existing.rows[0]) {
      if (input.type === 'LICENSE_EXPIRING') await client.query(
        "UPDATE notifications SET inbox_visible=true,updated_at=statement_timestamp() WHERE id=$1 AND NOT inbox_visible", [existing.rows[0].id]);
      return existing.rows[0];
    }
    const result = await client.query<NotificationRecord>(
      `INSERT INTO notifications (user_id, event_key, type, title, content, data, inbox_visible)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, user_id AS "userId", FALSE AS "isRead"`,
      [input.userId, input.eventKey, input.type, input.title, input.content, JSON.stringify(input.data), input.channel !== 'EMAIL'],
    );
    const notification = result.rows[0]!;
    if (input.channel === 'EMAIL') {
      await client.query(`INSERT INTO notification_deliveries (notification_id,channel,destination_key)
        SELECT $1,'EMAIL',email FROM users WHERE id=$2`, [notification.id,input.userId]);
    } else {
      await client.query(`INSERT INTO notification_deliveries (notification_id,channel,push_token_id,token_generation,destination_key)
        SELECT $1,'PUSH',id,generation,id::text || ':' || generation FROM mobile_push_tokens
        WHERE user_id=$2 AND status='ACTIVE' AND provider='FCM'`, [notification.id,input.userId]);
    }
    return notification;
  }

  /** Ghi một lô thông báo hộp thư trong transaction của bên gọi. */
  async enqueueInboxBatchInTransaction(
    client: PoolClient,
    inputs: Array<Omit<NotificationCreateInput, 'channel'>>,
  ): Promise<void> {
    if (!inputs.length) return;
    const lockKey = (userId: string, eventKey: string) => `notification:${userId}:${eventKey}`;
    const pending = new Map<string, NotificationInsert>();
    for (const input of inputs) {
      const key = lockKey(input.userId, input.eventKey);
      if (!pending.has(key)) pending.set(key, { ...input, inboxVisible: true });
    }
    const rows = [...pending.values()];
    // Share the single-writer locks, then read committed events in a new statement.
    await client.query(
      `SELECT pg_advisory_xact_lock(lock_id)
       FROM (SELECT DISTINCT hashtextextended(key, 0) AS lock_id FROM unnest($1::text[]) AS keys(key)) locks
       ORDER BY lock_id`,
      [[...pending.keys()]],
    );
    const existing = await client.query<{ id: string; user_id: string; event_key: string; inbox_visible: boolean }>(
      `SELECT n.id, n.user_id, n.event_key, n.inbox_visible
       FROM unnest($1::uuid[], $2::text[]) AS keys(user_id, event_key)
       JOIN notifications n USING (user_id, event_key)`,
      [rows.map((row) => row.userId), rows.map((row) => row.eventKey)],
    );
    const restoreIds: string[] = [];
    for (const row of existing.rows) {
      const key = lockKey(row.user_id, row.event_key);
      if (!row.inbox_visible && pending.get(key)?.type === 'LICENSE_EXPIRING') restoreIds.push(row.id);
      pending.delete(key);
    }
    if (restoreIds.length) {
      await client.query(
        `UPDATE notifications SET inbox_visible = true, updated_at = statement_timestamp()
         WHERE id = ANY($1::uuid[]) AND NOT inbox_visible`,
        [restoreIds],
      );
    }
    const inserted = await insertNotificationsBatch(client, [...pending.values()]);
    if (inserted.length) {
      // Ghi dữ liệu và các tham chiếu liên quan trong cùng câu lệnh.
      await client.query(
        `INSERT INTO notification_deliveries (notification_id, channel, push_token_id, token_generation, destination_key)
         SELECT n.id, 'PUSH', t.id, t.generation, t.id::text || ':' || t.generation
         FROM unnest($1::uuid[], $2::uuid[]) AS n(id, user_id)
         JOIN mobile_push_tokens t USING (user_id)
         WHERE t.status = 'ACTIVE' AND t.provider = 'FCM'`,
        [inserted.map((row) => row.id), inserted.map((row) => row.userId)],
      );
    }
  }

  /** Mở transaction để lưu thông báo và dữ liệu gửi liên quan. */
  create(input: NotificationCreateInput): Promise<NotificationRecord> {
    return withTransaction(this.pool, (client) => this.enqueueInTransaction(client, input));
  }

  /** Đọc một trang hộp thư cùng số thông báo chưa đọc. */
  async list(userId: string, options: { cursor?: string; limit: number }): Promise<{ items: ReturnType<typeof mapNotification>[]; nextCursor: string | null; unreadCount: number }> {
    const values: unknown[] = [userId];
    let cursorClause = '';
    if (options.cursor) {
      const invalid = () => new BadRequestException({ code: 'INVALID_PAGINATION' });
      let decoded: { createdAt?: unknown; id?: unknown } | null;
      try {
        decoded = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8')) as typeof decoded;
      } catch {
        throw invalid();
      }
      if (typeof decoded?.createdAt !== 'string' || typeof decoded.id !== 'string' ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(decoded.id)) {
        throw invalid();
      }

      // Old cursors stored JS milliseconds. Recover their exact timestamp from
      // the owned row; new cursors carry PostgreSQL microseconds themselves.
      const legacy = /\.\d{3}Z$/.test(decoded.createdAt);
      const key = legacy ? `${decoded.createdAt.slice(0, -1)}000Z` : decoded.createdAt;
      values.push(cursorTimestampKey({ k: key, id: decoded.id }), decoded.id);
      const timestamp = legacy
        ? "COALESCE((SELECT cursor_row.created_at FROM notifications cursor_row WHERE cursor_row.id=$3::uuid AND cursor_row.user_id=$1), $2::timestamptz)"
        : '$2::timestamptz';
      cursorClause = ` AND (created_at, id) < (${timestamp}, $3::uuid)`;
    }
    values.push(options.limit + 1);
    const result = await this.pool.query<NotificationRow & { cursor_created_at: string }>(
      `SELECT id, user_id, event_key, type, title, content, data, (read_at IS NOT NULL) AS is_read, created_at, read_at,
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
       FROM notifications WHERE user_id = $1 AND inbox_visible${cursorClause}
       ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values,
    );
    const hasMore = result.rows.length > options.limit;
    const rows = hasMore ? result.rows.slice(0, options.limit) : result.rows;
    const last = rows.at(-1);
    const nextCursor = hasMore && last
      ? Buffer.from(JSON.stringify({ createdAt: String(last.cursor_created_at), id: String(last.id) })).toString('base64url')
      : null;
    // Keep the first-page count exact and bound the count on continuation pages.
    const count = await this.pool.query<{ unread_count: string }>(
      `SELECT count(*) AS unread_count FROM (
        SELECT 1 FROM notifications WHERE user_id=$1 AND inbox_visible AND read_at IS NULL
        ${options.cursor ? 'LIMIT 1000' : ''}
      ) unread`, [userId],
    );
    return { items: rows.map(mapNotification), nextCursor, unreadCount: Number(count.rows[0]?.unread_count ?? 0) };
  }

  /** Đánh dấu đã đọc cho thông báo thuộc người dùng hiện tại. */
  async markRead(userId: string, notificationId: string): Promise<ReturnType<typeof mapNotification> | null> {
    const result = await this.pool.query<NotificationRow>(
      `UPDATE notifications SET read_at = COALESCE(read_at, now()), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND inbox_visible RETURNING id, type, title, content, (read_at IS NOT NULL) AS is_read, created_at, read_at, data`,
      [notificationId, userId],
    );
    return result.rows[0] ? mapNotification(result.rows[0]) : null;
  }

  /** Gắn token nhận push với tài khoản hiện tại. */
  async registerPushToken(userId: string, token: string, provider: 'FCM' | 'EXPO') {
    // Xử lý trùng khóa ngay trong câu ghi để các lần gửi lại không tạo thêm bản ghi.
    const result = await this.pool.query<NotificationRecord>(
      `WITH changed AS (INSERT INTO mobile_push_tokens (user_id, token, provider, status, last_seen_at, invalidated_at)
       VALUES ($1, $2, $3, 'ACTIVE', now(), NULL)
        ON CONFLICT (token) DO UPDATE SET provider = EXCLUDED.provider,
          user_id = EXCLUDED.user_id,
          generation = mobile_push_tokens.generation + CASE WHEN mobile_push_tokens.user_id <> EXCLUDED.user_id OR mobile_push_tokens.status <> 'ACTIVE'
            OR mobile_push_tokens.provider <> EXCLUDED.provider THEN 1 ELSE 0 END,
          status = 'ACTIVE', last_seen_at = now(), invalidated_at = NULL, updated_at = now()
       RETURNING id, provider, status, last_seen_at, user_id, generation
      ), cancelled AS (${cancelChangedTokenDeliveries})
      SELECT id, provider, status, last_seen_at FROM changed`,
      [userId, token, provider],
    );
    return result.rows[0]!;
  }

  /** Hủy đăng ký token push trong phạm vi tài khoản hiện tại. */
  async unregisterPushToken(userId: string, token: string) {
    // Chỉ cập nhật các bản ghi còn thỏa điều kiện trạng thái và phạm vi truy vấn.
    const result = await this.pool.query<NotificationRecord>(
      `WITH changed AS (UPDATE mobile_push_tokens SET status = 'INVALID', generation = generation + 1, invalidated_at = now(), updated_at = now()
       WHERE user_id = $1 AND token = $2
       RETURNING id, status, invalidated_at, provider, user_id, generation
      ), cancelled AS (${cancelChangedTokenDeliveries})
      SELECT id, status, invalidated_at FROM changed`,
      [userId, token],
    );
    return result.rows[0] ?? null;
  }

  /** Vô hiệu hóa đúng thế hệ token đã bị nhà cung cấp từ chối. */
  async invalidatePushToken(token: string, generation: number): Promise<void> {
    await this.pool.query(`WITH changed AS (UPDATE mobile_push_tokens SET status = 'INVALID', generation = generation + 1, invalidated_at = now(), updated_at = now() WHERE token = $1 AND generation = $2 RETURNING id, status, provider, user_id, generation
      ) ${cancelChangedTokenDeliveries}`, [token, generation]);
  }

  /** Đếm hội thoại hỗ trợ và lượt gửi theo trạng thái vận hành. */
  async healthSummary(): Promise<{ conversations: { supportActive: number; waitingSupport: number }; notifications: { deadLetter: number; pending: number; retryableFailed: number } }> {
    const result = await this.pool.query<{ waiting_support: string; support_active: string; notification_pending: string; notification_retryable: string; notification_dead_letter: string }>(
      `SELECT
         (SELECT count(*) FROM conversations WHERE status = 'WAITING_SUPPORT') AS waiting_support,
         (SELECT count(*) FROM conversations WHERE status = 'SUPPORT_ACTIVE') AS support_active,
         (SELECT count(*) FROM notification_deliveries WHERE delivery_status = 'PENDING') AS notification_pending,
         (SELECT count(*) FROM notification_deliveries WHERE delivery_status = 'RETRYABLE_FAILED') AS notification_retryable,
         (SELECT count(*) FROM notification_deliveries WHERE delivery_status = 'DEAD_LETTER') AS notification_dead_letter`,
    );
    const row = result.rows[0]!;
    return {
      conversations: { supportActive: Number(row.support_active), waitingSupport: Number(row.waiting_support) },
      notifications: { deadLetter: Number(row.notification_dead_letter), pending: Number(row.notification_pending), retryableFailed: Number(row.notification_retryable) },
    };
  }

  /** Quét lượt gửi cần khôi phục và trả cursor để tiếp tục theo lô. */
  async sweepStaleDeliveries(cursor?: SweepCursor): Promise<SweepCursor | undefined> {
    const batchSize = 500;
    // Khóa các hàng được chọn và bỏ qua hàng đang khóa để các worker xử lý song song.
    const page = await this.pool.query<SweepCursor>(`WITH page AS MATERIALIZED (
      SELECT d.id, d.created_at FROM notification_deliveries d
      WHERE d.delivery_status IN ('PENDING', 'RETRYABLE_FAILED')
      ${cursor ? 'AND (d.created_at, d.id) > ($1::timestamptz, $2::uuid)' : ''}
      ORDER BY d.created_at, d.id LIMIT ${batchSize}
    ), stale AS (
      SELECT d.id FROM page p JOIN notification_deliveries d ON d.id=p.id
      JOIN notifications n ON n.id=d.notification_id
      LEFT JOIN mobile_push_tokens t ON t.id=d.push_token_id
      WHERE d.delivery_status IN ('PENDING', 'RETRYABLE_FAILED')
        AND ((${notificationIsCurrent}) AND (${deliveryTargetIsCurrent})) IS NOT TRUE
      FOR UPDATE OF d SKIP LOCKED
    ), cancelled AS (
      UPDATE notification_deliveries d SET delivery_status='CANCELLED',
        lease_owner=NULL, lease_expires_at=NULL, next_attempt_at=NULL, updated_at=now()
      FROM stale WHERE d.id=stale.id
    )
    SELECT id, created_at::text FROM page ORDER BY page.created_at, page.id
    OFFSET ${batchSize - 1} LIMIT 1`, cursor ? [cursor.created_at, cursor.id] : []);
    return page.rows[0];
  }

  /** Kiểm tra lượt gửi còn hợp lệ trước khi gọi adapter. */
  async deliveryIsCurrent(notificationId:string, claim?: { id: string; leaseOwner: string }):Promise<boolean> {
    const result=await this.pool.query(`SELECT 1 FROM notifications n WHERE n.id=$1
      AND (${notificationIsCurrent})
      AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM notification_deliveries d
        LEFT JOIN mobile_push_tokens t ON t.id=d.push_token_id
        WHERE d.id=$2 AND d.notification_id=n.id AND d.lease_owner=$3
          AND d.delivery_status='RETRYABLE_FAILED' AND d.lease_expires_at>clock_timestamp()
          AND (${deliveryTargetIsCurrent})))`,
      [notificationId, claim?.id ?? null, claim?.leaseOwner ?? null]);
    return result.rows.length>0;
  }

  /** Hủy lượt gửi nếu worker vẫn giữ lease tương ứng. */
  async cancelDelivery(id: string, leaseOwner: string): Promise<void> {
    // The pre-send check can fail on expiry. Cancel only while this claim token still owns the row.
    await this.pool.query(`UPDATE notification_deliveries SET delivery_status='CANCELLED',lease_owner=NULL,lease_expires_at=NULL,
      next_attempt_at=NULL,updated_at=now() WHERE id=$1 AND lease_owner=$2 AND delivery_status='RETRYABLE_FAILED'`,
    [id, leaseOwner]);
  }

  /** Ghi thông báo nhắc hết hạn cho license đến kỳ. */
  async createExpiryReminders():Promise<number> {
    return withTransaction(this.pool, async (client) => {
      const rows=await client.query<{id:string;customer_user_id:string;expires_at:Date;days:number}>(`SELECT l.id,l.customer_user_id,l.expires_at,m.days
        FROM licenses l CROSS JOIN (VALUES(7),(1)) m(days)
        JOIN chain_events ce ON ce.id=l.last_applied_chain_event_id AND ce.finality_status='CONFIRMED'
        WHERE l.status='ACTIVE' AND l.expires_at>statement_timestamp()
          AND l.expires_at<=statement_timestamp()+m.days*interval '1 day'
          AND (m.days=1 OR l.expires_at>statement_timestamp()+interval '1 day')
          AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.user_id=l.customer_user_id AND n.inbox_visible
            AND n.event_key='expiry:'||l.id::text||':'||to_char(l.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')||':'||m.days::text)
        ORDER BY l.expires_at,l.id LIMIT 1000 FOR SHARE OF l SKIP LOCKED`);
      await this.enqueueInboxBatchInTransaction(client, rows.rows.map((row) => {
        const expiresAt = row.expires_at.toISOString();
        return {
          type: 'LICENSE_EXPIRING', title: 'Bản quyền sắp hết hạn',
          content: `Bản quyền còn không quá ${row.days} ngày. Mở bản quyền để gia hạn.`,
          userId: row.customer_user_id, eventKey: `expiry:${row.id}:${expiresAt}:${row.days}`,
          data: { licenseId: row.id, expiresAt },
        };
      }));
      return rows.rows.length;
    });
  }

  /** Nhận lượt gửi kế tiếp bằng lease riêng của worker. */
  async claimNext(workerId: string, leaseSeconds = 300) {
    // A BullMQ job may be redelivered with the same ID after a stalled worker.
    // Each database claim needs its own fencing token, not just a worker label.
    const leaseOwner = `CLAIMED_BY:${workerId.slice(0, 130)}:${randomUUID()}`;
    // Khóa các hàng được chọn và bỏ qua hàng đang khóa để các worker xử lý song song.
    const result = await this.pool.query<NotificationRecord & { leaseOwner: string; notificationId: string; tokenGeneration: number; attemptCount: number; channel: 'EMAIL' | 'PUSH'; eventKey: string; title: string; content: string; data: Record<string, unknown>; type: string; userId: string; email: string; pushToken: string | null }>(
      `WITH candidate AS (
        SELECT d.id FROM notification_deliveries d
        WHERE d.delivery_status IN ('PENDING', 'RETRYABLE_FAILED')
          AND (d.next_attempt_at IS NULL OR d.next_attempt_at<=now())
          AND (d.lease_expires_at IS NULL OR d.lease_expires_at<=now())
        ORDER BY d.created_at, d.id LIMIT 1 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE notification_deliveries d SET delivery_status='RETRYABLE_FAILED',attempt_count=attempt_count+1,
          lease_owner=$1,lease_expires_at=now()+($2*interval '1 second'),updated_at=now()
        FROM candidate c WHERE d.id=c.id RETURNING d.*
      ) SELECT d.id,d.lease_owner AS "leaseOwner",n.id AS "notificationId",n.user_id AS "userId", d.destination_key AS email,
        t.token AS "pushToken",d.token_generation AS "tokenGeneration", n.event_key AS "eventKey",n.type,
        n.title,n.content,n.data,d.channel,d.attempt_count AS "attemptCount",
        d.delivery_status AS "deliveryStatus",(n.read_at IS NOT NULL) AS "isRead"
        FROM claimed d JOIN notifications n ON n.id=d.notification_id
        LEFT JOIN mobile_push_tokens t ON t.id=d.push_token_id AND t.user_id=n.user_id
          AND t.generation=d.token_generation AND t.status='ACTIVE' AND t.provider='FCM'`,
      [leaseOwner,leaseSeconds],
    );
    return result.rows[0] ?? null;
  }

  /** Ghi nhận lượt gửi thành công nếu lease vẫn thuộc worker. */
  async markSent(id: string, leaseOwner: string): Promise<void> {
    // Khóa bản ghi được chọn để các bước kế tiếp trong transaction thấy trạng thái nhất quán.
    await this.pool.query(`WITH current_claim AS (
      SELECT d.id, ((${notificationIsCurrent}) AND (${deliveryTargetIsCurrent})) IS TRUE AS is_current
      FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id
      LEFT JOIN mobile_push_tokens t ON t.id=d.push_token_id
      WHERE d.id=$1 AND d.lease_owner=$2 AND d.lease_expires_at>clock_timestamp()
        AND d.delivery_status='RETRYABLE_FAILED'
      FOR UPDATE OF d
    )
    UPDATE notification_deliveries d
    SET delivery_status=CASE WHEN c.is_current THEN 'SENT' ELSE 'CANCELLED' END,
      sent_at=CASE WHEN c.is_current THEN now() END, next_attempt_at=NULL,
      lease_owner=NULL, lease_expires_at=NULL, last_error=NULL, updated_at=now()
    FROM current_claim c WHERE d.id=c.id AND d.lease_expires_at>clock_timestamp()`, [id,leaseOwner]);
  }

  /** Ghi lỗi gửi và cập nhật lịch retry hoặc trạng thái dead letter. */
  async markDeliveryFailure(id: string, error: string, deadLetter: boolean, workerId: string, retryBaseSeconds = 30, retryAfterSeconds = 0): Promise<void> {
    await this.pool.query(`UPDATE notification_deliveries SET delivery_status=$2,
      next_attempt_at=CASE WHEN $3 THEN NULL ELSE now()+(GREATEST($7, LEAST(3600,$5*power(2,GREATEST(attempt_count-1,0))))*interval '1 second') END,
      lease_owner=NULL,lease_expires_at=NULL,last_error=$4,updated_at=now()
      WHERE id=$1 AND lease_owner=$6 AND lease_expires_at>now() AND delivery_status='RETRYABLE_FAILED'`,
      [id,deadLetter?'DEAD_LETTER':'RETRYABLE_FAILED',deadLetter,error,retryBaseSeconds,workerId,retryAfterSeconds]);
  }
}

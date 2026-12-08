import type { PoolClient } from 'pg';

import type { NotificationCreateInput, NotificationRecord } from '../application/notification.service.js';

export type NotificationInsert = Omit<NotificationCreateInput, 'channel'> & { inboxVisible: boolean };

/** Inserts new rows. The caller owns event deduplication and delivery creation. */
export async function insertNotificationsBatch(
  client: PoolClient,
  rows: NotificationInsert[],
): Promise<NotificationRecord[]> {
  if (rows.length === 0) return [];

  const result = await client.query<NotificationRecord>(
    `INSERT INTO notifications (user_id, event_key, type, title, content, data, inbox_visible)
     SELECT user_id, event_key, type, title, content, data, inbox_visible
     FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::boolean[])
       AS batch(user_id, event_key, type, title, content, data, inbox_visible)
     RETURNING id, user_id AS "userId", FALSE AS "isRead"`,
    [
      rows.map((row) => row.userId),
      rows.map((row) => row.eventKey),
      rows.map((row) => row.type),
      rows.map((row) => row.title),
      rows.map((row) => row.content),
      rows.map((row) => JSON.stringify(row.data)),
      rows.map((row) => row.inboxVisible),
    ],
  );
  return result.rows;
}

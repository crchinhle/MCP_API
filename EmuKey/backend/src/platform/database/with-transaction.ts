// Quản lý vòng đời transaction trên một kết nối PostgreSQL mượn từ pool.
import type { Pool, PoolClient } from 'pg';

/** Chạy callback trên một kết nối và giữ transaction nhất quán khi callback lỗi. */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discard: Error | true | undefined;

  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      // Loại kết nối khi rollback thất bại vì trạng thái transaction của phiên không còn đáng tin cậy.
      discard = rollbackError instanceof Error ? rollbackError : true;
    }
    throw error;
  } finally {
    if (discard) client.release(discard);
    else client.release();
  }
}

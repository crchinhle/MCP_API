// Chuẩn hóa phân trang dùng chung cho các API quản trị tài khoản.
import { cursorTimestampKey, parsePagination } from '../../platform/http/cursor-pagination.js';

/** Kiểm tra giới hạn và cursor trước khi truy vấn danh sách tài khoản. */
export function parseIdentityPagination(query: Parameters<typeof parsePagination>[0]) {
  const pagination = parsePagination(query);
  if (pagination.cursor) cursorTimestampKey(pagination.cursor);
  return pagination;
}

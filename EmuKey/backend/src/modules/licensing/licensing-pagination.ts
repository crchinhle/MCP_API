// Chuẩn hóa cursor cho truy vấn lịch sử và danh sách license.
import { BadRequestException } from '@nestjs/common';
import { cursorTimestampKey, parsePagination, type DecodedCursor } from '../../platform/http/cursor-pagination.js';

/** Chuẩn hóa mốc thời gian làm khóa sắp xếp của cursor. */
export function timestampCursorKey(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** Kiểm tra tham số phân trang trước khi tạo truy vấn. */
export function parseLicensingPagination(
  query: Parameters<typeof parsePagination>[0],
  lifecycle = false,
) {
  const pagination = parsePagination(query);
  if (pagination.cursor) {
    if (lifecycle) lifecycleCursorKeys(pagination.cursor);
    else cursorTimestampKey(pagination.cursor);
  }
  return pagination;
}

/** Đọc khóa phân trang dùng để tiếp tục lịch sử vòng đời. */
export function lifecycleCursorKeys({ k, id }: DecodedCursor): [string, string] {
  const [timestamp, sequence, extra] = typeof k === 'string' ? k.split('/') : [];
  if (!timestamp || !sequence || extra !== undefined || !/^[1-9]\d{0,18}$/.test(sequence) ||
      BigInt(sequence) > 9223372036854775807n) {
    throw new BadRequestException({ code: 'INVALID_PAGINATION' });
  }
  return [cursorTimestampKey({ k: timestamp, id }), sequence];
}

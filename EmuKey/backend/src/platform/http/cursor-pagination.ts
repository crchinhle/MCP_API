// Đọc và tạo cursor để phân trang qua các endpoint HTTP.
import { applyDecorators, BadRequestException } from '@nestjs/common';
import { ApiOkResponse, ApiQuery, type ApiResponseNoStatusOptions } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { Response } from 'express';

const nextCursorHeader = 'X-Next-Cursor';
const utf8 = new TextDecoder('utf-8', { fatal: true });

export interface DecodedCursor {
  k: string | number;
  id: string;
}

export type Pagination =
  | { mode: 'legacy'; limit: 500; cursor: null }
  | { mode: 'page'; limit: number; cursor: DecodedCursor | null };

function invalidPagination(): BadRequestException {
  return new BadRequestException({ code: 'INVALID_PAGINATION' });
}

/** Trích xuất khóa thời gian giữ nguyên độ chính xác trong cursor. */
export function cursorTimestampKey({ k }: DecodedCursor): string {
  if (typeof k !== 'string' || k.length !== 27 ||
      !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(k)) {
    throw invalidPagination();
  }

  // Check the calendar and clock, then return the original microsecond key.
  const milliseconds = `${k.slice(0, 23)}Z`;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== milliseconds) {
    throw invalidPagination();
  }
  return k;
}

/** Trích xuất khóa số nguyên để tiếp tục truy vấn trang. */
export function cursorIntegerKey({ k }: DecodedCursor): number {
  if (typeof k !== 'number' || !Number.isSafeInteger(k) || k < 0) throw invalidPagination();
  return k;
}

function isDecodedCursor(value: unknown): value is DecodedCursor {
  if (typeof value !== 'object' || value === null || !('k' in value) || !('id' in value)) {
    return false;
  }
  const { k, id } = value;
  return isUUID(id, 'loose') && (typeof k === 'string' || (typeof k === 'number' && Number.isFinite(k)));
}

/** Kiểm tra tham số phân trang nhận từ request. */
export function parsePagination(query: { limit?: unknown; cursor?: unknown }): Pagination {
  const { limit, cursor } = query;
  if (limit === undefined && cursor === undefined) {
    return { mode: 'legacy', limit: 500, cursor: null };
  }
  const pageLimit = limit === undefined ? 20 :
    typeof limit === 'string' && /^\d+$/.test(limit) ? Number(limit) : limit;
  if (typeof pageLimit !== 'number' || !Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 100) {
    throw invalidPagination();
  }
  return { mode: 'page', limit: pageLimit, cursor: cursor === undefined ? null : decodeCursor(cursor) };
}

/** Biểu diễn vị trí tiếp tục dưới dạng có thể truyền qua URL. */
export function encodeCursor(cursor: DecodedCursor): string {
  if (!isDecodedCursor(cursor)) throw invalidPagination();
  const { k, id } = cursor;
  return Buffer.from(JSON.stringify({ k, id })).toString('base64url');
}

/** Giải mã cursor và từ chối dữ liệu sai định dạng. */
export function decodeCursor(cursor: unknown): DecodedCursor {
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalidPagination();
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor) throw invalidPagination();

  let decoded: unknown;
  try {
    decoded = JSON.parse(utf8.decode(bytes));
  } catch {
    throw invalidPagination();
  }
  if (!isDecodedCursor(decoded)) throw invalidPagination();
  const { k, id } = decoded;
  return { k, id };
}

/** Tạo kết quả trang và cursor tiếp theo từ tập bản ghi đã lấy. */
export function paginate<T>(
  rows: T[],
  limit: number,
  keyOf: (row: T) => DecodedCursor,
): { items: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null };

  const items = rows.slice(0, limit);
  return { items, nextCursor: encodeCursor(keyOf(items[items.length - 1]!)) };
}

/** Công bố vị trí trang tiếp theo qua header khi có kết quả. */
export function setNextCursorHeader(reply: Pick<Response, 'setHeader'>, nextCursor: string | null | undefined): void {
  if (nextCursor !== null && nextCursor !== undefined) reply.setHeader(nextCursorHeader, nextCursor);
}

/** Khai báo metadata OpenAPI cho endpoint dùng cursor. */
export function ApiCursorPagination(response: ApiResponseNoStatusOptions = {}) {
  return applyDecorators(
    ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100 } }),
    ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' } }),
    ApiOkResponse({
      ...response,
      headers: {
        ...response.headers,
        [nextCursorHeader]: {
          description: 'Cursor for the next page, when more results are available.',
          schema: { type: 'string' },
        },
      },
    }),
  );
}

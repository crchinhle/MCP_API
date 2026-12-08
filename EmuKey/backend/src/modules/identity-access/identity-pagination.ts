import { cursorTimestampKey, parsePagination } from '../../platform/http/cursor-pagination.js';

export function parseIdentityPagination(query: Parameters<typeof parsePagination>[0]) {
  const pagination = parsePagination(query);
  if (pagination.cursor) cursorTimestampKey(pagination.cursor);
  return pagination;
}

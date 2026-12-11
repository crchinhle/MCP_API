/**
 * Tầng application (module workspace): các hàm selector thuần để lọc danh sách đơn hàng
 * và tra cứu bản ghi xác minh bản quyền không phân biệt hoa/thường theo locale tiếng Việt.
 */
import type {
  OrderRecord,
  OrderStatus,
  VerificationRecord,
} from '../../domain/workspace';

export type OrderStatusFilter = OrderStatus | 'all';

/** Chuẩn hóa chuỗi tìm kiếm bằng cách cắt khoảng trắng và chuyển chữ thường theo locale `'vi'`. */
function normalize(value: string): string {
  return value.trim().toLocaleLowerCase('vi');
}

/** Lọc danh sách đơn hàng theo từ khóa (`id`, `buyerReference`, `product`, `plan`) và trạng thái `status`. */
export function filterOrders(
  items: readonly OrderRecord[],
  query: string,
  status: OrderStatusFilter,
): readonly OrderRecord[] {
  const normalizedQuery = normalize(query);

  return items.filter((order) => {
    const matchesQuery = [
      order.id,
      order.buyerReference,
      order.product,
      order.plan,
    ].some((value) => normalize(value).includes(normalizedQuery));
    return matchesQuery && (status === 'all' || order.status === status);
  });
}

/** Tìm bản ghi xác minh khớp chính xác mã `code` (không phân biệt hoa/thường và khoảng trắng hai đầu). */
export function findVerification(
  items: readonly VerificationRecord[],
  code: string,
): VerificationRecord | undefined {
  const normalizedCode = normalize(code);
  return items.find((record) => normalize(record.code) === normalizedCode);
}

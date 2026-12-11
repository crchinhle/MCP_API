/**
 * Tầng infrastructure: xuất danh sách đơn hàng ra tệp CSV và mở hộp thoại chia sẻ hệ thống.
 * Bao gồm cơ chế chống CSV formula injection và ghi UTF-8 BOM để hiển thị đúng tiếng Việt trên Excel.
 */
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { orderStatusLabel } from '../application/orders/orderPresentation';
import type { MobileOrderSummary } from './api/client';

// Các ký tự đầu ô có thể kích hoạt công thức trong Excel/Sheets (CSV injection).
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/** Chuẩn hóa một ô CSV: thêm dấu nháy đơn nếu bắt đầu bằng ký tự công thức và escape dấu ngoặc kép. */
export function escapeCsvCell(raw: string | number | boolean | null | undefined): string {
  const str = String(raw ?? '');
  const safe = FORMULA_TRIGGER.test(str) ? `'${str}` : str;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** Chuyển danh sách đơn hàng sang chuỗi CSV có dòng tiêu đề tiếng Việt. */
export function buildOrdersCsv(orders: readonly MobileOrderSummary[]): string {
  const header = ['Mã đơn', 'Sản phẩm', 'Gói', 'Thành tiền (VND)', 'Trạng thái', 'Ngày tạo'];
  const rows = orders.map((order) => [
    order.orderNumber,
    order.productNameSnapshot,
    order.planNameSnapshot,
    String(order.priceVndSnapshot),
    orderStatusLabel(order.orderStatus),
    order.createdAt,
  ]);
  return [header, ...rows]
    .map((row) => row.map(escapeCsvCell).join(','))
    .join('\n');
}

/**
 * Tạo tệp CSV đơn hàng trong thư mục cache của thiết bị và gọi `expo-sharing` để người dùng lưu/chia sẻ.
 * Ném lỗi `SHARING_UNAVAILABLE` nếu thiết bị không hỗ trợ hộp thoại chia sẻ.
 */
export async function exportOrdersCsv(
  orders: readonly MobileOrderSummary[],
): Promise<{ exported: boolean; count: number }> {
  if (!orders.length) {
    return { exported: false, count: 0 };
  }
  const available = await Sharing.isAvailableAsync();
  if (!available) {
    throw new Error('SHARING_UNAVAILABLE');
  }
  const csv = buildOrdersCsv(orders);
  const file = new File(Paths.cache, 'emukey-orders.csv');
  // Thêm UTF-8 BOM (\uFEFF) để Excel trên Windows nhận diện đúng bảng mã tiếng Việt có dấu.
  file.write(`\uFEFF${csv}`);
  await Sharing.shareAsync(file.uri, {
    mimeType: 'text/csv',
    dialogTitle: 'Xuất danh sách đơn hàng EmuKey',
    UTI: 'public.comma-separated-values-text',
  });
  return { exported: true, count: orders.length };
}

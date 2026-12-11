/**
 * Tầng presentation: các hàm định dạng hiển thị dữ liệu theo chuẩn tiếng Việt (tiền tệ VND, ngày giờ, nhãn gói, badge).
 * Tất cả đều thuần túy và trả về chuỗi dự phòng an toàn khi đầu vào rỗng hoặc không hợp lệ.
 */
/** Định dạng số tiền VND làm tròn đến đơn vị đồng; trả về '—' nếu giá trị không hữu hạn. */
export function formatVnd(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  return `${Math.round(amount).toLocaleString('vi-VN')} ₫`;
}

/** Định dạng chuỗi thời gian ISO sang ngày `dd/mm/yyyy` theo locale `vi-VN`. */
export function formatDateVi(value: string | null | undefined): string {
  if (!value) return 'Chưa xác định';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Chưa xác định';
  return parsed.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Định dạng chuỗi thời gian ISO sang `dd/mm/yyyy · HH:mm` (24 giờ) theo locale `vi-VN`. */
export function formatDateTimeVi(value: string | null | undefined): string {
  if (!value) return 'Chưa xác định';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Chưa xác định';
  const datePart = parsed.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timePart = parsed.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${datePart} · ${timePart}`;
}

/** Ẩn phần đầu số thẻ/khóa và chỉ hiển thị 4 ký tự cuối kèm dấu chấm che. */
export function formatLast4(last4: string | null | undefined): string {
  return last4 ? `•••• ${last4}` : 'Chưa xác định';
}

/** Chuyển số thông báo chưa đọc thành nhãn badge (giới hạn `99+`, trả về `undefined` để ẩn khi <= 0). */
export function formatUnreadBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return count > 99 ? '99+' : String(Math.floor(count));
}

/** Chuẩn hóa tên gói dịch vụ để luôn có tiền tố "Gói " mà không bị lặp nếu tên gốc đã có sẵn. */
export function formatPlanDisplayName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Gói đã chọn';
  return /^gói\b/i.test(trimmed) ? trimmed : `Gói ${trimmed}`;
}

/** Lấy tối đa 2 chữ cái viết tắt làm avatar từ tên hiển thị (hoặc email), mặc định 'EK' nếu trống. */
export function getInitials(displayName: string | null | undefined, email?: string | null): string {
  const source = (displayName ?? '').trim() || (email ?? '').trim();
  if (!source) return 'EK';
  const parts = source.split(/\s+/).filter(Boolean);
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (parts.length >= 2 && first && last) {
    return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/**
 * Tầng presentation: Các hàm tiện ích định dạng tiền tệ VND và ngày giờ theo chuẩn tiếng Việt (`vi-VN`).
 */
const viNumberFormatter = new Intl.NumberFormat('vi-VN');

// Cố định múi giờ Việt Nam để ngày hiển thị nhất quán bất kể thiết lập máy người dùng.
const viDateFormatter = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Asia/Ho_Chi_Minh',
});

const viDateTimePartsFormatter = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Định dạng số tiền sang chuỗi VND có dấu phân cách hàng nghìn (ví dụ: `150.000 ₫`).
 */
export function formatVnd(value: number): string {
  return `${viNumberFormatter.format(value)} ₫`;
}

/**
 * Định dạng chuỗi ngày ISO sang `dd/MM/yyyy` theo múi giờ Việt Nam; trả về `'—'` nếu không hợp lệ.
 */
export function formatDateVi(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return viDateFormatter.format(parsed);
}

/**
 * Định dạng chuỗi thời gian sang `dd/MM/yyyy, HH:mm` (24 giờ); trả về `null` nếu rỗng hoặc không hợp lệ.
 */
export function formatDateTimeVi(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = viDateTimePartsFormatter.formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
  return `${part('day')}/${part('month')}/${part('year')}, ${part('hour')}:${part('minute')}`;
}

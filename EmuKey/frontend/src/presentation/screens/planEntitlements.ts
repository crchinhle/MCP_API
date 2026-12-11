/**
 * Tiện ích hiển thị, tách và kiểm tra hợp lệ dữ liệu quyền lợi (`entitlements`) của gói bản quyền (tầng presentation).
 */
// Customer-facing labels for canonical entitlement keys. Kept in sync with the labels in
// components/OrderSummary.tsx so a buyer sees the same wording on the product page and the order.
// Unknown keys fall back to the raw key, so no entitlement is ever hidden.
const entitlementDisplayLabels: Record<string, string> = {
  desktop: 'Ứng dụng máy tính',
  desktopApp: 'Ứng dụng máy tính',
  analytics: 'Báo cáo và phân tích',
  cloudSync: 'Đồng bộ dữ liệu đám mây',
  prioritySupport: 'Hỗ trợ ưu tiên',
  demoSeed: 'Bộ dữ liệu demo',
};

/** Trả về nhãn tiếng Việt cho khóa quyền lợi chuẩn; dùng `hasOwnProperty` để tránh khớp thuộc tính kế thừa từ `Object.prototype`. */
export function entitlementDisplayLabel(key: string): string {
  return Object.prototype.hasOwnProperty.call(entitlementDisplayLabels, key)
    ? entitlementDisplayLabels[key]!
    : key;
}

export interface PlanEntitlementsEditorState {
  readonly desktop: boolean;
  readonly advanced: Record<string, unknown>;
}

/** Tách cờ `desktop` ra khỏi phần JSON quyền lợi nâng cao để hiển thị riêng trên biểu mẫu cấu hình gói. */
export function splitPlanEntitlements(
  entitlements: Record<string, unknown> | undefined,
): PlanEntitlementsEditorState {
  const values = entitlements ?? {};
  const desktop = values.desktop === true;
  const advanced = Object.fromEntries(
    Object.entries(values).filter(([key]) => key !== 'desktop'),
  );
  return { desktop, advanced };
}

/**
 * Hợp nhất cờ `desktop` và chuỗi JSON quyền lợi nâng cao, đồng thời kiểm tra hợp lệ (object phẳng/lồng không chứa `NaN`/`Infinity`, khóa chuẩn, không ghi đè `desktop`).
 * Ném `Error` nếu cú pháp JSON hoặc định dạng khóa/giá trị không hợp lệ.
 */
export function mergePlanEntitlements(
  desktop: boolean,
  advancedText: string,
  untouchedDesktop?: unknown,
): Record<string, unknown> {
  let advanced: unknown = {};
  if (advancedText.trim()) advanced = JSON.parse(advancedText);
  if (!advanced || typeof advanced !== 'object' || Array.isArray(advanced)) {
    throw new Error('Entitlements must be a JSON object.');
  }
  const entries = Object.entries(advanced as Record<string, unknown>);
  if (entries.some(([key]) => !/^[a-z][a-z0-9_]*$/.test(key) || key === 'desktop')) {
    throw new Error('Entitlements must contain canonical keys; desktop is controlled separately.');
  }
  const values: unknown[] = entries.map(([, value]) => value);
  while (values.length) {
    const value = values.pop();
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Entitlements require finite numbers.');
    if (value !== null && typeof value === 'object') values.push(...Object.values(value as Record<string, unknown>));
  }
  const desktopValue = untouchedDesktop !== undefined ? untouchedDesktop : desktop ? true : undefined;
  return { ...(desktopValue === undefined ? {} : { desktop: desktopValue }), ...Object.fromEntries(entries) };
}

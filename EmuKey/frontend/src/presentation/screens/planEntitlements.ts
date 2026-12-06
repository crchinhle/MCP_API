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

export function entitlementDisplayLabel(key: string): string {
  return Object.prototype.hasOwnProperty.call(entitlementDisplayLabels, key)
    ? entitlementDisplayLabels[key]!
    : key;
}

export interface PlanEntitlementsEditorState {
  readonly desktop: boolean;
  readonly advanced: Record<string, unknown>;
}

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

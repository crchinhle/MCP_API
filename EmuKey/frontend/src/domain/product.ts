/**
 * Tầng domain (product): định nghĩa mô hình sản phẩm (`Product`), gói thiết bị (`DevicePlan`)
 * và quy tắc chọn gói mua hợp lệ mà không tự suy diễn giá/hạn mức phía client.
 */
export type ProductTone = 'brand' | 'module' | 'neutral';

export interface DevicePlan {
  readonly id: string;
  readonly devices: number;
  readonly label: string;
  readonly priceVnd: number;
  readonly durationMonths?: number;
  readonly entitlements?: Readonly<Record<string, unknown>>;
}

export interface Product {
  readonly id: string;
  readonly providerDisplayName: string;
  readonly imageUrl: string | null;
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  readonly tone: ProductTone;
  readonly plans: readonly DevicePlan[];
}


/**
 * Selects an exact published offer returned by the backend. A product with one
 * offer can be selected without another user decision; multiple offers require
 * an explicit plan ID so the client never invents a price/quota combination.
 */
/** Chọn đúng gói đã phát hành từ backend theo `requestedPlanId`, hoặc tự chọn khi sản phẩm chỉ có duy nhất 1 gói. */
export function resolvePurchasableOffer<T extends Pick<DevicePlan, 'id'>>(
  offers: readonly T[],
  requestedPlanId?: string,
): T | undefined {
  if (requestedPlanId) return offers.find((offer) => offer.id === requestedPlanId);
  return offers.length === 1 ? offers[0] : undefined;
}

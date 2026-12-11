// Kết hợp dữ liệu ưu đãi và lượt sử dụng trong transaction tính giá.
import type { PoolClient } from 'pg';
import { calculatePromotion, type PromotionContext } from '../domain/promotion-pricing.js';
import { findPromotionForPricing, promotionUsage } from '../infrastructure/promotions.repository.js';

/** Đọc ưu đãi và lượt sử dụng bằng kết nối của transaction tính giá. */
export async function priceWithPromotion(
  client: PoolClient,
  context: PromotionContext & { providerUserId: string; customerUserId: string; code: string },
  lock: boolean,
) {
  const offer = await findPromotionForPricing(client, context.providerUserId, context.code, lock);
  // Count in a separate statement so READ COMMITTED sees orders inserted by the previous lock holder.
  const usage = await promotionUsage(client, offer?.id ?? null, context.customerUserId);
  return calculatePromotion(offer, context, usage);
}

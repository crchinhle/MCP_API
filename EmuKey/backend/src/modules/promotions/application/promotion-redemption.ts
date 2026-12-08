import type { PoolClient } from 'pg';
import { calculatePromotion, type PromotionContext } from '../domain/promotion-pricing.js';
import { findPromotionForPricing, promotionUsage } from '../infrastructure/promotions.repository.js';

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

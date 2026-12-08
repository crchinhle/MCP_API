import { calculatePromotion, PromotionError, type PromotionOffer } from '../../../../EmuKey/backend/src/modules/promotions/domain/promotion-pricing.js';

const now = new Date('2026-12-08T10:00:00Z');
const context = { productId: 'product', planId: 'plan', orderType: 'NEW_PURCHASE' as const, listPriceVnd: 101_003 };
const offer: PromotionOffer = {
  id: 'promotion', code: 'SALE', name: 'Giảm giá', status: 'ACTIVE', startsAt: now, endsAt: null,
  productId: null, planId: null, appliesTo: 'ALL', discountType: 'PERCENT', discountValue: 15,
  maxDiscountVnd: null, minOrderVnd: 0, usageLimit: null, perCustomerLimit: null,
};
const evaluate = (patch: Partial<PromotionOffer>, usedCount = 0, customerCount = 0) =>
  calculatePromotion({ ...offer, ...patch }, context, { now, usedCount, customerCount });

it('rounds the percent discount down and applies the maximum', () => {
  expect(evaluate({})).toMatchObject({ discountVnd: 15_150, payableVnd: 85_853 });
  expect(evaluate({ maxDiscountVnd: 10_000 })).toMatchObject({ discountVnd: 10_000, payableVnd: 91_003 });
});

it('caps fixed discounts at a payable amount of 1,000 VND', () => {
  expect(evaluate({ discountType: 'FIXED', discountValue: 200_000 })).toMatchObject({ discountVnd: 100_003, payableVnd: 1000 });
  expect(evaluate({ discountValue: 100 })).toMatchObject({ discountVnd: 100_003, payableVnd: 1000 });
});

it.each([
  [{ status: 'PAUSED' }, 'PROMOTION_INACTIVE'],
  [{ startsAt: new Date(now.getTime() + 1) }, 'PROMOTION_INACTIVE'],
  [{ endsAt: now }, 'PROMOTION_EXPIRED'],
  [{ productId: 'other' }, 'PROMOTION_NOT_APPLICABLE'],
  [{ planId: 'other' }, 'PROMOTION_NOT_APPLICABLE'],
  [{ appliesTo: 'RENEWAL' }, 'PROMOTION_NOT_APPLICABLE'],
  [{ minOrderVnd: context.listPriceVnd + 1 }, 'PROMOTION_MIN_ORDER'],
  [{ usageLimit: 1 }, 'PROMOTION_USAGE_EXHAUSTED'],
  [{ perCustomerLimit: 1 }, 'PROMOTION_CUSTOMER_LIMIT'],
] as const)('returns %s as a promotion error', (patch, code) => {
  expect(() => evaluate(patch, 1, 1)).toThrow(expect.objectContaining({ code }));
});

it('rejects missing codes and orders without room for a positive discount', () => {
  expect(() => calculatePromotion(undefined, context, { now, usedCount: 0, customerCount: 0 }))
    .toThrow(expect.objectContaining({ code: 'PROMOTION_NOT_FOUND' }));
  expect(() => calculatePromotion({ ...offer, discountType: 'FIXED' }, { ...context, listPriceVnd: 1000 },
    { now, usedCount: 0, customerCount: 0 })).toThrow(PromotionError);
});

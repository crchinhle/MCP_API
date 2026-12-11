// Áp dụng quy tắc miền cho điều kiện sử dụng mã và tính giá sau giảm.
export const DISCOUNT_TYPES = ['PERCENT', 'FIXED'] as const;
export const PROMOTION_STATUSES = ['ACTIVE', 'PAUSED', 'ARCHIVED'] as const;
export const PROMOTION_APPLIES_TO = ['ALL', 'NEW_PURCHASE', 'RENEWAL'] as const;

export interface PromotionOffer {
  id: string;
  code: string;
  name: string;
  status: (typeof PROMOTION_STATUSES)[number];
  startsAt: Date;
  endsAt: Date | null;
  productId: string | null;
  planId: string | null;
  appliesTo: (typeof PROMOTION_APPLIES_TO)[number];
  discountType: (typeof DISCOUNT_TYPES)[number];
  discountValue: number;
  maxDiscountVnd: number | null;
  minOrderVnd: number;
  usageLimit: number | null;
  perCustomerLimit: number | null;
}

export interface PromotionContext {
  productId: string;
  planId: string;
  orderType: 'NEW_PURCHASE' | 'RENEWAL';
  listPriceVnd: number;
}

const messages = {
  PROMOTION_NOT_FOUND: 'Không tìm thấy mã khuyến mãi.',
  PROMOTION_INACTIVE: 'Mã khuyến mãi chưa bắt đầu hoặc đang ngừng áp dụng.',
  PROMOTION_EXPIRED: 'Mã khuyến mãi đã hết hạn.',
  PROMOTION_NOT_APPLICABLE: 'Mã khuyến mãi không áp dụng cho đơn hàng này.',
  PROMOTION_MIN_ORDER: 'Đơn hàng chưa đạt giá trị tối thiểu để dùng mã khuyến mãi.',
  PROMOTION_USAGE_EXHAUSTED: 'Mã khuyến mãi đã hết lượt sử dụng.',
  PROMOTION_CUSTOMER_LIMIT: 'Bạn đã dùng hết số lượt cho mã khuyến mãi này.',
} as const;

/** Mang mã lỗi nghiệp vụ khi điều kiện dùng ưu đãi không hợp lệ. */
export class PromotionError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
}

/** Chuẩn hóa mã để so khớp khi tra cứu ưu đãi. */
export function normalizePromotionCode(code: string): string {
  const trimmed = code.trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(trimmed)) throw new PromotionError('PROMOTION_NOT_FOUND');
  return trimmed.toUpperCase();
}

/** Kiểm tra điều kiện sử dụng và tính giá phải trả bằng VND. */
export function calculatePromotion(
  offer: PromotionOffer | undefined,
  { productId, planId, orderType, listPriceVnd }: PromotionContext,
  { now, usedCount, customerCount }: { now: Date; usedCount: number; customerCount: number },
) {
  if (!offer) throw new PromotionError('PROMOTION_NOT_FOUND');
  if (offer.status !== 'ACTIVE' || now < offer.startsAt) throw new PromotionError('PROMOTION_INACTIVE');
  if (offer.endsAt && now >= offer.endsAt) throw new PromotionError('PROMOTION_EXPIRED');
  if ((offer.productId && offer.productId !== productId) ||
      (offer.planId && offer.planId !== planId) ||
      (offer.appliesTo !== 'ALL' && offer.appliesTo !== orderType)) {
    throw new PromotionError('PROMOTION_NOT_APPLICABLE');
  }
  if (listPriceVnd < offer.minOrderVnd) throw new PromotionError('PROMOTION_MIN_ORDER');
  if (offer.usageLimit !== null && usedCount >= offer.usageLimit) throw new PromotionError('PROMOTION_USAGE_EXHAUSTED');
  if (offer.perCustomerLimit !== null && customerCount >= offer.perCustomerLimit) {
    throw new PromotionError('PROMOTION_CUSTOMER_LIMIT');
  }

  // Giữ giá thanh toán tối thiểu 1.000 VND và dùng phép chia nguyên để phần trăm không tạo tiền lẻ.
  const discountVnd = offer.discountType === 'FIXED'
    ? Math.min(offer.discountValue, listPriceVnd - 1000)
    : Math.min(Number(BigInt(listPriceVnd) * BigInt(offer.discountValue) / 100n),
        offer.maxDiscountVnd ?? listPriceVnd, listPriceVnd - 1000);
  if (discountVnd <= 0) throw new PromotionError('PROMOTION_NOT_APPLICABLE');

  return {
    promotionId: offer.id,
    code: offer.code,
    listPriceVnd,
    discountVnd,
    payableVnd: listPriceVnd - discountVnd,
    promotion: { name: offer.name, discountType: offer.discountType, discountValue: offer.discountValue },
  };
}

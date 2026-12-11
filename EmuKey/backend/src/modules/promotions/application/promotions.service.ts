// Điều phối các thao tác quản lý và tra cứu chương trình khuyến mãi.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { postgresErrorCode } from '../../../platform/observability/error-diagnostics.js';
import { normalizePromotionCode } from '../domain/promotion-pricing.js';
import { PromotionsRepository } from '../infrastructure/promotions.repository.js';
import type { CreatePromotionDto, UpdatePromotionDto, UpdatePromotionStatusDto } from '../presentation/promotions.dto.js';

function writeFields(dto: UpdatePromotionDto) {
  return {
    code: dto.code === undefined ? undefined : normalizePromotionCode(dto.code),
    name: dto.name?.trim(),
    description: dto.description,
    discount_type: dto.discountType,
    discount_value: dto.discountValue,
    max_discount_vnd: dto.maxDiscountVnd,
    min_order_vnd: dto.minOrderVnd,
    product_id: dto.productId,
    plan_id: dto.planId,
    applies_to: dto.appliesTo,
    starts_at: dto.startsAt,
    ends_at: dto.endsAt,
    usage_limit: dto.usageLimit,
    per_customer_limit: dto.perCustomerLimit,
    is_public: dto.isPublic,
    status: dto.status,
  };
}

/** Điều phối các thao tác quản lý và tra cứu chương trình khuyến mãi. */
@Injectable()
export class PromotionsService {
  constructor(private readonly repository: PromotionsRepository) {}

  /** Lấy các ưu đãi công khai áp dụng cho sản phẩm. */
  listForProduct(productId: string) {
    return this.repository.listForProduct(productId);
  }

  /** Lấy các chương trình thuộc nhà cung cấp đang thao tác. */
  listForProvider(providerUserId: string) {
    return this.repository.listForProvider(providerUserId);
  }

  /** Lấy danh sách khuyến mãi phục vụ quản trị toàn hệ thống. */
  listForAdmin() {
    return this.repository.listForAdmin();
  }

  /** Tạo chương trình và chuyển lỗi ghi dữ liệu thành lỗi nghiệp vụ. */
  async create(providerUserId: string, dto: CreatePromotionDto) {
    try {
      return await this.repository.create(providerUserId, writeFields(dto));
    } catch (error) {
      this.translateWriteError(error);
    }
  }

  /** Cập nhật ưu đãi thuộc nhà cung cấp và xử lý lỗi ghi dữ liệu. */
  async update(id: string, providerUserId: string, dto: UpdatePromotionDto) {
    try {
      return this.requirePromotion(await this.repository.update(id, providerUserId, writeFields(dto)));
    } catch (error) {
      this.translateWriteError(error);
    }
  }

  /** Đổi trạng thái vận hành của chương trình khuyến mãi. */
  async updateStatus(id: string, status: UpdatePromotionStatusDto['status']) {
    return this.requirePromotion(await this.repository.update(id, null, { status }));
  }

  private requirePromotion<T>(promotion: T | undefined): T {
    if (!promotion) throw new NotFoundException({ code: 'PROMOTION_NOT_FOUND', message: 'Không tìm thấy mã khuyến mãi.' });
    return promotion;
  }

  private translateWriteError(error: unknown): never {
    const constraint = (error as { constraint?: string } | null)?.constraint;
    if (postgresErrorCode(error) === '23505' && constraint === 'uq_promotions_provider_code') {
      throw new ConflictException({ code: 'PROMOTION_CODE_EXISTS', message: 'Mã khuyến mãi đã được sử dụng.' });
    }
    if (constraint === 'fk_promotions_product' || constraint === 'fk_promotions_plan' || constraint === 'ck_promotions_scope') {
      throw new UnprocessableEntityException({
        code: 'PROMOTION_NOT_APPLICABLE',
        message: 'Sản phẩm phải thuộc nhà cung cấp và gói phải thuộc sản phẩm đã chọn.',
      });
    }
    const messages: Record<string, string> = {
      ck_promotions_discount: 'Phần trăm giảm giá phải từ 1 đến 100 và số tiền giảm cố định phải lớn hơn 0.',
      ck_promotions_period: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.',
      ck_promotions_code: 'Mã khuyến mãi chỉ gồm chữ cái, chữ số, dấu gạch ngang và dấu gạch dưới.',
      ck_promotions_name: 'Tên khuyến mãi không được để trống.',
    };
    if (constraint && messages[constraint]) {
      throw new UnprocessableEntityException({ code: 'PROMOTION_INVALID_CONFIGURATION', message: messages[constraint] });
    }
    throw error;
  }
}

// Lưu cấu hình khuyến mãi và truy vấn lượt sử dụng phục vụ tính giá.
import { Injectable } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import type { PromotionOffer } from '../domain/promotion-pricing.js';

interface PromotionRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  discount_type: PromotionOffer['discountType'];
  discount_value: string;
  max_discount_vnd: string | null;
  min_order_vnd: string;
  plan_id: string | null;
  applies_to: PromotionOffer['appliesTo'];
  ends_at: Date | null;
  starts_at: Date;
  product_id: string | null;
  status: PromotionOffer['status'];
  usage_limit: number | null;
  per_customer_limit: number | null;
  provider_user_id: string;
  is_public: boolean;
  created_at: Date;
  updated_at: Date;
  used_count: string;
  discount_total_vnd: string;
  provider_name: string;
}

function publicFields(row: PromotionRow) {
  return {
    code: row.code,
    name: row.name,
    description: row.description,
    discountType: row.discount_type,
    discountValue: Number(row.discount_value),
    maxDiscountVnd: row.max_discount_vnd === null ? null : Number(row.max_discount_vnd),
    minOrderVnd: Number(row.min_order_vnd),
    planId: row.plan_id,
    appliesTo: row.applies_to,
    endsAt: row.ends_at,
  };
}

function offerFields(row: PromotionRow): PromotionOffer {
  return {
    ...publicFields(row),
    id: row.id,
    status: row.status,
    productId: row.product_id,
    startsAt: row.starts_at,
    usageLimit: row.usage_limit,
    perCustomerLimit: row.per_customer_limit,
  };
}

function managementFields(row: PromotionRow) {
  return {
    ...offerFields(row),
    description: row.description,
    providerUserId: row.provider_user_id,
    isPublic: row.is_public,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    usedCount: Number(row.used_count ?? 0),
    discountTotalVnd: Number(row.discount_total_vnd ?? 0),
  };
}

const ACTIVE_REDEMPTION = "order_status NOT IN ('CANCELLED', 'EXPIRED')";
const REDEMPTIONS = `FROM orders WHERE promotion_id = p.id AND ${ACTIVE_REDEMPTION}`;
const TOTALS = `
  SELECT count(*) AS used_count, COALESCE(sum(discount_vnd), 0) AS discount_total_vnd
  ${REDEMPTIONS}`;

/** Tra ưu đãi theo nhà cung cấp và mã, có thể khóa hàng để tính giá. */
export async function findPromotionForPricing(
  database: PoolClient, providerUserId: string, code: string, lock: boolean,
): Promise<PromotionOffer | undefined> {
  const { rows: [row] } = await database.query<PromotionRow>(`
    SELECT * FROM promotions WHERE provider_user_id = $1 AND upper(code) = $2
    ${lock ? 'FOR UPDATE' : ''}`, [providerUserId, code]);
  return row && offerFields(row);
}

/** Đếm lượt sử dụng toàn ưu đãi và của khách đang tính giá. */
export async function promotionUsage(database: PoolClient, promotionId: string | null, customerUserId: string) {
  const { rows: [row] } = await database.query<{ now: Date; total: string; customer: string }>(`
    SELECT clock_timestamp() AS now, count(*) AS total,
           count(*) FILTER (WHERE customer_user_id = $2) AS customer
    FROM orders
    WHERE promotion_id = $1 AND ${ACTIVE_REDEMPTION}`, [promotionId, customerUserId]);
  return { now: row!.now, usedCount: Number(row!.total), customerCount: Number(row!.customer) };
}

interface PromotionWrite {
  code: string;
  name: string;
  description: string | null;
  discount_type: PromotionOffer['discountType'];
  discount_value: number;
  max_discount_vnd: number | null;
  min_order_vnd: number;
  product_id: string | null;
  plan_id: string | null;
  applies_to: PromotionOffer['appliesTo'];
  starts_at: string;
  ends_at: string | null;
  usage_limit: number | null;
  per_customer_limit: number | null;
  is_public: boolean;
  status: PromotionOffer['status'];
}

type PromotionPatch = { [Key in keyof PromotionWrite]?: PromotionWrite[Key] | undefined };

/** Lưu cấu hình khuyến mãi và truy vấn lượt sử dụng phục vụ tính giá. */
@Injectable()
export class PromotionsRepository {
  constructor(private readonly pool: Pool) {}

  /** Lấy các ưu đãi công khai áp dụng cho sản phẩm. */
  async listForProduct(productId: string) {
    const { rows } = await this.pool.query<PromotionRow>(`
      SELECT p.*
      FROM products product
      JOIN users provider ON provider.id = product.provider_user_id AND provider.status = 'ACTIVE'
      JOIN promotions p ON p.provider_user_id = product.provider_user_id
      LEFT JOIN plans plan ON plan.id = p.plan_id
      WHERE product.id = $1 AND product.status = 'PUBLISHED'
        AND (p.product_id IS NULL OR p.product_id = product.id)
        AND (p.plan_id IS NULL OR plan.status = 'PUBLISHED')
        AND p.is_public AND p.status = 'ACTIVE' AND p.starts_at <= statement_timestamp()
        AND (p.ends_at IS NULL OR p.ends_at > statement_timestamp())
        AND (p.usage_limit IS NULL OR (SELECT count(*) ${REDEMPTIONS}) < p.usage_limit)
      ORDER BY p.created_at DESC, p.id DESC LIMIT 500`, [productId]);
    return rows.map(publicFields);
  }

  /** Lấy các chương trình thuộc nhà cung cấp đang thao tác. */
  async listForProvider(providerUserId: string) {
    const { rows } = await this.pool.query<PromotionRow>(`
      SELECT p.*, totals.* FROM (
        SELECT * FROM promotions WHERE provider_user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 500
      ) p CROSS JOIN LATERAL (${TOTALS}) totals
      ORDER BY p.created_at DESC, p.id DESC`, [providerUserId]);
    return rows.map(managementFields);
  }

  /** Lấy danh sách khuyến mãi phục vụ quản trị toàn hệ thống. */
  async listForAdmin() {
    const { rows } = await this.pool.query<PromotionRow>(`
      SELECT p.*, totals.*, COALESCE(u.organization_name, u.display_name) AS provider_name FROM (
        SELECT * FROM promotions ORDER BY created_at DESC, id DESC LIMIT 500
      ) p JOIN users u ON u.id = p.provider_user_id CROSS JOIN LATERAL (${TOTALS}) totals
      ORDER BY p.created_at DESC, p.id DESC`);
    return rows.map((row) => ({ ...managementFields(row), providerName: row.provider_name }));
  }

  /** Ghi cấu hình ưu đãi gắn với nhà cung cấp. */
  async create(providerUserId: string, input: PromotionPatch) {
    const fields = Object.entries(input).filter(([, value]) => value !== undefined);
    const columns = fields.map(([column]) => column);
    const placeholders = fields.map((_, index) => `$${index + 2}`);
    const { rows: [row] } = await this.pool.query<PromotionRow>(`
      INSERT INTO promotions (provider_user_id, ${columns.join(', ')})
      VALUES ($1, ${placeholders.join(', ')}) RETURNING *`, [providerUserId, ...fields.map(([, value]) => value)]);
    return managementFields(row!);
  }

  /** Ghi các trường thay đổi theo phạm vi nhà cung cấp nếu được chỉ định. */
  async update(id: string, providerUserId: string | null, input: PromotionPatch) {
    const fields = Object.entries(input).filter(([, value]) => value !== undefined);
    const assignments = fields.map(([column], index) => `, ${column} = $${index + 3}`).join('');
    const owner = providerUserId === null ? '$2::uuid IS NULL' : 'provider_user_id = $2';
    // Chỉ cập nhật các bản ghi còn thỏa điều kiện trạng thái và phạm vi truy vấn.
    const { rows: [row] } = await this.pool.query<PromotionRow>(`
      WITH p AS (
        UPDATE promotions SET updated_at = statement_timestamp()${assignments}
        WHERE id = $1 AND ${owner}
        RETURNING *
      )
      SELECT p.*, totals.* FROM p CROSS JOIN LATERAL (${TOTALS}) totals`,
    [id, providerUserId, ...fields.map(([, value]) => value)]);
    return row && managementFields(row);
  }
}

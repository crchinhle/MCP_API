// Đọc và ghi dữ liệu quản trị danh mục trong PostgreSQL.
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import type { Hex } from 'viem';

import { withTransaction } from '../../../platform/database/with-transaction.js';
import { planCommitment, planCommitmentForProvider, providerNamespaceDigest } from '../../../platform/crypto/license-crypto.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import type { BillingCycle } from '../presentation/catalog.dto.js';

export interface ProductRecord {
  code: string;
  createdAt: Date;
  description: string | null;
  imageUrl: string | null;
  id: string;
  name: string;
  providerUserId: string;
  publishedAt: Date | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  updatedAt: Date;
}

export interface PlanRecord {
  billingCycle: BillingCycle;
  code: string;
  createdAt: Date;
  durationMonths: number;
  entitlements: Record<string, unknown>;
  id: string;
  maxActiveDevices: number;
  name: string;
  planCommitment: Hex;
  priceVnd: number;
  productId: string;
  providerUserId: string;
  publishedAt: Date | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  updatedAt: Date;
  version: number;
}

export interface ProductInput {
  code?: string;
  description?: string | null;
  imageUrl?: string | null;
  name?: string;
}

export interface PlanInput {
  billingCycle?: BillingCycle;
  code?: string;
  durationMonths?: number;
  entitlements?: Record<string, unknown>;
  maxActiveDevices?: number;
  name?: string;
  priceVnd?: number;
  productId?: string;
}

function dateOrNull(value: unknown): Date | null {
  return value instanceof Date
    ? value
    : typeof value === 'string'
      ? new Date(value)
      : null;
}

function bufferHex(value: unknown): Hex {
  if (!Buffer.isBuffer(value) || value.length !== 32) {
    throw new Error('INVALID_DATABASE_HASH');
  }
  return `0x${value.toString('hex')}`;
}

function mapProduct(row: Record<string, unknown>): ProductRecord {
  return {
    code: String(row.code),
    createdAt: new Date(String(row.created_at)),
    description: typeof row.description === 'string' ? row.description : null,
    imageUrl: typeof row.image_url === 'string' ? row.image_url : null,
    id: String(row.id),
    name: String(row.name),
    providerUserId: String(row.provider_user_id),
    publishedAt: dateOrNull(row.published_at),
    status: row.status as ProductRecord['status'],
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapPlan(row: Record<string, unknown>): PlanRecord {
  return {
    billingCycle: Number(row.duration_months) === 12 ? 'YEARLY' : 'MONTHLY',
    code: String(row.code),
    createdAt: new Date(String(row.created_at)),
    durationMonths: Number(row.duration_months),
    entitlements: (row.entitlements ?? {}) as Record<string, unknown>,
    id: String(row.id),
    maxActiveDevices: Number(row.max_active_devices),
    name: String(row.name),
    planCommitment: bufferHex(row.plan_commitment),
    priceVnd: Number(row.price_vnd),
    productId: String(row.product_id),
    providerUserId: String(row.provider_user_id),
    publishedAt: dateOrNull(row.published_at),
    status: row.status as PlanRecord['status'],
    updatedAt: new Date(String(row.updated_at)),
    version: Number(row.version),
  };
}

/** Đọc và ghi dữ liệu quản trị danh mục trong PostgreSQL. */
export class CatalogAdminRepository {
  constructor(
    private readonly pool: Pool,
    private readonly namespaceIssuanceEnabled = false,
  ) {}

  /** Liệt kê sản phẩm trong phạm vi quản trị của tác nhân. */
  async listProducts(actor: AuthPrincipal): Promise<ProductRecord[]> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM products
       WHERE provider_user_id = $1
       ORDER BY created_at DESC`,
      [actor.sub],
    );
    return result.rows.map(mapProduct);
  }

  /** Tìm sản phẩm trong phạm vi truy cập của tác nhân. */
  async findProduct(
    actor: AuthPrincipal,
    id: string,
  ): Promise<ProductRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM products WHERE id = $1 AND provider_user_id = $2',
      [id, actor.sub],
    );
    return result.rows[0] ? mapProduct(result.rows[0]) : null;
  }

  /** Lưu sản phẩm mới theo dữ liệu và quyền của tác nhân. */
  async createProduct(
    actor: AuthPrincipal,
    input: Required<ProductInput>,
  ): Promise<ProductRecord> {
    return withTransaction(this.pool, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO products (provider_user_id, code, name, description, image_url)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [actor.sub, input.code, input.name, input.description, input.imageUrl],
      );
      const row = result.rows[0];
      if (!row) throw new Error('PRODUCT_CREATE_FAILED');
      const product = mapProduct(row);
      return product;
    });
  }

  /** Lưu thay đổi sản phẩm sau khi áp dụng phạm vi truy cập của tác nhân. */
  async updateProduct(
    actor: AuthPrincipal,
    id: string,
    input: ProductInput,
  ): Promise<ProductRecord> {
    return withTransaction(this.pool, async (client) => {
      const current = await this.lockProduct(client, actor, id);
      if (current.status !== 'DRAFT') throw new Error('PRODUCT_NOT_DRAFT');
      const result = await client.query<Record<string, unknown>>(
        `UPDATE products
         SET name = $1, description = $2, image_url = $3, updated_at = now()
         WHERE id = $4 AND provider_user_id = $5
         RETURNING *`,
        [
          input.name ?? current.name,
          input.description === undefined ? current.description : input.description,
          input.imageUrl === undefined ? current.imageUrl : input.imageUrl,
          id,
          actor.sub,
        ],
      );
      const product = mapProduct(result.rows[0] ?? {});
      return product;
    });
  }

  /** Áp dụng chuyển trạng thái sản phẩm theo quy tắc quản trị. */
  async transitionProduct(
    actor: AuthPrincipal,
    id: string,
    status: 'PUBLISHED' | 'ARCHIVED',
  ): Promise<ProductRecord> {
    return withTransaction(this.pool, async (client) => {
      const current = await this.lockProduct(client, actor, id);
      if (status === 'PUBLISHED' && current.status !== 'DRAFT') {
        throw new Error('PRODUCT_NOT_DRAFT');
      }
      if (status === 'ARCHIVED' && current.status !== 'PUBLISHED') {
        throw new Error('PRODUCT_NOT_PUBLISHED');
      }
      // Chỉ cập nhật các bản ghi còn thỏa điều kiện trạng thái và phạm vi truy vấn.
      const result = await client.query<Record<string, unknown>>(
        `UPDATE products
         SET status = $1,
             published_at = CASE WHEN $1::varchar = 'PUBLISHED' THEN now() ELSE published_at END,
             updated_at = now()
         WHERE id = $2 AND provider_user_id = $3
         RETURNING *`,
        [status, id, actor.sub],
      );
      const product = mapProduct(result.rows[0] ?? {});
      return product;
    });
  }

  /** Xóa sản phẩm theo quyền và các ràng buộc dữ liệu liên quan. */
  async deleteProduct(actor: AuthPrincipal, id: string): Promise<void> {
    return withTransaction(this.pool, async (client) => {
      const current = await this.lockProduct(client, actor, id);
      if (current.status !== 'DRAFT') throw new Error('PRODUCT_NOT_DRAFT');
      try {
        await client.query(
          'DELETE FROM products WHERE id = $1 AND provider_user_id = $2',
          [id, actor.sub],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23503') {
          throw new Error('PRODUCT_HAS_DEPENDENCIES', { cause: error });
        }
        throw error;
      }
    });
  }

  /** Liệt kê gói trong phạm vi quản trị, có thể lọc theo sản phẩm. */
  async listPlans(
    actor: AuthPrincipal,
    productId?: string,
  ): Promise<PlanRecord[]> {
    const values: string[] = [actor.sub];
    const productFilter = productId ? ' AND pl.product_id = $2' : '';
    if (productId) values.push(productId);
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT pl.*, p.provider_user_id FROM plans pl JOIN products p ON p.id = pl.product_id
       WHERE p.provider_user_id = $1${productFilter}
       ORDER BY pl.created_at DESC`,
      values,
    );
    return result.rows.map(mapPlan);
  }

  /** Tìm gói trong phạm vi truy cập của tác nhân. */
  async findPlan(actor: AuthPrincipal, id: string): Promise<PlanRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT pl.*, p.provider_user_id FROM plans pl JOIN products p ON p.id = pl.product_id
       WHERE pl.id = $1 AND p.provider_user_id = $2`,
      [id, actor.sub],
    );
    return result.rows[0] ? mapPlan(result.rows[0]) : null;
  }

  /** Lưu gói mới cho sản phẩm thuộc phạm vi quản trị. */
  async createPlan(
    actor: AuthPrincipal,
    input: Required<PlanInput>,
  ): Promise<PlanRecord> {
    return withTransaction(this.pool, async (client) => {
      // Khóa bản ghi được chọn để các bước kế tiếp trong transaction thấy trạng thái nhất quán.
      const productResult = await client.query<Record<string, unknown>>(
        `SELECT p.id, p.status, u.provider_chain_address, u.provider_chain_namespace
         FROM products p
         JOIN users u ON u.id = p.provider_user_id
         WHERE p.id = $1 AND p.provider_user_id = $2
         FOR UPDATE OF p`,
        [input.productId, actor.sub],
      );
      const product = productResult.rows[0];
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      if (product.status === 'ARCHIVED') throw new Error('PRODUCT_ARCHIVED');
      this.assertIssuanceCapability(product);

      const versionResult = await client.query<{ version: number }>(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS version
         FROM plans WHERE product_id = $1 AND code = $2`,
        [input.productId, input.code],
      );
      const version = versionResult.rows[0]?.version ?? 1;
      const id = randomUUID();
      const commitment = this.providerPlanCommitment(product, {
        durationMonths: input.durationMonths,
        entitlements: input.entitlements,
        maxActiveDevices: input.maxActiveDevices,
        planId: id,
        planVersion: version,
        productId: input.productId,
      });
      // Ghi dữ liệu và các tham chiếu liên quan trong cùng câu lệnh.
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO plans
          (id, product_id, code, version, name,
            duration_months, price_vnd, max_active_devices, entitlements,
            plan_commitment)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                  decode($10, 'hex'))
         RETURNING *`,
        [
          id,
          input.productId,
          input.code,
          version,
          input.name,
          input.durationMonths,
          input.priceVnd,
          input.maxActiveDevices,
          JSON.stringify(input.entitlements),
           commitment.slice(2),
        ],
      );
      const plan = mapPlan({ ...result.rows[0], provider_user_id: actor.sub });
      return plan;
    });
  }

  /** Lưu thay đổi gói trong phạm vi được phép. */
  async updatePlan(
    actor: AuthPrincipal,
    id: string,
    input: PlanInput,
  ): Promise<PlanRecord> {
    return withTransaction(this.pool, async (client) => {
      const current = await this.lockPlan(client, actor, id);
      if (current.status !== 'DRAFT') throw new Error('PLAN_NOT_DRAFT');
      const providerResult = await client.query<Record<string, unknown>>(
        `SELECT provider_chain_address, provider_chain_namespace
         FROM users
         WHERE id = $1 AND role = 'PROVIDER_ADMIN'`,
        [actor.sub],
      );
      const provider = providerResult.rows[0];
      if (!provider) throw new Error('PROVIDER_CHAIN_IDENTITY_MISSING');
      this.assertIssuanceCapability(provider);
      const nextDurationMonths = input.durationMonths ?? current.durationMonths;
      const nextEntitlements = input.entitlements ?? current.entitlements;
      const nextMaxActiveDevices =
        input.maxActiveDevices ?? current.maxActiveDevices;
      const commitment = this.providerPlanCommitment(provider, {
        durationMonths: nextDurationMonths,
        entitlements: nextEntitlements,
        maxActiveDevices: nextMaxActiveDevices,
        planId: current.id,
        planVersion: current.version,
        productId: current.productId,
      });
      // Chỉ cập nhật các bản ghi còn thỏa điều kiện trạng thái và phạm vi truy vấn.
      const result = await client.query<Record<string, unknown>>(
        `UPDATE plans
         SET name = $1, duration_months = $2,
             price_vnd = $3, max_active_devices = $4, entitlements = $5,
             plan_commitment = decode($6, 'hex'),
             updated_at = now()
         WHERE id = $7 AND product_id IN (SELECT id FROM products WHERE provider_user_id = $8)
         RETURNING *`,
        [
          input.name ?? current.name,
          nextDurationMonths,
          input.priceVnd ?? current.priceVnd,
          nextMaxActiveDevices,
          JSON.stringify(nextEntitlements),
          commitment.slice(2),
          id,
          actor.sub,
        ],
      );
      const plan = mapPlan({ ...result.rows[0], provider_user_id: actor.sub });
      return plan;
    });
  }

  /** Xóa gói theo quyền và các ràng buộc dữ liệu liên quan. */
  async deletePlan(actor: AuthPrincipal, id: string): Promise<void> {
    return withTransaction(this.pool, async (client) => {
      const current = await this.lockPlan(client, actor, id);
      if (current.status !== 'DRAFT') throw new Error('PLAN_NOT_DRAFT');
      try {
        await client.query(
          'DELETE FROM plans WHERE id = $1 AND product_id IN (SELECT id FROM products WHERE provider_user_id = $2)',
          [id, actor.sub],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23503') {
          throw new Error('PLAN_HAS_DEPENDENCIES', { cause: error });
        }
        throw error;
      }
    });
  }

  /** Áp dụng chuyển trạng thái gói theo quy tắc quản trị. */
  async transitionPlan(
    actor: AuthPrincipal,
    id: string,
    status: 'PUBLISHED' | 'ARCHIVED',
  ): Promise<PlanRecord> {
    return withTransaction(this.pool, async (client) => {
      // Khóa bản ghi được chọn để các bước kế tiếp trong transaction thấy trạng thái nhất quán.
      const currentResult = await client.query<Record<string, unknown>>(
        `SELECT pl.*, p.provider_user_id, p.status AS product_status, u.provider_chain_address, u.provider_chain_namespace
         FROM plans pl
         JOIN products p
           ON p.id = pl.product_id
         JOIN users u ON u.id = p.provider_user_id
         WHERE pl.id = $1 AND p.provider_user_id = $2
         FOR UPDATE OF pl`,
        [id, actor.sub],
      );
      const row = currentResult.rows[0];
      if (!row) throw new Error('PLAN_NOT_FOUND');
      if (status === 'PUBLISHED') this.assertIssuanceCapability(row);
      const current = mapPlan(row);
      if (status === 'PUBLISHED' && current.status !== 'DRAFT') {
        throw new Error('PLAN_NOT_DRAFT');
      }
      if (status === 'ARCHIVED' && current.status !== 'PUBLISHED') {
        throw new Error('PLAN_NOT_PUBLISHED');
      }
      if (status === 'PUBLISHED' && row.product_status !== 'PUBLISHED') {
        throw new Error('PRODUCT_NOT_PUBLISHED');
      }
      // Chỉ cập nhật các bản ghi còn thỏa điều kiện trạng thái và phạm vi truy vấn.
      const result = await client.query<Record<string, unknown>>(
        `UPDATE plans
         SET status = $1,
             published_at = CASE WHEN $1::varchar = 'PUBLISHED' THEN now() ELSE published_at END,
             updated_at = now()
         WHERE id = $2 AND product_id IN (SELECT id FROM products WHERE provider_user_id = $3)
         RETURNING *`,
        [status, id, actor.sub],
      );
      const plan = mapPlan({ ...result.rows[0], provider_user_id: actor.sub });
      return plan;
    });
  }

  private assertIssuanceCapability(provider: Record<string, unknown>): void {
    if (provider.provider_chain_address === null && !this.namespaceIssuanceEnabled) {
      throw new Error('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
    }
  }

  private providerPlanCommitment(provider: Record<string, unknown>, input: Omit<Parameters<typeof planCommitment>[0], 'providerChainAddress'>): Hex {
    if (typeof provider.provider_chain_address === 'string') {
      return planCommitment({ ...input, providerChainAddress: provider.provider_chain_address as `0x${string}` });
    }
    if (provider.provider_chain_address !== null || typeof provider.provider_chain_namespace !== 'string') throw new Error('PROVIDER_CHAIN_IDENTITY_MISSING');
    return planCommitmentForProvider({ ...input, providerNamespace: providerNamespaceDigest(provider.provider_chain_namespace) });
  }

  private async lockProduct(
    client: PoolClient,
    actor: AuthPrincipal,
    id: string,
  ): Promise<ProductRecord> {
    const result = await client.query<Record<string, unknown>>(
      `SELECT * FROM products
       WHERE id = $1 AND provider_user_id = $2 FOR UPDATE`,
      [id, actor.sub],
    );
    if (!result.rows[0]) throw new Error('PRODUCT_NOT_FOUND');
    return mapProduct(result.rows[0]);
  }

  private async lockPlan(
    client: PoolClient,
    actor: AuthPrincipal,
    id: string,
  ): Promise<PlanRecord> {
    const result = await client.query<Record<string, unknown>>(
      `SELECT pl.*, p.provider_user_id FROM plans pl JOIN products p ON p.id = pl.product_id
       WHERE pl.id = $1 AND p.provider_user_id = $2 FOR UPDATE OF pl`,
      [id, actor.sub],
    );
    if (!result.rows[0]) throw new Error('PLAN_NOT_FOUND');
    return mapPlan(result.rows[0]);
  }
}

// Lưu đơn, lượt thanh toán, sự kiện gateway và các tác vụ phát hành license trong PostgreSQL.
import { priceWithPromotion } from '../../promotions/application/promotion-redemption.js';
import { normalizePromotionCode } from '../../promotions/domain/promotion-pricing.js';
import type { ReviewPaymentDto } from '../presentation/commerce.dto.js';
import { randomUUID } from 'node:crypto';
import type { ProviderHandoffService } from '../../licensing/application/provider-handoff.service.js';

import { Pool, type PoolClient } from 'pg';
import { keccak256, stringToHex, type Hex } from 'viem';
import type { InboxNotificationWriter } from '../../operations/application/notification.service.js';
import { withTransaction } from '../../../platform/database/with-transaction.js';
import { cursorTimestampKey, paginate, type Pagination } from '../../../platform/http/cursor-pagination.js';
import { canonicalizeEntitlements, planCommitment, planCommitmentForProvider, providerNamespaceDigest } from '../../../platform/crypto/license-crypto.js';
import { calculatePurchase, type PurchaseSelection, type PurchaseSnapshot } from '../domain/purchase-pricing.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import type { VerifiedPaymentEvent } from '../application/ports/payment-gateway.port.js';
import { renewalExpiry } from '../domain/renewal-policy.js';
import { buildIssueCommand, type IssueRegistry } from '../domain/issue-command.js';
import { evaluatePaymentRetry, type PaymentRetryDecision } from '../domain/payment-retry-policy.js';

export interface OrderRecord {
  purchaseSnapshot: PurchaseSnapshot | null;
  billingCycleSnapshot: string;
  createdAt: Date;
  currency: string;
  customerUserId: string;
  durationMonthsSnapshot: number;
  entitlementsSnapshot: Record<string, unknown>;
  id: string;
  licenseId: string | null;
  maxActiveDevicesSnapshot: number;
  orderNumber: string;
  orderStatus: string;
  orderType: 'NEW_PURCHASE' | 'RENEWAL';
  paymentDueAt: Date;
  planCommitmentSnapshot: Hex;
  planId: string;
  planNameSnapshot: string;
  planVersionSnapshot: number;
  priceVndSnapshot: number;
  listPriceVnd: number;
  discountVnd: number;
  promotionCode: string | null;
  productId: string;
  productNameSnapshot: string;
  providerNameSnapshot: string;
  providerUserId: string;
  publicLicenseId: string | null;
  targetLicenseId: string | null;
  serviceTermsAcceptedAt: Date | null;
  serviceTermsContentSnapshot: string | null;
  serviceTermsHashSnapshot: string | null;
  serviceTermsVersionSnapshot: string | null;
  renewalStatus?: string | null;
  renewalExpiresAt?: Date | null;
}

export interface ServiceTermsSnapshot {
  content: string;
  hash: string;
  version: string;
}

export interface CheckoutPreparation {
  amountVnd: number;
  attemptId: string;
  checkoutReference: string;
  existing: boolean;
  expiresAt: Date;
  orderId: string;
  paymentDueAt: Date;
}

interface CheckoutOrder {
  provider_user_id: string;
  provider_chain_address: string | null;
  fulfillment_mode: string;
  order_status: string;
  payment_due_at: Date;
  price_vnd_snapshot: string;
}

export interface PaymentHistoryRecord {
  amountVnd: number;
  classification: string;
  orderId: string | null;
  orderNumber: string | null;
  orderType: OrderRecord['orderType'] | null;
  planNameSnapshot: string | null;
  productNameSnapshot: string | null;
  providerEventId: string;
  providerOccurredAt: Date;
  providerTransactionReference: string | null;
  receivedAt: Date;
  reviewStatus: string | null;
  transactionId: string;
}

export interface PaymentReceiptRecord {
  amountVnd: number;
  currency: string;
  orderId: string;
  orderNumber: string;
  orderType: OrderRecord['orderType'];
  paidAt: Date;
  providerOccurredAt: Date;
  receivedAt: Date;
  timingBasis: string;
  planNameSnapshot: string;
  productNameSnapshot: string;
  providerNameSnapshot: string;
  providerTransactionReference: string | null;
  transactionId: string;
}

export interface PaymentReviewRecord {
  reviewResolution: string | null;
  reviewEvidence: Record<string, unknown>;
  amountVnd: number;
  classification: string;
  id: string;
  orderId: string | null;
  orderNumber: string | null;
  providerEventId: string;
  providerTransactionReference: string | null;
  providerOccurredAt: Date;
  receivedAt: Date;
  reviewedAt: Date | null;
  reviewReason: string | null;
  reviewStatus: string | null;
}

export type ChainConfiguration = IssueRegistry;

export interface IssuanceMaterial {
  activationCommitment: Hex;
  commandId: string;
  licenseId: string;
  payload: Record<string, unknown>;
  payloadHash: Hex;
}

export interface PaymentIngestResult {
  activationRequired?: boolean;
  classification: 'AMOUNT_MISMATCH' | 'DUPLICATE' | 'MATCHED' | 'UNMATCHED';
  commandId?: string;
  licenseId?: string;
  transactionId: string;
}

function hex(value: unknown): Hex {
  if (!Buffer.isBuffer(value) || value.length !== 32) {
    throw new Error('INVALID_DATABASE_HASH');
  }
  return `0x${value.toString('hex')}`;
}

function date(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function optionalDate(value: unknown): Date | null {
  return value === null || value === undefined ? null : date(value);
}

function mapOrderSummary(row: Record<string, unknown>): Omit<OrderRecord, 'serviceTermsContentSnapshot'> {
  return {
    purchaseSnapshot: row.purchase_snapshot && Object.keys(row.purchase_snapshot).length ? row.purchase_snapshot as PurchaseSnapshot : null,
    renewalStatus: typeof row.renewal_status === 'string' ? row.renewal_status : null,
    renewalExpiresAt: optionalDate(row.renewal_expires_at),
    billingCycleSnapshot: Number(row.duration_months_snapshot) === 12 ? 'YEARLY' : 'MONTHLY',
    createdAt: date(row.created_at),
    currency: String(row.currency),
    customerUserId: String(row.customer_user_id),
    durationMonthsSnapshot: Number(row.duration_months_snapshot),
    entitlementsSnapshot: row.entitlements_snapshot as Record<string, unknown>,
    id: String(row.id),
    licenseId: typeof row.license_id === 'string' ? row.license_id : null,
    maxActiveDevicesSnapshot: Number(row.max_active_devices_snapshot),
    orderNumber: String(row.order_number),
    orderStatus: String(row.order_status),
    orderType: row.order_type as OrderRecord['orderType'],
    paymentDueAt: date(row.payment_due_at),
    planCommitmentSnapshot: hex(row.plan_commitment_snapshot),
    planId: String(row.plan_id),
    planNameSnapshot: String(row.plan_name_snapshot),
    planVersionSnapshot: Number(row.plan_version_snapshot),
    priceVndSnapshot: Number(row.price_vnd_snapshot),
    listPriceVnd: Number(row.list_price_vnd_snapshot ?? row.price_vnd_snapshot),
    discountVnd: Number(row.discount_vnd ?? 0),
    promotionCode: typeof row.promotion_code_snapshot === 'string' ? row.promotion_code_snapshot : null,
    productId: String(row.product_id),
    productNameSnapshot: String(row.product_name_snapshot),
    providerNameSnapshot: String(row.provider_name_snapshot),
    providerUserId: String(row.provider_user_id),
    publicLicenseId:
      typeof row.public_license_id === 'string' ? row.public_license_id : null,
    targetLicenseId:
      typeof row.target_license_id === 'string' ? row.target_license_id : null,
     serviceTermsAcceptedAt: optionalDate(row.service_terms_accepted_at),
     serviceTermsHashSnapshot: typeof row.service_terms_hash_snapshot === 'string' ? row.service_terms_hash_snapshot : null,
     serviceTermsVersionSnapshot: typeof row.service_terms_version_snapshot === 'string' ? row.service_terms_version_snapshot : null,
   };
}

function mapOrder(row: Record<string, unknown>): OrderRecord {
  return {
    ...mapOrderSummary(row),
    serviceTermsContentSnapshot: typeof row.service_terms_content_snapshot === 'string' ? row.service_terms_content_snapshot : null,
  };
}

function mapPaymentReview(row: Record<string, unknown>): PaymentReviewRecord {
  return {
    reviewResolution: typeof row.review_resolution === 'string' ? row.review_resolution : null,
    reviewEvidence: (row.review_evidence ?? {}) as Record<string, unknown>,
    amountVnd: Number(row.amount_vnd),
    classification: String(row.classification),
    id: String(row.id),
    orderId: typeof row.order_id === 'string' ? row.order_id : null,
    orderNumber: typeof row.order_number === 'string' ? row.order_number : null,
    providerEventId: String(row.provider_event_id),
    providerTransactionReference:
      typeof row.provider_transaction_ref === 'string'
        ? row.provider_transaction_ref
        : null,
    providerOccurredAt: date(row.provider_occurred_at),
    receivedAt: date(row.received_at),
    reviewedAt: optionalDate(row.reviewed_at),
    reviewReason: typeof row.review_reason === 'string' ? row.review_reason : null,
    reviewStatus: typeof row.review_status === 'string' ? row.review_status : null,
  };
}

const ORDER_ENRICHMENT = `LEFT JOIN licenses l ON l.origin_order_id = o.id OR l.id = o.target_license_id
  LEFT JOIN LATERAL (
    SELECT status, payload->>'expiresAt' AS expires_at FROM chain_commands
    WHERE o.order_type = 'RENEWAL' AND order_id = o.id AND command_type = 'RENEW_LICENSE'
    ORDER BY license_command_sequence DESC LIMIT 1
  ) renewal ON true`;

const ORDER_ENRICHMENT_COLUMNS = `l.id AS license_id, l.public_license_id,
  renewal.status AS renewal_status, renewal.expires_at AS renewal_expires_at`;

const ORDER_SUMMARY_COLUMNS = `o.id, o.customer_user_id, o.provider_user_id, o.product_id, o.plan_id,
  o.target_license_id, o.order_type, o.order_status, o.order_number, o.created_at, o.currency,
  o.payment_due_at, o.duration_months_snapshot, o.max_active_devices_snapshot, o.entitlements_snapshot,
  o.purchase_snapshot, o.plan_commitment_snapshot, o.plan_name_snapshot, o.plan_version_snapshot,
  o.price_vnd_snapshot, o.list_price_vnd_snapshot, o.discount_vnd, o.promotion_code_snapshot,
  o.product_name_snapshot, o.provider_name_snapshot, o.service_terms_accepted_at,
  o.service_terms_hash_snapshot, o.service_terms_version_snapshot`;

const ORDER_READ = `SELECT o.*, ${ORDER_ENRICHMENT_COLUMNS} FROM orders o ${ORDER_ENRICHMENT}`;

const PENDING_RENEWAL = `${ORDER_READ}
  WHERE o.customer_user_id = $1 AND o.target_license_id = $2
    AND o.order_type = 'RENEWAL'
    AND o.order_status IN ('WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT', 'PAYMENT_ACCEPTED')
    AND ((o.order_status IN ('WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT')
          AND o.payment_due_at > clock_timestamp())
      OR (o.order_status = 'PAYMENT_ACCEPTED' AND renewal.status IS DISTINCT FROM 'CONFIRMED'))
  ORDER BY o.created_at DESC, o.id DESC LIMIT 1`;

const PAYMENT_REVIEW_COLUMNS = `pt.id, pt.provider_event_id, pt.provider_transaction_ref,
  pt.amount_minor AS amount_vnd, pt.classification,
  pt.review_status, pt.review_reason, pt.review_resolution, pt.review_evidence, pt.provider_occurred_at,
  pt.received_at, pt.reviewed_at, o.id AS order_id, o.order_number`;
const PAYMENT_REVIEW_FROM = `FROM payment_transactions pt
  LEFT JOIN orders o ON o.id = pt.order_id`;

function timestampCursor(column: 'created_at' | 'received_at', alias: 'o' | 'pt') {
  return `to_char(${alias}.${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_key`;
}

function beforeCursor(
  pagination: Pagination,
  parameters: (string | number)[],
  key: 'o.created_at' | 'pt.received_at',
  id: 'o.id' | 'pt.id',
): string {
  if (pagination.cursor === null) return '';
  const keyParameter = parameters.push(cursorTimestampKey(pagination.cursor));
  const idParameter = parameters.push(pagination.cursor.id);
  return `AND (${key}, ${id}) < ($${keyParameter}::timestamptz, $${idParameter}::uuid)`;
}

function paymentWindow(receivedAt: string, providerOccurredAt: string, timingBasis: string): string {
  const effectiveAt = `(CASE WHEN ${timingBasis} = 'SANDBOX_RECEIPT' THEN ${receivedAt} ELSE ${providerOccurredAt} END)`;
  return `${receivedAt} < o.ipn_accept_until
    AND ${effectiveAt} >= o.service_terms_accepted_at
    AND ${effectiveAt} >= pa.created_at
    AND ${effectiveAt} < pa.expires_at
    AND ${effectiveAt} < o.payment_due_at
    AND (pa.status <> 'SUPERSEDED' OR ${effectiveAt} < pa.superseded_at)`;
}

/** Bảo vệ tính nhất quán giữa trạng thái đơn, giao dịch thanh toán và lệnh cấp license. */
export class CommerceRepository {
  constructor(
    private readonly pool: Pool,
    private readonly ipnDeliveryGraceSeconds = 86_400,
    private readonly notifications: InboxNotificationWriter,
    private readonly handoff?: ProviderHandoffService,
  ) {
    if (
      !Number.isSafeInteger(ipnDeliveryGraceSeconds) ||
      ipnDeliveryGraceSeconds <= 0
    ) {
      throw new Error('IPN delivery grace must be a positive integer');
    }
  }

  /** Giữ idempotency theo khách hàng và ghi snapshot giá cùng đơn trong transaction. */
  async createOrder(
    customerUserId: string,
    idempotencyKey: string,
    planId: string,
    targetLicenseId: string | undefined,
    terms: ServiceTermsSnapshot,
    chain?: ChainConfiguration,
    selection: PurchaseSelection = {},
    promotionCode?: string,
  ): Promise<OrderRecord> {
    const code = promotionCode === undefined ? null : normalizePromotionCode(promotionCode);
    return withTransaction(this.pool, async (client) => {
      // Khóa theo khách hàng và idempotency key để hai request đồng thời không tạo hai đơn.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
        [`${customerUserId.toLowerCase()}:${idempotencyKey.toLowerCase()}`],
      );
      const previous = await client.query<Record<string, unknown>>(
        `${ORDER_READ}
         WHERE o.customer_user_id = $1 AND o.idempotency_key = $2
         FOR UPDATE OF o`,
        [customerUserId, idempotencyKey],
      );
      if (previous.rows[0]) {
        const order = mapOrder(previous.rows[0]);
        if (
          order.planId !== planId.toLowerCase() ||
          order.promotionCode !== code ||
          order.targetLicenseId !== (targetLicenseId?.toLowerCase() ?? null) ||
          (order.purchaseSnapshot?.requestedDeviceQuantity ?? null) !== (selection.deviceQuantity ?? null) ||
          (order.purchaseSnapshot?.requestedDurationMonths ?? null) !== (selection.durationMonths ?? null)
        ) {
          throw new Error('IDEMPOTENCY_CONFLICT');
        }
        return order;
      }

      if (targetLicenseId) {
        // Serialize distinct browser intents too, without locking license before payment's order lock.
        // https://www.postgresql.org/docs/15/explicit-locking.html#ADVISORY-LOCKS
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
          [`renewal:${customerUserId.toLowerCase()}:${targetLicenseId.toLowerCase()}`]);
        const pending = await client.query<Record<string, unknown>>(PENDING_RENEWAL, [customerUserId, targetLicenseId]);
        if (pending.rows[0]) {
          const order = mapOrder(pending.rows[0]);
          if (order.planId !== planId.toLowerCase()) throw new Error('RENEWAL_LICENSE_NOT_FOUND');
          if (order.promotionCode !== code) throw new Error('PROMOTION_RENEWAL_PENDING');
          return order;
        }
      }

      const { plan, base, purchase, renewalConfiguration } = await this.priceOrder(client, customerUserId, planId, targetLicenseId, selection);
      if (plan.provider_chain_address === null && !chain?.namespaceContractAddress) throw new Error('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
      const customer = (await client.query<{display_name: string; email: string}>('SELECT display_name,email FROM users WHERE id=$1 FOR SHARE', [customerUserId])).rows[0]!;
      const purchaseSnapshot: PurchaseSnapshot = { buyerName: customer.display_name, buyerEmail: customer.email,
        basePriceVnd: base.priceVnd, baseDeviceQuantity: base.deviceQuantity, baseDurationMonths: base.durationMonths,
        requestedDeviceQuantity: selection.deviceQuantity ?? null, requestedDurationMonths: selection.durationMonths ?? null };
      const commitmentInput = { planId: String(plan.id), productId: String(plan.product_id), planVersion: Number(plan.version),
        durationMonths: purchase.durationMonths, maxActiveDevices: purchase.deviceQuantity, entitlements: plan.entitlements };
      // Preserve old commitments for an unchanged published offer; customized orders bind their effective rights.
      const commitment = renewalConfiguration?.commitment ??
        (purchase.deviceQuantity === base.deviceQuantity && purchase.durationMonths === base.durationMonths ? hex(plan.plan_commitment) :
          typeof plan.provider_chain_address === 'string'
            ? planCommitment({ ...commitmentInput, providerChainAddress: plan.provider_chain_address as Hex })
            : planCommitmentForProvider({ ...commitmentInput, providerNamespace: providerNamespaceDigest(String(plan.provider_chain_namespace)) }));
      const id = randomUUID();
      const fulfillmentMode = targetLicenseId
        ? (await client.query<{fulfillment_mode:string}>('SELECT fulfillment_mode FROM licenses WHERE id=$1',[targetLicenseId])).rows[0]!.fulfillment_mode
        : this.handoff ? 'PROVIDER_HANDOFF' : 'LEGACY_DEVICE';
      if (fulfillmentMode==='PROVIDER_HANDOFF') await this.handoff!.requireReady(client,String(plan.provider_user_id));
      const promotion = code === null ? null : await priceWithPromotion(client, {
        providerUserId: String(plan.provider_user_id), productId: String(plan.product_id), planId: String(plan.id),
        customerUserId, code, listPriceVnd: purchase.priceVnd, orderType: targetLicenseId ? 'RENEWAL' : 'NEW_PURCHASE',
      }, true);
      const orderNumber = `EMU-${id.replaceAll('-', '').slice(0, 20).toUpperCase()}`;
      const result = await client.query<Record<string, unknown>>(
        // Ghi snapshot giá, khuyến mãi và điều khoản cùng đơn để checkout dùng dữ liệu đã chốt.
        `INSERT INTO orders
          (id, order_number, idempotency_key, customer_user_id, provider_user_id,
           product_id, plan_id, target_license_id,
           order_type, provider_name_snapshot, product_name_snapshot,
           plan_name_snapshot, plan_version_snapshot, price_vnd_snapshot,
           duration_months_snapshot,
            max_active_devices_snapshot, entitlements_snapshot,
            plan_commitment_snapshot, payment_due_at, ipn_accept_until,
            service_terms_version_snapshot, service_terms_hash_snapshot,
            service_terms_content_snapshot, fulfillment_mode, purchase_snapshot,
            list_price_vnd_snapshot, discount_vnd, promotion_id, promotion_code_snapshot)
         VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
            $13, $14, $15, $16, $17, decode($18, 'hex'),
            statement_timestamp() + interval '30 minutes',
            statement_timestamp() + interval '30 minutes' +
              ($19::integer * interval '1 second'),
            $20, $21, $22, $23, $24, $25, $26, $27, $28)
         RETURNING *`,
        [
          id,
          orderNumber,
          idempotencyKey,
          customerUserId,
          plan.provider_user_id,
          plan.product_id,
          plan.id,
          targetLicenseId ?? null,
          targetLicenseId ? 'RENEWAL' : 'NEW_PURCHASE',
          plan.provider_name,
          plan.product_name,
          plan.name,
          plan.version,
          promotion?.payableVnd ?? purchase.priceVnd,
          purchase.durationMonths,
          purchase.deviceQuantity,
            JSON.stringify(plan.entitlements),
            commitment.slice(2),
          this.ipnDeliveryGraceSeconds,
          terms.version,
          terms.hash,
          terms.content,
          fulfillmentMode,
          JSON.stringify(purchaseSnapshot),
          purchase.priceVnd,
          promotion?.discountVnd ?? 0,
          promotion?.promotionId ?? null,
          promotion?.code ?? null,
        ],
      );
      const order = mapOrder(result.rows[0] ?? {});
      return order;
    });
  }

  /** Tính giá và khả năng áp dụng khuyến mãi cho lựa chọn mua. */
  async quotePromotion(
    customerUserId: string,
    planId: string,
    code: string,
    targetLicenseId: string | undefined,
    selection: PurchaseSelection,
  ) {
    return withTransaction(this.pool, async (client) => {
      const { plan, purchase } = await this.priceOrder(client, customerUserId, planId, targetLicenseId, selection);
      const quote = await priceWithPromotion(client, {
        providerUserId: String(plan.provider_user_id), productId: String(plan.product_id), planId: String(plan.id),
        customerUserId, code: normalizePromotionCode(code), listPriceVnd: purchase.priceVnd,
        orderType: targetLicenseId ? 'RENEWAL' : 'NEW_PURCHASE',
      }, false);
      return { code: quote.code, listPriceVnd: quote.listPriceVnd, discountVnd: quote.discountVnd,
        payableVnd: quote.payableVnd, promotion: quote.promotion };
    });
  }

  private async priceOrder(
    client: PoolClient,
    customerUserId: string,
    planId: string,
    targetLicenseId: string | undefined,
    selection: PurchaseSelection,
  ) {
    const selected = await client.query<Record<string, unknown>>(
      // Đọc gói và dữ liệu nhà cung cấp làm cơ sở báo giá khuyến mãi.
      `SELECT pl.*, p.provider_user_id, p.name AS product_name,
              COALESCE(u.organization_name, u.display_name) AS provider_name, u.provider_chain_address, u.provider_chain_namespace
       FROM plans pl
       JOIN products p
         ON p.id = pl.product_id
       JOIN users u ON u.id = p.provider_user_id
       WHERE pl.id = $1 AND u.status='ACTIVE'
         AND (($2::uuid IS NULL AND pl.status='PUBLISHED' AND p.status='PUBLISHED')
           OR ($2::uuid IS NOT NULL AND pl.status IN ('PUBLISHED','ARCHIVED') AND p.status IN ('PUBLISHED','ARCHIVED')))
       FOR SHARE OF pl, p, u`,
      [planId, targetLicenseId ?? null],
    );
    const plan = selected.rows[0];
    if (!plan) throw new Error('PLAN_NOT_FOUND');
    let renewalConfiguration: { deviceQuantity: number; durationMonths: number; commitment: Hex } | undefined;
    if (targetLicenseId) {
      const target = await client.query<Record<string, unknown>>(
        `SELECT l.id, l.max_active_devices, l.plan_commitment, o.duration_months_snapshot
         FROM licenses l JOIN orders o ON o.id=l.origin_order_id
         WHERE l.id = $1 AND l.plan_id = $2
           AND l.provider_user_id = $3 AND l.product_id = $4
           AND l.customer_user_id = $5
           AND l.status IN ('ACTIVE', 'SUSPENDED', 'EXPIRED')
         FOR SHARE OF l`,
        [
          targetLicenseId,
          planId,
          plan.provider_user_id,
          plan.product_id,
          customerUserId,
        ],
      );
      if (!target.rows[0]) throw new Error('RENEWAL_LICENSE_NOT_FOUND');
      renewalConfiguration = { deviceQuantity: Number(target.rows[0].max_active_devices), durationMonths: Number(target.rows[0].duration_months_snapshot), commitment: hex(target.rows[0].plan_commitment) };
    }

    const base = { priceVnd: Number(plan.price_vnd), deviceQuantity: Number(plan.max_active_devices), durationMonths: Number(plan.duration_months) };
    const purchase = calculatePurchase(base, renewalConfiguration ?? selection);
    return { plan, base, purchase, renewalConfiguration };
  }

  /** Tìm đơn gia hạn đang chờ xử lý cho license. */
  async findPendingRenewal(customerUserId: string, licenseId: string): Promise<OrderRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(PENDING_RENEWAL, [customerUserId, licenseId]);
    return result.rows[0] ? mapOrder(result.rows[0]) : null;
  }

  /** Đọc dữ liệu gói và license cần cho báo giá gia hạn. */
  async findRenewalOffer(customerUserId: string, licenseId: string) {
    const result = await this.pool.query<Record<string, unknown>>(`
      SELECT l.expires_at, l.status, l.plan_id, pl.name AS plan_name, pl.price_vnd,
        pl.duration_months, pl.max_active_devices AS base_devices, l.max_active_devices,
        origin.duration_months_snapshot, pl.status IN ('PUBLISHED','ARCHIVED') AS plan_published,
        (p.status IN ('PUBLISHED','ARCHIVED') AND provider.status='ACTIVE') AS product_published, p.name AS product_name
      FROM licenses l JOIN plans pl ON pl.id = l.plan_id
      JOIN orders origin ON origin.id=l.origin_order_id
      JOIN products p ON p.id = l.product_id JOIN users provider ON provider.id=p.provider_user_id
      WHERE l.id = $1 AND l.customer_user_id = $2`, [licenseId, customerUserId]);
    const row = result.rows[0];
    const purchase = row ? calculatePurchase({ priceVnd: Number(row.price_vnd), deviceQuantity: Number(row.base_devices), durationMonths: Number(row.duration_months) },
      { deviceQuantity: Number(row.max_active_devices), durationMonths: Number(row.duration_months_snapshot) }) : null;
    return row ? {
      expiresAt: date(row.expires_at), status: String(row.status), planId: String(row.plan_id),
      planName: String(row.plan_name), productName: String(row.product_name),
      priceVnd: purchase!.priceVnd, durationMonths: purchase!.durationMonths,
      planPublished: row.plan_published === true, productPublished: row.product_published === true,
    } : null;
  }

  /** Cập nhật có điều kiện các đơn quá hạn sang trạng thái hủy. */
  async cancelOverdueOrders(customerUserId?: string): Promise<number> {
    // Release the batch's order locks without per-order database round trips.
    const scope = customerUserId === undefined ? '' : 'AND customer_user_id = $1';
    // Chọn nhóm đơn quá hạn không bị khóa rồi hủy đơn và cập nhật lượt thanh toán trong cùng truy vấn.
    const result = await this.pool.query<{ count: number }>(`WITH due AS (
      SELECT id FROM orders
      WHERE order_status IN ('WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT')
        AND payment_due_at <= statement_timestamp()
        ${scope}
      ORDER BY payment_due_at, id LIMIT 100 FOR NO KEY UPDATE SKIP LOCKED
    ), cancelled AS (
      UPDATE orders o SET order_status='CANCELLED', auto_cancelled=true
      FROM due WHERE o.id=due.id
      RETURNING o.id
    ), expired AS (
      UPDATE payment_attempts pa SET status='EXPIRED'
      FROM cancelled WHERE pa.order_id=cancelled.id AND pa.status='PENDING'
        AND pa.expires_at <= statement_timestamp()
    )
    SELECT count(*)::int AS count FROM cancelled`, customerUserId === undefined ? [] : [customerUserId]);
    return result.rows[0]?.count ?? 0;
  }

  /** Đọc đơn đã lọc theo khách hàng. */
  async findOrder(
    customerUserId: string,
    id: string,
  ): Promise<OrderRecord | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `${ORDER_READ}
       WHERE o.id = $1 AND o.customer_user_id = $2`,
      [id, customerUserId],
    );
    return result.rows[0] ? mapOrder(result.rows[0]) : null;
  }

  /** Phân trang đơn theo quyền sở hữu và cursor. */
  async listCustomerOrders(customerUserId: string, pagination: Pagination) {
    const parameters: (string | number)[] = [customerUserId];
    const cursor = beforeCursor(pagination, parameters, 'o.created_at', 'o.id');
    const limit = parameters.push(pagination.limit + 1);
    const result = await this.pool.query<Record<string, unknown>>(
      // Phân trang đơn của khách trước khi ghép thông tin hiển thị để giới hạn số dòng cần xử lý.
      `WITH page AS (
         SELECT ${ORDER_SUMMARY_COLUMNS}
         FROM orders o
         WHERE o.customer_user_id = $1 ${cursor}
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT $${limit}
       )
       SELECT ${ORDER_SUMMARY_COLUMNS}, ${ORDER_ENRICHMENT_COLUMNS}, ${timestampCursor('created_at', 'o')}
       FROM page o
       ${ORDER_ENRICHMENT}
       ORDER BY o.created_at DESC, o.id DESC`,
      parameters,
    );
    const page = paginate(result.rows, pagination.limit, (row) => ({ k: String(row.cursor_key), id: String(row.id) }));
    return { items: page.items.map(mapOrderSummary), nextCursor: page.nextCursor };
  }

  /** Khóa đơn khi ghi nhận phiên bản điều khoản khách đã chấp nhận. */
  async acceptServiceTerms(
    customerUserId: string,
    id: string,
    terms: { hash: string; version: string },
  ): Promise<OrderRecord> {
    return withTransaction(this.pool, async (client) => {
      const current = await client.query<Record<string, unknown>>(
        'SELECT * FROM orders WHERE id = $1 AND customer_user_id = $2 FOR UPDATE',
        [id, customerUserId],
      );
      if (!current.rows[0]) throw new Error('ORDER_NOT_FOUND');
      const order = mapOrder(current.rows[0]);
      if (order.orderStatus !== 'WAITING_SERVICE_TERMS_ACCEPTANCE') {
        throw new Error('ORDER_TERMS_MISMATCH');
      }
      if (order.serviceTermsVersionSnapshot !== terms.version ||
          order.serviceTermsHashSnapshot !== terms.hash) {
        throw new Error('ORDER_TERMS_SNAPSHOT_CHANGED');
      }
      const result = await client.query<Record<string, unknown>>(
        `UPDATE orders
         SET order_status = 'WAITING_PAYMENT', service_terms_accepted_at = statement_timestamp(),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id],
      );
      const accepted = mapOrder(result.rows[0] ?? {});
      return accepted;
    });
  }

  /** Chuyển đơn đủ điều kiện sang trạng thái hủy trong transaction. */
  async cancelOrder(customerUserId: string, id: string): Promise<OrderRecord> {
    return withTransaction(this.pool, async (client) => {
      await client.query("SET LOCAL lock_timeout = '1s'");
      // Cancellation changes lifecycle columns only. Allow concurrent foreign-key checks.
      const current = await client.query<Record<string, unknown>>(
        'SELECT * FROM orders WHERE id = $1 AND customer_user_id = $2 FOR NO KEY UPDATE',
        [id, customerUserId],
      );
      if (!current.rows[0]) throw new Error('ORDER_NOT_FOUND');
      if (
        !['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(
          String(current.rows[0].order_status),
        )
      ) {
        throw new Error('ORDER_NOT_CANCELLABLE');
      }
      const result = await client.query<Record<string, unknown>>(
        `UPDATE orders
         SET order_status = 'CANCELLED', cancelled_at = now(), updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id],
      );
      const order = mapOrder(result.rows[0] ?? {});
      await client.query("UPDATE payment_attempts SET status='SUPERSEDED' WHERE order_id=$1 AND status='PENDING'", [id]);
      return order;
    });
  }

  /** Đọc đơn và lượt hiện tại để áp dụng chính sách retry. */
  async paymentRetryDecision(customerUserId: string, id: string): Promise<PaymentRetryDecision> {
    return (await this.readPaymentRetry(customerUserId, id, this.pool)).decision;
  }

  private async readPaymentRetry(customerUserId: string, id: string, connection: Pick<Pool, 'query'>) {
    const result = await connection.query<{
      order_status: string;
      payment_due_at: Date;
      checked_at: Date;
      has_open_review: boolean;
      has_uncertain_transaction: boolean;
      has_blocking_attempt: boolean;
      pending_attempt_id: string | null;
      pending_reference: string | null;
      pending_amount_vnd: string | null;
      pending_expires_at: Date | null;
    }>(
      // Đọc đồng hồ DB, trạng thái đơn và giao dịch đang rà soát để quyết định retry nhất quán.
      `SELECT o.order_status, o.payment_due_at, statement_timestamp() AS checked_at,
              EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.order_id=o.id AND pt.review_status='OPEN') AS has_open_review,
              EXISTS (
                SELECT 1 FROM payment_transactions pt
                WHERE pt.order_id = o.id AND (
                  pt.classification <> 'MATCHED' OR pt.review_status IS NOT NULL OR
                  pt.fulfillment_order_id IS NULL
                )
              ) AS has_uncertain_transaction,
              EXISTS (
                SELECT 1 FROM payment_attempts pa WHERE pa.order_id = o.id
                  AND pa.status NOT IN ('PENDING', 'FAILED', 'EXPIRED')
              ) AS has_blocking_attempt,
              pending.id AS pending_attempt_id, pending.provider_reference AS pending_reference,
              pending.amount_vnd AS pending_amount_vnd, pending.expires_at AS pending_expires_at
       FROM orders o
       LEFT JOIN payment_attempts pending ON pending.order_id = o.id AND pending.status = 'PENDING'
       WHERE o.id = $1 AND o.customer_user_id = $2`,
      [id, customerUserId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('ORDER_NOT_FOUND');
    const pending = row.pending_attempt_id ? {
      attemptId: row.pending_attempt_id, checkoutReference: String(row.pending_reference),
      amountVnd: Number(row.pending_amount_vnd), expiresAt: date(row.pending_expires_at),
    } : null;
    const decision = evaluatePaymentRetry({
      orderStatus: row.order_status,
      paymentDueAt: date(row.payment_due_at),
      now: date(row.checked_at),
      attempts: pending ? [{ status: 'PENDING', expiresAt: pending.expiresAt }] : [],
      hasBlockingAttempt: row.has_blocking_attempt === true,
      hasUncertainTransaction: row.has_uncertain_transaction === true,
      hasOpenReview: row.has_open_review === true,
    });
    return { decision, pending };
  }

  /** Kiểm tra lại điều kiện dưới khóa trước khi tiếp tục hoặc tạo lượt thanh toán. */
  async prepareCheckout(
    customerUserId: string,
    id: string,
    chain?: ChainConfiguration,
    newReference?: string,
  ): Promise<CheckoutPreparation> {
    const candidate = await this.readCheckoutOrder(id, customerUserId, this.pool, chain);
    const providerId = candidate.fulfillment_mode === 'PROVIDER_HANDOFF' ? candidate.provider_user_id : null;
    // Retry a changing configuration outside the transaction, with a finite probe budget.
    for (let retry = 0; retry < 3; retry += 1) {
      let probedVersion: number | undefined;
      if (providerId) {
        const { decision } = await this.readPaymentRetry(customerUserId, id, this.pool);
        this.requireCheckoutEligibility(decision);
        probedVersion = await this.handoff!.probeCheckout(providerId);
      }
      const preparation = await withTransaction(this.pool, async (client) => {
        // Owner and eligibility are authoritative only under the order lock shared with ingestion.
        const order = await this.readCheckoutOrder(id, customerUserId, client, chain, true);
        if (order.fulfillment_mode === 'PROVIDER_HANDOFF') {
          if (order.provider_user_id !== providerId || probedVersion === undefined) throw new Error('PROVIDER_INTEGRATION_NOT_READY');
          if (!(await this.handoff!.checkoutVersionIsCurrent(client, providerId, probedVersion))) return null;
        }
        // Sample the database clock after both locks, including on resume.
        const { decision, pending } = await this.readPaymentRetry(customerUserId, id, client);
        this.requireCheckoutEligibility(decision);
        const paymentDueAt = date(order.payment_due_at);
        if (decision.canResume && pending) return { ...pending, existing: true, orderId: id, paymentDueAt };

        const attemptId = randomUUID();
        const checkoutReference = newReference ?? attemptId;
        // Hạn của lượt mới không vượt hạn đơn, kể cả khi khách checkout gần thời điểm hết hạn.
        const { rows: [created] } = await client.query<{ amount_vnd: string; expires_at: Date }>(
          `INSERT INTO payment_attempts
            (id, order_id, attempt_no, provider_reference, amount_vnd, expires_at)
           SELECT $1, $2, COALESCE(MAX(attempt_no), 0) + 1,
                  $3, $4, LEAST($5::timestamptz, statement_timestamp() + interval '15 minutes')
           FROM payment_attempts WHERE order_id = $2
           HAVING $5::timestamptz > statement_timestamp()
           RETURNING amount_vnd, expires_at`,
          [attemptId, id, checkoutReference, order.price_vnd_snapshot, order.payment_due_at],
        );
        if (!created) throw new Error('ORDER_PAYMENT_EXPIRED');
        return {
          amountVnd: Number(created.amount_vnd), attemptId, checkoutReference,
          existing: false, expiresAt: date(created.expires_at), orderId: id, paymentDueAt,
        };
      });
      if (preparation) return preparation;
    }
    throw new Error('PROVIDER_INTEGRATION_NOT_READY');
  }

  private async readCheckoutOrder(id: string, customerId: string, connection: Pick<Pool, 'query'>,
    chain: ChainConfiguration | undefined, lock = false): Promise<CheckoutOrder> {
    const { rows: [order] } = await connection.query<CheckoutOrder>(
      `SELECT o.provider_user_id, u.provider_chain_address, o.fulfillment_mode,
              o.order_status, o.payment_due_at, o.price_vnd_snapshot
       FROM orders o JOIN users u ON u.id = o.provider_user_id
       WHERE o.id = $1 AND o.customer_user_id = $2${lock ? ' FOR UPDATE OF o' : ''}`,
      [id, customerId],
    );
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.provider_chain_address === null && !chain?.namespaceContractAddress) throw new Error('PROVIDER_NAMESPACE_CAPABILITY_NOT_CONFIGURED');
    if (order.order_status !== 'WAITING_PAYMENT') throw new Error('ORDER_NOT_WAITING_PAYMENT');
    return order;
  }

  private requireCheckoutEligibility(decision: PaymentRetryDecision): void {
    if (decision.reason === 'PAYMENT_REVIEW') throw new Error('PAYMENT_REQUIRES_REVIEW');
    if (decision.reason === 'ORDER_NOT_PAYABLE') throw new Error('ORDER_PAYMENT_EXPIRED');
    if (!decision.allowed && !decision.canResume) throw new Error('PAYMENT_ATTEMPT_NOT_RETRYABLE');
  }

  /** Tìm lượt thanh toán còn hoạt động của đơn thuộc khách hàng. */
  async findActivePaymentAttempt(customerId: string, orderId: string, attemptId: string) {
    const { rows: [attempt] } = await this.pool.query<{
      id: string; provider_reference: string; amount_vnd: string; expires_at: Date;
    }>(`SELECT pa.id, pa.provider_reference, pa.amount_vnd, pa.expires_at
        FROM payment_attempts pa JOIN orders o ON o.id = pa.order_id
        WHERE pa.id = $1 AND o.id = $2 AND o.customer_user_id = $3
          AND o.order_status = 'WAITING_PAYMENT' AND o.service_terms_accepted_at IS NOT NULL
          AND pa.status = 'PENDING' AND LEAST(pa.expires_at, o.payment_due_at) > statement_timestamp()`,
    [attemptId, orderId, customerId]);
    if (!attempt) return null;
    return {
      orderId, attemptId: attempt.id, checkoutReference: attempt.provider_reference,
      amountVnd: Number(attempt.amount_vnd), expiresAt: attempt.expires_at,
    };
  }

  /** Ghi thất bại cho lượt checkout đã tạo. */
  async failCheckout(attemptId: string): Promise<void> {
    await this.pool.query(
      `UPDATE payment_attempts
       SET status = 'FAILED', failed_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'PENDING'`,
      [attemptId],
    );
  }

  /** Đọc bằng chứng thanh toán sandbox dùng để đối soát. */
  async findSandboxPaymentEvidence(id: string): Promise<{ event: VerifiedPaymentEvent; payload: unknown } | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT pt.*, pa.provider_reference FROM payment_transactions pt
       JOIN payment_attempts pa ON pa.id = pt.payment_attempt_id AND pa.order_id = pt.order_id
       WHERE pt.id = $1 AND pt.raw_payload->'payload'->>'notification_type' = 'ORDER_PAID'
         AND pt.raw_payload->'payload'->'order'->>'order_status' = 'CAPTURED'
         AND pt.raw_payload->'payload'->'transaction'->>'transaction_status' = 'APPROVED'
         AND pt.raw_payload->'payload'->'transaction'->>'id' = pt.provider_event_id
         AND pt.raw_payload->'payload'->'order'->>'order_invoice_number' = pa.provider_reference`, [id],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { event: { amountVnd: Number(row.amount_minor), eventId: String(row.provider_event_id), occurredAt: date(row.provider_occurred_at), protocolVersion: 1,
      providerReference: String(row.provider_reference), ...(typeof row.provider_transaction_ref === 'string' ? { transactionReference: row.provider_transaction_ref } : {}) },
      payload: (row.raw_payload as { payload: unknown }).payload };
  }

  /** Ghi nhận sự kiện idempotent và cập nhật đơn, license hoặc hàng đợi rà soát trong transaction. */
  async ingestPayment(
    event: VerifiedPaymentEvent,
    rawPayload: unknown,
    issuance: IssuanceMaterial,
    chain: ChainConfiguration,
    reconciliation?: { transactionId: string; actor: AuthPrincipal; reason: string; manual?: ReviewPaymentDto },
    secret?: string,
  ): Promise<PaymentIngestResult> {
    return withTransaction(this.pool, async (client) => {
      const transactionId = reconciliation?.transactionId ?? randomUUID();
      const timingBasis = event.timingBasis ?? 'PROVIDER';
      const evidencePayload = JSON.stringify({
        payload: rawPayload,
        protocolVersion: event.protocolVersion,
      });
      // Khóa theo ID sự kiện trước khi đọc lại để webhook gửi đồng thời chỉ kích hoạt luồng xử lý một lần.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))',
        [`payment-event:${event.eventId}`],
      );
      const previous = await client.query<Record<string, unknown>>(
        'SELECT * FROM payment_transactions WHERE provider_event_id = $1 FOR UPDATE',
        [event.eventId],
      );
      const stored = previous.rows[0];
      if (stored && (!reconciliation || ['ACCEPT_AND_FULFILL','REMATCHED'].includes(String(stored.review_resolution)))) {
        return {
          classification: 'DUPLICATE',
          transactionId: String(previous.rows[0]?.id),
        };
      }
      if (reconciliation && (!stored || stored.id !== transactionId || reconciliation.actor.role !== 'SYSTEM_ADMIN')) {
        throw new Error('PAYMENT_REVIEW_INVALID_RESOLUTION');
      }
      if (reconciliation?.manual) {
        if (stored!.review_status!=='OPEN' || !['UNMATCHED','INVALID','AMOUNT_MISMATCH'].includes(String(stored!.classification)) ||
            (stored!.classification==='AMOUNT_MISMATCH' && reconciliation.manual.resolution!=='REMATCHED')) throw new Error('PAYMENT_REVIEW_INVALID_RESOLUTION');
      } else if (reconciliation && (timingBasis!=='SANDBOX_RECEIPT' || stored!.classification!=='UNMATCHED' || stored!.review_status!=='OPEN' || stored!.review_reason!=='PAYMENT_OUTSIDE_ACCEPTED_WINDOW')) {
        throw new Error('SANDBOX_PAYMENT_NOT_RECONCILABLE');
      }

      const { rows: [attempt] } = await client.query<{ attempt_id: string; order_id: string }>(
        `SELECT pa.id AS attempt_id, pa.order_id FROM payment_attempts pa WHERE pa.provider_reference = $1`,
        [event.providerReference],
      );
      let row: Record<string, unknown> | undefined;
      if (attempt) {
        // Cancellation and expiry also acquire the order before changing attempts.
        const order = await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [attempt.order_id]);
        if (order.rowCount) {
          const attemptResult = await client.query<Record<string, unknown>>(
            // Khóa lượt sau khi khóa đơn rồi ghép dữ liệu dùng để đối chiếu số tiền và người bán.
            `WITH locked_attempt AS MATERIALIZED (
               SELECT * FROM payment_attempts WHERE id = $1 AND order_id = $2 AND provider_reference = $3 FOR UPDATE
             )
             SELECT o.*, provider.provider_chain_address, provider.provider_chain_namespace,
                    pa.id AS payment_attempt_id,
                    pa.amount_vnd AS payment_attempt_amount_vnd,
                    pa.status AS payment_attempt_status,
                    o.id AS matched_order_id
             FROM locked_attempt pa
             JOIN orders o ON o.id = pa.order_id
             JOIN users provider ON provider.id = o.provider_user_id`,
            [attempt.attempt_id, attempt.order_id, event.providerReference],
          );
          row = attemptResult.rows[0];
        }
      }
      if (reconciliation && (!row || (reconciliation.manual ? (reconciliation.manual.orderId !== row.matched_order_id || reconciliation.manual.paymentAttemptId !== row.payment_attempt_id) : (stored?.order_id !== row.matched_order_id || stored?.payment_attempt_id !== row.payment_attempt_id)))) {
        throw new Error('SANDBOX_PAYMENT_NOT_RECONCILABLE');
      }
      if (!row) {
        await client.query(
          `INSERT INTO payment_transactions
            (id, provider_event_id, provider_transaction_ref, amount_minor,
             currency, classification, review_status, review_reason,
             raw_payload, provider_occurred_at)
           VALUES ($1, $2, $3, $4, 'VND', 'UNMATCHED', 'OPEN',
                   'NO_MATCHING_PAYMENT_ATTEMPT', $5, $6)`,
          [
            transactionId,
            event.eventId,
            event.transactionReference ?? null,
            event.amountVnd,
            evidencePayload,
            event.occurredAt,
          ],
        );
        await this.notifyPaymentReview(client, transactionId, 'REQUIRED');
        return { classification: 'UNMATCHED', transactionId };
      }
      const orderId = String(row.matched_order_id);
      const attemptId = String(row.payment_attempt_id);
      if (Number(row.payment_attempt_amount_vnd) !== event.amountVnd) {
        if (reconciliation) throw new Error('SANDBOX_PAYMENT_NOT_RECONCILABLE');
        await client.query(
          `INSERT INTO payment_transactions
            (id, provider_event_id, provider_transaction_ref, order_id,
             payment_attempt_id, amount_minor, currency, classification,
             review_status, review_reason, raw_payload, provider_occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'VND', 'AMOUNT_MISMATCH',
                   'OPEN', 'PAYMENT_AMOUNT_MISMATCH', $7, $8)`,
          [
            transactionId,
            event.eventId,
            event.transactionReference ?? null,
            orderId,
            attemptId,
            event.amountVnd,
            evidencePayload,
            event.occurredAt,
          ],
        );
        await this.notifyPaymentReview(client, transactionId, 'REQUIRED');
        return { classification: 'AMOUNT_MISMATCH', transactionId };
      }
      if (
        row.order_status === 'PAYMENT_ACCEPTED' ||
        row.payment_attempt_status === 'SUCCEEDED'
      ) {
        if (reconciliation) throw new Error('SANDBOX_PAYMENT_ALREADY_FULFILLED');
        const original = await client.query<{ id: string; provider_transaction_ref: string | null; payment_attempt_id: string }>(
          `SELECT id, provider_transaction_ref, payment_attempt_id FROM payment_transactions
           WHERE fulfillment_order_id = $1`,
          [orderId],
        );
        if (!original.rows[0]) throw new Error('PAYMENT_EFFECT_NOT_FOUND');
        const sameTransfer = Boolean(event.transactionReference) &&
          event.transactionReference === original.rows[0].provider_transaction_ref &&
          attemptId === original.rows[0].payment_attempt_id;
        if (!sameTransfer) {
          await client.query(
            `INSERT INTO payment_transactions
              (id, provider_event_id, provider_transaction_ref, order_id,
               payment_attempt_id, amount_minor, currency, classification,
               review_status, review_reason, raw_payload, provider_occurred_at, timing_basis)
             VALUES ($1, $2, $3, $4, $5, $6, 'VND', 'UNMATCHED', 'OPEN',
                     'ADDITIONAL_PAYMENT', $7, $8, $9)`,
            [transactionId, event.eventId, event.transactionReference ?? null,
              orderId, attemptId, event.amountVnd, evidencePayload, event.occurredAt, timingBasis],
          );
          await this.notifyPaymentReview(client, transactionId, 'REQUIRED');
        return { classification: 'UNMATCHED', transactionId };
        }
        await client.query(
          `INSERT INTO payment_transactions
            (id, provider_event_id, provider_transaction_ref, order_id,
             payment_attempt_id, amount_minor, currency, classification,
             duplicate_of_transaction_id, raw_payload, provider_occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'VND', 'DUPLICATE', $7, $8, $9)`,
          [
            transactionId,
            event.eventId,
            event.transactionReference ?? null,
            orderId,
            attemptId,
            event.amountVnd,
            original.rows[0].id,
            evidencePayload,
            event.occurredAt,
          ],
        );
        return { classification: 'DUPLICATE', transactionId };
      }
      // Cho phép xét giao dịch trong cửa sổ hợp lệ nếu đơn bị hủy tự động hoặc lượt cũ đã bị thay thế.
      const eligibleStatus =
        (row.order_status === 'WAITING_PAYMENT' || (!reconciliation?.manual && row.order_status === 'CANCELLED' && row.auto_cancelled === true)) &&
        ['PENDING', 'EXPIRED', 'SUPERSEDED'].includes(String(row.payment_attempt_status));

      let effectivePaymentAt: Date;
      if (reconciliation) {
        if (!eligibleStatus) throw new Error('SANDBOX_PAYMENT_OUTSIDE_ACCEPTED_WINDOW');
        const { rows: [updated] } = await client.query<{ effective_payment_at: Date }>(
          `UPDATE payment_transactions pt SET timing_basis = $7,
             review_status = 'RESOLVED', review_resolution = $4,
             review_reason = $2, reviewed_by_user_id = $3, order_id=$5, payment_attempt_id=$6
           FROM orders o JOIN payment_attempts pa ON pa.order_id = o.id
           WHERE pt.id = $1 AND o.id = $5 AND pa.id = $6
             AND ${paymentWindow('pt.received_at', 'pt.provider_occurred_at', '$7')}
           RETURNING payment_effective_time(pt) AS effective_payment_at`,
          [transactionId, reconciliation.reason, reconciliation.actor.sub, reconciliation.manual?.resolution ?? 'ACCEPT_AND_FULFILL', orderId, attemptId, timingBasis],
        );
        if (!updated) throw new Error('SANDBOX_PAYMENT_OUTSIDE_ACCEPTED_WINDOW');
        effectivePaymentAt = updated.effective_payment_at;
      } else {
        // The ingest trigger stamps received_at with this INSERT's statement_timestamp().
        const { rows: [inserted] } = await client.query<{ classification: 'MATCHED' | 'UNMATCHED'; effective_payment_at: Date }>(
          // Phân loại theo cửa sổ thanh toán ngay lúc ghi để dùng cùng mốc với thời điểm nhận do DB đóng dấu.
          `WITH eligibility AS (
             SELECT $10::boolean AND (${paymentWindow('statement_timestamp()', '$8::timestamptz', '$9')}) IS TRUE AS eligible
             FROM orders o JOIN payment_attempts pa ON pa.order_id = o.id
             WHERE o.id = $4 AND pa.id = $5
           )
           INSERT INTO payment_transactions
            (id, provider_event_id, provider_transaction_ref, order_id,
             payment_attempt_id, amount_minor, currency, classification,
             review_status, review_reason, raw_payload, provider_occurred_at, timing_basis)
           SELECT $1, $2, $3, $4, $5, $6, 'VND',
                  CASE WHEN eligible THEN 'MATCHED' ELSE 'UNMATCHED' END,
                  CASE WHEN NOT eligible THEN 'OPEN' END,
                  CASE WHEN NOT eligible THEN 'PAYMENT_OUTSIDE_ACCEPTED_WINDOW' END,
                  $7, $8, $9
           FROM eligibility
           RETURNING classification, payment_effective_time(payment_transactions) AS effective_payment_at`,
          [transactionId, event.eventId, event.transactionReference ?? null, orderId, attemptId,
            event.amountVnd, evidencePayload, event.occurredAt, timingBasis, eligibleStatus],
        );
        if (!inserted) throw new Error('PAYMENT_ATTEMPT_NOT_FOUND');
        if (inserted.classification === 'UNMATCHED') {
          await this.notifyPaymentReview(client, transactionId, 'REQUIRED');
          return { classification: inserted.classification, transactionId };
        }
        effectivePaymentAt = inserted.effective_payment_at;
      }
      await client.query(
        `UPDATE payment_attempts
         SET status = 'SUCCEEDED'
         WHERE id = $1`,
        [attemptId],
      );
      await client.query(
        // Chốt lượt thành công và đóng các lượt còn lại để chúng không tiếp tục được sử dụng cho đơn.
        `UPDATE payment_attempts
         SET status = 'EXPIRED'
         WHERE order_id = $1 AND id <> $2 AND status = 'PENDING'
           AND expires_at <= statement_timestamp()`,
        [orderId, attemptId],
      );
      await client.query(
        `UPDATE payment_attempts
         SET status = 'SUPERSEDED'
         WHERE order_id = $1 AND id <> $2 AND status = 'PENDING'`,
        [orderId, attemptId],
      );
      await client.query(
        `UPDATE orders
         SET order_status = 'PAYMENT_ACCEPTED'
         WHERE id = $1`,
        [orderId],
      );

      let licenseId: string;
      let expiresAt: Date;
      if (row.order_type === 'NEW_PURCHASE') {
        licenseId = issuance.licenseId;
        const publicId = `EMU-${licenseId.replaceAll('-', '').slice(0, 20).toUpperCase()}`;
        const insertedLicense = await client.query<{ expires_at: Date }>(
          // Tạo license từ snapshot giá và hạn bắt đầu tại thời điểm thanh toán có hiệu lực.
          `INSERT INTO licenses
            (id, public_license_id, origin_order_id, provider_user_id, customer_user_id,
             product_id, plan_id,
             plan_commitment, period_start, expires_at, max_active_devices,
             activation_commitment, activation_key_version, fulfillment_mode)
           VALUES ($1, $2, $3, $4, $5, $6, $7, decode($8, 'hex'),
                   (SELECT payment_effective_time(pt) FROM payment_transactions pt WHERE pt.id = $9),
                   (SELECT payment_effective_time(pt) FROM payment_transactions pt WHERE pt.id = $9) + make_interval(months => $10), $11,
                   decode($12, 'hex'), 1, $13)
           RETURNING expires_at`,
          [
            licenseId,
            publicId,
            orderId,
            row.provider_user_id,
            row.customer_user_id,
            row.product_id,
            row.plan_id,
            hex(row.plan_commitment_snapshot).slice(2),
            transactionId,
            Number(row.duration_months_snapshot),
            Number(row.max_active_devices_snapshot),
            issuance.activationCommitment.slice(2),
            row.fulfillment_mode,
          ],
        );
        expiresAt = insertedLicense.rows[0]!.expires_at;
      } else {
        licenseId = String(row.target_license_id);
        const renewed = await client.query<{ expires_at: Date }>(
          `SELECT expires_at
           FROM licenses WHERE id = $1 FOR UPDATE`,
          [licenseId],
        );
        expiresAt = renewalExpiry(renewed.rows[0]!.expires_at, effectivePaymentAt, Number(row.duration_months_snapshot));
      }

      const issueCommand = row.order_type === 'NEW_PURCHASE'
          ? buildIssueCommand({
              activationCommitment: issuance.activationCommitment,
              commandId: issuance.commandId,
              expiresAt,
              keyVersion: 1,
              licenseId,
              maxActiveDevices: Number(row.max_active_devices_snapshot),
              planCommitment: hex(row.plan_commitment_snapshot),
              planId: String(row.plan_id),
              planVersion: Number(row.plan_version_snapshot),
              productId: String(row.product_id),
              providerAddress: row.provider_chain_address as string | null,
              providerNamespace: typeof row.provider_chain_namespace === 'string' ? row.provider_chain_namespace : null,
            }, chain)
          : null;
      const commandPayload = issueCommand?.payload ?? {
              commandId: issuance.commandId,
              expiresAt: expiresAt.toISOString(),
              licenseId,
              protocolVersion: 1,
            };
      const commandPayloadHash = keccak256(
        stringToHex(canonicalizeEntitlements(commandPayload)),
      );
      let commandSequence = 1;
      let predecessorCommandId: string | null = null;
      let basisChainEventId: string | null = null;
      let commandRegistry = issueCommand?.registry ?? chain;
      if (row.order_type === 'RENEWAL') {
        const predecessor = await client.query<{
          basis_chain_event_id: string | null;
          id: string;
          license_command_sequence: string;
          network: string;
          chain_id: string;
          contract_address: string;
        }>(
          // Lấy lệnh trước và event canonical để đặt lệnh gia hạn đúng thứ tự trên registry gốc.
          `SELECT latest.id, latest.license_command_sequence, issue.network, issue.chain_id, issue.contract_address,
                  (
                    SELECT confirmed.confirmation_chain_event_id
                    FROM chain_commands confirmed
                    WHERE confirmed.license_id = latest.license_id
                      AND confirmed.status = 'CONFIRMED'
                      AND confirmed.license_command_sequence <= latest.license_command_sequence
                    ORDER BY confirmed.license_command_sequence DESC
                    LIMIT 1
                  ) AS basis_chain_event_id
           FROM chain_commands latest
           JOIN LATERAL (
             SELECT issuance.network, issuance.chain_id, issuance.contract_address FROM chain_commands issuance
             WHERE issuance.license_id=latest.license_id AND issuance.command_type='ISSUE_LICENSE'
             ORDER BY issuance.license_command_sequence LIMIT 1
           ) issue ON true
           WHERE latest.license_id = $1
           ORDER BY latest.license_command_sequence DESC
           LIMIT 1
           FOR UPDATE OF latest`,
          [licenseId],
        );
        const previous = predecessor.rows[0];
        if (!previous || !previous.basis_chain_event_id) {
          throw new Error('RENEWAL_CANONICAL_BASIS_NOT_FOUND');
        }
        commandSequence = Number(previous.license_command_sequence) + 1;
        predecessorCommandId = previous.id;
        basisChainEventId = previous.basis_chain_event_id;
        commandRegistry = { network: previous.network, chainId: Number(previous.chain_id), contractAddress: previous.contract_address };
      }

      await client.query(
        // Ghi lệnh phát hành cùng transaction thanh toán để đơn đã nhận tiền luôn có dữ liệu cho worker.
        `INSERT INTO chain_commands
          (id, idempotency_key, command_type, provider_user_id, order_id,
           license_id, license_command_sequence, predecessor_command_id,
           basis_chain_event_id, network, chain_id, contract_address, payload,
           payload_hash)
         VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                 decode($13, 'hex'))`,
        [
          issuance.commandId,
          row.order_type === 'NEW_PURCHASE' ? 'ISSUE_LICENSE' : 'RENEW_LICENSE',
          row.provider_user_id,
          orderId,
          licenseId,
          commandSequence,
          predecessorCommandId,
          basisChainEventId,
          commandRegistry.network.toLowerCase(),
          commandRegistry.chainId,
          commandRegistry.contractAddress.toLowerCase(),
          JSON.stringify(commandPayload),
          commandPayloadHash.slice(2),
        ],
      );
      if (row.order_type==='NEW_PURCHASE' && row.fulfillment_mode==='PROVIDER_HANDOFF') {
        if (!this.handoff || !secret) throw new Error('PROVIDER_KEY_STORAGE_REQUIRED');
        await this.handoff.persistKey(client,{licenseId,commandId:issuance.commandId,keyVersion:1,commitment:issuance.activationCommitment,secret});
      }
      if (reconciliation) await this.notifyPaymentReview(client, transactionId, 'RESOLVED');
      await this.notifications.enqueueInTransaction(client, {
        channel: 'IN_APP',
        content: row.order_type === 'NEW_PURCHASE'
          ? 'Thanh toán đã được chấp nhận; license đang chờ blockchain finality.'
          : 'Thanh toán gia hạn đã được chấp nhận; license đang chờ blockchain finality.',
        data: { commandId: issuance.commandId, licenseId, orderId },
        eventKey: `payment:${transactionId}:accepted`,
        title: 'Thanh toán đã được chấp nhận',
        type: 'PAYMENT_ACCEPTED',
        userId: String(row.customer_user_id),
      });
      return {
        activationRequired: row.order_type === 'NEW_PURCHASE' && row.fulfillment_mode!=='PROVIDER_HANDOFF',
        classification: 'MATCHED',
        commandId: issuance.commandId,
        licenseId,
        transactionId,
      };
    });
  }

  /** Truy vấn lịch sử thanh toán của khách hàng theo cursor. */
  async listPaymentHistory(actor: AuthPrincipal, pagination: Pagination, orderId?: string) {
    const scope =
      actor.role === 'PROVIDER_ADMIN'
        ? 'o.provider_user_id = $1'
        : actor.role === 'CUSTOMER'
          ? 'o.customer_user_id = $1'
          : 'TRUE';
    const parameters: (string | number)[] = scope === 'TRUE' ? [] : [actor.sub];
    const orderFilter = orderId === undefined ? '' : `AND pt.order_id = $${parameters.push(orderId)}`;
    const cursor = beforeCursor(pagination, parameters, 'pt.received_at', 'pt.id');
    const limit = parameters.push(pagination.limit + 1);
    const result = await this.pool.query<Record<string, unknown>>(
      // Ghép giao dịch với đơn để trả lịch sử đúng khách hàng và bộ lọc.
      `SELECT pt.id AS transaction_id, pt.provider_event_id,
              pt.provider_transaction_ref, pt.amount_minor AS amount_vnd,
              pt.classification,
               pt.review_status, pt.received_at, pt.provider_occurred_at, o.id AS order_id,
               o.order_number, o.order_type, o.product_name_snapshot,
               o.plan_name_snapshot, ${timestampCursor('received_at', 'pt')}
        FROM payment_transactions pt
        LEFT JOIN orders o ON o.id = pt.order_id
        WHERE ${scope}
          AND pt.order_id IS NOT NULL
          ${orderFilter}
          ${cursor}
        ORDER BY pt.received_at DESC, pt.id DESC
        LIMIT $${limit}`,
      parameters,
    );
    const page = paginate(result.rows, pagination.limit, (row) => ({
      k: String(row.cursor_key), id: String(row.transaction_id),
    }));
    const items: PaymentHistoryRecord[] = page.items.map((row) => ({
      amountVnd: Number(row.amount_vnd),
      classification: String(row.classification),
      orderId: typeof row.order_id === 'string' ? row.order_id : null,
      orderNumber: typeof row.order_number === 'string' ? row.order_number : null,
      orderType: row.order_type as OrderRecord['orderType'] | null,
      planNameSnapshot: typeof row.plan_name_snapshot === 'string' ? row.plan_name_snapshot : null,
      productNameSnapshot: typeof row.product_name_snapshot === 'string' ? row.product_name_snapshot : null,
      providerEventId: String(row.provider_event_id),
      providerTransactionReference:
        typeof row.provider_transaction_ref === 'string'
          ? row.provider_transaction_ref
          : null,
      receivedAt: date(row.received_at),
      providerOccurredAt: date(row.provider_occurred_at),
      reviewStatus:
        typeof row.review_status === 'string' ? row.review_status : null,
      transactionId: String(row.transaction_id),
    }));
    return { items, nextCursor: page.nextCursor };
  }

  /** Ghép thông tin giao dịch và snapshot đơn để lập biên nhận. */
  async getPaymentReceipt(
    actor: AuthPrincipal,
    transactionId: string,
  ): Promise<PaymentReceiptRecord | null> {
    const scope =
      actor.role === 'PROVIDER_ADMIN'
        ? 'o.provider_user_id = $2'
        : actor.role === 'CUSTOMER'
          ? 'o.customer_user_id = $2'
          : 'TRUE';
    const parameters = scope === 'TRUE' ? [transactionId] : [transactionId, actor.sub];
    const result = await this.pool.query<Record<string, unknown>>(
      // Ghép số tiền, tham chiếu và snapshot đơn thành dữ liệu biên nhận.
      `SELECT pt.id AS transaction_id, pt.provider_transaction_ref,
              pt.amount_minor AS amount_vnd, pt.provider_occurred_at,
              pt.received_at, pt.timing_basis,
              payment_effective_time(pt) AS paid_at,
              o.id AS order_id,
              o.order_number, o.order_type, o.currency,
              o.provider_name_snapshot, o.product_name_snapshot,
              o.plan_name_snapshot
       FROM payment_transactions pt
       JOIN orders o ON o.id = pt.order_id
       WHERE pt.id = $1 AND pt.fulfillment_order_id IS NOT NULL AND ${scope}`,
      parameters,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      amountVnd: Number(row.amount_vnd),
      currency: String(row.currency),
      orderId: String(row.order_id),
      orderNumber: String(row.order_number),
      orderType: row.order_type as OrderRecord['orderType'],
      paidAt: date(row.paid_at),
      receivedAt: date(row.received_at),
      providerOccurredAt: date(row.provider_occurred_at),
      timingBasis: String(row.timing_basis),
      planNameSnapshot: String(row.plan_name_snapshot),
      productNameSnapshot: String(row.product_name_snapshot),
      providerNameSnapshot: String(row.provider_name_snapshot),
      providerTransactionReference:
        typeof row.provider_transaction_ref === 'string'
          ? row.provider_transaction_ref
          : null,
      transactionId: String(row.transaction_id),
    };
  }

  /** Phân trang các giao dịch cần vận hành rà soát. */
  async listPaymentReview(pagination: Pagination) {
    const parameters: (string | number)[] = [];
    const cursor = beforeCursor(pagination, parameters, 'pt.received_at', 'pt.id');
    const limit = parameters.push(pagination.limit + 1);
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT ${PAYMENT_REVIEW_COLUMNS}, ${timestampCursor('received_at', 'pt')}
       ${PAYMENT_REVIEW_FROM}
       WHERE pt.review_status IN ('OPEN', 'RESOLVED', 'CLOSED_NO_ACTION')
       ${cursor}
       ORDER BY pt.received_at DESC, pt.id DESC
       LIMIT $${limit}`,
      parameters,
    );
    const page = paginate(result.rows, pagination.limit, (row) => ({ k: String(row.cursor_key), id: String(row.id) }));
    return { items: page.items.map(mapPaymentReview), nextCursor: page.nextCursor };
  }

  /** Đọc bản ghi giao dịch cùng dữ liệu liên quan đến việc rà soát. */
  async getPaymentReview(id: string, connection: Pick<Pool, 'query'> = this.pool): Promise<PaymentReviewRecord> {
    const { rows: [row] } = await connection.query<Record<string, unknown>>(
      `SELECT ${PAYMENT_REVIEW_COLUMNS} ${PAYMENT_REVIEW_FROM} WHERE pt.id = $1`, [id],
    );
    if (!row) throw new Error('PAYMENT_REVIEW_NOT_FOUND');
    return mapPaymentReview(row);
  }

  /** Tìm bằng chứng gắn với giao dịch phục vụ luồng rà soát. */
  async paymentReviewEvidence(id: string, attemptId: string) {
    const result = await this.pool.query<Record<string, unknown>>(`SELECT pt.*, pa.provider_reference, pa.order_id AS selected_order_id
      FROM payment_transactions pt CROSS JOIN payment_attempts pa WHERE pt.id=$1 AND pa.id=$2`,[id,attemptId]);
    const row=result.rows[0];
    if (!row) throw new Error('PAYMENT_REVIEW_NOT_FOUND');
    return { row, event: { amountVnd: Number(row.amount_minor), eventId: String(row.provider_event_id),
      occurredAt: date(row.provider_occurred_at), protocolVersion: 1 as const, providerReference: String(row.provider_reference),
      ...(row.timing_basis === 'SANDBOX_RECEIPT' ? { timingBasis: 'SANDBOX_RECEIPT' as const } : {}),
      ...(typeof row.provider_transaction_ref==='string' ? { transactionReference: row.provider_transaction_ref } : {}) },
      payload: (row.raw_payload as { payload: unknown }).payload };
  }

  /** Khóa giao dịch rồi ghi quyết định rà soát theo trạng thái hiện tại. */
  async reviewPayment(actor: AuthPrincipal, id: string, input: ReviewPaymentDto): Promise<PaymentReviewRecord> {
    return withTransaction(this.pool, async (client) => {
      const locked = await client.query<Record<string, unknown>>('SELECT * FROM payment_transactions WHERE id=$1 FOR UPDATE',[id]);
      const current=locked.rows[0];
      if (!current) throw new Error('PAYMENT_REVIEW_NOT_FOUND');
      if (!['NO_ACTION','REFUND_CONFIRMED'].includes(input.resolution)) throw new Error('PAYMENT_REVIEW_INVALID_RESOLUTION');
      if (current.review_status !== 'OPEN') {
        if (current.review_resolution !== input.resolution || current.review_reason !== input.reason ||
            (input.resolution === 'REFUND_CONFIRMED' && (current.review_evidence as { refundReference?: string })?.refundReference !== input.refundReference)) {
          throw new Error('PAYMENT_REVIEW_ALREADY_CLOSED');
        }
      } else {
        await client.query(`UPDATE payment_transactions
          SET review_status=$2,review_reason=$3,review_resolution=$4,review_evidence=$5,
              reviewed_by_user_id=$6,reviewed_at=statement_timestamp() WHERE id=$1`,
        [id, input.resolution === 'NO_ACTION' ? 'CLOSED_NO_ACTION' : 'RESOLVED', input.reason,
          input.resolution, JSON.stringify(input.resolution === 'REFUND_CONFIRMED' ? { refundReference: input.refundReference } : {}), actor.sub]);
        await this.notifyPaymentReview(client, id, 'RESOLVED');
      }
      return this.getPaymentReview(id, client);
    });
  }

  private async notifyPaymentReview(client: PoolClient, transactionId: string, state: 'REQUIRED' | 'RESOLVED'): Promise<void> {
    const targets = await client.query<{ user_id: string; order_id: string | null; customer: boolean }>(`SELECT u.id AS user_id,pt.order_id,false AS customer
      FROM payment_transactions pt CROSS JOIN users u
      WHERE pt.id=$1 AND u.role='SYSTEM_ADMIN' AND u.status='ACTIVE'
      UNION ALL SELECT o.customer_user_id,pt.order_id,true
      FROM payment_transactions pt JOIN orders o ON o.id=pt.order_id WHERE pt.id=$1`, [transactionId]);
    if (targets.rows.length === 0) return;
    await this.notifications.enqueueInboxBatchInTransaction(client, targets.rows.map((target) => ({
      userId: target.user_id,
      eventKey: `payment-review:${transactionId}:${state}:${target.user_id}`,
      type: `${target.customer ? 'ORDER_PAYMENT_REVIEW' : 'PAYMENT_REVIEW'}_${state}`,
      title: state === 'REQUIRED' ? 'Thanh toán cần được kiểm tra' : 'Đã có kết quả kiểm tra thanh toán',
      content: target.customer ? 'Mở đơn hàng để xem trạng thái và bước tiếp theo.' : 'Mở danh sách kiểm tra thanh toán để xem bằng chứng.',
      data: { transactionId, orderId: target.order_id },
    })));
  }
}

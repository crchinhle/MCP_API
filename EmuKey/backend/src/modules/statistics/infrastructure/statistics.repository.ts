// Tổng hợp dữ liệu bán hàng theo phạm vi nhà cung cấp hoặc toàn hệ thống.
import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';

import type { StatisticsRange } from '../application/statistics.service.js';
import type { AdminStatisticsDto, ProviderStatisticsDto } from '../presentation/statistics.dto.js';

type AggregatedReport<T extends { summary: object }> =
  Omit<T, 'summary'> & { summary: Omit<T['summary'], 'averageOrderVnd'> };

const bounds = `
  bounds AS (
    SELECT $1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AS starts_at,
           ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AS ends_at
  ),
  days AS (
    SELECT $1::date + day_number AS day
    FROM generate_series(0, $2::date - $1::date) AS series(day_number)
  )`;

function paidOrders(providerScope: boolean) {
  return `
    paid AS (
      SELECT o.provider_user_id, o.customer_user_id, o.product_id, o.plan_id,
             o.price_vnd_snapshot, o.discount_vnd,
             (o.payment_accepted_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day
      FROM orders o CROSS JOIN bounds b
      WHERE o.order_status = 'PAYMENT_ACCEPTED'
        AND o.payment_accepted_at >= b.starts_at AND o.payment_accepted_at < b.ends_at
        ${providerScope ? 'AND o.provider_user_id = $3::uuid' : ''}
    ),
    paid_daily AS (
      SELECT day, sum(price_vnd_snapshot) AS revenue, count(*) AS paid_orders
      FROM paid GROUP BY day
    )`;
}

const salesSummary = `
  'revenueVnd', coalesce(sum(price_vnd_snapshot), 0),
  'paidOrders', count(*),
  'discountTotalVnd', coalesce(sum(discount_vnd), 0)`;

const dailySales = `
  'date', to_char(d.day, 'YYYY-MM-DD'),
  'revenueVnd', coalesce(p.revenue, 0),
  'paidOrders', coalesce(p.paid_orders, 0)`;

const topProducts = `
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'productId', r.id, 'productName', p.name, 'revenueVnd', r.revenue, 'paidOrders', r.paid_orders
  ) ORDER BY r.revenue DESC, r.id), '[]'::jsonb)
  FROM (
    SELECT product_id AS id, sum(price_vnd_snapshot) AS revenue, count(*) AS paid_orders
    FROM paid GROUP BY product_id ORDER BY revenue DESC, id LIMIT 5
  ) r JOIN products p ON p.id = r.id`;

const providerStatistics = `
  WITH ${bounds}, ${paidOrders(true)},
  created_orders AS (
    SELECT o.order_status, o.promotion_id, o.discount_vnd
    FROM orders o CROSS JOIN bounds b
    WHERE o.provider_user_id = $3::uuid
      AND o.created_at >= b.starts_at AND o.created_at < b.ends_at
  ),
  new_customers AS (
    SELECT count(*) AS total
    FROM (SELECT DISTINCT customer_user_id FROM paid) customers CROSS JOIN bounds b
    WHERE NOT EXISTS (
      SELECT 1 FROM orders history
      WHERE history.provider_user_id = $3::uuid
        AND history.customer_user_id = customers.customer_user_id
        AND history.order_status = 'PAYMENT_ACCEPTED'
        AND history.payment_accepted_at < b.starts_at
    )
  ),
  order_counts AS (
    SELECT count(*) FILTER (WHERE order_status IN ('WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT')) AS pending,
           count(*) FILTER (WHERE order_status IN ('CANCELLED', 'EXPIRED')) AS cancelled
    FROM created_orders
  ),
  promotion_usage AS (
    SELECT p.id, p.code,
           count(*) FILTER (WHERE o.order_status NOT IN ('CANCELLED', 'EXPIRED')) AS used_count,
           coalesce(sum(o.discount_vnd) FILTER (WHERE o.order_status NOT IN ('CANCELLED', 'EXPIRED')), 0) AS discount
    FROM created_orders o JOIN promotions p ON p.id = o.promotion_id AND p.provider_user_id = $3::uuid
    GROUP BY p.id, p.code
    ORDER BY p.id LIMIT 500
  )
  SELECT
    (SELECT jsonb_build_object(
      ${salesSummary},
      'newCustomers', (SELECT total FROM new_customers),
      'activeLicenses', (
        SELECT count(*) FROM licenses l
        WHERE l.provider_user_id = $3::uuid AND l.status = 'ACTIVE' AND l.expires_at > statement_timestamp()
      ),
      'pendingOrders', (SELECT pending FROM order_counts),
      'cancelledOrders', (SELECT cancelled FROM order_counts)
    ) FROM paid) AS summary,
    (SELECT jsonb_agg(jsonb_build_object(${dailySales}) ORDER BY d.day)
     FROM days d LEFT JOIN paid_daily p USING (day)) AS daily,
    (${topProducts}) AS "topProducts",
    (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'planId', r.id, 'planName', p.name, 'revenueVnd', r.revenue, 'paidOrders', r.paid_orders
    ) ORDER BY r.revenue DESC, r.id), '[]'::jsonb)
     FROM (
       SELECT plan_id AS id, sum(price_vnd_snapshot) AS revenue, count(*) AS paid_orders
       FROM paid GROUP BY plan_id ORDER BY revenue DESC, id LIMIT 5
     ) r JOIN plans p ON p.id = r.id) AS "topPlans",
    (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'promotionId', id, 'code', code, 'usedCount', used_count, 'discountTotalVnd', discount
    ) ORDER BY id), '[]'::jsonb) FROM promotion_usage) AS promotions`;

const adminStatistics = `
  WITH ${bounds}, ${paidOrders(false)},
  new_users AS (
    SELECT (u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day, u.role
    FROM users u CROSS JOIN bounds b
    WHERE u.role IN ('CUSTOMER', 'PROVIDER_ADMIN')
      AND u.created_at >= b.starts_at AND u.created_at < b.ends_at
  ),
  new_customers_daily AS (
    SELECT day, count(*) AS total FROM new_users WHERE role = 'CUSTOMER' GROUP BY day
  )
  SELECT
    (SELECT jsonb_build_object(
      ${salesSummary},
      'newCustomers', (SELECT count(*) FROM new_users WHERE role = 'CUSTOMER'),
      'newProviders', (SELECT count(*) FROM new_users WHERE role = 'PROVIDER_ADMIN'),
      'activeProviders', count(DISTINCT provider_user_id),
      'activeLicenses', (SELECT count(*) FROM licenses WHERE status = 'ACTIVE' AND expires_at > statement_timestamp())
    ) FROM paid) AS summary,
    (SELECT jsonb_agg(jsonb_build_object(
      ${dailySales}, 'newCustomers', coalesce(n.total, 0)
    ) ORDER BY d.day)
     FROM days d LEFT JOIN paid_daily p USING (day)
     LEFT JOIN new_customers_daily n USING (day)) AS daily,
    (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'providerUserId', r.id, 'providerName', coalesce(u.organization_name, u.display_name),
      'revenueVnd', r.revenue, 'paidOrders', r.paid_orders
    ) ORDER BY r.revenue DESC, r.id), '[]'::jsonb)
     FROM (
       SELECT provider_user_id AS id, sum(price_vnd_snapshot) AS revenue, count(*) AS paid_orders
       FROM paid GROUP BY provider_user_id ORDER BY revenue DESC, id LIMIT 5
     ) r JOIN users u ON u.id = r.id) AS "topProviders",
    (${topProducts}) AS "topProducts"`;

/** Tổng hợp dữ liệu bán hàng theo phạm vi nhà cung cấp hoặc toàn hệ thống. */
@Injectable()
export class StatisticsRepository {
  constructor(private readonly pool: Pool) {}

  /** Lấy báo cáo bán hàng giới hạn theo nhà cung cấp và khoảng ngày. */
  async provider(providerUserId: string, { from, to }: StatisticsRange) {
    const { rows: [report] } = await this.pool.query<AggregatedReport<ProviderStatisticsDto>>(
      providerStatistics, [from, to, providerUserId],
    );
    return report!;
  }

  /** Lấy báo cáo toàn hệ thống trong khoảng ngày được yêu cầu. */
  async admin({ from, to }: StatisticsRange) {
    const { rows: [report] } = await this.pool.query<AggregatedReport<AdminStatisticsDto>>(
      adminStatistics, [from, to],
    );
    return report!;
  }
}

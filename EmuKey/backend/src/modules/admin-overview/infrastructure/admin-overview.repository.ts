// Tổng hợp các số đếm vận hành từ PostgreSQL cho trang quản trị.
import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';

interface OverviewCountsRow {
  totalUsers: number;
  activeProviderAdmins: number;
  publishedDocuments: number;
  pendingDocuments: number;
  openPaymentReviews: number;
  pendingInvitations: number;
  expiredInvitations: number;
  acceptedInvitations: number;
}

/** Tổng hợp các số đếm vận hành từ PostgreSQL cho trang quản trị. */
@Injectable()
export class AdminOverviewRepository {
  constructor(private readonly pool: Pool) {}

  /** Tổng hợp số đếm cho màn hình tổng quan quản trị. */
  async counts() {
    // Whole-table counts; semantics mirror the system console's client-side rules.
    const { rows: [row] } = await this.pool.query<OverviewCountsRow>(
      `WITH listed_users AS (
         SELECT role, status FROM users
       ), listed_documents AS (
         SELECT p.provider_user_id, kd.logical_document_key, kd.version, kd.status, kd.is_current
         FROM knowledge_documents kd JOIN products p ON p.id = kd.product_id
       ), ready_documents AS (
         SELECT * FROM (
           SELECT provider_user_id, logical_document_key, version, status, is_current,
                  max(version) FILTER (WHERE is_current) OVER (
                    PARTITION BY provider_user_id, logical_document_key
                  ) AS current_version
           FROM listed_documents
         ) windowed WHERE status = 'READY'
       ), listed_reviews AS (
         SELECT review_status FROM payment_transactions
         WHERE review_status = 'OPEN'
       ), listed_invitations AS (
         SELECT accepted_at, expires_at FROM provider_invitations
       ), user_counts AS (
         SELECT count(*)::int AS "totalUsers", count(*) FILTER (
           WHERE role = 'PROVIDER_ADMIN' AND status = 'ACTIVE'
         )::int AS "activeProviderAdmins"
         FROM listed_users
       ), document_counts AS (
         SELECT count(DISTINCT (provider_user_id, logical_document_key)) FILTER (
           WHERE is_current
         )::int AS "publishedDocuments", count(*) FILTER (
           WHERE NOT is_current AND (current_version IS NULL OR current_version <= version)
         )::int AS "pendingDocuments"
         FROM ready_documents
       ), invitation_counts AS (
         SELECT count(*) FILTER (WHERE accepted_at IS NULL AND expires_at >= $1)::int AS "pendingInvitations",
                count(*) FILTER (WHERE accepted_at IS NULL AND expires_at < $1)::int AS "expiredInvitations",
                count(*) FILTER (WHERE accepted_at IS NOT NULL)::int AS "acceptedInvitations"
         FROM listed_invitations
       )
       SELECT user_counts.*, document_counts.*, invitation_counts.*,
              (SELECT count(*)::int FROM listed_reviews WHERE review_status = 'OPEN') AS "openPaymentReviews"
       FROM user_counts CROSS JOIN document_counts CROSS JOIN invitation_counts`,
      // Match the invitation mapper's millisecond precision and inclusive expiry check.
      [new Date(Date.now() + 1)],
    );
    const { pendingInvitations, expiredInvitations, acceptedInvitations, ...counts } = row!;
    return {
      ...counts,
      invitations: { PENDING: pendingInvitations, EXPIRED: expiredInvitations, ACCEPTED: acceptedInvitations },
    };
  }
}

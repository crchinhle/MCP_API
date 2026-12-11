// Thực thi các truy vấn PostgreSQL cho tài khoản, hồ sơ và lời mời nhà cung cấp.
import { Pool } from 'pg';

import { withTransaction } from '../../platform/database/with-transaction.js';
import { cursorTimestampKey, paginate, parsePagination, type Pagination } from '../../platform/http/cursor-pagination.js';
import type { AuthPrincipal, IdentityUser, PrincipalState, PublicIdentityUser, UserState, ProviderInvitation, ProviderInvitationInput, ProviderInvitationPreview, ProviderOnboardingInput } from './identity.types.js';

const publicUserColumns = `id, email, display_name, role, status, session_version,
  customer_type, email_verified_at, organization_name, phone, address`;
const passwordUserColumns = `${publicUserColumns}, password_hash, locked_until, failed_login_count`;
const invitationColumns = 'id, email, created_at, expires_at, sent_at, accepted_at';

interface CursorRow extends Record<string, unknown> {
  id: string;
  cursor_key: string;
}

function timestampKey(column: 'created_at' | 'updated_at') {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_key`;
}

function cursorKey(row: CursorRow) {
  return { k: row.cursor_key, id: row.id };
}

function mapPublicUser(row: Record<string, unknown>): PublicIdentityUser {
  return {
    address: row.address as string | null,
    customerType: row.customer_type as IdentityUser['customerType'],
    displayName: String(row.display_name),
    email: String(row.email),
    emailVerifiedAt: row.email_verified_at ? dateValue(row.email_verified_at) : null,
    id: String(row.id),
    organizationName: row.organization_name as string | null,
    phone: row.phone as string | null,
    role: row.role as IdentityUser['role'],
    sessionVersion: Number(row.session_version),
    status: row.status as UserState,
  };
}

function mapUser(value: unknown): IdentityUser {
  const row = value as Record<string, unknown>;
  const lockedUntil = row.locked_until;
  return {
    ...mapPublicUser(row),
    failedLoginCount: Number(row.failed_login_count),
    lockedUntil:
      lockedUntil instanceof Date
        ? lockedUntil
        : typeof lockedUntil === 'string'
          ? new Date(lockedUntil)
          : null,
    passwordHash: String(row.password_hash),
  };
}

function dateValue(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

/** Lưu thay đổi tài khoản và các bản ghi liên quan theo transaction. */
export class IdentityRepository {
  constructor(
    private readonly pool: Pool,
  ) {}

  /** Ghi lời mời theo email và áp dụng điều kiện tạo lại. */
  async createProviderInvitation(actor: AuthPrincipal, input: ProviderInvitationInput, tokenHash: string): Promise<ProviderInvitation> {
    return withTransaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity-email:${input.email.trim().toLowerCase()}`]);
      const existing = await client.query(
        'SELECT id FROM users WHERE email = $1',
        [input.email],
      );
      if (existing.rows.length) throw new Error('PROVIDER_IDENTITY_CONFLICT');
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO provider_invitations
          (email, token_hash, invited_by_user_id, expires_at)
         VALUES ($1, decode($2, 'hex'), $3, now() + interval '24 hours')
         ON CONFLICT (email) DO UPDATE SET
           token_hash = EXCLUDED.token_hash, invited_by_user_id = EXCLUDED.invited_by_user_id,
           expires_at = EXCLUDED.expires_at, sent_at = NULL, updated_at = now()
         WHERE provider_invitations.accepted_at IS NULL
         RETURNING ${invitationColumns}`,
        [input.email, tokenHash, actor.sub],
      );
      if (!result.rows[0]) throw new Error('PROVIDER_IDENTITY_CONFLICT');
      const invitation = this.mapInvitation(result.rows[0]);
      return invitation;
    });
  }

  /** Đọc danh sách lời mời theo cursor ổn định. */
  async listProviderInvitations(pagination: Pagination = parsePagination({})) {
    const { cursor, limit } = pagination;
    const result = await this.pool.query<CursorRow>(
      `SELECT ${invitationColumns}, ${timestampKey('updated_at')}
       FROM provider_invitations
       ${cursor ? 'WHERE (updated_at, id) < ($2::timestamptz, $3::uuid)' : ''}
       ORDER BY updated_at DESC, id DESC LIMIT $1`,
      cursor ? [limit + 1, cursorTimestampKey(cursor), cursor.id] : [limit + 1],
    );
    const { items, nextCursor } = paginate(result.rows, limit, cursorKey);
    return { items: items.map((row) => this.mapInvitation(row)), nextCursor };
  }

  /** Ghi thời điểm gửi lời mời thành công. */
  async markProviderInvitationSent(id: string, tokenHash: string): Promise<boolean> {
    const result = await this.pool.query("UPDATE provider_invitations SET sent_at = now() WHERE id = $1 AND token_hash = decode($2, 'hex')", [id, tokenHash]);
    return result.rowCount === 1;
  }

  /** Tạo tài khoản nhà cung cấp và đánh dấu đã dùng lời mời trong cùng transaction. */
  async acceptProviderInvitation(tokenHash: string, passwordHash: string, profile: ProviderOnboardingInput & { providerChainNamespace: string }): Promise<PublicIdentityUser | null> {
    return withTransaction(this.pool, async (client) => {
      // Gom tạo tài khoản và xác nhận lời mời đã dùng để retry không để lại trạng thái dở dang.
      const target = await client.query<{ email: string }>("SELECT email FROM provider_invitations WHERE token_hash = decode($1, 'hex')", [tokenHash]);
      if (!target.rows[0]) return null;
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity-email:${target.rows[0].email.trim().toLowerCase()}`]);
      // Row lock plus a conditional update makes acceptance single-use across processes.
      const pending = await client.query<Record<string, unknown>>(
        `SELECT i.id, i.email, i.provider_chain_address, i.provider_chain_namespace FROM provider_invitations i JOIN users inviter ON inviter.id = i.invited_by_user_id
         WHERE i.token_hash = decode($1, 'hex') AND i.accepted_at IS NULL AND i.expires_at > clock_timestamp()
           AND inviter.role = 'SYSTEM_ADMIN' AND inviter.status = 'ACTIVE'
         FOR UPDATE OF i`, [tokenHash],
      );
      const invitation = pending.rows[0];
      if (!invitation) return null;
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO users (email, password_hash, display_name, role, status, organization_name,
                            provider_chain_address, provider_chain_namespace, email_verified_at)
         VALUES ($1, $2, $3, 'PROVIDER_ADMIN', 'ACTIVE', $4, $5, $6, now()) RETURNING ${publicUserColumns}`,
        [invitation.email, passwordHash, profile.displayName, profile.organizationName, invitation.provider_chain_address, invitation.provider_chain_namespace ?? profile.providerChainNamespace],
      );
      if (!result.rows[0]) throw new Error('PROVIDER_IDENTITY_CONFLICT');
      const user = mapPublicUser(result.rows[0]);
      await client.query('UPDATE provider_invitations SET accepted_at = now(), accepted_user_id = $2, updated_at = now() WHERE id = $1', [invitation.id, user.id]);
      return user;
    });
  }

  /** Tìm lời mời còn hiệu lực bằng hash của token. */
  async findPendingProviderInvitation(tokenHash: string): Promise<ProviderInvitationPreview | null> {
    const result = await this.pool.query<{ email: string; expires_at: Date }>(
      `SELECT i.email, i.expires_at FROM provider_invitations i JOIN users inviter ON inviter.id = i.invited_by_user_id
       WHERE token_hash = decode($1, 'hex') AND accepted_at IS NULL AND expires_at > clock_timestamp()
         AND inviter.role = 'SYSTEM_ADMIN' AND inviter.status = 'ACTIVE'`, [tokenHash],
    );
    const row = result.rows[0];
    return row ? { email: row.email, expiresAt: dateValue(row.expires_at).toISOString() } : null;
  }

  private mapInvitation(row: Record<string, unknown>): ProviderInvitation {
    return {
      id: String(row.id), email: String(row.email), createdAt: dateValue(row.created_at).toISOString(),
      expiresAt: dateValue(row.expires_at).toISOString(), sentAt: row.sent_at ? dateValue(row.sent_at).toISOString() : null,
      status: row.accepted_at ? 'ACCEPTED' : dateValue(row.expires_at).getTime() <= Date.now() ? 'EXPIRED' : 'PENDING',
    };
  }

  /** Tạo tài khoản và hồ sơ khách hàng trong cùng transaction. */
  async createCustomer(input: {
    customerType: 'BUSINESS' | 'INDIVIDUAL' | 'STUDENT';
    displayName: string;
    email: string;
    passwordHash: string;
  }): Promise<PublicIdentityUser | null> {
    return withTransaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity-email:${input.email.trim().toLowerCase()}`]);
      const reserved = await client.query('SELECT id FROM provider_invitations WHERE email = $1 AND accepted_at IS NULL AND expires_at > clock_timestamp()', [input.email.trim().toLowerCase()]);
      if (reserved.rows.length) return null;
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO users
          (email, password_hash, display_name, role, status, customer_type)
         VALUES ($1, $2, $3, 'CUSTOMER', 'PENDING_EMAIL_VERIFICATION', $4)
         ON CONFLICT (email) DO NOTHING
         RETURNING ${publicUserColumns}`,
        [
          input.email.trim().toLowerCase(),
          input.passwordHash,
          input.displayName.trim(),
          input.customerType,
        ],
      );
      if (!result.rows[0]) return null;
      const user = mapPublicUser(result.rows[0]);
      return user;
    });
  }

  /** Chuyển tài khoản khách hàng sang trạng thái hoạt động. */
  async activateCustomer(id: string): Promise<PublicIdentityUser | null> {
    return withTransaction(this.pool, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE users
         SET status='ACTIVE', email_verified_at=now(), updated_at=now()
         WHERE id=$1 AND role='CUSTOMER'
           AND status='PENDING_EMAIL_VERIFICATION'
         RETURNING ${publicUserColumns}`,
        [id],
      );
      if (!result.rows[0]) return null;
      return mapPublicUser(result.rows[0]);
    });
  }

  /** Tìm thông tin tài khoản qua email. */
  async findByEmail(email: string): Promise<PublicIdentityUser | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT ${publicUserColumns} FROM users WHERE email = $1 LIMIT 1`,
      [email.trim().toLowerCase()],
    );
    return result.rows[0] ? mapPublicUser(result.rows[0]) : null;
  }

  /** Đọc thông tin tài khoản theo ID. */
  async findById(id: string): Promise<PublicIdentityUser | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT ${publicUserColumns} FROM users WHERE id = $1 LIMIT 1`, [id],
    );
    return result.rows[0] ? mapPublicUser(result.rows[0]) : null;
  }

  /** Đọc thông tin xác thực cần thiết để kiểm tra lần đăng nhập. */
  async findByEmailForLogin(email: string): Promise<IdentityUser | null> {
    const result = await this.pool.query(
      `SELECT ${passwordUserColumns} FROM users WHERE email = $1 LIMIT 1`, [email],
    );
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  /** Lấy hash mật khẩu để dịch vụ kiểm tra thông tin xác thực. */
  async findPasswordHash(id: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1 LIMIT 1', [id],
    );
    return rows[0]?.password_hash ?? null;
  }

  /** Đọc trạng thái và dữ liệu phân quyền của tài khoản. */
  async findPrincipal(id: string): Promise<PrincipalState | null> {
    const { rows: [row] } = await this.pool.query<{
      id: string; role: PrincipalState['role']; status: UserState; session_version: number;
    }>('SELECT id, role, status, session_version FROM users WHERE id = $1 LIMIT 1', [id]);
    return row ? { id: row.id, role: row.role, status: row.status, sessionVersion: row.session_version } : null;
  }

  /** Phân trang tài khoản với các bộ lọc quản trị. */
  async listUsers(query?: string, pagination: Pagination = parsePagination({})) {
    const { cursor, limit } = pagination;
    const parameters: Array<string | number> = [limit + 1];
    const filters: string[] = [];
    const value = query?.trim();
    if (value) {
      parameters.push(`%${value}%`);
      filters.push('(email ILIKE $2 OR display_name ILIKE $2)');
    }
    if (cursor) {
      const offset = parameters.length + 1;
      parameters.push(cursorTimestampKey(cursor), cursor.id);
      filters.push(`(created_at, id) < ($${offset}::timestamptz, $${offset + 1}::uuid)`);
    }
    const result = await this.pool.query<CursorRow>(
      `SELECT ${publicUserColumns}, ${timestampKey('created_at')}
       FROM users
       ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC LIMIT $1`,
      parameters,
    );
    const { items, nextCursor } = paginate(result.rows, limit, cursorKey);
    return { items: items.map(mapPublicUser), nextCursor };
  }

  /** Lưu hash mới trong transaction cập nhật thông tin bảo mật. */
  async updatePassword(id: string, passwordHash: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const result = await client.query<{ role: string }>(
        `UPDATE users
         SET password_hash = $2, session_version = session_version + 1,
             updated_at = now()
         WHERE id = $1 RETURNING role`,
        [id, passwordHash],
      );
      const row = result.rows[0];
      if (!row) throw new Error('USER_NOT_FOUND');
    });
  }

  /** Tăng số lần đăng nhập sai và áp dụng điều kiện khóa. */
  async recordFailedLogin(
    email: string,
    threshold: number,
    lockedUntil: Date,
  ): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query<{ id: string; role: string }>(
        // Tăng bộ đếm và đánh giá khóa tài khoản trong một câu lệnh để không mất lần sai khi đăng nhập đồng thời.
        `UPDATE users
         SET failed_login_count = failed_login_count + 1,
             status = CASE
               WHEN failed_login_count + 1 >= $2 THEN 'LOCKED'
               ELSE status
             END,
             locked_until = CASE
               WHEN failed_login_count + 1 >= $2 THEN $3
               ELSE locked_until
             END,
             updated_at = now()
         WHERE email = $1 AND status = 'ACTIVE'
         RETURNING id, role`,
        [email.trim().toLowerCase(), threshold, lockedUntil],
      );
    });
  }

  /** Mở lại tài khoản có thời hạn khóa tự động đã qua. */
  async unlockExpired(id: string): Promise<IdentityUser | null> {
    const result = await this.pool.query(
      `UPDATE users
       SET status = 'ACTIVE', failed_login_count = 0, locked_until = NULL,
           updated_at = now()
       WHERE id = $1 AND status = 'LOCKED' AND locked_until <= now()
       RETURNING ${passwordUserColumns}`,
      [id],
    );
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  /** Ghi lần đăng nhập thành công và cập nhật dữ liệu bảo mật liên quan. */
  async touchLogin(id: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query<{ role: string }>(
        `UPDATE users
         SET last_login_at = now(), failed_login_count = 0, locked_until = NULL,
             updated_at = now()
         WHERE id = $1 RETURNING role`,
        [id],
      );
    });
  }

  /** Tăng phiên bản bảo mật để các phiên đã phát hành mất hiệu lực. */
  async bumpSessionVersion(id: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query<{ role: string }>(
        `UPDATE users
         SET session_version = session_version + 1, updated_at = now()
         WHERE id = $1 RETURNING role`,
        [id],
      );
    });
  }

  /** Kiểm tra quyền và ghi chuyển trạng thái tài khoản trong transaction. */
  async changeStateByAdmin(
    targetId: string,
    status: UserState,
  ): Promise<PublicIdentityUser> {
    return withTransaction(this.pool, async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('emukey:user-admin-state'))",
      );
      const target = await client.query<{ role: IdentityUser['role']; status: UserState }>(
        // Khóa tài khoản trước khi xét trạng thái để các thao tác quản trị không ghi đè kết quả của nhau.
        'SELECT role, status FROM users WHERE id = $1 LIMIT 1 FOR UPDATE', [targetId],
      );
      if (!target.rows[0]) throw new Error('USER_NOT_FOUND');
      const targetRow = target.rows[0];
      const currentStatus = targetRow.status;
      const transitionAllowed =
        (status === 'LOCKED' && currentStatus === 'ACTIVE') ||
        (status === 'ACTIVE' && currentStatus === 'LOCKED') ||
        (status === 'DISABLED' &&
          (currentStatus === 'ACTIVE' || currentStatus === 'LOCKED'));
      if (!transitionAllowed) throw new Error('INVALID_USER_STATE_TRANSITION');
      if (
        targetRow.role === 'SYSTEM_ADMIN' &&
        currentStatus === 'ACTIVE' &&
        status !== 'ACTIVE'
      ) {
        const count = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM users
           WHERE role = 'SYSTEM_ADMIN' AND status = 'ACTIVE'`,
        );
        if ((count.rows[0]?.count ?? 0) < 2) {
          throw new Error('LAST_ACTIVE_SYSTEM_ADMIN');
        }
      }
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE users
         SET status = $2::varchar, session_version = session_version + 1,
             locked_until = CASE WHEN $2::varchar = 'LOCKED' THEN locked_until ELSE NULL END,
             updated_at = now()
         WHERE id = $1 RETURNING ${publicUserColumns}`,
        [targetId, status],
      );
      return mapPublicUser(updated.rows[0]!);
    });
  }

  /** Ghi hồ sơ và trả thông tin tài khoản sau cập nhật. */
  async updateProfile(
    id: string,
    fields: Record<string, string | null>,
  ): Promise<PublicIdentityUser | null> {
    const allowed = ['display_name', 'organization_name', 'phone', 'address'];
    const entries = Object.entries(fields).filter(([key]) => allowed.includes(key));
    if (entries.length === 0) return this.findById(id);
    return withTransaction(this.pool, async (client) => {
      const sets = entries.map(([key], index) => `${key} = $${index + 2}`).join(', ');
      const result = await client.query<Record<string, unknown>>(
        `UPDATE users SET ${sets}, updated_at = now()
         WHERE id = $1 RETURNING ${publicUserColumns}`,
        [id, ...entries.map(([, value]) => value)],
      );
      if (!result.rows[0]) return null;
      return mapPublicUser(result.rows[0]);
    });
  }
}

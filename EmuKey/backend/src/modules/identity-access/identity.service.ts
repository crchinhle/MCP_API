// Điều phối vòng đời tài khoản, xác minh qua email và quản lý phiên xác thực.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import type { Redis } from 'ioredis';
import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';

import type { Pagination } from '../../platform/http/cursor-pagination.js';
import { enforceFixedWindowRateLimit } from '../../platform/redis/fixed-window-rate-limit.js';
import { Argon2Admission } from '../../platform/security/argon2-admission.js';

import type {
  AuthPrincipal,
  IdentityUser,
  PrincipalState,
  PublicIdentityUser,
  UserState,
  ProviderInvitation,
  ProviderInvitationInput,
  ProviderInvitationPreview,
  ProviderOnboardingInput,
} from './identity.types.js';

/** Định nghĩa các thao tác lưu trữ tài khoản mà dịch vụ danh tính cần. */
export interface PasswordRepository {
  createProviderInvitation(actor: AuthPrincipal, input: ProviderInvitationInput, tokenHash: string): Promise<ProviderInvitation>;
  /** Đọc danh sách lời mời đã phân trang từ kho dữ liệu. */
  listProviderInvitations(pagination: Pagination): Promise<{ items: ProviderInvitation[]; nextCursor: string | null }>;
  markProviderInvitationSent(id: string, tokenHash: string): Promise<boolean>;
  /** Kiểm tra lời mời và băm mật khẩu trước khi tạo tài khoản nhà cung cấp. */
  acceptProviderInvitation(tokenHash: string, passwordHash: string, profile: ProviderOnboardingInput & { providerChainNamespace: string }): Promise<PublicIdentityUser | null>;
  findPendingProviderInvitation(tokenHash: string): Promise<ProviderInvitationPreview | null>;
  activateCustomer(id: string): Promise<PublicIdentityUser | null>;
  bumpSessionVersion(id: string): Promise<void>;
  changeStateByAdmin(
    targetId: string,
    status: UserState,
  ): Promise<PublicIdentityUser>;
  createCustomer(input: {
    customerType: 'BUSINESS' | 'INDIVIDUAL' | 'STUDENT';
    displayName: string;
    email: string;
    passwordHash: string;
  }): Promise<PublicIdentityUser | null>;
  findByEmail(email: string): Promise<PublicIdentityUser | null>;
  findById(id: string): Promise<PublicIdentityUser | null>;
  findByEmailForLogin(email: string): Promise<IdentityUser | null>;
  findPasswordHash(id: string): Promise<string | null>;
  findPrincipal(id: string): Promise<PrincipalState | null>;
  /** Phân trang kết quả tài khoản và chuẩn hóa dữ liệu công khai. */
  listUsers(query: string | undefined, pagination: Pagination): Promise<{ items: PublicIdentityUser[]; nextCursor: string | null }>;
  recordFailedLogin(
    email: string,
    threshold: number,
    lockedUntil: Date,
  ): Promise<void>;
  touchLogin(id: string): Promise<void>;
  unlockExpired(id: string): Promise<IdentityUser | null>;
  updatePassword(id: string, passwordHash: string): Promise<void>;
  /** Kiểm tra dữ liệu hồ sơ trước khi cập nhật tài khoản. */
  updateProfile(
    id: string,
    fields: Record<string, string | null>,
  ): Promise<PublicIdentityUser | null>;
}

/** Giới hạn các thao tác Redis dùng cho token và phiên. */
export interface IdentityRedis extends Pick<Redis, 'eval'> {
  del(key: string): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<unknown>;
}

/** Tách việc phát hành token khỏi kênh gửi email. */
export interface IdentityTokenDelivery {
  sendProviderInvitation?(email: string, token: string): Promise<void>;
  sendLicensingActionVerification?(email: string, token: string, action: string): Promise<void>;
  sendEmailVerification(email: string, token: string): Promise<void>;
  sendPasswordReset(email: string, token: string): Promise<void>;
}

interface RefreshSession {
  familyId: string;
  id: string;
  version: number;
}

const REFRESH_TTL = 2_592_000;
const REFRESH_RETRY_TTL = 60;
const REFRESH_REQUEST_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const RESET_TTL = 3_600;
const VERIFY_TTL = 86_400;
const LOGIN_LIMIT = 10;
const RESET_LIMIT = 5;
const LOGIN_RATE_WINDOW = 60;
const LOGIN_LOCK_THRESHOLD = 5;
const LOGIN_LOCK_MILLISECONDS = 15 * 60 * 1_000;

/** Kết hợp kho tài khoản, Redis, email và JWT để thực thi các luồng danh tính. */
@Injectable()
export class IdentityService {
  constructor(
    private readonly repo: PasswordRepository,
    private readonly redis: IdentityRedis,
    private readonly secret: Uint8Array,
    private readonly delivery: IdentityTokenDelivery,
    private readonly accessTtl = 900,
    private readonly argon2Admission = new Argon2Admission(),
  ) {
    if (!delivery) throw new Error('IDENTITY_TOKEN_DELIVERY_REQUIRED');
  }

  private digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private async issueOneTime(
    namespace: string,
    value: string,
    ttl: number,
  ): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.redis.set(`${namespace}:${this.digest(token)}`, value, 'EX', ttl);
    return token;
  }

  private async consume(
    namespace: string,
    token: string | undefined,
  ): Promise<string | null> {
    if (!token) return null;
    const key = `${namespace}:${this.digest(token)}`;
    // Đọc và xóa trong cùng script Redis để hai request song song không dùng lại cùng token.
    const value = await this.redis.eval(
      "local v=redis.call('GET',KEYS[1]); if v then redis.call('DEL',KEYS[1]); end; return v",
      1,
      key,
    );
    return typeof value === 'string' ? value : null;
  }

  private async rateLimit(scope: string, subject: string, limit: number): Promise<void> {
    const key = `rate:${scope}:${this.digest(subject.toLowerCase())}`;
    await enforceFixedWindowRateLimit(this.redis, key, limit, LOGIN_RATE_WINDOW);
  }

  /** Phát hành lời mời nhà cung cấp và gửi đường dẫn chứa token qua email. */
  async inviteProvider(actor: AuthPrincipal, input: ProviderInvitationInput) {
    this.requireSystemAdmin(actor);
    if (!this.delivery.sendProviderInvitation) throw new ServiceUnavailableException({ code: 'INVITATION_DELIVERY_UNAVAILABLE' });
    const token = randomBytes(32).toString('base64url');
    const tokenHash = this.digest(token);
    let invitation: ProviderInvitation;
    try {
      invitation = await this.repo.createProviderInvitation(actor, {
        email: input.email.trim().toLowerCase(),
      }, tokenHash);
    } catch (error) { this.translateInvitationConflict(error); throw error; }
    try {
      await this.delivery.sendProviderInvitation(invitation.email, token);
    } catch {
      throw new ServiceUnavailableException({ code: 'INVITATION_EMAIL_FAILED', message: 'Lời mời đã được lưu nhưng chưa xác nhận gửi email thành công. Hãy gửi lại lời mời.' });
    }
    if (!(await this.repo.markProviderInvitationSent(invitation.id, tokenHash))) {
      throw new ConflictException({ code: 'INVITATION_REPLACED', message: 'Lời mời đã được gửi lại trong lúc xử lý. Hãy tải lại danh sách.' });
    }
    return { ...invitation, sentAt: new Date().toISOString() };
  }

  /** Đọc danh sách lời mời đã phân trang từ kho dữ liệu. */
  listProviderInvitations(actor: AuthPrincipal, pagination: Pagination) {
    this.requireSystemAdmin(actor);
    return this.repo.listProviderInvitations(pagination);
  }

  /** Tra cứu lời mời bằng token trước khi người nhận tạo tài khoản. */
  async inspectProviderInvitation(token: string, requester = 'internal') {
    await this.rateLimit('provider-invitation-inspect', requester, LOGIN_LIMIT);
    const preview = await this.repo.findPendingProviderInvitation(this.digest(token));
    if (!preview) throw this.invalidInvitation();
    return preview;
  }

  private invalidInvitation() {
    return new BadRequestException({ code: 'INVALID_OR_EXPIRED_INVITATION', message: 'Lời mời không hợp lệ, đã hết hạn hoặc đã được sử dụng.' });
  }

  /** Kiểm tra lời mời và băm mật khẩu trước khi tạo tài khoản nhà cung cấp. */
  async acceptProviderInvitation(token: string, password: string, profile: ProviderOnboardingInput, requester = 'internal') {
    await this.rateLimit('provider-invitation-accept', requester, LOGIN_LIMIT);
    const tokenHash = this.digest(token);
    if (!(await this.repo.findPendingProviderInvitation(tokenHash))) throw this.invalidInvitation();
    const passwordHash = await this.argon2Admission.run(() => argon2.hash(password));
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const user = await this.repo.acceptProviderInvitation(tokenHash, passwordHash, {
          displayName: profile.displayName.trim(), organizationName: profile.organizationName.trim(),
          providerChainNamespace: `provider-${randomUUID()}`,
        });
        if (!user) throw this.invalidInvitation();
        return { id: user.id, email: user.email, displayName: user.displayName, role: user.role, status: user.status };
      } catch (error) {
        const conflict = error as { code?: string; constraint?: string };
        if (conflict.code === '23505' && conflict.constraint === 'uq_users_provider_chain_namespace' && attempt < 2) continue;
        this.translateInvitationConflict(error); throw error;
      }
    }
    throw this.invalidInvitation();
  }

  private requireSystemAdmin(actor: AuthPrincipal): void {
    if (actor.role !== 'SYSTEM_ADMIN') throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Chỉ quản trị hệ thống được mời nhà cung cấp.' });
  }

  private translateInvitationConflict(error: unknown): void {
    if ((error as { code?: string }).code === '23505' || (error instanceof Error && error.message === 'PROVIDER_IDENTITY_CONFLICT')) {
      throw new ConflictException({ code: 'PROVIDER_IDENTITY_CONFLICT', message: 'Email đã có tài khoản hoặc thông tin định danh bị trùng. Vui lòng kiểm tra lại.' });
    }
  }

  /** Tạo tài khoản chờ xác minh và gửi email kích hoạt. */
  async register(input: {
    customerType: 'BUSINESS' | 'INDIVIDUAL' | 'STUDENT';
    displayName: string;
    email: string;
    password: string;
  }) {
    const email = input.email.trim().toLowerCase();
    await this.rateLimit('register', email, 3);
    const user = await this.repo.createCustomer({
      customerType: input.customerType,
      displayName: input.displayName,
      email,
      passwordHash: await this.argon2Admission.run(() => argon2.hash(input.password)),
    });
    if (!user) {
      throw new ConflictException({
        code: 'EMAIL_ALREADY_REGISTERED',
        message: 'Email is already registered.',
      });
    }
    const token = await this.issueOneTime('verify-email', user.id, VERIFY_TTL);
    await this.delivery.sendEmailVerification(user.email, token);
    return { accepted: true };
  }

  /** Cấp token xác minh mới cho tài khoản đủ điều kiện. */
  async resendVerification(emailValue: string): Promise<void> {
    const email = emailValue.trim().toLowerCase();
    await this.rateLimit('verify-resend', email, 3);
    const user = await this.repo.findByEmail(email);
    if (user?.role === 'CUSTOMER' && user.status === 'PENDING_EMAIL_VERIFICATION') {
      const token = await this.issueOneTime('verify-email', user.id, VERIFY_TTL);
      await this.delivery.sendEmailVerification(user.email, token);
    }
  }

  /** Tiêu thụ token một lần để kích hoạt tài khoản. */
  async verifyEmail(token: string): Promise<void> {
    const id = await this.consume('verify-email', token);
    if (!id || !(await this.repo.activateCustomer(id))) {
      throw new BadRequestException({
        code: 'INVALID_OR_EXPIRED_TOKEN',
        message: 'Verification token is invalid or expired.',
      });
    }
  }

  /** Gửi mã xác minh email gắn với yêu cầu thao tác license. */
  async issueLicensingActionVerification(userId: string, licenseId: string, action: string, deviceId?: string): Promise<void> {
    const user = await this.repo.findById(userId);
    if (!user || user.role !== 'CUSTOMER' || !user.emailVerifiedAt) {
      throw new UnauthorizedException({ code: 'EMAIL_NOT_VERIFIED', message: 'Email verification is required.' });
    }
    await this.rateLimit('licensing-action', `${userId}:${licenseId}:${action}`, 3);
    const token = await this.issueOneTime('licensing-action', JSON.stringify({ action, deviceId: deviceId ?? null, licenseId, userId }), 900);
    if (!this.delivery.sendLicensingActionVerification) throw new Error('LICENSING_ACTION_EMAIL_UNAVAILABLE');
    await this.delivery.sendLicensingActionVerification(user.email, token, action);
  }

  /** Xác nhận bằng chứng email để cấp token thao tác license. */
  async resolveLicensingActionVerification(token: string | undefined, userId: string): Promise<{ action: string; deviceId: string | null; licenseId: string; expiresAt: string }> {
    if (!token) throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
    const key = `licensing-action:${this.digest(token)}`;
    const value = await this.redis.get(key);
    if (!value) throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
    try {
      const data = JSON.parse(value) as { action?: string; deviceId?: string | null; licenseId?: string; userId?: string; expiresAt?: string };
      if (data.userId !== userId || typeof data.action !== 'string' || typeof data.licenseId !== 'string') throw new Error('mismatch');
      return {
        action: data.action,
        deviceId: data.deviceId ?? null,
        licenseId: data.licenseId,
        // Redis TTL remains authoritative; this value is informational only.
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      };
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
    }
  }

  /** Chỉ tiêu thụ token khi đúng người dùng, license, thao tác và thiết bị. */
  async consumeLicensingActionVerification(token: string | undefined, userId: string, licenseId: string, action: string, deviceId?: string): Promise<void> {
    if (!token) throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
    const key = `licensing-action:${this.digest(token)}`;
    const value = await this.redis.get(key);
    if (!value) throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
    try {
      const data = JSON.parse(value) as { action?: string; deviceId?: string | null; licenseId?: string; userId?: string };
      if (data.action !== action || data.deviceId !== (deviceId ?? null) || data.licenseId !== licenseId || data.userId !== userId) throw new Error('mismatch');
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
    }
    // Kiểm tra dữ liệu ràng buộc và xóa token nguyên tử để token không bị dùng lại hoặc dùng sai thao tác.
    const consumed = await this.redis.eval(
      "if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('DEL',KEYS[1]); return 1; end; return 0",
      1,
      key,
      value,
    );
    if (Number(consumed) !== 1) throw new UnauthorizedException({ code: 'INVALID_OR_EXPIRED_ACTION_TOKEN', message: 'The email verification token is invalid or expired.' });
  }

  /** Gửi email đặt lại mật khẩu khi tài khoản phù hợp. */
  async forgotPassword(email: string): Promise<void> {
    await this.rateLimit('password-forgot', email, 3);
    const user = await this.repo.findByEmail(email);
    if (user && user.status !== 'DISABLED') {
      const token = await this.issueOneTime('reset', user.id, RESET_TTL);
      await this.delivery.sendPasswordReset(user.email, token);
    }
  }

  /** Đổi mật khẩu bằng token một lần và cập nhật hiệu lực phiên. */
  async resetPassword(token: string, password: string): Promise<void> {
    await this.rateLimit('password-reset', token, RESET_LIMIT);
    const id = await this.redis.get(`reset:${this.digest(token)}`);
    const user = id ? await this.repo.findById(id) : null;
    const invalidReset = () => new BadRequestException({
      code: 'INVALID_OR_EXPIRED_TOKEN',
      message: 'Reset token is invalid or expired.',
    });
    if (!user || user.role !== 'CUSTOMER' || user.status === 'DISABLED') throw invalidReset();

    const passwordHash = await this.argon2Admission.run(async () => {
      // Consume only after admission so a full queue does not invalidate a reset link.
      if (await this.consume('reset', token) !== user.id) throw invalidReset();
      return argon2.hash(password);
    });
    await this.repo.updatePassword(user.id, passwordHash);
  }

  /** Kiểm tra mật khẩu hiện tại trước khi ghi hash mới. */
  async changePassword(
    userId: string,
    currentPassword: string,
    password: string,
  ): Promise<void> {
    if (!(await this.verifyCurrentPassword(userId, currentPassword))) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Current password is invalid.',
      });
    }
    await this.repo.updatePassword(userId, await this.argon2Admission.run(() => argon2.hash(password)));
  }

  /** Đối chiếu mật khẩu cung cấp với hash đã lưu của tài khoản. */
  async verifyCurrentPassword(userId: string, password: string): Promise<boolean> {
    const passwordHash = await this.repo.findPasswordHash(userId);
    return passwordHash !== null && this.argon2Admission.run(() => argon2.verify(passwordHash, password));
  }

  /** Kiểm tra trạng thái tài khoản và mật khẩu trước khi cấp phiên. */
  async login(email: string, password: string) {
    const normalizedEmail = email.trim().toLowerCase();
    await this.rateLimit('login', normalizedEmail, LOGIN_LIMIT);
    let user = await this.repo.findByEmailForLogin(normalizedEmail);
    if (
      user?.status === 'LOCKED' &&
      user.lockedUntil &&
      user.lockedUntil.getTime() <= Date.now()
    ) {
      user = await this.repo.unlockExpired(user.id);
    }
    if (!user || user.status !== 'ACTIVE') {
      throw this.invalidCredentials();
    }
    const { passwordHash } = user;
    if (!(await this.argon2Admission.run(() => argon2.verify(passwordHash, password)))) {
      await this.repo.recordFailedLogin(
        normalizedEmail,
        LOGIN_LOCK_THRESHOLD,
        new Date(Date.now() + LOGIN_LOCK_MILLISECONDS),
      );
      throw this.invalidCredentials();
    }
    await this.repo.touchLogin(user.id);
    return this.issue(user);
  }

  private async prepareSession(
    user: PublicIdentityUser,
    familyId: string,
    refreshToken = randomBytes(32).toString('base64url'),
  ) {
    const accessToken = await new SignJWT({
      role: user.role,
      sessionVersion: user.sessionVersion,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTtl}s`)
      .sign(this.secret);
    const session: RefreshSession = {
      familyId,
      id: user.id,
      version: user.sessionVersion,
    };
    return { session, credentials: { accessToken, refreshToken, user: this.publicUser(user) } };
  }

  /** Phát hành access token và ghi refresh token có thời hạn vào Redis. */
  async issue(user: PublicIdentityUser, familyId: string = randomUUID()) {
    const { session, credentials } = await this.prepareSession(user, familyId);
    await this.redis.set(
      `refresh:${this.digest(credentials.refreshToken)}`,
      JSON.stringify(session),
      'EX',
      REFRESH_TTL,
    );
    return credentials;
  }

  private async consumeRefresh(raw: string | undefined): Promise<RefreshSession | null> {
    if (!raw) return null;
    const digest = this.digest(raw);
    // Ghi dấu token đã sử dụng cùng lúc với lúc xóa để có thể phát hiện replay.
    const value = await this.redis.eval(
      "local v=redis.call('GET',KEYS[1]); if v then redis.call('DEL',KEYS[1]); redis.call('SET',KEYS[2],v,'EX',ARGV[1]); end; return v",
      2,
      `refresh:${digest}`,
      `refresh-used:${digest}`,
      REFRESH_TTL,
    );
    if (typeof value === 'string') return JSON.parse(value) as RefreshSession;
    await this.rejectRefreshReuse(digest);
    return null;
  }

  private async rejectRefreshReuse(digest: string): Promise<void> {
    const replay = await this.redis.get(`refresh-used:${digest}`);
    if (replay) {
      const session = JSON.parse(replay) as RefreshSession;
      // Tăng phiên bản khi phát hiện replay để vô hiệu các phiên có thể đã bị lộ.
      await this.repo.bumpSessionVersion(session.id);
      throw new UnauthorizedException({
        code: 'REFRESH_REUSE_DETECTED',
        message: 'Refresh token reuse was detected.',
      });
    }
  }

  private async recoverRefresh(digest: string, requestHash: string, nextToken?: string) {
    if (nextToken && await this.redis.get(`refresh-retry:${digest}`) === requestHash) {
      const saved = await this.redis.get(`refresh:${this.digest(nextToken)}`);
      if (!saved) throw this.invalidSession();
      const session = JSON.parse(saved) as RefreshSession;
      const user = await this.repo.findById(session.id);
      if (!user || user.status !== 'ACTIVE' || user.sessionVersion !== session.version) {
        throw this.invalidSession();
      }
      const { credentials } = await this.prepareSession(user, session.familyId, nextToken);
      return credentials;
    }
    await this.rejectRefreshReuse(digest);
    throw this.invalidSession();
  }

  /** Kiểm tra phiên và thay refresh token bằng thao tác nguyên tử. */
  async refresh(raw: string | undefined, requestId?: string) {
    if (!raw) throw this.invalidSession();
    const id = typeof requestId === 'string' && REFRESH_REQUEST_ID.test(requestId)
      ? requestId.toLowerCase()
      : undefined;
    const digest = this.digest(raw);
    const requestHash = id ? this.digest(id) : '';
    // Derive the same successor on retry without storing a raw credential in Redis.
    const nextToken = id && createHmac('sha256', this.secret)
      .update('refresh-rotation-v1\0')
      .update(raw)
      .update('\0')
      .update(id)
      .digest('base64url');
    const currentKey = `refresh:${digest}`;
    const serialized = await this.redis.get(currentKey);
    if (serialized === null) return this.recoverRefresh(digest, requestHash, nextToken);

    const data = JSON.parse(serialized) as RefreshSession;
    const user = await this.repo.findById(data.id);
    if (!user || user.status !== 'ACTIVE' || user.sessionVersion !== data.version) {
      const consumed = await this.consumeRefresh(raw);
      if (consumed && user) await this.repo.bumpSessionVersion(data.id);
      throw this.invalidSession();
    }

    // Finish database validation and signing before atomically swapping the refresh credential.
    const { session, credentials } = await this.prepareSession(user, data.familyId, nextToken);
    // Chỉ xoay token nếu giá trị cũ vẫn khớp để hai request đồng thời không tạo hai phiên kế tiếp.
    const rotated = await this.redis.eval(
      "local v=redis.call('GET',KEYS[1]); if not v or v ~= ARGV[1] then return 0 end; " +
      "redis.call('SET',KEYS[3],ARGV[2],'EX',ARGV[3]); redis.call('SET',KEYS[2],v,'EX',ARGV[3]); " +
      "if ARGV[4] ~= '' then redis.call('SET',KEYS[4],ARGV[4],'EX',ARGV[5]); end; " +
      "redis.call('DEL',KEYS[1]); return 1",
      4,
      currentKey,
      `refresh-used:${digest}`,
      `refresh:${this.digest(credentials.refreshToken)}`,
      `refresh-retry:${digest}`,
      serialized,
      JSON.stringify(session),
      REFRESH_TTL,
      requestHash,
      REFRESH_RETRY_TTL,
    );
    if (rotated !== 1) return this.recoverRefresh(digest, requestHash, nextToken);
    return credentials;
  }

  /** Tiêu thụ refresh token và thu hồi phiên theo phiên bản tài khoản. */
  async logout(raw: string | undefined): Promise<void> {
    try {
      const session = await this.consumeRefresh(raw);
      if (session) await this.repo.bumpSessionVersion(session.id);
    } catch (error) {
      if (error instanceof UnauthorizedException) return;
      throw error;
    }
  }

  /** Làm mất hiệu lực phiên đã phát hành bằng cách tăng phiên bản. */
  async revokeUserSessions(userId: string): Promise<void> {
    await this.repo.bumpSessionVersion(userId);
  }

  /** Kiểm tra chữ ký, thời hạn và claims của access token. */
  async verifyAccessToken(token: string) {
    let claims;
    try {
      claims = (await jwtVerify(token, this.secret)).payload;
    } catch (error) {
      if (error instanceof joseErrors.JOSEError) return null;
      throw error;
    }
    const { sub, sessionVersion } = claims;
    if (!sub || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sub) || !Number.isInteger(sessionVersion)) {
      return null;
    }
    return { sub, sessionVersion };
  }

  /** Xác thực JWT và đối chiếu phiên bản hiện tại của tài khoản. */
  async authenticate(token: string): Promise<AuthPrincipal> {
    const unauthorized = () => new UnauthorizedException({
      code: 'UNAUTHORIZED', message: 'Authentication is required.',
    });
    const unavailable = () => new ServiceUnavailableException({
      code: 'AUTHENTICATION_UNAVAILABLE', message: 'Authentication is temporarily unavailable.',
    });
    const claims = await this.verifyAccessToken(token).catch(() => { throw unavailable(); });
    if (!claims) throw unauthorized();
    const { sub, sessionVersion } = claims;
    const user = await this.repo.findPrincipal(sub).catch(() => { throw unavailable(); });
    if (!user || user.status !== 'ACTIVE' || user.sessionVersion !== sessionVersion) throw unauthorized();
    return { role: user.role, sessionVersion: user.sessionVersion, sub: user.id };
  }

  /** Đọc hồ sơ theo ID với thông tin được phép trả về. */
  async profile(id: string) {
    const user = await this.repo.findById(id);
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User was not found.',
      });
    }
    return this.publicUser(user);
  }

  /** Phân trang kết quả tài khoản và chuẩn hóa dữ liệu công khai. */
  async listUsers(query: string | undefined, pagination: Pagination) {
    const { items, nextCursor } = await this.repo.listUsers(query, pagination);
    return { items: items.map((user) => this.publicUser(user)), nextCursor };
  }

  /** Kiểm tra dữ liệu hồ sơ trước khi cập nhật tài khoản. */
  async updateProfile(
    actor: AuthPrincipal,
    fields: Record<string, string | null>,
  ) {
    const roleFields = new Set(['display_name', 'phone', 'address']);
    if (actor.role === 'PROVIDER_ADMIN') roleFields.add('organization_name');
    const allowed = Object.fromEntries(
      Object.entries(fields).filter(([key]) => roleFields.has(key)),
    );
    const user = await this.repo.updateProfile(actor.sub, allowed);
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User was not found.',
      });
    }
    return this.publicUser(user);
  }

  /** Thực thi thay đổi trạng thái do quản trị viên yêu cầu. */
  async changeAccountState(
    targetId: string,
    status: UserState,
    actor: AuthPrincipal,
  ) {
    if (actor.role !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'System Admin authority is required.',
      });
    }
    try {
      const user = await this.repo.changeStateByAdmin(
        targetId,
        status,
      );
      return this.publicUser(user);
    } catch (error) {
      if (error instanceof Error && error.message === 'USER_NOT_FOUND') {
        throw new NotFoundException({
          code: 'USER_NOT_FOUND',
          message: 'User was not found.',
        });
      }
      if (error instanceof Error && error.message === 'LAST_ACTIVE_SYSTEM_ADMIN') {
        throw new ConflictException({
          code: 'LAST_ACTIVE_SYSTEM_ADMIN',
          message: 'The last active System Admin cannot be disabled.',
        });
      }
      if (
        error instanceof Error &&
        error.message === 'INVALID_USER_STATE_TRANSITION'
      ) {
        throw new ConflictException({
          code: 'INVALID_USER_STATE_TRANSITION',
          message: 'The requested user state transition is not allowed.',
        });
      }
      throw error;
    }
  }

  /** Chọn các trường danh tính được phép đưa vào phản hồi. */
  publicUser(user: PublicIdentityUser) {
    return {
      address: user.address,
      customerType: user.customerType,
      displayName: user.displayName,
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt,
      id: user.id,
      organizationName: user.organizationName,
      phone: user.phone,
      role: user.role,
      sessionVersion: user.sessionVersion,
      status: user.status,
    };
  }

  private invalidCredentials(): UnauthorizedException {
    return new UnauthorizedException({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials.',
    });
  }

  private invalidSession(): UnauthorizedException {
    return new UnauthorizedException({
      code: 'INVALID_SESSION',
      message: 'Invalid session.',
    });
  }
}

// Cung cấp API NestJS cho đăng ký, xác thực, phiên đăng nhập và quản trị người dùng.
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, ApiCreatedResponse, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { ApiCursorPagination, setNextCursorHeader } from '../../platform/http/cursor-pagination.js';
import {
  ChangePasswordDto,
  CredentialsDto,
  EmailDto,
  ProfileDto,
  RegisterDto,
  ResetPasswordDto,
  TokenDto,
  InviteProviderDto,
  AcceptProviderInvitationDto,
  ProviderInvitationDto,
  ProviderAccountDto,
  ProviderInvitationTokenDto,
  ProviderInvitationPreviewDto,
  NativeRefreshDto,
  NativeSessionDto,
  PublicIdentityUserDto,
} from './identity.dto.js';
import { parseIdentityPagination } from './identity-pagination.js';
import { IdentityService } from './identity.service.js';
import { CurrentUser, Roles } from './security.decorators.js';
import { AuthGuard, RolesGuard } from './security.guards.js';
import type { AuthPrincipal } from './identity.types.js';

/** Áp dụng guard và chuyển thông tin phiên từ HTTP sang dịch vụ danh tính. */
@ApiTags('identity')
@Controller('auth')
export class IdentityController {
  private readonly cookieOptions = {
    httpOnly: true,
    maxAge: 2_592_000_000,
    path: '/api/v1/auth',
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
  };

  constructor(private readonly service: IdentityService) {}

  /** Tạo lời mời để nhà cung cấp tự thiết lập tài khoản qua email. */
  @Post('provider-invitations')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Invite a provider by email; resending replaces the pending invitation token' })
  @ApiCreatedResponse({ type: ProviderInvitationDto })
  inviteProvider(@CurrentUser() actor: AuthPrincipal, @Body() dto: InviteProviderDto) {
    return this.service.inviteProvider(actor, dto);
  }

  /** Phân trang lời mời dành cho quản trị viên. */
  @Get('provider-invitations')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiCursorPagination({ type: ProviderInvitationDto, isArray: true })
  async listProviderInvitations(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { items, nextCursor } = await this.service.listProviderInvitations(actor, parseIdentityPagination(query));
    setNextCursorHeader(response, nextCursor);
    return items;
  }

  /** Kiểm tra token để hiển thị thông tin lời mời trước khi đăng ký. */
  @Post('provider-invitations/inspect')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validate a provider invitation without consuming it; token is sent in the body' })
  @ApiOkResponse({ type: ProviderInvitationPreviewDto })
  inspectProviderInvitation(@Body() dto: ProviderInvitationTokenDto, @Req() request: Request) {
    return this.service.inspectProviderInvitation(dto.token, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }

  /** Đổi token lời mời lấy tài khoản nhà cung cấp đã thiết lập. */
  @Post('provider-invitations/accept')
  @ApiOperation({ summary: 'Complete the recipient profile and accept a single-use provider invitation' })
  @ApiCreatedResponse({ type: ProviderAccountDto })
  acceptProviderInvitation(@Body() dto: AcceptProviderInvitationDto, @Req() request: Request) {
    return this.service.acceptProviderInvitation(dto.token, dto.password, { displayName: dto.displayName, organizationName: dto.organizationName }, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }

  /** Tiếp nhận đăng ký khách hàng và khởi tạo quy trình xác minh email. */
  @Post('register')
  @HttpCode(202)
  register(@Body() dto: RegisterDto) {
    return this.service.register(dto);
  }

  /** Kích hoạt tài khoản bằng token xác minh. */
  @Post('verify-email')
  @HttpCode(204)
  verifyEmail(@Body() dto: TokenDto) {
    return this.service.verifyEmail(dto.token);
  }

  /** Yêu cầu gửi lại liên kết xác minh email. */
  @Post('resend-verification')
  @HttpCode(202)
  async resendVerification(@Body() dto: EmailDto) {
    await this.service.resendVerification(dto.email);
    return { accepted: true };
  }

  private setRefresh(response: Response, token: string): void {
    response.cookie('emukey_refresh', token, this.cookieOptions);
  }

  private refreshCookie(request: Request): string | undefined {
    return request.headers.cookie
      ?.split(';')
      .map((value) => value.trim())
      .find((value) => value.startsWith('emukey_refresh='))
      ?.slice('emukey_refresh='.length);
  }

  /** Yêu cầu gửi liên kết đặt lại mật khẩu. */
  @Post('forgot-password')
  @HttpCode(202)
  async forgot(@Body() dto: EmailDto) {
    await this.service.forgotPassword(dto.email);
    return { accepted: true };
  }

  /** Đổi mật khẩu bằng token từ email. */
  @Post('reset-password')
  @HttpCode(204)
  reset(@Body() dto: ResetPasswordDto) {
    return this.service.resetPassword(dto.token, dto.password);
  }

  /** Xác thực thông tin đăng nhập web và đặt cookie phiên theo chính sách HTTP. */
  @Post('login')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Issue access token and HttpOnly refresh cookie' })
  async login(
    @Body() dto: CredentialsDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.service.login(dto.email, dto.password);
    this.setRefresh(response, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user };
  }

  /** Xoay refresh token từ cookie và cập nhật thông tin phiên web. */
  @Post('refresh')
  @Header('Cache-Control', 'no-store')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-refresh-request-id') requestId?: string,
  ) {
    try {
      const result = await this.service.refresh(this.refreshCookie(request), requestId);
      this.setRefresh(response, result.refreshToken);
      return { accessToken: result.accessToken, user: result.user };
    } catch (error) {
      // Only a confirmed authentication failure may terminate the browser
      // session: INVALID_SESSION, REFRESH_REUSE_DETECTED and equivalent
      // revocations surface as UnauthorizedException from the service, so the
      // 401 and its error code are preserved and the stale cookie is dropped.
      if (error instanceof UnauthorizedException) {
        response.clearCookie('emukey_refresh', { path: '/api/v1/auth' });
      }
      // Redis/PostgreSQL outages, timeouts and unexpected internal errors stay
      // transient: they keep the refresh cookie and propagate their original
      // status instead of being misreported as an invalid session.
      throw error;
    }
  }

  /** Trả thông tin phiên trong phản hồi để ứng dụng native quản lý. */
  @Post('mobile/login')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOkResponse({ type: NativeSessionDto })
  @ApiOperation({ summary: 'Issue native customer credentials; refresh token must be kept in device secure storage' })
  async nativeLogin(@Body() dto: CredentialsDto) {
    const result = await this.service.login(dto.email, dto.password);
    if (result.user.role !== 'CUSTOMER') {
      await this.service.logout(result.refreshToken);
      throw new ForbiddenException({ code: 'CUSTOMER_ACCOUNT_REQUIRED' });
    }
    return result;
  }

  /** Đổi refresh token do ứng dụng native gửi lấy phiên mới. */
  @Post('mobile/refresh')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOkResponse({ type: NativeSessionDto })
  async nativeRefresh(
    @Body() dto: NativeRefreshDto,
    @Headers('x-refresh-request-id') requestId?: string,
  ) {
    const result = await this.service.refresh(dto.refreshToken, requestId);
    if (result.user.role !== 'CUSTOMER') {
      await this.service.logout(result.refreshToken);
      throw new UnauthorizedException({ code: 'INVALID_SESSION' });
    }
    return result;
  }

  /** Thu hồi phiên tương ứng với refresh token của ứng dụng native. */
  @Post('mobile/logout')
  @HttpCode(204)
  async nativeLogout(@Body() dto: NativeRefreshDto) { await this.service.logout(dto.refreshToken); }

  /** Kết thúc phiên web và xóa cookie phiên. */
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.service.logout(this.refreshCookie(request));
    response.clearCookie('emukey_refresh', { path: '/api/v1/auth' });
  }

  /** Trả hồ sơ của tài khoản đang xác thực. */
  @Get('profile')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the authenticated user profile' })
  profile(@CurrentUser() user: AuthPrincipal) {
    return this.service.profile(user.sub);
  }

  /** Đổi mật khẩu sau khi xác minh mật khẩu hiện tại. */
  @Put('password')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  async changePassword(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: ChangePasswordDto,
  ) {
    await this.service.changePassword(
      user.sub,
      dto.currentPassword,
      dto.password,
    );
    return { changed: true };
  }

  /** Cập nhật thông tin hồ sơ của người gọi. */
  @Put('profile')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  profileUpdate(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: ProfileDto,
  ) {
    const fields: Record<string, string | null> = {};
    if (dto.displayName !== undefined) fields.display_name = dto.displayName;
    if (dto.phone !== undefined) fields.phone = dto.phone;
    if (dto.address !== undefined) fields.address = dto.address;
    if (dto.organizationName !== undefined) {
      fields.organization_name = dto.organizationName;
    }
    return this.service.updateProfile(user, fields);
  }

  /** Khóa tài khoản đích theo quyền quản trị. */
  @Post('users/:id/lock')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  lock(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthPrincipal,
  ) {
    return this.service.changeAccountState(id, 'LOCKED', actor);
  }

  /** Mở khóa tài khoản đích theo quyền quản trị. */
  @Post('users/:id/unlock')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  unlock(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthPrincipal,
  ) {
    return this.service.changeAccountState(id, 'ACTIVE', actor);
  }

  /** Vô hiệu hóa tài khoản đích theo quyền quản trị. */
  @Post('users/:id/disable')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  disable(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthPrincipal,
  ) {
    return this.service.changeAccountState(id, 'DISABLED', actor);
  }

  /** Phân trang danh sách tài khoản dành cho quản trị viên. */
  @Get('users')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiCursorPagination({ type: PublicIdentityUserDto, isArray: true })
  async listUsers(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { items, nextCursor } = await this.service.listUsers(
      typeof query.q === 'string' ? query.q : undefined,
      parseIdentityPagination(query),
    );
    setNextCursorHeader(response, nextCursor);
    return items;
  }

  /** Đọc hồ sơ tài khoản đích trong luồng quản trị. */
  @Get('users/:id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('SYSTEM_ADMIN')
  @ApiBearerAuth()
  userDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.profile(id);
  }
}

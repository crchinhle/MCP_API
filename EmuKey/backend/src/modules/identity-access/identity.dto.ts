// Khai báo DTO NestJS cho hợp đồng HTTP về tài khoản và phiên đăng nhập.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MinLength,
} from 'class-validator';

import { ROLES, USER_STATES, type PublicIdentityUser } from './identity.types.js';

const STRONG_PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).+$/;
const STRONG_PASSWORD_OPENAPI_PATTERN =
  '^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[^A-Za-z0-9\\s]).+$';
const STRONG_PASSWORD_MESSAGE =
  'password must contain at least one uppercase letter, one lowercase letter, one number, and one special character';

/** Ràng buộc email và mật khẩu đầu vào của luồng đăng nhập. */
export class CredentialsDto {
  @ApiProperty({ format: 'email' })
  @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 8, pattern: STRONG_PASSWORD_OPENAPI_PATTERN })
  @IsString()
  @MinLength(8)
  @Matches(STRONG_PASSWORD_PATTERN, { message: STRONG_PASSWORD_MESSAGE })
  password!: string;
}

/** Nhận refresh token được ứng dụng native quản lý. */
export class NativeRefreshDto {
  @ApiProperty({ minLength: 32, maxLength: 256 })
  @IsString()
  @Length(32, 256)
  refreshToken!: string;
}

/** Mô tả thông tin người dùng trong phản hồi phiên native. */
export class NativeUserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: ['CUSTOMER'] }) role!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) address!: string | null;
  @ApiProperty({ type: String, nullable: true }) organizationName!: string | null;
}

/** Mô tả cặp token và người dùng của phiên native. */
export class NativeSessionDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ type: NativeUserDto }) user!: NativeUserDto;
}

/** Biểu diễn các trường tài khoản có thể trả về qua API. */
export class PublicIdentityUserDto implements PublicIdentityUser {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: ROLES }) role!: PublicIdentityUser['role'];
  @ApiProperty({ enum: USER_STATES }) status!: PublicIdentityUser['status'];
  @ApiProperty() sessionVersion!: number;
  @ApiProperty({ enum: ['INDIVIDUAL', 'STUDENT', 'BUSINESS'], nullable: true }) customerType!: PublicIdentityUser['customerType'];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) emailVerifiedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) address!: string | null;
  @ApiProperty({ type: String, nullable: true }) organizationName!: string | null;
}

/** Ràng buộc dữ liệu đăng ký khách hàng. */
export class RegisterDto extends CredentialsDto {
  @ApiProperty({ minLength: 1, maxLength: 255 })
  @IsString()
  @Length(1, 255)
  displayName!: string;

  @ApiProperty({ enum: ['INDIVIDUAL', 'STUDENT', 'BUSINESS'] })
  @IsIn(['INDIVIDUAL', 'STUDENT', 'BUSINESS'])
  customerType!: 'BUSINESS' | 'INDIVIDUAL' | 'STUDENT';
}

/** Ràng buộc dữ liệu dùng để gửi lời mời nhà cung cấp. */
export class InviteProviderDto {
  @ApiProperty({ format: 'email', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsEmail()
  @Length(1, 254)
  email!: string;
}

/** Nhận token bí mật dùng để tra cứu lời mời. */
export class ProviderInvitationTokenDto {
  @ApiProperty({ minLength: 43, maxLength: 43 })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  token!: string;
}

/** Nhận token cùng thông tin thiết lập tài khoản nhà cung cấp. */
export class AcceptProviderInvitationDto extends ProviderInvitationTokenDto {
  @ApiProperty({ minLength: 1, maxLength: 255 })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 255)
  displayName!: string;

  @ApiProperty({ minLength: 1, maxLength: 255 })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 255)
  organizationName!: string;

  @ApiProperty({ minLength: 12, maxLength: 128, pattern: STRONG_PASSWORD_OPENAPI_PATTERN })
  @IsString()
  @Length(12, 128)
  @Matches(STRONG_PASSWORD_PATTERN, { message: STRONG_PASSWORD_MESSAGE })
  password!: string;
}

/** Biểu diễn thông tin tối thiểu để xác nhận lời mời trước khi dùng. */
export class ProviderInvitationPreviewDto {
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

/** Mô tả bản ghi lời mời cho giao diện quản trị. */
export class ProviderInvitationDto extends InviteProviderDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) sentAt!: string | null;
  @ApiProperty({ enum: ['PENDING', 'EXPIRED', 'ACCEPTED'] }) status!: string;
}

/** Mô tả tài khoản nhà cung cấp sau khi chấp nhận lời mời. */
export class ProviderAccountDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: ['PROVIDER_ADMIN'] }) role!: string;
  @ApiProperty({ enum: ['ACTIVE'] }) status!: string;
}

/** Nhận token do hệ thống gửi để xác minh thao tác. */
export class TokenDto {
  @ApiProperty({ minLength: 20 })
  @IsString()
  @MinLength(20)
  token!: string;
}

/** Chuẩn hóa dữ liệu đầu vào của các yêu cầu gửi email. */
export class EmailDto {
  @ApiProperty({ format: 'email' })
  @IsEmail()
  email!: string;
}

/** Nhận token đặt lại cùng mật khẩu mới. */
export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  @MinLength(20)
  token!: string;

  @ApiProperty({ minLength: 12, pattern: STRONG_PASSWORD_OPENAPI_PATTERN })
  @IsString()
  @MinLength(12)
  @Matches(STRONG_PASSWORD_PATTERN, { message: STRONG_PASSWORD_MESSAGE })
  password!: string;
}

/** Yêu cầu cả mật khẩu hiện tại lẫn mật khẩu thay thế. */
export class ChangePasswordDto {
  @ApiProperty({ minLength: 1 })
  @IsString()
  currentPassword!: string;

  @ApiProperty({ minLength: 12, pattern: STRONG_PASSWORD_OPENAPI_PATTERN })
  @IsString()
  @MinLength(12)
  @Matches(STRONG_PASSWORD_PATTERN, { message: STRONG_PASSWORD_MESSAGE })
  password!: string;
}

/** Ràng buộc các trường người dùng có thể gửi để cập nhật hồ sơ. */
export class ProfileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 255)
  displayName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, 30)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, 2_000)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, 255)
  organizationName?: string;
}

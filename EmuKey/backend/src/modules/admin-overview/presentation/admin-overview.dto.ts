// Khai báo cấu trúc số đếm trả về cho trang tổng quan quản trị.
import { ApiProperty } from '@nestjs/swagger';

/** Khai báo cấu trúc số đếm trả về cho trang tổng quan quản trị. */
export class AdminOverviewInvitationCountsDto {
  @ApiProperty() PENDING!: number;
  @ApiProperty() EXPIRED!: number;
  @ApiProperty() ACCEPTED!: number;
}

export class AdminOverviewCountsDto {
  @ApiProperty() totalUsers!: number;
  @ApiProperty() activeProviderAdmins!: number;
  @ApiProperty() publishedDocuments!: number;
  @ApiProperty() pendingDocuments!: number;
  @ApiProperty() openPaymentReviews!: number;
  @ApiProperty({ type: AdminOverviewInvitationCountsDto }) invitations!: AdminOverviewInvitationCountsDto;
}

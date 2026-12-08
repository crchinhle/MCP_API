import { ApiProperty } from '@nestjs/swagger';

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

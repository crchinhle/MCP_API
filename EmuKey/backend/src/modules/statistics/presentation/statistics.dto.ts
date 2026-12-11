// Khai báo cấu trúc báo cáo doanh thu và số liệu xếp hạng cho API.
import { ApiProperty } from '@nestjs/swagger';

/** Khai báo cấu trúc báo cáo doanh thu và số liệu xếp hạng cho API. */
export class StatisticsSummaryDto {
  @ApiProperty() revenueVnd!: number;
  @ApiProperty() paidOrders!: number;
  @ApiProperty({ description: 'Average rounded to the nearest VND, or zero for an empty period' })
  averageOrderVnd!: number;
  @ApiProperty() newCustomers!: number;
  @ApiProperty() activeLicenses!: number;
  @ApiProperty() discountTotalVnd!: number;
}

export class ProviderStatisticsSummaryDto extends StatisticsSummaryDto {
  @ApiProperty() pendingOrders!: number;
  @ApiProperty() cancelledOrders!: number;
}

export class AdminStatisticsSummaryDto extends StatisticsSummaryDto {
  @ApiProperty() newProviders!: number;
  @ApiProperty() activeProviders!: number;
}

export class DailyStatisticsDto {
  @ApiProperty({ type: String, format: 'date' }) date!: string;
  @ApiProperty() revenueVnd!: number;
  @ApiProperty() paidOrders!: number;
}

export class AdminDailyStatisticsDto extends DailyStatisticsDto {
  @ApiProperty() newCustomers!: number;
}

class RankedSalesDto {
  @ApiProperty() revenueVnd!: number;
  @ApiProperty() paidOrders!: number;
}

export class TopProductDto extends RankedSalesDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productName!: string;
}

export class TopPlanDto extends RankedSalesDto {
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() planName!: string;
}

export class TopProviderDto extends RankedSalesDto {
  @ApiProperty({ format: 'uuid' }) providerUserId!: string;
  @ApiProperty() providerName!: string;
}

export class PromotionStatisticsDto {
  @ApiProperty({ format: 'uuid' }) promotionId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() usedCount!: number;
  @ApiProperty() discountTotalVnd!: number;
}

export class ProviderStatisticsDto {
  @ApiProperty({ type: ProviderStatisticsSummaryDto }) summary!: ProviderStatisticsSummaryDto;
  @ApiProperty({ type: [DailyStatisticsDto] }) daily!: DailyStatisticsDto[];
  @ApiProperty({ type: [TopProductDto], maxItems: 5 }) topProducts!: TopProductDto[];
  @ApiProperty({ type: [TopPlanDto], maxItems: 5 }) topPlans!: TopPlanDto[];
  @ApiProperty({ type: [PromotionStatisticsDto], maxItems: 500 }) promotions!: PromotionStatisticsDto[];
}

export class AdminStatisticsDto {
  @ApiProperty({ type: AdminStatisticsSummaryDto }) summary!: AdminStatisticsSummaryDto;
  @ApiProperty({ type: [AdminDailyStatisticsDto] }) daily!: AdminDailyStatisticsDto[];
  @ApiProperty({ type: [TopProviderDto], maxItems: 5 }) topProviders!: TopProviderDto[];
  @ApiProperty({ type: [TopProductDto], maxItems: 5 }) topProducts!: TopProductDto[];
}

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { requestJson } from '../auth/authContext';

export interface StatisticsSummary {
  readonly revenueVnd: number;
  readonly paidOrders: number;
  readonly averageOrderVnd: number;
  readonly newCustomers: number;
  readonly activeLicenses: number;
  readonly discountTotalVnd: number;
}

export interface ProviderStatisticsSummary extends StatisticsSummary {
  readonly pendingOrders: number;
  readonly cancelledOrders: number;
}

export interface AdminStatisticsSummary extends StatisticsSummary {
  readonly newProviders: number;
  readonly activeProviders: number;
}

export interface DailyStatistics {
  readonly date: string;
  readonly revenueVnd: number;
  readonly paidOrders: number;
}

export interface AdminDailyStatistics extends DailyStatistics {
  readonly newCustomers: number;
}

export interface TopProductStatistics {
  readonly productId: string;
  readonly productName: string;
  readonly revenueVnd: number;
  readonly paidOrders: number;
}

export interface TopPlanStatistics {
  readonly planId: string;
  readonly planName: string;
  readonly revenueVnd: number;
  readonly paidOrders: number;
}

export interface TopProviderStatistics {
  readonly providerUserId: string;
  readonly providerName: string;
  readonly revenueVnd: number;
  readonly paidOrders: number;
}

export interface PromotionStatistics {
  readonly promotionId: string;
  readonly code: string;
  readonly usedCount: number;
  readonly discountTotalVnd: number;
}

export interface ProviderStatistics {
  readonly summary: ProviderStatisticsSummary;
  readonly daily: readonly DailyStatistics[];
  readonly topProducts: readonly TopProductStatistics[];
  readonly topPlans: readonly TopPlanStatistics[];
  readonly promotions: readonly PromotionStatistics[];
}

export interface AdminStatistics {
  readonly summary: AdminStatisticsSummary;
  readonly daily: readonly AdminDailyStatistics[];
  readonly topProviders: readonly TopProviderStatistics[];
  readonly topProducts: readonly TopProductStatistics[];
}

export type StatisticsPreset = '7d' | '30d' | '90d' | 'ytd' | 'custom';

export interface DateRangeValue {
  readonly from: string;
  readonly to: string;
}

export const MAX_STATISTICS_RANGE_DAYS = 366;

const vnDatePartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getVietnamTodayIso(now: Date = new Date()): string {
  const parts = vnDatePartsFormatter.formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value ?? '2026';
  const month = parts.find((part) => part.type === 'month')?.value ?? '01';
  const day = parts.find((part) => part.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

function parseIsoDateUtc(isoDate: string): number {
  const [yearRaw, monthRaw, dayRaw] = isoDate.split('-');
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return Number.NaN;
  }
  return Date.UTC(year, month - 1, day);
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const baseMs = parseIsoDateUtc(isoDate);
  if (!Number.isFinite(baseMs)) return isoDate;
  const next = new Date(baseMs + deltaDays * 86_400_000);
  const year = next.getUTCFullYear();
  const month = String(next.getUTCMonth() + 1).padStart(2, '0');
  const day = String(next.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function inclusiveDaysBetween(from: string, to: string): number {
  const startMs = parseIsoDateUtc(from);
  const endMs = parseIsoDateUtc(to);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return Number.NaN;
  return Math.round((endMs - startMs) / 86_400_000) + 1;
}

export function rangeForPreset(
  preset: Exclude<StatisticsPreset, 'custom'>,
  now: Date = new Date(),
): DateRangeValue {
  const to = getVietnamTodayIso(now);
  if (preset === '7d') return { from: shiftIsoDate(to, -6), to };
  if (preset === '30d') return { from: shiftIsoDate(to, -29), to };
  if (preset === '90d') return { from: shiftIsoDate(to, -89), to };
  return { from: `${to.slice(0, 4)}-01-01`, to };
}

export function validateDateRange(from: string, to: string): string | null {
  const days = inclusiveDaysBetween(from, to);
  if (!Number.isFinite(days) || days < 1) {
    return 'Ngày bắt đầu phải nhỏ hơn hoặc bằng ngày kết thúc.';
  }
  if (days > MAX_STATISTICS_RANGE_DAYS) {
    return `Khoảng thời gian tối đa là ${MAX_STATISTICS_RANGE_DAYS} ngày.`;
  }
  return null;
}

export function formatIsoDateShort(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

export function formatIsoDateFull(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export const statisticsQueryKeys = {
  provider: (from: string, to: string) => ['statistics', 'provider', from, to] as const,
  admin: (from: string, to: string) => ['statistics', 'admin', from, to] as const,
};

export function useProviderStatistics(from: string, to: string, enabled = true) {
  return useQuery({
    enabled: enabled && Boolean(from) && Boolean(to),
    queryKey: statisticsQueryKeys.provider(from, to),
    queryFn: () =>
      requestJson<ProviderStatistics>(
        `/provider/statistics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      ),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

export function useAdminStatistics(from: string, to: string, enabled = true) {
  return useQuery({
    enabled: enabled && Boolean(from) && Boolean(to),
    queryKey: statisticsQueryKeys.admin(from, to),
    queryFn: () =>
      requestJson<AdminStatistics>(
        `/admin/statistics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      ),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

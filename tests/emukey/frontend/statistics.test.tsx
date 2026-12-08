import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  rangeForPreset,
  type AdminStatistics,
  type ProviderStatistics,
} from '../../../EmuKey/frontend/src/application/statistics/statisticsQueries';
import { App } from '../../../EmuKey/frontend/src/presentation/app/App';

afterEach(cleanup);

function parseUrl(input: RequestInfo | URL): URL {
  const raw =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : String(input);
  return new URL(raw, 'http://localhost');
}

const sampleProviderStats: ProviderStatistics = {
  summary: {
    revenueVnd: 12_500_000,
    paidOrders: 15,
    averageOrderVnd: 833_333,
    newCustomers: 9,
    activeLicenses: 42,
    discountTotalVnd: 750_000,
    pendingOrders: 3,
    cancelledOrders: 2,
  },
  daily: [
    { date: '2026-12-06', revenueVnd: 3_500_000, paidOrders: 4 },
    { date: '2026-12-07', revenueVnd: 4_000_000, paidOrders: 5 },
    { date: '2026-12-08', revenueVnd: 5_000_000, paidOrders: 6 },
  ],
  topProducts: [
    {
      productId: '00000000-0000-4000-8000-000000000001',
      productName: 'SecureDesk Pro',
      revenueVnd: 8_500_000,
      paidOrders: 10,
    },
    {
      productId: '00000000-0000-4000-8000-000000000002',
      productName: 'DataGuard SDK',
      revenueVnd: 4_000_000,
      paidOrders: 5,
    },
  ],
  topPlans: [
    {
      planId: '00000000-0000-4000-8000-000000000101',
      planName: 'Business 12 tháng',
      revenueVnd: 9_000_000,
      paidOrders: 6,
    },
  ],
  promotions: [
    {
      promotionId: '00000000-0000-4000-8000-000000000201',
      code: 'WELCOME10',
      usedCount: 5,
      discountTotalVnd: 750_000,
    },
  ],
};

const sampleAdminStats: AdminStatistics = {
  summary: {
    revenueVnd: 85_000_000,
    paidOrders: 120,
    averageOrderVnd: 708_333,
    newCustomers: 64,
    activeLicenses: 310,
    discountTotalVnd: 4_200_000,
    newProviders: 4,
    activeProviders: 11,
  },
  daily: [
    { date: '2026-12-07', revenueVnd: 40_000_000, paidOrders: 55, newCustomers: 28 },
    { date: '2026-12-08', revenueVnd: 45_000_000, paidOrders: 65, newCustomers: 36 },
  ],
  topProviders: [
    {
      providerUserId: '00000000-0000-4000-8000-000000000301',
      providerName: 'Công ty Phần mềm Sao Việt',
      revenueVnd: 52_000_000,
      paidOrders: 70,
    },
    {
      providerUserId: '00000000-0000-4000-8000-000000000302',
      providerName: 'EmuSoft Studio',
      revenueVnd: 33_000_000,
      paidOrders: 50,
    },
  ],
  topProducts: [
    {
      productId: '00000000-0000-4000-8000-000000000001',
      productName: 'SecureDesk Pro',
      revenueVnd: 52_000_000,
      paidOrders: 70,
    },
  ],
};

describe('Statistics AW2 screens', () => {
  it('renders provider KPI cards, switches to 7 days with correct from/to, and toggles daily table', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const calls: { from: string | null; to: string | null }[] = [];

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const parsed = parseUrl(input);
      if (parsed.pathname === '/api/v1/provider/statistics') {
        calls.push({
          from: parsed.searchParams.get('from'),
          to: parsed.searchParams.get('to'),
        });
        return Response.json(sampleProviderStats);
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/provider/statistics']} />);

      expect(await screen.findByText('12.500.000 ₫')).toBeTruthy();
      expect(screen.getByText('833.333 ₫')).toBeTruthy();
      expect(screen.getByText('42')).toBeTruthy();
      expect(screen.getByText('SecureDesk Pro')).toBeTruthy();
      expect(screen.getByText('Business 12 tháng')).toBeTruthy();
      expect(screen.getByText('WELCOME10')).toBeTruthy();

      const expected30 = rangeForPreset('30d');
      expect(calls[0]).toEqual({ from: expected30.from, to: expected30.to });

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: '7 ngày' }));

      const expected7 = rangeForPreset('7d');
      await waitFor(() =>
        expect(calls).toContainEqual({ from: expected7.from, to: expected7.to }),
      );

      // Toggle daily data table
      await user.click(screen.getByRole('button', { name: 'Xem dạng bảng' }));
      const tableRegion = await screen.findByRole('region', { name: 'Bảng số liệu theo ngày' });
      expect(within(tableRegion).getByText('06/12/2026')).toBeTruthy();
      expect(within(tableRegion).getByText('08/12/2026')).toBeTruthy();
      expect(within(tableRegion).getByText(/5\.000\.000/)).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('renders admin statistics with top providers and new customers chart', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const parsed = parseUrl(input);
      if (parsed.pathname === '/api/v1/admin/statistics') {
        return Response.json(sampleAdminStats);
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/system/console/statistics']} />);

      expect(await screen.findByText('85.000.000 ₫')).toBeTruthy();
      expect(screen.getByText('Công ty Phần mềm Sao Việt')).toBeTruthy();
      expect(screen.getByText('EmuSoft Studio')).toBeTruthy();
      expect(screen.getByText('Nhà cung cấp dẫn đầu')).toBeTruthy();
      expect(screen.getByText('Nhà cung cấp mới')).toBeTruthy();
      expect(screen.getByText('Nhà cung cấp có doanh thu')).toBeTruthy();
      expect(screen.getByText('Khách hàng mới theo ngày')).toBeTruthy();
      expect(screen.getAllByRole('img').length).toBeGreaterThanOrEqual(3);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('shows empty period state while keeping zeroed KPI cards', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const parsed = parseUrl(input);
      if (parsed.pathname === '/api/v1/provider/statistics') {
        return Response.json({
          summary: {
            revenueVnd: 0,
            paidOrders: 0,
            averageOrderVnd: 0,
            newCustomers: 0,
            activeLicenses: 0,
            discountTotalVnd: 0,
            pendingOrders: 0,
            cancelledOrders: 0,
          },
          daily: [{ date: '2026-12-08', revenueVnd: 0, paidOrders: 0 }],
          topProducts: [],
          topPlans: [],
          promotions: [],
        } satisfies ProviderStatistics);
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/provider/statistics']} />);

      expect(
        await screen.findByText('Chưa có đơn hàng thanh toán trong kỳ này'),
      ).toBeTruthy();
      expect(screen.getByText('Doanh thu')).toBeTruthy();
      expect(screen.getAllByText('0 ₫').length).toBeGreaterThanOrEqual(3);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('shows ErrorState on failure and retries successfully when clicking Thử lại', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let attempts = 0;

    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const parsed = parseUrl(input);
      if (parsed.pathname === '/api/v1/provider/statistics') {
        attempts += 1;
        if (attempts === 1) {
          return Response.json(
            { error: { code: 'INTERNAL_ERROR', message: 'Lỗi máy chủ tạm thời' } },
            { status: 500 },
          );
        }
        return Response.json(sampleProviderStats);
      }
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/provider/statistics']} />);

      expect(await screen.findByText('Không thể tải dữ liệu thống kê')).toBeTruthy();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Thử lại' }));

      expect(await screen.findByText('12.500.000 ₫')).toBeTruthy();
      expect(attempts).toBe(2);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
});

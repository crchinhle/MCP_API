import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { ProviderLicenseId } from '../../../EmuKey/frontend/src/presentation/components/ProviderLicenseSummary';

afterEach(cleanup);

function licenseResponse(transform: (rows: Record<string, unknown>[]) => unknown) {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await original(input, init);
    return String(input).endsWith('/licenses') && (!init?.method || init.method === 'GET')
      ? Response.json(transform(await response.json())) : response;
  });
  return () => vi.mocked(fetch).mockImplementation(original);
}

describe('Provider license management', () => {
  it('confirms removal for the selected installation and reloads the receiver count', async () => {
    const restore = licenseResponse(([row]) => [{
      ...row, fulfillmentMode: 'PROVIDER_HANDOFF', providerCurrentKeyDelivered: true,
      providerDeliveryStatus: 'DELIVERED', maxActiveDevices: 20, keyVersion: 1,
    }]);
    const base = vi.mocked(fetch).getMockImplementation()!;
    const devices = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', registeredAt: '2026-12-03T00:00:00.000Z' },
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', registeredAt: '2026-12-03T00:00:00.000Z' },
    ];
    let removed = false;
    vi.mocked(fetch).mockImplementation((input, init) => {
      const pathname = String(input);
      if (pathname.includes('/devices/') && pathname.endsWith('/remove')) {
        expect(pathname).toContain(devices[0]!.id);
        expect(JSON.parse(String(init?.body))).toEqual({ keyVersion: 1 });
        removed = true;
        return Promise.resolve(Response.json({ removed: true }));
      }
      const detail = pathname.split('/provider/license-activations/')[1];
      if (detail) return Promise.resolve(Response.json([{
        licenseId: detail, keyVersion: 1, revision: 1, trackingComplete: true,
        firstActivatedAt: '2026-12-03T00:00:00.000Z', activeDevices: removed ? 1 : 2,
        devices: removed ? devices.slice(1) : devices,
      }]));
      if (pathname.endsWith('/provider/license-activations')) return Promise.resolve(Response.json([]));
      return base(input, init);
    });
    try {
      render(<App initialEntries={['/provider/licenses']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Xem chi tiết' }));
      expect(await screen.findByText('2/20 thiết bị đang sử dụng')).toBeTruthy();
      const first = screen.getByText(/Thiết bị aaaaaaaa/).closest('p')!;
      fireEvent.click(within(first).getByRole('button', { name: 'Gỡ thiết bị' }));
      expect(await screen.findByText('Gỡ thiết bị aaaaaaaa?')).toBeTruthy();
      fireEvent.click(screen.getAllByRole('button', { name: 'Gỡ thiết bị', exact: true }).at(-1)!);
      expect(await screen.findByText('1/20 thiết bị đang sử dụng')).toBeTruthy();
      expect(screen.getByText(/Thiết bị bbbbbbbb/)).toBeTruthy();
    } finally { restore(); }
  });

  it('counts current delivered keys across pages and keeps device counts separate', async () => {
    const restore = licenseResponse(([row]) => Array.from({ length: 20 }, (_, index) => ({
      ...row, id: `activation-${index}`, productName: `Ứng dụng ${index}`,
      customerId: 'buyer-A', productId: 'product-A', providerCurrentKeyDelivered: true,
      fulfillmentMode: 'PROVIDER_HANDOFF', keyVersion: 1, maxActiveDevices: 20, providerDeliveryStatus: 'DELIVERED',
    })));
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (!String(input).endsWith('/provider/license-activations')) return base(input, init);
      const { licenseIds } = JSON.parse(String(init?.body)) as { licenseIds: string[] };
      return Promise.resolve(Response.json(licenseIds.map((licenseId, index) => ({
        licenseId, keyVersion: 1, revision: 1, trackingComplete: true,
        firstActivatedAt: index < 10 ? '2026-12-01T00:00:00.000Z' : null,
        activeDevices: index < 10 ? 2 : 0,
      }))));
    });
    try {
      render(<App initialEntries={['/provider/licenses?page=2&customer=buyer-A&product=product-A']} />);
      expect(await screen.findByText('10/20 khóa đã từng kích hoạt')).toBeTruthy();
      expect(screen.getAllByText('0/20')).toHaveLength(10);
      expect(screen.queryByRole('button', { name: 'Ứng dụng 0', exact: true })).toBeNull();
    } finally { restore(); }
  });

  it('copies the full public ID by clicking the ID text and reports clipboard errors', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      render(<ProviderLicenseId value="EMU-PUBLIC-COMPLETE-0123456789" />);
      const id = screen.getByRole('button', { name: /EMU-PUBLIC-COMPLETE-0123456789/ });
      expect(within(id).getByText('EMU-PUBL…456789')).toBeTruthy();
      expect(screen.getAllByRole('button')).toHaveLength(1);
      fireEvent.click(id);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('EMU-PUBLIC-COMPLETE-0123456789'));
      expect(await screen.findByText('Đã sao chép mã bản quyền')).toBeTruthy();
      writeText.mockRejectedValueOnce(new Error('Clipboard blocked'));
      fireEvent.click(id);
      expect(await screen.findByText('Không thể sao chép. Vui lòng sao chép mã thủ công.')).toBeTruthy();
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows a notification bell in Provider desktop and mobile navigation', async () => {
    render(<App initialEntries={['/provider/licenses']} />);
    await screen.findByRole('button', { name: 'SecureDesk Pro', exact: true });
    expect(screen.getAllByRole('button', { name: 'Thông báo', exact: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mở menu vai trò' }));
    const menu = await screen.findByRole('dialog');
    expect(within(menu).getByRole('button', { name: 'Thông báo', exact: true })).toBeTruthy();
  });

  it.each([
    ['PENDING_ONCHAIN', 'PENDING', 'Đang phát hành', 'Chưa ghi nhận xác nhận', []],
    ['ACTIVE', 'CHAIN_CONFIRMED', 'Có hiệu lực', 'Đã ghi nhận trên blockchain', ['Tạm ngưng bản quyền SecureDesk Pro', 'Thu hồi bản quyền SecureDesk Pro']],
    ['SUSPENDED', 'PENDING_FINALITY', 'Tạm ngưng', 'Chờ đủ xác nhận', ['Khôi phục bản quyền SecureDesk Pro', 'Thu hồi bản quyền SecureDesk Pro']],
    ['EXPIRED', 'PROJECTION_STALE', 'Hết hạn', 'Đang chờ đồng bộ dữ liệu', []],
    ['REVOKED', 'UNTRUSTED_REORG', 'Đã thu hồi', 'Cần kiểm tra độ tin cậy', []],
    ['ACTIVE', 'REORGED', 'Có hiệu lực', 'Cần kiểm tra ghi nhận blockchain', ['Tạm ngưng bản quyền SecureDesk Pro', 'Thu hồi bản quyền SecureDesk Pro']],
  ])('keeps %s independent of %s and retains real device usage', async (status, finality, label, chainLabel, expectedActions) => {
    const restore = licenseResponse(([row]) => [{ ...row, status, finality, activeDeviceCount: 2 }]);
    try {
      render(<App initialEntries={['/provider/licenses']} />);
      await screen.findByText('SecureDesk Pro');
      const row = screen.getByRole('button', { name: 'SecureDesk Pro', exact: true }).closest('tr')!;
      expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Sản phẩm / mã bản quyền', 'Gói cấp phép', 'Trạng thái', 'Thiết bị', 'Hành động']);
      expect(within(row).getByText(label)).toBeTruthy();
      expect(within(row).getByText(chainLabel)).toBeTruthy();
      expect(within(row).getByText('2/3')).toBeTruthy();
      expect(within(row).getByRole('button', { name: 'Xem chi tiết' })).toBeTruthy();
      const actionButtons = within(row).queryAllByRole('button', { name: /(Tạm ngưng|Khôi phục|Thu hồi) bản quyền/ });
      expect(actionButtons.map((button) => button.getAttribute('aria-label'))).toEqual(expectedActions);
      if (expectedActions.length === 0) {
        expect(row.querySelector('.provider-license-action-hint')).toBeTruthy();
      }
      expect(within(row).queryByText(/\d+ xác nhận/)).toBeNull();
    } finally { restore(); }
  });

  it('opens business-first details with safe dates and no private fields', async () => {
    const restore = licenseResponse(([row]) => [{ ...row, expiresAt: 'bad-date', createdAt: '', activeDeviceCount: 1, status: 'PENDING_ONCHAIN', finality: 'PENDING' }]);
    try {
      render(<App initialEntries={['/provider/licenses']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Xem chi tiết' }));
      const drawer = await screen.findByRole('dialog');
      expect(within(drawer).getByText('Đang hoàn tất phát hành bản quyền')).toBeTruthy();
      expect(within(drawer).getByRole('heading', { name: 'Thông tin bản quyền' })).toBeTruthy();
      expect(within(drawer).getAllByText('Chưa có thông tin').length).toBeGreaterThan(0);
      expect(within(drawer).queryByText(/Invalid Date|fingerprint|activationKey/)).toBeNull();
      const reads = vi.mocked(fetch).mock.calls.length;
      fireEvent.click(within(drawer).getByRole('button', { name: 'Tải lại trạng thái' }));
      await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(reads));
      expect(vi.mocked(fetch).mock.calls.some(([input, init]) => String(input).endsWith('/lifecycle') && init?.method === 'POST')).toBe(false);
    } finally { restore(); }
  });

  it('loads URL search and page, resets filters, and paginates real results', async () => {
    const restore = licenseResponse(([row]) => Array.from({ length: 12 }, (_, index) => ({ ...row, id: `license-${index}`, productName: `Product ${index}`, publicLicenseId: `PUBLIC-${index}`, finality: 'PENDING', status: 'PENDING_ONCHAIN' })));
    try {
      render(<App initialEntries={['/provider/licenses?status=PENDING_ONCHAIN&q=Product&page=2']} />);
      expect(await screen.findByText('Product 10')).toBeTruthy();
      expect(screen.queryByText('Product 0')).toBeNull();
      expect(screen.getByLabelText('Tìm bản quyền')).toHaveProperty('value', 'Product');
      fireEvent.change(screen.getByLabelText('Tìm bản quyền'), { target: { value: 'PUBLIC-0' } });
      expect(await screen.findByText('Product 0')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Tìm bản quyền'), { target: { value: 'no-match' } });
      expect(await screen.findByText('Không tìm thấy bản quyền phù hợp')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
      expect(await screen.findByText('Product 0')).toBeTruthy();
    } finally { restore(); }
  });

  it('does not turn an API failure into an empty list or zero count', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/licenses') ? Promise.resolve(Response.json({ message: 'Unavailable' }, { status: 500 })) : original(input, init));
    try {
      render(<App initialEntries={['/provider/licenses']} />);
      expect(await screen.findByText('Không thể tải danh sách bản quyền')).toBeTruthy();
      expect(screen.queryByText(/0 bản quyền|Chưa có bản quyền nào được phát hành/)).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('requires confirmation and a reason, then blocks resubmission while the command is pending', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const lifecycleBodies: Array<Record<string, unknown>> = [];
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (String(input).endsWith('/lifecycle')) {
        lifecycleBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      }
      if (String(input).includes('/commands/')) return Promise.resolve(Response.json({ commandId: '00000000-0000-4000-8000-000000000902', status: 'PENDING' }));
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/provider/licenses']} />);
      await screen.findByText('SecureDesk Pro');
      fireEvent.click(screen.getByRole('button', { name: 'Tạm ngưng bản quyền SecureDesk Pro' }));
      const modal = await screen.findByRole('dialog');
      expect(lifecycleBodies).toHaveLength(0);
      const okButton = within(modal).getByRole('button', { name: 'Xác nhận tạm ngưng' });
      expect(okButton).toHaveProperty('disabled', true);

      fireEvent.change(within(modal).getByLabelText('Lý do tạm ngưng'), { target: { value: 'AB' } });
      expect(okButton).toHaveProperty('disabled', true);

      fireEvent.change(within(modal).getByLabelText('Lý do tạm ngưng'), { target: { value: 'Bảo trì' } });
      expect(okButton).toHaveProperty('disabled', true);

      fireEvent.click(within(modal).getByRole('checkbox', { name: /Tôi xác nhận .* và hiểu thao tác này có hiệu lực ngay/ }));
      await waitFor(() => expect(within(modal).getByRole('button', { name: 'Xác nhận tạm ngưng' })).toHaveProperty('disabled', false));

      fireEvent.click(within(modal).getByRole('button', { name: 'Xác nhận tạm ngưng' }));
      await waitFor(() => expect(lifecycleBodies).toHaveLength(1));
      expect(lifecycleBodies[0]).toEqual({
        command: 'SUSPEND_LICENSE',
        reason: 'Bảo trì',
        confirmed: true,
      });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Tạm ngưng bản quyền SecureDesk Pro' })).toHaveProperty('disabled', true));
      expect(screen.getByText('Có hiệu lực')).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
});

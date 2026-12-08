import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { ConversationPanel } from '../../../EmuKey/frontend/src/presentation/components/ConversationPanel';

const licenseId = '00000000-0000-4000-8000-000000000401';
const managePath = `/buyer/licenses/${licenseId}/manage`;

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
afterEach(() => {
  cleanup();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

describe('Customer hub', { timeout: 90_000 }, () => {
  it('lists licenses with info and manage actions only', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (String(input).endsWith('/licenses') && !init?.method) {
        const [license] = await response.json();
        return Response.json([
          { ...license, activeDeviceCount: 2 },
          { ...license, id: 'pending', productName: 'Pending Product', fulfillmentMode: 'PROVIDER_HANDOFF', providerDeliveryStatus: 'PENDING' },
        ]);
      }
      return response;
    });
    try {
      render(<App initialEntries={['/buyer/licenses']} />);
      const row = within((await screen.findByText('SecureDesk Pro')).closest('tr')!);
      expect(row.getAllByRole('button').map(button => button.textContent)).toEqual(['Thông tin', 'Quản lý']);
      expect(row.getByText('2/3')).toBeTruthy();
      expect(within(screen.getByText('Pending Product').closest('tr')!).getByText('Chờ bàn giao')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('info page shows plan basics and links to manage', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      const url = String(input);
      if ((url.endsWith('/licenses') || /\/licenses\/[^/]+$/.test(url)) && !init?.method) {
        const data = await response.json();
        const patch = (entry: Record<string, unknown>) => ({ ...entry, activeDeviceCount: 2 });
        return Response.json(Array.isArray(data) ? data.map(patch) : patch(data));
      }
      return response;
    });
    try {
      const path = '/buyer/licenses/00000000-0000-4000-8000-000000000401';
      render(<App initialEntries={[path]} />);
      expect(await screen.findByRole('heading', { level: 1, name: /SecureDesk Pro/ })).toBeTruthy();
      expect(screen.getAllByText(/Business/).length).toBeGreaterThan(0);
      expect(screen.getByText(/08\/09\/2027/)).toBeTruthy();
      expect(screen.getByText('EMU-TEST-LICENSE')).toBeTruthy();
      expect(screen.getByText(/2\/3 đã kích hoạt/)).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Đơn hàng gốc' }).getAttribute('href')).toBe('/buyer/orders/00000000-0000-4000-8000-000000000501');
      const manage = screen.getByRole('button', { name: 'Quản lý' });
      fireEvent.click(manage);
      expect(await screen.findByRole('heading', { level: 1, name: /Quản lý/ })).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('unknown license id shows not found', async () => {
    render(<App initialEntries={['/buyer/licenses/does-not-exist']} />);
    expect(await screen.findByText('Không tìm thấy bản quyền')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Về danh sách bản quyền' }).getAttribute('href')).toBe('/buyer/licenses');
  });

  it('legacy licenseId link redirects to manage', async () => {
    render(<App initialEntries={[`/buyer/licenses?licenseId=${licenseId}`]} />);
    expect(await screen.findByRole('heading', { level: 1, name: /Quản lý · SecureDesk Pro/ })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Khôi phục mã bản quyền' })).toBeNull();
  });

  it('legacy recovery link opens recovery and forwards its command', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/commands/legacy-recovery')) {
        return Response.json({ commandId: 'legacy-recovery', status: 'SUBMITTED' });
      }
      return original(input, init);
    });
    try {
      const view = render(<App initialEntries={[`/buyer/licenses?licenseId=${licenseId}&recover=1`]} />);
      const panel = within(await screen.findByRole('region', { name: 'Khôi phục mã bản quyền' }));
      expect(panel.getByRole('button', { name: 'Gửi email khôi phục' })).toBeTruthy();

      view.unmount();
      render(<App initialEntries={[`/buyer/licenses?licenseId=${licenseId}&recover=1&recoveryLicense=${licenseId}&recoveryCommand=legacy-recovery`]} />);
      const tracking = within(await screen.findByRole('region', { name: 'Khôi phục mã bản quyền' }));
      expect(await tracking.findByText('Đang chờ xác nhận blockchain')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('email action token flow still works on list', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const resolveAction = vi.fn();
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/licenses/action-verification/resolve')) {
        resolveAction(JSON.parse(String(init?.body)));
        return Response.json({ action: 'REMOTE_REVOKE_DEVICE', licenseId, deviceId: 'device-1' });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/licenses?actionToken=email-token']} />);
      const panel = within(await screen.findByRole('region', { name: 'Xác nhận thao tác từ email' }));
      expect(panel.getByRole('heading', { name: 'Thu hồi thiết bị từ xa' })).toBeTruthy();
      expect(panel.getByLabelText('Mật khẩu xác nhận thao tác')).toBeTruthy();
      expect(resolveAction).toHaveBeenCalledExactlyOnceWith({ actionToken: 'email-token' });
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('preserves the cited document version and excerpt in the shared AI timeline', () => {
    render(<ConversationPanel author="Support" initialMessages={[
      { id: 'ai', author: 'AI', body: 'Hướng dẫn', citationDetails: [{ documentId: 'guide', chunkId: 'chunk', documentTitle: 'Hướng dẫn gốc', documentVersion: 3, chunkIndex: 0, excerpt: 'Nội dung nguồn khi AI trả lời.' }] },
    ]} inputLabel="Phản hồi" submitLabel="Gửi" readOnly />);
    expect(screen.getByRole('link', { name: 'Xem nguồn: Hướng dẫn gốc' }).getAttribute('href')).toBe('/help/guide');
    expect(screen.getByText('Trích dẫn · phiên bản 3')).toBeTruthy();
    expect(screen.getByText('Nội dung nguồn khi AI trả lời.')).toBeTruthy();
  });
  it('renders system events separately from staff messages and uses server timestamps', () => {
    render(<ConversationPanel author="Buyer" initialMessages={[
      { id: 'event', author: 'System', body: 'Đang chờ tiếp nhận', createdAt: '2026-11-16T02:00:00.000Z' },
      { id: 'reply', author: 'Support', body: 'Xin chào', createdAt: '2026-11-16T02:01:00.000Z' },
    ]} inputLabel="Tin nhắn" submitLabel="Gửi" readOnly />);
    expect(screen.getByText('Đang chờ tiếp nhận').closest('article')?.className).toContain('message--system');
    expect(screen.getAllByText('Nhân viên hỗ trợ')).toHaveLength(1);
    expect(screen.getByText('Đang chờ tiếp nhận').closest('article')?.querySelector('time')?.dateTime).toBe('2026-11-16T02:00:00.000Z');
  });

  it('marks the selected conversation and keeps its actions in the chat panel', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const pathname = new URL(String(input), 'http://localhost').pathname;
      return pathname.endsWith('/conversations') && (!init?.method || init.method === 'GET')
        ? Response.json([
          { id: 'ai-only', title: 'AI thread', status: 'AI_ACTIVE', contextType: 'GENERAL' },
          { id: 'staff-thread', title: 'Yêu cầu đơn hàng', status: 'WAITING_SUPPORT', contextType: 'ORDER' },
        ]) : original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/support']} />);
      await screen.findByRole('heading', { name: 'AI thread' });
      const list = within(screen.getByRole('navigation', { name: 'Danh sách hội thoại' }));
      const chat = within(screen.getByRole('region', { name: 'AI thread' }));
      expect(list.getByRole('button', { name: /AI thread/ }).getAttribute('aria-current')).toBe('true');
      expect(chat.queryByRole('button', { name: 'Gửi tin nhắn' })).toBeNull();
      expect(chat.getByRole('button', { name: 'Hỏi AI có nguồn' })).toBeTruthy();
      expect(chat.getByRole('button', { name: 'Chuyển cho nhân viên' })).toBeTruthy();
      fireEvent.click(list.getByRole('button', { name: /Yêu cầu đơn hàng/ }));
      const supportChat = within(await screen.findByRole('region', { name: 'Yêu cầu đơn hàng' }));
      expect(list.getByRole('button', { name: /Yêu cầu đơn hàng/ }).getAttribute('aria-current')).toBe('true');
      expect(supportChat.getByRole('button', { name: 'Gửi tin nhắn' })).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
  it('retries loading licenses after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && url.endsWith('/licenses') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/licenses']} />);
      expect(await screen.findByText('Không thể tải danh sách bản quyền.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findAllByRole('button', { name: 'Quản lý' })).toHaveLength(1);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('offers renewal in the renewal group', async () => {
    render(<App initialEntries={[managePath]} />);
    const renewal = within(await screen.findByRole('region', { name: 'Gia hạn' }));
    expect(renewal.getByRole('link', { name: 'Gia hạn' }).getAttribute('href')).toBe(managePath.replace(/manage$/, 'renew'));
    expect(screen.queryByLabelText('Mã bản quyền đã cấp')).toBeNull();
  });

  it('manage page has anchored groups', async () => {
    render(<App initialEntries={[managePath]} />);
    const toc = within(await screen.findByRole('navigation', { name: 'Quản lý bản quyền' }));
    for (const [name, id] of [
      ['Mã bản quyền', 'ma'], ['Thiết bị', 'thiet-bi'], ['Gia hạn', 'gia-han'], ['Hỗ trợ', 'ho-tro'],
    ] as const) {
      const section = screen.getByRole('region', { name, exact: true });
      expect(section.id).toBe(id);
      expect(within(section).getByRole('heading', { name, level: 2 })).toBeTruthy();
      expect(toc.getByRole('link', { name }).getAttribute('href')).toBe('#' + id);
    }
  });

  it('opens recovery controls within the key group', async () => {
    render(<App initialEntries={[managePath]} />);
    const keySection = within(await screen.findByRole('region', { name: 'Mã bản quyền', exact: true }));
    fireEvent.click(keySection.getByRole('button', { name: 'Mất mã? Khôi phục qua email' }));
    const recoveryPanel = keySection.getByRole('region', { name: 'Khôi phục mã bản quyền' });
    expect(within(recoveryPanel).queryByLabelText('Mật khẩu xác nhận khôi phục')).toBeNull();
    fireEvent.click(within(recoveryPanel).getByRole('button', { name: 'Nhập mã từ email' }));
    expect(within(recoveryPanel).getByLabelText('Mã xác nhận khôi phục')).toBeTruthy();
  });

  it('retries a failed recovery verification email request', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/licenses/action-verification') && init?.method === 'POST' && fail) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={[managePath]} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Mất mã? Khôi phục qua email' }));
      const panel = screen.getByRole('region', { name: 'Khôi phục mã bản quyền' });
      fireEvent.click(within(panel).getByRole('button', { name: 'Gửi email khôi phục' }));
      expect(await within(panel).findByText('Không thể gửi email khôi phục. Vui lòng thử lại.')).toBeTruthy();
      fireEvent.click(within(panel).getByRole('button', { name: 'Thử lại' }));
      expect(await within(panel).findByText('Đã gửi email. Mở liên kết hoặc nhập mã bên dưới.')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('requests recovery explicitly and waits for blockchain confirmation before retrieving the replacement key', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let confirmed = false;
    const recoveryCommandId = '00000000-0000-4000-8000-000000000903';
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/commands/' + recoveryCommandId)) {
        return Response.json({
          commandId: recoveryCommandId,
          commandType: 'ROTATE_KEY',
          confirmedAt: confirmed ? '2026-10-10T00:00:00.000Z' : null,
          deviceId: null,
          licenseId: '00000000-0000-4000-8000-000000000401',
          status: confirmed ? 'CONFIRMED' : 'PENDING',
          transactionHash: null,
        });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={[managePath]} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Mất mã? Khôi phục qua email' }));
      const panel = screen.getByRole('region', { name: 'Khôi phục mã bản quyền' });
      fireEvent.click(within(panel).getByRole('button', { name: 'Gửi email khôi phục' }));
      expect(await within(panel).findByText('Đã gửi email. Mở liên kết hoặc nhập mã bên dưới.')).toBeTruthy();
      fireEvent.change(within(panel).getByLabelText('Mã xác nhận khôi phục'), { target: { value: 'recovery-action-token-0123456789abcdef' } });
      fireEvent.change(within(panel).getByLabelText('Mật khẩu xác nhận khôi phục'), { target: { value: 'current-password' } });
      fireEvent.click(within(panel).getByRole('button', { name: 'Xác nhận khôi phục' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Khôi phục' }));
      await screen.findByText('Đang xử lý yêu cầu');
      const tracking = within(screen.getByRole('region', { name: 'Khôi phục mã bản quyền' }));
      expect(tracking.queryByRole('button', { name: 'Nhận mã khôi phục' })).toBeNull();
      expect(screen.queryByLabelText('Mã bản quyền đã cấp')).toBeNull();
      expect(screen.queryByText(recoveryCommandId)).toBeNull();

      confirmed = true;
      await waitFor(() => expect(tracking.getByRole('button', { name: 'Nhận mã khôi phục' })).toBeTruthy(), { timeout: 5_000 });
      fireEvent.click(tracking.getByRole('button', { name: 'Nhận mã khôi phục' }));
      expect(await screen.findByLabelText('Mã bản quyền đã cấp')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('activation key is not restored after remount', async () => {
    const view = render(<App initialEntries={[managePath]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nhận mã bản quyền một lần' }));
    expect((await screen.findByLabelText<HTMLInputElement>('Mã bản quyền đã cấp')).value).toBe('0x' + '12'.repeat(32));

    view.unmount();
    render(<App initialEntries={[managePath]} />);
    await screen.findByRole('region', { name: 'Mã bản quyền', exact: true });
    expect(screen.queryByLabelText('Mã bản quyền đã cấp')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xem mã bản quyền' })).toBeNull();
  });

  it('renames a device and confirms its name before requesting a remote revoke email', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let displayName = 'Laptop';
    const requestEmail = vi.fn();
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/devices/device-1') && init?.method === 'PATCH') {
        displayName = JSON.parse(String(init.body)).displayName;
        return Response.json({ displayName });
      }
      if (url.endsWith('/devices')) {
        return Response.json([{ id: 'device-1', deviceRef: 'dev-ref', displayName, status: 'ACTIVE' }]);
      }
      if (url.endsWith('/licenses/action-verification')) {
        requestEmail(JSON.parse(String(init?.body)));
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={[managePath]} />);
      const name = await screen.findByLabelText('Tên thiết bị device-1');
      fireEvent.change(name, { target: { value: 'Laptop văn phòng' } });
      fireEvent.blur(name);
      expect(await screen.findByText('Đã đổi tên thiết bị.')).toBeTruthy();
      expect(displayName).toBe('Laptop văn phòng');
      fireEvent.click(screen.getByRole('button', { name: 'Thu hồi từ xa' }));
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByText(/Thu hồi .*Laptop văn phòng/)).toBeTruthy();
      expect(requestEmail).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole('button', { name: 'Gửi email xác nhận' }));
      expect(await screen.findByText(/Đã gửi email xác nhận/)).toBeTruthy();
      expect(requestEmail).toHaveBeenCalledWith({ licenseId, deviceId: 'device-1', action: 'REMOTE_REVOKE_DEVICE' });
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('creates and selects a new support thread after the previous thread closed', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const closed = { id: 'closed', title: 'Yêu cầu cũ', status: 'CLOSED', contextType: 'GENERAL' };
    const opened = { ...closed, id: 'opened', title: 'Yêu cầu mới', status: 'WAITING_SUPPORT' };
    let created = false;
    let attempts = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, 'http://localhost').pathname;
      if (pathname.endsWith('/conversations')) {
        if (init?.method === 'POST') {
          if (++attempts === 1) throw new TypeError('Offline');
          created = true;
          return Response.json(opened);
        }
        return Response.json(created ? [closed, opened] : [closed]);
      }
      if (/\/conversations\/(closed|opened)\/messages$/.test(pathname)) return Response.json([]);
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/support']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo yêu cầu mới' }));
      fireEvent.change(screen.getByLabelText('Chủ đề hỗ trợ'), { target: { value: 'Yêu cầu mới' } });
      fireEvent.change(screen.getByLabelText('Mô tả vấn đề'), { target: { value: 'Cần nhân viên kiểm tra' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu hỗ trợ' }));
      expect(await screen.findByText('Không thể tạo hội thoại. Vui lòng thử lại.')).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Yêu cầu cũ' })).toBeTruthy();
      expect(screen.getByLabelText<HTMLTextAreaElement>('Mô tả vấn đề').value).toBe('Cần nhân viên kiểm tra');
      fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu hỗ trợ' }));
      expect(await screen.findByLabelText('Tin nhắn hỗ trợ')).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Yêu cầu mới' })).toBeTruthy();
      expect(created).toBe(true);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
  it('opens the selected order detail', async () => {
    render(<App initialEntries={['/buyer/orders']} />);
    fireEvent.click(
      (await screen.findAllByRole('button', { name: /Chi tiết/i }))[0]!,
    );
    expect(await screen.findByRole('heading', { name: 'Chi tiết đơn hàng', level: 1 })).toBeTruthy();
    expect((await screen.findAllByText('SecureDesk Pro')).length).toBeGreaterThan(0);
  });

  it('retrieves the mã bản quyền from the backend only after an explicit request', { timeout: 90_000 }, async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<App initialEntries={[managePath]} />);
    const key = '0x' + '12'.repeat(32);
    expect(screen.queryByText(key)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Nhận mã bản quyền một lần' }));
    expect((await screen.findByLabelText<HTMLInputElement>('Mã bản quyền đã cấp')).value).toBe(key);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.getByRole('button', { name: 'Xem mã bản quyền' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem mã bản quyền' }));
    expect(screen.getByLabelText<HTMLInputElement>('Mã bản quyền đã cấp').value).toBe(key);
    fireEvent.click(
      screen.getByRole('button', { name: 'Sao chép mã bản quyền' }),
    );
    expect(await screen.findByText('Đã sao chép mã bản quyền')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(key);
  });

  it('acknowledges a saved key and clears the receipt from the page', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let acknowledged = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/activation-key/ack') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({ keyVersion: 1, deliveryId: expect.any(String) });
        acknowledged = true;
        return Response.json({ acknowledged: true });
      }
      const response = await original(input, init);
      if (acknowledged && url.endsWith('/licenses')) {
        const [license] = await response.json();
        return Response.json([{ ...license, activationKeyAvailable: false }]);
      }
      return response;
    });
    try {
      render(<App initialEntries={[managePath]} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Nhận mã bản quyền một lần' }));
      await screen.findByLabelText('Mã bản quyền đã cấp');
      fireEvent.click(screen.getByRole('button', { name: 'Tôi đã lưu mã' }));
      await waitFor(() => expect(screen.queryByLabelText('Mã bản quyền đã cấp')).toBeNull());
      expect(acknowledged).toBe(true);
      expect(screen.queryByRole('button', { name: 'Xem mã bản quyền' })).toBeNull();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('does not report clipboard success when the browser denies access', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<App initialEntries={[managePath]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Nhận mã bản quyền một lần' }));
    await screen.findByLabelText<HTMLInputElement>('Mã bản quyền đã cấp');
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép mã bản quyền' }));
    expect(await screen.findByText('Không thể sao chép. Vui lòng lưu mã thủ công.')).toBeTruthy();
    expect(screen.queryByText('Đã sao chép mã bản quyền')).toBeNull();
  });

  it('updates the authenticated Customer profile through the real profile endpoint', async () => {
    render(<App initialEntries={['/buyer/profile']} />);

    fireEvent.change(await screen.findByLabelText('Tên hiển thị'), {
      target: { value: 'Khách hàng Emukey' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    expect(await screen.findByText('Đã cập nhật hồ sơ.')).toBeTruthy();
  });

  it('opens the password change form in a dialog, not an anchored overlay', async () => {
    render(<App initialEntries={['/buyer/profile']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi mật khẩu' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Đổi mật khẩu', { selector: '.ant-modal-title' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Mật khẩu hiện tại')).toBeTruthy();
  });

  it('appends a support message through the API', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (new URL(String(input), 'http://localhost').pathname.endsWith('/conversations') && (!init?.method || init.method === 'GET')) {
        const conversations = await response.json();
        return Response.json(conversations.map((item: Record<string, unknown>) => ({ ...item, status: 'WAITING_SUPPORT' })));
      }
      return response;
    });
    try {
    render(<App initialEntries={['/buyer/support']} />);
    fireEvent.change(await screen.findByLabelText('Tin nhắn hỗ trợ'), {
      target: { value: 'Tôi cần kiểm tra thiết bị mới.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi tin nhắn' }));
    expect(await screen.findByText('Tôi cần kiểm tra thiết bị mới.')).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('does not expose a fake AI suggestion without a backend response', async () => {
    render(<App initialEntries={['/buyer/support']} />);
    await screen.findByLabelText('Tin nhắn hỗ trợ');
    expect(screen.queryByRole('button', { name: 'Chèn gợi ý AI' })).toBeNull();
  });

  it('does not present a fabricated key or operating system', async () => {
    render(<App initialEntries={['/buyer/licenses']} />);
    await screen.findAllByRole('button', { name: 'Quản lý' });
    expect(screen.queryByText('XXXX-XXXX-XXXX-9K2M')).toBeNull();
    expect(screen.queryByText(/Windows 11/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sao chép' })).toBeNull();
  });

  it('keeps the draft and idempotency key after a lost message response', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    render(<ConversationPanel author="Buyer" initialMessages={[]} inputLabel="Tin nhắn" submitLabel="Gửi" onSubmit={send} />);
    fireEvent.change(screen.getByLabelText('Tin nhắn'), { target: { value: 'Kiểm tra bản quyền' } });
    fireEvent.click(screen.getByRole('button', { name: /Gửi$/ }));
    expect(await screen.findByText(/Chưa gửi được yêu cầu/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>('Tin nhắn').value).toBe('Kiểm tra bản quyền');
    expect(document.querySelectorAll('.message')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /Gửi$/ }));
    await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>('Tin nhắn').value).toBe(''));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![1]).toBeTruthy();
    expect(send.mock.calls[1]![1]).toBe(send.mock.calls[0]![1]);
  });

  it('filters licenses and renders one assistant launcher', async () => {
    render(<App initialEntries={['/buyer/licenses']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Đã thu hồi' }));
    expect(screen.getByText('Không có bản quyền phù hợp bộ lọc.')).toBeTruthy();
    expect(document.querySelectorAll('.ai-assistant-launcher')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tất cả' }));
    expect(screen.getAllByRole('button', { name: 'Quản lý' }).length).toBeGreaterThan(0);
  });
});

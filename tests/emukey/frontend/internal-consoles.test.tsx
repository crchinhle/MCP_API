import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../../EmuKey/frontend/src/presentation/app/App';
import { AuthProvider } from '../../../EmuKey/frontend/src/application/auth/authContext';
import { AuthScreen } from '../../../EmuKey/frontend/src/presentation/screens/AuthScreen';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SupportConsoleScreen } from '../../../EmuKey/frontend/src/presentation/screens/SupportConsoleScreen';

afterEach(cleanup);

describe('W17-W18 Internal consoles', () => {
  it('replaces drafts with editable quick replies and sends without a loading dialog', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const id = '00000000-0000-4000-8000-000000000705';
    const row = { id, status: 'SUPPORT_ACTIVE', claimVersion: 1, assignedSupportUserId: 'staff',
      customerUserId: 'customer', contextType: 'GENERAL', contextId: null, title: 'Quick replies' };
    let submitted = '';
    let finishSend!: (response: Response) => void;
    const sending = new Promise<Response>(resolve => { finishSend = resolve; });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost').pathname;
      if (url.endsWith('/conversations/queue')) return Response.json([row]);
      if (url.endsWith('/heartbeat')) return Response.json(row);
      if (url.endsWith('/messages') && init?.method === 'POST') {
        submitted = JSON.parse(String(init.body)).content;
        return sending;
      }
      if (url.endsWith('/messages')) return Response.json([]);
      return original(input, init);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(<QueryClientProvider client={queryClient}><MemoryRouter><AuthProvider skipBootstrap initialUser={{ id: 'staff', role: 'SUPPORT_STAFF', email: 'staff@example.test', displayName: 'Staff', status: 'ACTIVE' }}><SupportConsoleScreen /></AuthProvider></MemoryRouter></QueryClientProvider>);
      const draft = await screen.findByLabelText<HTMLTextAreaElement>('Phản hồi hỗ trợ');
      fireEvent.change(draft, { target: { value: 'Em đã nhận được thông tin.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Trả lời nhanh' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Xin chờ kiểm tra' }));
      expect(draft.value).toBe('Anh/chị chờ em một chút để em kiểm tra thông tin nhé. Em sẽ phản hồi ngay tại đây ạ.');
      fireEvent.click(screen.getByRole('button', { name: 'Trả lời nhanh' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Xin mã đơn hàng' }));
      expect(draft.value).toBe('Anh/chị cho em xin mã đơn hàng để em kiểm tra giúp mình nhé.');
      expect(submitted).toBe('');
      fireEvent.change(draft, { target: { value: `${draft.value} Em sẽ cập nhật tại đây.` } });
      const content = draft.value;
      const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Gửi phản hồi' });
      fireEvent.click(send);
      await waitFor(() => expect(submitted).toBe(content));
      expect(send.disabled).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 250));
      expect(screen.queryByRole('dialog', { name: 'Đang gửi tin nhắn' })).toBeNull();
      finishSend(Response.json({ id: 'sent', conversationId: id, content, senderType: 'SUPPORT' }));
      await waitFor(() => expect(draft.value).toBe(''));
    } finally {
      finishSend(Response.json({}));
      cleanup();
      queryClient.clear();
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('refetches a lost support claim after 409 and retains the draft when it is claimed again', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const id = '00000000-0000-4000-8000-000000000701';
    let status = 'SUPPORT_ACTIVE';
    let claimVersion = 1;
    const conversation = () => ({ id, status, claimVersion, assignedSupportUserId: status === 'SUPPORT_ACTIVE' ? 'staff' : null,
      claimExpiresAt: '2030-01-01T00:00:00.000Z', customerUserId: 'customer', contextType: 'GENERAL', contextId: null, title: 'Lease regression' });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost').pathname;
      if (url.endsWith('/conversations/queue')) return Response.json([conversation()]);
      if (url.endsWith(`/conversations/${id}/messages`) && init?.method === 'POST') { status = 'WAITING_SUPPORT'; return Response.json({ error: { code: 'CONVERSATION_CLAIM_EXPIRED' } }, { status: 409 }); }
      if (url.endsWith(`/conversations/${id}/messages`) || url.endsWith('/messages/queue-preview')) return Response.json([]);
      if (url.endsWith('/heartbeat')) return Response.json(conversation());
      if (url.endsWith('/claim')) { status = 'SUPPORT_ACTIVE'; claimVersion += 1; return Response.json(conversation()); }
      return original(input, init);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={[`/support?conversationId=${id}`]}><AuthProvider skipBootstrap initialUser={{ id: 'staff', role: 'SUPPORT_STAFF', email: 'staff@example.test', displayName: 'Staff', status: 'ACTIVE' }}><SupportConsoleScreen /></AuthProvider></MemoryRouter></QueryClientProvider>);
      fireEvent.change(await screen.findByLabelText('Phản hồi hỗ trợ'), { target: { value: 'Nội dung chưa gửi' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi phản hồi' }));
      await waitFor(() => expect(screen.queryByLabelText('Phản hồi hỗ trợ')).toBeNull());
      expect(await screen.findByText('Nhận xử lý hội thoại để gửi phản hồi.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Nhận xử lý', exact: true }));
      expect((await screen.findByLabelText('Phản hồi hỗ trợ') as HTMLTextAreaElement).value).toBe('Nội dung chưa gửi');
    } finally { cleanup(); queryClient.clear(); vi.mocked(fetch).mockImplementation(original); }
  });

  it('checks ownership again before enabling replies when a hidden support tab returns', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    let status = 'SUPPORT_ACTIVE';
    let reads = 0;
    let holdHeartbeat = false;
    let finishHeartbeat: ((response: Response) => void) | undefined;
    const id = '00000000-0000-4000-8000-000000000702';
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost').pathname;
      if (url.endsWith('/conversations/queue')) { reads += 1; return Response.json([{ id, status, claimVersion: 1, assignedSupportUserId: status === 'SUPPORT_ACTIVE' ? 'staff' : null,
        claimExpiresAt: '2030-01-01T00:00:00.000Z', customerUserId: 'customer', contextType: 'GENERAL', contextId: null, title: 'Foreground lease' }]); }
      if (url.endsWith('/heartbeat')) return holdHeartbeat ? new Promise<Response>((resolve) => { finishHeartbeat = resolve; }) : Response.json({});
      if (url.endsWith('/messages') || url.endsWith('/messages/queue-preview')) return Response.json([]);
      return original(input, init);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(<QueryClientProvider client={queryClient}><MemoryRouter><AuthProvider skipBootstrap initialUser={{ id: 'staff', role: 'SUPPORT_STAFF', email: 'staff@example.test', displayName: 'Staff', status: 'ACTIVE' }}><SupportConsoleScreen /></AuthProvider></MemoryRouter></QueryClientProvider>);
      await screen.findByLabelText('Phản hồi hỗ trợ');
      visibility.mockReturnValue('hidden');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(screen.queryByLabelText('Phản hồi hỗ trợ')).toBeNull());
      holdHeartbeat = true;
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(finishHeartbeat).toBeDefined());
      visibility.mockReturnValue('hidden');
      fireEvent(document, new Event('visibilitychange'));
      finishHeartbeat!(Response.json({}));
      await waitFor(() => expect(screen.queryByLabelText('Phản hồi hỗ trợ')).toBeNull());
      holdHeartbeat = false;
      status = 'WAITING_SUPPORT';
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await screen.findByRole('button', { name: 'Nhận xử lý', exact: true });
      expect(reads).toBeGreaterThan(1);
      expect(screen.queryByLabelText('Phản hồi hỗ trợ')).toBeNull();
    } finally { cleanup(); queryClient.clear(); visibility.mockRestore(); vi.mocked(fetch).mockImplementation(original); }
  });

  it('recovers a transient heartbeat failure with the refresh action without reclaiming the conversation', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let unavailable = true;
    let claimRequests = 0;
    const row = { id: '00000000-0000-4000-8000-000000000704', status: 'SUPPORT_ACTIVE', claimVersion: 1,
      assignedSupportUserId: 'staff', claimExpiresAt: '2030-01-01T00:00:00.000Z', customerUserId: 'customer', contextType: 'GENERAL', contextId: null, title: 'Heartbeat transient' };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost').pathname;
      if (url.endsWith('/conversations/queue')) return Response.json([row]);
      if (url.endsWith('/messages')) return Response.json([]);
      if (url.endsWith('/heartbeat')) return Response.json({}, { status: unavailable ? 503 : 200 });
      if (url.endsWith('/claim')) claimRequests += 1;
      return original(input, init);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(<QueryClientProvider client={queryClient}><MemoryRouter><AuthProvider skipBootstrap initialUser={{ id: 'staff', role: 'SUPPORT_STAFF', email: 'staff@example.test', displayName: 'Staff', status: 'ACTIVE' }}><SupportConsoleScreen /></AuthProvider></MemoryRouter></QueryClientProvider>);
      await screen.findByText('Chưa xác minh được phiên xử lý. Kiểm tra kết nối rồi bấm Làm mới.');
      expect(screen.queryByLabelText('Phản hồi hỗ trợ')).toBeNull();
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Làm mới', exact: true }));
      await screen.findByLabelText('Phản hồi hỗ trợ');
      expect(claimRequests).toBe(0);
    } finally { cleanup(); queryClient.clear(); vi.mocked(fetch).mockImplementation(original); }
  });
  it('keeps the conversation and composer through transient queue, message and heartbeat failures', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failing = false;
    let heartbeats = 0;
    const messages: unknown[] = [];
    const row = { id: '00000000-0000-4000-8000-000000000706', status: 'SUPPORT_ACTIVE', claimVersion: 1,
      assignedSupportUserId: 'staff', claimExpiresAt: '2030-01-01T00:00:00.000Z', customerUserId: 'customer', contextType: 'GENERAL', contextId: null, title: 'Transient outage' };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost').pathname;
      const limited = () => Response.json({ error: { code: 'RATE_LIMITED' } }, { status: 429, headers: { 'Retry-After': '4' } });
      if (url.endsWith('/heartbeat')) { heartbeats += 1; return failing ? limited() : Response.json(row); }
      if (url.endsWith('/conversations/queue')) return failing ? limited() : Response.json([row]);
      if (url.endsWith('/messages')) return failing ? limited() : Response.json(messages);
      return original(input, init);
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(<QueryClientProvider client={queryClient}><MemoryRouter><AuthProvider skipBootstrap initialUser={{ id: 'staff', role: 'SUPPORT_STAFF', email: 'staff@example.test', displayName: 'Staff', status: 'ACTIVE' }}><SupportConsoleScreen /></AuthProvider></MemoryRouter></QueryClientProvider>);
      await screen.findByLabelText('Phản hồi hỗ trợ');
      failing = true;
      const before = heartbeats;
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
      expect(heartbeats).toBeGreaterThan(before);
      expect(screen.getByLabelText('Phản hồi hỗ trợ')).toBeTruthy();
      messages.push({ id: 'm1', clientMessageId: 'c1', serverSequence: 1, senderType: 'CUSTOMER', content: 'Tin gửi lúc gián đoạn' });
      failing = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(screen.getByText('Tin gửi lúc gián đoạn')).toBeTruthy();
      expect(screen.getByLabelText('Phản hồi hỗ trợ')).toBeTruthy();
    } finally { cleanup(); queryClient.clear(); vi.useRealTimers(); vi.mocked(fetch).mockImplementation(original); }
  });

  it.each(['users', 'payments', 'blockchain'])('keeps %s usable when health endpoints are unavailable, without duplicate navigation', async (view) => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const healthRequests: string[] = [];
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = String(input);
      if (url.includes('/health/')) { healthRequests.push(url); return new Promise(() => {}); }
      return original(input, init);
    });
    try {
      render(<App initialEntries={[`/system/console?view=${view}`]} />);
      expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Điều hướng quản trị hệ thống' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Sức khỏe hệ thống' })).toBeNull();
      if (view === 'blockchain') expect(healthRequests).toEqual([expect.stringContaining('/operations/health/')]);
      else expect(healthRequests).toEqual([]);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('offers the system account actions in one accessible menu', async () => {
    render(<App initialEntries={['/system/console']} />);
    expect(screen.queryByRole('link', { name: 'Hồ sơ', exact: true })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Thông báo', exact: true })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Mở menu tài khoản.*Test User/ }));
    expect(await screen.findByRole('menuitem', { name: /Hồ sơ tài khoản/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Đổi mật khẩu/ }));
    expect(await screen.findByRole('dialog', { name: 'Đổi mật khẩu' })).toBeTruthy();
  });

  it('does not submit an unchanged system profile and retains edits after failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/auth/profile') && init?.method === 'PUT'
      ? Promise.resolve(Response.json({}, { status: 500 })) : original(input, init));
    try {
      render(<App initialEntries={['/system/console/profile']} />);
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu thay đổi' }).disabled).toBe(true);
      fireEvent.change(screen.getByLabelText('Tên hiển thị'), { target: { value: 'Changed Admin' } });
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu thay đổi' }).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>('Tên hiển thị').value).toBe('Changed Admin');
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu thay đổi' }).disabled).toBe(false);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
  it('can switch from an existing admin session to provider login after activation', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let signedOut = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/provider-invitations/accept')) return Response.json({ id: 'provider-1', role: 'PROVIDER_ADMIN', status: 'ACTIVE' });
      if (url.endsWith('/auth/logout')) { signedOut = true; return new Response(null, { status: 204 }); }
      return original(input, init);
    });
    try {
      render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[`/auth?mode=provider-invite&token=${'a'.repeat(43)}`]}><AuthProvider skipBootstrap initialUser={{ id: 'admin-1', email: 'admin@example.test', displayName: 'Admin', role: 'SYSTEM_ADMIN', status: 'ACTIVE' }}><AuthScreen /></AuthProvider></MemoryRouter></QueryClientProvider>);
      fireEvent.change(await screen.findByLabelText('Tên người đại diện'), { target: { value: 'Provider Owner' } });
      fireEvent.change(screen.getByLabelText('Tên tổ chức'), { target: { value: 'Provider Ltd' } });
      fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'Provider-test@123' } });
      fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu'), { target: { value: 'Provider-test@123' } });
      fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất đăng ký' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Đăng nhập', exact: true }));
      expect(await screen.findByRole('heading', { name: 'Đăng nhập', exact: true })).toBeTruthy();
      expect(signedOut).toBe(true);
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
  it('lets the System Admin email a provider invitation without setting a password', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let payload: Record<string, unknown> | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/provider-invitations')) {
        if (init?.method === 'POST') { payload = JSON.parse(String(init.body)); return Response.json({ id: 'invite-1', email: payload!.email, sentAt: '2026-10-21T00:00:00Z' }); }
        return Response.json([]);
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console?view=users']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Mời nhà cung cấp' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Email nhà cung cấp'), { target: { value: ' Provider@Example.test ' } });
      expect(within(dialog).getAllByRole('textbox')).toHaveLength(1);
      expect(within(dialog).queryByLabelText('Tên người đại diện')).toBeNull();
      expect(within(dialog).queryByLabelText('Địa chỉ EVM công khai')).toBeNull();
      expect(within(dialog).queryByLabelText('Mật khẩu')).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi lời mời' }));
      await waitFor(() => expect(payload?.email).toBe('provider@example.test'));
      expect(payload).toEqual({ email: 'provider@example.test' });
      expect(payload).not.toHaveProperty('password');
      expect(payload).not.toHaveProperty('role');
      expect(await screen.findByText('Đã gửi email mời nhà cung cấp.')).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('lets an invited provider set a password and activate without an existing session', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let activation: unknown;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/provider-invitations/accept')) {
        activation = JSON.parse(String(init?.body));
        return Response.json({ id: 'provider-1', role: 'PROVIDER_ADMIN', status: 'ACTIVE' });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={[`/auth?mode=provider-invite&token=${'a'.repeat(43)}`]} />);
      fireEvent.change(await screen.findByLabelText('Tên người đại diện'), { target: { value: 'Provider Owner' } });
      fireEvent.change(screen.getByLabelText('Tên tổ chức'), { target: { value: 'Provider Ltd' } });
      fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'Provider-test@123' } });
      fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu'), { target: { value: 'Provider-test@123' } });
      fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất đăng ký' }));
      await waitFor(() => expect(activation).toEqual({ token: 'a'.repeat(43), password: 'Provider-test@123', displayName: 'Provider Owner', organizationName: 'Provider Ltd' }));
      expect(await screen.findByText('Tài khoản nhà cung cấp đã được tạo. Bạn có thể đăng nhập.')).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('does not show onboarding fields when the server rejects an expired or consumed invitation', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/auth/provider-invitations/inspect')
      ? Promise.resolve(Response.json({ code: 'INVALID_OR_EXPIRED_INVITATION' }, { status: 400 })) : original(input, init));
    try {
      render(<App initialEntries={[`/auth?mode=provider-invite&token=${'b'.repeat(43)}`]} />);
      expect(await screen.findByText('Lời mời không hợp lệ, đã hết hạn hoặc đã được sử dụng.')).toBeTruthy();
      expect(screen.queryByLabelText('Tên người đại diện')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Hoàn tất đăng ký' })).toBeNull();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('keeps a delivery failure visible and retains the email for retry without reporting sent mail', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/auth/provider-invitations') && init?.method === 'POST'
      ? Promise.resolve(Response.json({ code: 'INVITATION_EMAIL_FAILED' }, { status: 503 })) : original(input, init));
    try {
      render(<App initialEntries={['/system/console?view=users']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Mời nhà cung cấp' }));
      const modal = await screen.findByRole('dialog');
      fireEvent.change(within(modal).getByLabelText('Email nhà cung cấp'), { target: { value: 'provider@example.test' } });
      fireEvent.click(within(modal).getByRole('button', { name: 'Gửi lời mời' }));
      expect(await within(modal).findByText('Lời mời đã lưu nhưng chưa xác nhận gửi email thành công. Hãy kiểm tra danh sách và gửi lại.')).toBeTruthy();
      expect(within(modal).getByLabelText<HTMLInputElement>('Email nhà cung cấp').value).toBe('provider@example.test');
      expect(screen.queryByText('Đã gửi email mời nhà cung cấp.')).toBeNull();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });
  it('renders an empty support queue when the real API has no conversations', () => {
    render(<App initialEntries={['/support']} />);
    expect(screen.queryByText('Người mua #B204')).toBeNull();
  });

  it('does not display fabricated audit entries', () => {
    render(<App initialEntries={['/system/console']} />);
    expect(screen.queryByText('BLOCKCHAIN_RETRY')).toBeNull();
  });

  it('separates open payment work from closed review evidence on the overview', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => new URL(String(input), 'http://localhost').pathname.endsWith('/admin/overview-counts')
      ? Promise.resolve(Response.json({
        totalUsers: 0,
        activeProviderAdmins: 0,
        publishedDocuments: 0,
        pendingDocuments: 0,
        openPaymentReviews: 1,
        invitations: { PENDING: 0, EXPIRED: 0, ACCEPTED: 0 },
      })) : original(input, init));
    try {
      render(<App initialEntries={['/system/console']} />);
      const work = await screen.findByRole('region', { name: 'Công việc cần xử lý' });
      await waitFor(() => expect(within(work).getByText('1')).toBeTruthy());
      expect(within(work).getByRole('link', { name: 'Kiểm tra thanh toán' })).toHaveProperty('search', '?view=payments');
      expect(screen.queryByText('ok')).toBeNull();
      expect(screen.queryByText('up')).toBeNull();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('keeps closed payment reviews available as evidence without presenting them as open work', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => new URL(String(input), 'http://localhost').pathname.endsWith('/payments/review')
      ? Promise.resolve(Response.json([{ id: 'closed', providerEventId: 'CLOSED-EVENT', amountVnd: 10000, classification: 'AMOUNT_MISMATCH', reviewStatus: 'RESOLVED', reviewReason: 'Đã đối chiếu ngân hàng', receivedAt: '2026-10-21T00:00:00Z', providerOccurredAt: '2026-10-21T00:00:00Z' }])) : original(input, init));
    try {
      render(<App initialEntries={['/system/console?view=payments']} />);
      expect(await screen.findByText('Không có giao dịch cần kiểm tra')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Kiểm tra giao dịch' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Lịch sử rà soát' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Xem chi tiết rà soát' }));
      expect(await screen.findByText('Đã đối chiếu ngân hàng')).toBeTruthy();
    } finally { vi.mocked(fetch).mockImplementation(original); }
  });

  it('marks only the selected query-string section active', async () => {
    const { container } = render(<App initialEntries={['/system/console?view=users']} />);
    await screen.findByRole('heading', { name: 'Quản lý người dùng' });
    const active = container.querySelectorAll('.role-desktop-nav a.active');
    expect(active).toHaveLength(1);
    expect(active[0]?.textContent).toBe('Người dùng');
  });

  it('retries loading the System Admin account list after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && url.endsWith('/auth/users') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console?view=users']} />);
      expect(await screen.findByText('Máy chủ đang gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByRole('heading', { name: 'Quản lý người dùng' })).toBeTruthy();
      expect(await screen.findByRole('table')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('refreshes account state after a failed mutation instead of resubmitting it', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let locked = false;
    let mutationAttempts = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/users') && (!init?.method || init.method === 'GET')) {
        return Response.json([{ id: 'account-1', email: 'buyer@example.com', displayName: 'Buyer One', role: 'CUSTOMER', status: locked ? 'LOCKED' : 'ACTIVE' }]);
      }
      if (url.endsWith('/auth/users/account-1/lock') && init?.method === 'POST') {
        mutationAttempts++;
        locked = true;
        return Response.json({ message: 'Response lost' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console?view=users']} />);
      const row = await screen.findByRole('row', { name: /buyer@example.com/ });
      fireEvent.click(within(row).getByRole('button', { name: /Thao tác tài khoản/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Khóa' }));
      expect(mutationAttempts).toBe(0);
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Khóa', exact: true }));
      expect(await screen.findByText('Máy chủ đang gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Làm mới trạng thái' }));
      await waitFor(() => expect(within(row).getByText('Đã khóa')).toBeTruthy());
      expect(mutationAttempts).toBe(1);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('retries loading System account details after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/auth/users')) {
        return Response.json([{ id: 'account-1', email: 'buyer@example.com', displayName: 'Buyer One', role: 'CUSTOMER', status: 'ACTIVE' }]);
      }
      if (fail && url.endsWith('/auth/users/account-1') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      if (url.endsWith('/auth/users/account-1')) {
        return Response.json({ id: 'account-1', email: 'buyer@example.com', displayName: 'Buyer One', role: 'CUSTOMER', status: 'ACTIVE' });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console?view=users']} />);
      fireEvent.click(within(await screen.findByRole('row', { name: /buyer@example.com/ })).getByRole('button', { name: 'Xem chi tiết' }));
      expect(await screen.findByText('Không thể tải chi tiết tài khoản.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      expect(await within(screen.getByRole('dialog')).findByText('Buyer One')).toBeTruthy();
      expect(screen.getAllByText('buyer@example.com')).toHaveLength(2);
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('retries a failed System blockchain reconciliation on explicit request', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let attempts = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/operations/blockchain/reconcile') && init?.method === 'POST' && ++attempts === 1) {
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console?view=blockchain']} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Đối soát toàn hệ thống' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Đối soát toàn hệ thống', exact: true }));
      expect(await screen.findByText('Không thể chạy đối soát blockchain.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Đối soát toàn hệ thống', exact: true }));
      await waitFor(() => expect(attempts).toBe(2));
      expect(await screen.findByRole('region', { name: 'Kết quả đối soát' })).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('retries loading System payment history after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && new URL(url, 'http://localhost').pathname.endsWith('/api/v1/payments/history') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console?view=payments']} />);
      expect(await screen.findByText('Không thể tải lịch sử thanh toán.')).toBeTruthy();
      fireEvent.click(screen.getAllByRole('button', { name: 'Thử lại' }).at(-1)!);
      expect(await screen.findByText('ORD-2026-0218')).toBeTruthy();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('retries loading the System invitation summary after a temporary failure', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (fail && new URL(url, 'http://localhost').pathname.endsWith('/admin/overview-counts') && (!init?.method || init.method === 'GET')) {
        fail = false;
        return Response.json({ message: 'Unavailable' }, { status: 500 });
      }
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/system/console']} />);
      expect(await screen.findByText('Không thể tải lời mời nhà cung cấp.')).toBeTruthy();
      const invitationsSection = screen.getByRole('region', { name: 'Lời mời nhà cung cấp' });
      fireEvent.click(within(invitationsSection).getByRole('button', { name: 'Thử lại' }));
      expect(await screen.findByText('Chưa có lời mời đang chờ.')).toBeTruthy();
      await waitFor(() => expect(screen.queryByText('Không thể tải lời mời nhà cung cấp.')).toBeNull());
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('makes provider licenses reachable from navigation', async () => {
    render(<App initialEntries={['/provider']} />);
    expect(await screen.findByRole('link', { name: 'Bản quyền' })).toHaveProperty('pathname', '/provider/licenses');
  });
});

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../../EmuKey/frontend/src/presentation/app/App';

afterEach(() => {
  cleanup();
});

const handoffLicenses = [
  {
    id: 'lic-handoff-1',
    publicLicenseId: 'PUB-HO-1',
    productName: 'CloudSuite',
    plan: { name: 'Team' },
    status: 'PENDING_ONCHAIN',
    finality: 'PENDING',
    maxActiveDevices: 5,
    activeDeviceCount: 0,
    expiresAt: '2027-01-01T00:00:00.000Z',
    originOrderId: 'ord-ho-1',
    fulfillmentMode: 'PROVIDER_HANDOFF',
    providerDeliveryStatus: 'FAILED',
    activationKeyAvailable: false,
  },
  {
    id: 'lic-handoff-2',
    publicLicenseId: 'PUB-HO-2',
    productName: 'CloudSuite 2',
    plan: { name: 'Enterprise' },
    status: 'ACTIVE',
    finality: 'CONFIRMED',
    maxActiveDevices: 10,
    activeDeviceCount: 0,
    expiresAt: '2027-02-01T00:00:00.000Z',
    originOrderId: 'ord-ho-2',
    fulfillmentMode: 'PROVIDER_HANDOFF',
    providerDeliveryStatus: 'DELIVERED',
    activationKeyAvailable: true,
  },
];

describe('Buyer handoff support request (UC4)', () => {
  it('shows activation details and lets the buyer remove one device from the purchased key', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    let removed = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/licenses')) return Response.json(handoffLicenses.map(entry => ({ ...entry, keyVersion: 1 })));
      if (url.endsWith(`/licenses/lic-handoff-2/provider-devices/${id}/remove`)) {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ keyVersion: 1 });
        removed = true;
        return Response.json({ removed: true });
      }
      if (url.endsWith('/licenses/lic-handoff-2/provider-devices')) return Response.json([{
        licenseId: 'lic-handoff-2', keyVersion: 1, activeDevices: removed ? 0 : 1,
        devices: removed ? [] : [{ id, deviceName: 'Google Pixel 8', registeredAt: '2026-12-03T02:40:00Z', lastSeenAt: '2026-12-03T02:41:00Z' }],
      }]);
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/licenses']} />);
      fireEvent.click((await screen.findAllByRole('button', { name: 'Chi tiết' }))[1]!);
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Thiết bị', exact: true }));
      expect(await within(dialog).findByText(/Google Pixel 8/)).toBeTruthy();
      expect(within(dialog).getByText(/Kích hoạt lúc/)).toBeTruthy();
      expect(within(dialog).getByText(/Kiểm tra gần nhất/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Gỡ thiết bị', exact: true }));
      expect(await screen.findByText(/Gỡ Google Pixel 8/)).toBeTruthy();
      fireEvent.click(screen.getAllByRole('button', { name: 'Gỡ thiết bị', exact: true }).at(-1)!);
      expect(await within(dialog).findByText('0/10 thiết bị đang sử dụng')).toBeTruthy();
      expect(within(dialog).queryByText(/Google Pixel 8/)).toBeNull();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('opens the devices tab directly from the row action for a delivered handoff license and lets the buyer remove a device', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    let removed = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/licenses')) return Response.json(handoffLicenses.map(entry => ({ ...entry, keyVersion: 1 })));
      if (url.endsWith(`/licenses/lic-handoff-2/provider-devices/${id}/remove`)) {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ keyVersion: 1 });
        removed = true;
        return Response.json({ removed: true });
      }
      if (url.endsWith('/licenses/lic-handoff-2/provider-devices')) return Response.json([{
        licenseId: 'lic-handoff-2', keyVersion: 1, activeDevices: removed ? 0 : 1,
        devices: removed ? [] : [{ id, deviceName: 'Google Pixel 8', registeredAt: '2026-12-03T02:40:00Z', lastSeenAt: '2026-12-03T02:41:00Z' }],
      }]);
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/licenses']} />);
      // Only the DELIVERED handoff license (lic-handoff-2) should render the row "Thiết bị" button, not the FAILED one.
      const deviceButtons = await screen.findAllByRole('button', { name: 'Thiết bị', exact: true });
      expect(deviceButtons).toHaveLength(1);
      fireEvent.click(deviceButtons[0]!);
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Quản lý thiết bị', { selector: '.ant-modal-title' })).toBeTruthy();
      expect(await within(dialog).findByText(/Google Pixel 8/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Gỡ thiết bị', exact: true }));
      expect(await screen.findByText(/Gỡ Google Pixel 8/)).toBeTruthy();
      fireEvent.click(screen.getAllByRole('button', { name: 'Gỡ thiết bị', exact: true }).at(-1)!);
      expect(await within(dialog).findByText('0/10 thiết bị đang sử dụng')).toBeTruthy();
      expect(within(dialog).queryByText(/Google Pixel 8/)).toBeNull();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('opens the request from a handoff license and clears its context after submission', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const postedBodies: Array<Record<string, unknown>> = [];
    const createdConversations: Array<Record<string, unknown>> = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/licenses')) return Response.json(handoffLicenses);
      if (url.endsWith('/conversations') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
        postedBodies.push(parsed);
        const created = {
          id: `conv-${postedBodies.length}`,
          title: parsed.title,
          status: 'WAITING_SUPPORT',
          contextType: parsed.contextType,
          contextId: parsed.contextId ?? null,
        };
        createdConversations.push(created);
        return Response.json(created);
      }
      if (url.endsWith('/conversations')) return Response.json(createdConversations);
      if (url.includes('/messages')) return Response.json([]);
      return original(input, init);
    });
    try {
      render(<App initialEntries={['/buyer/licenses']} />);

      // Open first PROVIDER_HANDOFF license detail
      const detailButtons = await screen.findAllByRole('button', { name: 'Chi tiết' });
      fireEvent.click(detailButtons[0]!);

      const supportBtn = await screen.findByRole('button', { name: 'Cần hỗ trợ bản quyền này' });
      fireEvent.click(supportBtn);

      // Navigating opens the form modal without creating a conversation
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Tạo yêu cầu hỗ trợ', { selector: '.ant-modal-title' })).toBeTruthy();
      expect(within(dialog).getByText(/lic-handoff-1/)).toBeTruthy();
      expect(postedBodies).toHaveLength(0);

      // Submit for lic-handoff-1
      fireEvent.change(within(dialog).getByLabelText('Mô tả vấn đề'), { target: { value: 'Chưa nhận được bàn giao' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi yêu cầu hỗ trợ' }));

      await waitFor(() => expect(postedBodies).toHaveLength(1));
      expect(postedBodies[0]).toMatchObject({
        mode: 'SUPPORT',
        contextType: 'LICENSE',
        contextId: 'lic-handoff-1',
      });

      // Next general request has GENERAL context, not lic-handoff-1
      await screen.findByRole('heading', { name: 'Yêu cầu hỗ trợ' });
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo yêu cầu mới' }));
      const generalDialog = await screen.findByRole('dialog');
      expect(within(generalDialog).queryByText(/lic-handoff-1/)).toBeNull();
      fireEvent.change(within(generalDialog).getByLabelText('Mô tả vấn đề'), { target: { value: 'Hỗ trợ chung' } });
      fireEvent.click(within(generalDialog).getByRole('button', { name: 'Gửi yêu cầu hỗ trợ' }));

      await waitFor(() => expect(postedBodies).toHaveLength(2));
      expect(postedBodies[1]).toMatchObject({
        mode: 'SUPPORT',
        contextType: 'GENERAL',
      });
      expect(postedBodies[1]?.contextId).toBeUndefined();
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });

  it('isolates support drafts per license/general context and preserves clientRequestId on retry', { timeout: 120_000 }, async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const postedBodies: Array<Record<string, unknown>> = [];
    let failFirstPost = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/licenses')) return Response.json(handoffLicenses);
      if (url.endsWith('/conversations') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
        postedBodies.push(parsed);
        if (failFirstPost) {
          failFirstPost = false;
          return Response.json({ message: 'Tạm lỗi' }, { status: 500 });
        }
        return Response.json({
          id: `conv-${postedBodies.length}`,
          title: parsed.title,
          status: 'WAITING_SUPPORT',
          contextType: parsed.contextType,
          contextId: parsed.contextId ?? null,
        });
      }
      if (url.endsWith('/conversations')) return Response.json([]);
      if (url.includes('/messages')) return Response.json([]);
      return original(input, init);
    });

    try {
      render(<App initialEntries={['/buyer/licenses']} />);

      // Open license 1, type draft, then cancel
      const detailButtons = await screen.findAllByRole('button', { name: 'Chi tiết' });
      fireEvent.click(detailButtons[0]!);
      fireEvent.click(await screen.findByRole('button', { name: 'Cần hỗ trợ bản quyền này' }));
      const desc1 = await screen.findByLabelText('Mô tả vấn đề');
      fireEvent.change(desc1, { target: { value: 'Nháp bản quyền A' } });
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));

      // General request must NOT inherit draft A
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo yêu cầu mới' }));
      expect((await screen.findByLabelText('Mô tả vấn đề') as HTMLTextAreaElement).value).toBe('');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));

      // Navigate to license 2 -> must be empty, NOT draft A
      fireEvent.click(screen.getByRole('link', { name: 'Bản quyền' }));
      const detailButtons2 = await screen.findAllByRole('button', { name: 'Chi tiết' });
      fireEvent.click(detailButtons2[1]!);
      fireEvent.click(await screen.findByRole('button', { name: 'Cần hỗ trợ bản quyền này' }));
      const desc2 = (await screen.findByLabelText('Mô tả vấn đề')) as HTMLTextAreaElement;
      expect(desc2.value).toBe('');

      // Submit license 2 (first attempt fails, second succeeds with SAME clientRequestId)
      fireEvent.change(desc2, { target: { value: 'Nội dung bản quyền B' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu hỗ trợ' }));
      expect(await screen.findByText(/Không thể tạo hội thoại/)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu hỗ trợ' }));
      await waitFor(() => expect(postedBodies).toHaveLength(2));
      expect(postedBodies[0]).toMatchObject({
        contextType: 'LICENSE',
        contextId: 'lic-handoff-2',
        initialMessage: 'Nội dung bản quyền B',
      });
      expect(postedBodies[1]?.clientRequestId).toBe(postedBodies[0]?.clientRequestId);

      // Returning to license 1 restores draft A
      fireEvent.click(screen.getByRole('link', { name: 'Bản quyền' }));
      const detailButtons3 = await screen.findAllByRole('button', { name: 'Chi tiết' });
      fireEvent.click(detailButtons3[0]!);
      fireEvent.click(await screen.findByRole('button', { name: 'Cần hỗ trợ bản quyền này' }));
      expect(((await screen.findByLabelText('Mô tả vấn đề')) as HTMLTextAreaElement).value).toBe('Nháp bản quyền A');
    } finally {
      vi.mocked(fetch).mockImplementation(original);
    }
  });
});

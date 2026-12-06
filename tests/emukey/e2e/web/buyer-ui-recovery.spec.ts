import { expect, test } from '@playwright/test';

// Isolated UI regression tests: no requests reach the real API or database.
const activationKey = `0x${'12'.repeat(32)}`;
test('password change sends the authenticated session', async ({ page }) => {
  let authorization: string | undefined;
  await page.route('**/api/v1/auth/password', async (route) => {
    authorization = route.request().headers()['authorization'];
    await route.fulfill({ status: 204 });
  });
  await page.goto('/buyer/profile');
  await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
  await page.getByLabel('Mật khẩu hiện tại', { exact: true }).fill('Current123!');
  await page.getByLabel('Mật khẩu mới', { exact: true }).fill('Changed12345!');
  await page.getByLabel('Xác nhận mật khẩu mới', { exact: true }).fill('Changed12345!');
  await page.locator('button[type="submit"]').filter({ hasText: 'Đổi mật khẩu' }).click();
  await expect.poll(() => authorization).toBe('Bearer ui-test');
});

test('notification overflow stays available in the current workspace', async ({ page }) => {
  await page.route(/\/api\/v1\/notifications(?:\?.*)?$/, (route) => {
    const next = new URL(route.request().url()).searchParams.has('cursor');
    return route.fulfill({ json: {
      items: Array.from({ length: next ? 1 : 8 }, (_, i) => ({ id: `notice-${next ? 8 : i}`, title: `Notice ${next ? 8 : i}`, content: `Content ${i}`, isRead: false })),
      nextCursor: next ? null : 'page-2',
      unreadCount: 9,
    } });
  });
  await page.goto('/buyer');
  await page.getByRole('button', { name: 'Thông báo', exact: true }).click();
  await page.getByText(/Xem (tất cả|thêm) thông báo/).click();
  await expect(page.getByText('Notice 8', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/buyer$/);
});

test('catalog search follows browser history changes', async ({ page }) => {
  await page.goto('/products?q=first');
  await expect(page.getByRole('combobox', { name: 'Tìm sản phẩm' })).toHaveValue('first');
  await page.evaluate(() => {
    window.history.pushState({}, '', '/products?q=second');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('combobox', { name: 'Tìm sản phẩm' })).toHaveValue('second');
});

test('email recovery resolves the target license before accepting the token', async ({ page }) => {
  await page.route('**/api/v1/licenses/action-verification/resolve', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ actionToken: 'resolved-email-token' });
    await route.fulfill({ json: { action: 'KEY_RECOVERY', licenseId: 'license-two', deviceId: null, expiresAt: '2027-01-01' } });
  });
  await page.goto('/buyer/licenses?actionToken=resolved-email-token');
  const dialog = page.getByRole('dialog', { name: 'Khôi phục mã bản quyền' });
  await expect(dialog.getByRole('heading', { name: 'Other product · Business' })).toBeVisible();
  expect(page.url()).not.toContain('resolved-email-token');
  await expect(dialog.getByLabel('Mật khẩu xác nhận khôi phục')).toBeVisible();
  await expect(dialog.getByLabel('Mã xác nhận khôi phục', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Gửi email khôi phục' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Tổng quan' })).toHaveCount(0);
});

test('email action lookup can retry a network failure without turning device revocation into recovery', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/v1/licenses/action-verification/resolve', async (route) => {
    attempts++;
    await route.fulfill(attempts === 1 ? { status: 503, json: {} } : { json: { action: 'REMOTE_REVOKE_DEVICE', licenseId: 'license-two', deviceId: 'device-two', expiresAt: '2027-01-01' } });
  });
  await page.goto('/buyer/licenses?actionToken=device-email-token');
  await expect(page.getByText('Chưa thể kiểm tra liên kết email. Vui lòng thử lại.')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thu hồi thiết bị từ xa' })).toBeVisible();
  await expect(page.getByLabel('Mật khẩu xác nhận thao tác')).toBeVisible();
  await expect(page.getByLabel('Mã xác nhận khôi phục', { exact: true })).toHaveCount(0);
  expect(page.url()).not.toContain('device-email-token');
});

test('order support failure remains visible and can be retried', async ({ page }) => {
  const order = { id: 'support-order', orderNumber: 'EMU-SUPPORT', productNameSnapshot: 'Product', planNameSnapshot: 'Plan', priceVndSnapshot: 100000, orderStatus: 'PAYMENT_ACCEPTED' };
  await page.route('**/api/v1/orders', (route) => route.fulfill({ json: [order] }));
  await page.route('**/api/v1/orders/support-order', (route) => route.fulfill({ json: order }));
  let attempts = 0;
  await page.route('**/api/v1/conversations', async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    attempts++;
    await route.fulfill(attempts === 1 ? { status: 503, json: { message: 'Support temporarily unavailable' } } : { json: { id: 'support-created' } });
  });
  await page.goto('/buyer/orders');
  await page.getByRole('button', { name: 'Xem chi tiết' }).click();
  await expect(page).toHaveURL(/\/buyer\/orders\/support-order$/);
  await page.getByRole('button', { name: 'Cần hỗ trợ về đơn này' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Cần hỗ trợ về đơn này' }).click();
  await expect(page).toHaveURL(/conversation=support-created/);
});
test('order detail page shows purchased plan details and retains explicit terms consent', async ({ page }) => {
  const order = { id: 'plan-detail', orderNumber: 'EMU-DETAIL', productNameSnapshot: 'Classroom Hub', planNameSnapshot: 'Chuyên nghiệp', providerNameSnapshot: 'Emu Software', priceVndSnapshot: 1290000, durationMonthsSnapshot: 12, maxActiveDevicesSnapshot: 5, planVersionSnapshot: 2, entitlementsSnapshot: { desktop: true }, orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE' };
  await page.route('**/api/v1/orders', (route) => route.fulfill({ json: [order] }));
  await page.route('**/api/v1/orders/plan-detail', (route) => route.fulfill({ json: order }));
  await page.route('**/api/v1/orders/plan-detail/service-terms', (route) => route.fulfill({ json: { content: 'Service terms test content' } }));
  await page.goto('/buyer/orders');
  await page.getByRole('button', { name: 'Xem chi tiết' }).click();
  await expect(page).toHaveURL(/\/buyer\/orders\/plan-detail$/);
  const packageInfo = page.getByRole('region', { name: 'Thông tin chi tiết gói' });
  await expect(packageInfo.getByRole('heading', { name: 'Thông tin chi tiết gói' })).toBeVisible();
  await expect(packageInfo.getByText('12 tháng', { exact: true })).toBeVisible();
  await expect(packageInfo.getByText('5 thiết bị', { exact: true })).toBeVisible();
  await expect(packageInfo.getByText('Ứng dụng máy tính', { exact: true })).toBeVisible();
  const termsSection = page.getByRole('region', { name: 'Điều khoản dịch vụ' });
  await expect(termsSection.getByText('Service terms test content')).toBeVisible();
  await expect(termsSection.getByRole('button', { name: 'Đồng ý và tiếp tục thanh toán' })).toBeDisabled();
  await termsSection.getByRole('checkbox').check();
  await expect(termsSection.getByRole('button', { name: 'Đồng ý và tiếp tục thanh toán' })).toBeEnabled();
});
for (const width of [320, 768, 1024, 1440]) {
  test(`orders keep amount aligned and actions reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/v1/orders', (route) => route.fulfill({ json: [
      { id: 'order-terms', orderNumber: 'EMU-F5CE806AF45-LONG-ORDER', productNameSnapshot: 'Classroom Hub Professional', planNameSnapshot: 'Gói doanh nghiệp', priceVndSnapshot: 1290000, orderStatus: 'WAITING_SERVICE_TERMS_ACCEPTANCE' },
      { id: 'order-payment', orderNumber: 'EMU-PAYMENT', productNameSnapshot: 'SecureDesk', planNameSnapshot: 'Business', priceVndSnapshot: 2682000, orderStatus: 'WAITING_PAYMENT' },
    ] }));
    await page.goto('/buyer/orders');
    if (width < 768) {
      const orders = page.getByRole('list', { name: 'Danh sách đơn hàng' });
      await expect(orders.getByRole('listitem')).toHaveCount(2);
      for (const [product, price, actions] of [
        ['Classroom Hub Professional', '1.290.000 ₫', ['Xem chi tiết', 'Hủy đơn']],
        ['SecureDesk', '2.682.000 ₫', ['Thanh toán', 'Chi tiết', 'Hủy đơn']],
      ] as const) {
        const card = orders.getByRole('listitem').filter({ has: page.getByText(product, { exact: true }) });
        const amount = card.locator('.buyer-order-card__amount');
        await expect(amount.getByText('Thành tiền', { exact: true })).toBeVisible();
        const value = amount.getByText(price, { exact: true });
        await expect(value).toBeVisible();
        const amountBox = (await amount.boundingBox())!;
        const valueBox = (await value.boundingBox())!;
        expect(Math.abs(valueBox.x + valueBox.width - amountBox.x - amountBox.width)).toBeLessThanOrEqual(1);
        for (const name of actions) {
          const action = card.getByRole(name === 'Thanh toán' ? 'link' : 'button', { name, exact: true });
          await action.click({ trial: true });
          const actionBox = (await action.boundingBox())!;
          const cardBox = (await card.boundingBox())!;
          expect(actionBox.x).toBeGreaterThanOrEqual(cardBox.x);
          expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      return;
    }
    const table = page.getByRole('table');
    await expect(table.getByRole('button', { name: 'Xem chi tiết' })).toBeVisible();
    expect(await table.getByRole('columnheader', { name: 'Thành tiền' }).evaluate((el) => getComputedStyle(el).textAlign)).toBe('right');
    const cells = await table.locator('tbody tr').first().locator('td').evaluateAll((items) => items.map((el) => ({ x: el.getBoundingClientRect().x, width: el.getBoundingClientRect().width })));
    const heads = await table.locator('th').evaluateAll((items) => items.map((el) => ({ x: el.getBoundingClientRect().x, width: el.getBoundingClientRect().width })));
    for (let i = 0; i < 5; i++) {
      expect(Math.abs(cells[i]!.x - heads[i]!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(cells[i]!.width - heads[i]!.width)).toBeLessThanOrEqual(1);
    }
    for (const [name, rowIndex] of [['Xem chi tiết', 0], ['Hủy đơn', 0], ['Thanh toán', 1]] as const) {
      const row = table.locator('tbody tr').nth(rowIndex);
      const action = row.getByRole(name === 'Thanh toán' ? 'link' : 'button', { name, exact: true });
      await action.scrollIntoViewIfNeeded();
      expect(await action.evaluate((el) => {
        const cell = el.closest('td')!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return box.left >= cell.left && box.right <= cell.right && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
    }
  });
}
test('login email and password controls have matching dimensions', async ({ page }) => {
  await page.route('**/api/v1/**', (route) => route.fulfill({ status: 401, json: {} }));
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/auth');
    const email = page.getByLabel('Email', { exact: true });
    const password = page.getByLabel('Mật khẩu', { exact: true });
    await expect(email).toBeVisible();
    const emailBox = await page.locator('.ant-input-affix-wrapper').filter({ has: email }).boundingBox();
    const passwordBox = await page.locator('.ant-input-affix-wrapper').filter({ has: password }).boundingBox();
    expect(Math.abs(emailBox!.width - passwordBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(emailBox!.height - passwordBox!.height)).toBeLessThanOrEqual(1);
    await expect(page.getByText('Bảo mật phiên đăng nhập và giới hạn thử sai được bật.')).toHaveCount(0);
  }
});
const license = {
  id: 'license-one', originOrderId: 'order-one', productName: 'SecureDesk Pro', status: 'ACTIVE',
  keyVersion: 1, activationKeyTrustStatus: 'TRUSTED', finality: 'CHAIN_CONFIRMED',
  plan: { name: 'Business', version: 1 }, publicLicenseId: 'EMU-TEST',
  maxActiveDevices: 3, activeDeviceCount: 0, expiresAt: '2027-09-08', activationKeyAvailable: true,
};

test.beforeEach(async ({ context }) => {
  await context.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    let body: unknown = [];
    if (path === '/auth/refresh') body = {
      accessToken: 'ui-test',
      user: { id: 'customer', email: 'test@example.com', displayName: 'Test', role: 'CUSTOMER', status: 'ACTIVE' },
    };
    if (path === '/licenses') body = [license, { ...license, id: 'license-two', originOrderId: 'order-two', productName: 'Other product', activationKeyAvailable: false }];
    if (path === '/licenses/license-one') body = license;
    if (path === '/notifications') body = { items: [], nextCursor: null, unreadCount: 0 };
    if (path.endsWith('/activation-key/retrieve')) body = { activationKey, keyVersion: 1, deliveryId: route.request().postDataJSON().deliveryId, retryUntil: '2099-01-01T00:00:00Z' };
    await route.fulfill({ json: body });
  });
});

for (const startFrom of ['email link', 'request tab'] as const) {
  test(`resumes recovery started from the ${startFrom} after its token is consumed`, async ({ page, context }) => {
    let confirmed = false;
    let tokenConsumed = false;
    let resolutions = 0;
    let retrieved = 0;
    await context.route('**/api/v1/licenses', (route) => route.fulfill({ json: [{ ...license, keyVersion: confirmed ? 2 : 1 }] }));
    await context.route('**/api/v1/licenses/license-one', (route) => route.fulfill({ json: { ...license, keyVersion: confirmed ? 2 : 1 } }));
    await context.route('**/api/v1/licenses/action-verification/resolve', (route) => {
      resolutions++;
      expect(route.request().postDataJSON()).toEqual({ actionToken: 'email-token' });
      return route.fulfill({ json: {
        action: 'KEY_RECOVERY',
        licenseId: 'license-one',
        ...(tokenConsumed ? { recoveryCommandId: 'recovery-command' } : {}),
      } });
    });
    await context.route('**/api/v1/licenses/license-one/activation-key/recover', async (route) => {
      expect(route.request().postDataJSON()).toEqual({ actionToken: 'email-token', currentPassword: 'current-password' });
      tokenConsumed = true;
      await route.fulfill({ json: { commandId: 'recovery-command', licenseId: 'license-one', status: 'PENDING' } });
    });
    await context.route('**/api/v1/commands/recovery-command', (route) => route.fulfill({ json: { commandId: 'recovery-command', licenseId: 'license-one', status: confirmed ? 'CONFIRMED' : 'SUBMITTED' } }));
    await context.route('**/api/v1/licenses/license-one/activation-key/retrieve', async (route) => {
      retrieved++;
      await route.fulfill({ json: { activationKey, keyVersion: 2, deliveryId: route.request().postDataJSON().deliveryId, retryUntil: '2099-01-01T00:00:00Z' } });
    });
    if (startFrom === 'request tab') {
      await page.goto('/buyer/licenses?licenseId=license-one&recover=1');
      await expect(page.getByLabel('Mật khẩu xác nhận khôi phục')).toHaveCount(0);
      await page.getByRole('button', { name: 'Gửi email khôi phục', exact: true }).click();
      await expect(page.getByText('Đã gửi email. Mở liên kết hoặc nhập mã bên dưới.')).toBeVisible();
      await page.getByLabel('Mã xác nhận khôi phục', { exact: true }).fill('email-token');
    } else {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/auth?mode=licensing-action&token=email-token');
    }
    await page.getByLabel('Mật khẩu xác nhận khôi phục').fill('current-password');
    await page.getByRole('button', { name: 'Xác nhận khôi phục', exact: true }).click();
    await page.getByRole('button', { name: 'Khôi phục', exact: true }).click();
    await expect(page).toHaveURL(/recoveryCommand=recovery-command/);
    expect(page.url()).not.toContain('email-token');
    await expect(page.getByRole('button', { name: 'Nhận mã khôi phục' })).toHaveCount(0);
    expect(retrieved).toBe(0);
    const trackingPage = startFrom === 'request tab' ? await context.newPage() : page;
    if (trackingPage !== page) {
      await trackingPage.goto('/auth?mode=licensing-action&token=email-token');
      await expect(trackingPage).toHaveURL(/recoveryCommand=recovery-command/);
    }
    const trackingDialog = trackingPage.getByRole('dialog', { name: 'Khôi phục mã bản quyền' });
    const recoveryStatus = trackingDialog.getByRole('region', { name: 'Khôi phục mã bản quyền' });
    const waitingForChain = recoveryStatus.getByText('Đang chờ xác nhận blockchain', { exact: true });
    await expect(waitingForChain).toBeVisible();
    await expect(trackingDialog.getByRole('alert')).toHaveCount(1);
    await expect(trackingDialog.getByRole('button', { name: 'Nhận mã bản quyền một lần' })).toHaveCount(0);
    await trackingPage.reload();
    await expect(waitingForChain).toBeVisible();
    expect(resolutions).toBe(1);
    confirmed = true;
    await expect(recoveryStatus.getByText('Mã mới đã sẵn sàng')).toBeVisible({ timeout: 7000 });
    await trackingPage.getByRole('button', { name: 'Nhận mã khôi phục' }).click();
    const keyDialog = trackingPage.getByRole('dialog', { name: 'Mã bản quyền của bạn' });
    await expect(keyDialog.getByLabel('Mã bản quyền đã cấp')).toHaveValue(activationKey);
    expect(retrieved).toBe(1);
  });
}

for (const width of [320, 390, 1440]) {
  test(`keeps the one-time key scoped to its license without overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/buyer/licenses');
    const list = page.getByRole('region', { name: 'Danh sách bản quyền', exact: true });
    const entries = width <= 768 ? list.getByRole('article') : list.getByRole('row').filter({
      has: page.getByRole('button', { name: 'Chi tiết', exact: true }),
    });
    await expect(entries).toHaveCount(2);
    const sectionBox = (await list.boundingBox())!;
    const layout = width <= 768 ? list.locator('.buyer-license-card-list') : list.getByRole('region', { name: 'Bảng danh sách bản quyền' });
    await expect(layout).toBeVisible();
    const layoutBox = (await layout.boundingBox())!;
    expect(layoutBox.x).toBeGreaterThanOrEqual(sectionBox.x);
    expect(layoutBox.x + layoutBox.width).toBeLessThanOrEqual(sectionBox.x + sectionBox.width);
    await entries.filter({ hasText: 'SecureDesk Pro' }).getByRole('button', { name: 'Chi tiết', exact: true }).click();
    const licenseDialog = page.getByRole('dialog', { name: 'Chi tiết bản quyền' });
    await licenseDialog.getByRole('button', { name: 'Mã bản quyền', exact: true }).click();
    await licenseDialog.getByRole('button', { name: 'Nhận mã bản quyền một lần', exact: true }).click();
    const keyDialog = page.getByRole('dialog', { name: 'Mã bản quyền của bạn' });
    await expect(keyDialog.getByLabel('Mã bản quyền đã cấp')).toHaveValue(activationKey);
    const dialogBox = await keyDialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(width);
    expect(dialogBox!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await keyDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
    await expect(licenseDialog).toBeVisible();
    const detailDialog = licenseDialog;
    await detailDialog.getByRole('button', { name: 'Tổng quan', exact: true }).click();
    await detailDialog.getByRole('button', { name: 'Mã bản quyền', exact: true }).click();
    await detailDialog.getByRole('button', { name: 'Xem mã bản quyền', exact: true }).click();
    const reopenedKeyDialog = page.getByRole('dialog', { name: 'Mã bản quyền của bạn' });
    await expect(reopenedKeyDialog.getByLabel('Mã bản quyền đã cấp')).toHaveValue(activationKey);
    await reopenedKeyDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
    const keyTabs = detailDialog.getByRole('button', { name: 'Mã bản quyền', exact: true });
    await expect(keyTabs).toHaveAttribute('aria-pressed', 'true');
    await detailDialog.getByRole('button', { name: 'Thiết bị', exact: true }).click();
    const deviceDialog = page.getByRole('dialog', { name: 'Quản lý thiết bị' });
    await expect(deviceDialog.getByRole('button', { name: 'Thiết bị', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(deviceDialog.getByText('Đang sử dụng 0/3 thiết bị.')).toBeVisible();
    await deviceDialog.getByRole('button', { name: 'Tổng quan', exact: true }).click();
    await detailDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await entries.filter({ hasText: 'Other product' }).getByRole('button', { name: 'Chi tiết', exact: true }).click();
    const otherLicenseDialog = page.getByRole('dialog', { name: 'Chi tiết bản quyền' });
    await otherLicenseDialog.getByRole('button', { name: 'Mã bản quyền', exact: true }).click();
    await expect(otherLicenseDialog.getByText('Mã bản quyền hiện không sẵn sàng để nhận.')).toBeVisible();
    await expect(otherLicenseDialog.getByLabel('Mã bản quyền đã cấp')).toHaveCount(0);
    await expect(page.locator('code').filter({ hasText: activationKey })).toHaveCount(0);
  });
}

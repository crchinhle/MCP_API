import { Pool } from 'pg';
import { createRequire } from 'node:module';
import { UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ProviderDeliveryRepository } from '../../../../../EmuKey/backend/src/modules/licensing/infrastructure/provider-delivery.repository.js';
import { LicenseSecretCodec } from '../../../../../EmuKey/backend/src/modules/licensing/infrastructure/license-secret-codec.js';
import { ProviderIntegrationRepository } from '../../../../../EmuKey/backend/src/modules/licensing/infrastructure/provider-integration.repository.js';
import { ProviderIntegrationService } from '../../../../../EmuKey/backend/src/modules/licensing/application/provider-integration.service.js';
import { ProviderHandoffService } from '../../../../../EmuKey/backend/src/modules/licensing/application/provider-handoff.service.js';
import { HttpProviderLicenseGateway } from '../../../../../EmuKey/backend/src/modules/licensing/infrastructure/http-provider-license.gateway.js';
import { NotificationRepository } from '../../../../../EmuKey/backend/src/modules/operations/infrastructure/notification.repository.js';
import { CommerceService } from '../../../../../EmuKey/backend/src/modules/commerce-payment/application/commerce.service.js';
import { CommerceController } from '../../../../../EmuKey/backend/src/modules/commerce-payment/presentation/commerce.controller.js';
import { LicenseQueryService } from '../../../../../EmuKey/backend/src/modules/blockchain/application/license-query.service.js';
import { LicenseController } from '../../../../../EmuKey/backend/src/modules/blockchain/presentation/license.controller.js';
import { IdentityService } from '../../../../../EmuKey/backend/src/modules/identity-access/identity.service.js';
import type { AuthPrincipal } from '../../../../../EmuKey/backend/src/modules/identity-access/identity.types.js';

export const fixtureProvider = '00000000-0000-4000-8000-000000000002';
export const fixtureCustomer = '00000000-0000-4000-8000-000000000004';

export function handoffRuntime(pool: Pool, origin: string) {
  const codec = new LicenseSecretCodec('a'.repeat(64));
  const gateway = new HttpProviderLicenseGateway(origin);
  const configs = new ProviderIntegrationRepository(pool);
  const integration = new ProviderIntegrationService(configs, codec, gateway);
  const repo = new ProviderDeliveryRepository(pool);
  const handoff = new ProviderHandoffService(repo, configs, codec, gateway, integration, new NotificationRepository(pool));
  return { codec, gateway, configs, integration, repo, handoff };
}

export async function openBuyerOrderBrowser(webUrl: string, orderPath: string, customer: AuthPrincipal, commerce: CommerceService, licenses: LicenseQueryService) {
  const frontend = createRequire(new URL('../../../../../EmuKey/frontend/package.json', import.meta.url));
  const { chromium, expect } = frontend('@playwright/test') as typeof import('@playwright/test');
  const token = 'provider-activation-browser-fixture';
  const module = await Test.createTestingModule({
    controllers: [CommerceController, LicenseController],
    providers: [
      {provide: CommerceService, useValue: commerce},
      {provide: LicenseQueryService, useValue: licenses},
      {provide: IdentityService, useValue: {authenticate: async (value: string) => {
        if (value !== token) throw new UnauthorizedException();
        return customer;
      }}},
    ],
  }).compile();
  const api = module.createNestApplication({logger:false});
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    api.useGlobalPipes(new ValidationPipe({transform:true,whitelist:true,forbidNonWhitelisted:true}));
    await api.listen(0, '127.0.0.1');
    const apiUrl = await api.getUrl();
    browser = await chromium.launch();
    const page = await browser.newPage({permissions:['clipboard-read','clipboard-write']});
    const verificationRequests: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('/verify')) verificationRequests.push(request.url());
    });
    await page.route('**/api/v1/**', async route => {
      const {pathname, search} = new URL(route.request().url());
      const path = pathname.slice('/api/v1'.length);
      if (path === '/auth/refresh') {
        await route.fulfill({json:{accessToken:token,user:{id:customer.sub,role:customer.role,status:'ACTIVE',displayName:'Demo Buyer',email:'browser@example.test'}}});
      } else if (path.startsWith('/orders') || path.startsWith('/licenses')) {
        const response = await route.fetch({url:`${apiUrl}${path}${search}`});
        await route.fulfill({response});
      } else {
        await route.fulfill({json:{items:[],nextCursor:null,unreadCount:0}});
      }
    });
    await page.goto(new URL(orderPath, webUrl).href);
    const orderPanel = page.getByRole('region',{name:'Bản quyền của đơn hàng',exact:true});
    return {
      async expectWaiting() {
        await expect(orderPanel.getByText('Đã thanh toán – đang bàn giao',{exact:true})).toBeVisible();
        await expect(orderPanel.getByRole('button',{name:'Sao chép mã',exact:true})).toHaveCount(0);
      },
      async copyActivatedKey() {
        await expect(orderPanel.getByText('Đã kích hoạt',{exact:true})).toBeVisible();
        await orderPanel.getByRole('button',{name:'Sao chép mã',exact:true}).click();
        await expect(orderPanel.getByText('Đã sao chép mã',{exact:true})).toBeVisible();
        const key = await page.evaluate(() => navigator.clipboard.readText());
        expect(verificationRequests).toEqual([]);
        return key;
      },
      close: async () => { await browser?.close(); await api.close(); },
    };
  } catch (error) {
    await browser?.close();
    await api.close();
    throw error;
  }
}


// Đăng ký API danh mục, truy vấn công khai và quản lý sản phẩm, gói.
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

import { CatalogController } from './presentation/catalog.controller.js';
import { CatalogRepository } from './infrastructure/catalog.repository.js';
import { CatalogService } from './application/catalog.service.js';
import { CatalogAdminService } from './application/catalog-admin.service.js';
import { CatalogAdminRepository } from './infrastructure/catalog-admin.repository.js';
import { PlanController } from './presentation/plan.controller.js';
import { IdentityModule } from '../identity-access/identity.module.js';
import { ComparePlansQuery } from './application/compare-plans.query.js';

/** Đăng ký API danh mục, truy vấn công khai và quản lý sản phẩm, gói. */
@Module({
  imports: [IdentityModule],
  controllers: [CatalogController, PlanController],
  providers: [
    { provide: CatalogRepository, inject: [Pool], useFactory: (pool: Pool) => new CatalogRepository(pool) },
    { provide: CatalogService, inject: [CatalogRepository], useFactory: (repo: CatalogRepository) => new CatalogService(repo) },
    { provide: ComparePlansQuery, inject: [CatalogRepository], useFactory: (repo: CatalogRepository) => new ComparePlansQuery(repo) },
    { provide: CatalogAdminRepository, inject: [Pool, ConfigService], useFactory: (pool: Pool, config: ConfigService) => new CatalogAdminRepository(pool, !!config.get<string>('EVM_NAMESPACE_CONTRACT_ADDRESS') && config.get<number>('EVM_NAMESPACE_DEPLOYMENT_BLOCK') !== undefined) },
    { provide: CatalogAdminService, inject: [CatalogAdminRepository], useFactory: (repo: CatalogAdminRepository) => new CatalogAdminService(repo) },
  ],
})
export class CatalogModule {}

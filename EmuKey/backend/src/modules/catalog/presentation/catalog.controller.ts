// Cung cấp các endpoint quản lý sản phẩm trong danh mục.
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CatalogService } from '../application/catalog.service.js';
import { CatalogAdminService } from '../application/catalog-admin.service.js';
import { CurrentUser, Roles } from '../../identity-access/security.decorators.js';
import { AuthGuard, RolesGuard } from '../../identity-access/security.guards.js';
import type { AuthPrincipal } from '../../identity-access/identity.types.js';
import {
  AdminProductDto,
  CatalogDeleteResultDto,
  CreateProductDto,
  PublicCatalogProductDto,
  UpdateProductDto,
} from './catalog.dto.js';

/** Cung cấp các endpoint quản lý sản phẩm trong danh mục. */
@ApiTags('catalog')
@Controller('products')
export class CatalogController {
  constructor(
    private readonly service: CatalogService,
    private readonly adminService: CatalogAdminService,
  ) {}
  /** Liệt kê sản phẩm trong phạm vi quản trị của người gọi. */
  @Get('admin')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List provider catalog products' })
  @ApiOkResponse({ type: AdminProductDto, isArray: true })
  listAdmin(@CurrentUser() actor: AuthPrincipal) { return this.adminService.listProducts(actor); }

  /** Trả chi tiết sản phẩm trong phạm vi quản trị của người gọi. */
  @Get('admin/:id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a provider catalog product' })
  @ApiOkResponse({ type: AdminProductDto })
  @ApiNotFoundResponse()
  findAdmin(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) { return this.adminService.findProduct(actor, id); }

  /** Liệt kê sản phẩm công khai cùng dữ liệu hiển thị. */
  @Get() @ApiOperation({ summary: 'List published products and plans' }) @ApiOkResponse({ type: PublicCatalogProductDto, isArray: true }) list() { return this.service.list(); }
  /** Tìm sản phẩm công khai theo ID và dựng dữ liệu hiển thị. */
  @Get('by-id/:id') @ApiOperation({ summary: 'Get a published product by its globally unique ID' }) @ApiOkResponse({ type: PublicCatalogProductDto }) findById(@Param('id', ParseUUIDPipe) id: string) { return this.service.findById(id); }
  /** Trả chi tiết sản phẩm đã công bố theo slug. */
  @Get(':slug') @ApiOperation({ summary: 'Get a published product by slug' }) @ApiOkResponse({ type: PublicCatalogProductDto }) find(@Param('slug') slug: string) { return this.service.find(slug); }

  /** Tạo sản phẩm theo dữ liệu gửi lên và quyền quản trị danh mục. */
  @Post()
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a provider catalog product' })
  @ApiCreatedResponse({ description: 'Product created.', type: AdminProductDto })
  @ApiForbiddenResponse()
  create(@CurrentUser() actor: AuthPrincipal, @Body() dto: CreateProductDto) {
    return this.adminService.createProduct(actor, dto);
  }

  /** Cập nhật sản phẩm thuộc phạm vi quản trị của người gọi. */
  @Put(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a provider catalog product' })
  @ApiOkResponse({ type: AdminProductDto })
  @ApiNotFoundResponse()
  update(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductDto) {
    return this.adminService.updateProduct(actor, id, dto);
  }

  /** Yêu cầu xóa sản phẩm theo quyền quản trị. */
  @Delete(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete an unused draft catalog product' })
  @ApiOkResponse({ type: CatalogDeleteResultDto })
  @ApiConflictResponse({ description: 'Only unused draft products can be deleted.' })
  delete(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.deleteProduct(actor, id);
  }

  /** Đưa sản phẩm lên danh mục công khai. */
  @Post(':id/publish')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Publish a provider catalog product' })
  @ApiCreatedResponse({ type: AdminProductDto })
  @ApiConflictResponse({ description: 'The catalog state transition is not allowed.' })
  publish(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.publishProduct(actor, id);
  }

  /** Đưa sản phẩm vào trạng thái lưu trữ. */
  @Post(':id/archive')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('PROVIDER_ADMIN')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Archive a provider catalog product' })
  @ApiCreatedResponse({ type: AdminProductDto })
  archive(@CurrentUser() actor: AuthPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.adminService.archiveProduct(actor, id);
  }
}

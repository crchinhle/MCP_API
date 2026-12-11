// Tạo dữ liệu danh mục công khai từ sản phẩm và các gói đã công bố.
import { BadRequestException, ConflictException, NotFoundException, Injectable } from '@nestjs/common';
import { CatalogRepository } from '../infrastructure/catalog.repository.js';

/** Kiểm tra URL ảnh theo quy tắc của danh mục. */
export function validateImageUrl(imageUrl: string | null): void {
  if (imageUrl === null) return;
  const invalid = () => new BadRequestException({
    code: 'INVALID_PRODUCT_IMAGE_URL',
    message: 'Product images must use an internal path or a valid HTTPS URL (HTTP is allowed locally).',
  });
  if (!imageUrl || /[\s\\]/.test(imageUrl)) throw invalid();
  for (const character of imageUrl) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) throw invalid();
  }
  // A network-path reference (//host) is not an internal path.
  if (imageUrl.startsWith('/') && !imageUrl.startsWith('//')) return;
  if (!/^https?:\/\/[^/]/i.test(imageUrl)) throw invalid();
  let url: URL;
  try {
    url = new URL(imageUrl);
  } catch {
    throw invalid();
  }
  const local = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  if (!url.hostname || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) throw invalid();
}

/** Tạo dữ liệu danh mục công khai từ sản phẩm và các gói đã công bố. */
@Injectable()
export class CatalogService {
  constructor(private readonly repository: CatalogRepository) {}
  private map(first: Record<string, unknown> | undefined, plans: Record<string, unknown>[]) {
    if (!first) throw new NotFoundException('Product not found');
    const imageUrl = typeof first.image_url === 'string' ? first.image_url : null;
    validateImageUrl(imageUrl);
    return { id: String(first.id), providerId: String(first.provider_user_id), providerDisplayName: typeof first.provider_display_name === 'string' ? first.provider_display_name : '', code: String(first.code), slug: String(first.code), name: String(first.name), summary: typeof first.description === 'string' ? first.description : '', imageUrl, publishedAt: first.published_at, plans: plans.filter((r) => r.plan_id).map((r) => ({ id: String(r.plan_id), code: String(r.plan_code), name: String(r.plan_name), billingCycle: r.billing_cycle, durationMonths: Number(r.duration_months), priceVnd: Number(r.price_vnd), maxActiveDevices: Number(r.max_active_devices), entitlements: r.entitlements })) };
  }
  /** Ghép sản phẩm đã công bố với các gói tương ứng. */
  async list() {
    const rows = await this.repository.listPublished();
    return rows.map((row) => this.map(row, row.plans));
  }
  /** Dựng chi tiết sản phẩm công khai theo slug. */
  async find(slug: string) {
    const rows = await this.repository.findPublished(slug);
    if (new Set(rows.map((row) => row.id)).size > 1) {
      throw new ConflictException({ code: 'AMBIGUOUS_PRODUCT_CODE', message: 'Choose a product from the catalog using its product ID.' });
    }
    return this.map(rows[0], rows);
  }
  /** Tìm sản phẩm công khai theo ID và dựng dữ liệu hiển thị. */
  async findById(id: string) {
    const rows = await this.repository.findPublishedById(id);
    return this.map(rows[0], rows);
  }
}

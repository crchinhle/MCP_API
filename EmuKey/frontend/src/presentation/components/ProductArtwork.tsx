/**
 * Tầng presentation: hiển thị ảnh minh họa sản phẩm và tự động fallback sang thẻ monogram chữ cái khi không có ảnh hoặc ảnh lỗi.
 */
import type { ProductTone } from '../../domain/product';
import { useState } from 'react';

type ProductArtworkTier = 'starter' | 'professional' | 'business';

interface ProductArtworkProps {
  readonly imageUrl?: string | null;
  readonly tone: ProductTone;
  readonly productName: string;
  readonly large?: boolean;
  readonly tierLabel?: string;
  /**
   * Display mode:
   * - `'auto'` (default): renders uploaded `imageUrl` when available, falling back to monogram.
   * - `'monogram'`: always renders the typographic monogram card.
   */
  readonly variant?: 'monogram' | 'auto';
}

/** Suy ra cấp độ hiển thị (starter/professional/business) và nhãn tier từ tên sản phẩm, tone hoặc nhãn tường minh. */
function resolveProductTier(
  productName: string,
  tone: ProductTone,
  explicitLabel?: string,
): { readonly tier: ProductArtworkTier; readonly label: string | null } {
  const source = `${explicitLabel ?? ''} ${productName}`.toLowerCase();
  if (/\b(business|enterprise)\b/.test(source)) {
    return { tier: 'business', label: explicitLabel ?? 'Business' };
  }
  if (/\b(professional|pro)\b/.test(source)) {
    return { tier: 'professional', label: explicitLabel ?? 'Professional' };
  }
  if (/\b(starter|basic)\b|khởi đầu/.test(source)) {
    return { tier: 'starter', label: explicitLabel ?? 'Starter' };
  }
  if (tone === 'module') return { tier: 'business', label: explicitLabel ?? null };
  if (tone === 'brand') return { tier: 'professional', label: explicitLabel ?? null };
  return { tier: 'starter', label: explicitLabel ?? null };
}

/** Tạo monogram 2 ký tự đại diện từ tên sản phẩm (bỏ qua các từ chỉ bậc gói như Starter/Pro/Business), fallback `'EK'`. */
function computeProductMonogram(productName: string): string {
  const words = productName
    .trim()
    .split(/\s+/)
    .filter((word) => !/^(starter|professional|pro|business|enterprise|basic)$/i.test(word));
  if (words.length >= 2) {
    return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase() || 'EK';
  }
  const single = words[0] ?? productName.trim();
  const camelParts = single.match(/[A-Z][a-z0-9]*/g);
  if (camelParts && camelParts.length >= 2) {
    return `${camelParts[0].charAt(0)}${camelParts[1]?.charAt(0) ?? ''}`.toUpperCase();
  }
  const compact = single.replace(/\s+/g, '');
  const letters = Array.from(compact).slice(0, 2).join('').toUpperCase();
  return letters || 'EK';
}

/** Hiển thị ảnh sản phẩm (`variant="auto"`) hoặc thẻ monogram kèm nhãn phân khúc sản phẩm. */
export function ProductArtwork({
  imageUrl,
  tone,
  productName,
  large = false,
  tierLabel,
  variant = 'auto',
}: ProductArtworkProps) {
  // Lưu đúng URL ảnh bị lỗi thay vì cờ boolean để tự thử tải lại nếu prop imageUrl thay đổi sang ảnh khác.
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const { tier, label } = resolveProductTier(productName, tone, tierLabel);
  const monogram = computeProductMonogram(productName);
  const className = [
    'product-artwork',
    'product-artwork--' + tone,
    'product-artwork--tier-' + tier,
    large ? 'product-artwork--large' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (variant !== 'monogram' && imageUrl && failedImage !== imageUrl) {
    return (
      <img
        alt={'Minh họa ' + productName}
        className={className}
        loading="lazy"
        onError={() => setFailedImage(imageUrl)}
        src={imageUrl}
      />
    );
  }

  return (
    <div aria-label={'Minh họa ' + productName} className={className} role="img">
      <span aria-hidden="true" className="product-artwork-monogram heading-display">
        {monogram}
      </span>
      {label ? (
        <span aria-hidden="true" className="product-artwork-tier">
          {label}
        </span>
      ) : null}
    </div>
  );
}

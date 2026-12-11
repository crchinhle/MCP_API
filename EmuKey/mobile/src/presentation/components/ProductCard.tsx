// Domain component thẻ sản phẩm dùng cho danh mục và khối nổi bật trong tầng presentation.
import { memo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import type { MobileProduct } from '../../infrastructure/api/client';
import { formatVnd, getInitials } from '../formatters';
import { colors, radius, sizes, spacing } from '../theme/tokens';
import { AppButton } from './ui/AppButton';
import { AppText } from './ui/AppText';
import { SurfaceCard } from './ui/SurfaceCard';

export interface ProductCardProps {
  readonly product: MobileProduct;
  readonly onOpen: (productId: string) => void;
  readonly compact?: boolean;
  readonly variant?: 'list' | 'featured';
}

/**
 * Hiển thị thẻ sản phẩm theo hai biến thể (`list` và `featured`), tự tính giá khởi điểm thấp nhất
 * từ các gói hiện có và fallback về chữ cái đầu tên sản phẩm nếu thiếu ảnh hoặc tải ảnh lỗi.
 */
export const ProductCard = memo(function ProductCard({ product, onOpen, compact = false, variant = 'list' }: ProductCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const minPrice = product.plans.length
    ? Math.min(...product.plans.map((plan) => plan.priceVnd))
    : null;
  // Chồng Image phủ lên khung chữ cái viết tắt để giữ fallback mượt khi ảnh đang tải hoặc lỗi mạng.
  const showImage = Boolean(product.imageUrl && !imageFailed);

  if (variant === 'featured') {
    return (
      <SurfaceCard style={styles.featuredCard}>
        <View style={styles.featuredArtwork}>
          <AppText tone="primaryText" variant="pageTitle">{getInitials(product.name)}</AppText>
          {showImage ? (
            <Image
              accessibilityIgnoresInvertColors
              onError={() => setImageFailed(true)}
              resizeMode="cover"
              source={{ uri: product.imageUrl! }}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
        </View>
        <View style={styles.featuredBody}>
          <AppText tone="muted" variant="tabLabel">
            {product.plans.length > 0 ? `${product.plans.length} gói bản quyền` : 'Đang cập nhật'}
          </AppText>
          <AppText accessibilityRole="header" variant="cardTitle">{product.name}</AppText>
          {product.providerDisplayName ? (
            <AppText tone="muted" variant="secondary">{product.providerDisplayName}</AppText>
          ) : null}
          <AppText numberOfLines={3} tone="secondary" variant="secondary">{product.summary}</AppText>
          <AppText tone={minPrice !== null ? 'primary' : 'muted'} variant="priceCard">
            {minPrice !== null ? `Từ ${formatVnd(minPrice)}` : 'Chưa có gói'}
          </AppText>
          <AppButton
            accessibilityLabel={`Xem gói & chi tiết: ${product.name}`}
            fullWidth
            label="Xem gói & chi tiết"
            onPress={() => onOpen(product.id)}
          />
        </View>
      </SurfaceCard>
    );
  }

  return (
    <SurfaceCard
      accessibilityHint="Mở chi tiết sản phẩm"
      accessibilityLabel={`${product.name}. ${minPrice !== null ? `Từ ${formatVnd(minPrice)}` : 'Chưa có gói'}`}
      onPress={() => onOpen(product.id)}
      style={compact ? styles.compactCard : undefined}
    >
      <View style={styles.topRow}>
        <View style={styles.artworkFallback}>
          <AppText tone="primaryText" variant="cardTitle">
            {getInitials(product.name)}
          </AppText>
          {showImage ? (
            <Image
              accessibilityIgnoresInvertColors
              onError={() => setImageFailed(true)}
              resizeMode="cover"
              source={{ uri: product.imageUrl! }}
              style={styles.artworkOverlay}
            />
          ) : null}
        </View>
        <View style={styles.info}>
          <AppText tone="muted" variant="tabLabel">
            {product.plans.length > 0 ? `${product.plans.length} gói bản quyền` : 'Đang cập nhật'}
          </AppText>
          <AppText numberOfLines={2} variant="cardTitle">
            {product.name}
          </AppText>
          {product.providerDisplayName ? (
            <AppText numberOfLines={1} tone="muted" variant="secondary">
              {product.providerDisplayName}
            </AppText>
          ) : null}
        </View>
      </View>

      <AppText numberOfLines={2} tone="secondary" variant="secondary">
        {product.summary}
      </AppText>

      <View style={styles.bottomRow}>
        <AppText tone={minPrice !== null ? 'primary' : 'muted'} variant="priceCard">
          {minPrice !== null ? `Từ ${formatVnd(minPrice)}` : 'Chưa có gói'}
        </AppText>
        <AppButton
          label="Xem chi tiết"
          onPress={() => onOpen(product.id)}
          variant="secondary"
        />
      </View>
    </SurfaceCard>
  );
});

const styles = StyleSheet.create({
  featuredCard: {
    gap: 0,
    overflow: 'hidden',
    padding: 0,
  },
  featuredArtwork: {
    alignItems: 'center',
    backgroundColor: colors.primarySurface,
    borderBottomColor: colors.primaryBorder,
    borderBottomWidth: sizes.borderWidth,
    height: 180,
    justifyContent: 'center',
    width: '100%',
  },
  featuredBody: {
    gap: spacing.sm,
    padding: spacing.md,
  },
  compactCard: {
    flex: 1,
  },
  topRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
  },
  artworkOverlay: {
    borderRadius: radius.control,
    height: 54,
    left: 0,
    position: 'absolute',
    top: 0,
    width: 54,
  },
  artworkFallback: {
    alignItems: 'center',
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    height: 56,
    justifyContent: 'center',
    overflow: 'hidden',
    width: 56,
  },
  info: {
    flex: 1,
    gap: spacing.xxs,
  },
  bottomRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    justifyContent: 'space-between',
    marginTop: spacing.xxs,
  },
});

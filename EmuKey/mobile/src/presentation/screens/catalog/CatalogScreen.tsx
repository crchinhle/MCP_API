/**
 * Màn hình danh mục sản phẩm trong tầng presentation: hiển thị danh sách sản phẩm theo lưới
 * đáp ứng kích thước màn hình, hỗ trợ tìm kiếm, sắp xếp theo giá và mở so sánh gói.
 */
import { useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import {
  useCatalogProducts,
  type CatalogSort,
} from '../../../application/catalog/useCatalog';
import type { MobileProduct } from '../../../infrastructure/api/client';
import { ProductCard } from '../../components/ProductCard';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppIcon } from '../../components/ui/AppIcon';
import { AppText } from '../../components/ui/AppText';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { colors, radius, sizes, spacing, typography } from '../../theme/tokens';

export interface CatalogScreenProps {
  readonly initialQuery?: string;
  readonly onBack?: () => void;
  readonly onNotifications?: () => void;
  readonly showBell?: boolean;
  readonly onOpenProduct: (productId: string) => void;
  readonly onOpenCompare: (ids: string[]) => void;
}

/**
 * Render danh mục sản phẩm với thanh tìm kiếm, bộ lọc sắp xếp và pull-to-refresh,
 * đồng thời điều hướng sang chi tiết sản phẩm hoặc màn hình so sánh gói.
 */
export function CatalogScreen({
  initialQuery = '',
  onBack,
  onNotifications,
  showBell = false,
  onOpenProduct,
  onOpenCompare,
}: CatalogScreenProps) {
  const { width } = useWindowDimensions();
  const numColumns = width >= 600 ? 2 : 1;
  const { products, loading, refreshing, error, reload, refresh } = useCatalogProducts();
  const [query, setQuery] = useState(initialQuery);
  const [sort, setSort] = useState<CatalogSort>('default');
  const [compareIds, setCompareIds] = useState<string[]>([]);

  const visibleProducts = useMemo(() => {
    // Lọc theo locale vi-VN trên tên sản phẩm, mô tả ngắn và tên gói để khớp tiếng Việt chính xác.
    const needle = query.trim().toLocaleLowerCase('vi-VN');
    const filtered = needle
      ? products.filter(
          (product) =>
            product.name.toLocaleLowerCase('vi-VN').includes(needle) ||
            product.summary.toLocaleLowerCase('vi-VN').includes(needle) ||
            product.plans.some((plan) => plan.name.toLocaleLowerCase('vi-VN').includes(needle)),
        )
      : products;

    if (sort === 'price-asc') {
      // Sắp xếp theo giá gói thấp nhất của từng sản phẩm; sản phẩm chưa có gói đẩy xuống cuối danh sách.
      return [...filtered].sort((left, right) => {
        const leftMin = left.plans.length
          ? Math.min(...left.plans.map((p) => p.priceVnd))
          : Number.MAX_SAFE_INTEGER;
        const rightMin = right.plans.length
          ? Math.min(...right.plans.map((p) => p.priceVnd))
          : Number.MAX_SAFE_INTEGER;
        return leftMin - rightMin;
      });
    }
    return filtered;
  }, [products, query, sort]);

  const renderProductItem = useCallback(
    ({ item }: { item: MobileProduct }) => (
      <ProductCard
        compact={numColumns > 1}
        onOpen={onOpenProduct}
        product={item}
      />
    ),
    [numColumns, onOpenProduct],
  );

  return (
    <Screen
      footer={
        compareIds.length > 0 ? (
          <View style={styles.compareTray}>
            <AppText variant="secondarySemibold">
              Đã chọn {compareIds.length}/4 gói để so sánh
            </AppText>
            <View style={styles.trayActions}>
              <AppButton
                label="Bỏ chọn"
                onPress={() => setCompareIds([])}
                variant="tertiary"
              />
              <AppButton
                disabled={compareIds.length < 2}
                label={`So sánh (${compareIds.length})`}
                onPress={() => onOpenCompare(compareIds)}
                variant="primary"
              />
            </View>
          </View>
        ) : undefined
      }
      header={
        <AppHeader
          onBack={onBack}
          onNotifications={onNotifications}
          showBell={showBell}
          title="Sản phẩm"
        />
      }
      padded={false}
      scroll="none"
    >
      <View style={styles.toolbar}>
        <View style={styles.searchWrap}>
          <AppIcon name="search" size={sizes.iconMd} tone="muted" />
          <TextInput
            accessibilityLabel="Tìm sản phẩm hoặc gói"
            onChangeText={setQuery}
            placeholder="Tìm sản phẩm hoặc gói..."
            placeholderTextColor={colors.muted}
            style={styles.searchInput}
            value={query}
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityLabel="Xóa từ khóa tìm kiếm"
              accessibilityRole="button"
              android_ripple={{ color: colors.subtle }}
              onPress={() => setQuery('')}
              style={({ pressed }) => [styles.clearBtn, pressed ? styles.pressed : null]}
            >
              <AppIcon name="close" size={sizes.iconSm} tone="muted" />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.metaRow}>
          <AppText tone="secondary" variant="secondary">
            {loading ? 'Đang tải...' : `${visibleProducts.length} sản phẩm`}
          </AppText>
          <View style={styles.sortRow}>
            <Pressable
              accessibilityLabel="Mặc định"
              accessibilityRole="radio"
              accessibilityState={{ selected: sort === 'default' }}
              android_ripple={{ color: colors.subtle }}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              onPress={() => setSort('default')}
              style={({ pressed }) => [
                styles.sortChip,
                sort === 'default' ? styles.sortChipActive : null,
                pressed && sort !== 'default' ? styles.pressed : null,
              ]}
            >
              <AppText
                tone={sort === 'default' ? 'primaryText' : 'secondary'}
                variant="secondarySemibold"
              >
                Mặc định
              </AppText>
            </Pressable>
            <Pressable
              accessibilityLabel="Giá tăng dần"
              accessibilityRole="radio"
              accessibilityState={{ selected: sort === 'price-asc' }}
              android_ripple={{ color: colors.subtle }}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              onPress={() => setSort('price-asc')}
              style={({ pressed }) => [
                styles.sortChip,
                sort === 'price-asc' ? styles.sortChipActive : null,
                pressed && sort !== 'price-asc' ? styles.pressed : null,
              ]}
            >
              <AppText
                tone={sort === 'price-asc' ? 'primaryText' : 'secondary'}
                variant="secondarySemibold"
              >
                Giá tăng dần
              </AppText>
            </Pressable>
            <AppButton
              label="So sánh gói"
              onPress={() => onOpenCompare(compareIds)}
              variant="tertiary"
            />
          </View>
        </View>
      </View>

      {loading && products.length === 0 ? (
        <FeedbackState mode="loading" title="Đang tải danh mục sản phẩm..." />
      ) : error && products.length === 0 ? (
        <FeedbackState
          actionLabel="Thử lại"
          description="Vui lòng kiểm tra kết nối và tải lại danh mục."
          mode="error"
          onAction={() => void reload()}
          title={error}
        />
      ) : (
        <FlatList
          key={numColumns}
          columnWrapperStyle={numColumns > 1 ? styles.columnWrap : undefined}
          contentContainerStyle={styles.listContent}
          data={visibleProducts}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <FeedbackState
              actionLabel={query.trim() ? 'Xóa bộ lọc' : undefined}
              description={
                query.trim()
                  ? 'Không tìm thấy sản phẩm hoặc gói phù hợp.'
                  : 'Hiện chưa có sản phẩm nào được công bố.'
              }
              mode="empty"
              onAction={query.trim() ? () => setQuery('') : undefined}
              title={
                query.trim()
                  ? 'Không tìm thấy sản phẩm'
                  : 'Chưa có sản phẩm'
              }
            />
          }
          numColumns={numColumns}
          refreshControl={
            <RefreshControl
              colors={[colors.primary]}
              onRefresh={() => void refresh()}
              refreshing={refreshing}
              tintColor={colors.primary}
            />
          }
          renderItem={renderProductItem}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    backgroundColor: colors.surface,
    borderBottomColor: colors.border,
    borderBottomWidth: sizes.borderWidth,
    gap: spacing.xs,
    padding: spacing.md,
  },
  searchWrap: {
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderColor: colors.control,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    flexDirection: 'row',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  searchInput: {
    ...typography.body,
    color: colors.text,
    flex: 1,
    minHeight: sizes.minHitTarget,
  },
  clearBtn: {
    alignItems: 'center',
    borderRadius: radius.pill,
    justifyContent: 'center',
    minHeight: sizes.minHitTarget,
    minWidth: sizes.minHitTarget,
    overflow: 'hidden',
  },
  metaRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  sortRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  sortChip: {
    alignItems: 'center',
    borderColor: colors.control,
    borderRadius: radius.pill,
    borderWidth: sizes.borderWidth,
    justifyContent: 'center',
    minHeight: 36,
    overflow: 'hidden',
    paddingHorizontal: spacing.sm,
  },
  sortChipActive: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
  },
  pressed: {
    backgroundColor: colors.subtle,
  },
  listContent: {
    flexGrow: 1,
    gap: spacing.sm,
    padding: spacing.md,
  },
  columnWrap: {
    gap: spacing.sm,
  },
  compareTray: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: sizes.borderWidth,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  trayActions: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
});

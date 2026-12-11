/**
 * Màn hình chi tiết sản phẩm trong tầng presentation: trình bày thông tin sản phẩm,
 * mã khuyến mãi, danh sách gói bản quyền, quyền lợi đi kèm và tài liệu hướng dẫn liên quan.
 */
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { useCatalogProduct } from '../../../application/catalog/useCatalog';
import { usePublicKnowledgeList } from '../../../application/knowledge/useKnowledge';
import { formatEntitlementsList } from '../../../application/orders/orderPresentation';
import {
  getProductPromotions,
  type MobileProductPromotion,
} from '../../../infrastructure/api/client';
import { PlanOptionCard } from '../../components/PlanOptionCard';
import { AppHeader } from '../../components/layout/AppHeader';
import { BottomActionBar } from '../../components/layout/BottomActionBar';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { formatDateVi, formatVnd, getInitials } from '../../formatters';
import { colors, radius, sizes, spacing } from '../../theme/tokens';

/** Định dạng mức giảm giá của khuyến mãi theo phần trăm (kèm trần tối đa) hoặc số tiền cố định. */
function formatPromotionDiscount(promo: MobileProductPromotion): string {
  if (promo.discountType === 'PERCENT') {
    return promo.maxDiscountVnd
      ? `Giảm ${promo.discountValue}% (tối đa ${formatVnd(promo.maxDiscountVnd)})`
      : `Giảm ${promo.discountValue}%`;
  }
  return `Giảm ${formatVnd(promo.discountValue)}`;
}

/** Tổng hợp danh sách điều kiện áp dụng khuyến mãi (đơn tối thiểu, loại đơn, ngày hết hạn). */
function formatPromotionConditions(promo: MobileProductPromotion): string[] {
  const conditions: string[] = [];
  if (promo.minOrderVnd > 0) {
    conditions.push(`Đơn tối thiểu ${formatVnd(promo.minOrderVnd)}`);
  }
  if (promo.appliesTo === 'NEW_PURCHASE') {
    conditions.push('Áp dụng cho đơn mua mới');
  } else if (promo.appliesTo === 'RENEWAL') {
    conditions.push('Áp dụng cho đơn gia hạn');
  }
  if (promo.endsAt) {
    conditions.push(`Hết hạn: ${formatDateVi(promo.endsAt)}`);
  }
  return conditions;
}

export interface ProductDetailScreenProps {
  readonly productId: string;
  readonly bottomInset?: boolean;
  readonly onBack: () => void;
  readonly onOpenCompare: (ids: string[]) => void;
  readonly onBuyNow: (productId: string, planId: string) => void;
  readonly onAddToCart: (productId: string, planId: string) => void;
  readonly onOpenHelpDocument: (documentId: string) => void;
}

/**
 * Tải chi tiết sản phẩm, ưu đãi và tài liệu trợ giúp liên quan; quản lý việc chọn gói,
 * sao chép mã khuyến mãi và điều hướng mua ngay, thêm vào giỏ hoặc so sánh gói.
 */
export function ProductDetailScreen({
  productId,
  bottomInset = true,
  onBack,
  onOpenCompare,
  onBuyNow,
  onAddToCart,
  onOpenHelpDocument,
}: ProductDetailScreenProps) {
  const { product, loading, error, reload } = useCatalogProduct(productId);
  const helpDocs = usePublicKnowledgeList({ productId, limit: 3 });
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [imageFailed, setImageFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [promotions, setPromotions] = useState<MobileProductPromotion[]>([]);
  const [copiedPromoCode, setCopiedPromoCode] = useState<string | null>(null);
  const promoGenRef = useRef(0);

  const loadPromotions = useCallback(async () => {
    // Dùng bộ đếm thế hệ để bỏ qua phản hồi cũ nếu đổi sản phẩm hoặc màn hình đã unmount.
    const gen = ++promoGenRef.current;
    if (typeof getProductPromotions !== 'function') {
      setPromotions([]);
      return;
    }
    try {
      const list = await getProductPromotions(productId);
      if (gen !== promoGenRef.current) return;
      setPromotions(Array.isArray(list) ? list : []);
    } catch {
      if (gen !== promoGenRef.current) return;
      setPromotions([]);
    }
  }, [productId]);

  useEffect(() => {
    void loadPromotions();
    return () => {
      promoGenRef.current += 1;
    };
  }, [loadPromotions]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([reload(), loadPromotions()]);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!product) return;
    // Tự động chọn sẵn khi sản phẩm chỉ có duy nhất một gói để giảm thao tác cho người dùng.
    if (product.plans.length === 1 && !selectedPlanId && product.plans[0]) {
      setSelectedPlanId(product.plans[0].id);
    }
  }, [product, selectedPlanId]);

  const selectedPlan = product?.plans.find((p) => p.id === selectedPlanId) ?? null;
  // Phát hiện trường hợp gói đang chọn bị gỡ bỏ sau khi người dùng kéo làm mới dữ liệu.
  const planMissingAfterRefresh = Boolean(
    selectedPlanId && product && !product.plans.some((p) => p.id === selectedPlanId),
  );

  const toggleCompare = (planId: string) => {
    setCompareIds((current) =>
      current.includes(planId)
        ? current.filter((id) => id !== planId)
        : current.length < 4
          ? [...current, planId]
          : current,
    );
  };

  if (loading && !product) {
    return (
      <Screen header={<AppHeader onBack={onBack} title="Chi tiết sản phẩm" />}>
        <FeedbackState mode="loading" title="Đang tải thông tin sản phẩm..." />
      </Screen>
    );
  }

  if (error && !product) {
    return (
      <Screen header={<AppHeader onBack={onBack} title="Chi tiết sản phẩm" />}>
        <FeedbackState
          actionLabel="Thử lại"
          mode="error"
          onAction={() => void reload()}
          title={error}
        />
      </Screen>
    );
  }

  if (!product) {
    return (
      <Screen header={<AppHeader onBack={onBack} title="Không tìm thấy" />}>
        <FeedbackState
          actionLabel="Về danh mục"
          description="Sản phẩm có thể đã ngừng công bố hoặc không tồn tại."
          mode="empty"
          onAction={onBack}
          title="Sản phẩm không còn khả dụng"
        />
      </Screen>
    );
  }

  const entitlements = formatEntitlementsList(selectedPlan?.entitlements).filter(
    (item) => item.included,
  );
  const hasPlans = product.plans.length > 0;
  const canPurchase = Boolean(selectedPlan && hasPlans);

  return (
    <Screen
      footer={
        hasPlans ? (
          <BottomActionBar
            includeBottomInset={bottomInset}
            primary={
              <AppButton
                disabled={!canPurchase}
                label="Mua ngay"
                onPress={() => {
                  if (selectedPlan) onBuyNow(product.id, selectedPlan.id);
                }}
                size="large"
                style={styles.barButton}
              />
            }
            secondary={
              <AppButton
                disabled={!canPurchase}
                label="Thêm vào giỏ"
                onPress={() => {
                  if (selectedPlan) onAddToCart(product.id, selectedPlan.id);
                }}
                size="large"
                style={styles.barButton}
                variant="secondary"
              />
            }
            summaryLabel={selectedPlan ? selectedPlan.name : 'Chọn gói để tiếp tục'}
            summaryValue={selectedPlan ? formatVnd(selectedPlan.priceVnd) : undefined}
          />
        ) : undefined
      }
      header={<AppHeader onBack={onBack} title="Chi tiết sản phẩm" />}
      onRefresh={() => void handleRefresh()}
      refreshing={refreshing}
    >
      <SurfaceCard>
        <View style={styles.heroRow}>
          {product.imageUrl && !imageFailed ? (
            <Image
              accessibilityIgnoresInvertColors
              onError={() => setImageFailed(true)}
              resizeMode="cover"
              source={{ uri: product.imageUrl }}
              style={styles.artwork}
            />
          ) : (
            <View style={styles.artworkFallback}>
              <AppText tone="primaryText" variant="pageTitle">
                {getInitials(product.name)}
              </AppText>
            </View>
          )}
          <View style={styles.heroMeta}>
            <AppText accessibilityRole="header" variant="detailHeadline">
              {product.name}
            </AppText>
            {product.providerDisplayName ? (
              <AppText tone="muted" variant="secondary">
                Nhà cung cấp: {product.providerDisplayName}
              </AppText>
            ) : null}
          </View>
        </View>
        <AppText tone="secondary" variant="body">
          {product.summary}
        </AppText>
      </SurfaceCard>

      {planMissingAfterRefresh ? (
        <InlineNotice
          message="Gói bạn vừa chọn không còn khả dụng. Vui lòng chọn lại gói khác."
          tone="warning"
        />
      ) : null}

      {promotions.length > 0 ? (
        <View style={styles.section}>
          <AppText accessibilityRole="header" variant="sectionTitle">
            Ưu đãi đang có
          </AppText>
          {promotions.map((promo) => {
            const conditions = formatPromotionConditions(promo);
            const isCopied = copiedPromoCode === promo.code;
            return (
              <SurfaceCard key={promo.code} variant="accent">
                <View style={styles.promoHeader}>
                  <View style={styles.promoCodeCol}>
                    <StatusBadge label={promo.code} tone="info" />
                    <AppText tone="primaryText" variant="bodySemibold">
                      {formatPromotionDiscount(promo)}
                    </AppText>
                  </View>
                  <AppButton
                    accessibilityLabel={`Sao chép mã ${promo.code}`}
                    icon={isCopied ? 'check' : 'copy'}
                    label={isCopied ? 'Đã sao chép' : 'Sao chép mã'}
                    onPress={() => {
                      void Clipboard.setStringAsync(promo.code).then(() => {
                        setCopiedPromoCode(promo.code);
                      });
                    }}
                    variant="secondary"
                  />
                </View>
                <AppText variant="bodySemibold">{promo.name}</AppText>
                {promo.description ? (
                  <AppText tone="secondary" variant="secondary">
                    {promo.description}
                  </AppText>
                ) : null}
                {conditions.length > 0 ? (
                  <AppText tone="muted" variant="secondary">
                    {conditions.join(' · ')}
                  </AppText>
                ) : null}
              </SurfaceCard>
            );
          })}
        </View>
      ) : null}

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <AppText accessibilityRole="header" variant="sectionTitle">
            Chọn gói bản quyền
          </AppText>
          {product.plans.length >= 2 ? (
            <AppButton
              label="So sánh gói"
              onPress={() =>
                onOpenCompare(
                  compareIds.length >= 2
                    ? compareIds
                    : product.plans.slice(0, 4).map((p) => p.id),
                )
              }
              variant="tertiary"
            />
          ) : null}
        </View>

        {!hasPlans ? (
          <FeedbackState
            actionLabel="Về danh mục"
            description="Sản phẩm này hiện chưa có gói nào được công bố."
            mode="empty"
            onAction={onBack}
            title="Chưa có gói khả dụng"
          />
        ) : (
          product.plans.map((plan) => (
            <PlanOptionCard
              key={plan.id}
              compareDisabled={compareIds.length >= 4}
              compared={compareIds.includes(plan.id)}
              onSelect={setSelectedPlanId}
              onToggleCompare={product.plans.length >= 2 ? toggleCompare : undefined}
              plan={plan}
              selected={selectedPlan?.id === plan.id}
            />
          ))
        )}
      </View>

      {selectedPlan ? (
        entitlements.length > 0 ? (
          <SurfaceCard>
            <AppText variant="secondarySemibold">Quyền lợi đi kèm</AppText>
            <View style={styles.entitlementList}>
              {entitlements.map((item) => (
                <AppText key={item.key} tone="secondary" variant="secondary">
                  • {item.label}
                </AppText>
              ))}
            </View>
            <AppText tone="muted" variant="secondary">
              Số thiết bị và thời hạn có thể tùy chỉnh ở bước tiếp theo.
            </AppText>
          </SurfaceCard>
        ) : (
          <AppText tone="muted" variant="secondary">
            Số thiết bị và thời hạn có thể tùy chỉnh ở bước tiếp theo.
          </AppText>
        )
      ) : hasPlans ? (
        <InlineNotice
          message="Chọn một gói ở trên để xem quyền lợi và mua bản quyền."
          tone="info"
        />
      ) : null}

      {helpDocs.data?.items && helpDocs.data.items.length > 0 ? (
        <View style={styles.section}>
          <AppText accessibilityRole="header" variant="sectionTitle">
            Hướng dẫn liên quan
          </AppText>
          {helpDocs.data.items.map((doc) => (
            <SurfaceCard
              key={doc.id}
              accessibilityLabel={doc.title}
              onPress={() => onOpenHelpDocument(doc.id)}
            >
              <AppText variant="bodySemibold">{doc.title}</AppText>
              {doc.summary ? (
                <AppText numberOfLines={2} tone="secondary" variant="secondary">
                  {doc.summary}
                </AppText>
              ) : null}
            </SurfaceCard>
          ))}
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  barButton: {
    flex: 1,
  },
  heroRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.md,
  },
  artwork: {
    backgroundColor: colors.surfaceSelected,
    borderRadius: radius.card,
    height: 72,
    width: 72,
  },
  artworkFallback: {
    alignItems: 'center',
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
    borderRadius: radius.card,
    borderWidth: sizes.borderWidth,
    height: 72,
    justifyContent: 'center',
    width: 72,
  },
  heroMeta: {
    flex: 1,
    gap: spacing.xxs,
  },
  section: {
    gap: spacing.sm,
  },
  sectionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  entitlementList: {
    gap: spacing.xxs,
  },
  promoHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  promoCodeCol: {
    alignItems: 'flex-start',
    flex: 1,
    gap: spacing.xxs,
    minWidth: 140,
  },
});

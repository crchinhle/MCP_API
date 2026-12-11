/**
 * Màn hình Trang chủ của ứng dụng khách hàng trong tầng presentation.
 * Tổng hợp tìm kiếm nhanh, sản phẩm đang phát hành, chỉ số bản quyền, đơn hàng gần đây và lối tắt trợ giúp.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { useCustomerSession } from '../../../application/auth/useCustomerSession';
import { fetchCatalogProducts } from '../../../application/catalog/useCatalog';
import {
  selectBuyerHomeMetrics,
  selectExpiringLicenses,
} from '../../../application/home/homeSelectors';
import { useSafeFocusRefresh } from '../../../application/navigation/useSafeFocusRefresh';
import {
  listLicenses,
  listOrders,
  type MobileLicense,
  type MobileOrderSummary,
  type MobileProduct,
} from '../../../infrastructure/api/client';
import { OrderCard } from '../../components/OrderCard';
import { ProductCard } from '../../components/ProductCard';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppIcon, type AppIconName } from '../../components/ui/AppIcon';
import { AppText } from '../../components/ui/AppText';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { colors, radius, sizes, spacing, typography } from '../../theme/tokens';

export interface HomeScreenProps {
  readonly onOpenNotifications: () => void;
  readonly onOpenCatalog: (initialQuery?: string) => void;
  readonly onOpenProduct: (productId: string) => void;
  readonly onOpenLicenses: (filter?: string) => void;
  readonly onOpenLicenseDetail?: (licenseId: string) => void;
  readonly onOpenOrder: (orderId: string) => void;
  readonly onOpenOrdersTab: () => void;
  readonly onOpenAssistant: () => void;
  readonly onOpenSupport: () => void;
  readonly onOpenHelp: () => void;
}

interface SectionState<T> {
  data: T;
  loading: boolean;
  error: string | null;
}

/**
 * Tải độc lập dữ liệu sản phẩm, bản quyền và đơn hàng để hiển thị tổng quan trên Trang chủ.
 * Tự động làm mới nền khi màn hình được focus, đồng thời ẩn các khối cá nhân khi người dùng chưa đăng nhập.
 */
export function HomeScreen({
  onOpenNotifications,
  onOpenCatalog,
  onOpenProduct,
  onOpenLicenses,
  onOpenLicenseDetail,
  onOpenOrder,
  onOpenOrdersTab,
  onOpenAssistant,
  onOpenSupport,
  onOpenHelp,
}: HomeScreenProps) {
  const { isAuthenticated } = useCustomerSession();
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const [licensesState, setLicensesState] = useState<SectionState<MobileLicense[]>>({
    data: [],
    loading: isAuthenticated,
    error: null,
  });
  const [ordersState, setOrdersState] = useState<SectionState<MobileOrderSummary[]>>({
    data: [],
    loading: isAuthenticated,
    error: null,
  });
  const [productsState, setProductsState] = useState<SectionState<MobileProduct[]>>({
    data: [],
    loading: true,
    error: null,
  });

  // Bộ đếm generation cho từng section giúp bỏ qua kết quả từ request cũ hoặc sau khi unmount.
  const licensesGenRef = useRef(0);
  const ordersGenRef = useRef(0);
  const productsGenRef = useRef(0);

  const loadLicenses = useCallback(async (silent = false) => {
    const gen = ++licensesGenRef.current;
    if (!isAuthenticated) {
      setLicensesState({ data: [], loading: false, error: null });
      return;
    }
    setLicensesState((prev) => ({
      ...prev,
      loading: silent ? prev.loading : true,
      error: silent ? prev.error : null,
    }));
    try {
      const items = await listLicenses();
      if (gen !== licensesGenRef.current) return;
      setLicensesState({ data: items, loading: false, error: null });
    } catch {
      if (gen !== licensesGenRef.current) return;
      setLicensesState((prev) => ({
        ...prev,
        loading: false,
        error: 'Không thể tải bản quyền.',
      }));
    }
  }, [isAuthenticated]);

  const loadOrders = useCallback(async (silent = false) => {
    const gen = ++ordersGenRef.current;
    if (!isAuthenticated) {
      setOrdersState({ data: [], loading: false, error: null });
      return;
    }
    setOrdersState((prev) => ({
      ...prev,
      loading: silent ? prev.loading : true,
      error: silent ? prev.error : null,
    }));
    try {
      const items = await listOrders();
      if (gen !== ordersGenRef.current) return;
      setOrdersState({ data: items, loading: false, error: null });
    } catch {
      if (gen !== ordersGenRef.current) return;
      setOrdersState((prev) => ({
        ...prev,
        loading: false,
        error: 'Không thể tải đơn hàng.',
      }));
    }
  }, [isAuthenticated]);

  const loadProducts = useCallback(async (silent = false, force = false) => {
    const gen = ++productsGenRef.current;
    setProductsState((prev) => ({
      ...prev,
      loading: silent ? prev.loading : true,
      error: silent ? prev.error : null,
    }));
    try {
      const items = await fetchCatalogProducts({ force });
      if (gen !== productsGenRef.current) return;
      setProductsState({ data: items, loading: false, error: null });
    } catch {
      if (gen !== productsGenRef.current) return;
      setProductsState((prev) => ({
        ...prev,
        loading: false,
        error: 'Không thể tải danh mục sản phẩm.',
      }));
    }
  }, []);

  useEffect(() => {
    void loadLicenses();
    void loadOrders();
    void loadProducts();
    return () => {
      licensesGenRef.current += 1;
      ordersGenRef.current += 1;
      productsGenRef.current += 1;
    };
  }, [loadLicenses, loadOrders, loadProducts]);

  // Làm mới âm thầm khi quay lại màn hình để dữ liệu luôn sát thực tế mà không bật loading che nội dung.
  useSafeFocusRefresh(() => {
    void loadLicenses(true);
    void loadOrders(true);
    void loadProducts(true, false);
  });

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadLicenses(), loadOrders(), loadProducts(false, true)]);
    setRefreshing(false);
  };

  // Match the Web Home A-Z preview; do not imply popularity without data.
  const featuredProducts = useMemo(
    () =>
      [...productsState.data]
        .sort(
          (left, right) =>
            left.name.localeCompare(right.name, 'vi') || left.slug.localeCompare(right.slug),
        )
        .slice(0, 6),
    [productsState.data],
  );

  const { metrics, expiring } = useMemo(() => {
    const now = new Date();
    return {
      metrics: selectBuyerHomeMetrics(ordersState.data, licensesState.data, now),
      expiring: selectExpiringLicenses(licensesState.data, now),
    };
  }, [licensesState.data, ordersState.data]);

  const pendingOrders = useMemo(
    () =>
      ordersState.data.filter((order) =>
        ['WAITING_SERVICE_TERMS_ACCEPTANCE', 'WAITING_PAYMENT'].includes(order.orderStatus),
      ),
    [ordersState.data],
  );
  const recentOrders = useMemo(() => ordersState.data.slice(0, 2), [ordersState.data]);
  const recentLicense = useMemo(
    () =>
      licensesState.data.find((item) => item.status === 'ACTIVE') ?? licensesState.data[0],
    [licensesState.data],
  );

  // Ưu tiên nhắc hoàn tất đơn hàng đang chờ thanh toán/điều khoản trước cảnh báo bản quyền sắp hết hạn.
  const priorityAction = pendingOrders[0]
    ? {
        title: 'Việc cần xử lý',
        message: `Đơn hàng "${pendingOrders[0].productNameSnapshot}" đang chờ hoàn tất thanh toán hoặc xác nhận điều khoản.`,
        actionLabel: 'Tiếp tục đơn hàng',
        onAction: () => onOpenOrder(pendingOrders[0].id),
        tone: 'info' as const,
      }
    : expiring.length > 0
      ? {
          title: 'Việc cần xử lý',
          message: `Bạn có ${expiring.length} bản quyền sắp hết hạn trong 30 ngày tới.`,
          actionLabel: 'Kiểm tra & gia hạn',
          onAction: () => onOpenLicenses('expiring'),
          tone: 'warning' as const,
        }
      : null;

  const shortcuts: {
    key: string;
    label: string;
    icon: AppIconName;
    onPress: () => void;
  }[] = [
    {
      key: 'licenses',
      label: 'Bản quyền',
      icon: 'license',
      onPress: () => onOpenLicenses(),
    },
    {
      key: 'assistant',
      label: 'Trợ lý AI',
      icon: 'assistant',
      onPress: onOpenAssistant,
    },
    {
      key: 'support',
      label: 'Hỗ trợ',
      icon: 'support',
      onPress: onOpenSupport,
    },
    {
      key: 'help',
      label: 'Hướng dẫn',
      icon: 'book',
      onPress: onOpenHelp,
    },
  ];

  return (
    <Screen
      header={
        <AppHeader
          brand
          onNotifications={onOpenNotifications}
          showBell={isAuthenticated}
        />
      }
      onRefresh={() => void onRefresh()}
      refreshing={refreshing}
    >
      <View style={styles.searchBar}>
        <AppIcon name="search" size={sizes.iconMd} tone="muted" />
        <TextInput
          accessibilityLabel="Tìm sản phẩm hoặc gói"
          onChangeText={setSearchQuery}
          onSubmitEditing={() => onOpenCatalog(searchQuery.trim() || undefined)}
          placeholder="Tìm phần mềm hoặc gói bản quyền..."
          placeholderTextColor={colors.muted}
          returnKeyType="search"
          style={styles.searchInput}
          value={searchQuery}
        />
        <AppButton
          label="Tìm"
          onPress={() => onOpenCatalog(searchQuery.trim() || undefined)}
          variant="secondary"
        />
      </View>

      <SurfaceCard style={styles.heroBanner} variant="inverse">
        <AppText tone="inverseMuted" variant="secondarySemibold">
          Cửa hàng phần mềm EmuKey
        </AppText>
        <AppText tone="inverse" variant="sectionTitle">
          Phần mềm bản quyền cho công việc của bạn
        </AppText>
        <AppText tone="inverseMuted" variant="secondary">
          Chọn gói phù hợp, quản lý giấy phép tập trung và xác minh trạng thái on-chain.
        </AppText>
        <View style={styles.heroActions}>
          <AppButton
            label="Khám phá danh mục"
            onPress={() => onOpenCatalog()}
            variant="primary"
          />
        </View>
      </SurfaceCard>

      <View style={styles.section}>
        <AppText accessibilityRole="header" variant="sectionTitle">
          Sản phẩm đang phát hành
        </AppText>
        <View style={styles.sectionHeader}>
          <AppText tone="muted" variant="secondary">
            {productsState.data.length > 0
              ? `${productsState.data.length} sản phẩm · A–Z`
              : 'Danh mục A–Z'}
          </AppText>
          <AppButton
            accessibilityLabel="Xem tất cả sản phẩm"
            label="Xem tất cả"
            onPress={() => onOpenCatalog()}
            variant="tertiary"
          />
        </View>

        {productsState.error ? (
          <InlineNotice
            actionLabel="Thử lại"
            message={productsState.error}
            onAction={() => void loadProducts(false, true)}
            tone="error"
          />
        ) : productsState.loading ? (
          <AppText tone="secondary" variant="secondary">
            Đang tải danh mục sản phẩm...
          </AppText>
        ) : productsState.data.length === 0 ? (
          <InlineNotice
            message="Chưa có sản phẩm được công bố."
            tone="neutral"
          />
        ) : (
          featuredProducts.map((product, index) => (
            <ProductCard
              key={product.id}
              onOpen={onOpenProduct}
              product={product}
              variant={index === 0 ? 'featured' : 'list'}
            />
          ))
        )}
      </View>

      {isAuthenticated && priorityAction ? (
        <InlineNotice
          actionLabel={priorityAction.actionLabel}
          message={priorityAction.message}
          onAction={priorityAction.onAction}
          title={priorityAction.title}
          tone={priorityAction.tone}
        />
      ) : null}

      {isAuthenticated ? (
        <SurfaceCard>
          <View style={styles.sectionHeader}>
            <AppText accessibilityRole="header" variant="sectionTitle">
              Bản quyền của tôi
            </AppText>
            <AppButton
              label="Xem tất cả"
              onPress={() => onOpenLicenses()}
              variant="tertiary"
            />
          </View>

          {licensesState.error ? (
            <InlineNotice
              actionLabel="Thử lại"
              message={licensesState.error}
              onAction={() => void loadLicenses()}
              tone="error"
            />
          ) : licensesState.loading ? (
            <AppText tone="secondary" variant="secondary">
              Đang tải tóm tắt bản quyền...
            </AppText>
          ) : licensesState.data.length === 0 ? (
            <View style={styles.emptyBox}>
              <AppText tone="secondary" variant="body">
                Bản quyền sẽ xuất hiện tại đây sau khi đơn hàng được thanh toán và xác nhận.
              </AppText>
              <AppButton
                label="Khám phá sản phẩm"
                onPress={() => onOpenCatalog()}
                variant="primary"
              />
            </View>
          ) : (
            <>
              <View style={styles.metricsRow}>
                <Pressable
                  accessibilityLabel={`${metrics.activeLicenses} bản quyền đang hoạt động`}
                  accessibilityRole="button"
                  android_ripple={{ color: colors.subtle }}
                  onPress={() => onOpenLicenses('ACTIVE')}
                  style={({ pressed }) => [
                    styles.metricTile,
                    pressed ? styles.metricTilePressed : null,
                  ]}
                >
                  <AppText tone="primary" variant="pageTitle">
                    {metrics.activeLicenses}
                  </AppText>
                  <AppText tone="secondary" variant="secondary">
                    Đang hoạt động
                  </AppText>
                </Pressable>

                <Pressable
                  accessibilityLabel={`${metrics.licensesExpiringWithin30Days} bản quyền sắp hết hạn`}
                  accessibilityRole="button"
                  android_ripple={{ color: colors.subtle }}
                  onPress={() => onOpenLicenses('expiring')}
                  style={({ pressed }) => [
                    styles.metricTile,
                    pressed ? styles.metricTilePressed : null,
                  ]}
                >
                  <AppText
                    tone={metrics.licensesExpiringWithin30Days > 0 ? 'warning' : 'default'}
                    variant="pageTitle"
                  >
                    {metrics.licensesExpiringWithin30Days}
                  </AppText>
                  <AppText tone="secondary" variant="secondary">
                    Sắp hết hạn
                  </AppText>
                </Pressable>

                <Pressable
                  accessibilityLabel={
                    metrics.activeDevices === null
                      ? 'Theo gói, bên bán quản lý thiết bị'
                      : `${metrics.activeDevices} thiết bị đang dùng`
                  }
                  accessibilityRole="button"
                  android_ripple={{ color: colors.subtle }}
                  onPress={() => onOpenLicenses()}
                  style={({ pressed }) => [
                    styles.metricTile,
                    pressed ? styles.metricTilePressed : null,
                  ]}
                >
                  <AppText
                    tone={metrics.activeDevices === null ? 'primaryText' : 'default'}
                    variant={metrics.activeDevices === null ? 'bodySemibold' : 'cardTitle'}
                  >
                    {metrics.activeDevices === null ? 'Theo gói' : String(metrics.activeDevices)}
                  </AppText>
                  <AppText tone="secondary" variant="secondary">
                    {metrics.activeDevices === null
                      ? 'Bên bán quản lý thiết bị'
                      : 'Thiết bị đang dùng'}
                  </AppText>
                </Pressable>
              </View>
              {recentLicense ? (
                <AppButton
                  fullWidth
                  icon="license"
                  label={`Mở nhanh: ${recentLicense.productName}`}
                  onPress={() => {
                    if (onOpenLicenseDetail) {
                      onOpenLicenseDetail(recentLicense.id);
                    } else {
                      onOpenLicenses(recentLicense.status === 'ACTIVE' ? 'ACTIVE' : undefined);
                    }
                  }}
                  variant="secondary"
                />
              ) : null}
            </>
          )}
        </SurfaceCard>
      ) : null}

      {isAuthenticated && (recentOrders.length > 0 || ordersState.error) ? (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <AppText accessibilityRole="header" variant="sectionTitle">
              Đơn hàng gần đây
            </AppText>
            <AppButton
              label="Tất cả đơn"
              onPress={onOpenOrdersTab}
              variant="tertiary"
            />
          </View>
          {ordersState.error ? (
            <InlineNotice
              actionLabel="Thử lại"
              message={ordersState.error}
              onAction={() => void loadOrders()}
              tone="error"
            />
          ) : (
            recentOrders.map((order) => (
              <OrderCard
                key={order.id}
                onOpenDetail={onOpenOrder}
                onPrimaryAction={(target) => onOpenOrder(target.id)}
                order={order}
              />
            ))
          )}
        </View>
      ) : null}

      <View style={styles.section}>
        <AppText accessibilityRole="header" variant="sectionTitle">
          Trợ giúp nhanh
        </AppText>
        <View style={styles.shortcutGrid}>
          {shortcuts.map((item) => (
            <Pressable
              key={item.key}
              accessibilityLabel={item.label}
              accessibilityRole="button"
              android_ripple={{ color: colors.subtle }}
              onPress={item.onPress}
              style={({ pressed }) => [
                styles.shortcutTile,
                pressed ? styles.shortcutPressed : null,
              ]}
            >
              <View style={styles.shortcutIconBox}>
                <AppIcon name={item.icon} size={sizes.iconMd} tone="primary" />
              </View>
              <AppText variant="bodySemibold">{item.label}</AppText>
            </Pressable>
          ))}
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  searchBar: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.control,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    flexDirection: 'row',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  searchInput: {
    ...typography.body,
    color: colors.text,
    flex: 1,
    minWidth: 0,
    minHeight: sizes.minHitTarget,
  },
  heroBanner: {
    gap: spacing.xs,
  },
  heroActions: {
    alignItems: 'flex-start',
    marginTop: spacing.xxs,
  },
  section: {
    gap: spacing.sm,
  },
  sectionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  emptyBox: {
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  metricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  metricTile: {
    backgroundColor: colors.subtle,
    borderColor: colors.border,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    flexBasis: '30%',
    flexGrow: 1,
    gap: spacing.xxs,
    minHeight: sizes.minHitTarget,
    minWidth: 92,
    overflow: 'hidden',
    padding: spacing.xs,
  },
  metricTilePressed: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
  },
  shortcutGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  shortcutTile: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: radius.card,
    borderWidth: sizes.borderWidth,
    flexBasis: '47%',
    flexGrow: 1,
    gap: spacing.xs,
    minHeight: 80,
    overflow: 'hidden',
    padding: spacing.md,
  },
  shortcutPressed: {
    backgroundColor: colors.surfaceSelected,
  },
  shortcutIconBox: {
    alignItems: 'center',
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
});

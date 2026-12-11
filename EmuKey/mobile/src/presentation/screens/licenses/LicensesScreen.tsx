/**
 * Màn hình danh sách bản quyền của khách hàng trong tầng presentation.
 * Hỗ trợ tìm kiếm cục bộ, lọc theo trạng thái/sắp hết hạn, làm mới khi focus và tự mở bản quyền đích từ điều hướng ngoài.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import {
  isLicenseActive,
  isLicenseExpiringWithin30Days,
} from '../../../application/home/homeSelectors';
import { useLicensesList } from '../../../application/licenses/useLicenses';
import { useSafeFocusRefresh } from '../../../application/navigation/useSafeFocusRefresh';
import type { MobileLicense } from '../../../infrastructure/api/client';
import { FilterSheet, type FilterOption } from '../../components/FilterSheet';
import { LicenseCard } from '../../components/LicenseCard';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppIcon } from '../../components/ui/AppIcon';
import { AppText } from '../../components/ui/AppText';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { colors, radius, sizes, spacing, typography } from '../../theme/tokens';

const FILTER_TABS: { key: string; label: string }[] = [
  { key: 'all', label: 'Tất cả' },
  { key: 'ACTIVE', label: 'Đang hoạt động' },
  { key: 'expiring', label: 'Sắp hết hạn' },
  { key: 'PENDING_ONCHAIN', label: 'Đang cấp' },
  { key: 'EXPIRED', label: 'Đã hết hạn' },
  { key: 'SUSPENDED', label: 'Tạm ngưng' },
  { key: 'REVOKED', label: 'Đã thu hồi' },
];

const FILTER_OPTIONS: FilterOption[] = FILTER_TABS.map((tab) => ({
  value: tab.key,
  label: tab.label,
}));

export interface LicensesScreenProps {
  readonly initialFilter?: string;
  readonly targetLicenseId?: string;
  readonly onBack?: () => void;
  readonly onOpenLicenseDetail: (licenseId: string) => void;
  readonly onBrowseCatalog?: () => void;
}

/**
 * Hiển thị toàn bộ bản quyền đã sở hữu với thanh tìm kiếm, bộ lọc trạng thái và kéo để làm mới.
 * Tự động làm mới danh sách khi màn hình focus và tự điều hướng tới chi tiết nếu có `targetLicenseId` hợp lệ.
 */
export function LicensesScreen({
  initialFilter = 'all',
  targetLicenseId,
  onBack,
  onOpenLicenseDetail,
  onBrowseCatalog,
}: LicensesScreenProps) {
  const { licenses, loading, refreshing, error, refreshError, reload, refresh } = useLicensesList();
  useSafeFocusRefresh(() => {
    void refresh();
  });
  const handledTargetRef = useRef<string | undefined>(undefined);
  const prevInitialFilterRef = useRef(initialFilter);
  const [filter, setFilter] = useState(initialFilter);
  const [query, setQuery] = useState('');
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  // Đồng bộ lại bộ lọc khi người dùng được điều hướng tới tab Bản quyền với initialFilter mới (ví dụ từ thẻ Trang chủ).
  useEffect(() => {
    if (prevInitialFilterRef.current !== initialFilter) {
      prevInitialFilterRef.current = initialFilter;
      setFilter(initialFilter);
    }
  }, [initialFilter]);

  const activeFilterLabel = useMemo(() => {
    const base = FILTER_TABS.find((t) => t.key === filter)?.label ?? 'Tất cả';
    return query.trim() ? `${base} · từ khóa "${query.trim()}"` : base;
  }, [filter, query]);

  const hasActiveFilter = Boolean(query.trim() || filter !== 'all');

  // Chỉ tự động mở chi tiết một lần cho mỗi targetLicenseId để tránh đẩy lặp màn hình khi người dùng quay lại.
  useEffect(() => {
    if (!targetLicenseId || loading || error) return;
    if (handledTargetRef.current === targetLicenseId) return;
    if (licenses.some((item) => item.id === targetLicenseId)) {
      handledTargetRef.current = targetLicenseId;
      onOpenLicenseDetail(targetLicenseId);
    }
  }, [error, licenses, loading, onOpenLicenseDetail, targetLicenseId]);

  const missingTarget = Boolean(
    !loading &&
      !error &&
      targetLicenseId &&
      !licenses.some((item) => item.id === targetLicenseId),
  );

  const visibleLicenses = useMemo(() => {
    const now = new Date();
    const needle = query.trim().toLocaleLowerCase('vi-VN');

    return licenses.filter((license) => {
      if (targetLicenseId && license.id !== targetLicenseId) return false;

      if (filter === 'ACTIVE') {
        if (!isLicenseActive(license, now)) return false;
      } else if (filter === 'expiring') {
        if (!isLicenseExpiringWithin30Days(license, now)) return false;
      } else if (filter !== 'all') {
        if (license.status !== filter) return false;
      }

      if (!needle) return true;
      return `${license.productName} ${license.plan.name} ${license.publicLicenseId} ${license.activationKeyLast4 ?? ''}`
        .toLocaleLowerCase('vi-VN')
        .includes(needle);
    });
  }, [filter, licenses, query, targetLicenseId]);

  const renderLicenseItem = useCallback(
    ({ item }: { item: MobileLicense }) => (
      <LicenseCard license={item} onOpen={onOpenLicenseDetail} />
    ),
    [onOpenLicenseDetail],
  );

  return (
    <Screen
      header={<AppHeader onBack={onBack} title="Bản quyền của tôi" />}
      padded={false}
      scroll="none"
    >
      <View style={styles.controls}>
        <View style={styles.searchRow}>
          <View style={styles.searchWrap}>
            <AppIcon name="search" size={sizes.iconMd} tone="muted" />
            <TextInput
              accessibilityLabel="Tìm sản phẩm, gói, mã tra cứu hoặc 4 ký tự cuối"
              onChangeText={setQuery}
              placeholder="Tìm sản phẩm, mã EMU-... hoặc 4 ký tự cuối"
              placeholderTextColor={colors.muted}
              style={styles.searchInput}
              value={query}
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityLabel="Xóa từ khóa tìm bản quyền"
                accessibilityRole="button"
                android_ripple={{ color: colors.subtle }}
                onPress={() => setQuery('')}
                style={({ pressed }) => [
                  styles.clearBtn,
                  pressed ? styles.pressablePressed : null,
                ]}
              >
                <AppIcon name="close" size={sizes.iconSm} tone="muted" />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityLabel="Chọn bộ lọc trạng thái bản quyền"
            accessibilityRole="button"
            android_ripple={{ color: colors.subtle }}
            onPress={() => setFilterSheetOpen(true)}
            style={({ pressed }) => [
              styles.filterBtn,
              filter !== 'all' ? styles.filterBtnActive : null,
              pressed ? styles.pressablePressed : null,
            ]}
          >
            <AppIcon
              name="filter"
              size={sizes.iconMd}
              tone={filter !== 'all' ? 'primaryText' : 'secondary'}
            />
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.chipsScroll}
          horizontal
          showsHorizontalScrollIndicator
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.key;
            return (
              <Pressable
                key={tab.key}
                accessibilityLabel={tab.label}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                android_ripple={{ color: colors.subtle }}
                onPress={() => setFilter(tab.key)}
                style={({ pressed }) => [
                  styles.chip,
                  active ? styles.chipActive : null,
                  pressed ? styles.pressablePressed : null,
                ]}
              >
                <AppText
                  singleLineSafe
                  tone={active ? 'primaryText' : 'secondary'}
                  variant={active ? 'secondarySemibold' : 'secondary'}
                >
                  {tab.label}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>

        <View style={styles.scopeRow}>
          <AppText style={styles.scopeText} tone="secondary" variant="secondary">
            Hiển thị {visibleLicenses.length}/{licenses.length} bản quyền · Bộ lọc: {activeFilterLabel}
          </AppText>
          {hasActiveFilter ? (
            <AppButton
              label="Xóa lọc"
              onPress={() => {
                setQuery('');
                setFilter('all');
              }}
              variant="tertiary"
            />
          ) : null}
        </View>

        {missingTarget ? (
          <InlineNotice
            message="Không tìm thấy bản quyền hoặc bạn không có quyền truy cập."
            tone="warning"
          />
        ) : null}

        {refreshError && licenses.length > 0 ? (
          <InlineNotice
            actionLabel="Thử lại"
            message={refreshError}
            onAction={() => void refresh()}
            tone="warning"
          />
        ) : null}
      </View>

      {loading && licenses.length === 0 ? (
        <FeedbackState mode="loading" title="Đang tải danh sách bản quyền..." />
      ) : error && licenses.length === 0 ? (
        <FeedbackState
          actionLabel="Thử lại"
          mode="error"
          onAction={() => void reload()}
          title={error}
        />
      ) : (
        <FlatList
          contentContainerStyle={styles.listContent}
          data={visibleLicenses}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <FeedbackState
              actionLabel={
                query || filter !== 'all'
                  ? 'Xóa bộ lọc'
                  : onBrowseCatalog
                    ? 'Khám phá sản phẩm'
                    : undefined
              }
              description={
                licenses.length > 0
                  ? 'Không có bản quyền phù hợp với bộ lọc hiện tại.'
                  : 'Bản quyền sẽ xuất hiện sau khi đơn hàng được thanh toán và xác nhận.'
              }
              icon="license"
              mode="empty"
              onAction={
                query || filter !== 'all'
                  ? () => {
                      setQuery('');
                      setFilter('all');
                    }
                  : onBrowseCatalog
              }
              title={
                licenses.length > 0 ? 'Không tìm thấy bản quyền phù hợp' : 'Chưa có bản quyền nào'
              }
            />
          }
          refreshControl={
            <RefreshControl
              colors={[colors.primary]}
              onRefresh={() => void refresh()}
              refreshing={refreshing}
              tintColor={colors.primary}
            />
          }
          renderItem={renderLicenseItem}
        />
      )}

      <FilterSheet
        onClose={() => setFilterSheetOpen(false)}
        onReset={() => setFilter('all')}
        onSelect={setFilter}
        options={FILTER_OPTIONS}
        selectedValue={filter}
        title="Lọc bản quyền theo trạng thái"
        visible={filterSheetOpen}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  controls: {
    backgroundColor: colors.surface,
    borderBottomColor: colors.border,
    borderBottomWidth: sizes.borderWidth,
    gap: spacing.xs,
    padding: spacing.md,
  },
  searchRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.xs,
  },
  searchWrap: {
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderColor: colors.control,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    flex: 1,
    flexDirection: 'row',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  filterBtn: {
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderColor: colors.control,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    justifyContent: 'center',
    minHeight: sizes.minHitTarget,
    minWidth: sizes.minHitTarget,
    overflow: 'hidden',
  },
  filterBtnActive: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
  },
  scopeRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  scopeText: {
    flex: 1,
    minWidth: 160,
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
  chipsScroll: {
    gap: spacing.xs,
    paddingVertical: spacing.xxs,
  },
  chip: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.control,
    borderRadius: radius.pill,
    borderWidth: sizes.borderWidth,
    justifyContent: 'center',
    minHeight: sizes.minHitTarget,
    overflow: 'hidden',
    paddingHorizontal: spacing.md,
  },
  chipActive: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
  },
  pressablePressed: {
    backgroundColor: colors.subtle,
  },
  listContent: {
    flexGrow: 1,
    gap: spacing.sm,
    padding: spacing.md,
  },
});

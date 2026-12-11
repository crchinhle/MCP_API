/**
 * Màn hình danh sách hỗ trợ trong tầng presentation: hiển thị các hội thoại hỗ trợ
 * của khách hàng, tự làm mới khi quay lại màn hình và dẫn sang tạo mới hoặc xem chi tiết.
 */
import { memo, useCallback } from 'react';
import { FlatList, RefreshControl, StyleSheet } from 'react-native';

import {
  conversationContextLabels,
  conversationStatusLabels,
  conversationStatusTone,
  useSupportRequests,
} from '../../../application/assistance/useSupportRequests';
import { useSafeFocusRefresh } from '../../../application/navigation/useSafeFocusRefresh';
import type { MobileConversation } from '../../../infrastructure/api/client';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { colors, spacing } from '../../theme/tokens';

/** Thẻ tóm tắt một hội thoại hỗ trợ gồm tiêu đề, chủ đề ngữ cảnh và trạng thái xử lý. */
const SupportConversationCard = memo(function SupportConversationCard({
  item,
  onOpenThread,
}: {
  readonly item: MobileConversation;
  readonly onOpenThread: (conversationId: string) => void;
}) {
  const title =
    typeof item.title === 'string' && item.title.trim()
      ? item.title
      : 'Hội thoại hỗ trợ';
  const contextLabel =
    conversationContextLabels[item.contextType] ?? item.contextType;
  const statusLabel =
    conversationStatusLabels[item.status] ?? item.status;

  return (
    <SurfaceCard
      accessibilityLabel={`${title} · ${contextLabel} · ${statusLabel}`}
      onPress={() => onOpenThread(item.id)}
    >
      <AppText variant="cardTitle">{title}</AppText>
      <AppText tone="secondary" variant="secondary">
        Chủ đề: {contextLabel}
      </AppText>
      <StatusBadge
        label={statusLabel}
        tone={conversationStatusTone(item.status)}
      />
    </SurfaceCard>
  );
});

export interface SupportListScreenProps {
  readonly onBack?: () => void;
  readonly onCreateRequest: () => void;
  readonly onOpenThread: (conversationId: string) => void;
}

/**
 * Hiển thị danh sách hội thoại hỗ trợ với pull-to-refresh và trạng thái loading/error/empty,
 * cho phép tạo yêu cầu mới hoặc mở chi tiết từng hội thoại.
 */
export function SupportListScreen({
  onBack,
  onCreateRequest,
  onOpenThread,
}: SupportListScreenProps) {
  const { conversations, loading, refreshing, error, reload, refresh } =
    useSupportRequests();
  // Làm mới danh sách khi màn hình lấy lại focus sau khi tạo yêu cầu hoặc đóng hội thoại.
  useSafeFocusRefresh(() => {
    void refresh();
  });

  const renderConversationItem = useCallback(
    ({ item }: { item: MobileConversation }) => (
      <SupportConversationCard item={item} onOpenThread={onOpenThread} />
    ),
    [onOpenThread],
  );

  return (
    <Screen
      header={
        <AppHeader
          onBack={onBack}
          title="Hỗ trợ khách hàng"
          trailing={
            <AppButton
              icon="plus"
              label="Tạo mới"
              onPress={onCreateRequest}
              variant="secondary"
            />
          }
        />
      }
      padded={false}
      scroll="none"
    >
      {loading && conversations.length === 0 ? (
        <FeedbackState mode="loading" title="Đang tải hội thoại hỗ trợ..." />
      ) : error && conversations.length === 0 ? (
        <FeedbackState
          actionLabel="Thử lại"
          mode="error"
          onAction={() => void reload()}
          title={error}
        />
      ) : (
        <FlatList
          contentContainerStyle={styles.listContent}
          data={conversations}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <FeedbackState
              actionLabel="Tạo yêu cầu hỗ trợ"
              description="Tạo yêu cầu mới để trao đổi với nhân viên hỗ trợ hoặc trợ lý AI."
              icon="support"
              mode="empty"
              onAction={onCreateRequest}
              title="Bạn chưa có hội thoại hỗ trợ"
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
          renderItem={renderConversationItem}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  listContent: {
    flexGrow: 1,
    gap: spacing.sm,
    padding: spacing.md,
  },
});

/**
 * Màn hình chi tiết hội thoại trong tầng presentation: hiển thị luồng tin nhắn với
 * trợ lý AI hoặc nhân viên hỗ trợ, hỗ trợ tải tin cũ, chuyển nhân viên và đóng hội thoại.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import type { MobileConversationMessage } from '../../../infrastructure/api/client';
import { useConversationThread } from '../../../application/assistance/useConversationThread';
import {
  conversationContextLabels,
  conversationStatusLabels,
  conversationStatusTone,
} from '../../../application/assistance/useSupportRequests';
import { MessageBubble } from '../../components/MessageBubble';
import { MessageComposer } from '../../components/MessageComposer';
import { AppHeader } from '../../components/layout/AppHeader';
import { KeyboardScreen } from '../../components/layout/KeyboardScreen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { FeedbackState } from '../../components/ui/FeedbackState';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { colors, radius, sizes, spacing } from '../../theme/tokens';

export interface ConversationThreadScreenProps {
  readonly conversationId: string;
  readonly onBack: () => void;
  readonly onOpenProduct: (productId: string, planId?: string) => void;
  readonly onOpenDocument: (documentId: string) => void;
  readonly onCreateFollowUp: () => void;
}

/**
 * Render luồng hội thoại theo `conversationId`, đồng bộ trạng thái đọc/cuộn,
 * điều phối gửi tin nhắn hoặc hỏi AI và xác nhận đóng khi vấn đề đã được giải quyết.
 */
export function ConversationThreadScreen({
  conversationId,
  onBack,
  onOpenProduct,
  onOpenDocument,
  onCreateFollowUp,
}: ConversationThreadScreenProps) {
  const {
    conversation,
    messages,
    draft,
    setDraft,
    loading,
    loadingOlder,
    hasOlderMessages,
    sending,
    closing,
    escalating,
    error,
    loadOlderError,
    syncWarning,
    reload,
    loadOlderMessages,
    sendMessage,
    askAi,
    escalateToSupport,
    closeThread,
  } = useConversationThread(conversationId);

  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const nearBottomRef = useRef(true);
  const justSentRef = useRef(false);
  const prevCountRef = useRef(0);
  const prevLastIdRef = useRef<string | null>(null);
  const listRef = useRef<FlatList<MobileConversationMessage>>(null);

  const lastMessageId = messages.length > 0 ? messages[messages.length - 1]?.id ?? null : null;

  useEffect(() => {
    // Kiểm tra lastMessageId đổi để phân biệt tin mới thêm ở cuối với tin cũ vừa nạp ở đầu danh sách.
    if (
      messages.length > prevCountRef.current &&
      lastMessageId !== prevLastIdRef.current &&
      !nearBottomRef.current &&
      !justSentRef.current
    ) {
      setHasUnreadBelow(true);
    }
    prevCountRef.current = messages.length;
    prevLastIdRef.current = lastMessageId;
  }, [lastMessageId, messages.length]);

  const isClosed = conversation?.status === 'CLOSED';
  const isAiActive = conversation?.status === 'AI_ACTIVE';
  // Giới hạn độ dài tin nhắn khác nhau theo chế độ: AI chấp nhận tối đa 4.000 ký tự, nhân viên hỗ trợ 8.000 ký tự.
  const maxLength = isAiActive ? 4000 : 8000;

  const handleRequestSupport = useCallback(() => {
    void escalateToSupport();
  }, [escalateToSupport]);

  const renderMessageItem = useCallback(
    ({ item }: { item: MobileConversationMessage }) => (
      <MessageBubble
        message={item}
        onOpenDocument={onOpenDocument}
        onOpenProduct={onOpenProduct}
        onRequestSupport={isAiActive ? handleRequestSupport : undefined}
      />
    ),
    [handleRequestSupport, isAiActive, onOpenDocument, onOpenProduct],
  );

  const title =
    conversation && typeof conversation.title === 'string' && conversation.title.trim()
      ? conversation.title
      : 'Hội thoại hỗ trợ';

  return (
    <KeyboardScreen
      edges={[]}
      header={
        <AppHeader
          onBack={onBack}
          title={title}
          trailing={
            conversation && !isClosed ? (
              <AppButton
                disabled={closing}
                label="Đã giải quyết"
                onPress={() => setConfirmCloseOpen(true)}
                variant="tertiary"
              />
            ) : undefined
          }
        />
      }
    >
      {conversation ? (
        <View style={styles.metaBar}>
          <StatusBadge
            label={conversationStatusLabels[conversation.status] ?? conversation.status}
            tone={conversationStatusTone(conversation.status)}
          />
          <AppText tone="muted" variant="secondary">
            {conversationContextLabels[conversation.contextType] ?? conversation.contextType}
          </AppText>
        </View>
      ) : null}

      {syncWarning && conversation ? (
        <View style={styles.syncBannerWrap}>
          <InlineNotice
            actionLabel="Thử lại"
            message={syncWarning}
            onAction={() => void reload()}
            tone="warning"
          />
        </View>
      ) : null}

      {loading && !conversation ? (
        <FeedbackState mode="loading" title="Đang tải hội thoại..." />
      ) : error && !conversation ? (
        <FeedbackState
          actionLabel="Thử lại"
          mode="error"
          onAction={() => void reload()}
          title={error}
        />
      ) : (
        <View style={styles.listWrapper}>
          <FlatList
            ref={listRef}
            testID="thread-message-list"
            contentContainerStyle={styles.listContent}
            data={messages}
            keyboardShouldPersistTaps="handled"
            keyExtractor={(item) => `${item.id}:${item.senderType}`}
            ListHeaderComponent={
              hasOlderMessages || loadOlderError ? (
                <View style={styles.olderHeader}>
                  {loadOlderError ? (
                    <InlineNotice
                      actionLabel="Thử lại"
                      actionLoading={loadingOlder}
                      message={loadOlderError}
                      onAction={() => {
                        nearBottomRef.current = false;
                        void loadOlderMessages();
                      }}
                      tone="warning"
                    />
                  ) : (
                    <AppButton
                      disabled={loadingOlder}
                      label={loadingOlder ? 'Đang tải tin cũ hơn...' : 'Tải tin cũ hơn'}
                      loading={loadingOlder}
                      onPress={() => {
                        // Tắt cờ nearBottom để onContentSizeChange không tự cuộn xuống cuối khi chèn tin cũ.
                        nearBottomRef.current = false;
                        void loadOlderMessages();
                      }}
                      variant="secondary"
                    />
                  )}
                </View>
              ) : null
            }
            ListEmptyComponent={
              <FeedbackState
                description="Gửi câu hỏi hoặc mô tả vấn đề ở khung bên dưới."
                icon="message"
                mode="empty"
                title="Chưa có tin nhắn trong hội thoại này"
              />
            }
            ListFooterComponent={
              <View style={styles.footerNotices}>
                {sending ? <InlineNotice message="Đang gửi..." tone="info" /> : null}
                {error ? <InlineNotice message={error} tone="error" /> : null}
              </View>
            }
            onContentSizeChange={() => {
              if ((nearBottomRef.current || justSentRef.current) && messages.length > 0) {
                listRef.current?.scrollToEnd({ animated: justSentRef.current });
                justSentRef.current = false;
                setHasUnreadBelow(false);
              }
            }}
            onScroll={(event) => {
              const { layoutMeasurement, contentOffset, contentSize } =
                event.nativeEvent;
              const isNear =
                contentSize.height - (layoutMeasurement.height + contentOffset.y) <
                80;
              nearBottomRef.current = isNear;
              if (isNear) {
                setHasUnreadBelow(false);
              }
            }}
            scrollEventThrottle={100}
            renderItem={renderMessageItem}
          />
          {hasUnreadBelow ? (
            <Pressable
              accessibilityLabel="Cuộn xuống tin nhắn mới"
              accessibilityRole="button"
              android_ripple={{ color: colors.subtle }}
              onPress={() => {
                nearBottomRef.current = true;
                setHasUnreadBelow(false);
                listRef.current?.scrollToEnd({ animated: true });
              }}
              style={({ pressed }) => [
                styles.jumpPill,
                pressed ? styles.jumpPillPressed : null,
              ]}
            >
              <AppText tone="primaryText" variant="secondarySemibold">
                Tin nhắn mới ↓
              </AppText>
            </Pressable>
          ) : null}
        </View>
      )}

      {conversation ? (
        <MessageComposer
          draft={draft}
          followUpLabel="Tạo yêu cầu tiếp theo"
          includeBottomInset
          maxLength={maxLength}
          onChangeDraft={setDraft}
          onFollowUpPress={onCreateFollowUp}
          onPrimaryPress={() => {
            nearBottomRef.current = true;
            justSentRef.current = true;
            setHasUnreadBelow(false);
            if (isAiActive) void askAi();
            else void sendMessage();
          }}
          onSecondaryPress={
            isAiActive ? () => void escalateToSupport() : undefined
          }
          pending={sending || escalating}
          placeholder={
            isAiActive
              ? 'Hỏi AI hoặc chuyển nhân viên (tối đa 4.000 ký tự)...'
              : 'Nhập tin nhắn gửi nhân viên hỗ trợ...'
          }
          primaryDisabled={!draft.trim() || draft.trim().length > maxLength}
          primaryLabel={isAiActive ? 'Hỏi AI có nguồn' : 'Gửi tin nhắn'}
          readOnly={isClosed}
          readOnlyMessage="Hội thoại đã hoàn tất. Không thể gửi thêm tin nhắn ở trạng thái này."
          secondaryDisabled={escalating}
          secondaryLabel={isAiActive ? 'Chuyển nhân viên' : undefined}
        />
      ) : null}

      <ConfirmDialog
        body="Đánh dấu hội thoại này là đã giải quyết? Sau khi đóng, bạn không thể gửi thêm tin nhắn trong luồng này."
        cancelLabel="Tiếp tục trao đổi"
        confirmLabel="Đóng hội thoại"
        onCancel={() => setConfirmCloseOpen(false)}
        onConfirm={() => {
          void closeThread().then((ok) => {
            if (ok) setConfirmCloseOpen(false);
          });
        }}
        pending={closing}
        title="Xác nhận đã giải quyết"
        visible={confirmCloseOpen}
      />
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  metaBar: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderBottomColor: colors.border,
    borderBottomWidth: sizes.borderWidth,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  listWrapper: {
    flex: 1,
    position: 'relative',
  },
  syncBannerWrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
  },
  jumpPill: {
    alignItems: 'center',
    alignSelf: 'center',
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
    borderRadius: radius.pill,
    borderWidth: sizes.borderWidth,
    bottom: spacing.sm,
    justifyContent: 'center',
    minHeight: sizes.minHitTarget,
    overflow: 'hidden',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    position: 'absolute',
  },
  jumpPillPressed: {
    backgroundColor: colors.primaryBorder,
  },
  listContent: {
    flexGrow: 1,
    gap: spacing.sm,
    padding: spacing.md,
  },
  olderHeader: {
    alignItems: 'center',
    paddingBottom: spacing.xs,
  },
  footerNotices: {
    gap: spacing.xs,
    paddingTop: spacing.xs,
  },
});

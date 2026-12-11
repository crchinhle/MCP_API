// Domain component khung soạn và gửi tin nhắn ở đáy màn hình hội thoại trong tầng presentation.
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, sizes, spacing, typography } from '../theme/tokens';
import { AppButton } from './ui/AppButton';
import { AppText } from './ui/AppText';
import { InlineNotice } from './ui/InlineNotice';

export interface MessageComposerProps {
  readonly draft: string;
  readonly onChangeDraft: (text: string) => void;
  readonly maxLength: number;
  readonly placeholder?: string;
  readonly accessibilityLabel?: string;
  readonly primaryLabel: string;
  readonly onPrimaryPress: () => void;
  readonly primaryDisabled?: boolean;
  readonly pending?: boolean;
  readonly secondaryLabel?: string;
  readonly onSecondaryPress?: () => void;
  readonly secondaryDisabled?: boolean;
  readonly readOnly?: boolean;
  readonly readOnlyMessage?: string;
  readonly onFollowUpPress?: () => void;
  readonly followUpLabel?: string;
  readonly includeBottomInset?: boolean;
}

/**
 * Khung nhập tin nhắn nhiều dòng có giới hạn ký tự và nút hành động chính/phụ;
 * chuyển sang thông báo chỉ đọc kèm nút tạo yêu cầu tiếp theo khi `readOnly` bật.
 */
export function MessageComposer({
  draft,
  onChangeDraft,
  maxLength,
  placeholder = 'Nhập câu hỏi hoặc tin nhắn...',
  accessibilityLabel = 'Tin nhắn hỗ trợ',
  primaryLabel,
  onPrimaryPress,
  primaryDisabled = false,
  pending = false,
  secondaryLabel,
  onSecondaryPress,
  secondaryDisabled = false,
  readOnly = false,
  readOnlyMessage = 'Hội thoại đã đóng.',
  onFollowUpPress,
  followUpLabel = 'Tạo yêu cầu tiếp theo',
  includeBottomInset = true,
}: MessageComposerProps) {
  const insets = useSafeAreaInsets();
  const [focused, setFocused] = useState(false);
  const paddingBottom = spacing.sm + (includeBottomInset ? insets.bottom : 0);
  // Chỉ hiện bộ đếm ký tự khi đã nhập từ 85% maxLength trở lên để tránh rối mắt khi soạn ngắn.
  const nearLimit = draft.length >= Math.floor(maxLength * 0.85);

  if (readOnly) {
    return (
      <View style={[styles.container, { paddingBottom }]}>
        <InlineNotice message={readOnlyMessage} tone="neutral" />
        {onFollowUpPress ? (
          <AppButton label={followUpLabel} onPress={onFollowUpPress} variant="primary" />
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingBottom }]}>
      <TextInput
        accessibilityLabel={accessibilityLabel}
        cursorColor={colors.primary}
        editable={!pending}
        maxLength={maxLength}
        multiline
        onBlur={() => setFocused(false)}
        onChangeText={onChangeDraft}
        onFocus={() => setFocused(true)}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        selectionColor={colors.primary}
        style={[styles.input, focused ? styles.inputFocused : null]}
        value={draft}
      />
      <View style={styles.footerRow}>
        {nearLimit ? (
          <AppText
            tone={draft.length >= maxLength ? 'error' : 'muted'}
            variant="tabLabel"
          >
            {draft.length}/{maxLength} ký tự
          </AppText>
        ) : (
          <View />
        )}
        <View style={styles.actions}>
          {secondaryLabel && onSecondaryPress ? (
            <AppButton
              disabled={secondaryDisabled || pending}
              label={secondaryLabel}
              onPress={onSecondaryPress}
              variant="secondary"
            />
          ) : null}
          <AppButton
            disabled={primaryDisabled || pending}
            icon="send"
            label={primaryLabel}
            loading={pending}
            onPress={onPrimaryPress}
            variant="primary"
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: sizes.borderWidth,
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  input: {
    ...typography.body,
    backgroundColor: colors.canvas,
    borderColor: colors.control,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    color: colors.text,
    maxHeight: 120,
    minHeight: sizes.controlHeight,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    textAlignVertical: 'top',
  },
  inputFocused: {
    borderColor: colors.primary,
    borderWidth: 1.5,
  },
  footerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
});

// UI primitive hiển thị trạng thái phản hồi toàn vùng (loading, empty, error) trong tầng presentation.
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { colors, sizes, spacing } from '../../theme/tokens';
import { AppButton } from './AppButton';
import { AppIcon, type AppIconName } from './AppIcon';
import { AppText } from './AppText';

export interface FeedbackStateProps {
  readonly mode: 'loading' | 'empty' | 'error';
  readonly title: string;
  readonly description?: string;
  readonly icon?: AppIconName;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly actionLoading?: boolean;
}

/**
 * Hiển thị spinner hoặc icon theo `mode`, kèm tiêu đề, mô tả và nút hành động tuỳ chọn;
 * ở chế độ `error` tự gắn `accessibilityRole="alert"` và nhãn mặc định "Thử lại" nếu có `onAction`.
 */
export function FeedbackState({
  mode,
  title,
  description,
  icon,
  actionLabel,
  onAction,
  actionLoading = false,
}: FeedbackStateProps) {
  const resolvedIcon: AppIconName = icon ?? (mode === 'error' ? 'warning' : 'info');
  const resolvedActionLabel = actionLabel ?? (mode === 'error' && onAction ? 'Thử lại' : undefined);

  return (
    <View
      accessibilityLiveRegion={mode === 'loading' ? 'polite' : undefined}
      accessibilityRole={mode === 'error' ? 'alert' : undefined}
      style={styles.container}
    >
      {mode === 'loading' ? (
        <ActivityIndicator color={colors.primary} size="large" />
      ) : (
        <View style={[styles.iconCircle, mode === 'error' ? styles.errorCircle : null]}>
          <AppIcon
            name={resolvedIcon}
            size={28}
            tone={mode === 'error' ? 'error' : 'primary'}
          />
        </View>
      )}
      <AppText style={styles.centerText} variant="sectionTitle">
        {title}
      </AppText>
      {description ? (
        <AppText style={styles.centerText} tone="secondary" variant="secondary">
          {description}
        </AppText>
      ) : null}
      {resolvedActionLabel && onAction ? (
        <View style={styles.actionWrap}>
          <AppButton
            label={resolvedActionLabel}
            loading={actionLoading}
            onPress={onAction}
            variant={mode === 'error' ? 'primary' : 'secondary'}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    gap: spacing.sm,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xxl,
  },
  iconCircle: {
    alignItems: 'center',
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
    borderRadius: 28,
    borderWidth: sizes.borderWidth,
    height: 56,
    justifyContent: 'center',
    width: 56,
  },
  errorCircle: {
    backgroundColor: colors.errorSurface,
    borderColor: colors.errorBorder,
  },
  centerText: {
    textAlign: 'center',
  },
  actionWrap: {
    marginTop: spacing.xs,
  },
});

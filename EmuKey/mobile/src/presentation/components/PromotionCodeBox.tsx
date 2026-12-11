// Domain component khung nhập và áp dụng mã khuyến mãi trong luồng thanh toán thuộc tầng presentation.
import { StyleSheet, TextInput, View } from 'react-native';

import type { MobilePromotionQuote } from '../../infrastructure/api/client';
import { formatVnd } from '../formatters';
import { colors, radius, sizes, spacing, typography } from '../theme/tokens';
import { AppButton } from './ui/AppButton';
import { AppText } from './ui/AppText';
import { InlineNotice } from './ui/InlineNotice';
import { StatusBadge } from './ui/StatusBadge';
import { SurfaceCard } from './ui/SurfaceCard';

export interface PromotionCodeBoxProps {
  readonly code: string;
  readonly onChangeCode: (value: string) => void;
  readonly onApply: () => void;
  readonly onRemove: () => void;
  readonly quote: MobilePromotionQuote | null;
  readonly applying: boolean;
  readonly error: string | null;
  readonly disabled?: boolean;
}

/**
 * Cho phép nhập mã khuyến mãi (tự viết hoa, tắt auto-correct), gửi áp dụng hoặc gỡ mã
 * và hiển thị bảng bóc tách giá gốc – giảm giá – cần thanh toán khi có `quote`.
 */
export function PromotionCodeBox({
  code,
  onChangeCode,
  onApply,
  onRemove,
  quote,
  applying,
  error,
  disabled = false,
}: PromotionCodeBoxProps) {
  const canApply = !disabled && !applying && code.trim().length > 0;

  return (
    <SurfaceCard>
      <AppText tone="secondary" variant="secondarySemibold">
        Mã khuyến mãi
      </AppText>

      <View style={styles.inputRow}>
        <TextInput
          accessibilityLabel="Mã khuyến mãi"
          autoCapitalize="characters"
          autoCorrect={false}
          cursorColor={colors.primary}
          editable={!disabled && !applying}
          onChangeText={onChangeCode}
          onSubmitEditing={() => {
            if (canApply) onApply();
          }}
          placeholder="Nhập mã khuyến mãi"
          placeholderTextColor={colors.muted}
          returnKeyType="done"
          selectionColor={colors.primary}
          style={[
            styles.input,
            error ? styles.inputError : null,
            disabled ? styles.inputDisabled : null,
          ]}
          value={code}
        />
        <AppButton
          disabled={!canApply}
          label="Áp dụng"
          loading={applying}
          onPress={onApply}
          variant="secondary"
        />
      </View>

      {error ? <InlineNotice message={error} tone="error" /> : null}

      {quote ? (
        <View style={styles.appliedBox}>
          <View style={styles.appliedHeader}>
            <View style={styles.appliedMeta}>
              <StatusBadge label={quote.code} tone="success" />
              <AppText tone="secondary" variant="secondary">
                {quote.promotion.name}
              </AppText>
            </View>
            <AppButton
              disabled={disabled || applying}
              label="Gỡ mã"
              onPress={onRemove}
              variant="tertiary"
            />
          </View>

          <View style={styles.breakdown}>
            <View style={styles.priceRow}>
              <AppText tone="secondary" variant="secondary">
                Giá gốc
              </AppText>
              <AppText style={styles.strikethrough} tone="muted" variant="secondary">
                {formatVnd(quote.listPriceVnd)}
              </AppText>
            </View>
            <View style={styles.priceRow}>
              <AppText tone="secondary" variant="secondary">
                Giảm giá
              </AppText>
              <AppText tone="success" variant="secondarySemibold">
                -{formatVnd(quote.discountVnd)}
              </AppText>
            </View>
            <View style={[styles.priceRow, styles.payableRow]}>
              <AppText variant="bodySemibold">Cần thanh toán</AppText>
              <AppText tone="primaryText" variant="priceCard">
                {formatVnd(quote.payableVnd)}
              </AppText>
            </View>
          </View>
        </View>
      ) : null}
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  inputRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.xs,
  },
  input: {
    ...typography.body,
    backgroundColor: colors.surface,
    borderColor: colors.control,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    color: colors.text,
    flex: 1,
    minHeight: sizes.controlHeight,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  inputError: {
    borderColor: colors.errorText,
  },
  inputDisabled: {
    backgroundColor: colors.surfaceDisabled,
    borderColor: colors.disabledBorder,
    color: colors.textDisabled,
  },
  appliedBox: {
    backgroundColor: colors.successSurface,
    borderColor: colors.successBorder,
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    gap: spacing.sm,
    padding: spacing.sm,
  },
  appliedHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
  },
  appliedMeta: {
    alignItems: 'center',
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    minWidth: 140,
  },
  breakdown: {
    borderTopColor: colors.successBorder,
    borderTopWidth: sizes.borderWidth,
    gap: spacing.xs,
    paddingTop: spacing.xs,
  },
  priceRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  payableRow: {
    borderTopColor: colors.successBorder,
    borderTopWidth: sizes.borderWidth,
    paddingTop: spacing.xs,
  },
  strikethrough: {
    textDecorationLine: 'line-through',
  },
});

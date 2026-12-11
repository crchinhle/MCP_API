// Component chọn bộ lọc dạng bottom sheet trong tầng presentation,
// hỗ trợ chọn đơn theo kiểu radio và đặt lại giá trị mặc định.
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, sizes, spacing } from '../theme/tokens';
import { AppButton } from './ui/AppButton';
import { AppIcon } from './ui/AppIcon';
import { AppText } from './ui/AppText';

export interface FilterOption {
  readonly value: string;
  readonly label: string;
}

export interface FilterSheetProps {
  readonly visible: boolean;
  readonly title: string;
  readonly options: readonly FilterOption[];
  readonly selectedValue: string;
  readonly onSelect: (value: string) => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}

/**
 * Hiển thị `Modal` trượt từ đáy màn hình chứa danh sách tùy chọn lọc cuộn được;
 * khi chọn một mục hoặc bấm "Đặt lại" sẽ gọi callback tương ứng rồi tự đóng sheet.
 */
export function FilterSheet({
  visible,
  title,
  options,
  selectedValue,
  onSelect,
  onReset,
  onClose,
}: FilterSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      transparent
      visible={visible}
    >
      <Pressable accessibilityRole="none" onPress={onClose} style={styles.backdrop}>
        <Pressable
          onPress={() => undefined}
          style={[styles.sheet, { paddingBottom: spacing.md + insets.bottom }]}
        >
          <View style={styles.header}>
            <AppText accessibilityRole="header" variant="sectionTitle">
              {title}
            </AppText>
            <Pressable
              accessibilityLabel="Đóng bộ lọc"
              accessibilityRole="button"
              android_ripple={{ color: colors.subtle }}
              onPress={onClose}
              style={({ pressed }) => [styles.closeBtn, pressed ? styles.pressed : null]}
            >
              <AppIcon name="close" size={sizes.iconMd} tone="secondary" />
            </Pressable>
          </View>
          <ScrollView style={styles.optionsList}>
            {options.map((option) => {
              const selected = option.value === selectedValue;
              return (
                <Pressable
                  key={option.value}
                  accessibilityLabel={option.label}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  android_ripple={{ color: colors.subtle }}
                  onPress={() => {
                    onSelect(option.value);
                    onClose();
                  }}
                  style={({ pressed }) => [
                    styles.optionRow,
                    selected ? styles.optionSelected : null,
                    pressed && !selected ? styles.pressed : null,
                  ]}
                >
                  <AppText
                    tone={selected ? 'primaryText' : 'default'}
                    variant={selected ? 'bodySemibold' : 'body'}
                  >
                    {option.label}
                  </AppText>
                  {selected ? (
                    <AppIcon name="check" size={sizes.iconSm} tone="primaryText" />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.footer}>
            <AppButton
              label="Đặt lại"
              onPress={() => {
                onReset();
                onClose();
              }}
              style={styles.footerBtn}
              variant="secondary"
            />
            <AppButton
              label="Đóng"
              onPress={onClose}
              style={styles.footerBtn}
              variant="primary"
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    backgroundColor: colors.overlayBackdrop,
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    gap: spacing.md,
    maxHeight: '75%',
    padding: spacing.md,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  closeBtn: {
    alignItems: 'center',
    borderRadius: radius.pill,
    justifyContent: 'center',
    minHeight: sizes.minHitTarget,
    minWidth: sizes.minHitTarget,
    overflow: 'hidden',
  },
  optionsList: {
    flexGrow: 0,
  },
  optionRow: {
    alignItems: 'center',
    borderColor: 'transparent',
    borderRadius: radius.control,
    borderWidth: sizes.borderWidth,
    flexDirection: 'row',
    justifyContent: 'space-between',
    minHeight: sizes.minHitTarget,
    overflow: 'hidden',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  optionSelected: {
    backgroundColor: colors.primarySurface,
    borderColor: colors.primaryBorder,
  },
  pressed: {
    backgroundColor: colors.subtle,
  },
  footer: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  footerBtn: {
    flex: 1,
  },
});

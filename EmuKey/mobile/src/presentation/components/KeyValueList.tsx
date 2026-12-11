// Component trình bày danh sách cặp nhãn – giá trị trong tầng presentation,
// hỗ trợ nền tối (`inverse`) và kiểu chữ monospace cho mã kỹ thuật.
import { StyleSheet, View } from 'react-native';

import { colors, sizes, spacing } from '../theme/tokens';
import { AppText } from './ui/AppText';

export interface KeyValueRow {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

export interface KeyValueListProps {
  readonly rows: readonly KeyValueRow[];
  readonly inverse?: boolean;
}

/**
 * Render các dòng nhãn – giá trị ngăn cách bằng đường kẻ từ dòng thứ hai trở đi;
 * bật `selectable` trên phần giá trị để người dùng bôi đen sao chép mã đơn hoặc key.
 */
export function KeyValueList({ rows, inverse = false }: KeyValueListProps) {
  if (!rows.length) return null;

  return (
    <View style={styles.container}>
      {rows.map((row, index) => (
        <View
          key={`${row.label}-${index}`}
          style={[
            styles.row,
            index > 0 ? (inverse ? styles.rowDividerInverse : styles.rowDivider) : null,
          ]}
        >
          <AppText tone={inverse ? 'inverseMuted' : 'muted'} variant="secondary">
            {row.label}
          </AppText>
          <AppText
            selectable
            tone={inverse ? 'inverse' : 'default'}
            variant={row.mono ? 'mono' : 'bodySemibold'}
          >
            {row.value}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.xs,
  },
  row: {
    gap: spacing.xxs,
    paddingVertical: spacing.xxs,
  },
  rowDivider: {
    borderTopColor: colors.border,
    borderTopWidth: sizes.borderWidth,
    paddingTop: spacing.xs,
  },
  rowDividerInverse: {
    borderTopColor: colors.inverseBorder,
    borderTopWidth: sizes.borderWidth,
    paddingTop: spacing.xs,
  },
});

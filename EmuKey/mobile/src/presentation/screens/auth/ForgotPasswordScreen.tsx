/**
 * Màn hình quên mật khẩu trong tầng presentation: nhận email tài khoản và gửi
 * yêu cầu nhận liên kết đặt lại mật khẩu.
 */
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { forgotPassword } from '../../../infrastructure/api/client';
import { AppHeader } from '../../components/layout/AppHeader';
import { Screen } from '../../components/layout/Screen';
import { AppButton } from '../../components/ui/AppButton';
import { AppText } from '../../components/ui/AppText';
import { FormField } from '../../components/ui/FormField';
import { InlineNotice } from '../../components/ui/InlineNotice';
import { SurfaceCard } from '../../components/ui/SurfaceCard';
import { spacing } from '../../theme/tokens';

export interface ForgotPasswordScreenProps {
  readonly onBack: () => void;
}

/**
 * Hiển thị biểu mẫu yêu cầu đặt lại mật khẩu, gọi API `forgotPassword`
 * và hiển thị phản hồi trung lập để tránh tiết lộ email có tồn tại hay không.
 */
export function ForgotPasswordScreen({ onBack }: ForgotPasswordScreenProps) {
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (pending || !email.trim()) return;
    setPending(true);
    setError(null);
    try {
      await forgotPassword(email);
      setSent(true);
    } catch {
      setError('Không thể gửi yêu cầu. Vui lòng thử lại sau.');
    } finally {
      setPending(false);
    }
  };

  return (
    <Screen
      contentContainerStyle={styles.scrollContent}
      edges={['bottom']}
      header={<AppHeader onBack={onBack} title="Quên mật khẩu" />}
      keyboardAware
      keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 0}
    >
      <View style={styles.brandBlock}>
        <AppText tone="primary" variant="brandWordmark">
          EmuKey
        </AppText>
      </View>

      <SurfaceCard>
        <AppText tone="secondary" variant="body">
          Nhập email tài khoản. Nếu email hợp lệ, hướng dẫn đặt lại mật khẩu sẽ được gửi qua email.
        </AppText>
        <FormField
          autoCapitalize="none"
          autoComplete="email"
          editable={!pending}
          keyboardType="email-address"
          label="Email"
          onChangeText={(next) => {
            setEmail(next);
            // Xóa thông báo cũ khi người dùng sửa email để tránh nhầm với kết quả của lần gửi trước.
            if (sent) setSent(false);
            if (error) setError(null);
          }}
          placeholder="ban@example.com"
          value={email}
        />
        {error ? <InlineNotice message={error} tone="error" /> : null}
        {sent ? (
          <InlineNotice
            message="Nếu email hợp lệ, hướng dẫn đặt lại mật khẩu đã được gửi."
            tone="success"
          />
        ) : null}
        <AppButton
          disabled={!email.trim()}
          fullWidth
          label="Gửi hướng dẫn"
          loading={pending}
          onPress={() => void submit()}
          size="large"
        />
        <AppButton
          disabled={pending}
          fullWidth
          label="Quay lại đăng nhập"
          onPress={onBack}
          variant="tertiary"
        />
      </SurfaceCard>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingBottom: spacing.xl,
  },
  brandBlock: {
    gap: spacing.xxs,
  },
});

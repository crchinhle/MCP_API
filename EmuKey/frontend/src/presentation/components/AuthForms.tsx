/**
 * Tầng presentation: Tập hợp các biểu mẫu xác thực người dùng (đăng nhập, đăng ký,
 * quên mật khẩu, đặt lại mật khẩu) kèm quy tắc kiểm tra mật khẩu và ánh xạ lỗi từ API.
 */
import { LockOutlined, MailOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Select } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import type { AuthUser, RegisterInput } from '../../application/auth/authContext';
import { LoadingOverlay } from './WorkspacePrimitives';

export type AuthMode =
  | 'forgot'
  | 'licensing-action'
  | 'login'
  | 'register'
  | 'reset'
  | 'verify'
  | 'provider-invite';

const emailRules = [
  { message: 'Vui lòng nhập email.', required: true },
  { message: 'Email chưa đúng định dạng.', type: 'email' as const },
];

// Quy tắc độ phức tạp mật khẩu bắt buộc: đủ 4 nhóm ký tự (hoa, thường, số, ký tự đặc biệt).
export const passwordComplexityRule = {
  message: 'Mật khẩu phải có ít nhất 1 chữ hoa, 1 chữ thường, 1 số và 1 ký tự đặc biệt.',
  pattern: /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).+$/,
};

/**
 * Biểu mẫu đăng nhập bằng email và mật khẩu.
 * Gọi `onLogin`, chuyển tiếp `AuthUser` cho `onSuccess`, và dịch các mã lỗi bảo mật
 * (`EMAIL_NOT_VERIFIED`, `ACCOUNT_LOCKED`, HTTP `429` rate limit) sang thông báo rõ ràng.
 */
export function LoginForm({
  onForgotPassword,
  onLogin,
  onSuccess,
  submitLabel = 'Đăng nhập',
}: {
  readonly onForgotPassword: () => void;
  readonly onLogin: (email: string, password: string) => Promise<AuthUser>;
  readonly onSuccess: (user: AuthUser) => void;
  readonly submitLabel?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  return (
    <Form
      className="pub-auth-form auth-login-form"
      layout="vertical"
      validateTrigger="onBlur"
      onFinish={(values: { email: string; password: string }) => {
        setLoading(true);
        setError(null);
        void onLogin(values.email, values.password)
          .then((user) => onSuccess(user))
          .catch((cause: unknown) => {
            const err = cause as {
              code?: string;
              status?: number;
              message?: string;
              retryAfterSeconds?: number;
            };
            // Ánh xạ mã lỗi/HTTP status đặc thù từ backend thành hướng dẫn cụ thể cho người dùng.
            const message =
              err.code === 'EMAIL_NOT_VERIFIED'
                ? 'Email chưa được xác minh. Hãy kiểm tra hộp thư hoặc yêu cầu gửi lại email xác minh.'
                : err.code === 'ACCOUNT_LOCKED'
                  ? 'Tài khoản đang bị khóa tạm thời. Vui lòng thử lại sau.'
                  : err.status === 429
                    ? `Bạn thử quá nhiều lần. Vui lòng thử lại sau ${err.retryAfterSeconds ?? 60} giây.`
                    : err.message || 'Không thể đăng nhập. Vui lòng kiểm tra thông tin và thử lại.';
            setError(message);
          })
          .finally(() => setLoading(false));
      }}
    >
      {error ? (
        <Alert className="pub-auth-alert auth-login-error" role="alert" showIcon title={error} type="error" />
      ) : null}

      <Form.Item label="Email" name="email" rules={emailRules}>
        <Input
          autoComplete="email"
          inputMode="email"
          placeholder="ten@congty.vn"
          prefix={<MailOutlined aria-hidden="true" />}
        />
      </Form.Item>

      <Form.Item
        label="Mật khẩu"
        name="password"
        rules={[
          { message: 'Vui lòng nhập mật khẩu.', required: true },
          { message: 'Mật khẩu cần có ít nhất 8 ký tự.', min: 8 },
          passwordComplexityRule,
        ]}
      >
        <Input.Password
          autoComplete="current-password"
          placeholder="Nhập mật khẩu"
          prefix={<LockOutlined aria-hidden="true" />}
        />
      </Form.Item>

      <div className="pub-auth-forgot auth-forgot">
        <Button onClick={onForgotPassword} type="link">
          Quên mật khẩu?
        </Button>
      </div>

      <Button block disabled={loading} htmlType="submit" loading={loading} size="large" type="primary">
        {submitLabel}
      </Button>
      <LoadingOverlay active={loading} label="Đang xử lý yêu cầu" />
    </Form>
  );
}

/**
 * Biểu mẫu đăng ký tài khoản khách hàng mới (cá nhân, học sinh/sinh viên hoặc doanh nghiệp).
 * Kiểm tra khớp mật khẩu xác nhận trước khi gọi `onRegister`, sau đó báo `onRegistered(email)`.
 */
export function RegisterForm({
  onRegister,
  onRegistered,
}: {
  readonly onRegister: (input: RegisterInput) => Promise<void>;
  readonly onRegistered: (email: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  return (
    <Form
      className="pub-auth-form"
      initialValues={{ customerType: 'INDIVIDUAL' }}
      layout="vertical"
      onFinish={(values: RegisterInput & { passwordConfirmation: string }) => {
        setLoading(true);
        setError(null);
        void onRegister(values)
          .then(() => onRegistered(values.email))
          .catch(() => setError('Không thể tạo tài khoản. Email có thể đã được sử dụng.'))
          .finally(() => setLoading(false));
      }}
    >
      {error ? (
      <Alert className="pub-auth-alert" title={error} role="alert" showIcon type="error" />
      ) : null}

      <div className="pub-auth-field-row">
        <Form.Item label="Họ và tên" name="displayName" rules={[{ required: true }, { max: 255 }]}>
          <Input autoComplete="name" placeholder="Nguyễn Văn A" />
        </Form.Item>
        <Form.Item label="Loại khách hàng" name="customerType" rules={[{ required: true }]}>
          <Select
            options={[
              { label: 'Cá nhân', value: 'INDIVIDUAL' },
              { label: 'Học sinh / sinh viên', value: 'STUDENT' },
              { label: 'Doanh nghiệp', value: 'BUSINESS' },
            ]}
          />
        </Form.Item>
      </div>

      <Form.Item label="Email" name="email" rules={emailRules}>
        <Input
          autoComplete="email"
          inputMode="email"
          placeholder="ten@congty.vn"
          prefix={<MailOutlined aria-hidden="true" />}
        />
      </Form.Item>

      <Form.Item
        extra="Tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt."
        label="Mật khẩu"
        name="password"
        rules={[{ required: true }, { min: 8 }, passwordComplexityRule]}
      >
        <Input.Password autoComplete="new-password" placeholder="Tạo mật khẩu" prefix={<LockOutlined aria-hidden="true" />} />
      </Form.Item>

      <Form.Item
        dependencies={['password']}
        label="Xác nhận mật khẩu"
        name="passwordConfirmation"
        rules={[
          { required: true },
          ({ getFieldValue }) => ({
            validator(_, value) {
              return !value || getFieldValue('password') === value
                ? Promise.resolve()
                : Promise.reject(new Error('Mật khẩu xác nhận không khớp.'));
            },
          }),
        ]}
      >
        <Input.Password autoComplete="new-password" placeholder="Nhập lại mật khẩu" prefix={<LockOutlined aria-hidden="true" />} />
      </Form.Item>

      <Button block disabled={loading} htmlType="submit" loading={loading} size="large" type="primary">
        Tạo tài khoản
      </Button>
      <LoadingOverlay active={loading} label="Đang xử lý yêu cầu: Tạo tài khoản" />
    </Form>
  );
}

/**
 * Biểu mẫu yêu cầu gửi email đặt lại mật khẩu.
 * Luôn hiển thị thông báo trung lập sau khi gửi để tránh lộ thông tin email có tồn tại trong hệ thống hay không.
 */
export function ForgotPasswordForm({
  onForgotPassword,
}: {
  readonly onForgotPassword: (email: string) => Promise<void>;
}) {
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (submitted) {
    return (
      <Alert
        title="Nếu email hợp lệ, hướng dẫn đặt lại mật khẩu đã được gửi."
        showIcon
        type="info"
      />
    );
  }

  return (
    <Form
      className="pub-auth-form"
      layout="vertical"
      onFinish={(values: { email: string }) => {
        setLoading(true);
        setError(null);
        void onForgotPassword(values.email)
          .then(() => setSubmitted(true))
          .catch(() => setError('Không thể gửi yêu cầu lúc này.'))
          .finally(() => setLoading(false));
      }}
    >
      {error ? (
      <Alert className="pub-auth-alert" title={error} role="alert" showIcon type="error" />
      ) : null}

      <Form.Item label="Email" name="email" rules={emailRules}>
        <Input
          autoComplete="email"
          inputMode="email"
          placeholder="ten@congty.vn"
          prefix={<MailOutlined aria-hidden="true" />}
        />
      </Form.Item>

      <Button block disabled={loading} htmlType="submit" loading={loading} size="large" type="primary">
        Gửi hướng dẫn
      </Button>
      <LoadingOverlay active={loading} label="Đang xử lý yêu cầu: Gửi hướng dẫn" />
    </Form>
  );
}

/**
 * Biểu mẫu đặt lại mật khẩu mới bằng token xác nhận (lấy từ liên kết email hoặc nhập tay).
 * Yêu cầu mật khẩu mới tối thiểu 12 ký tự và cung cấp nút yêu cầu liên kết mới nếu token hết hạn.
 */
export function ResetPasswordForm({
  onRequestNewLink,
  onResetPassword,
  token = '',
}: {
  readonly onRequestNewLink: () => void;
  readonly onResetPassword: (token: string, password: string) => Promise<void>;
  readonly token?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  if (submitted) {
    return (
      <Alert
        description={<Link to="/auth">Đăng nhập bằng mật khẩu mới</Link>}
        showIcon
        title="Đã đặt lại mật khẩu"
        type="success"
      />
    );
  }

  return (
    <Form
      className="pub-auth-form"
      initialValues={{ token }}
      layout="vertical"
      onFinish={(values: { password: string; passwordConfirmation: string }) => {
        setLoading(true);
        setError(null);
        void onResetPassword(token, values.password)
          .then(() => setSubmitted(true))
          .catch(() =>
            setError('Mã đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Hãy yêu cầu liên kết mới.'),
          )
          .finally(() => setLoading(false));
      }}
    >
      {error ? (
        <Alert
          action={
            <Button onClick={onRequestNewLink} size="small" type="link">
              Yêu cầu liên kết mới
            </Button>
          }
          className="pub-auth-alert"
          message={error}
          role="alert"
          showIcon
          type="error"
        />
      ) : null}

      {/* Ẩn trường nhập mã nếu `token` đã được truyền sẵn từ query string của liên kết email. */}
      <Form.Item
        hidden={Boolean(token)}
        label="Mã đặt lại mật khẩu"
        name="token"
        rules={[{ required: true }]}
      >
        <Input autoComplete="one-time-code" placeholder="Nhập mã xác nhận từ email" />
      </Form.Item>

      <Form.Item
        extra="Mật khẩu mới cần ít nhất 12 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt."
        label="Mật khẩu mới"
        name="password"
        rules={[{ required: true }, { min: 12 }, passwordComplexityRule]}
      >
        <Input.Password autoComplete="new-password" placeholder="Nhập mật khẩu mới" prefix={<LockOutlined aria-hidden="true" />} />
      </Form.Item>

      <Form.Item
        dependencies={['password']}
        label="Xác nhận mật khẩu mới"
        name="passwordConfirmation"
        rules={[
          { required: true },
          ({ getFieldValue }) => ({
            validator(_, value) {
              return !value || getFieldValue('password') === value
                ? Promise.resolve()
                : Promise.reject(new Error('Mật khẩu xác nhận không khớp.'));
            },
          }),
        ]}
      >
        <Input.Password
          autoComplete="new-password"
          placeholder="Nhập lại mật khẩu mới"
          prefix={<LockOutlined aria-hidden="true" />}
        />
      </Form.Item>

      <Button block disabled={loading} htmlType="submit" loading={loading} size="large" type="primary">
        Đặt lại mật khẩu
      </Button>
      <LoadingOverlay active={loading} label="Đang xử lý yêu cầu: Đặt lại mật khẩu" />
    </Form>
  );
}

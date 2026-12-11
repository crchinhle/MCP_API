/**
 * Form kích hoạt tài khoản nhà cung cấp từ liên kết lời mời trong tầng presentation.
 * Xác thực token lời mời, thu thập thông tin hồ sơ/mật khẩu và hoàn tất tạo tài khoản.
 */
import { BankOutlined, LockOutlined, MailOutlined, UserOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input } from 'antd';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { ApiRequestError, describeApiError, requestJson } from '../../application/auth/authContext';
import type { AcceptProviderInvitationDto, ProviderInvitationPreviewDto } from '../../infrastructure/api/generated';
import { ErrorState, FormActions, FormSection, LoadingState } from './WorkspacePrimitives';
import { passwordComplexityRule } from './AuthForms';

type RecipientProfile = Pick<AcceptProviderInvitationDto, 'displayName' | 'organizationName' | 'password'>;

/**
 * Form chấp nhận lời mời trở thành nhà cung cấp.
 * Gọi API kiểm tra token lời mời, gửi thông tin kích hoạt và gọi `onActivated`/`onLogin` khi hoàn tất.
 */
export function AcceptProviderInvitationForm({ token, onLogin, onActivated }: { readonly token: string; readonly onLogin: () => Promise<void>; readonly onActivated: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [completedToken, setCompletedToken] = useState<string>();
  // Dùng ref khóa submit đồng bộ để chặn double-click trước khi state loading kịp re-render.
  const submitting = useRef(false);
  // Kiểm tra nhanh định dạng token base64url 43 ký tự (256-bit) để tránh gọi API inspect với chuỗi sai.
  const validFormat = /^[A-Za-z0-9_-]{43}$/.test(token);
  // Tắt query inspect sau khi token này đã kích hoạt xong để không báo lỗi token đã sử dụng.
  const invitation = useQuery({
    queryKey: ['identity', 'provider-invitation-preview', token],
    enabled: validFormat && completedToken !== token,
    retry: false,
    staleTime: 60_000,
    queryFn: () => requestJson<ProviderInvitationPreviewDto>('/auth/provider-invitations/inspect', { method: 'POST', body: JSON.stringify({ token }) }),
  });
  if (completedToken && (!token || completedToken === token)) return <div className="provider-onboarding-success">
    <Alert showIcon type="success" title="Tài khoản nhà cung cấp đã được tạo. Bạn có thể đăng nhập." />
    <Button block type="primary" loading={loading} onClick={() => {
      if (submitting.current) return;
      submitting.current = true; setLoading(true); setError(null);
      void onLogin().catch((cause: unknown) => setError(describeApiError(cause, 'Không thể chuyển sang đăng nhập. Vui lòng thử lại.'))).finally(() => { submitting.current = false; setLoading(false); });
    }}>Đăng nhập</Button>
    {error ? <ErrorState message="" title={error} /> : null}
  </div>;
  if (!validFormat) return <ErrorState title="Liên kết mời không hợp lệ." message="Vui lòng liên hệ quản trị hệ thống để được gửi lại lời mời." />;
  if (invitation.isPending) return <LoadingState variant="form" label="Đang kiểm tra lời mời" rows={3} />;
  if (invitation.isError) {
    const invalid = invitation.error instanceof ApiRequestError && invitation.error.code === 'INVALID_OR_EXPIRED_INVITATION';
    return <ErrorState title={invalid ? 'Lời mời không hợp lệ, đã hết hạn hoặc đã được sử dụng.' : 'Không thể kiểm tra lời mời.'} message={invalid ? 'Vui lòng liên hệ quản trị hệ thống để nhận lời mời mới.' : describeApiError(invitation.error, 'Vui lòng thử lại.')} action={!invalid ? <Button loading={invitation.isFetching} onClick={() => void invitation.refetch()}>Thử lại</Button> : undefined} />;
  }
  return <Form key={token} className="pub-auth-form provider-onboarding" name="accept-provider-invitation" layout="vertical" disabled={loading} onFinish={(values: RecipientProfile) => {
    if (submitting.current) return;
    submitting.current = true; setLoading(true); setError(null);
    void requestJson('/auth/provider-invitations/accept', { method: 'POST', body: JSON.stringify({ token, password: values.password, displayName: values.displayName.trim(), organizationName: values.organizationName.trim() }) })
      .then(() => { setCompletedToken(token); onActivated(); })
      .catch((cause: unknown) => setError(cause instanceof ApiRequestError && cause.code === 'INVALID_OR_EXPIRED_INVITATION'
        ? 'Lời mời đã hết hạn hoặc đã được sử dụng. Vui lòng liên hệ quản trị hệ thống để nhận lời mời mới.'
        : describeApiError(cause, 'Không thể hoàn tất đăng ký. Vui lòng thử lại.')))
      .finally(() => { submitting.current = false; setLoading(false); });
  }}>
    {error ? <ErrorState message="" title={error} /> : null}
    <FormSection title="Thông tin cá nhân">
      <Form.Item label="Email" htmlFor="provider-invitation-email"><Input id="provider-invitation-email" readOnly value={invitation.data.email} autoComplete="email" prefix={<MailOutlined aria-hidden="true" />} /></Form.Item>
      <Form.Item label="Tên người đại diện" name="displayName" normalize={(value: string) => value.trimStart()} rules={[{ required: true, whitespace: true, max: 255, message: 'Nhập tên người đại diện, tối đa 255 ký tự.' }]}><Input autoComplete="name" maxLength={255} prefix={<UserOutlined aria-hidden="true" />} /></Form.Item>
    </FormSection>
    <FormSection title="Thông tin tổ chức">
      <Form.Item label="Tên tổ chức" name="organizationName" normalize={(value: string) => value.trimStart()} rules={[{ required: true, whitespace: true, max: 255, message: 'Nhập tên tổ chức, tối đa 255 ký tự.' }]}><Input autoComplete="organization" maxLength={255} prefix={<BankOutlined aria-hidden="true" />} /></Form.Item>
    </FormSection>
    <FormSection title="Bảo mật tài khoản">
      <Form.Item label="Mật khẩu" name="password" extra="12–128 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt." rules={[{ required: true, min: 12, max: 128 }, passwordComplexityRule]}><Input.Password autoComplete="new-password" maxLength={128} prefix={<LockOutlined aria-hidden="true" />} /></Form.Item>
      <Form.Item label="Xác nhận mật khẩu" name="passwordConfirmation" dependencies={['password']} rules={[{ required: true }, ({ getFieldValue }) => ({ validator: (_, value) => !value || value === getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error('Mật khẩu xác nhận không khớp.')) })]}><Input.Password autoComplete="new-password" maxLength={128} prefix={<LockOutlined aria-hidden="true" />} /></Form.Item>
    </FormSection>
    <FormActions><Button block htmlType="submit" type="primary" loading={loading}>Hoàn tất đăng ký</Button></FormActions>
  </Form>;
}

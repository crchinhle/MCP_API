/**
 * Màn hình hồ sơ tài khoản dùng chung cho mọi vai trò trong tầng presentation.
 * Cho phép cập nhật thông tin liên hệ và đổi mật khẩu bảo mật.
 */
import { LockOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal } from 'antd';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  describeApiError,
  requestJson,
  type ProfileInput,
  useAuth,
} from '../../application/auth/authContext';
import { roleHomePath } from '../../domain/workspace';
import { roleDisplayLabels, type AppShellRole } from '../components/AppShell';
import {
  FormActions,
  FormSection,
  KeyValueList,
  LoadingOverlay,
  PageHeader,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';

// Same role names as the App Shell account footer.
const roleLabels: Record<string, string> = roleDisplayLabels;

// Breadcrumb root = the label of the role's home item in the sidebar.
const breadcrumbRootLabels: Record<AppShellRole, string> = {
  CUSTOMER: 'Tổng quan',
  PROVIDER_ADMIN: 'Tổng quan',
  SUPPORT_STAFF: 'Hàng đợi',
  SYSTEM_ADMIN: 'Tổng quan',
};

// Quy tắc kiểm tra độ mạnh mật khẩu đồng bộ với chính sách bảo mật phía backend.
const strongPasswordRules = [
  { min: 12, message: 'Mật khẩu phải có ít nhất 12 ký tự.' },
  { max: 128, message: 'Mật khẩu không được quá 128 ký tự.' },
  {
    pattern: /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).+$/,
    message: 'Mật khẩu phải có ít nhất 1 chữ hoa, 1 chữ thường, 1 số và 1 ký tự đặc biệt.',
  },
];

/**
 * Hiển thị và cập nhật hồ sơ cá nhân, đồng thời hỗ trợ modal đổi mật khẩu.
 * Tác dụng phụ: gọi `updateProfile` để cập nhật ngữ cảnh auth, và gọi `PUT /auth/password` rồi `logout` sau khi đổi mật khẩu.
 */
export function AccountProfileScreen() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { logout, updateProfile, user } = useAuth();
  const [form] = Form.useForm<ProfileInput>();
  const profileValues = Form.useWatch([], form);
  const [passwordForm] = Form.useForm<{ currentPassword: string; password: string; confirm: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(searchParams.get('password') === 'change');

  // Hỗ trợ deep-link `?password=change` để mở sẵn modal đổi mật khẩu, rồi xóa param bằng `replace` tránh mở lại khi tải lại trang.
  useEffect(() => {
    if (searchParams.get('password') === 'change') {
      setPasswordOpen(true);
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('password');
          return next;
        },
        { replace: true },
      );
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    form.setFieldsValue({
      address: user?.address ?? '',
      displayName: user?.displayName ?? '',
      organizationName: user?.organizationName ?? '',
      phone: user?.phone ?? '',
    });
  }, [form, user]);

  if (!user) return null;

  const isSystem = user.role === 'SYSTEM_ADMIN';
  // So sánh từng trường sau khi trim để khóa nút Lưu khi SYSTEM_ADMIN chưa thực sự thay đổi dữ liệu.
  const dirty = (
    ['displayName', 'phone', 'address', ...(user.role === 'PROVIDER_ADMIN' ? ['organizationName'] : [])] as (keyof ProfileInput)[]
  ).some((key) => (profileValues?.[key] ?? '').trim() !== (user[key] ?? '').trim());

  const statusLabel =
    (
      {
        ACTIVE: 'Đang hoạt động',
        LOCKED: 'Đã khóa',
        DISABLED: 'Đã vô hiệu hóa',
        PENDING_EMAIL_VERIFICATION: 'Chờ xác minh email',
      } as Record<string, string>
    )[user.status] ?? 'Chưa xác định';

  /** Gửi yêu cầu cập nhật hồ sơ cá nhân lên server và đồng bộ lại thông tin user trong auth context. */
  const submit = async (values: ProfileInput) => {
    if (isSystem && (!dirty || saving)) return;
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      await updateProfile({
        displayName: values.displayName.trim(),
        phone: values.phone?.trim() ?? '',
        address: values.address?.trim() ?? '',
        ...(user.role === 'PROVIDER_ADMIN'
          ? { organizationName: values.organizationName?.trim() ?? '' }
          : {}),
      });
      setSaved(true);
    } catch (cause) {
      setError(describeApiError(cause, 'Không thể cập nhật hồ sơ. Vui lòng thử lại.'));
    } finally {
      setSaving(false);
    }
  };

  /** Gửi yêu cầu đổi mật khẩu; sau khi thành công sẽ tự động đăng xuất để thu hồi phiên cũ. */
  const submitPassword = async (values: { currentPassword: string; password: string; confirm: string }) => {
    setPasswordError(null);
    setPasswordSaved(false);
    setPasswordSaving(true);
    try {
      await requestJson<void>('/auth/password', {
        body: JSON.stringify({ currentPassword: values.currentPassword, password: values.password }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PUT',
      });
      setPasswordSaved(true);
      setPasswordOpen(false);
      passwordForm.resetFields();
      // Đăng xuất ngay sau khi đổi mật khẩu vì phiên/token cũ không còn hợp lệ.
      await logout();
    } catch (cause) {
      setPasswordError(describeApiError(cause, 'Không thể đổi mật khẩu. Vui lòng thử lại.'));
    } finally {
      setPasswordSaving(false);
    }
  };

  return (
    <div className="account-profile-screen buyer-account-page" id="main-content" tabIndex={-1}>
      <PageHeader
        breadcrumb={[
          {
            label: breadcrumbRootLabels[user.role as AppShellRole] ?? 'Tổng quan',
            to: roleHomePath(user.role),
          },
          { label: 'Hồ sơ cá nhân' },
        ]}
        title="Hồ sơ tài khoản"
        description={
          isSystem
            ? 'Cập nhật thông tin cá nhân và quản lý bảo mật tài khoản quản trị.'
            : 'Quản lý thông tin liên hệ và bảo mật tài khoản của bạn.'
        }
      />

      <div className="account-profile-grid">
        <Section className="account-profile-form-section">
          <Form
            form={form}
            initialValues={{
              address: user.address ?? '',
              displayName: user.displayName,
              organizationName: user.organizationName ?? '',
              phone: user.phone ?? '',
            }}
            layout="vertical"
            onFinish={(values) => void submit(values)}
          >
            <FormSection
              className="account-profile-form-group"
              title="Thông tin hồ sơ"
              description={isSystem ? 'Cập nhật thông tin cá nhân và liên hệ.' : 'Cập nhật thông tin liên hệ.'}
            >
              <div className="account-profile-field-row">
                <Form.Item
                  label="Tên hiển thị"
                  name="displayName"
                  rules={[{ required: true, whitespace: true, message: 'Vui lòng nhập tên hiển thị.' }, { max: 255 }]}
                >
                  <Input autoComplete="name" />
                </Form.Item>
                <Form.Item label="Số điện thoại" name="phone" rules={[{ max: 30 }]}>
                  <Input autoComplete="tel" />
                </Form.Item>
              </div>
              <Form.Item label="Địa chỉ" name="address" rules={[{ max: 500 }]}>
                <Input.TextArea autoComplete="street-address" rows={3} />
              </Form.Item>
              {user.role === 'PROVIDER_ADMIN' ? (
                <Form.Item label="Tên tổ chức" name="organizationName" rules={[{ max: 255 }]}>
                  <Input autoComplete="organization" />
                </Form.Item>
              ) : null}
            </FormSection>

            {saved ? (
              <Alert className="account-profile-alert" showIcon type="success" title="Đã cập nhật hồ sơ." />
            ) : null}
            {error ? (
              <Alert className="account-profile-alert" showIcon role="alert" type="error" title={error} />
            ) : null}

            <FormActions className="account-profile-form-actions">
              <Button htmlType="submit" loading={saving} disabled={saving || (isSystem && !dirty)} type="primary">
                Lưu thay đổi
              </Button>
              <LoadingOverlay active={saving} label="Đang xử lý yêu cầu: Lưu thay đổi" />
            </FormActions>
          </Form>
        </Section>

        <aside className="account-profile-aside">
          <Section title="Tài khoản" className="account-profile-summary-card">
            <KeyValueList
              compact
              items={[
                {
                  key: 'email',
                  label: 'Email',
                  value: (
                    <span className="profile-field-email" title={user.email}>
                      {user.email}
                    </span>
                  ),
                },
                {
                  key: 'role',
                  label: 'Vai trò',
                  value: roleLabels[user.role] ?? 'Chưa xác định',
                },
                {
                  key: 'status',
                  label: 'Trạng thái',
                  value: (
                    <StatusChip tone={user.status === 'ACTIVE' ? 'success' : 'warning'}>
                      {statusLabel}
                    </StatusChip>
                  ),
                },
              ]}
            />
            <p className="account-profile-hint">
              Email và vai trò được bảo vệ bởi hệ thống xác thực, không thay đổi tại màn hình này.
            </p>
          </Section>

          <Section
            title="Bảo mật"
            description="Sau khi đổi mật khẩu, bạn cần đăng nhập lại."
            className="account-profile-security-card"
          >
            <Button
              icon={<LockOutlined aria-hidden="true" />}
              onClick={() => {
                setPasswordError(null);
                setPasswordOpen(true);
              }}
              type="default"
            >
              Đổi mật khẩu
            </Button>
          </Section>
        </aside>
      </div>

      <Modal
        className="account-password-modal"
        destroyOnHidden
        footer={null}
        onCancel={() => {
          if (!passwordSaving) setPasswordOpen(false);
        }}
        open={passwordOpen}
        title="Đổi mật khẩu"
      >
        <Form
          form={passwordForm}
          layout="vertical"
          onFinish={(values) => void submitPassword(values)}
          validateTrigger="onBlur"
        >
          <Form.Item
            label="Mật khẩu hiện tại"
            name="currentPassword"
            rules={[{ required: true, message: 'Vui lòng nhập mật khẩu hiện tại.' }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            label="Mật khẩu mới"
            name="password"
            rules={[{ required: true, message: 'Vui lòng nhập mật khẩu mới.' }, ...strongPasswordRules]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            dependencies={['password']}
            label="Xác nhận mật khẩu mới"
            name="confirm"
            rules={[
              { required: true, message: 'Vui lòng xác nhận mật khẩu mới.' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('password') === value) return Promise.resolve();
                  return Promise.reject(new Error('Mật khẩu xác nhận không khớp.'));
                },
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          {passwordSaved ? (
            <Alert className="account-profile-alert" showIcon title="Đã đổi mật khẩu. Vui lòng đăng nhập lại." type="success" />
          ) : null}
          {passwordError ? (
            <Alert className="account-profile-alert" title={passwordError} role="alert" showIcon type="error" />
          ) : null}
          <FormActions>
            <Button onClick={() => setPasswordOpen(false)} disabled={passwordSaving}>
              Hủy
            </Button>
            <Button htmlType="submit" disabled={passwordSaving} loading={passwordSaving} type="primary">
              Đổi mật khẩu
            </Button>
            <LoadingOverlay active={passwordSaving} label="Đang xử lý yêu cầu: Đổi mật khẩu" />
          </FormActions>
        </Form>
      </Modal>
    </div>
  );
}

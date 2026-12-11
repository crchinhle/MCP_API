/**
 * Tầng presentation: màn hình cấu hình tích hợp nhận bản quyền của nhà cung cấp (URL endpoint, token xác thực,
 * ủy quyền, kiểm tra kết nối, bật/tắt tiếp nhận) kèm lịch sử bàn giao bản quyền.
 */
import { Button, Checkbox, Form, Input, Popconfirm } from 'antd';
import { useState } from 'react';
import {
  useProviderIntegration,
  useUpdateProviderIntegration,
} from '../../application/operations/operationsQueries';
import { ProviderDeliveryPanel } from './ProviderDeliveryPanel';
import { ErrorState, FormActions, FormSection, LoadingState, Section, StatusChip } from './WorkspacePrimitives';

/**
 * Quản lý biểu mẫu cấu hình tích hợp nhà cung cấp và gọi `useUpdateProviderIntegration` cho các hành động
 * lưu cấu hình, kiểm tra kết nối và bật/tắt tiếp nhận bản quyền.
 */
export function ProviderIntegrationPanel() {
  const integration = useProviderIntegration();
  const update = useUpdateProviderIntegration();
  const [url, setUrl] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const config = integration.data;
  const busy = update.isPending;
  // Mirrors the "Lưu cấu hình" disabled rule below, so users can see why saving is unavailable.
  const missingForSave = [
    ...(!(url ?? config?.endpointUrl) ? ['nhập URL nhận bản quyền'] : []),
    ...(!config?.hasCredential && token.length < 24 ? ['nhập token kết nối (tối thiểu 24 ký tự)'] : []),
    ...(!authorized ? ['đánh dấu ô ủy quyền'] : []),
  ];
  if (integration.isPending)
    return <LoadingState variant="form" label="Đang tải cấu hình tích hợp…" />;
  if (integration.isError)
    return (
      <ErrorState title="Không thể tải cấu hình tích hợp" message="Thử lại để xem cấu hình kết nối hiện tại."
        onRetry={() => void integration.refetch()} />
    );
  return (
    <div className="provider-integration-workspace">
    <Section className="provider-integration-panel" ariaLabel="Tích hợp nhà cung cấp" title="Kết nối hệ thống nhận bản quyền"
      description="EmuKey phát hành và tự động gửi mã bản quyền đến máy chủ của bạn sau thanh toán. Hệ thống của bạn lưu mã hợp lệ và kiểm tra khi khách sử dụng sản phẩm."
      actions={<StatusChip tone={config?.status === 'ENABLED' ? 'success' : 'neutral'}>{config?.status === 'ENABLED' ? 'Đang bật' : 'Chưa bật tiếp nhận'}</StatusChip>}>
      {config?.verifiedAt ? <p className="provider-connection-status">Kết nối đã kiểm tra: <time className="provider-nowrap">{new Date(config.verifiedAt).toLocaleString('vi-VN')}</time></p>
        : <p className="provider-connection-status">Lưu cấu hình, kiểm tra kết nối rồi bật tiếp nhận để bắt đầu bán.</p>}
      <Form
        layout="vertical"
        // Chỉ gửi token khi người dùng nhập mới (để trống nghĩa là giữ token cũ); gửi kèm configVersion để tránh ghi đè xung đột.
        onFinish={() =>
          update.mutate(
            {
              action: 'save',
              input: {
                endpointUrl: url ?? config?.endpointUrl ?? '',
                ...(token ? { token } : {}),
                configVersion: config?.configVersion ?? 0,
                authorized,
              },
            },
            {
              onSuccess: () => {
                setToken('');
                setUrl(null);
                setAuthorized(false);
              },
            },
          )
        }
      >
        <FormSection title="Kết nối">
        <Form.Item label="URL nhận bản quyền" htmlFor="provider-endpoint">
          <Input
            id="provider-endpoint"
            value={url ?? config?.endpointUrl ?? ''}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://your-service.example/emukey/receive"
            maxLength={2048}
          />
        </Form.Item>
        </FormSection>
        <FormSection title="Xác thực / Token">
        <Form.Item
          label="Token kết nối"
          htmlFor="provider-token"
          extra={
            config?.hasCredential
              ? 'Đã lưu token. Để trống nếu giữ nguyên; nhập token mới khi thay đổi.'
              : 'Token máy chủ của bạn chấp nhận khi EmuKey gửi dữ liệu.'
          }
        >
          <Input.Password
            id="provider-token"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="new-password"
            maxLength={512}
          />
        </Form.Item>
        </FormSection>
        <FormSection title="Ủy quyền">
        <Form.Item>
          <Checkbox
            checked={authorized}
            onChange={(event) => setAuthorized(event.target.checked)}
          >
            Tôi ủy quyền EmuKey phát hành và bàn giao bản quyền cho sản phẩm của
            mình.
          </Checkbox>
        </Form.Item>
        </FormSection>
        {missingForSave.length > 0 ? (
          <p id="provider-integration-save-hint" className="provider-action-hint">
            Để lưu cấu hình, vui lòng {missingForSave.length > 1 ? `${missingForSave.slice(0, -1).join(', ')} và ${missingForSave.at(-1)}` : missingForSave[0]}.
          </p>
        ) : null}
        <FormActions>
          <Button disabled={!config?.configVersion || busy} onClick={() => update.mutate({ action: 'test' })}>Kiểm tra kết nối</Button>
          <Popconfirm title="Tắt tiếp nhận bản quyền?" description="Nhà cung cấp sẽ dừng tiếp nhận bản quyền qua kết nối này."
            okText="Tắt tiếp nhận" cancelText="Hủy" okButtonProps={{ danger: true }} disabled={config?.status !== 'ENABLED'}
            onConfirm={() => config && update.mutate({ action: 'DISABLE', input: { configVersion: config.configVersion } })}>
            <Button danger={config?.status === 'ENABLED'}
              // Chỉ cho phép bật tiếp nhận sau khi cấu hình đã được kiểm tra kết nối thành công (có verifiedAt).
              disabled={!config?.configVersion || busy || (config.status !== 'ENABLED' && !config.verifiedAt)}
              onClick={() => config && config.status !== 'ENABLED' && update.mutate({ action: 'ENABLE', input: { configVersion: config.configVersion } })}>
              {config?.status === 'ENABLED' ? 'Tắt tiếp nhận' : 'Bật tiếp nhận'}
            </Button>
          </Popconfirm>
          <Button type="primary" htmlType="submit" loading={busy}
            aria-describedby={missingForSave.length > 0 ? 'provider-integration-save-hint' : undefined}
            disabled={!authorized || !(url ?? config?.endpointUrl) || (!config?.hasCredential && token.length < 24)}>
            Lưu cấu hình
          </Button>
        </FormActions>
      </Form>
      {update.isError ? (
        <ErrorState
          title="Không thể cập nhật tích hợp"
          message="Kiểm tra URL, token và kết quả kết nối hiện tại. Nếu cấu hình đã thay đổi, tải lại trước khi thử lại."
        />
      ) : null}
      {update.isSuccess ? (
        <p role="status" className="provider-integration-status">Đã cập nhật trạng thái tích hợp.</p>
      ) : null}
    </Section>
      <ProviderDeliveryPanel scope="provider" canRetry />
    </div>
  );
}

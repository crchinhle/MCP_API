/**
 * Tầng presentation: panel xác nhận các thao tác bản quyền nhạy cảm được mở từ liên kết token trong email
 * (đổi mã kích hoạt hoặc thu hồi thiết bị từ xa).
 */
import { Alert, Button, Input } from 'antd';
import { useState } from 'react';

import {
  usePhase6Command,
  useRemoteRevokeDevice,
  useRotateActivationKey,
} from '../../application/licenses/licenseQueries';
import type { LicensingActionResolutionDto } from '../../infrastructure/api/generated';
import { CodeValue, FormActions, KeyValueList, Section } from './WorkspacePrimitives';
import { licenseManagePath } from './licenseDisplay';

/**
 * Xử lý hoàn tất thao tác đổi mã (`ROTATE_KEY`) hoặc thu hồi thiết bị từ xa theo token email.
 * Gọi mutation đổi mã/thu hồi, theo dõi trạng thái lệnh (`usePhase6Command`) và xóa input nhạy cảm sau khi thành công.
 */
/** Completes the exact owner/action/device resolved by the backend email token. */
export function LicensingEmailActionPanel({
  action,
  token,
}: {
  action: LicensingActionResolutionDto;
  token: string;
}) {
  const [password, setPassword] = useState('');
  const [currentKey, setCurrentKey] = useState('');
  const [commandId, setCommandId] = useState<string>();
  const revoke = useRemoteRevokeDevice();
  const rotate = useRotateActivationKey();
  const status = usePhase6Command(commandId);

  // Thao tác REVOKE_DEVICE thông thường yêu cầu chữ ký trực tiếp từ thiết bị nên không thực hiện trên web.
  if (action.action === 'REVOKE_DEVICE') {
    return (
      <Section ariaLabel="Xác nhận thao tác từ email" className="licensing-email-action">
        <Alert
          showIcon
          type="info"
          title="Thao tác cần chữ ký thiết bị"
          description="Trở lại phần mềm trên thiết bị đã gửi yêu cầu. Nếu không còn thiết bị, dùng Thu hồi từ xa trong trang quản lý thiết bị."
        />
      </Section>
    );
  }

  const rotating = action.action === 'ROTATE_KEY';
  const pending = rotate.isPending || revoke.isPending;

  return (
    <Section
      className="licensing-email-action"
      ariaLabel="Xác nhận thao tác từ email"
      title={rotating ? 'Đổi mã bản quyền' : 'Thu hồi thiết bị từ xa'}
      description="Xác nhận danh tính để hoàn tất yêu cầu đã gửi qua email."
    >
      <div className="licensing-email-action-body">
        <KeyValueList
          compact
          items={[
            {
              key: 'license',
              label: 'Bản quyền',
              value: <CodeValue value={action.licenseId} copyLabel="Sao chép mã bản quyền" />,
            },
            ...(action.deviceId
              ? [
                  {
                    key: 'device',
                    label: 'Thiết bị',
                    value: <CodeValue value={action.deviceId} copyLabel="Sao chép mã thiết bị" />,
                  },
                ]
              : []),
          ]}
        />

        <div className="licensing-email-action-field">
          <label className="buyer-license-recovery-field">
            <span>{rotating ? 'Mã bản quyền hiện tại' : 'Mật khẩu xác nhận thao tác'}</span>
            {rotating ? (
              <Input.Password
                aria-label="Mã bản quyền hiện tại"
                autoComplete="off"
                value={currentKey}
                onChange={(event) => setCurrentKey(event.target.value)}
              />
            ) : (
              <Input.Password
                aria-label="Mật khẩu xác nhận thao tác"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </label>
        </div>

        {rotate.isError || revoke.isError ? (
          <Alert
            showIcon
            type="error"
            title="Chưa thể hoàn tất. Kiểm tra thông tin và trạng thái trước khi thử lại."
          />
        ) : null}

        {commandId ? (
          <Alert
            showIcon
            type="info"
            title={
              status.data?.status === 'CONFIRMED'
                ? 'Đã ghi nhận đổi mã. Mở bản quyền để theo dõi bàn giao và nhận mã.'
                : 'Yêu cầu đổi mã đang được xử lý. Không gửi yêu cầu khác.'
            }
          />
        ) : null}

        {revoke.isSuccess ? (
          <Alert
            showIcon
            type="success"
            title="Đã thu hồi thiết bị. Trở lại ứng dụng để cập nhật danh sách."
          />
        ) : null}

        <FormActions align="between">
          <div className="licensing-email-action-links">
            <Button href={licenseManagePath(action.licenseId)}>
              Mở bản quyền
            </Button>
            <Button href={`emukey://licenses?licenseId=${encodeURIComponent(action.licenseId)}`}>
              Quay lại ứng dụng
            </Button>
          </div>
          <Button
            type="primary"
            danger
            loading={pending}
            disabled={
              // Ngăn gửi trùng khi lệnh đã được tạo/hoàn tất; khóa đổi mã bắt buộc đúng định dạng 32-byte hex (0x + 64 ký tự).
              Boolean(commandId) ||
              revoke.isSuccess ||
              (rotating ? !/^0x[0-9a-fA-F]{64}$/.test(currentKey) : !password)
            }
            onClick={() => {
              if (rotating) {
                rotate.mutate(
                  { licenseId: action.licenseId, input: { actionToken: token, currentKey } },
                  {
                    onSuccess: (value) => {
                      setCommandId(value.commandId);
                      setCurrentKey('');
                    },
                  },
                );
              } else if (action.deviceId) {
                revoke.mutate(
                  {
                    licenseId: action.licenseId,
                    deviceId: action.deviceId,
                    input: { actionToken: token, currentPassword: password },
                  },
                  { onSuccess: () => setPassword('') },
                );
              }
            }}
          >
            Xác nhận {rotating ? 'đổi mã' : 'thu hồi'}
          </Button>
        </FormActions>
      </div>
    </Section>
  );
}

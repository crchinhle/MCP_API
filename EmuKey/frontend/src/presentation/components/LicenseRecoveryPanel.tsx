/**
 * Tầng presentation: Bảng điều khiển quy trình khôi phục mã kích hoạt bản quyền bị mất.
 * Xử lý trọn luồng 2 bước: xác thực qua email + mật khẩu hiện tại, sau đó theo dõi trạng thái
 * lệnh khôi phục (blockchain & bàn giao từ nhà cung cấp) cho tới khi có thể nhận hoặc xem mã mới.
 */
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Input, Popconfirm } from 'antd';
import { useEffect, useState } from 'react';

import {
  activationKeyErrorLabel,
  providerLicenseReady,
  usePhase6Command,
  useRecoverActivationKey,
  useRequestLicensingActionVerification,
  useRetrieveActivationKey,
} from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { FormActions, LoadingOverlay, Section } from './WorkspacePrimitives';

/**
 * Hiển thị giao diện yêu cầu khôi phục mã bản quyền hoặc tiến độ lệnh khôi phục khi đã có `commandId`.
 * Tự động làm mới cache danh sách `['licenses']` khi lệnh đạt trạng thái `CONFIRMED`.
 */
export function LicenseRecoveryPanel({
  license,
  initialToken,
  commandId,
  onRecoveryAccepted,
  onKey,
  onViewKey,
  licenseRefreshing,
}: {
  readonly license: LicenseProjectionDto;
  readonly initialToken: string;
  readonly commandId: string | undefined;
  readonly onRecoveryAccepted: (licenseId: string, commandId: string) => void;
  readonly onKey: (licenseId: string, key: string, keyVersion: number) => void;
  readonly onViewKey: (() => void) | undefined;
  readonly licenseRefreshing: boolean;
}) {
  const licenseId = license.id;
  const [code, setCode] = useState('');
  const [enterCode, setEnterCode] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const email = useRequestLicensingActionVerification();
  const recover = useRecoverActivationKey();
  const retrieve = useRetrieveActivationKey();
  const status = usePhase6Command(commandId);
  const queryClient = useQueryClient();
  const commandStatus = status.data?.status;
  const confirmed = commandStatus === 'CONFIRMED';

  // Làm mới cache danh sách bản quyền khi lệnh khôi phục đã được xác nhận trên hệ thống.
  useEffect(() => {
    if (confirmed) void queryClient.invalidateQueries({ queryKey: ['licenses'], exact: true });
  }, [confirmed, queryClient]);

  const token = initialToken || code.trim();
  const confirmVisible = Boolean(initialToken) || enterCode || email.isSuccess;
  const requestEmail = () => email.mutate({ licenseId, action: 'KEY_RECOVERY' });

  // Gửi yêu cầu khôi phục bằng token xác nhận từ email và mật khẩu hiện tại; báo `commandId` lên component cha để chuyển sang chế độ theo dõi.
  const submit = async () => {
    setError('');
    try {
      const result = await recover.mutateAsync({
        licenseId,
        input: { actionToken: token, currentPassword: password },
      });
      onRecoveryAccepted(result.licenseId, result.commandId);
      setPassword('');
      setCode('');
    } catch {
      setError('Không thể xác nhận. Kiểm tra mật khẩu và thời hạn của email.');
    }
  };

  // Khi đã có `commandId`, chuyển sang màn hình theo dõi trạng thái lệnh khôi phục và hiển thị nút nhận/xem mã mới khi sẵn sàng.
  if (commandId) {
    let tone: 'info' | 'success' | 'warning' | 'error' = 'info';
    let title = 'Đang xử lý yêu cầu';
    let action;
    const providerReady = providerLicenseReady(license);
    const viewKey = confirmed ? onViewKey : undefined;
    // Chỉ cho phép gọi API lấy mã mới khi lệnh đã CONFIRMED, nhà cung cấp đã sẵn sàng, server báo có mã và dữ liệu license không đang refresh.
    const canReceive =
      confirmed && providerReady && Boolean(license.activationKeyAvailable) && !licenseRefreshing;

    if (status.isError) {
      tone = 'error';
      title = 'Không thể tải trạng thái yêu cầu';
      action = (
        <Button size="small" onClick={() => void status.refetch()}>
          Thử lại
        </Button>
      );
    // Nhóm trạng thái thất bại không thể tự phục hồi hoặc nhà cung cấp bàn giao lỗi -> dẫn sang kênh hỗ trợ.
    } else if (
      ['DEAD_LETTER', 'ABANDONED', 'SUPERSEDED'].includes(commandStatus ?? '') ||
      (confirmed && license.providerDeliveryStatus === 'FAILED')
    ) {
      tone = 'warning';
      title = 'Yêu cầu khôi phục cần hỗ trợ';
      action = (
        <Button size="small" href={`/buyer/support?licenseId=${encodeURIComponent(licenseId)}`}>
          Liên hệ hỗ trợ
        </Button>
      );
    } else if (confirmed) {
      if (viewKey || canReceive) {
        tone = retrieve.isError ? 'error' : 'success';
        title = retrieve.isError ? activationKeyErrorLabel(retrieve.error) : 'Mã mới đã sẵn sàng';
      } else if (!providerReady) {
        title = 'Đang chờ nhà cung cấp tiếp nhận mã mới';
      } else {
        title = licenseRefreshing ? 'Đang kiểm tra mã mới' : 'Mã mới hiện không sẵn sàng để nhận';
      }
    } else if (commandStatus === 'SUBMITTED' || commandStatus === 'SUBMITTED_UNKNOWN') {
      title = 'Đang chờ xác nhận blockchain';
    } else if (commandStatus === 'RETRYABLE_FAILED') {
      title = 'Đang thử lại yêu cầu';
    }

    return (
      <Section
        padding="compact"
        className="buyer-license-action-panel buyer-license-recovery"
        ariaLabel="Khôi phục mã bản quyền"
      >
        <div className="buyer-license-recovery-stack">
          <Alert showIcon type={tone} title={title} action={action} />
          {!action && viewKey ? (
            <Button type="primary" onClick={viewKey}>
              Xem mã mới
            </Button>
          ) : !action && canReceive ? (
            <Button
              type="primary"
              loading={retrieve.isPending}
              onClick={() =>
                retrieve.mutate(
                  { id: licenseId },
                  {
                    onSuccess: (result) =>
                      onKey(licenseId, result.activationKey, result.keyVersion),
                  },
                )
              }
            >
              Nhận mã khôi phục
            </Button>
          ) : null}
          <LoadingOverlay active={retrieve.isPending} label="Đang nhận mã khôi phục" />
        </div>
      </Section>
    );
  }

  return (
    <Section
      padding="compact"
      className="buyer-license-action-panel buyer-license-recovery"
      ariaLabel="Khôi phục mã bản quyền"
    >
      <div className="buyer-license-recovery-stack">
        {!initialToken ? (
          <>
            <div className="buyer-license-recovery-header">
              <h3 className="heading-display">Khôi phục mã bị mất</h3>
              <p className="buyer-license-recovery-desc">
                Yêu cầu cấp mã mới qua email xác nhận. Mã cũ sẽ hết hiệu lực sau khi hoàn tất.
              </p>
            </div>
            {email.isSuccess ? (
              <p className="buyer-license-recovery-status" role="status">
                Đã gửi email. Mở liên kết hoặc nhập mã bên dưới.
              </p>
            ) : (
              <div className="buyer-license-recovery-actions">
                <Button loading={email.isPending} onClick={requestEmail}>
                  Gửi email khôi phục
                </Button>
                {!enterCode ? (
                  <Button type="link" onClick={() => setEnterCode(true)}>
                    Nhập mã từ email
                  </Button>
                ) : null}
              </div>
            )}
            {email.isError ? (
              <Alert
                showIcon
                type="error"
                title="Không thể gửi email khôi phục. Vui lòng thử lại."
                action={
                  <Button size="small" disabled={email.isPending} onClick={requestEmail}>
                    Thử lại
                  </Button>
                }
              />
            ) : null}
          </>
        ) : null}

        {confirmVisible ? (
          <div className="buyer-license-recovery-form">
            {!initialToken ? (
              <label className="buyer-license-recovery-field">
                <span>Mã xác nhận từ email</span>
                <Input
                  aria-label="Mã xác nhận khôi phục"
                  autoComplete="off"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
            ) : null}
            <label className="buyer-license-recovery-field">
              <span>Mật khẩu hiện tại</span>
              <Input.Password
                aria-label="Mật khẩu xác nhận khôi phục"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <FormActions>
              <Popconfirm
                title="Thay thế mã bản quyền cũ?"
                description="Mã cũ sẽ hết hiệu lực khi giao dịch được xác nhận."
                okText="Khôi phục"
                cancelText="Giữ lại"
                onConfirm={() => void submit()}
              >
                <Button type="primary" disabled={!token || !password} loading={recover.isPending}>
                  Xác nhận khôi phục
                </Button>
              </Popconfirm>
            </FormActions>
            <LoadingOverlay active={recover.isPending} label="Đang xác nhận khôi phục" />
          </div>
        ) : null}

        {error ? <Alert showIcon type="error" title={error} /> : null}
      </div>
    </Section>
  );
}

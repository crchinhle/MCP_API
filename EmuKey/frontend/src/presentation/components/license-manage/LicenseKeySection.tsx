/**
 * Mục nhận mã bản quyền một lần, xác nhận đã lưu mã và khôi phục mã qua email
 * trong trang quản lý bản quyền của người mua (tầng presentation).
 */
import { Alert, Button, Input } from 'antd';
import { useState } from 'react';

import {
  activationKeyErrorLabel,
  providerLicenseReady,
  useAcknowledgeActivationKey,
  useRetrieveActivationKey,
} from '../../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../../infrastructure/api/generated';
import { LicenseRecoveryPanel } from '../LicenseRecoveryPanel';
import { ProviderHandoffNotice } from '../ProviderHandoffNotice';
import { LoadingOverlay } from '../WorkspacePrimitives';

/**
 * Quản lý hiển thị mã bản quyền trong bộ nhớ tạm (không lưu xuống storage), xác nhận đã lưu mã
 * và nhúng `LicenseRecoveryPanel` khi người mua cần khôi phục mã qua email.
 */
export function LicenseKeySection({
  license,
  licenseRefreshing,
  reloadLicense,
  recoveryCommandId,
  emailRecoveryToken,
  openRecovery,
  onRecoveryAccepted,
}: {
  readonly license: LicenseProjectionDto;
  readonly licenseRefreshing: boolean;
  readonly reloadLicense: () => void;
  readonly recoveryCommandId: string | undefined;
  readonly emailRecoveryToken: string;
  readonly openRecovery: boolean;
  readonly onRecoveryAccepted: (licenseId: string, commandId: string) => void;
}) {
  const retrieve = useRetrieveActivationKey();
  const acknowledge = useAcknowledgeActivationKey();
  const [receipt, setReceipt] = useState<{ value: string; keyVersion: number; recoveryCommandId?: string }>();
  const [keyOpen, setKeyOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [recoveryOpen, setRecoveryOpen] = useState(false);

  // Chỉ cho phép xem mã trong bộ nhớ tạm khi trạng thái tin cậy là TRUSTED và khớp đúng keyVersion hiện tại.
  const activationKey =
    receipt && license.activationKeyTrustStatus === 'TRUSTED' && receipt.keyVersion === license.keyVersion
      ? receipt.value
      : undefined;
  const recoveryFocused = Boolean(recoveryCommandId || emailRecoveryToken);
  const showRecovery = recoveryFocused || openRecovery || recoveryOpen;
  const showKey = Boolean(keyOpen && activationKey);

  /** Lưu tạm mã bản quyền vừa nhận/khôi phục vào state cục bộ và mở khung hiển thị mã. */
  function receiveKey(value: string, keyVersion: number, commandId?: string) {
    setReceipt({ value, keyVersion, ...(commandId ? { recoveryCommandId: commandId } : {}) });
    setCopyStatus('');
    setKeyOpen(true);
  }

  /** Xác nhận người mua đã lưu mã để backend đóng quyền nhận một lần, sau đó xóa mã khỏi state và tải lại bản quyền. */
  function acknowledgeKey() {
    acknowledge.mutate(license.id, {
      onSuccess: () => {
        setKeyOpen(false);
        setReceipt(undefined);
        reloadLicense();
      },
    });
  }

  /** Sao chép mã bản quyền vào clipboard và cập nhật thông báo trạng thái cho người dùng. */
  function copyKey() {
    if (!activationKey) return;
    if (!navigator.clipboard) {
      setCopyStatus('Không thể sao chép tự động. Vui lòng lưu mã thủ công.');
      return;
    }
    void navigator.clipboard
      .writeText(activationKey)
      .then(() => setCopyStatus('Đã sao chép mã bản quyền'))
      .catch(() => setCopyStatus('Không thể sao chép. Vui lòng lưu mã thủ công.'));
  }

  return (
    <section id="ma" aria-labelledby="license-manage-key" tabIndex={-1} className="ui-section ui-section--compact license-manage-section">
      <h2 id="license-manage-key">Mã bản quyền</h2>
      {!recoveryFocused && !showKey ? (
        <div className="license-manage-stack">
          {retrieve.isError ? (
            <Alert
              showIcon
              type="error"
              title={activationKeyErrorLabel(retrieve.error)}
              action={<Button size="small" disabled={licenseRefreshing} onClick={reloadLicense}>Tải lại</Button>}
            />
          ) : null}
          {activationKey ? (
            <Button type="primary" onClick={() => setKeyOpen(true)}>Xem mã bản quyền</Button>
          ) : !providerLicenseReady(license) ? (
            <ProviderHandoffNotice license={license} />
          ) : license.activationKeyAvailable ? (
            <Button
              type="primary"
              disabled={retrieve.isPending}
              onClick={() => retrieve.mutate(
                { id: license.id, keyVersion: license.keyVersion },
                { onSuccess: (value) => receiveKey(value.activationKey, value.keyVersion) },
              )}
            >
              Nhận mã bản quyền một lần
            </Button>
          ) : (
            <p className="muted-copy">Mã bản quyền hiện không sẵn sàng để nhận.</p>
          )}
          <LoadingOverlay active={retrieve.isPending} label="Đang nhận mã bản quyền" />
        </div>
      ) : null}

      {showKey ? (
        <div className="activation-key-dialog-content license-manage-receipt">
          <Input.Password aria-label="Mã bản quyền đã cấp" readOnly value={activationKey} />
          <p className="activation-key-hint">
            Hãy lưu mã an toàn trước khi đóng. Mã không được lưu trên thiết bị này và sẽ mất khi tải lại trang.
          </p>
          <span className="activation-key-copy-status" role="status">{copyStatus}</span>
          {acknowledge.isError ? (
            <Alert showIcon type="error" title="Chưa thể xác nhận đã lưu mã. Hãy thử lại." />
          ) : null}
          <div className="license-manage-actions">
            <Button onClick={copyKey}>Sao chép mã bản quyền</Button>
            <Button type="primary" loading={acknowledge.isPending} onClick={acknowledgeKey}>Tôi đã lưu mã</Button>
            <Button onClick={() => setKeyOpen(false)}>Đóng</Button>
          </div>
        </div>
      ) : null}

      {license.status === 'ACTIVE' || recoveryFocused ? (
        <>
          {!openRecovery && !recoveryFocused ? (
            <button
              type="button"
              className="license-manage-recovery-toggle"
              aria-expanded={showRecovery}
              aria-controls="license-manage-recovery"
              onClick={() => setRecoveryOpen(!recoveryOpen)}
            >
              Mất mã? Khôi phục qua email
            </button>
          ) : null}
          <div id="license-manage-recovery" hidden={!showRecovery}>
            <LicenseRecoveryPanel
              license={license}
              licenseRefreshing={licenseRefreshing}
              initialToken={emailRecoveryToken}
              commandId={recoveryCommandId}
              onRecoveryAccepted={onRecoveryAccepted}
              onViewKey={
                activationKey && recoveryCommandId && receipt?.recoveryCommandId === recoveryCommandId
                  ? () => setKeyOpen(true)
                  : undefined
              }
              onKey={(_id, key, keyVersion) => {
                receiveKey(key, keyVersion, recoveryCommandId);
                reloadLicense();
              }}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

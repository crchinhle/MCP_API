import { Alert, Button, Input } from 'antd';
import { useState } from 'react';
import {
  activationKeyErrorLabel,
  providerHandoffStatus,
  providerLicenseReady,
  useAcknowledgeActivationKey,
  useRetrieveActivationKey,
} from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';

export function OrderProviderLicense({ license }: { readonly license: LicenseProjectionDto }) {
  const retrieve = useRetrieveActivationKey();
  const acknowledge = useAcknowledgeActivationKey();
  const [key, setKey] = useState<{ value: string; version: number }>();
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const [copying, setCopying] = useState(false);
  const currentKey = key?.version === license.keyVersion ? key.value : undefined;
  const progress = providerHandoffStatus(license);
  if (!progress) return null;
  const ready = providerLicenseReady(license);
  const keyAvailable = license.activationKeyAvailable !== false;
  const showCopy = ready && (keyAvailable || currentKey);

  const writeKey = async (value: string) => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setManualCopy(false);
      if (keyAvailable) acknowledge.mutate(license.id);
    } catch {
      setManualCopy(true);
    } finally {
      setCopying(false);
    }
  };

  const copy = () => {
    setCopying(true);
    if (currentKey) {
      void writeKey(currentKey);
      return;
    }
    retrieve.mutate({ id: license.id, keyVersion: license.keyVersion }, {
      onSuccess: result => {
        setKey({ value: result.activationKey, version: result.keyVersion });
        void writeKey(result.activationKey);
      },
      onError: () => setCopying(false),
    });
  };

  return (
    <section className="checkout-stack" aria-label="Bản quyền của đơn hàng">
      <Alert showIcon type={ready ? 'success' : progress.tone}
        title={ready ? 'Đã kích hoạt' : progress.stage === 'handoff' ? 'Đã thanh toán – đang bàn giao' : progress.label}
        description={ready
          ? keyAvailable
            ? 'Nhà cung cấp đã ghi nhận bản quyền. Bạn có thể sao chép mã ngay tại đây.'
            : 'Mã bản quyền đã được nhận. Nếu bạn mất mã, hãy mở quản lý bản quyền để khôi phục.'
          : progress.description}
      />
      {showCopy ? (
        <div className="workspace-actions">
          <Button type="primary" disabled={copying || acknowledge.isPending} onClick={copy}>Sao chép mã</Button>
          {copied && currentKey ? <span role="status">Đã sao chép mã</span> : null}
        </div>
      ) : null}
      {ready && manualCopy && currentKey ? (
        <>
          <Alert type="info" title="Hãy chọn và sao chép mã thủ công." />
          <Input aria-label="Mã bản quyền" readOnly value={currentKey} />
          {keyAvailable ? <Button disabled={acknowledge.isPending} onClick={() => acknowledge.mutate(license.id)}>Tôi đã lưu mã</Button> : null}
        </>
      ) : null}
      {ready && retrieve.isError ? <Alert type="warning" title={activationKeyErrorLabel(retrieve.error)} /> : null}
      {ready && acknowledge.isError ? (
        <Alert type="warning" title="Chưa thể xác nhận đã lưu mã."
          action={<Button onClick={() => acknowledge.mutate(license.id)}>Thử lại</Button>} />
      ) : null}
    </section>
  );
}

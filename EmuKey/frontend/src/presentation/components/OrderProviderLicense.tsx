import { CheckCircleFilled, CopyOutlined, InfoCircleOutlined, KeyOutlined } from '@ant-design/icons';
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
import { CodeValue, KeyValueList, StatusChip } from './WorkspacePrimitives';
import { licenseRecoveryPath } from './licenseDisplay';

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
    retrieve.mutate(
      { id: license.id, keyVersion: license.keyVersion },
      {
        onSuccess: (result) => {
          setKey({ value: result.activationKey, version: result.keyVersion });
          void writeKey(result.activationKey);
        },
        onError: () => setCopying(false),
      },
    );
  };

  const licenseFacts = [
    ...(license.publicLicenseId
      ? [
          {
            key: 'public-id',
            label: 'Mã tra cứu bản quyền',
            value: <CodeValue value={license.publicLicenseId} copyLabel="Sao chép mã tra cứu" />,
          },
        ]
      : []),
    ...(currentKey && !manualCopy
      ? [
          {
            key: 'activation-key',
            label: 'Mã bản quyền',
            value: (
              <CodeValue
                value={currentKey}
                head={12}
                tail={8}
                copyLabel="Sao chép mã bản quyền"
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <section className="order-key" aria-label="Bản quyền của đơn hàng">
      {ready ? (
        <div className="order-key__card">
          <div className="order-key__header">
            <div className="order-key__ready" role="alert">
              <span className="order-key__seal">
                <CheckCircleFilled aria-hidden="true" />
              </span>
              <div className="order-key__heading">
                <div className="order-key__title-row">
                  <h2 className="heading-display">Đã bàn giao khóa</h2>
                  <StatusChip tone="success">Đã bàn giao</StatusChip>
                </div>
                <p>
                  {keyAvailable
                    ? 'Nhà cung cấp đã ghi nhận bản quyền. Bạn có thể sao chép mã ngay tại đây.'
                    : 'Mã bản quyền đã được nhận'}
                </p>
                {!keyAvailable && !currentKey ? (
                  <p className="order-key__recover">
                    <a
                      href={licenseRecoveryPath(license.id)}
                    >
                      Khôi phục mã bản quyền
                    </a>{' '}
                    qua email.
                  </p>
                ) : null}
              </div>
            </div>
          </div>

          {licenseFacts.length > 0 ? (
            <div className="order-key__meta">
              <KeyValueList compact items={licenseFacts} />
            </div>
          ) : null}

          {showCopy ? (
            <div className="order-key__actions">
              <Button
                type="primary"
                icon={<CopyOutlined aria-hidden="true" />}
                loading={copying}
                disabled={copying || acknowledge.isPending}
                onClick={copy}
              >
                Sao chép mã
              </Button>
              {copied && currentKey ? (
                <span className="order-key__copied" role="status">
                  <KeyOutlined aria-hidden="true" /> Đã sao chép mã
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <Alert
          showIcon
          type={progress.tone}
          title={progress.stage === 'handoff' ? 'Đã thanh toán – đang bàn giao' : progress.label}
          description={progress.description}
        />
      )}

      {ready && manualCopy && currentKey ? (
        <div className="order-key__manual">
          <p>
            <InfoCircleOutlined aria-hidden="true" /> Hãy chọn và sao chép mã thủ công.
          </p>
          <Input
            aria-label="Mã bản quyền"
            className="order-key__manual-input"
            readOnly
            value={currentKey}
          />
          {keyAvailable ? (
            <Button
              disabled={acknowledge.isPending}
              onClick={() => acknowledge.mutate(license.id)}
            >
              Tôi đã lưu mã
            </Button>
          ) : null}
        </div>
      ) : null}

      {ready && retrieve.isError ? (
        <Alert showIcon type="warning" title={activationKeyErrorLabel(retrieve.error)} />
      ) : null}

      {ready && acknowledge.isError ? (
        <Alert
          showIcon
          type="warning"
          title="Chưa thể xác nhận đã lưu mã."
          action={<Button onClick={() => acknowledge.mutate(license.id)}>Thử lại</Button>}
        />
      ) : null}
    </section>
  );
}

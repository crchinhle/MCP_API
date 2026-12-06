import { Button, Tooltip, message } from 'antd';
import { useSyncExternalStore } from 'react';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import {
  providerActionLabels,
  providerFinalityLabel,
  providerLicenseActions,
  providerLicenseLabels,
  providerHandoffStatus,
  type ProviderLifecycleAction,
} from '../../application/licenses/licenseQueries';
import { CodeValue, StatusChip } from './WorkspacePrimitives';

const compactViewportQuery = '(max-width: 767px)';
const subscribeCompactViewport = (notify: () => void) => {
  const media = window.matchMedia(compactViewportQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};

/** True below 768px: provider tables switch to card lists there (desktop and jsdom keep tables). */
export function useCompactViewport(): boolean {
  return useSyncExternalStore(
    subscribeCompactViewport,
    () => window.matchMedia(compactViewportQuery).matches,
    () => false,
  );
}

export function ProviderLicenseId({ value }: { readonly value: string }) {
  const [messageApi, contextHolder] = message.useMessage();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      void messageApi.success('Đã sao chép mã bản quyền');
    } catch {
      void messageApi.error(
        'Không thể sao chép. Vui lòng sao chép mã thủ công.',
      );
    }
  };
  return (
    <span className="provider-license-id">
      {contextHolder}
      <Tooltip title={`${value} · Nhấn để sao chép`}>
        <button
          type="button"
          className="provider-license-id-button"
          aria-label={`Sao chép mã bản quyền ${value}`}
          onClick={() => void copy()}
        >
          <CodeValue value={value} copyable={false} />
        </button>
      </Tooltip>
    </span>
  );
}

export function ProviderLicenseStatusNote({
  license,
}: {
  readonly license: LicenseProjectionDto;
}) {
  return (
    <Tooltip title={`${providerFinalityLabel(license.finality)}${license.fulfillmentMode === 'PROVIDER_HANDOFF' ? ` · ${providerHandoffStatus(license)?.label ?? ''}` : ''}`}>
      <span className="provider-license-meta provider-license-status-note" tabIndex={0}>
        <span>{providerFinalityLabel(license.finality)}</span>
        {license.fulfillmentMode === 'PROVIDER_HANDOFF' && providerHandoffStatus(license)?.label ? (
          <span className="provider-license-handoff-label">{providerHandoffStatus(license)?.label}</span>
        ) : null}
      </span>
    </Tooltip>
  );
}

export function ProviderLicenseStatus({
  license,
  secondary = true,
}: {
  readonly license: LicenseProjectionDto;
  readonly secondary?: boolean;
}) {
  return (
    <div className="provider-license-status">
      <StatusChip
        tone={
          license.status === 'ACTIVE'
            ? 'success'
            : license.status === 'REVOKED'
              ? 'error'
              : license.status === 'EXPIRED'
                ? 'neutral'
                : 'warning'
        }
      >
        {providerLicenseLabels[license.status] ?? 'Chưa có thông tin'}
      </StatusChip>
      {secondary ? <ProviderLicenseStatusNote license={license} /> : null}
    </div>
  );
}

export function providerLicenseActionHint(license: LicenseProjectionDto): string | null {
  if (license.status === 'PENDING_ONCHAIN') {
    return 'Đang chờ xác nhận blockchain';
  }
  if (license.status === 'REVOKED') {
    return 'Không còn thao tác: bản quyền đã bị thu hồi';
  }
  if (license.status === 'EXPIRED') {
    return 'Không còn thao tác: bản quyền đã hết hạn';
  }
  if (license.status === 'ACTIVE' && Date.parse(license.expiresAt) <= Date.now()) {
    return 'Đã hết hạn — chỉ có thể thu hồi';
  }
  if (!['CONFIRMED', 'CHAIN_CONFIRMED'].includes(license.finality) && !providerLicenseActions(license).length) {
    return 'Đang chờ xác nhận blockchain';
  }
  return providerLicenseActions(license).length ? null : 'Không có thao tác khả dụng';
}

export function ProviderLicenseActions({
  license,
  disabled,
  pending,
  onAction,
  inline = false,
}: {
  readonly license: LicenseProjectionDto;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onAction: (action: ProviderLifecycleAction) => void;
  readonly inline?: boolean;
}) {
  const actions = providerLicenseActions(license);
  const hint = providerLicenseActionHint(license);
  const handoffActionLabels: Record<ProviderLifecycleAction, string> = {
    SUSPEND_LICENSE: 'Tạm ngưng khóa',
    RESUME_LICENSE: 'Khôi phục khóa',
    REVOKE_LICENSE: 'Thu hồi giấy phép',
  };
  if (inline) {
    return (
      <div className="provider-license-drawer-actions">
        {actions.map((action) => (
          <Button
            key={action}
            danger={action === 'REVOKE_LICENSE'}
            disabled={disabled}
            loading={pending}
            onClick={() => onAction(action)}
          >
            {license.fulfillmentMode === 'PROVIDER_HANDOFF' ? handoffActionLabels[action] : providerActionLabels[action]}
          </Button>
        ))}
        {hint ? <span className="provider-license-meta provider-license-action-hint">{hint}</span> : null}
      </div>
    );
  }
  return (
    <>
      {actions.map((action) => (
        <Button
          key={action}
          size="small"
          aria-label={`${providerActionLabels[action]} bản quyền ${license.productName}`}
          danger={action === 'REVOKE_LICENSE'}
          disabled={disabled}
          loading={pending}
          onClick={() => onAction(action)}
        >
          {providerActionLabels[action]}
        </Button>
      ))}
      {hint ? <span className="provider-license-meta provider-license-action-hint">{hint}</span> : null}
    </>
  );
}

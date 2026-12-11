/**
 * Tầng presentation: tập hợp các component tóm tắt bản quyền cho nhà cung cấp
 * (mã bản quyền sao chép nhanh, trạng thái/finality, gợi ý thao tác và nhóm nút hành động vòng đời).
 */
import { Button, Tooltip, message } from 'antd';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import {
  providerActionLabels,
  providerFinalityLabel,
  providerLicenseActions,
  providerLicenseLabels,
  providerHandoffStatus,
  type ProviderLifecycleAction,
} from '../../application/licenses/licenseQueries';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { CodeValue, StatusChip } from './WorkspacePrimitives';

const compactViewportQuery = '(max-width: 767px)';

/** Trả về `true` trên màn hình nhỏ (< 768px) để chuyển bảng bản quyền sang danh sách thẻ. */
/** True below 768px: provider tables switch to card lists there (desktop and jsdom keep tables). */
export function useCompactViewport(): boolean {
  return useMediaQuery(compactViewportQuery);
}

/** Hiển thị mã bản quyền công khai dưới dạng nút cho phép sao chép nhanh vào clipboard kèm thông báo kết quả. */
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

/** Hiển thị ghi chú trạng thái finality blockchain và nhãn tiến độ bàn giao (nếu thuộc chế độ `PROVIDER_HANDOFF`). */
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

/** Hiển thị chip trạng thái bản quyền (`ACTIVE`, `REVOKED`, `EXPIRED`...) kèm ghi chú finality tùy chọn. */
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

/** Trả về câu giải thích ngắn lý do bản quyền bị giới hạn hoặc không có thao tác vòng đời khả dụng; trả về `null` nếu bình thường. */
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
  // Projection có thể vẫn ghi ACTIVE dù đã quá expiresAt; khi đó nghiệp vụ chỉ còn cho phép thu hồi.
  if (license.status === 'ACTIVE' && Date.parse(license.expiresAt) <= Date.now()) {
    return 'Đã hết hạn — chỉ có thể thu hồi';
  }
  if (!['CONFIRMED', 'CHAIN_CONFIRMED'].includes(license.finality) && !providerLicenseActions(license).length) {
    return 'Đang chờ xác nhận blockchain';
  }
  return providerLicenseActions(license).length ? null : 'Không có thao tác khả dụng';
}

/** Hiển thị các nút thao tác vòng đời bản quyền (tạm ngưng, khôi phục, thu hồi) theo dạng inline trong Drawer hoặc compact trong bảng. */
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

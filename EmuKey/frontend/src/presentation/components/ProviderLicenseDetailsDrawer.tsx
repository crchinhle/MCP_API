/**
 * Tầng presentation: Drawer hiển thị toàn bộ chi tiết bản quyền cho nhà cung cấp (tình trạng hiện tại, thông tin gói,
 * bàn giao/kích hoạt thiết bị, ghi nhận blockchain, lịch sử thao tác và nút điều khiển vòng đời).
 */
import { Alert, Button, Drawer, Tag, Timeline } from 'antd';
import { Link } from 'react-router-dom';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import {
  providerActionLabels,
  providerFinalityLabel,
  providerLicenseDate,
  providerLicenseLabels,
  providerHandoffStatus,
  useLicenseLifecycleHistory,
  useProviderActivationDetail,
  type LicenseLifecycleHistoryItem,
  type ProviderLifecycleAction,
} from '../../application/licenses/licenseQueries';
import {
  ProviderLicenseActions,
  ProviderLicenseId,
  ProviderLicenseStatus,
} from './ProviderLicenseSummary';
import { CodeValue, ErrorState, KeyValueList, LoadingState, Section } from './WorkspacePrimitives';
import { ProviderRegisteredDevices } from './ProviderRegisteredDevices';

const historyStatusTag: Record<
  LicenseLifecycleHistoryItem['status'],
  { color: string; label: string }
> = {
  PENDING: { color: 'processing', label: 'Đang xử lý' },
  SUBMITTED: { color: 'processing', label: 'Đang xử lý' },
  SUBMITTED_UNKNOWN: { color: 'processing', label: 'Đang xử lý' },
  CONFIRMED: { color: 'success', label: 'Đã xác nhận trên blockchain' },
  RETRYABLE_FAILED: { color: 'error', label: 'Lỗi' },
  DEAD_LETTER: { color: 'error', label: 'Lỗi' },
  ABANDONED: { color: 'error', label: 'Lỗi' },
  SUPERSEDED: { color: 'default', label: 'Đã thay thế' },
};

/** Định dạng mốc thời gian trong lịch sử thao tác theo chuẩn Việt Nam; trả về `null` nếu không hợp lệ. */
function formatHistoryDate(value: string | null): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toLocaleString('vi-VN');
}

const currentSituation: Record<
  LicenseProjectionDto['status'],
  [string, string]
> = {
  PENDING_ONCHAIN: [
    'Đang hoàn tất phát hành bản quyền',
    'Hệ thống chưa ghi nhận đủ xác nhận blockchain để hoàn tất quá trình phát hành. Trạng thái này chưa đồng nghĩa với lỗi.',
  ],
  ACTIVE: [
    'Bản quyền đang có hiệu lực',
    'Bản quyền đã được ghi nhận theo trạng thái hiện tại của hệ thống.',
  ],
  SUSPENDED: [
    'Bản quyền đang tạm ngưng',
    'Bản quyền hiện bị tạm ngưng. Nhà cung cấp có thể yêu cầu tiếp tục sử dụng nếu điều kiện nghiệp vụ cho phép.',
  ],
  EXPIRED: [
    'Bản quyền đã hết hạn',
    'Thời hạn sử dụng đã kết thúc theo trạng thái hiện tại của hệ thống.',
  ],
  REVOKED: [
    'Bản quyền đã bị thu hồi',
    'Bản quyền không còn hiệu lực sử dụng theo trạng thái hiện tại.',
  ],
};

/**
 * Hiển thị Drawer chi tiết một bản quyền cụ thể, tải thêm dữ liệu kích hoạt và lịch sử vòng đời,
 * đồng thời giữ vòng lặp phím Tab bên trong Drawer để đảm bảo khả năng truy cập bàn phím.
 */
export function ProviderLicenseDetailsDrawer({
  license,
  onClose,
  onRefresh,
  refreshing,
  refreshError,
  disabled,
  pending,
  onAction,
  command,
  fullScreen,
}: {
  readonly license: LicenseProjectionDto | undefined;
  readonly onClose: () => void;
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
  readonly refreshError: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onAction: (action: ProviderLifecycleAction) => void;
  readonly command:
    | { commandId: string; transactionHash: string | null | undefined }
    | undefined;
  readonly fullScreen: boolean;
}) {
  const situation = license ? currentSituation[license.status] : undefined;
  // Các trạng thái tái tổ chức chuỗi (REORGED/UNTRUSTED_REORG) cần bộ phận hỗ trợ đối chiếu dữ liệu blockchain.
  const needsSupport =
    license && ['REORGED', 'UNTRUSTED_REORG'].includes(license.finality);
  const activation = useProviderActivationDetail(license);
  const history = useLicenseLifecycleHistory(license?.id);
  const first = activation.data?.firstActivatedAt;
  const tracking = activation.data?.trackingComplete;
  return (
    <Drawer
      rootClassName="provider-license-drawer"
      title="Chi tiết bản quyền"
      size={fullScreen ? '100vw' : 'min(680px, 100vw)'}
      open={Boolean(license)}
      onClose={onClose}
      destroyOnHidden
      onKeyDown={(event) => {
        // Keep Tab inside the panel, including the native technical-details summary.
        // Match RoleShell's boundary wrapping; the library otherwise allows focus on body.
        if (event.key !== 'Tab') return;
        const elements = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], [tabindex="0"], summary',
          ),
        ).filter((element) => element.getClientRects().length > 0);
        const first = elements[0];
        const last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      {license && situation ? (
        <>
          <header className="provider-license-drawer-header">
            <h2>{license.productName}</h2>
            <p>{license.plan.name}{license.customerName ? ` · ${license.customerName}` : ''}</p>
            <ProviderLicenseId value={license.publicLicenseId} />
            <ProviderLicenseStatus license={license} secondary={false} />
          </header>
          <Section className="provider-license-section" title="Tình trạng hiện tại">
            <Alert
              showIcon
              type={
                license.status === 'PENDING_ONCHAIN'
                  ? 'info'
                  : license.status === 'ACTIVE'
                    ? 'success'
                    : 'warning'
              }
              title={situation[0]}
              description={situation[1]}
            />
            <p>
              Tình trạng ghi nhận: {providerFinalityLabel(license.finality)}
            </p>
            {needsSupport ? (
              <Alert
                showIcon
                type="warning"
                title="Cần kiểm tra dữ liệu blockchain"
                description="Vui lòng liên hệ bộ phận hỗ trợ để kiểm tra tình trạng ghi nhận. Trạng thái bản quyền phía trên được giữ theo dữ liệu hệ thống."
              />
            ) : null}
            {license.finality === 'PROJECTION_STALE' ? (
              <p>
                Dữ liệu đang được đồng bộ lại. Vui lòng tải lại trạng thái để
                kiểm tra thông tin mới nhất.
              </p>
            ) : null}
            {refreshError ? (
              <ErrorState
                message=""
                title="Không thể tải lại trạng thái. Thông tin đang hiển thị có thể chưa cập nhật."
              />
            ) : null}
            <Button loading={refreshing} onClick={() => {
              // Đồng bộ lại đồng thời projection bản quyền, lịch sử vòng đời và thông tin kích hoạt nếu khóa đã bàn giao.
              onRefresh();
              void history.refetch();
              if (license.providerCurrentKeyDelivered) void activation.refetch();
            }}>
              Tải lại trạng thái
            </Button>
          </Section>
          <Section className="provider-license-section" title="Thông tin bản quyền">
            <KeyValueList
              items={[
                {
                  key: 'product',
                  label: 'Sản phẩm',
                  value: license.productName,
                },
                {
                  key: 'plan',
                  label: 'Gói cấp phép',
                  value: license.plan.name,
                },
                {
                  key: 'version',
                  label: 'Phiên bản gói',
                  value: license.plan.version,
                },
                {
                  key: 'id',
                  label: 'Mã bản quyền',
                  value: <ProviderLicenseId value={license.publicLicenseId} />,
                },
                {
                  key: 'created',
                  label: 'Ngày phát hành / tạo',
                  value: providerLicenseDate(license.createdAt),
                },
                {
                  key: 'expiry',
                  label: 'Ngày hết hạn',
                  value: providerLicenseDate(license.expiresAt),
                },
                {
                  key: 'status',
                  label: 'Trạng thái',
                  value: providerLicenseLabels[license.status],
                },
              ]}
            />
          </Section>
          <Section className="provider-license-section" title={license.fulfillmentMode === 'PROVIDER_HANDOFF' ? 'Bàn giao và sử dụng khóa' : 'Thiết bị đang kích hoạt'}>
            {license.fulfillmentMode === 'PROVIDER_HANDOFF' ? (
              <>
                <p className="provider-license-meta">{providerHandoffStatus(license)?.label}</p>
                <p><strong>Bàn giao</strong> · {
                  license.providerDeliveryStatus === 'DELIVERED' ? 'Đã bàn giao khóa'
                    : license.providerDeliveryStatus === 'FAILED' ? 'Bàn giao cần xử lý'
                      : (license.providerRevision ?? 0) > 1 ? 'Đang chờ bàn giao thay đổi' : 'Chờ bàn giao'
                }</p>
                <p><strong>Kích hoạt khóa hiện hành</strong> · {
                  first ? `${tracking ? 'Đã từng kích hoạt' : 'Lần đầu ghi nhận'} lúc ${new Date(first).toLocaleString('vi-VN')}`
                    : tracking === false ? 'Chưa có dữ liệu kích hoạt trước khi bắt đầu theo dõi'
                      : tracking ? 'Chưa kích hoạt'
                        : license.providerCurrentKeyDelivered && activation.isLoading ? 'Đang tải' : 'Chưa xác định'
                }</p>
                <p>Gói cho phép tối đa {license.maxActiveDevices} thiết bị</p>
                <ProviderRegisteredDevices key={license.id} license={license} activation={activation.data} scope="provider" />
              </>
            ) : <p><strong>{license.activeDeviceCount} / {license.maxActiveDevices} thiết bị</strong></p>}
          </Section>
          <Section className="provider-license-section" title="Ghi nhận blockchain">
            <Link className="provider-drawer-verify-link" to={`/verify?publicLicenseId=${encodeURIComponent(license.publicLicenseId)}`}>Xem lịch sử giấy phép</Link>
            <KeyValueList
              items={[
                {
                  key: 'finality',
                  label: 'Trạng thái',
                  value: providerFinalityLabel(license.finality),
                },
                {
                  key: 'confirmations',
                  label: 'Số xác nhận đã ghi nhận',
                  value: license.confirmationCount,
                },
              ]}
            />
            <details className="provider-license-technical">
              <summary>Thông tin kỹ thuật</summary>
              <dl>
                <dt>Finality gốc</dt>
                <dd>{license.finality}</dd>
                {command ? (
                  <>
                    <dt>Mã yêu cầu</dt>
                    <dd><CodeValue value={command.commandId} /></dd>
                  </>
                ) : null}
                {license.transactionHash ? (
                  <>
                    <dt>Giao dịch bản quyền</dt>
                    <dd><CodeValue value={license.transactionHash} /></dd>
                  </>
                ) : null}
                {command?.transactionHash ? (
                  <>
                    <dt>Giao dịch yêu cầu</dt>
                    <dd><CodeValue value={command.transactionHash} /></dd>
                  </>
                ) : null}
                {license.blockNumber != null ? (
                  <>
                    <dt>Số block</dt>
                    <dd>{license.blockNumber}</dd>
                  </>
                ) : null}
              </dl>
            </details>
          </Section>
          <Section className="provider-license-section" title="Lịch sử thao tác">
            {history.isPending ? (
              <LoadingState variant="list" label="Đang tải lịch sử thao tác" rows={2} />
            ) : history.isError ? (
              <ErrorState
                title="Không thể tải lịch sử thao tác"
                message="Thử lại để xem lịch sử thao tác bản quyền."
                action={
                  <Button loading={history.isFetching} onClick={() => void history.refetch()}>
                    Thử lại
                  </Button>
                }
              />
            ) : !history.data?.length ? (
              <p className="provider-license-meta">Chưa có lịch sử thao tác nào.</p>
            ) : (
              <Timeline
                className="provider-license-history"
                items={history.data.map((item) => {
                  const statusInfo = historyStatusTag[item.status] ?? {
                    color: 'default',
                    label: item.status,
                  };
                  const requestedAt = formatHistoryDate(item.requestedAt) ?? 'Chưa có thông tin';
                  const confirmedAt = formatHistoryDate(item.confirmedAt);
                  return {
                    key: item.commandId,
                    color:
                      item.status === 'CONFIRMED'
                        ? 'green'
                        : ['RETRYABLE_FAILED', 'DEAD_LETTER', 'ABANDONED'].includes(item.status)
                          ? 'red'
                          : 'blue',
                    children: (
                      <div className="provider-license-history-item">
                        <div className="provider-license-history-head">
                          <strong>{providerActionLabels[item.action] ?? item.action}</strong>
                          <Tag color={statusInfo.color}>{statusInfo.label}</Tag>
                        </div>
                        <p className="provider-license-meta">
                          Người thực hiện: {item.actorName || item.actorUserId || 'Hệ thống'} · {requestedAt}
                        </p>
                        {item.reason ? <p>Lý do: {item.reason}</p> : null}
                        {confirmedAt ? (
                          <p className="provider-license-meta">Xác nhận lúc: {confirmedAt}</p>
                        ) : null}
                      </div>
                    ),
                  };
                })}
              />
            )}
          </Section>
          <ProviderLicenseActions
            license={license}
            disabled={disabled}
            pending={pending}
            onAction={onAction}
            inline
          />
        </>
      ) : null}
    </Drawer>
  );
}

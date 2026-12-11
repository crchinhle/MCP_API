/**
 * Màn hình quản lý danh sách bản quyền của nhà cung cấp (tầng presentation).
 * Hỗ trợ lọc theo trạng thái/blockchain/khách hàng/sản phẩm, xem chi tiết, theo dõi kích hoạt và gửi lệnh vòng đời on-chain.
 */
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Modal,
  Pagination,
  Select,
  Table,
  Tooltip,
} from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { describeApiError } from '../../application/auth/authContext';
import {
  providerActionLabels,
  providerFinalityLabels,
  providerLicenseActions,
  providerLicenseDate,
  providerLicenseLabels,
  useLicenseLifecycle,
  usePhase6Command,
  useProviderLicenses,
  useProviderActivationSummary,
  type ProviderLifecycleAction,
} from '../../application/licenses/licenseQueries';
import {
  PageHeader,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadingState,
  Section,
  useDebouncedValue,
} from '../components/WorkspacePrimitives';
import {
  ProviderLicenseActions,
  ProviderLicenseId,
  ProviderLicenseStatus,
  ProviderLicenseStatusNote,
} from '../components/ProviderLicenseSummary';
import { ProviderLicenseDetailsDrawer } from '../components/ProviderLicenseDetailsDrawer';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { paginationTextControls } from '../theme';

const mobileQuery = '(max-width: 767px)';
// Ánh xạ trạng thái lệnh vòng đời on-chain sang tiêu đề và mô tả hiển thị trên thông báo.
const commandMessages: Record<string, [string, string]> = {
  PENDING: ['Đang chờ xử lý', 'Hệ thống đang xử lý và chờ xác nhận.'],
  SUBMITTED: [
    'Yêu cầu đang được xử lý',
    'Yêu cầu đã được gửi lên blockchain và đang chờ xác nhận.',
  ],
  SUBMITTED_UNKNOWN: [
    'Đang kiểm tra kết quả yêu cầu',
    'Hệ thống đang đối soát kết quả. Vui lòng kiểm tra trạng thái trước khi thực hiện lại.',
  ],
  CONFIRMED: [
    'Đã xác nhận',
    'Yêu cầu đã được xác nhận. Đang cập nhật trạng thái bản quyền.',
  ],
  RETRYABLE_FAILED: [
    'Yêu cầu chưa hoàn tất',
    'Vui lòng kiểm tra trạng thái trước khi thực hiện lại.',
  ],
  DEAD_LETTER: [
    'Yêu cầu cần được kiểm tra thêm',
    'Vui lòng liên hệ bộ phận hỗ trợ.',
  ],
  ABANDONED: [
    'Đã dừng theo dõi yêu cầu',
    'Vui lòng kiểm tra trạng thái bản quyền mới nhất trước khi thực hiện lại.',
  ],
  SUPERSEDED: [
    'Yêu cầu đã được thay thế',
    'Vui lòng kiểm tra trạng thái bản quyền mới nhất.',
  ],
};
// Trạng thái bản quyền kỳ vọng sau khi lệnh vòng đời tương ứng được xác nhận và đồng bộ projection.
const targetStatuses = {
  SUSPEND_LICENSE: 'SUSPENDED',
  RESUME_LICENSE: 'ACTIVE',
  REVOKE_LICENSE: 'REVOKED',
};

/**
 * Định dạng thời điểm mở hộp thoại xác nhận thao tác theo dạng HH:mm dd/MM/yyyy.
 */
function formatActionTimestamp(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${hh}:${min} ${dd}/${mm}/${yyyy}`;
}

/**
 * Màn hình quản lý bản quyền đã phát hành cho nhà cung cấp.
 * Đồng bộ bộ lọc và bản quyền đang xem qua URL query params, đồng thời polling trạng thái lệnh vòng đời sau khi gửi mutation.
 */
export function ProviderLicensesScreen() {
  const licenses = useProviderLicenses();
  const queryClient = useQueryClient();
  const isMobile = useMediaQuery(mobileQuery);
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const debouncedSearch = useDebouncedValue(search);
  const requestedStatus = params.get('status') ?? '';
  const customer = params.get('customer') ?? '';
  const product = params.get('product') ?? '';
  const status = Object.hasOwn(providerLicenseLabels, requestedStatus)
    ? requestedStatus
    : '';
  const requestedFinality = params.get('finality') ?? '';
  const finality = Object.hasOwn(providerFinalityLabels, requestedFinality)
    ? requestedFinality
    : '';
  // Cập nhật bộ lọc lên URL; xóa page khi đổi tiêu chí lọc và dùng replace cho ô tìm kiếm để tránh làm đầy lịch sử trình duyệt.
  const setFilter = (key: string, value: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(key, value);
        else next.delete(key);
        if (key !== 'page') next.delete('page');
        return next;
      },
      { replace: key === 'q' },
    );
  const clearFilters = () =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      ['q', 'status', 'finality', 'customer', 'product', 'page'].forEach((key) => next.delete(key));
      return next;
    });
  const allLicenses = useMemo(() => licenses.data ?? [], [licenses.data]);
  const rows = useMemo(
    () =>
      allLicenses.filter(
        (license) =>
          (!status || license.status === status) &&
          (!finality || license.finality === finality) &&
          (!customer || license.customerId === customer) &&
          (!product || license.productId === product) &&
          `${license.productName} ${license.publicLicenseId} ${license.plan.name} ${license.customerName ?? ''}`
            .toLocaleLowerCase('vi')
            .includes(debouncedSearch.trim().toLocaleLowerCase('vi')),
      ),
    [allLicenses, status, finality, customer, product, debouncedSearch],
  );
  const { data: activationRows, isFetching: activationLoading } = useProviderActivationSummary(allLicenses);
  const activationById = useMemo(
    () => new Map((activationRows ?? []).map((row) => [row.licenseId, row])),
    [activationRows],
  );
  // Thống kê số khóa đã xác nhận kích hoạt và chưa xác định cho các bản quyền giao theo chế độ PROVIDER_HANDOFF.
  const { delivered, confirmed, unknown } = useMemo(() => {
    const deliveredRows = rows.filter(
      (license) => license.fulfillmentMode === 'PROVIDER_HANDOFF' && license.providerCurrentKeyDelivered,
    );
    const confirmedCount = deliveredRows.filter((license) => {
      const activation = activationById.get(license.id);
      return activation?.keyVersion === license.keyVersion && Boolean(activation?.firstActivatedAt);
    }).length;
    const unknownCount = deliveredRows.filter((license) => {
      const activation = activationById.get(license.id);
      return (
        activation?.keyVersion !== license.keyVersion ||
        (!activation.firstActivatedAt && !activation.trackingComplete)
      );
    }).length;
    return { delivered: deliveredRows, confirmed: confirmedCount, unknown: unknownCount };
  }, [rows, activationById]);
  const providerFilters = (id: 'customerId' | 'productId', label: 'customerName' | 'productName') =>
    [...new Map((licenses.data ?? []).flatMap(license => {
      const value = license[id];
      return value ? [[value, { value, label: license[label] ?? value }] as const] : [];
    })).values()];
  const requestedPage = Number(params.get('page') ?? 1);
  const page = Math.min(
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1,
    Math.max(1, Math.ceil(rows.length / 10)),
  );
  const detailId = params.get('licenseId');
  const setDetailId = (id: string | null) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (id) next.set('licenseId', id);
    else next.delete('licenseId');
    return next;
  });
  const detail = licenses.data?.find((license) => license.id === detailId);
  const lifecycle = useLicenseLifecycle();
  const sending = useRef(false);
  const refreshedCommand = useRef<string | undefined>(undefined);
  const [selected, setSelected] = useState<{
    licenseId: string;
    action: ProviderLifecycleAction;
  } | null>(null);
  const selectedLicense = licenses.data?.find(
    (license) => license.id === selected?.licenseId,
  );
  const [reason, setReason] = useState('');
  const [confirmedChecked, setConfirmedChecked] = useState(false);
  const [openedAt, setOpenedAt] = useState('');
  const [mutationError, setMutationError] = useState('');
  const [command, setCommand] = useState<{
    commandId: string;
    status: string;
    licenseId: string;
    action: ProviderLifecycleAction;
  } | null>(null);
  const commandStatus = usePhase6Command(command?.commandId);
  const currentCommandStatus =
    commandStatus.data?.status ?? command?.status ?? '';
  const commandProjection = licenses.data?.find(
    (license) => license.id === command?.licenseId,
  );
  const projectionUpdated = Boolean(
    command && commandProjection?.status === targetStatuses[command.action],
  );
  const commandUnresolved = Boolean(
    command &&
    !['CONFIRMED', 'DEAD_LETTER', 'ABANDONED', 'SUPERSEDED'].includes(
      currentCommandStatus,
    ),
  );
  // Khóa thao tác khi danh sách lỗi, đang gửi mutation, có lệnh chưa kết thúc hoặc projection chưa khớp trạng thái đích.
  const disabledFor = (id: string) =>
    licenses.isError ||
    lifecycle.isPending ||
    commandUnresolved ||
    Boolean(
      command?.licenseId === id &&
      !(currentCommandStatus === 'CONFIRMED' && projectionUpdated),
    );

  // Khi lệnh vòng đời đã CONFIRMED, invalidateQueries để tải lại dữ liệu và tiếp tục polling mỗi 2 giây tới khi projection cập nhật xong.
  useEffect(() => {
    if (!command || currentCommandStatus !== 'CONFIRMED') return;
    if (refreshedCommand.current !== command.commandId) {
      refreshedCommand.current = command.commandId;
      void queryClient.invalidateQueries({
        queryKey: ['licenses', 'provider'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['licenses', 'lifecycle-history', command.licenseId],
      });
    }
    if (projectionUpdated) return;
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({
        queryKey: ['licenses', 'provider'],
      });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [command, currentCommandStatus, projectionUpdated, queryClient]);

  const selectAction = (
    license: LicenseProjectionDto,
    action: ProviderLifecycleAction,
  ) => {
    if (
      disabledFor(license.id) ||
      !providerLicenseActions(license).includes(action)
    )
      return;
    setReason('');
    setConfirmedChecked(false);
    setOpenedAt(formatActionTimestamp(new Date()));
    setMutationError('');
    setSelected({ licenseId: license.id, action });
  };
  const validReason = reason.trim().length >= 3 && reason.trim().length <= 500;
  // Gửi lệnh thay đổi vòng đời bản quyền sau khi kiểm tra lý do, xác nhận người dùng và chặn gửi trùng bằng ref.
  const run = () => {
    if (
      !selected ||
      !selectedLicense ||
      !validReason ||
      !confirmedChecked ||
      sending.current ||
      disabledFor(selected.licenseId) ||
      !providerLicenseActions(selectedLicense).includes(selected.action)
    )
      return;
    sending.current = true;
    setMutationError('');
    const current = selected;
    const note = reason.trim();
    lifecycle.mutate(
      {
        licenseId: current.licenseId,
        command: current.action,
        reason: note,
        confirmed: true,
      },
      {
        onSuccess: (result) => {
          setCommand({
            ...current,
            commandId: result.commandId,
            status: result.status,
          });
          setSelected(null);
          setReason('');
          setConfirmedChecked(false);
        },
        onError: (cause) =>
          setMutationError(
            describeApiError(
              cause,
              'Không thể gửi yêu cầu thay đổi trạng thái. Vui lòng thử lại.',
            ),
          ),
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };
  const renderActions = (license: LicenseProjectionDto) => (
    <div className="provider-license-actions">
      <Button
        size="small"
        onClick={() => setDetailId(license.id)}
        aria-describedby={`provider-license-product-${license.id}`}
      >
        Xem chi tiết
      </Button>
      <ProviderLicenseActions
        license={license}
        disabled={disabledFor(license.id)}
        pending={lifecycle.isPending && selected?.licenseId === license.id}
        onAction={(action) => selectAction(license, action)}
      />
    </div>
  );
  const identity = (license: LicenseProjectionDto) => (
    <div className="provider-license-cell">
      <button
        type="button"
        id={`provider-license-product-${license.id}`}
        className="provider-license-product"
        onClick={() => setDetailId(license.id)}
      >
        {license.productName}
      </button>
      {license.customerName && <span className="provider-license-meta">{license.customerName}</span>}
      <ProviderLicenseId value={license.publicLicenseId} />
    </div>
  );
  const plan = (license: LicenseProjectionDto) => (
    <div className="provider-license-cell">
      <span>
        {license.plan.name}{' '}
        <span className="provider-license-meta">v{license.plan.version}</span>
      </span>
      <span className="provider-license-meta">
        {Number.isFinite(Date.parse(license.expiresAt))
          ? `Hết hạn ${providerLicenseDate(license.expiresAt)}`
          : 'Chưa có thông tin'}
      </span>
    </div>
  );
  const devices = (license: LicenseProjectionDto) => {
    const activation = activationById.get(license.id);
    const active = license.fulfillmentMode === 'PROVIDER_HANDOFF'
      ? activation?.keyVersion === license.keyVersion ? activation.activeDevices : null
      : license.activeDeviceCount;
    return (
    <Tooltip title={active == null ? `Số thiết bị đang sử dụng: Chưa xác định / hạn mức thiết bị: ${license.maxActiveDevices}` : 'Số thiết bị đang sử dụng / hạn mức thiết bị'}>
      <span className="provider-license-devices" aria-label={active == null ? `Chưa xác định / ${license.maxActiveDevices} thiết bị` : undefined} tabIndex={active == null ? 0 : undefined}>
        {active == null ? (
          <>
            <span>—/{license.maxActiveDevices}</span>
            <span className="provider-license-device-unknown">Chưa xác định</span>
          </>
        ) : `${active}/${license.maxActiveDevices}`}
      </span>
    </Tooltip>
    );
  };
  const commandMessage = commandMessages[currentCommandStatus] ?? [
    'Đang kiểm tra yêu cầu',
    'Vui lòng tải lại trạng thái để kiểm tra thông tin mới nhất.',
  ];
  const actionLabel = selected
    ? providerActionLabels[selected.action].toLocaleLowerCase('vi')
    : '';

  return (
    <div className="provider-licenses-screen provider-workspace">
      {licenses.isSuccess && detailId && !detail ? <Alert showIcon type="warning" title="Không tìm thấy bản quyền trong danh sách của bạn." action={<Button onClick={() => setDetailId(null)}>Đóng</Button>} /> : null}
      <PageHeader
        title="Bản quyền"
        description="Theo dõi trạng thái, thiết bị và thao tác trên các bản quyền đã phát hành."
      />
      <Section title="Danh sách bản quyền">
      <FilterBar className="provider-license-toolbar" ariaLabel="Bộ lọc bản quyền">
        <Input.Search
          className="provider-license-search"
          aria-label="Tìm bản quyền"
          placeholder="Tìm tên sản phẩm hoặc mã bản quyền"
          allowClear
          value={search}
          onChange={(event) => setFilter('q', event.target.value)}
        />
        <Select
          aria-label="Lọc trạng thái bản quyền"
          value={status}
          onChange={(value) => setFilter('status', value)}
          options={[
            { value: '', label: 'Tất cả trạng thái' },
            ...Object.entries(providerLicenseLabels).map(([value, label]) => ({
              value,
              label,
            })),
          ]}
        />
        <details
          className="provider-license-advanced"
          open={finality ? true : undefined}
        >
          <summary>Bộ lọc nâng cao</summary>
          <Select
            aria-label="Lọc blockchain"
            value={finality}
            onChange={(value) => setFilter('finality', value)}
            options={[
              { value: '', label: 'Tất cả tình trạng blockchain' },
              ...Object.entries(providerFinalityLabels).map(
                ([value, label]) => ({
                  value,
                  label: value === 'CONFIRMED' ? 'Đã xác nhận' : label,
                }),
              ),
            ]}
          />
          <Select aria-label="Lọc người nhận" value={customer} onChange={value => setFilter('customer', value)}
            options={[{ value: '', label: 'Tất cả người nhận' }, ...providerFilters('customerId', 'customerName')]} />
          <Select aria-label="Lọc sản phẩm" value={product} onChange={value => setFilter('product', value)}
            options={[{ value: '', label: 'Tất cả sản phẩm' }, ...providerFilters('productId', 'productName')]} />
        </details>
      </FilterBar>
      {(!licenses.isPending && !licenses.isError) || (!licenses.isError && delivered.length > 0) ? (
        <div className="provider-license-summary-bar">
          {!licenses.isPending && !licenses.isError ? (
            <p className="provider-license-results provider-license-results--primary" role="status">
              {rows.length} bản quyền
              {rows.some((license) => license.status === 'PENDING_ONCHAIN')
                ? ` · ${rows.filter((license) => license.status === 'PENDING_ONCHAIN').length} đang phát hành`
                : ''}
            </p>
          ) : null}
          {!licenses.isError && delivered.length > 0 && (
            <p className="provider-license-results provider-license-results--secondary" role="status">
              {activationLoading && !activationRows ? 'Đang đọc trạng thái kích hoạt'
                : unknown > 0 ? `${confirmed} khóa đã xác nhận từng kích hoạt · ${unknown} khóa chưa xác định`
                  : `${confirmed}/${delivered.length} khóa đã từng kích hoạt`}
            </p>
          )}
        </div>
      ) : null}
      {command ? (
        <Alert
          className="provider-license-command"
          showIcon
          type={
            currentCommandStatus === 'CONFIRMED'
              ? 'success'
              : currentCommandStatus === 'DEAD_LETTER'
                ? 'error'
                : ['RETRYABLE_FAILED', 'ABANDONED', 'SUPERSEDED'].includes(
                      currentCommandStatus,
                    )
                  ? 'warning'
                  : 'info'
          }
          title={commandMessage[0]}
          description={
            <>
              <p>
                {['PENDING', 'SUBMITTED', 'SUBMITTED_UNKNOWN'].includes(
                  currentCommandStatus,
                )
                  ? `Đã tiếp nhận yêu cầu ${providerActionLabels[command.action].toLocaleLowerCase('vi')}. `
                  : ''}
                {currentCommandStatus === 'CONFIRMED' && projectionUpdated
                  ? 'Yêu cầu đã được xác nhận. Trạng thái bản quyền đã được cập nhật.'
                  : commandMessage[1]}
              </p>
              <details className="provider-license-technical">
                <summary>Thông tin kỹ thuật</summary>
                <p>Mã yêu cầu: {command.commandId}</p>
                <p>Trạng thái yêu cầu: {currentCommandStatus}</p>
                {commandStatus.data?.transactionHash ? (
                  <p>Giao dịch: {commandStatus.data.transactionHash}</p>
                ) : null}
              </details>
            </>
          }
        />
      ) : null}
      {commandStatus.isError ? (
        <ErrorState
          message=""
          title="Không thể tải trạng thái yêu cầu"
          action={
            <Button
              loading={commandStatus.isFetching}
              onClick={() => void commandStatus.refetch()}
            >
              Thử lại
            </Button>
          }
        />
      ) : null}
      {licenses.isPending ? (
        <LoadingState variant={isMobile ? 'list' : 'table'} label="Đang tải danh sách bản quyền" rows={5} />
      ) : licenses.isError ? (
        <ErrorState title="Không thể tải danh sách bản quyền" message="Thử lại để xem danh sách bản quyền của bạn."
          action={<Button loading={licenses.isFetching} onClick={() => void licenses.refetch()}>Thử lại</Button>} />
      ) : !rows.length ? (
        <EmptyState title={licenses.data?.length ? 'Không tìm thấy bản quyền phù hợp' : 'Chưa có bản quyền nào được phát hành'}
          description={licenses.data?.length ? 'Thử thay đổi từ khóa hoặc bộ lọc.' : 'Các bản quyền sẽ xuất hiện tại đây khi khách hàng hoàn tất quy trình mua và hệ thống ghi nhận dữ liệu phát hành.'}
          action={search || status || finality || customer || product ? <Button onClick={clearFilters}>Xóa bộ lọc</Button> : undefined} />
      ) : (
        <>
          {isMobile ? (
            <ul className="provider-license-mobile-list">
              {rows.slice((page - 1) * 10, page * 10).map((license) => (
                <li key={license.id}>
                  <div className="provider-card-head">
                    <button
                      type="button"
                      id={`provider-license-product-${license.id}`}
                      className="provider-license-product"
                      onClick={() => setDetailId(license.id)}
                    >
                      {license.productName}
                    </button>
                    <ProviderLicenseStatus license={license} secondary={false} />
                  </div>
                  <div className="provider-license-card-sub">
                    {license.customerName ? <span className="provider-license-meta">{license.customerName}</span> : null}
                    <ProviderLicenseId value={license.publicLicenseId} />
                    <ProviderLicenseStatusNote license={license} />
                  </div>
                  <dl className="provider-card-grid">
                    <div>
                      <dt>Gói</dt>
                      <dd>
                        {license.plan.name}{' '}
                        <span className="provider-license-meta">v{license.plan.version}</span>
                      </dd>
                    </div>
                    <div>
                      <dt>Hết hạn</dt>
                      <dd>
                        {Number.isFinite(Date.parse(license.expiresAt))
                          ? <span className="provider-nowrap">{providerLicenseDate(license.expiresAt)}</span>
                          : 'Chưa có thông tin'}
                      </dd>
                    </div>
                    <div className="provider-card-grid-full">
                      <dt>Thiết bị</dt>
                      <dd>{devices(license)}</dd>
                    </div>
                  </dl>
                  {renderActions(license)}
                </li>
              ))}
            </ul>
          ) : (
            <DataTableFrame ariaLabel="Bảng bản quyền">
            <Table<LicenseProjectionDto>
              className="provider-license-table"
              rowKey="id"
              tableLayout="fixed"
              scroll={{ x: 802 }}
              pagination={false}
              dataSource={rows.slice((page - 1) * 10, page * 10)}
              columns={[
                {
                  title: 'Sản phẩm / mã bản quyền',
                  width: 176,
                  render: (_, license) => identity(license),
                },
                {
                  title: 'Gói cấp phép',
                  width: 124,
                  render: (_, license) => plan(license),
                },
                {
                  title: 'Trạng thái',
                  width: 160,
                  render: (_, license) => (
                    <ProviderLicenseStatus license={license} />
                  ),
                },
                {
                  title: 'Thiết bị',
                  width: 102,
                  render: (_, license) => devices(license),
                },
                {
                  title: 'Hành động',
                  width: 240,
                  render: (_, license) => renderActions(license),
                },
              ]}
            />
            </DataTableFrame>
          )}
          <Pagination
            className="provider-license-pagination"
            {...paginationTextControls}
            current={page}
            total={rows.length}
            pageSize={10}
            showSizeChanger={false}
            hideOnSinglePage
            onChange={(next) => setFilter('page', String(next))}
          />
        </>
      )}
      </Section>
      <ProviderLicenseDetailsDrawer
        fullScreen={isMobile}
        license={detail}
        onClose={() => setDetailId(null)}
        onRefresh={() => void licenses.refetch()}
        refreshing={licenses.isFetching}
        refreshError={licenses.isError}
        disabled={detail ? disabledFor(detail.id) : true}
        pending={lifecycle.isPending && selected?.licenseId === detailId}
        onAction={(action) => {
          if (detail) selectAction(detail, action);
        }}
        command={
          command?.licenseId === detailId
            ? {
                commandId: command.commandId,
                transactionHash: commandStatus.data?.transactionHash,
              }
            : undefined
        }
      />
      <Modal
        destroyOnHidden
        open={Boolean(selected)}
        title={`${selected ? providerActionLabels[selected.action] : ''} bản quyền?`}
        okText={`Xác nhận ${actionLabel}`}
        cancelText="Hủy"
        confirmLoading={lifecycle.isPending}
        okButtonProps={{
          danger: selected?.action === 'REVOKE_LICENSE',
          disabled:
            !validReason ||
            !confirmedChecked ||
            lifecycle.isPending ||
            !selectedLicense ||
            Boolean(selected && disabledFor(selected.licenseId)),
        }}
        cancelButtonProps={{ disabled: lifecycle.isPending }}
        keyboard={!lifecycle.isPending}
        mask={{ closable: !lifecycle.isPending }}
        onCancel={() => {
          if (!lifecycle.isPending) {
            setSelected(null);
            setReason('');
            setConfirmedChecked(false);
            setMutationError('');
          }
        }}
        onOk={run}
      >
        <div className="provider-license-confirmation">
          <p>
            {selected?.action === 'REVOKE_LICENSE'
              ? 'Đây là thao tác có ảnh hưởng đến quyền sử dụng phần mềm. Vui lòng kiểm tra đúng bản quyền trước khi xác nhận.'
              : selected?.action === 'RESUME_LICENSE'
                ? 'Bạn đang yêu cầu chuyển bản quyền trở lại trạng thái hoạt động. Yêu cầu sẽ được xử lý và cập nhật theo quy trình blockchain của hệ thống.'
                : 'Yêu cầu tạm ngưng sẽ được xử lý và cập nhật trạng thái theo quy trình blockchain của hệ thống.'}
          </p>
          <strong>{selectedLicense?.productName}</strong>
          <code>{selectedLicense?.publicLicenseId}</code>
          <p className="provider-license-meta">
            Thời điểm: hiện tại – {openedAt}
          </p>
          {mutationError ? (
            <ErrorState message="" title={mutationError} />
          ) : null}
          <label htmlFor="provider-license-reason">
            Lý do {actionLabel}
          </label>
          <Input.TextArea
            id="provider-license-reason"
            disabled={lifecycle.isPending}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            showCount
            maxLength={500}
            aria-describedby="provider-license-reason-help"
          />
          <span
            id="provider-license-reason-help"
            className="provider-license-meta"
          >
            Nhập lý do có ít nhất 3 ký tự (tối đa 500 ký tự).
          </span>
          <Checkbox
            checked={confirmedChecked}
            disabled={lifecycle.isPending}
            onChange={(event) => setConfirmedChecked(event.target.checked)}
          >
            Tôi xác nhận {actionLabel} bản quyền {selectedLicense?.publicLicenseId ?? ''}
            {selectedLicense?.customerName ? ` của khách hàng ${selectedLicense.customerName}` : ''} và hiểu thao tác này có hiệu lực ngay.
          </Checkbox>
        </div>
      </Modal>
    </div>
  );
}

import {
  KeyOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Alert, Button, Input, Modal, Pagination, Table } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { ApiRequestError, requestJson } from '../../application/auth/authContext';
import {
  activationKeyErrorLabel,
  licenseStatusLabel as statusLabel,
  providerHandoffStatus,
  providerLicenseReady,
  useAcknowledgeActivationKey,
  useLicenseDevices,
  useLicenses,
  useProviderActivationDetail,
  useRequestLicensingActionVerification,
  useResolveLicensingAction,
  useRetrieveActivationKey,
} from '../../application/licenses/licenseQueries';
import type { StatusTone } from '../../domain/workspace';
import type { LicenseDeviceDto, LicenseProjectionDto } from '../../infrastructure/api/generated';
import { LicenseRecoveryPanel } from '../components/LicenseRecoveryPanel';
import { LicensingEmailActionPanel } from '../components/LicensingEmailActionPanel';
import { ProviderHandoffNotice } from '../components/ProviderHandoffNotice';
import { ProviderRegisteredDevices } from '../components/ProviderRegisteredDevices';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  KeyValueList,
  LoadingOverlay,
  LoadingState,
  PageHeader,
  Section,
  StatusChip,
  useDebouncedValue,
} from '../components/WorkspacePrimitives';
import { paginationTextControls } from '../theme';

type LicenseTab = 'overview' | 'key' | 'devices';
const pendingLicenseActionKey = 'emukey-pending-license-action';

const LICENSE_TABS: [string, string][] = [
  ['all', 'Tất cả'],
  ['ACTIVE', 'Đang hoạt động'],
  ['expiring', 'Sắp hết hạn'],
  ['PENDING_ONCHAIN', 'Đang cấp'],
  ['EXPIRED', 'Đã hết hạn'],
  ['SUSPENDED', 'Tạm ngưng'],
  ['REVOKED', 'Đã thu hồi'],
];

function parseFilterParam(param: string | null): string {
  if (!param) return 'all';
  const lower = param.toLowerCase();
  if (lower === 'active') return 'ACTIVE';
  if (lower === 'expiring') return 'expiring';
  if (lower === 'pending_onchain') return 'PENDING_ONCHAIN';
  if (lower === 'expired') return 'EXPIRED';
  if (lower === 'suspended') return 'SUSPENDED';
  if (lower === 'revoked') return 'REVOKED';
  return param;
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date(value));
}

function licenseStatusTone(status: string): StatusTone {
  if (status === 'ACTIVE') return 'success';
  if (status === 'PENDING_ONCHAIN' || status === 'SUSPENDED') return 'warning';
  if (status === 'EXPIRED' || status === 'REVOKED') return 'error';
  return 'neutral';
}

function useCompactViewport(maxWidth = 768): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(`(max-width: ${maxWidth}px)`).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [maxWidth]);

  return compact;
}

export function BuyerLicenseHubScreen() {
  const navigate = useNavigate();
  const isCompact = useCompactViewport(768);
  const licenses = useLicenses();
  const retrieve = useRetrieveActivationKey();
  const acknowledge = useAcknowledgeActivationKey();
  const actionEmail = useRequestLicensingActionVerification();
  const [searchParams, setSearchParams] = useSearchParams();
  const rows = licenses.data ?? [];
  const [selectedId, setSelectedId] = useState(searchParams.get('licenseId') ?? '');
  const urlFilter = parseFilterParam(searchParams.get('filter') ?? searchParams.get('status'));
  const [filter, setFilter] = useState(urlFilter);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query);
  const [page, setPage] = useState(1);

  useEffect(() => {
    setFilter(urlFilter);
  }, [urlFilter]);

  const handleFilterChange = (nextFilter: string) => {
    setFilter(nextFilter);
    setPage(1);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (nextFilter === 'all') {
          next.delete('filter');
          next.delete('status');
        } else {
          next.set('filter', nextFilter);
          next.delete('status');
        }
        return next;
      },
      { replace: false },
    );
  };

  const [tab, setTab] = useState<LicenseTab>(
    searchParams.has('recover') || searchParams.has('activate') || searchParams.has('actionToken')
      ? 'key'
      : 'overview',
  );
  const [activationKeys, setActivationKeys] = useState<
    Record<string, { value: string; keyVersion: number; recoveryCommandId?: string | undefined }>
  >({});
  const [copyStatus, setCopyStatus] = useState('');
  const [keyDialogId, setKeyDialogId] = useState<string>();
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const urlActionToken = searchParams.get('actionToken') ?? '';
  const [pendingActionToken, setPendingActionToken] = useState(() => {
    if (searchParams.get('recoveryCommand') && searchParams.get('recoveryLicense') === searchParams.get('licenseId')) {
      return '';
    }
    try {
      const pending = JSON.parse(sessionStorage.getItem(pendingLicenseActionKey) ?? 'null') as {
        token: string;
        until: number;
      } | null;
      return pending && pending.until > Date.now() ? pending.token : '';
    } catch {
      return '';
    }
  });
  const actionToken = urlActionToken || pendingActionToken;
  const resolution = useResolveLicensingAction(actionToken);
  const invalidActionLink =
    resolution.error instanceof ApiRequestError && [400, 401, 403, 404].includes(resolution.error.status);

  const nowMs = Date.now();
  const in30DaysMs = nowMs + 30 * 24 * 60 * 60 * 1000;

  const visibleRows = rows.filter((license) => {
    if (filter === 'ACTIVE') {
      if (license.status !== 'ACTIVE') return false;
      const expiresAt = new Date(license.expiresAt).getTime();
      if (Number.isFinite(expiresAt) && expiresAt <= nowMs) return false;
    } else if (filter === 'expiring') {
      if (license.status !== 'ACTIVE') return false;
      const expiresAt = new Date(license.expiresAt).getTime();
      if (!Number.isFinite(expiresAt) || expiresAt <= nowMs || expiresAt > in30DaysMs) return false;
    } else if (filter !== 'all') {
      if (license.status !== filter) return false;
    }
    return `${license.productName} ${license.plan.name} ${license.publicLicenseId} ${license.activationKeyLast4 ?? ''}`
      .toLocaleLowerCase('vi')
      .includes(debouncedQuery.trim().toLocaleLowerCase('vi'));
  });
  const selected = rows.find((license) => license.id === selectedId);
  const recoveryCommandId =
    searchParams.get('recoveryLicense') === selectedId
      ? searchParams.get('recoveryCommand') ?? undefined
      : undefined;
  const emailRecoveryToken =
    resolution.data?.action === 'KEY_RECOVERY' &&
    resolution.data.licenseId === selectedId &&
    !resolution.data.recoveryCommandId
      ? actionToken
      : '';
  const recoveryFocused = Boolean(recoveryCommandId || emailRecoveryToken);
  const providerManaged = selected?.fulfillmentMode === 'PROVIDER_HANDOFF';
  const selectedHandoff = selected ? providerHandoffStatus(selected) : null;
  const providerHandoffPending =
    Boolean(selected) &&
    providerManaged &&
    (selected.providerDeliveryStatus !== 'DELIVERED' ||
      (selectedHandoff !== null &&
        ['blockchain', 'review', 'handoff', 'failed'].includes(selectedHandoff.stage)));
  const effectiveTab: LicenseTab = providerHandoffPending && tab === 'devices' ? 'key' : tab;
  const devices = useLicenseDevices(providerManaged ? undefined : selected?.id);
  const activation = useProviderActivationDetail(
    providerManaged && !providerHandoffPending && effectiveTab === 'devices' ? selected : undefined,
    'customer',
  );
  const receipt = selected ? activationKeys[selected.id] : undefined;
  const activationKey =
    receipt && selected?.activationKeyTrustStatus === 'TRUSTED' && receipt.keyVersion === selected.keyVersion
      ? receipt.value
      : undefined;

  const clearPendingAction = useCallback(() => {
    setPendingActionToken('');
    try {
      sessionStorage.removeItem(pendingLicenseActionKey);
    } catch {
      /* Storage may be unavailable. */
    }
  }, []);

  const openRecoveryCommand = useCallback(
    (licenseId: string, commandId: string) => {
      clearPendingAction();
      setSelectedId(licenseId);
      setTab('key');
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete('actionToken');
          next.set('recoveryCommand', commandId);
          next.set('recoveryLicense', licenseId);
          next.set('licenseId', licenseId);
          next.set('recover', '1');
          return next;
        },
        { replace: true },
      );
    },
    [clearPendingAction, setSearchParams],
  );

  useEffect(() => {
    if (!urlActionToken) return;
    setPendingActionToken(urlActionToken);
    try {
      sessionStorage.setItem(
        pendingLicenseActionKey,
        JSON.stringify({ token: urlActionToken, until: Date.now() + 15 * 60_000 }),
      );
    } catch {
      /* Storage may be unavailable. */
    }
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('actionToken');
        return next;
      },
      { replace: true },
    );
  }, [urlActionToken, setSearchParams]);

  useEffect(() => {
    const action = resolution.data;
    if (!action) return;
    setFilter('all');
    if (!action.recoveryCommandId) {
      setSelectedId(action.licenseId);
      setTab('key');
    }
  }, [resolution.data]);

  useEffect(() => {
    const action = resolution.data;
    if (action?.action === 'KEY_RECOVERY' && action.recoveryCommandId) {
      openRecoveryCommand(action.licenseId, action.recoveryCommandId);
    }
  }, [openRecoveryCommand, resolution.data]);

  useEffect(() => {
    if (providerHandoffPending && tab === 'devices') {
      setTab('key');
    }
  }, [providerHandoffPending, tab]);

  if (actionToken && resolution.isPending) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Bản quyền của tôi" />
          <LoadingState variant="detail" label="Đang kiểm tra liên kết email" />
        </main>
      </div>
    );
  }

  if (actionToken && resolution.isError) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Bản quyền của tôi" />
          <ErrorState
            title={
              invalidActionLink
                ? 'Liên kết email không hợp lệ hoặc đã hết hạn.'
                : 'Chưa thể kiểm tra liên kết email. Vui lòng thử lại.'
            }
            message={
              invalidActionLink
                ? 'Mở lại bản quyền để yêu cầu email mới.'
                : 'Kiểm tra kết nối rồi tải lại trạng thái liên kết.'
            }
            action={
              invalidActionLink ? (
                <Button href="/buyer/licenses" onClick={clearPendingAction}>
                  Danh sách bản quyền
                </Button>
              ) : (
                <Button onClick={() => void resolution.refetch()}>Thử lại</Button>
              )
            }
          />
        </main>
      </div>
    );
  }

  if (resolution.data && resolution.data.action !== 'KEY_RECOVERY') {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader
            breadcrumb={[{ label: 'Bản quyền', to: '/buyer/licenses' }, { label: 'Xác nhận từ email' }]}
            title="Xác nhận thao tác bản quyền"
          />
          <LicensingEmailActionPanel action={resolution.data} token={actionToken} />
        </main>
      </div>
    );
  }

  if (licenses.isPending) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader
            title="Bản quyền của tôi"
            description="Quản lý mã bản quyền, hạn sử dụng, gia hạn và các thiết bị đã kích hoạt."
          />
          <LoadingState variant="table" rows={5} label="Đang tải danh sách bản quyền" />
        </main>
      </div>
    );
  }

  if (licenses.isError) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader
            title="Bản quyền của tôi"
            description="Quản lý mã bản quyền, hạn sử dụng, gia hạn và các thiết bị đã kích hoạt."
          />
          <ErrorState
            title="Không thể tải danh sách bản quyền."
            message="Không thể kết nối tới dịch vụ bản quyền. Vui lòng thử lại."
            onRetry={() => void licenses.refetch()}
          />
        </main>
      </div>
    );
  }

  if (!rows.length) {
    return (
      <div className="buyer-licenses-screen buyer-account-page">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader
            title="Bản quyền của tôi"
            description="Quản lý mã bản quyền, hạn sử dụng, gia hạn và các thiết bị đã kích hoạt."
          />
          <Section>
            <EmptyState
              compact
              icon={<SafetyCertificateOutlined />}
              title="Chưa có bản quyền"
              description="Các bản quyền phần mềm bạn đã mua sẽ xuất hiện tại đây để theo dõi và gia hạn."
              action={
                <Button type="primary" href="/buyer/products">
                  Khám phá sản phẩm
                </Button>
              }
            />
          </Section>
        </main>
      </div>
    );
  }

  const activeDevices = (devices.data ?? []).filter((device) => device.status === 'ACTIVE').length;
  const remainingDevices = Math.max((selected?.maxActiveDevices ?? 0) - activeDevices, 0);
  const openDetails = (id: string, nextTab: LicenseTab) => {
    setSelectedId(id);
    setTab(nextTab);
    setCopyStatus('');
    retrieve.reset();
  };

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = visibleRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const renderStatus = (row: LicenseProjectionDto) => {
    const progress = providerHandoffStatus(row);
    if (progress) {
      return <StatusChip tone={progress.tone}>{progress.label}</StatusChip>;
    }
    return (
      <StatusChip tone={licenseStatusTone(row.status)}>
        {row.status === 'PENDING_ONCHAIN' ? 'Đang cấp' : statusLabel(row.status)}
      </StatusChip>
    );
  };

  const renderActivationKeyCell = (value: string | null | undefined) =>
    value ? (
      <code className="buyer-license-key-mask">•••• {value}</code>
    ) : (
      <span
        className="buyer-license-key-empty"
        title="Mã chưa hiển thị hoặc được nhận một lần trong mục Chi tiết."
        aria-label="Chưa hiển thị mã bản quyền"
      >
        <span aria-hidden="true">—</span>
        <span className="sr-only">Chưa hiển thị mã</span>
      </span>
    );

  const renderScope = (row: LicenseProjectionDto) =>
    row.fulfillmentMode === 'PROVIDER_HANDOFF' ? (
      <div className="buyer-license-scope">
        <span className="buyer-license-scope-primary">{row.maxActiveDevices} thiết bị</span>
        <small className="buyer-license-scope-note">Bên bán quản lý</small>
      </div>
    ) : (
      <div className="buyer-license-scope">
        <span className="buyer-license-scope-primary">
          {row.activeDeviceCount}/{row.maxActiveDevices}
        </span>
        <small className="buyer-license-scope-note">Thiết bị đang dùng</small>
      </div>
    );

  const renderRowActions = (row: LicenseProjectionDto) => (
    <div className="buyer-license-table-actions">
      <Button size="small" onClick={() => openDetails(row.id, 'key')}>
        Chi tiết
      </Button>
      {row.fulfillmentMode !== 'PROVIDER_HANDOFF' ? (
        <Button size="small" onClick={() => openDetails(row.id, 'devices')}>
          Thiết bị
        </Button>
      ) : null}
      {['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(row.status) ? (
        <Button
          size="small"
          className="buyer-license-renew-btn"
          icon={<SyncOutlined aria-hidden="true" />}
          href={`/buyer/licenses/${encodeURIComponent(row.id)}/renew`}
        >
          Gia hạn
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="buyer-licenses-screen buyer-account-page">
      <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
        <PageHeader
          title="Bản quyền của tôi"
          description="Quản lý mã bản quyền, hạn sử dụng, gia hạn và các thiết bị đã kích hoạt."
        />

        <Section ariaLabel="Danh sách bản quyền" className="buyer-licenses-section">
          <div className="buyer-licenses-tabs" role="group" aria-label="Lọc theo trạng thái bản quyền">
            {LICENSE_TABS.map(([value, label]) => (
              <button
                key={value}
                className={filter === value ? 'active' : ''}
                aria-pressed={filter === value}
                onClick={() => handleFilterChange(value)}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>

          <FilterBar
            ariaLabel="Tìm kiếm bản quyền"
            actions={
              <span className="buyer-licenses-count">
                {visibleRows.length} / {rows.length} bản quyền
              </span>
            }
          >
            <div className="buyer-license-search-field">
              <Input.Search
                aria-label="Tìm bản quyền"
                placeholder="Tìm sản phẩm, gói, mã tra cứu hoặc 4 ký tự cuối"
                aria-describedby="buyer-license-search-hint"
                allowClear
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
              />
              <p className="buyer-license-search-hint" id="buyer-license-search-hint">
                Có thể tìm theo tên sản phẩm, tên gói, mã tra cứu hoặc 4 ký tự cuối của mã bản quyền.
              </p>
            </div>
          </FilterBar>

          {isCompact ? (
            visibleRows.length === 0 ? (
              <EmptyState compact icon={<KeyOutlined />} title="Không có bản quyền phù hợp bộ lọc." />
            ) : (
              <div className="buyer-license-card-list">
                {pagedRows.map((row) => (
                  <article className="buyer-license-card" key={row.id}>
                    <div className="buyer-license-card-head">
                      <div className="buyer-license-card-title">
                        <strong>{row.productName}</strong>
                        <small>{row.plan.name}</small>
                      </div>
                      {renderStatus(row)}
                    </div>
                    <KeyValueList
                      compact
                      items={[
                        {
                          key: 'lookup',
                          label: 'Mã tra cứu',
                          value: (
                            <CodeValue
                              copyLabel="Nhấn để sao chép mã bản quyền"
                              value={row.publicLicenseId}
                            />
                          ),
                        },
                        {
                          key: 'key',
                          label: 'Mã bản quyền',
                          value: renderActivationKeyCell(row.activationKeyLast4),
                        },
                        {
                          key: 'scope',
                          label: 'Phạm vi',
                          value:
                            row.fulfillmentMode === 'PROVIDER_HANDOFF'
                              ? `${row.maxActiveDevices} thiết bị · Bên bán quản lý`
                              : `${row.activeDeviceCount}/${row.maxActiveDevices} thiết bị`,
                        },
                        {
                          key: 'expires',
                          label: 'Hết hạn',
                          value: <span className="buyer-license-date">{dateLabel(row.expiresAt)}</span>,
                        },
                      ]}
                    />
                    <div className="buyer-license-card-actions">{renderRowActions(row)}</div>
                  </article>
                ))}
                {visibleRows.length > pageSize ? (
                  <div className="buyer-license-card-pagination">
                    <Pagination
                      {...paginationTextControls}
                      current={currentPage}
                      pageSize={pageSize}
                      total={visibleRows.length}
                      onChange={setPage}
                      showSizeChanger={false}
                      hideOnSinglePage
                    />
                  </div>
                ) : null}
              </div>
            )
          ) : (
            <DataTableFrame ariaLabel="Bảng danh sách bản quyền">
              <Table<LicenseProjectionDto>
                rowKey="id"
                dataSource={visibleRows}
                scroll={{ x: 960 }}
                pagination={{
                  ...paginationTextControls,
                  current: currentPage,
                  pageSize,
                  onChange: setPage,
                  showSizeChanger: false,
                  hideOnSinglePage: true,
                }}
                locale={{
                  emptyText: (
                    <EmptyState compact icon={<KeyOutlined />} title="Không có bản quyền phù hợp bộ lọc." />
                  ),
                }}
                columns={[
                  {
                    title: 'Sản phẩm / Gói',
                    key: 'product',
                    width: 220,
                    render: (_, row) => (
                      <div className="buyer-license-product-cell">
                        <strong>{row.productName}</strong>
                        <small className="buyer-license-plan-name">{row.plan.name}</small>
                        <span className="buyer-license-lookup-caption">Mã tra cứu</span>
                        <CodeValue
                          copyLabel="Nhấn để sao chép mã bản quyền"
                          value={row.publicLicenseId}
                        />
                      </div>
                    ),
                  },
                  {
                    title: 'Mã bản quyền',
                    dataIndex: 'activationKeyLast4',
                    width: 112,
                    render: (value: string | null | undefined) => renderActivationKeyCell(value),
                  },
                  {
                    title: 'Trạng thái',
                    dataIndex: 'status',
                    width: 215,
                    render: (_, row) => <div className="table-status-cell">{renderStatus(row)}</div>,
                  },
                  {
                    title: 'Phạm vi',
                    key: 'devices',
                    width: 132,
                    render: (_, row) => renderScope(row),
                  },
                  {
                    title: 'Hết hạn',
                    dataIndex: 'expiresAt',
                    width: 105,
                    render: (value: string) => <span className="buyer-license-date">{dateLabel(value)}</span>,
                  },
                  {
                    title: 'Hành động',
                    key: 'actions',
                    width: 206,
                    render: (_, row) => renderRowActions(row),
                  },
                ]}
              />
            </DataTableFrame>
          )}
        </Section>

        <Modal
          className="buyer-license-detail-modal"
          centered
          width={keyDialogOpen || recoveryFocused ? 540 : effectiveTab === 'devices' ? 960 : 700}
          open={Boolean(selected)}
          title={
            keyDialogOpen
              ? 'Mã bản quyền của bạn'
              : recoveryFocused
                ? 'Khôi phục mã bản quyền'
                : effectiveTab === 'devices'
                  ? 'Quản lý thiết bị'
                  : 'Chi tiết bản quyền'
          }
          onCancel={() => {
            if (retrieve.isPending) return;
            if (keyDialogOpen) {
              setKeyDialogOpen(false);
              return;
            }
            setSelectedId('');
            setKeyDialogId(undefined);
          }}
          footer={
            keyDialogOpen && activationKey ? (
              <div className="buyer-license-modal-footer">
                <Button
                  aria-label="Sao chép mã bản quyền"
                  onClick={() => {
                    if (!activationKey) return;
                    if (!navigator.clipboard) {
                      setCopyStatus('Không thể sao chép tự động. Vui lòng lưu mã thủ công.');
                      return;
                    }
                    void navigator.clipboard
                      .writeText(activationKey)
                      .then(() => setCopyStatus('Đã sao chép mã bản quyền'))
                      .catch(() => setCopyStatus('Không thể sao chép. Vui lòng lưu mã thủ công.'));
                  }}
                >
                  Sao chép mã bản quyền
                </Button>
                <Button
                  type="primary"
                  loading={acknowledge.isPending}
                  onClick={() => {
                    if (selected) {
                      acknowledge.mutate(selected.id, {
                        onSuccess: () => {
                          setKeyDialogOpen(false);
                          setActivationKeys((current) => {
                            const next = { ...current };
                            delete next[selected.id];
                            return next;
                          });
                          void licenses.refetch();
                        },
                      });
                    }
                  }}
                >
                  Tôi đã lưu mã
                </Button>
                <Button onClick={() => setKeyDialogOpen(false)}>Đóng</Button>
              </div>
            ) : null
          }
          destroyOnHidden
        >
          {selected && keyDialogOpen && activationKey && keyDialogId === selected.id ? (
            <div className="activation-key-dialog-content">
              <p className="activation-key-product">
                {selected.productName} · {selected.plan.name}
              </p>
              <Input.Password aria-label="Mã bản quyền đã cấp" readOnly value={activationKey} />
              <p className="activation-key-hint">
                Hãy lưu mã an toàn trước khi đóng. Mã không được lưu trên thiết bị này và sẽ mất khi tải lại trang.
              </p>
              {copyStatus ? (
                <span className="activation-key-copy-status" role="status" aria-live="polite">
                  {copyStatus}
                </span>
              ) : (
                <span role="status" aria-live="polite" />
              )}
              {acknowledge.isError ? (
                <Alert showIcon type="error" title="Chưa thể xác nhận đã lưu mã. Hãy thử lại." />
              ) : null}
            </div>
          ) : selected ? (
            <section aria-label="Chi tiết bản quyền" className="buyer-license-modal-content">
              <header className="buyer-license-detail-header">
                <div className="buyer-license-detail-heading">
                  <h2 className="heading-display">
                    {selected.productName} · {selected.plan.name}
                  </h2>
                  <div className="buyer-license-detail-meta">
                    <span>
                      Mã tra cứu:{' '}
                      <CodeValue
                        copyLabel="Nhấn để sao chép mã tra cứu"
                        value={selected.publicLicenseId}
                      />
                    </span>
                    {!recoveryFocused ? (
                      <span className="buyer-license-date">Hết hạn {dateLabel(selected.expiresAt)}</span>
                    ) : null}
                  </div>
                </div>
                {!recoveryFocused ? renderStatus(selected) : null}
              </header>

              {!recoveryFocused ? (
                <nav aria-label="Chi tiết bản quyền" className="buyer-license-detail-tabs">
                  <button
                    className={effectiveTab === 'overview' ? 'active' : ''}
                    aria-pressed={effectiveTab === 'overview'}
                    onClick={() => setTab('overview')}
                    type="button"
                  >
                    Tổng quan
                  </button>
                  <button
                    className={effectiveTab === 'key' ? 'active' : ''}
                    aria-pressed={effectiveTab === 'key'}
                    onClick={() => setTab('key')}
                    type="button"
                  >
                    Mã bản quyền
                  </button>
                  {!providerHandoffPending ? (
                    <button
                      className={effectiveTab === 'devices' ? 'active' : ''}
                      aria-pressed={effectiveTab === 'devices'}
                      onClick={() => setTab('devices')}
                      type="button"
                    >
                      Thiết bị
                    </button>
                  ) : null}
                </nav>
              ) : null}

              {!recoveryFocused && effectiveTab === 'overview' ? (
                <div className="buyer-license-modal-stack">
                  <ProviderHandoffNotice license={selected} />

                  <Section
                    padding="compact"
                    title="Thông tin bản quyền"
                    actions={
                      ['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(selected.status) ? (
                        <Button
                          href={`/buyer/licenses/${encodeURIComponent(selected.id)}/renew`}
                          type="primary"
                        >
                          Gia hạn bản quyền
                        </Button>
                      ) : undefined
                    }
                  >
                    <KeyValueList
                      compact
                      items={[
                        {
                          key: 'origin',
                          label: 'Đơn hàng gốc',
                          value: (
                            <CodeValue
                              copyLabel="Nhấn để sao chép mã đơn"
                              value={selected.originOrderId}
                            />
                          ),
                        },
                        {
                          key: 'scope',
                          label: 'Phạm vi',
                          value: providerManaged
                            ? `${selected.maxActiveDevices} thiết bị (bên bán quản lý)`
                            : `${selected.maxActiveDevices} thiết bị`,
                        },
                        ...(!providerManaged
                          ? [
                              {
                                key: 'active',
                                label: 'Đã kích hoạt',
                                value: devices.data ? `${activeDevices} thiết bị` : '—',
                              },
                              {
                                key: 'remaining',
                                label: 'Còn lại',
                                value: devices.data ? `${remainingDevices} thiết bị` : '—',
                              },
                            ]
                          : []),
                      ]}
                    />
                    {providerManaged ? (
                      <p className="buyer-license-overview-note">
                        {providerHandoffPending
                          ? `Gói cho phép tối đa ${selected.maxActiveDevices} thiết bị. Danh sách thiết bị sẽ hiển thị sau khi nhà cung cấp hoàn tất tiếp nhận bản quyền.`
                          : `Gói cho phép tối đa ${selected.maxActiveDevices} thiết bị. Mở tab Thiết bị để xem hoặc gỡ thiết bị đã kích hoạt.`}
                      </p>
                    ) : null}
                  </Section>

                  {!providerManaged ? (
                    <Section
                      padding="compact"
                      title="Thiết bị gần đây"
                      actions={
                        <Button size="small" onClick={() => setTab('devices')}>
                          Xem thiết bị
                        </Button>
                      }
                    >
                      {(devices.data ?? []).length === 0 ? (
                        <EmptyState compact title="Chưa có thiết bị." />
                      ) : (
                        <div className="buyer-license-recent-devices">
                          {(devices.data ?? []).slice(0, 2).map((device) => (
                            <div className="buyer-license-device-row" key={device.id}>
                              <span className="buyer-license-device-ref">
                                <code>{device.deviceRef}</code>
                                <StatusChip tone={licenseStatusTone(device.status)}>
                                  {statusLabel(device.status)}
                                </StatusChip>
                              </span>
                              <Button size="small" onClick={() => setTab('devices')}>
                                Xem thiết bị
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </Section>
                  ) : null}
                </div>
              ) : null}

              {effectiveTab === 'key' || recoveryFocused ? (
                <div className="buyer-license-modal-stack">
                  {!recoveryFocused ? (
                    <Section
                      padding="compact"
                      ariaLabel="Mã bản quyền"
                      title="Nhận mã bản quyền"
                      description="Mã bản quyền chỉ hiển thị một lần để đảm bảo an toàn."
                      className="buyer-license-action-panel"
                    >
                      {retrieve.isError ? (
                        <Alert
                          showIcon
                          type="error"
                          title={activationKeyErrorLabel(retrieve.error)}
                          action={
                            <Button
                              size="small"
                              disabled={licenses.isFetching}
                              onClick={() => void licenses.refetch()}
                            >
                              Tải lại
                            </Button>
                          }
                        />
                      ) : null}
                      {!activationKey ? (
                        providerManaged && !providerLicenseReady(selected) ? (
                          <ProviderHandoffNotice license={selected} />
                        ) : selected.activationKeyAvailable ? (
                          <Button
                            type="primary"
                            disabled={retrieve.isPending}
                            onClick={() =>
                              retrieve.mutate(
                                { id: selected.id, keyVersion: selected.keyVersion },
                                {
                                  onSuccess: (value) => {
                                    setActivationKeys((current) => ({
                                      ...current,
                                      [selected.id]: {
                                        value: value.activationKey,
                                        keyVersion: value.keyVersion,
                                      },
                                    }));
                                    setCopyStatus('');
                                    setKeyDialogId(selected.id);
                                    setKeyDialogOpen(true);
                                  },
                                },
                              )
                            }
                          >
                            Nhận mã bản quyền một lần
                          </Button>
                        ) : (
                          <p className="muted-copy">Mã bản quyền hiện không sẵn sàng để nhận.</p>
                        )
                      ) : (
                        <Button type="primary" onClick={() => setKeyDialogOpen(true)}>
                          Xem mã bản quyền
                        </Button>
                      )}
                      <LoadingOverlay active={retrieve.isPending} label="Đang nhận mã bản quyền" />
                    </Section>
                  ) : null}

                  {selected.status === 'ACTIVE' || recoveryFocused ? (
                    <LicenseRecoveryPanel
                      key={selected.id}
                      license={selected}
                      licenseRefreshing={licenses.isFetching}
                      initialToken={emailRecoveryToken}
                      commandId={recoveryCommandId}
                      onRecoveryAccepted={openRecoveryCommand}
                      onViewKey={
                        activationKey && recoveryCommandId && receipt?.recoveryCommandId === recoveryCommandId
                          ? () => setKeyDialogOpen(true)
                          : undefined
                      }
                      onKey={(id, key, keyVersion) => {
                        setActivationKeys((current) => ({
                          ...current,
                          [id]: { value: key, keyVersion, recoveryCommandId },
                        }));
                        setCopyStatus('');
                        setKeyDialogId(id);
                        setKeyDialogOpen(true);
                        void licenses.refetch();
                      }}
                    />
                  ) : null}
                </div>
              ) : null}

              {!recoveryFocused && effectiveTab === 'devices' && providerManaged && !providerHandoffPending ? (
                <Section padding="compact" ariaLabel="Thiết bị" className="buyer-license-action-panel">
                  <LoadingOverlay active={activation.isPending} label="Đang tải thiết bị" />
                  {activation.isError || (!activation.isPending && !activation.data?.devices) ? (
                    <Alert
                      showIcon
                      type={activation.isError ? 'error' : 'info'}
                      title="Chưa đọc được danh sách thiết bị từ nhà cung cấp"
                      action={
                        <Button
                          size="small"
                          loading={activation.isFetching}
                          onClick={() => void activation.refetch()}
                        >
                          Thử lại
                        </Button>
                      }
                    />
                  ) : null}
                  {activation.data?.devices && !activation.isError ? (
                    <ProviderRegisteredDevices
                      key={selected.id}
                      license={selected}
                      activation={activation.data}
                      scope="customer"
                    />
                  ) : null}
                </Section>
              ) : null}

              {!recoveryFocused && effectiveTab === 'devices' && !providerManaged ? (
                <Section
                  padding="compact"
                  ariaLabel="Thiết bị"
                  title="Thiết bị đã kích hoạt"
                  description={`Đang sử dụng ${devices.data ? activeDevices : '—'}/${selected.maxActiveDevices} thiết bị.`}
                  className="buyer-license-action-panel"
                >
                  {devices.isError ? (
                    <ErrorState
                      title="Không thể tải thiết bị"
                      message="Thử tải lại để xem danh sách thiết bị đang kích hoạt."
                      onRetry={() => void devices.refetch()}
                    />
                  ) : null}
                  <LoadingOverlay active={devices.isPending} label="Đang tải thiết bị" />
                  {!devices.isError && !devices.isPending ? (
                    <DataTableFrame ariaLabel="Bảng thiết bị đã kích hoạt">
                      <Table<LicenseDeviceDto>
                        rowKey="id"
                        dataSource={devices.data ?? []}
                        scroll={{ x: 680 }}
                        pagination={{
                          ...paginationTextControls,
                          pageSize: 5,
                          showSizeChanger: false,
                          hideOnSinglePage: true,
                        }}
                        locale={{ emptyText: <EmptyState compact title="Chưa có thiết bị." /> }}
                        columns={[
                          {
                            title: 'Mã thiết bị',
                            dataIndex: 'deviceRef',
                            ellipsis: true,
                            render: (value: string) => <CodeValue value={value} copyable={false} />,
                          },
                          {
                            title: 'Tên thiết bị',
                            dataIndex: 'displayName',
                            render: (value: string | null, device: { id: string; deviceRef: string }) => (
                              <Input
                                aria-label={`Tên thiết bị ${device.id}`}
                                defaultValue={value ?? ''}
                                maxLength={80}
                                placeholder={`Thiết bị ${device.deviceRef.slice(0, 8)}`}
                                onBlur={(event) => {
                                  if (event.target.value === (value ?? '')) return;
                                  void requestJson(`/licenses/${selected.id}/devices/${device.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ displayName: event.target.value }),
                                  })
                                    .then(() => devices.refetch())
                                    .catch(() => setCopyStatus('Không thể đổi tên thiết bị.'));
                                }}
                              />
                            ),
                          },
                          {
                            title: 'Trạng thái',
                            dataIndex: 'status',
                            width: 148,
                            render: (value: string) => (
                              <StatusChip tone={licenseStatusTone(value)}>{statusLabel(value)}</StatusChip>
                            ),
                          },
                          {
                            title: 'Ngày kích hoạt',
                            dataIndex: 'activatedAt',
                            width: 132,
                            render: (value: string | null) => (
                              <span className="buyer-license-date">{value ? dateLabel(value) : '—'}</span>
                            ),
                          },
                          {
                            title: 'Ngày thu hồi',
                            dataIndex: 'revokedAt',
                            width: 132,
                            render: (value: string | null) => (
                              <span className="buyer-license-date">{value ? dateLabel(value) : '—'}</span>
                            ),
                          },
                          {
                            title: 'Thao tác',
                            width: 136,
                            render: (_: unknown, device: { id: string; status: string }) =>
                              device.status === 'ACTIVE' ? (
                                <Button
                                  size="small"
                                  danger
                                  loading={actionEmail.isPending}
                                  onClick={() =>
                                    actionEmail.mutate({
                                      licenseId: selected.id,
                                      deviceId: device.id,
                                      action: 'REMOTE_REVOKE_DEVICE',
                                    })
                                  }
                                >
                                  Thu hồi từ xa
                                </Button>
                              ) : null,
                          },
                        ]}
                      />
                    </DataTableFrame>
                  ) : null}
                  {actionEmail.isSuccess ? (
                    <Alert
                      showIcon
                      type="success"
                      title="Đã gửi email xác nhận. Mở liên kết trong email để tiếp tục."
                    />
                  ) : null}
                  {actionEmail.isError ? (
                    <Alert
                      showIcon
                      type="error"
                      title="Không thể gửi email xác nhận. Hãy thử lại."
                    />
                  ) : null}
                </Section>
              ) : null}

              {providerManaged && !recoveryFocused ? (
                <div className="buyer-license-support-row">
                  <Button
                    className="buyer-license-support"
                    type="link"
                    onClick={() => {
                      setSelectedId('');
                      setKeyDialogId(undefined);
                      void navigate(`/buyer/support?licenseId=${encodeURIComponent(selected.id)}`);
                    }}
                  >
                    Cần hỗ trợ bản quyền này
                  </Button>
                </div>
              ) : null}
            </section>
          ) : null}
        </Modal>
      </main>
    </div>
  );
}

/**
 * Màn hình danh sách bản quyền của khách hàng (tầng presentation).
 * Hỗ trợ lọc theo trạng thái, tìm kiếm, điều hướng quản lý và xử lý xác nhận thao tác bản quyền từ email.
 */
import { KeyOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { Button, Input, Pagination, Table } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';

import { useLicenses } from '../../application/licenses/licenseQueries';
import type { LicenseProjectionDto } from '../../infrastructure/api/generated';
import { BuyerLicenseStatus } from '../components/BuyerLicenseDetail';
import { LicensingEmailActionPanel } from '../components/LicensingEmailActionPanel';
import {
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  KeyValueList,
  LoadingState,
  PageHeader,
  Section,
  useDebouncedValue,
} from '../components/WorkspacePrimitives';
import { licenseDateLabel, licenseDeviceUsage, licenseInfoPath, licenseManagePath, licenseRecoveryPath } from '../components/licenseDisplay';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { paginationTextControls } from '../theme';
import type { BuyerLicenseEmailContext } from './BuyerLicenseEmailRoutes';

const LICENSE_TABS: [string, string][] = [
  ['all', 'Tất cả'],
  ['ACTIVE', 'Đang hoạt động'],
  ['expiring', 'Sắp hết hạn'],
  ['PENDING_ONCHAIN', 'Đang cấp'],
  ['EXPIRED', 'Đã hết hạn'],
  ['SUSPENDED', 'Tạm ngưng'],
  ['REVOKED', 'Đã thu hồi'],
];

/** Chuẩn hóa query param `filter`/`status` trên URL (không phân biệt hoa thường) về mã tab nội bộ. */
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

/**
 * Hiển thị danh sách bản quyền của khách hàng với bộ lọc trạng thái, tìm kiếm debounce và bố cục responsive (bảng/thẻ).
 * Tác dụng phụ: đồng bộ bộ lọc lên URL search params và điều hướng khi có `emailAction` hoặc legacy `?licenseId=`.
 */
export function BuyerLicenseHubScreen() {
  const navigate = useNavigate();
  const isCompact = useMediaQuery('(max-width: 768px)');
  const licenses = useLicenses();
  const [searchParams, setSearchParams] = useSearchParams();
  const rows = useMemo(() => licenses.data ?? [], [licenses.data]);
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

  const { actionToken, resolution } = useOutletContext<BuyerLicenseEmailContext>();

  // Lọc danh sách bản quyền theo tab và từ khóa; riêng tab `ACTIVE` loại bỏ bản quyền đã quá hạn và `expiring` lọc hạn trong 30 ngày tới.
  const visibleRows = useMemo(() => {
    const nowMs = Date.now();
    const in30DaysMs = nowMs + 30 * 24 * 60 * 60 * 1000;
    const normalizedQuery = debouncedQuery.trim().toLocaleLowerCase('vi');
    return rows.filter((license) => {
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
        .includes(normalizedQuery);
    });
  }, [rows, filter, debouncedQuery]);

  const renderDevices = useCallback((row: LicenseProjectionDto) => {
    const usage = licenseDeviceUsage(row);
    if (usage === 'HANDOFF_PENDING') return 'Chờ bàn giao';
    return (
      <div className="buyer-license-scope">
        <span className="buyer-license-scope-primary">{usage.used}/{usage.max}</span>
        {usage.max > 0 ? (
          <progress
            className="buyer-license-device-progress"
            aria-label="Thiết bị đã kích hoạt"
            value={usage.used}
            max={usage.max}
          />
        ) : null}
      </div>
    );
  }, []);

  const renderRowActions = useCallback(
    (row: LicenseProjectionDto) => (
      <div className="buyer-license-table-actions">
        <Button size="small" onClick={() => void navigate(licenseInfoPath(row.id))}>
          Thông tin
        </Button>
        <Button size="small" type="primary" onClick={() => void navigate(licenseManagePath(row.id))}>
          Quản lý
        </Button>
      </div>
    ),
    [navigate],
  );

  const tableColumns = useMemo(
    () => [
      {
        title: 'Sản phẩm / Gói',
        key: 'product',
        width: 180,
        render: (_: unknown, row: LicenseProjectionDto) => (
          <div className="buyer-license-product-cell">
            <strong>{row.productName}</strong>
            <small className="buyer-license-plan-name">{row.plan.name}</small>
          </div>
        ),
      },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        render: (_: unknown, row: LicenseProjectionDto) => (
          <div className="table-status-cell">
            <BuyerLicenseStatus license={row} />
          </div>
        ),
      },
      {
        title: 'Thiết bị',
        key: 'devices',
        render: (_: unknown, row: LicenseProjectionDto) => renderDevices(row),
      },
      {
        title: 'Hết hạn',
        dataIndex: 'expiresAt',
        width: 105,
        render: (value: string) => <span className="buyer-license-date">{licenseDateLabel(value)}</span>,
      },
      {
        title: 'Hành động',
        key: 'actions',
        width: 168,
        render: (_: unknown, row: LicenseProjectionDto) => renderRowActions(row),
      },
    ],
    [renderDevices, renderRowActions],
  );
  // Nếu liên kết email là khôi phục key, chuyển thẳng sang màn hình quản lý bản quyền tương ứng.
  const emailAction = resolution.data;
  if (emailAction?.action === 'KEY_RECOVERY') {
    return <Navigate replace to={licenseRecoveryPath(emailAction.licenseId, emailAction.recoveryCommandId)} />;
  }

  // Các thao tác bản quyền khác từ email được hiển thị trực tiếp qua `LicensingEmailActionPanel`.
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

  // Giữ tương thích ngược cho liên kết cũ `/buyer/licenses?licenseId=...` bằng cách chuyển hướng sang route quản lý mới.
  const legacyLicenseId = searchParams.get('licenseId');
  if (legacyLicenseId) {
    const recoveryParams = new URLSearchParams();
    for (const name of ['recover', 'recoveryCommand', 'recoveryLicense']) {
      const value = searchParams.get(name);
      if (value !== null) recoveryParams.set(name, value);
    }
    if (searchParams.get('action') === 'recovery') recoveryParams.set('recover', '1');
    const search = recoveryParams.toString();
    const hash = recoveryParams.has('recover') || recoveryParams.has('recoveryCommand') ? '#ma' : '';
    return <Navigate replace to={{ pathname: licenseManagePath(legacyLicenseId), search, hash }} />;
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

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = visibleRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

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
                      <BuyerLicenseStatus license={row} />
                    </div>
                    <KeyValueList
                      compact
                      items={[
                        {
                          key: 'devices',
                          label: 'Thiết bị',
                          value: renderDevices(row),
                        },
                        {
                          key: 'expires',
                          label: 'Hết hạn',
                          value: <span className="buyer-license-date">{licenseDateLabel(row.expiresAt)}</span>,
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
                scroll={{ x: 660 }}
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
                columns={tableColumns}
              />
            </DataTableFrame>
          )}
        </Section>

      </main>
    </div>
  );
}

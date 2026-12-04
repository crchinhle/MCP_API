import { paginationTextControls } from '../theme';
import { LoadingOverlay } from '../components/WorkspacePrimitives';
import { CopyableId, PageHeader, PageLoading, StatusChip, useDebouncedValue } from '../components/WorkspacePrimitives';
import { Alert, Button, Empty, Input, Modal, Table } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { licenseStatusLabel as statusLabel, activationKeyErrorLabel, providerHandoffStatus, providerLicenseReady, useLicenseDevices, useLicenses, useRetrieveActivationKey, useResolveLicensingAction, useAcknowledgeActivationKey } from '../../application/licenses/licenseQueries';

import { LicenseRecoveryPanel } from '../components/LicenseRecoveryPanel';
import { ProviderHandoffNotice } from '../components/ProviderHandoffNotice';
import { ProviderRegisteredDevices } from '../components/ProviderRegisteredDevices';
import { LicensingEmailActionPanel } from '../components/LicensingEmailActionPanel';
import { useProviderActivationDetail, useRequestLicensingActionVerification } from '../../application/licenses/licenseQueries';
import { requestJson } from '../../application/auth/authContext';
import { ApiRequestError } from '../../application/auth/authContext';
import type { LicenseProjectionDto, LicenseDeviceDto } from '../../infrastructure/api/generated';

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
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(value));
}

export function BuyerLicenseHubScreen() {
  const navigate = useNavigate();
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
  useEffect(() => setPage(1), [query, filter]);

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

  const [tab, setTab] = useState<LicenseTab>(searchParams.has('recover') || searchParams.has('activate') || searchParams.has('actionToken') ? 'key' : 'overview');
  const [activationKeys, setActivationKeys] = useState<Record<string, { value: string; keyVersion: number; recoveryCommandId?: string | undefined }>>({});
  const [copyStatus, setCopyStatus] = useState('');
  const [keyDialogId, setKeyDialogId] = useState<string>();
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const urlActionToken = searchParams.get('actionToken') ?? '';
  const [pendingActionToken, setPendingActionToken] = useState(() => {
    if (searchParams.get('recoveryCommand') && searchParams.get('recoveryLicense') === searchParams.get('licenseId')) return '';
    try {
      const pending = JSON.parse(sessionStorage.getItem(pendingLicenseActionKey) ?? 'null') as { token: string; until: number } | null;
      return pending && pending.until > Date.now() ? pending.token : '';
    } catch {
      return '';
    }
  });
  const actionToken = urlActionToken || pendingActionToken;
  const resolution = useResolveLicensingAction(actionToken);
  const invalidActionLink = resolution.error instanceof ApiRequestError && [400, 401, 403, 404].includes(resolution.error.status);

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
  const recoveryCommandId = searchParams.get('recoveryLicense') === selectedId
    ? searchParams.get('recoveryCommand') ?? undefined
    : undefined;
  const emailRecoveryToken = resolution.data?.action === 'KEY_RECOVERY' &&
    resolution.data.licenseId === selectedId && !resolution.data.recoveryCommandId ? actionToken : '';
  const recoveryFocused = Boolean(recoveryCommandId || emailRecoveryToken);
  const providerManaged = selected?.fulfillmentMode==='PROVIDER_HANDOFF';
  const devices = useLicenseDevices(providerManaged ? undefined : selected?.id);
  const activation = useProviderActivationDetail(providerManaged && tab === 'devices' ? selected : undefined, 'customer');
  const receipt = selected ? activationKeys[selected.id] : undefined;
  const activationKey = receipt && selected?.activationKeyTrustStatus === 'TRUSTED' && receipt.keyVersion === selected.keyVersion ? receipt.value : undefined;

  const clearPendingAction = useCallback(() => {
    setPendingActionToken('');
    try { sessionStorage.removeItem(pendingLicenseActionKey); } catch { /* Storage may be unavailable. */ }
  }, []);

  const openRecoveryCommand = useCallback((licenseId: string, commandId: string) => {
    clearPendingAction();
    setSelectedId(licenseId);
    setTab('key');
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('actionToken');
      next.set('recoveryCommand', commandId);
      next.set('recoveryLicense', licenseId);
      next.set('licenseId', licenseId);
      next.set('recover', '1');
      return next;
    }, { replace: true });
  }, [clearPendingAction, setSearchParams]);

  useEffect(() => {
    if (!urlActionToken) return;
    setPendingActionToken(urlActionToken);
    try {
      sessionStorage.setItem(pendingLicenseActionKey, JSON.stringify({ token: urlActionToken, until: Date.now() + 15 * 60_000 }));
    } catch { /* Storage may be unavailable. */ }
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('actionToken');
      return next;
    }, { replace: true });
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

  if (actionToken && resolution.isPending) return <PageLoading />;
  if (actionToken && resolution.isError) return <Alert type="error" message={invalidActionLink ? 'Liên kết email không hợp lệ hoặc đã hết hạn.' : 'Chưa thể kiểm tra liên kết email. Vui lòng thử lại.'} description={invalidActionLink ? 'Mở lại bản quyền để yêu cầu email mới.' : 'Kiểm tra kết nối rồi tải lại trạng thái liên kết.'} action={invalidActionLink ? <Button href="/buyer/licenses" onClick={clearPendingAction}>Danh sách bản quyền</Button> : <Button onClick={() => void resolution.refetch()}>Thử lại</Button>} />;
  if (resolution.data && resolution.data.action !== 'KEY_RECOVERY') return <LicensingEmailActionPanel action={resolution.data} token={actionToken} />;
  if (licenses.isPending) return <PageLoading />;
  if (licenses.isError) return <Alert type="error" title="Không thể tải danh sách bản quyền." action={<Button onClick={() => void licenses.refetch()}>Thử lại</Button>} />;
  if (!rows.length) {
    return (
      <div className="buyer-licenses-screen">
        <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
          <PageHeader title="Bản quyền của tôi" />
          <div className="workspace-card">
            <Empty description="Chưa có bản quyền">
              <Button type="primary" href="/buyer/products">Khám phá sản phẩm</Button>
            </Empty>
          </div>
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

  return (
    <div className="buyer-licenses-screen">
      <main className="buyer-licenses-main" id="main-content" tabIndex={-1}>
        <PageHeader title="Bản quyền của tôi" />
        <div className="buyer-licenses-tabs">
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
        <section className="buyer-license-table" aria-label="Danh sách bản quyền">
          <Input.Search aria-label="Tìm bản quyền" placeholder="Tìm sản phẩm, gói, mã tra cứu hoặc 4 ký tự cuối" allowClear value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
          <Table<LicenseProjectionDto> rowKey="id" dataSource={visibleRows} scroll={{ x: 1100 }}
            pagination={{ ...paginationTextControls, current: Math.min(page, Math.max(1, Math.ceil(visibleRows.length / 10))), pageSize: 10, onChange: setPage, showSizeChanger: false, hideOnSinglePage: true }}
            locale={{ emptyText: 'Không có bản quyền phù hợp bộ lọc.' }} columns={[
              { title: 'Sản phẩm / Gói', key: 'product', width: 250, render: (_, row) => <div className="buyer-license-product-cell"><strong>{row.productName}</strong><div>{row.plan.name}</div><CopyableId copyLabel="Nhấn để sao chép mã bản quyền" value={row.publicLicenseId} /></div> },
              { title: 'Mã bản quyền', dataIndex: 'activationKeyLast4', width: 160, render: (value: string | null | undefined) => value ? <code>•••• {value}</code> : 'Không có thông tin' },
              { title: 'Trạng thái', dataIndex: 'status', width: 245, render: (value: string,row) => {
                const progress=providerHandoffStatus(row);
                return <div className="table-status-cell">{progress ? <StatusChip tone={progress.tone}>{progress.label}</StatusChip>
                  : <span className={`buyer-license-status buyer-license-status--${value.toLowerCase()}`}>{value === 'PENDING_ONCHAIN' ? 'Đang cấp' : statusLabel(value)}</span>}</div>;
              } },
              { title: 'Phạm vi', key: 'devices', width: 165, render: (_, row) => row.fulfillmentMode==='PROVIDER_HANDOFF' ? `${row.maxActiveDevices} thiết bị · bên bán quản lý` : `${row.activeDeviceCount}/${row.maxActiveDevices}` },
              { title: 'Hết hạn', dataIndex: 'expiresAt', width: 115, render: (value: string) => dateLabel(value) },
              { title: 'Hành động', key: 'actions', width: 220, render: (_, row) => <div className="buyer-license-table-actions">
                <Button onClick={() => openDetails(row.id, 'key')}>Chi tiết</Button>
                {row.fulfillmentMode!=='PROVIDER_HANDOFF'?<Button onClick={() => openDetails(row.id, 'devices')}>Thiết bị</Button>:null}
                {['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(row.status) ? <Button type="primary" href={`/buyer/licenses/${encodeURIComponent(row.id)}/renew`}>Gia hạn</Button> : null}
              </div> },
            ]} />
        </section>
        <Modal className="buyer-license-detail-modal" centered width={keyDialogOpen || recoveryFocused ? 520 : tab === 'devices' ? 960 : 680}
          open={Boolean(selected)} title={keyDialogOpen ? 'Mã bản quyền của bạn' : recoveryFocused ? 'Khôi phục mã bản quyền' : tab === 'devices' ? 'Quản lý thiết bị' : 'Chi tiết bản quyền'}
          onCancel={() => { if (retrieve.isPending) return; if (keyDialogOpen) { setKeyDialogOpen(false); return; } setSelectedId(''); setKeyDialogId(undefined); }}
          footer={keyDialogOpen && activationKey ? <div className="workspace-actions">
            <Button aria-label="Sao chép mã bản quyền" onClick={() => { if (!activationKey) return; if (!navigator.clipboard) { setCopyStatus('Không thể sao chép tự động. Vui lòng lưu mã thủ công.'); return; } void navigator.clipboard.writeText(activationKey).then(() => setCopyStatus('Đã sao chép mã bản quyền')).catch(() => setCopyStatus('Không thể sao chép. Vui lòng lưu mã thủ công.')); }}>Sao chép mã bản quyền</Button>
            <Button type="primary" loading={acknowledge.isPending} onClick={() => { if (selected) acknowledge.mutate(selected.id, { onSuccess: () => { setKeyDialogOpen(false); setActivationKeys((current) => { const next = { ...current }; delete next[selected.id]; return next; }); void licenses.refetch(); } }); }}>Tôi đã lưu mã</Button>
            <Button onClick={() => setKeyDialogOpen(false)}>Đóng</Button>
          </div> : null} destroyOnHidden>
          {selected && keyDialogOpen && activationKey && keyDialogId === selected.id ? <div className="activation-key-dialog-content">
            <p>{selected.productName} · {selected.plan.name}</p>
            <Input.Password aria-label="Mã bản quyền đã cấp" readOnly value={activationKey} />
            <p>Hãy lưu mã an toàn trước khi đóng. Mã không được lưu trên thiết bị này và sẽ mất khi tải lại trang.</p>
            <span role="status" aria-live="polite">{copyStatus}</span>
            {acknowledge.isError ? <Alert type="error" title="Chưa thể xác nhận đã lưu mã. Hãy thử lại." /> : null}
          </div> : selected ? <section aria-label="Chi tiết bản quyền" className="buyer-license-modal-content">
            <header className="buyer-license-detail-header">
              <div>
                <h2>{selected.productName} · {selected.plan.name}</h2>
                <p>Mã tra cứu: {selected.publicLicenseId}{recoveryFocused ? '' : ` · Hết hạn ${dateLabel(selected.expiresAt)}`}</p>
              </div>
              {!recoveryFocused ? <span className={`buyer-license-status buyer-license-status--${selected.status.toLowerCase()}`}>{statusLabel(selected.status)}</span> : null}
            </header>
            {!recoveryFocused ? <nav aria-label="Chi tiết bản quyền" className="buyer-license-detail-tabs"><button className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')} type="button">Tổng quan</button><button className={tab === 'key' ? 'active' : ''} onClick={() => setTab('key')} type="button">Mã bản quyền</button><button className={tab === 'devices' ? 'active' : ''} onClick={() => setTab('devices')} type="button">Thiết bị</button></nav> : null}
            {!recoveryFocused && tab === 'overview' ? <>
              <ProviderHandoffNotice license={selected} />
              <p>Đơn hàng gốc: <CopyableId copyLabel="Nhấn để sao chép mã đơn" value={selected.originOrderId} /></p>
              {['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(selected.status) ? <div className="workspace-actions"><Button href={`/buyer/licenses/${encodeURIComponent(selected.id)}/renew`} type="primary">Gia hạn bản quyền</Button></div> : null}
              {providerManaged?<p>Gói cho phép tối đa {selected.maxActiveDevices} thiết bị. Mở tab Thiết bị để xem hoặc gỡ thiết bị đã kích hoạt.</p>:<><div className="buyer-license-summary"><article><span>Phạm vi</span><strong>{selected.maxActiveDevices} thiết bị</strong></article><article><span>Đã kích hoạt</span><strong>{devices.data ? activeDevices : '—'}</strong></article><article><span>Còn lại</span><strong>{devices.data ? remainingDevices : '—'}</strong></article></div>
              <section className="buyer-license-devices"><h3>Thiết bị gần đây</h3>{(devices.data ?? []).slice(0, 2).map((device) => <div className="buyer-license-device-row" key={device.id}><span>{device.deviceRef} · {statusLabel(device.status)}</span><Button onClick={() => setTab('devices')}>Xem thiết bị</Button></div>)}</section></>}
            </> : null}
             {tab === 'key' || recoveryFocused ? <>
              {!recoveryFocused ? (
              <section aria-label="Mã bản quyền" className="buyer-license-action-panel">
               {retrieve.isError ? <Alert showIcon type="error" title={activationKeyErrorLabel(retrieve.error)} action={<Button disabled={licenses.isFetching} onClick={() => void licenses.refetch()}>Tải lại</Button>} /> : null}
               {!activationKey ? providerManaged && !providerLicenseReady(selected) ? <ProviderHandoffNotice license={selected} /> : selected.activationKeyAvailable ? (
                 <Button type="primary" disabled={retrieve.isPending} onClick={() => retrieve.mutate({ id: selected.id, keyVersion: selected.keyVersion }, { onSuccess: (value) => {
                   setActivationKeys((current) => ({ ...current, [selected.id]: { value: value.activationKey, keyVersion: value.keyVersion } }));
                   setCopyStatus('');
                   setKeyDialogId(selected.id);
                   setKeyDialogOpen(true);
                 } })}>Nhận mã bản quyền một lần</Button>
               ) : <p className="muted-copy">Mã bản quyền hiện không sẵn sàng để nhận.</p> : <Button type="primary" onClick={() => setKeyDialogOpen(true)}>Xem mã bản quyền</Button>}
               <LoadingOverlay active={retrieve.isPending} label="Đang nhận mã bản quyền" />
              </section>
              ) : null}
              {selected.status === 'ACTIVE' || recoveryFocused ? (
                <LicenseRecoveryPanel
                  key={selected.id}
                  license={selected}
                  licenseRefreshing={licenses.isFetching}
                  initialToken={emailRecoveryToken}
                  commandId={recoveryCommandId}
                  onRecoveryAccepted={openRecoveryCommand}
                  onViewKey={activationKey && recoveryCommandId && receipt?.recoveryCommandId === recoveryCommandId
                    ? () => setKeyDialogOpen(true) : undefined}
                  onKey={(id, key, keyVersion) => {
                    setActivationKeys((current) => ({ ...current, [id]: { value: key, keyVersion, recoveryCommandId } }));
                    setCopyStatus('');
                    setKeyDialogId(id);
                    setKeyDialogOpen(true);
                    void licenses.refetch();
                  }}
                />
              ) : null}
            </> : null}
            {!recoveryFocused && tab === 'devices' && providerManaged ? <section aria-label="Thiết bị" className="buyer-license-action-panel">
              <LoadingOverlay active={activation.isPending} label="Đang tải thiết bị" />
              {activation.isError || (!activation.isPending && !activation.data?.devices) ? (
                <Alert type={activation.isError ? 'error' : 'info'} title="Chưa đọc được danh sách thiết bị từ nhà cung cấp"
                  action={<Button loading={activation.isFetching} onClick={() => void activation.refetch()}>Thử lại</Button>} />
              ) : null}
              {activation.data?.devices && !activation.isError
                ? <ProviderRegisteredDevices key={selected.id} license={selected} activation={activation.data} scope="customer" />
                : null}
            </section> : null}
            {!recoveryFocused && tab === 'devices' && !providerManaged ? <section aria-label="Thiết bị" className="buyer-license-action-panel">
              <p>Đang sử dụng {devices.data ? activeDevices : '—'}/{selected.maxActiveDevices} thiết bị.</p>
              {devices.isError ? <Alert type="error" title="Không thể tải thiết bị" action={<Button onClick={() => void devices.refetch()}>Thử lại</Button>} /> : null}
              <LoadingOverlay active={devices.isPending} label="Đang tải thiết bị" />
              {!devices.isError && !devices.isPending ? <Table<LicenseDeviceDto> rowKey="id" dataSource={devices.data ?? []} scroll={{ x: 650 }}
                pagination={{ ...paginationTextControls, pageSize: 5, showSizeChanger: false, hideOnSinglePage: true }} locale={{ emptyText: 'Chưa có thiết bị.' }} columns={[
                  { title: 'Mã thiết bị', dataIndex: 'deviceRef', ellipsis: true },
                  { title: 'Tên thiết bị', dataIndex: 'displayName', render: (value: string | null, device: {id:string;deviceRef:string}) => <Input aria-label={`Tên thiết bị ${device.id}`} defaultValue={value??''} maxLength={80} placeholder={`Thiết bị ${device.deviceRef.slice(0,8)}`} onBlur={(event)=>{
                    if (event.target.value===(value??'')) return;
                    void requestJson(`/licenses/${selected.id}/devices/${device.id}`,{method:'PATCH',body:JSON.stringify({displayName:event.target.value})}).then(()=>devices.refetch()).catch(()=>setCopyStatus('Không thể đổi tên thiết bị.'));
                  }} /> },
                  { title: 'Trạng thái', dataIndex: 'status', width: 140, render: (value: string) => statusLabel(value) },
                  { title: 'Ngày kích hoạt', dataIndex: 'activatedAt', width: 150, render: (value: string | null) => value ? dateLabel(value) : '—' },
                  { title: 'Ngày thu hồi', dataIndex: 'revokedAt', width: 150, render: (value: string | null) => value ? dateLabel(value) : '—' },
                  { title: 'Thao tác', render: (_:unknown,device:{id:string;status:string}) => device.status==='ACTIVE'?<Button loading={actionEmail.isPending} onClick={()=>actionEmail.mutate({licenseId:selected.id,deviceId:device.id,action:'REMOTE_REVOKE_DEVICE'})}>Thu hồi từ xa</Button>:null },
                ]} /> : null}
              {actionEmail.isSuccess?<Alert type="success" title="Đã gửi email xác nhận. Mở liên kết trong email để tiếp tục." />:null}
              {actionEmail.isError?<Alert type="error" title="Không thể gửi email xác nhận. Hãy thử lại." />:null}
            </section> : null}
            {providerManaged && !recoveryFocused ? (
              <Button className="buyer-license-support" type="link" onClick={() => {
                setSelectedId('');
                setKeyDialogId(undefined);
                void navigate(`/buyer/support?licenseId=${encodeURIComponent(selected.id)}`);
              }}>Cần hỗ trợ bản quyền này</Button>
            ) : null}
          </section> : null}
        </Modal>
      </main>
    </div>
  );
}

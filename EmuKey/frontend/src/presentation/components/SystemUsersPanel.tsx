/**
 * Màn hình quản lý tài khoản người dùng và lời mời nhà cung cấp dành cho quản trị hệ thống
 * trong tầng presentation.
 */
import { Alert, Button, Drawer, Dropdown, Input, Modal, Select, Skeleton, Table } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { describeApiError, requestJson, useAuth, type AuthUser } from '../../application/auth/authContext';
import { paginationTextControls } from '../theme';
import { CodeValue, DataTableFrame, EmptyState, ErrorState, FilterBar, KeyValueList, LoadingState, ModalFocusBoundary, PageHeader, Section, StatusChip, useDebouncedValue } from './WorkspacePrimitives';
import { ProviderInvitationsPanel } from './ProviderInvitationsPanel';
import { useSystemUsers } from '../../application/auth/identityQueries';

export const accountRoleLabels: Record<string, string> = { SYSTEM_ADMIN: 'Quản trị hệ thống', PROVIDER_ADMIN: 'Quản trị nhà cung cấp', SUPPORT_STAFF: 'Nhân viên hỗ trợ', CUSTOMER: 'Người mua' };
export const accountStatusLabels: Record<string, string> = { ACTIVE: 'Đang hoạt động', LOCKED: 'Đã khóa', DISABLED: 'Đã vô hiệu hóa', PENDING_EMAIL_VERIFICATION: 'Chờ xác minh email' };
type AccountAction = 'lock' | 'unlock' | 'disable';
const actionLabels = { lock: 'Khóa', unlock: 'Mở khóa', disable: 'Vô hiệu hóa' };

/**
 * Bảng quản lý người dùng hệ thống: tìm kiếm, lọc theo vai trò/trạng thái trên URL query,
 * xem chi tiết tài khoản, khóa/mở khóa/vô hiệu hóa tài khoản và mời nhà cung cấp.
 */
export function SystemUsersPanel() {
  const { user } = useAuth();
  // Chỉ kích hoạt các query và panel quản trị khi phiên hiện tại thuộc SYSTEM_ADMIN.
  const permitted = user?.role === 'SYSTEM_ADMIN';
  const client = useQueryClient();
  const [query, setQuery] = useState('');
  const search = useDebouncedValue(query);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const role = Object.hasOwn(accountRoleLabels, params.get('role') ?? '') ? params.get('role')! : '';
  const status = Object.hasOwn(accountStatusLabels, params.get('status') ?? '') ? params.get('status')! : '';
  const setFilter = (key: 'role' | 'status', value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
  };
  useEffect(() => {
    if (location.hash !== '#provider-invitations' || !permitted) return;
    const panel = document.getElementById('provider-invitations');
    panel?.scrollIntoView?.({ block: 'start' });
    panel?.focus({ preventScroll: true });
  }, [location.hash, permitted]);
  const [accountId, setAccountId] = useState<string>();
  const [confirmation, setConfirmation] = useState<{ account: AuthUser; action: AccountAction }>();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const accounts = useSystemUsers(search, permitted);
  const detail = useQuery({ queryKey: ['identity', 'user', accountId], queryFn: () => requestJson<AuthUser>(`/auth/users/${encodeURIComponent(accountId!)}`), enabled: permitted && Boolean(accountId) });
  // Sau khi cập nhật trạng thái tài khoản thành công, invalidate toàn bộ cache `identity` để đồng bộ bảng và drawer.
  const mutation = useMutation({
    mutationFn: ({ account, action }: { account: AuthUser; action: AccountAction }) => requestJson(`/auth/users/${encodeURIComponent(account.id)}/${action}`, { method: 'POST' }),
    onSuccess: async () => { setConfirmation(undefined); await client.invalidateQueries({ queryKey: ['identity'] }); },
    onError: () => setConfirmation(undefined),
  });
  const refresh = async () => {
    setRefreshing(true);
    try { await client.refetchQueries({ queryKey: ['identity'], type: 'active' }, { throwOnError: true }); mutation.reset(); }
    catch { /* Keep the uncertain-result notice until a successful refresh. */ }
    finally { setRefreshing(false); }
  };
  const visible = useMemo(
    () =>
      accounts.data?.filter(
        (account) => (!role || account.role === role) && (!status || account.status === status),
      ),
    [accounts.data, role, status],
  );
  // Chặn thao tác trên chính tài khoản đang đăng nhập và khóa nút khi mutation trước lỗi cho đến khi làm mới trạng thái.
  const actions = useCallback((account: AuthUser) => {
    const allowed: AccountAction[] = account.status === 'ACTIVE' ? ['lock', 'disable'] : account.status === 'LOCKED' ? ['unlock', 'disable'] : [];
    if (!allowed.length) return null;
    return <Dropdown trigger={['click']} menu={{ items: allowed.map((action) => ({ key: action, label: actionLabels[action], danger: action !== 'unlock', disabled: account.id === user?.id || mutation.isPending || mutation.isError })), onClick: ({ key }) => setConfirmation({ account, action: key as AccountAction }) }}><Button aria-label={`Thao tác tài khoản ${account.email}`} title={account.id === user?.id ? 'Không thay đổi trạng thái tài khoản đang sử dụng.' : undefined} icon={<DownOutlined aria-hidden="true" />} iconPlacement="end">Thao tác</Button></Dropdown>;
  }, [mutation.isError, mutation.isPending, user?.id]);
  const columns = useMemo(
    () => [
      { title: 'Người dùng', render: (_: unknown, account: AuthUser) => <div className="ops-cell-lines"><strong>{account.displayName}</strong><small>{account.email}</small></div> },
      { title: 'Vai trò', dataIndex: 'role', render: (value: string) => accountRoleLabels[value] ?? 'Vai trò chưa xác định' },
      { title: 'Trạng thái', dataIndex: 'status', render: (value: string) => <StatusChip tone={value === 'ACTIVE' ? 'success' : value === 'LOCKED' || value === 'DISABLED' ? 'error' : 'warning'}>{accountStatusLabels[value] ?? 'Trạng thái chưa xác định'}</StatusChip> },
      { title: 'Thao tác', render: (_: unknown, account: AuthUser) => <div className="table-actions"><Button onClick={() => setAccountId(account.id)}>Xem chi tiết</Button>{actions(account)}</div> },
    ],
    [actions],
  );
  return <div className="system-screen ops-screen ops-users-screen">
    <PageHeader title="Quản lý người dùng" description="Tra cứu tài khoản, kiểm tra quyền truy cập và quản lý lời mời nhà cung cấp." />
    <Section ariaLabel="Danh sách người dùng" title="Danh sách người dùng" actions={<Button type="primary" disabled={!permitted} onClick={() => setInviteOpen(true)}>Mời nhà cung cấp</Button>}>
      <FilterBar className="ops-users-filters" ariaLabel="Bộ lọc người dùng">
        <label className="ops-filter-field"><span>Tìm người dùng</span>
        <Input allowClear aria-label="Tìm người dùng" placeholder="Tìm theo tên hoặc email" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label className="ops-filter-field"><span>Vai trò</span>
        <Select aria-label="Lọc vai trò" value={role} onChange={(value) => setFilter('role', value)} options={[{ value: '', label: 'Tất cả vai trò' }, ...Object.entries(accountRoleLabels).map(([value, label]) => ({ value, label }))]} />
        </label>
        <label className="ops-filter-field"><span>Trạng thái</span>
        <Select aria-label="Lọc trạng thái tài khoản" value={status} onChange={(value) => setFilter('status', value)} options={[{ value: '', label: 'Tất cả trạng thái' }, ...Object.entries(accountStatusLabels).map(([value, label]) => ({ value, label }))]} />
        </label>
      </FilterBar>
      {accounts.isError ? <ErrorState title="Không thể tải danh sách người dùng." message={describeApiError(accounts.error, 'Vui lòng thử lại.')} action={<Button loading={accounts.isFetching} onClick={() => void accounts.refetch()}>Thử lại</Button>} /> : null}
      {mutation.isError ? <Alert showIcon type="error" title={describeApiError(mutation.error, 'Không thể cập nhật trạng thái tài khoản.')} description="Kết quả thao tác có thể chưa rõ. Hãy tải lại trạng thái tài khoản trước khi quyết định thao tác tiếp theo." action={<Button loading={refreshing} onClick={() => void refresh()}>Làm mới trạng thái</Button>} /> : null}
      {mutation.isSuccess ? <p role="status">Đã cập nhật trạng thái tài khoản.</p> : null}
      {!accounts.isError ? accounts.isLoading ? <LoadingState variant="table" label="Đang tải người dùng…" /> : <DataTableFrame ariaLabel="Bảng người dùng" className="ops-users-table"><p className="ops-table-scroll-hint muted-copy">Cuộn ngang để xem thêm cột.</p><Table<AuthUser> rowKey="id" dataSource={visible ?? []} scroll={{ x: 640 }} pagination={{ ...paginationTextControls, pageSize: 10, showSizeChanger: false, showLessItems: true, responsive: true }} locale={{ emptyText: <EmptyState compact title={query || role || status ? 'Không có người dùng phù hợp với bộ lọc.' : 'Chưa có tài khoản người dùng.'} description="Thay đổi bộ lọc hoặc mời nhà cung cấp để tiếp tục." /> }} columns={columns} /></DataTableFrame> : null}
    </Section>
    {permitted ? <ProviderInvitationsPanel open={inviteOpen} onOpenChange={setInviteOpen} /> : null}
    <Drawer className="system-drawer" title="Chi tiết tài khoản" size={520} open={Boolean(accountId)} onClose={() => setAccountId(undefined)}>
      {detail.isLoading ? <Skeleton active /> : detail.isError ? <Alert type="error" title="Không thể tải chi tiết tài khoản." action={<Button loading={detail.isFetching} onClick={() => void detail.refetch()}>Thử lại</Button>} /> : detail.data ? <><KeyValueList compact items={[
        { label: 'Họ tên', value: detail.data.displayName }, { label: 'Email', value: detail.data.email },
        { label: 'Vai trò', value: accountRoleLabels[detail.data.role] ?? 'Chưa xác định' }, { label: 'Trạng thái', value: accountStatusLabels[detail.data.status] ?? 'Chưa xác định' },
        { label: 'Số điện thoại', value: detail.data.phone ?? 'Chưa cung cấp' }, { label: 'Địa chỉ', value: detail.data.address ?? 'Chưa cung cấp' }, { label: 'Mã tài khoản', value: <CodeValue value={detail.data.id} /> },
      ]} /><div className="ops-drawer-actions">{actions(detail.data)}</div></> : null}
    </Drawer>
    <Modal modalRender={(node) => <ModalFocusBoundary>{node}</ModalFocusBoundary>} title={confirmation ? `${actionLabels[confirmation.action]} tài khoản?` : 'Xác nhận'} open={Boolean(confirmation)} confirmLoading={mutation.isPending} okText={confirmation ? actionLabels[confirmation.action] : 'Xác nhận'} cancelText="Hủy" okButtonProps={{ danger: confirmation?.action !== 'unlock' }} onCancel={() => { if (!mutation.isPending) setConfirmation(undefined); }} onOk={() => { if (confirmation && !mutation.isPending) mutation.mutate(confirmation); }}>
      <p>{confirmation?.account.email}</p>
      <p>{confirmation?.action === 'lock' ? 'Người dùng sẽ không thể đăng nhập và các phiên hiện tại mất hiệu lực. Có thể mở khóa lại tài khoản.' : confirmation?.action === 'unlock' ? 'Cho phép tài khoản đăng nhập trở lại. Người dùng cần đăng nhập lại.' : 'Người dùng sẽ không thể đăng nhập và các phiên hiện tại mất hiệu lực. Hệ thống hiện chưa hỗ trợ kích hoạt lại tài khoản đã vô hiệu hóa.'}</p>
    </Modal>
  </div>;
}

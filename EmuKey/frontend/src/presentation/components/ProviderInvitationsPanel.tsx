/**
 * Tầng presentation: panel quản lý lời mời nhà cung cấp (gửi lời mời mới, gửi lại lời mời và xem chi tiết).
 */
import { paginationTextControls } from '../theme';
import { Alert, Button, Drawer, Form, Input, Modal, Table } from 'antd';
import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { ApiRequestError, describeApiError, requestJson } from '../../application/auth/authContext';
import { useProviderInvitations } from '../../application/auth/identityQueries';
import type { InviteProviderDto, ProviderInvitationDto } from '../../infrastructure/api/generated/types.gen';
import { DataTableFrame, EmptyState, ErrorState, FormActions, KeyValueList, LoadingState, Section, StatusChip } from './WorkspacePrimitives';

// Query key khớp với useProviderInvitations để invalidateQueries làm mới danh sách sau khi gửi lời mời.
const invitationKey = ['identity', 'provider-invitations'] as const;
const formatDate = (value: string | null) => value ? new Date(value).toLocaleString('vi-VN') : 'Chưa xác nhận';
const statusLabel = (row: ProviderInvitationDto) => row.status === 'ACCEPTED' ? 'Đã chấp nhận' : row.status === 'EXPIRED' ? 'Hết hạn' : row.sentAt ? 'Đang chờ chấp nhận' : 'Chưa xác nhận gửi email';

/**
 * Hiển thị bảng lời mời nhà cung cấp, Drawer chi tiết và Modal mời mới (hỗ trợ cả chế độ controlled và uncontrolled).
 * Gọi API `POST /auth/provider-invitations` và `invalidateQueries` để đồng bộ danh sách sau mỗi lần gửi.
 */
export function ProviderInvitationsPanel({ open: controlledOpen, onOpenChange }: { readonly open?: boolean; readonly onOpenChange?: (open: boolean) => void } = {}) {
  const queryClient = useQueryClient();
  const [localOpen, setLocalOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  // Dùng ref đồng bộ để chặn gửi trùng ngay lập tức trước khi trạng thái isPending của mutation kịp re-render.
  const submitting = useRef(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (value: boolean) => { setLocalOpen(value); onOpenChange?.(value); };
  const [form] = Form.useForm<Pick<InviteProviderDto, 'email'>>();
  const invitations = useProviderInvitations();
  const selected = invitations.data?.find((row) => row.id === selectedId);
  const invite = useMutation({
    mutationFn: (values: Pick<InviteProviderDto, 'email'>) => requestJson<ProviderInvitationDto>('/auth/provider-invitations', { method: 'POST', body: JSON.stringify({ email: values.email.trim().toLowerCase() }) }),
    onSuccess: async () => {
      setOpen(false); form.resetFields();
      await queryClient.invalidateQueries({ queryKey: invitationKey });
    },
    // Vẫn invalidateQueries khi lỗi vì lời mời có thể đã được lưu trên backend dù bước gửi email thất bại.
    onError: () => { void queryClient.invalidateQueries({ queryKey: invitationKey }); },
    onSettled: () => { submitting.current = false; },
  });
  const submit = (values: Pick<InviteProviderDto, 'email'>) => {
    if (submitting.current) return;
    submitting.current = true;
    invite.mutate(values);
  };
  const cancel = () => { if (!submitting.current) { setOpen(false); form.resetFields(); invite.reset(); } };
  const error = invite.error instanceof ApiRequestError && invite.error.code === 'INVITATION_EMAIL_FAILED'
    ? 'Lời mời đã lưu nhưng chưa xác nhận gửi email thành công. Hãy kiểm tra danh sách và gửi lại.'
    : describeApiError(invite.error, 'Không thể gửi lời mời. Vui lòng thử lại.');

  return <section id="provider-invitations" tabIndex={-1} aria-label="Lời mời nhà cung cấp" className="provider-invitations-panel">
    <Section title="Lời mời nhà cung cấp" description="Nhà cung cấp tự thiết lập tài khoản và thông tin tổ chức. Gửi lại lời mời sẽ vô hiệu hóa liên kết cũ."
      actions={controlledOpen === undefined ? <Button type="primary" onClick={() => { invite.reset(); form.resetFields(); setOpen(true); }}>Mời nhà cung cấp</Button> : undefined}>
    {invite.isSuccess ? <Alert showIcon type="success" title={invite.data.sentAt ? 'Đã gửi email mời nhà cung cấp.' : 'Lời mời đã được tạo; chưa có xác nhận gửi email.'} /> : null}
    {invite.isError && !open ? <ErrorState message="" title={error} /> : null}
    {invitations.isError ? <ErrorState message="" title="Không thể tải lời mời." action={<Button loading={invitations.isFetching} onClick={() => void invitations.refetch()}>Thử lại</Button>} /> : null}
    {invitations.isPending ? <LoadingState variant="table" label="Đang tải lời mời…" /> : invitations.data?.length ? <DataTableFrame ariaLabel="Danh sách lời mời"><Table<ProviderInvitationDto> pagination={paginationTextControls} rowKey="id" dataSource={invitations.data} scroll={{ x: 760 }} columns={[
      { title: 'Email', dataIndex: 'email' },
      { title: 'Ngày gửi', dataIndex: 'sentAt', render: (value: string | null) => <span className="provider-nowrap">{formatDate(value)}</span> },
      { title: 'Hết hạn', dataIndex: 'expiresAt', render: (value: string | null) => <span className="provider-nowrap">{formatDate(value)}</span> },
      { title: 'Trạng thái', render: (_, row) => <StatusChip tone={row.status === 'ACCEPTED' ? 'success' : row.status === 'EXPIRED' ? 'neutral' : 'warning'}>{statusLabel(row)}</StatusChip> },
      { title: 'Thao tác', render: (_, row) => <div className="table-actions"><Button onClick={() => setSelectedId(row.id)}>Xem chi tiết</Button>{row.status !== 'ACCEPTED' ? <Button disabled={invite.isPending} onClick={() => { invite.reset(); submit({ email: row.email }); }}>Gửi lại lời mời</Button> : null}</div> },
    ]} /></DataTableFrame> : !invitations.isError ? <EmptyState compact title="Chưa có lời mời nhà cung cấp." /> : null}
    <Drawer className="system-drawer" title="Chi tiết lời mời" size="min(560px, 100vw)" open={Boolean(selected)} onClose={() => setSelectedId(undefined)}>
      {selected ? <KeyValueList items={[{ label: 'Email', value: selected.email }, { label: 'Trạng thái', value: statusLabel(selected) }, { label: 'Ngày tạo', value: formatDate(selected.createdAt) }, { label: 'Ngày gửi', value: formatDate(selected.sentAt) }, { label: 'Hết hạn', value: formatDate(selected.expiresAt) }]} /> : null}
    </Drawer>
    <Modal className="provider-invitation-modal" title="Mời nhà cung cấp" width={480} open={open} footer={null} mask={{ closable: !invite.isPending }} closable={!invite.isPending} onCancel={cancel}>
      <p>Gửi lời mời để nhà cung cấp thiết lập tài khoản và thông tin tổ chức.</p>
      <Form form={form} name="invite-provider" layout="vertical" disabled={invite.isPending} onFinish={submit}>
        {invite.isError ? <ErrorState message="" title={error} /> : null}
        <Form.Item label="Email nhà cung cấp" name="email" extra="Người được mời sẽ nhận email hướng dẫn thiết lập tài khoản." rules={[{ required: true, message: 'Vui lòng nhập email nhà cung cấp.' }, { type: 'email', max: 254, message: 'Email chưa đúng định dạng.' }]} normalize={(value: string) => value.trim()}><Input autoComplete="email" inputMode="email" placeholder="name@company.com" maxLength={254} /></Form.Item>
        <FormActions className="provider-invitation-actions"><Button disabled={invite.isPending} onClick={cancel}>Hủy</Button><Button type="primary" htmlType="submit" loading={invite.isPending}>Gửi lời mời</Button></FormActions>
      </Form>
    </Modal>
    </Section>
  </section>;
}

/**
 * Tầng presentation: panel theo dõi lịch sử bàn giao bản quyền tới máy chủ nhà cung cấp
 * và cho phép gửi lại bản quyền khi bàn giao lỗi hoặc đang chờ gửi lại.
 */
import { Button, Input, Modal, Select, Space, Table } from 'antd';
import { CodeValue, DataTableFrame, EmptyState, ErrorState, FilterBar, LoadingState, Section, StatusChip } from './WorkspacePrimitives';
import { useState } from 'react';
import type { ProviderDeliveryViewDto } from '../../infrastructure/api/generated';
import {
  useProviderDeliveries,
  useRetryProviderDelivery,
} from '../../application/operations/operationsQueries';

export const providerDeliveryLabels: Record<string, string> = {
  PENDING: 'Đang chờ bàn giao',
  SENDING: 'Đang bàn giao',
  RETRY_WAIT: 'Chờ gửi lại',
  DELIVERED: 'Đã bàn giao',
  FAILED: 'Bàn giao lỗi',
  SUPERSEDED: 'Đã có phiên bản mới',
};

/**
 * Hiển thị danh sách các lần bàn giao bản quyền theo phạm vi `provider` hoặc `operations`, hỗ trợ lọc trạng thái,
 * phân trang và mở modal nhập lý do gửi lại (`useRetryProviderDelivery`) khi `canRetry` được bật.
 */
export function ProviderDeliveryPanel({
  scope,
  canRetry = false,
}: {
  readonly scope: 'provider' | 'operations';
  readonly canRetry?: boolean;
}) {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const deliveries = useProviderDeliveries(scope, status, page);
  const retry = useRetryProviderDelivery(scope);
  return (
    <Section className="provider-delivery-panel" ariaLabel="Bàn giao bản quyền" title="Bàn giao bản quyền">
      <FilterBar ariaLabel="Bộ lọc bàn giao">
        <Select
          aria-label="Trạng thái bàn giao"
          value={status}
          onChange={(value) => {
            setStatus(value);
            setPage(0);
          }}
          options={[
            { value: '', label: 'Tất cả trạng thái' },
            ...Object.entries(providerDeliveryLabels).map(([value, label]) => ({
              value,
              label,
            })),
          ]}
        />
        <Button onClick={() => void deliveries.refetch()}>
          Tải lại bàn giao
        </Button>
      </FilterBar>
      {deliveries.isError ? (
        <ErrorState title="Không thể tải lịch sử bàn giao" message="" />
      ) : null}
      {deliveries.isPending ? <LoadingState variant="table" label="Đang tải lịch sử bàn giao" /> : !deliveries.isError && !deliveries.data?.length ? (
        <EmptyState
          title="Chưa có bản quyền bàn giao."
          description={scope === 'provider'
            ? 'Bản quyền sẽ xuất hiện tại đây sau khi khách hàng thanh toán và EmuKey gửi mã đến máy chủ của bạn.'
            : 'Bản quyền sẽ xuất hiện tại đây khi hệ thống gửi mã đến nhà cung cấp.'}
          action={(
            <Button loading={deliveries.isFetching} onClick={() => void deliveries.refetch()}>
              Tải lại danh sách
            </Button>
          )}
        />
      ) : !deliveries.isError ? <DataTableFrame ariaLabel="Lịch sử bàn giao"><Table<ProviderDeliveryViewDto>
        rowKey="id"
        loading={deliveries.isPending}
        dataSource={deliveries.data ?? []}
        pagination={false}
        scroll={{ x: 1100 }}
        locale={{ emptyText: 'Chưa có bản quyền bàn giao.' }}
        columns={[
          { title: 'Bản quyền', dataIndex: 'licenseId', width: 220, render: (value: string) => <CodeValue value={value} /> },
          { title: 'Phiên bản', dataIndex: 'revision', align: 'right' },
          {
            title: 'Trạng thái',
            dataIndex: 'status',
            render: (value: string) => <StatusChip tone={value === 'DELIVERED' ? 'success' : value === 'FAILED' ? 'error' : 'warning'}>{providerDeliveryLabels[value] ?? value}</StatusChip>,
          },
          { title: 'Lần gửi', dataIndex: 'attemptCount', align: 'right' },
          // Ẩn mã nội bộ MANUAL_RETRY vì đây là đánh dấu thao tác gửi lại thủ công chứ không phải lỗi bàn giao.
          { title: 'Mã lỗi', dataIndex: 'lastErrorCode', render: (value: string | null) =>
            value && value !== 'MANUAL_RETRY' ? <CodeValue value={value} copyable={false} /> : '—' },
          {
            title: 'Nhà cung cấp đã nhận',
            dataIndex: 'acceptedAt',
            render: (value: string | null) =>
              value ? <time className="provider-nowrap">{new Date(value).toLocaleString('vi-VN')}</time> : 'Chưa xác nhận',
          },
          {
            title: 'Thao tác',
            render: (_, row) =>
              canRetry && ['FAILED', 'RETRY_WAIT'].includes(row.status) ? (
                <Button
                  onClick={() => {
                    setSelected(row.id);
                    setReason('');
                    retry.reset();
                  }}
                >
                  Gửi lại
                </Button>
              ) : null,
          },
        ]}
      /></DataTableFrame> : null}
      {!deliveries.isError && (page > 0 || Boolean(deliveries.data?.length)) ? <Space className="provider-delivery-pagination" wrap>
        <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
          Trang trước
        </Button>
        <span>Trang {page + 1}</span>
        <Button
          // API trả tối đa 50 bản ghi mỗi trang; ít hơn 50 nghĩa là không còn trang tiếp theo.
          disabled={(deliveries.data?.length ?? 0) < 50}
          onClick={() => setPage(page + 1)}
        >
          Trang sau
        </Button>
      </Space> : null}
      <Modal
        title="Gửi lại bản quyền"
        open={!!selected}
        confirmLoading={retry.isPending}
        cancelButtonProps={{ disabled: retry.isPending }}
        closable={{ disabled: retry.isPending }}
        keyboard={!retry.isPending}
        mask={{ closable: !retry.isPending }}
        okText="Xác nhận gửi lại"
        cancelText="Hủy"
        okButtonProps={{ disabled: reason.trim().length < 3 }}
        onCancel={() => !retry.isPending && setSelected(null)}
        onOk={() =>
          selected &&
          retry.mutate(
            { id: selected, reason: reason.trim() },
            { onSuccess: () => setSelected(null) },
          )
        }
      >
        <p>
          Gửi lại cùng bản quyền và mã đã phát hành, dùng cấu hình kết nối đã
          được kiểm tra.
        </p>
        {retry.isPending ? <p role="status">Đang gửi yêu cầu. Vui lòng chờ kết quả trước khi đóng.</p> : null}
        <label htmlFor="provider-retry-reason">Lý do gửi lại</label>
        <Input.TextArea
          id="provider-retry-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={1000}
        />
        {retry.isError ? (
          <ErrorState
            message=""
            title="Không thể gửi lại. Kiểm tra cấu hình hoặc tải lại trạng thái."
          />
        ) : null}
      </Modal>
    </Section>
  );
}

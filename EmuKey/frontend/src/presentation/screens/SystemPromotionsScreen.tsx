/**
 * Màn hình giám sát và điều tiết mã khuyến mãi toàn hệ thống dành cho quản trị viên (tầng presentation).
 */
import { SearchOutlined, TagOutlined } from '@ant-design/icons';
import { Button, Input, Select, Table, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useMemo, useState } from 'react';

import { describeApiError } from '../../application/auth/authContext';
import {
  useAdminPromotions,
  useUpdateAdminPromotionStatus,
  type AdminPromotion,
  type PromotionStatus,
} from '../../application/promotions/promotionQueries';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadingState,
  MoneyValue,
  PageHeader,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';
import { formatDateVi, formatVnd } from '../formatters';
import { useMediaQuery } from '../hooks/useMediaQuery';
import {
  formatPromotionDiscount,
  promotionAppliesToLabel,
  promotionStatusLabel,
  promotionStatusTone,
} from './ProviderPromotionsScreen';

// Lấy nhãn hiển thị của nhà cung cấp theo thứ tự ưu tiên: tên tổ chức, tên hiển thị, email, hoặc dấu gạch ngang.
function providerLabel(record: AdminPromotion): string {
  return record.providerName || record.providerDisplayName || record.providerEmail || '—';
}

/**
 * Màn hình quản trị khuyến mãi toàn hệ thống.
 * Cho phép tìm kiếm/lọc mã giảm giá của tất cả nhà cung cấp và tạm dừng hoặc kích hoạt lại khi cần.
 */
export function SystemPromotionsScreen() {
  const isMobile = useMediaQuery('(max-width: 767px)');
  const promotionsQuery = useAdminPromotions();
  const updateStatus = useUpdateAdminPromotionStatus();
  const [messageApi, contextHolder] = message.useMessage();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const promotions = promotionsQuery.data ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('vi');
    return promotions.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (!q) return true;
      return `${item.code} ${item.name} ${providerLabel(item)}`
        .toLocaleLowerCase('vi')
        .includes(q);
    });
  }, [promotions, search, statusFilter]);

  const handleToggle = async (record: AdminPromotion, nextStatus: 'ACTIVE' | 'PAUSED') => {
    try {
      await updateStatus.mutateAsync({ id: record.id, status: nextStatus });
      void messageApi.success(
        nextStatus === 'PAUSED'
          ? 'Đã tạm dừng mã khuyến mãi.'
          : 'Đã kích hoạt lại mã khuyến mãi.',
      );
    } catch (error) {
      void messageApi.error(
        describeApiError(error, 'Không thể cập nhật trạng thái khuyến mãi.'),
      );
    }
  };

  const renderAction = (record: AdminPromotion) => {
    if (record.status === 'ARCHIVED') {
      return <span className="promotions-archived-note">Đã lưu trữ</span>;
    }
    const nextStatus = record.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    return (
      <Button
        size="small"
        disabled={updateStatus.isPending}
        onClick={() => void handleToggle(record, nextStatus)}
      >
        {record.status === 'ACTIVE' ? 'Tạm dừng' : 'Kích hoạt'}
      </Button>
    );
  };

  const columns: ColumnsType<AdminPromotion> = [
    {
      title: 'Mã',
      dataIndex: 'code',
      key: 'code',
      render: (code: string) => (
        <CodeValue value={code} truncate={false} copyLabel="Sao chép mã khuyến mãi" />
      ),
    },
    {
      title: 'Tên chương trình',
      dataIndex: 'name',
      key: 'name',
      render: (name: string, record) => (
        <div className="promotions-name-cell">
          <strong>{name}</strong>
          <small>{promotionAppliesToLabel(record.appliesTo)}</small>
        </div>
      ),
    },
    {
      title: 'Nhà cung cấp',
      key: 'provider',
      render: (_, record) => providerLabel(record),
    },
    {
      title: 'Giảm giá',
      key: 'discount',
      render: (_, record) => (
        <div className="promotions-discount-cell">
          <strong>{formatPromotionDiscount(record.discountType, record.discountValue)}</strong>
          {record.discountType === 'PERCENT' && record.maxDiscountVnd ? (
            <small>Tối đa {formatVnd(record.maxDiscountVnd)}</small>
          ) : null}
        </div>
      ),
    },
    {
      title: 'Thời gian',
      key: 'time',
      render: (_, record) =>
        `${formatDateVi(record.startsAt)} – ${record.endsAt ? formatDateVi(record.endsAt) : 'Không giới hạn'}`,
    },
    {
      title: 'Đã dùng / Giới hạn',
      key: 'usage',
      render: (_, record) =>
        `${record.usedCount} / ${record.usageLimit != null ? record.usageLimit : 'Không giới hạn'}`,
    },
    {
      title: 'Tổng đã giảm',
      dataIndex: 'discountTotalVnd',
      key: 'discountTotalVnd',
      align: 'right',
      render: (amount: number) => <MoneyValue amount={amount ?? 0} />,
    },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      key: 'status',
      render: (status: PromotionStatus) => (
        <StatusChip tone={promotionStatusTone(status)}>{promotionStatusLabel(status)}</StatusChip>
      ),
    },
    {
      title: 'Thao tác',
      key: 'actions',
      render: (_, record) => renderAction(record),
    },
  ];

  return (
    <main className="system-screen ops-screen system-promotions-screen" id="main-content" tabIndex={-1}>
      {contextHolder}
      <PageHeader
        title="Khuyến mãi toàn hệ thống"
        description="Giám sát mã giảm giá của các nhà cung cấp và tạm dừng hoặc kích hoạt khi cần thiết."
      />

      <Section title="Danh sách mã khuyến mãi" ariaLabel="Danh sách mã khuyến mãi toàn hệ thống">
        <FilterBar ariaLabel="Lọc khuyến mãi hệ thống">
          <Input
            aria-label="Tìm khuyến mãi hoặc nhà cung cấp"
            prefix={<SearchOutlined aria-hidden="true" />}
            allowClear
            placeholder="Tìm theo mã, tên chương trình hoặc nhà cung cấp"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Select
            aria-label="Lọc trạng thái khuyến mãi"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: 'ALL', label: 'Tất cả trạng thái' },
              { value: 'ACTIVE', label: 'Đang hoạt động' },
              { value: 'PAUSED', label: 'Tạm dừng' },
              { value: 'ARCHIVED', label: 'Đã lưu trữ' },
            ]}
          />
        </FilterBar>

        {promotionsQuery.isPending ? (
          <LoadingState variant="table" rows={4} label="Đang tải danh sách khuyến mãi" />
        ) : promotionsQuery.isError ? (
          <ErrorState
            title="Không thể tải danh sách khuyến mãi"
            message={describeApiError(
              promotionsQuery.error,
              'Vui lòng thử tải lại danh sách khuyến mãi toàn hệ thống.',
            )}
            onRetry={() => void promotionsQuery.refetch()}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<TagOutlined />}
            title={
              promotions.length === 0
                ? 'Chưa có mã khuyến mãi nào trên hệ thống'
                : 'Không tìm thấy khuyến mãi phù hợp'
            }
            description={
              promotions.length === 0
                ? 'Khi nhà cung cấp tạo mã giảm giá, danh sách sẽ hiển thị tại đây.'
                : 'Thử thay đổi từ khóa tìm kiếm hoặc bộ lọc trạng thái.'
            }
          />
        ) : isMobile ? (
          <div className="promotions-card-list">
            {filtered.map((record) => (
              <article key={record.id} className="promotions-mobile-card">
                <div className="promotions-mobile-card__head">
                  <CodeValue value={record.code} truncate={false} copyLabel="Sao chép mã khuyến mãi" />
                  <StatusChip tone={promotionStatusTone(record.status)}>
                    {promotionStatusLabel(record.status)}
                  </StatusChip>
                </div>
                <strong className="promotions-mobile-card__title">{record.name}</strong>
                <dl className="promotions-mobile-card__meta">
                  <div>
                    <dt>Nhà cung cấp</dt>
                    <dd>{providerLabel(record)}</dd>
                  </div>
                  <div>
                    <dt>Giảm giá</dt>
                    <dd>{formatPromotionDiscount(record.discountType, record.discountValue)}</dd>
                  </div>
                  <div>
                    <dt>Đã dùng</dt>
                    <dd>
                      {record.usedCount} /{' '}
                      {record.usageLimit != null ? record.usageLimit : 'Không giới hạn'}
                    </dd>
                  </div>
                  <div>
                    <dt>Tổng đã giảm</dt>
                    <dd>
                      <MoneyValue align="left" amount={record.discountTotalVnd ?? 0} />
                    </dd>
                  </div>
                </dl>
                <div className="promotions-mobile-card__actions">{renderAction(record)}</div>
              </article>
            ))}
          </div>
        ) : (
          <DataTableFrame ariaLabel="Bảng khuyến mãi toàn hệ thống">
            <Table<AdminPromotion>
              rowKey="id"
              columns={columns}
              dataSource={filtered}
              pagination={false}
            />
          </DataTableFrame>
        )}
      </Section>
    </main>
  );
}

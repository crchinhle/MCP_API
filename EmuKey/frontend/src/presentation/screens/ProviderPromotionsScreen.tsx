/**
 * Màn hình quản lý mã khuyến mãi của nhà cung cấp (tầng presentation).
 * Hỗ trợ xem KPI, lọc theo từ khóa/trạng thái, tạo mới, chỉnh sửa, tạm dừng, kích hoạt và lưu trữ mã giảm giá.
 */
import {
  CheckCircleOutlined,
  PauseCircleOutlined,
  PlusOutlined,
  SearchOutlined,
  TagOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Switch,
  Table,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useMemo, useState } from 'react';

import { describeApiError } from '../../application/auth/authContext';
import { useAdminPlans, useAdminProducts } from '../../application/catalog/catalogQueries';
import {
  useCreateProviderPromotion,
  useProviderPromotions,
  useUpdateProviderPromotion,
  type CreateProviderPromotionInput,
  type PromotionAppliesTo,
  type PromotionDiscountType,
  type PromotionStatus,
  type ProviderPromotion,
} from '../../application/promotions/promotionQueries';
import {
  CodeValue,
  DataTableFrame,
  EmptyState,
  ErrorState,
  FilterBar,
  FormActions,
  LoadingState,
  MoneyValue,
  PageHeader,
  Section,
  StatCard,
  StatusChip,
} from '../components/WorkspacePrimitives';
import { formatDateVi, formatVnd } from '../formatters';
import { useMediaQuery } from '../hooks/useMediaQuery';

// Quy tắc định dạng mã khuyến mãi: chỉ gồm chữ in hoa A-Z, số 0-9, dấu gạch ngang hoặc gạch dưới, tối đa 32 ký tự.
const CODE_REGEX = /^[A-Z0-9_-]{1,32}$/;

interface PromotionFormValues {
  code: string;
  name: string;
  description?: string;
  discountType: PromotionDiscountType;
  discountValue: number;
  maxDiscountVnd?: number | null;
  minOrderVnd?: number | null;
  productId?: string | null;
  planId?: string | null;
  appliesTo: PromotionAppliesTo;
  startsAt: string;
  endsAt?: string;
  usageLimit?: number | null;
  perCustomerLimit?: number | null;
  isPublic: boolean;
}

/**
 * Định dạng mức giảm giá theo phần trăm hoặc tiền VND.
 */
export function formatPromotionDiscount(
  discountType: PromotionDiscountType,
  discountValue: number,
): string {
  return discountType === 'PERCENT' ? `${discountValue}%` : formatVnd(discountValue);
}

/**
 * Chuyển mã trạng thái khuyến mãi sang nhãn tiếng Việt.
 */
export function promotionStatusLabel(status: PromotionStatus): string {
  if (status === 'ACTIVE') return 'Đang hoạt động';
  if (status === 'PAUSED') return 'Tạm dừng';
  return 'Đã lưu trữ';
}

/**
 * Ánh xạ trạng thái khuyến mãi sang tone màu hiển thị của StatusChip.
 */
export function promotionStatusTone(
  status: PromotionStatus,
): 'success' | 'warning' | 'neutral' {
  if (status === 'ACTIVE') return 'success';
  if (status === 'PAUSED') return 'warning';
  return 'neutral';
}

/**
 * Chuyển phạm vi loại đơn áp dụng khuyến mãi sang nhãn tiếng Việt.
 */
export function promotionAppliesToLabel(appliesTo: PromotionAppliesTo): string {
  if (appliesTo === 'NEW_PURCHASE') return 'Mua mới';
  if (appliesTo === 'RENEWAL') return 'Gia hạn';
  return 'Tất cả đơn hàng';
}

/**
 * Chuyển chuỗi ISO sang định dạng YYYY-MM-DDTHH:mm cho input datetime-local.
 */
function toDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Chuyển giá trị từ input datetime-local sang chuỗi ISO để gửi lên API.
 */
function toIsoDateTime(value?: string): string | null {
  if (!value || !value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function defaultStartLocal(): string {
  return toDatetimeLocalValue(new Date().toISOString());
}

/**
 * Màn hình quản trị chương trình khuyến mãi cho nhà cung cấp.
 * Kết hợp dữ liệu danh mục sản phẩm/gói để cấu hình phạm vi áp dụng và gọi mutation tạo/cập nhật mã giảm giá.
 */
export function ProviderPromotionsScreen() {
  const isMobile = useMediaQuery('(max-width: 767px)');
  const promotionsQuery = useProviderPromotions();
  const productsQuery = useAdminProducts();
  const plansQuery = useAdminPlans();
  const createPromotion = useCreateProviderPromotion();
  const updatePromotion = useUpdateProviderPromotion();

  const [messageApi, contextHolder] = message.useMessage();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<ProviderPromotion | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [form] = Form.useForm<PromotionFormValues>();

  const watchedDiscountType = Form.useWatch('discountType', form) ?? 'PERCENT';
  const watchedProductId = Form.useWatch('productId', form);

  const products = productsQuery.data ?? [];
  const plans = plansQuery.data ?? [];

  const productNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const product of products) map.set(product.id, product.name);
    return map;
  }, [products]);

  const planNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const plan of plans) map.set(plan.id, plan.name);
    return map;
  }, [plans]);

  const filteredPlans = useMemo(() => {
    if (!watchedProductId) return [];
    return plans.filter((plan) => plan.productId === watchedProductId);
  }, [plans, watchedProductId]);

  const promotions = promotionsQuery.data ?? [];
  const filteredPromotions = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('vi');
    return promotions.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (!q) return true;
      return `${item.code} ${item.name}`.toLocaleLowerCase('vi').includes(q);
    });
  }, [promotions, search, statusFilter]);

  const stats = useMemo(() => {
    let activeCount = 0;
    let totalUsed = 0;
    let totalDiscountVnd = 0;
    for (const item of promotions) {
      if (item.status === 'ACTIVE') activeCount += 1;
      totalUsed += item.usedCount ?? 0;
      totalDiscountVnd += item.discountTotalVnd ?? 0;
    }
    return { activeCount, totalUsed, totalDiscountVnd };
  }, [promotions]);

  const openCreate = () => {
    setEditing(null);
    setSubmitError(null);
    form.resetFields();
    form.setFieldsValue({
      code: '',
      name: '',
      description: '',
      discountType: 'PERCENT',
      discountValue: 10,
      maxDiscountVnd: null,
      minOrderVnd: 0,
      productId: null,
      planId: null,
      appliesTo: 'ALL',
      startsAt: defaultStartLocal(),
      endsAt: '',
      usageLimit: null,
      perCustomerLimit: null,
      isPublic: true,
    });
    setDrawerOpen(true);
  };

  const openEdit = (record: ProviderPromotion) => {
    setEditing(record);
    setSubmitError(null);
    form.resetFields();
    form.setFieldsValue({
      code: record.code,
      name: record.name,
      description: record.description ?? '',
      discountType: record.discountType,
      discountValue: record.discountValue,
      maxDiscountVnd: record.maxDiscountVnd ?? null,
      minOrderVnd: record.minOrderVnd ?? 0,
      productId: record.productId ?? null,
      planId: record.planId ?? null,
      appliesTo: record.appliesTo,
      startsAt: toDatetimeLocalValue(record.startsAt),
      endsAt: toDatetimeLocalValue(record.endsAt),
      usageLimit: record.usageLimit ?? null,
      perCustomerLimit: record.perCustomerLimit ?? null,
      isPublic: record.isPublic,
    });
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    if (createPromotion.isPending || updatePromotion.isPending) return;
    setDrawerOpen(false);
    setEditing(null);
    setSubmitError(null);
  };

  // Chuẩn hóa mã sang chữ in hoa, kiểm tra khoảng thời gian hợp lệ và gửi mutation tạo mới hoặc cập nhật khuyến mãi.
  const handleSubmit = async (values: PromotionFormValues) => {
    setSubmitError(null);
    const normalizedCode = values.code.trim().toUpperCase();
    const startsAtIso = toIsoDateTime(values.startsAt);
    const endsAtIso = values.endsAt ? toIsoDateTime(values.endsAt) : null;

    if (!startsAtIso) {
      form.setFields([{ name: 'startsAt', errors: ['Vui lòng chọn thời gian bắt đầu hợp lệ.'] }]);
      return;
    }
    if (endsAtIso && Date.parse(endsAtIso) <= Date.parse(startsAtIso)) {
      form.setFields([{ name: 'endsAt', errors: ['Thời gian kết thúc phải sau thời gian bắt đầu.'] }]);
      return;
    }

    const payload: CreateProviderPromotionInput = {
      code: normalizedCode,
      name: values.name.trim(),
      description: values.description?.trim() ? values.description.trim() : null,
      discountType: values.discountType,
      discountValue: Number(values.discountValue),
      maxDiscountVnd:
        values.discountType === 'PERCENT' && values.maxDiscountVnd != null && values.maxDiscountVnd > 0
          ? Number(values.maxDiscountVnd)
          : null,
      minOrderVnd: values.minOrderVnd != null ? Number(values.minOrderVnd) : 0,
      productId: values.productId || null,
      planId: values.productId && values.planId ? values.planId : null,
      appliesTo: values.appliesTo,
      startsAt: startsAtIso,
      endsAt: endsAtIso,
      usageLimit: values.usageLimit != null && values.usageLimit > 0 ? Number(values.usageLimit) : null,
      perCustomerLimit:
        values.perCustomerLimit != null && values.perCustomerLimit > 0
          ? Number(values.perCustomerLimit)
          : null,
      isPublic: Boolean(values.isPublic),
    };

    try {
      if (editing) {
        await updatePromotion.mutateAsync({ id: editing.id, input: payload });
        void messageApi.success('Đã cập nhật khuyến mãi.');
      } else {
        await createPromotion.mutateAsync(payload);
        void messageApi.success('Đã tạo mã khuyến mãi.');
      }
      setDrawerOpen(false);
      setEditing(null);
    } catch (error) {
      setSubmitError(describeApiError(error, 'Không thể lưu khuyến mãi. Vui lòng thử lại.'));
    }
  };

  // Chuyển trạng thái khuyến mãi (ACTIVE/PAUSED/ARCHIVED) và hiển thị thông báo kết quả.
  const handleStatusChange = async (record: ProviderPromotion, status: PromotionStatus) => {
    try {
      await updatePromotion.mutateAsync({ id: record.id, input: { status } });
      void messageApi.success(
        status === 'PAUSED'
          ? 'Đã tạm dừng khuyến mãi.'
          : status === 'ACTIVE'
            ? 'Đã kích hoạt khuyến mãi.'
            : 'Đã lưu trữ khuyến mãi.',
      );
    } catch (error) {
      void messageApi.error(
        describeApiError(error, 'Không thể cập nhật trạng thái khuyến mãi.'),
      );
    }
  };

  const scopeLabel = (record: ProviderPromotion) => {
    const productName = record.productName ?? (record.productId ? productNameById.get(record.productId) : null);
    const planName = record.planName ?? (record.planId ? planNameById.get(record.planId) : null);
    if (!record.productId && !productName) return 'Tất cả sản phẩm';
    if (planName) return `${productName ?? 'Sản phẩm'} · ${planName}`;
    return `${productName ?? 'Sản phẩm'} (mọi gói)`;
  };

  const timeRangeLabel = (record: ProviderPromotion) =>
    `${formatDateVi(record.startsAt)} – ${record.endsAt ? formatDateVi(record.endsAt) : 'Không giới hạn'}`;

  const renderActions = (record: ProviderPromotion) => {
    const busy = updatePromotion.isPending;
    if (record.status === 'ARCHIVED') {
      return <span className="promotions-archived-note">Đã lưu trữ</span>;
    }
    return (
      <div className="table-actions">
        <Button size="small" disabled={busy} onClick={() => openEdit(record)}>
          Sửa
        </Button>
        {record.status === 'ACTIVE' ? (
          <Button
            size="small"
            disabled={busy}
            onClick={() => void handleStatusChange(record, 'PAUSED')}
          >
            Tạm dừng
          </Button>
        ) : (
          <Button
            size="small"
            disabled={busy}
            onClick={() => void handleStatusChange(record, 'ACTIVE')}
          >
            Kích hoạt
          </Button>
        )}
        <Popconfirm
          title="Lưu trữ khuyến mãi này?"
          description="Mã khuyến mãi đã lưu trữ sẽ không thể áp dụng cho đơn hàng mới."
          okText="Lưu trữ"
          cancelText="Hủy"
          onConfirm={() => void handleStatusChange(record, 'ARCHIVED')}
        >
          <Button size="small" danger disabled={busy}>
            Lưu trữ
          </Button>
        </Popconfirm>
      </div>
    );
  };

  const columns: ColumnsType<ProviderPromotion> = [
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
      title: 'Phạm vi',
      key: 'scope',
      render: (_, record) => scopeLabel(record),
    },
    {
      title: 'Thời gian',
      key: 'time',
      render: (_, record) => timeRangeLabel(record),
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
      render: (_, record) => renderActions(record),
    },
  ];

  return (
    <main className="workspace-screen provider-promotions-screen" id="main-content" tabIndex={-1}>
      {contextHolder}
      <PageHeader
        title="Khuyến mãi"
        description="Tạo và quản lý mã giảm giá cho các sản phẩm, gói bản quyền của bạn."
        actions={
          <Button type="primary" icon={<PlusOutlined aria-hidden="true" />} onClick={openCreate}>
            Tạo khuyến mãi
          </Button>
        }
      />

      <section className="stat-grid" aria-label="Tổng quan khuyến mãi">
        <StatCard
          label="Đang hoạt động"
          value={stats.activeCount}
          icon={<CheckCircleOutlined />}
          tone="success"
          loading={promotionsQuery.isPending}
        />
        <StatCard
          label="Tổng lượt đã dùng"
          value={stats.totalUsed}
          icon={<TagOutlined />}
          tone="primary"
          loading={promotionsQuery.isPending}
        />
        <StatCard
          label="Tổng tiền đã giảm"
          value={<MoneyValue align="left" amount={stats.totalDiscountVnd} strong />}
          icon={<PauseCircleOutlined />}
          tone="neutral"
          loading={promotionsQuery.isPending}
        />
      </section>

      <Section title="Danh sách mã khuyến mãi" ariaLabel="Danh sách mã khuyến mãi">
        <FilterBar ariaLabel="Lọc mã khuyến mãi">
          <Input
            aria-label="Tìm mã khuyến mãi"
            prefix={<SearchOutlined aria-hidden="true" />}
            allowClear
            placeholder="Tìm theo mã hoặc tên chương trình"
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
              'Vui lòng thử tải lại danh sách mã khuyến mãi.',
            )}
            onRetry={() => void promotionsQuery.refetch()}
          />
        ) : filteredPromotions.length === 0 ? (
          <EmptyState
            icon={<TagOutlined />}
            title={
              promotions.length === 0
                ? 'Chưa có mã khuyến mãi nào'
                : 'Không tìm thấy khuyến mãi phù hợp'
            }
            description={
              promotions.length === 0
                ? 'Tạo mã giảm giá đầu tiên để thu hút người mua mới hoặc khuyến khích gia hạn.'
                : 'Thử thay đổi từ khóa tìm kiếm hoặc bộ lọc trạng thái.'
            }
            action={
              promotions.length === 0 ? (
                <Button type="primary" onClick={openCreate}>
                  Tạo khuyến mãi
                </Button>
              ) : undefined
            }
          />
        ) : isMobile ? (
          <div className="promotions-card-list">
            {filteredPromotions.map((record) => (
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
                    <dt>Giảm giá</dt>
                    <dd>{formatPromotionDiscount(record.discountType, record.discountValue)}</dd>
                  </div>
                  <div>
                    <dt>Phạm vi</dt>
                    <dd>{scopeLabel(record)}</dd>
                  </div>
                  <div>
                    <dt>Thời gian</dt>
                    <dd>{timeRangeLabel(record)}</dd>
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
                <div className="promotions-mobile-card__actions">{renderActions(record)}</div>
              </article>
            ))}
          </div>
        ) : (
          <DataTableFrame ariaLabel="Bảng mã khuyến mãi">
            <Table<ProviderPromotion>
              rowKey="id"
              columns={columns}
              dataSource={filteredPromotions}
              pagination={false}
            />
          </DataTableFrame>
        )}
      </Section>

      <Drawer
        title={editing ? 'Chỉnh sửa khuyến mãi' : 'Tạo khuyến mãi'}
        open={drawerOpen}
        onClose={closeDrawer}
        size={isMobile ? 'default' : 'large'}
        destroyOnHidden={false}
        footer={
          <FormActions>
            <Button
              disabled={createPromotion.isPending || updatePromotion.isPending}
              onClick={closeDrawer}
            >
              Hủy
            </Button>
            <Button
              type="primary"
              loading={createPromotion.isPending || updatePromotion.isPending}
              onClick={() => form.submit()}
            >
              {editing ? 'Lưu thay đổi' : 'Tạo mã'}
            </Button>
          </FormActions>
        }
      >
        {submitError ? (
          <Alert
            showIcon
            type="error"
            role="alert"
            title={submitError}
            className="promotions-form-alert"
          />
        ) : null}

        <Form<PromotionFormValues>
          form={form}
          layout="vertical"
          onFinish={(values) => void handleSubmit(values)}
        >
          <Form.Item
            label="Mã khuyến mãi"
            name="code"
            normalize={(value: string) => (typeof value === 'string' ? value.toUpperCase() : value)}
            rules={[
              { required: true, message: 'Vui lòng nhập mã khuyến mãi.' },
              {
                validator: (_, value: string | undefined) => {
                  const trimmed = (value ?? '').trim().toUpperCase();
                  if (!trimmed) return Promise.resolve();
                  if (trimmed.length > 32 || !CODE_REGEX.test(trimmed)) {
                    return Promise.reject(
                      new Error('Mã chỉ gồm chữ in hoa A-Z, số 0-9, dấu - hoặc _, tối đa 32 ký tự.'),
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input maxLength={32} placeholder="VD: SUMMER2026" />
          </Form.Item>

          <Form.Item
            label="Tên chương trình"
            name="name"
            rules={[
              { required: true, message: 'Vui lòng nhập tên chương trình khuyến mãi.' },
              { max: 120, message: 'Tên chương trình tối đa 120 ký tự.' },
            ]}
          >
            <Input maxLength={120} placeholder="VD: Ưu đãi mùa hè 10%" />
          </Form.Item>

          <Form.Item label="Mô tả" name="description">
            <Input.TextArea rows={2} placeholder="Mô tả điều kiện hoặc lợi ích cho người mua" />
          </Form.Item>

          <div className="promotions-form-row">
            <Form.Item
              label="Loại giảm giá"
              name="discountType"
              rules={[{ required: true, message: 'Vui lòng chọn loại giảm giá.' }]}
            >
              <Select
                options={[
                  { value: 'PERCENT', label: 'Phần trăm (%)' },
                  { value: 'FIXED', label: 'Số tiền cố định (VND)' },
                ]}
              />
            </Form.Item>

            <Form.Item
              label={watchedDiscountType === 'PERCENT' ? 'Mức giảm (%)' : 'Số tiền giảm (VND)'}
              name="discountValue"
              dependencies={['discountType']}
              rules={[
                { required: true, message: 'Vui lòng nhập mức giảm.' },
                {
                  validator: (_, value: number | null | undefined) => {
                    if (value === null || value === undefined || Number.isNaN(Number(value))) {
                      return Promise.resolve();
                    }
                    const numeric = Number(value);
                    const type = form.getFieldValue('discountType') as PromotionDiscountType;
                    if (type === 'PERCENT') {
                      if (!Number.isFinite(numeric) || numeric < 1 || numeric > 100) {
                        return Promise.reject(new Error('Giảm theo phần trăm phải từ 1 đến 100.'));
                      }
                    } else if (!Number.isFinite(numeric) || numeric <= 0) {
                      return Promise.reject(new Error('Số tiền giảm phải lớn hơn 0.'));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
          </div>

          <div className="promotions-form-row">
            {watchedDiscountType === 'PERCENT' ? (
              <Form.Item
                label="Giảm tối đa (VND)"
                name="maxDiscountVnd"
                rules={[
                  {
                    validator: (_, value: number | null | undefined) => {
                      if (value === null || value === undefined) return Promise.resolve();
                      if (Number(value) <= 0) {
                        return Promise.reject(new Error('Mức giảm tối đa phải lớn hơn 0.'));
                      }
                      return Promise.resolve();
                    },
                  },
                ]}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  min={1}
                  placeholder="Không giới hạn"
                />
              </Form.Item>
            ) : null}

            <Form.Item
              label="Đơn tối thiểu (VND)"
              name="minOrderVnd"
              rules={[
                {
                  validator: (_, value: number | null | undefined) => {
                    if (value === null || value === undefined) return Promise.resolve();
                    if (Number(value) < 0) {
                      return Promise.reject(new Error('Đơn tối thiểu phải lớn hơn hoặc bằng 0.'));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <InputNumber style={{ width: '100%' }} min={0} />
            </Form.Item>
          </div>

          <div className="promotions-form-row">
            <Form.Item label="Sản phẩm áp dụng" name="productId">
              <Select
                allowClear
                placeholder="Tất cả sản phẩm"
                onChange={() => form.setFieldValue('planId', null)}
                options={products.map((product) => ({
                  value: product.id,
                  label: product.name,
                }))}
              />
            </Form.Item>

            <Form.Item label="Gói áp dụng" name="planId">
              <Select
                allowClear
                disabled={!watchedProductId}
                placeholder={watchedProductId ? 'Tất cả gói của sản phẩm' : 'Chọn sản phẩm trước'}
                options={filteredPlans.map((plan) => ({
                  value: plan.id,
                  label: `${plan.name} · ${formatVnd(plan.priceVnd)}`,
                }))}
              />
            </Form.Item>
          </div>

          <Form.Item
            label="Áp dụng cho loại đơn"
            name="appliesTo"
            rules={[{ required: true }]}
          >
            <Select
              options={[
                { value: 'ALL', label: 'Tất cả đơn hàng' },
                { value: 'NEW_PURCHASE', label: 'Chỉ mua mới' },
                { value: 'RENEWAL', label: 'Chỉ gia hạn' },
              ]}
            />
          </Form.Item>

          <div className="promotions-form-row">
            <Form.Item
              label="Bắt đầu từ"
              name="startsAt"
              rules={[{ required: true, message: 'Vui lòng chọn thời gian bắt đầu.' }]}
            >
              <Input type="datetime-local" />
            </Form.Item>

            <Form.Item
              label="Kết thúc lúc"
              name="endsAt"
              dependencies={['startsAt']}
              rules={[
                {
                  validator: (_, value: string | undefined) => {
                    if (!value || !value.trim()) return Promise.resolve();
                    const startVal = form.getFieldValue('startsAt') as string | undefined;
                    if (!startVal) return Promise.resolve();
                    const startMs = Date.parse(startVal);
                    const endMs = Date.parse(value);
                    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs <= startMs) {
                      return Promise.reject(
                        new Error('Thời gian kết thúc phải sau thời gian bắt đầu.'),
                      );
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <Input type="datetime-local" />
            </Form.Item>
          </div>

          <div className="promotions-form-row">
            <Form.Item
              label="Giới hạn tổng lượt dùng"
              name="usageLimit"
              rules={[
                {
                  validator: (_, value: number | null | undefined) => {
                    if (value === null || value === undefined) return Promise.resolve();
                    if (Number(value) <= 0) {
                      return Promise.reject(new Error('Giới hạn lượt dùng phải lớn hơn 0.'));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <InputNumber style={{ width: '100%' }} min={1} placeholder="Không giới hạn" />
            </Form.Item>

            <Form.Item
              label="Giới hạn mỗi khách hàng"
              name="perCustomerLimit"
              rules={[
                {
                  validator: (_, value: number | null | undefined) => {
                    if (value === null || value === undefined) return Promise.resolve();
                    if (Number(value) <= 0) {
                      return Promise.reject(new Error('Giới hạn mỗi khách phải lớn hơn 0.'));
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <InputNumber style={{ width: '100%' }} min={1} placeholder="Không giới hạn" />
            </Form.Item>
          </div>

          <Form.Item
            label="Hiển thị công khai trên trang sản phẩm"
            name="isPublic"
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>
    </main>
  );
}

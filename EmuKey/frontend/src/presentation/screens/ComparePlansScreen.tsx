/**
 * Màn hình so sánh từ 2 đến 4 gói bản quyền (tầng presentation).
 * Cho phép chọn gói, đối chiếu các tiêu chí (giá, thời hạn, thiết bị, quyền lợi) và chuyển sang mua gói đã chọn.
 */
import { SearchOutlined, SwapOutlined } from '@ant-design/icons';
import { Button, Checkbox, Input, Table } from 'antd';
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useOptionalAuth } from '../../application/auth/authContext';
import {
  useComparePlans,
  useProducts,
} from '../../application/catalog/catalogQueries';
import type { Product } from '../../domain/product';
import { formatVnd } from '../formatters';
import { PublicFooter, useInAppLinkClick } from '../components/PublicFooter';
import { PurchaseFlowModal } from '../components/PurchaseFlowModal';
import { SiteHeader } from '../components/SiteHeader';
import {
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
import { entitlementDisplayLabel } from './planEntitlements';

/** Định dạng giá trị của từng tiêu chí trong bảng so sánh gói (tiền tệ, thời hạn, số thiết bị hoặc danh sách quyền lợi). */
function renderDimensionValue(key: string, value: unknown): React.ReactNode {
  if (key === 'priceVnd' && typeof value === 'number') {
    return <MoneyValue align="left" amount={formatVnd(value)} strong />;
  }
  if (key === 'durationMonths' && typeof value === 'number') return `${value} tháng`;
  if (key === 'maxActiveDevices' && typeof value === 'number') return `${value} thiết bị`;
  if (value && typeof value === 'object') {
    return (
      Object.entries(value)
        .map(
          ([name, enabled]) =>
            `${entitlementDisplayLabel(name)}: ${typeof enabled === 'boolean' ? (enabled ? 'Có' : 'Không') : String(enabled)}`,
        )
        .join(', ') || 'Không có'
    );
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '—';
}

/**
 * Hiển thị bộ chọn gói (tối đa 4 gói, hỗ trợ khởi tạo từ query param `?ids=...`) và bảng so sánh lấy từ `useComparePlans`.
 * Tác dụng phụ: mở `PurchaseFlowModal` nếu đã đăng nhập, hoặc điều hướng sang `/auth?mode=login&redirect=...` để đăng nhập rồi quay lại checkout.
 */
export function ComparePlansScreen() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const inAppLink = useInAppLinkClick();
  const auth = useOptionalAuth();
  const initialIds = useMemo(
    () => [...new Set((searchParams.get('ids') ?? '').split(',').filter(Boolean))].slice(0, 4),
    [searchParams],
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(initialIds);
  const [query, setQuery] = useState('');
  const [purchase, setPurchase] = useState<{ product: Product; planId: string } | null>(null);
  const products = useProducts();
  const comparison = useComparePlans(selectedIds);
  const choices = (products.data ?? []).flatMap((product) =>
    product.plans.map((plan) => ({
      id: plan.id,
      label: `${product.name} · ${plan.label}`,
      productName: product.name,
      planLabel: plan.label,
      priceVnd: plan.priceVnd,
      productSlug: product.slug,
    })),
  );

  const filteredChoices = choices.filter(
    (choice) =>
      selectedIds.includes(choice.id) ||
      choice.label.toLocaleLowerCase('vi').includes(query.trim().toLocaleLowerCase('vi')),
  );

  if (products.isLoading) {
    return (
      <div className="page-shell pub-page-shell">
        <SiteHeader />
        <main className="pub-container pub-compare-main page-enter" id="main-content" tabIndex={-1}>
          <LoadingState label="Đang tải danh sách gói bản quyền" rows={4} variant="cards" />
        </main>
        <PublicFooter />
      </div>
    );
  }

  return (
    <div className="page-shell pub-page-shell">
      <SiteHeader />
      <main className="pub-container pub-compare-main page-enter" id="main-content" tabIndex={-1}>
        <PageHeader
          actions={
            <Button href="/products" onClick={inAppLink('/products')}>
              Chọn lại sản phẩm
            </Button>
          }
          breadcrumb={[{ label: 'Sản phẩm', to: '/products' }, { label: 'So sánh gói' }]}
          description="Chọn từ 2 đến 4 gói bản quyền để đối chiếu mức giá, thời hạn, số thiết bị và quyền lợi."
          title="So sánh gói bản quyền"
        />

        <Section
          actions={
            <div className="pub-compare-counter-bar">
              <StatusChip tone={selectedIds.length >= 2 ? 'primary' : 'neutral'}>
                Đã chọn {selectedIds.length}/4 gói
              </StatusChip>
              {selectedIds.length > 0 ? (
                <Button onClick={() => setSelectedIds([])}>Bỏ chọn tất cả</Button>
              ) : null}
            </div>
          }
          title="Chọn gói để so sánh"
        >
          <FilterBar ariaLabel="Tìm gói bản quyền">
            <Input
              allowClear
              aria-label="Tìm gói so sánh"
              placeholder="Tìm sản phẩm hoặc tên gói"
              prefix={<SearchOutlined aria-hidden="true" />}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </FilterBar>

          {products.isError ? (
            <ErrorState
              message="Vui lòng thử lại sau ít phút."
              onRetry={() => void products.refetch()}
              title="Không thể tải các gói"
            />
          ) : (
            <div aria-label="Chọn gói để so sánh" className="pub-compare-grid">
              {filteredChoices.map((choice) => {
                const checked = selectedIds.includes(choice.id);
                const disabled = !checked && selectedIds.length >= 4;
                return (
                  <div
                    className={`pub-compare-choice${checked ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}`}
                    key={choice.id}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      onChange={(event) =>
                        setSelectedIds((current) =>
                          event.target.checked
                            ? [...current, choice.id]
                            : current.filter((id) => id !== choice.id),
                        )
                      }
                    >
                      <span className="pub-compare-choice-text">{choice.productName}</span>
                      <span className="pub-compare-choice-price">
                        {choice.planLabel} · {formatVnd(choice.priceVnd)}
                      </span>
                    </Checkbox>
                  </div>
                );
              })}
            </div>
          )}
        </Section>

        {selectedIds.length < 2 ? (
          <Section>
            <EmptyState
              compact
              description="Đánh dấu từ 2 đến 4 gói ở danh sách phía trên để xem bảng so sánh chi tiết."
              icon={<SwapOutlined />}
              title="Chọn ít nhất hai gói để bắt đầu so sánh."
            />
          </Section>
        ) : comparison.isLoading ? (
          <Section>
            <LoadingState label="Đang so sánh gói" rows={5} variant="table" />
          </Section>
        ) : comparison.isError || !comparison.data ? (
          <Section>
            <ErrorState
              action={
                <Button disabled={comparison.isFetching} onClick={() => void comparison.refetch()}>
                  Thử lại
                </Button>
              }
              message="Vui lòng thử lại sau ít phút."
              title="Không thể tải dữ liệu so sánh gói."
            />
          </Section>
        ) : (
          <Section ariaLabel="Bảng so sánh gói" title="Bảng so sánh gói">
            <DataTableFrame>
              <Table
                columns={[
                  { dataIndex: 'label', fixed: 'left', title: 'Tiêu chí', width: 200 },
                  ...comparison.data.plans.map((plan) => ({
                    key: plan.id,
                    title: (
                      <div className="pub-compare-col-head">
                        <strong>{plan.productName}</strong>
                        <small>{plan.name}</small>
                      </div>
                    ),
                    render: (_: unknown, row: { key: string; values: Record<string, unknown> }) =>
                      renderDimensionValue(row.key, row.values[plan.id]),
                  })),
                ]}
                dataSource={comparison.data.dimensions.map((dimension) => ({
                  ...dimension,
                  id: dimension.key,
                }))}
                pagination={false}
                rowKey="id"
                scroll={{ x: 680 }}
              />
            </DataTableFrame>

            <div className="pub-compare-buy-grid">
              {comparison.data.plans.map((plan) => {
                const choice = choices.find((item) => item.id === plan.id);
                if (!choice) return null;
                const product = products.data?.find((item) => item.slug === choice.productSlug);
                if (!product) return null;
                return (
                  <div className="pub-compare-buy-card" key={plan.id}>
                    <div className="pub-compare-buy-meta">
                      <strong>{plan.productName}</strong>
                      <span>{plan.name}</span>
                    </div>
                    <Button
                      block
                      type="primary"
                      onClick={() => {
                        // Khách đã đăng nhập mở ngay modal mua; khách chưa đăng nhập chuyển qua luồng auth kèm đích quay lại checkout.
                        if (auth?.user) setPurchase({ product, planId: choice.id });
                        else {
                          const checkout = `/buyer/checkout?product=${encodeURIComponent(choice.productSlug)}&planId=${encodeURIComponent(choice.id)}`;
                          void navigate(`/auth?mode=login&redirect=${encodeURIComponent(checkout)}`);
                        }
                      }}
                    >
                      Mua {plan.name}
                    </Button>
                  </div>
                );
              })}
            </div>
          </Section>
        )}
      </main>
      <PublicFooter />
      {purchase ? (
        <PurchaseFlowModal
          initialPlanId={purchase.planId}
          onClose={() => setPurchase(null)}
          open
          product={purchase.product}
        />
      ) : null}
    </div>
  );
}

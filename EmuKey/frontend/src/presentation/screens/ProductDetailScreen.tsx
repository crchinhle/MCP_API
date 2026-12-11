/**
 * Màn hình chi tiết sản phẩm (tầng presentation), dùng chung cho trang công khai và workspace khách hàng đã đăng nhập.
 * Hiển thị thông tin gói bản quyền, mã khuyến mãi áp dụng, quyền lợi đi kèm và điều hướng sang luồng mua/so sánh gói.
 */
import {
  CheckCircleOutlined,
  InboxOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
  TagOutlined,
} from '@ant-design/icons';
import { Button, Select } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { useOptionalAuth } from '../../application/auth/authContext';
import { useProduct } from '../../application/catalog/catalogQueries';
import { useProductPromotions } from '../../application/promotions/promotionQueries';
import { formatDateVi, formatVnd } from '../formatters';
import { ProductArtwork } from '../components/ProductArtwork';
import { PublicFooter, useInAppLinkClick } from '../components/PublicFooter';
import { PurchaseFlowModal } from '../components/PurchaseFlowModal';
import { SiteHeader } from '../components/SiteHeader';
import {
  CodeValue,
  EmptyState,
  ErrorState,
  KeyValueList,
  LoadingState,
  MoneyValue,
  Section,
  StatusChip,
} from '../components/WorkspacePrimitives';
import { entitlementDisplayLabel } from './planEntitlements';

/**
 * Tải chi tiết sản phẩm (`useProduct`) và danh sách khuyến mãi (`useProductPromotions`), cho phép chọn gói bản quyền để xem thông số và đặt mua.
 * Tác dụng phụ: điều hướng sang `/auth?mode=login&redirect=...` nếu khách chưa đăng nhập khi nhấn "Mua ngay", hoặc mở `PurchaseFlowModal`.
 */
export function ProductDetailScreen({ authenticated = false }: { readonly authenticated?: boolean }) {
  const { slug = '', productId } = useParams();
  const navigate = useNavigate();
  const inAppLink = useInAppLinkClick();
  const auth = useOptionalAuth();
  const { data: product, isLoading, isError, refetch } = useProduct(slug, productId);
  const { data: productPromotions } = useProductPromotions(product?.id ?? productId);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [purchaseOpen, setPurchaseOpen] = useState(false);

  const catalogUrl = authenticated ? '/buyer/products' : '/products';
  const shellClass = authenticated ? 'pub-detail-workspace' : 'page-shell pub-page-shell';
  const mainClass = authenticated ? 'pub-detail-embedded' : 'pub-container pub-detail-public page-enter';

  const defaultPlan = product?.plans[0];
  const selectedPlan =
    product?.plans.find((plan) => plan.id === selectedPlanId) ?? defaultPlan;

  if (isLoading) {
    return (
      <div className={shellClass}>
        {!authenticated ? <SiteHeader /> : null}
        <main
          className={mainClass}
          id={authenticated ? undefined : 'main-content'}
          tabIndex={authenticated ? undefined : -1}
        >
          <LoadingState label="Đang tải thông tin sản phẩm" variant="detail" />
        </main>
        {!authenticated ? <PublicFooter /> : null}
      </div>
    );
  }

  if (isError) {
    return (
      <div className={shellClass}>
        {!authenticated ? <SiteHeader /> : null}
        <main
          className={mainClass}
          id={authenticated ? undefined : 'main-content'}
          tabIndex={authenticated ? undefined : -1}
        >
          <Section>
            <ErrorState
              action={
                <div className="pub-detail-state-actions">
                  <Button onClick={() => void refetch()}>Thử lại</Button>
                  <Button href={catalogUrl} onClick={inAppLink(catalogUrl)} type="primary">
                    Về danh mục
                  </Button>
                </div>
              }
              message="Danh mục public đang tạm thời không khả dụng."
              title="Không thể tải sản phẩm"
            />
          </Section>
        </main>
        {!authenticated ? <PublicFooter /> : null}
      </div>
    );
  }

  if (!product) {
    return (
      <div className={shellClass}>
        {!authenticated ? <SiteHeader /> : null}
        <main
          className={mainClass}
          id={authenticated ? undefined : 'main-content'}
          tabIndex={authenticated ? undefined : -1}
        >
          <Section>
            <EmptyState
              action={
                <Button href={catalogUrl} onClick={inAppLink(catalogUrl)} type="primary">
                  Về danh mục
                </Button>
              }
              compact
              description="Sản phẩm có thể đang ở trạng thái nháp, đã lưu trữ hoặc chưa có gói public hợp lệ."
              icon={<InboxOutlined />}
              title="Sản phẩm chưa được công bố"
            />
          </Section>
        </main>
        {!authenticated ? <PublicFooter /> : null}
      </div>
    );
  }

  if (!selectedPlan) {
    return (
      <div className={shellClass}>
        {!authenticated ? <SiteHeader /> : null}
        <main
          className={mainClass}
          id={authenticated ? undefined : 'main-content'}
          tabIndex={authenticated ? undefined : -1}
        >
          <Section>
            <EmptyState
              action={
                <Button href={catalogUrl} onClick={inAppLink(catalogUrl)} type="primary">
                  Về danh mục
                </Button>
              }
              compact
              description="Sản phẩm này hiện chưa có gói bản quyền khả dụng để đặt mua."
              icon={<InboxOutlined />}
              title="Sản phẩm chưa có gói được công bố"
            />
          </Section>
        </main>
        {!authenticated ? <PublicFooter /> : null}
      </div>
    );
  }

  const entitlementItems = selectedPlan.entitlements
    ? Object.entries(selectedPlan.entitlements)
        .filter(([, value]) => Boolean(value))
        .map(
          ([key, value]) =>
            `${entitlementDisplayLabel(key)}${value === true ? '' : `: ${String(value)}`}`,
        )
    : null;

  return (
    <div className={shellClass}>
      {!authenticated ? <SiteHeader /> : null}
      <main
        className={mainClass}
        id={authenticated ? undefined : 'main-content'}
        tabIndex={authenticated ? undefined : -1}
      >
        <nav aria-label="Breadcrumb" className="workspace-breadcrumb pub-detail-breadcrumb">
          <ol>
            <li>
              <Link to={catalogUrl}>Sản phẩm</Link>
            </li>
            <li>
              <span aria-current="page">{product.name}</span>
            </li>
          </ol>
        </nav>

        {/* DOM order: artwork → purchase box (h1, price, plan, Mua ngay) → details, so on mobile the
            buy box sits right under the artwork and the h1 precedes every h2. Desktop placement is
            done with grid-template-areas in public.css (buy box stays sticky on the right). */}
        <div className="pub-detail-grid">
          <div className="pub-detail-media-card">
            <ProductArtwork
              imageUrl={product.imageUrl}
              large
              productName={product.name}
              tone={product.tone}
            />
          </div>

          <aside className="pub-detail-right">
            <article className="pub-detail-purchase-card">
              <div className="pub-detail-purchase-head">
                <StatusChip tone="primary">{product.plans.length} gói bản quyền</StatusChip>
                <h1 className="heading-display">{product.name}</h1>
                <div className="pub-detail-price-row">
                  <MoneyValue
                    align="left"
                    amount={selectedPlan.priceVnd}
                    className="pub-detail-price heading-display"
                    strong
                  />
                  {selectedPlan.durationMonths ? (
                    <span className="pub-detail-price-cycle">
                      / {selectedPlan.durationMonths} tháng
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="pub-detail-plan-picker">
                <label className="pub-detail-select-label">
                  <span>Chọn gói</span>
                  <Select
                    aria-label="Gói"
                    labelRender={({ value }) => {
                      const plan = product.plans.find((item) => item.id === value);
                      return plan ? plan.label : '';
                    }}
                    options={product.plans.map((plan) => ({
                      value: plan.id,
                      label: `${plan.label} · ${formatVnd(plan.priceVnd)}`,
                    }))}
                    size="large"
                    value={selectedPlan.id}
                    onChange={setSelectedPlanId}
                  />
                </label>
              </div>

              <div className="pub-detail-specs">
                <KeyValueList
                  compact
                  items={[
                    {
                      key: 'plan',
                      label: 'Gói đang chọn',
                      value: selectedPlan.label,
                    },
                    {
                      key: 'devices',
                      label: 'Thiết bị tối đa',
                      value: `${selectedPlan.devices} thiết bị`,
                    },
                    {
                      key: 'duration',
                      label: 'Thời hạn',
                      value: selectedPlan.durationMonths
                        ? `${selectedPlan.durationMonths} tháng`
                        : 'Chưa có thông tin',
                    },
                  ]}
                />
              </div>

              <div className="pub-detail-actions">
                <Button
                  block
                  size="large"
                  type="primary"
                  onClick={() => {
                    // Khách chưa đăng nhập được chuyển qua trang auth kèm `redirect` quay lại đúng sản phẩm và gói đang chọn ở trang checkout.
                    if (!authenticated && !auth?.user) {
                      const checkout = `/buyer/checkout?product=${encodeURIComponent(product.slug)}&planId=${encodeURIComponent(selectedPlan.id)}`;
                      void navigate(`/auth?mode=login&redirect=${encodeURIComponent(checkout)}`);
                      return;
                    }
                    setPurchaseOpen(true);
                  }}
                >
                  Mua ngay
                </Button>
                <Button
                  block
                  icon={<SwapOutlined aria-hidden="true" />}
                  size="large"
                  onClick={() =>
                    void navigate(
                      `/compare?ids=${encodeURIComponent(product.plans.slice(0, 4).map((plan) => plan.id).join(','))}`,
                    )
                  }
                >
                  So sánh gói
                </Button>
              </div>

              <p className="pub-detail-note">
                <SafetyCertificateOutlined aria-hidden="true" />
                <span>
                  Kiểm tra giá, thời hạn và số thiết bị trước khi mua. Bạn sẽ được đọc điều khoản của
                  đơn hàng trước khi thanh toán.
                </span>
              </p>
            </article>
          </aside>

          <div className="pub-detail-left">
            <Section title="Giới thiệu phần mềm">
              <p className="pub-detail-summary">{product.summary}</p>
            </Section>

            {productPromotions && productPromotions.length > 0 ? (
              <Section title="Ưu đãi đang có" ariaLabel="Ưu đãi đang có">
                <ul className="pub-detail-promotions">
                  {productPromotions.map((promo) => {
                    const matchedPlan = promo.planId
                      ? product.plans.find((plan) => plan.id === promo.planId)
                      : undefined;
                    const discountText =
                      promo.discountType === 'PERCENT'
                        ? `Giảm ${promo.discountValue}%${promo.maxDiscountVnd ? ` (tối đa ${formatVnd(promo.maxDiscountVnd)})` : ''}`
                        : `Giảm ${formatVnd(promo.discountValue)}`;
                    const conditions: string[] = [];
                    if (promo.minOrderVnd > 0) {
                      conditions.push(`Đơn tối thiểu ${formatVnd(promo.minOrderVnd)}`);
                    }
                    if (promo.endsAt) {
                      conditions.push(`Hạn dùng: ${formatDateVi(promo.endsAt)}`);
                    }
                    conditions.push(
                      matchedPlan
                        ? `Áp dụng cho gói: ${matchedPlan.label}`
                        : promo.planId
                          ? 'Áp dụng cho gói chỉ định'
                          : 'Áp dụng cho mọi gói của sản phẩm',
                    );
                    if (promo.appliesTo === 'NEW_PURCHASE') {
                      conditions.push('Chỉ áp dụng cho đơn mua mới');
                    } else if (promo.appliesTo === 'RENEWAL') {
                      conditions.push('Chỉ áp dụng cho đơn gia hạn');
                    }

                    return (
                      <li key={promo.code} className="pub-detail-promotion-card">
                        <div className="pub-detail-promotion-head">
                          <div className="pub-detail-promotion-code">
                            <TagOutlined aria-hidden="true" />
                            <CodeValue
                              value={promo.code}
                              truncate={false}
                              copyLabel="Sao chép mã khuyến mãi"
                            />
                          </div>
                          <StatusChip tone="success">{discountText}</StatusChip>
                        </div>
                        <strong className="pub-detail-promotion-name">{promo.name}</strong>
                        {promo.description ? (
                          <p className="pub-detail-promotion-desc">{promo.description}</p>
                        ) : null}
                        <ul className="pub-detail-promotion-conditions">
                          {conditions.map((condition) => (
                            <li key={condition}>{condition}</li>
                          ))}
                        </ul>
                      </li>
                    );
                  })}
                </ul>
              </Section>
            ) : null}

            {entitlementItems !== null ? (
              <Section title="Quyền lợi đi kèm">
                {entitlementItems.length > 0 ? (
                  <ul className="pub-detail-entitlements">
                    {entitlementItems.map((item) => (
                      <li key={item}>
                        <CheckCircleOutlined aria-hidden="true" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="pub-detail-entitlements-empty">Không có quyền lợi bổ sung</p>
                )}
              </Section>
            ) : null}
          </div>
        </div>
      </main>
      {!authenticated ? <PublicFooter /> : null}
      {auth?.user || !authenticated ? (
        <PurchaseFlowModal
          initialPlanId={selectedPlan.id}
          onClose={() => setPurchaseOpen(false)}
          open={purchaseOpen}
          product={product}
        />
      ) : null}
    </div>
  );
}

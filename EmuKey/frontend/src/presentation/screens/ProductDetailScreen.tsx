import { PageLoading } from '../components/WorkspacePrimitives';
import { Button, Result, Select } from 'antd';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useOptionalAuth } from '../../application/auth/authContext';
import { PurchaseFlowModal } from '../components/PurchaseFlowModal';

import {
  formatVnd,
  useProduct,
} from '../../application/catalog/catalogQueries';
import { ProductArtwork } from '../components/ProductArtwork';
import { SiteHeader } from '../components/SiteHeader';

export function ProductDetailScreen({ authenticated = false }: { readonly authenticated?: boolean }) {
  const { slug = '', productId } = useParams();
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const { data: product, isLoading, isError } = useProduct(slug, productId);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [purchaseOpen, setPurchaseOpen] = useState(false);

  const defaultPlan = product?.plans[0];
  const selectedPlan =
    product?.plans.find((plan) => plan.id === selectedPlanId) ?? defaultPlan;

  if (isLoading) return <div className="page-shell">{!authenticated ? <SiteHeader /> : null}<main id="main-content" tabIndex={-1}><PageLoading /></main></div>;
  if (isError) {
    return (
      <Result
        extra={<Button href="/products">Về danh mục</Button>}
        status="error"
        title="Không thể tải sản phẩm"
        subTitle="Danh mục public đang tạm thời không khả dụng."
      />
    );
  }
  if (!product) {
    return (
      <Result
        extra={<Button href="/products">Về danh mục</Button>}
        status="404"
        title="Sản phẩm chưa được công bố"
        subTitle="Sản phẩm có thể đang ở trạng thái nháp, đã lưu trữ hoặc chưa có gói public hợp lệ."
      />
    );
  }
  if (!selectedPlan) {
    return (
      <Result
        extra={<Button href="/products">Về danh mục</Button>}
        status="info"
        title="Sản phẩm chưa có gói được công bố"
      />
    );
  }

  return (
    <div className="page-shell">
        {!authenticated ? <SiteHeader /> : null}
      <main className="detail-content" id="main-content" tabIndex={-1}>
        <nav aria-label="Breadcrumb" className="breadcrumb">
          <Link to={authenticated ? '/buyer/products' : '/products'}>Sản phẩm</Link>
          <span>/</span>
          <span>{product.name}</span>
        </nav>

        <div className="detail-zone-grid">
          <section className="detail-media-column">
            <div className="detail-artwork-frame">
              <ProductArtwork imageUrl={product.imageUrl} large productName={product.name} tone={product.tone} />
            </div>
            <div className="detail-overview-card">
              <h2>Giới thiệu phần mềm</h2>
              <p>{product.summary}</p>
            </div>
          </section>

          <aside className="detail-purchase-column">
            <article className="pricing-card">
              <div className="pricing-card-header">
                <span className="pricing-card-kicker">{product.plans.length} gói bản quyền</span>
                <h1>{product.name}</h1>
                <div className="pricing-card-price">{formatVnd(selectedPlan.priceVnd)}</div>
              </div>

              <label className="pricing-select-label">
                <span>Chọn gói</span>
                <Select
                  aria-label="Gói"
                  size="large"
                  options={product.plans.map((plan) => ({
                    value: plan.id,
                    label: `${plan.label} · ${formatVnd(plan.priceVnd)}`,
                  }))}
                  value={selectedPlan.id}
                  onChange={setSelectedPlanId}
                />
              </label>

              <dl className="plan-facts-grid">
                <div>
                  <dt>Gói đang chọn</dt>
                  <dd>{selectedPlan.label}</dd>
                </div>
                <div>
                  <dt>Thiết bị tối đa</dt>
                  <dd>{selectedPlan.devices} thiết bị</dd>
                </div>
                <div>
                  <dt>Thời hạn</dt>
                  <dd>{selectedPlan.durationMonths ? `${selectedPlan.durationMonths} tháng` : 'Chưa có thông tin'}</dd>
                </div>
              </dl>

              {selectedPlan.entitlements ? (
                <div className="plan-entitlements">
                  <span className="plan-entitlements-label">Quyền lợi đi kèm</span>
                  <p>
                    {Object.entries(selectedPlan.entitlements)
                      .filter(([, value]) => Boolean(value))
                      .map(([key, value]) => `${key === 'desktop' ? 'Ứng dụng máy tính' : key}${value === true ? '' : `: ${String(value)}`}`)
                      .join(', ') || 'Không có quyền lợi bổ sung'}
                  </p>
                </div>
              ) : null}

              <p className="pricing-card-note">
                Kiểm tra giá, thời hạn và số thiết bị trước khi mua. Bạn sẽ được đọc điều khoản của đơn hàng trước khi thanh toán.
              </p>

              <div className="plan-actions">
                <Button
                  size="large"
                  onClick={() => void navigate(
                    `/compare?ids=${encodeURIComponent(product.plans.slice(0, 4).map((plan) => plan.id).join(','))}`,
                  )}
                >
                  So sánh gói
                </Button>
                <Button
                  size="large"
                  type="primary"
                  onClick={() => {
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
              </div>
            </article>
          </aside>
        </div>
      </main>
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

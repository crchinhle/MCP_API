import { paginationTextControls } from '../theme';
import { PageLoading } from '../components/WorkspacePrimitives';
import { CloseOutlined, DownOutlined, FilterOutlined, SwapOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Empty, Pagination, Radio, Select, Space } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PurchaseFlowModal } from '../components/PurchaseFlowModal';
import type { Product } from '../../domain/product';
import { rankCatalogProducts } from '../../domain/catalog-search';

import { useProducts, useSemanticCatalogSearch } from '../../application/catalog/catalogQueries';
import { CatalogSearchBox } from '../components/CatalogSearchBox';
import { ProductCard } from '../components/ProductCard';
import { SiteHeader } from '../components/SiteHeader';

const sortOptions = [
  { value: 'popular', label: 'Mặc định' },
  { value: 'price-asc', label: 'Giá tăng dần' },
  { value: 'price-desc', label: 'Giá giảm dần' },
  { value: 'name-asc', label: 'Tên A–Z' },
] as const;

const priceBrackets = [
  { value: 'all', label: 'Tất cả mức giá' },
  { value: 'under-500k', label: 'Dưới 500.000 ₫' },
  { value: '500k-1500k', label: '500.000 – 1.500.000 ₫' },
  { value: 'over-1500k', label: 'Trên 1.500.000 ₫' },
] as const;

type PriceBracket = (typeof priceBrackets)[number]['value'];

function minPlanPrice(product: Product): number {
  return product.plans.length ? Math.min(...product.plans.map((plan) => plan.priceVnd)) : Number.MAX_SAFE_INTEGER;
}

export function CatalogScreen({ authenticated = false }: { readonly authenticated?: boolean }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const searchState = useLocation().state as { catalogTyping?: boolean } | null;
  const search = params.get('q') ?? '';
  const [page, setPage] = useState(1);
  const [sort, setSort] =
    useState<(typeof sortOptions)[number]['value']>('popular');
  const [priceBracket, setPriceBracket] = useState<PriceBracket>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [purchase, setPurchase] = useState<Product | null>(null);
  const { data: products = [], isLoading, isError, refetch } = useProducts();
  const textMatches = useMemo(() => rankCatalogProducts(products, search), [products, search]);
  const canUseSemantic = !isLoading && !isError && products.length > 0 &&
    textMatches.length === 0 && !searchState?.catalogTyping;
  const semantic = useSemanticCatalogSearch(search.trim(), canUseSemantic);
  const searchPending = canUseSemantic && semantic.isLoading;
  const searchFailed = canUseSemantic && semantic.isError;
  const productPath = authenticated ? '/buyer/products/id/' : '/products/id/';
  useEffect(() => setPage(1), [search, sort, priceBracket]);

  const hasActiveFilters = Boolean(search.trim()) || priceBracket !== 'all';

  const clearFilters = () => {
    setPriceBracket('all');
    setPage(1);
    const next = new URLSearchParams(params);
    next.delete('q');
    setParams(next, { replace: true });
  };

  const visibleProducts = useMemo(() => {
    const byId = new Map(products.map((product) => [product.id, product]));
    const candidates = canUseSemantic && semantic.data
      ? semantic.data.productIds.flatMap((id) => {
        const product = byId.get(id);
        return product ? [product] : [];
      })
      : textMatches;
    const filtered = candidates.filter((product) => {
      if (priceBracket === 'all') return true;
      const minPrice = minPlanPrice(product);
      if (priceBracket === 'under-500k') return minPrice < 500_000;
      if (priceBracket === '500k-1500k') return minPrice >= 500_000 && minPrice <= 1_500_000;
      return minPrice > 1_500_000 && minPrice < Number.MAX_SAFE_INTEGER;
    });

    if (sort === 'price-asc') {
      return [...filtered].sort((left, right) => minPlanPrice(left) - minPlanPrice(right));
    }
    if (sort === 'price-desc') {
      return [...filtered].sort((left, right) => minPlanPrice(right) - minPlanPrice(left));
    }
    if (sort === 'name-asc') {
      return [...filtered].sort((left, right) => left.name.localeCompare(right.name, 'vi'));
    }
    return filtered;
  }, [products, textMatches, canUseSemantic, semantic.data, sort, priceBracket]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(visibleProducts.length / 12)));

  const filterPanel = (
    <div className="catalog-filter-panel">
      <div className="catalog-filter-group">
        <span className="catalog-filter-label">Tìm kiếm</span>
        <CatalogSearchBox
          label="Tìm sản phẩm"
          placeholder="Tên hoặc nhu cầu"
          products={products}
          value={search}
          onChange={(value) => {
            const next = new URLSearchParams(params);
            if (value) next.set('q', value);
            else next.delete('q');
            setPage(1);
            setParams(next, { replace: true, state: { catalogTyping: true } });
          }}
          onSubmit={() => {
            const next = new URLSearchParams(params);
            if (search.trim()) next.set('q', search.trim());
            else next.delete('q');
            setFiltersOpen(false);
            setParams(next, { replace: true });
          }}
          onSelect={(id) => void navigate(productPath + encodeURIComponent(id))}
        />
      </div>

      <div className="catalog-filter-group">
        <span className="catalog-filter-label">Khoảng giá từ</span>
        <Radio.Group
          className="catalog-price-radios"
          value={priceBracket}
          onChange={(event) => setPriceBracket(event.target.value as PriceBracket)}
        >
          <Space direction="vertical" size={8}>
            {priceBrackets.map((item) => (
              <Radio key={item.value} value={item.value}>
                {item.label}
              </Radio>
            ))}
          </Space>
        </Radio.Group>
      </div>

      {hasActiveFilters ? (
        <Button block icon={<CloseOutlined />} onClick={clearFilters}>
          Xóa bộ lọc
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="page-shell">
      {!authenticated ? <SiteHeader /> : null}
      <main className="catalog-content" id="main-content" tabIndex={-1}>
        <section className="catalog-hero">
          <div>
            <h1>Danh mục phần mềm</h1>
            <p>Khám phá phần mềm và chọn gói bản quyền phù hợp với nhu cầu của bạn.</p>
          </div>
          <Link className="secondary-link catalog-compare-action" to="/compare">
            <SwapOutlined aria-hidden="true" />
            So sánh các gói
          </Link>
        </section>

        <div className="catalog-layout">
          <aside aria-label="Bộ lọc sản phẩm" className="catalog-sidebar">
            {filterPanel}
          </aside>

          <div className="catalog-main">
            <div className="catalog-topbar">
              <div className="catalog-topbar-left">
                <Button
                  className="catalog-filter-toggle"
                  icon={<FilterOutlined />}
                  onClick={() => setFiltersOpen(true)}
                >
                  Bộ lọc{hasActiveFilters ? ' (đang lọc)' : ''}
                </Button>
                {!isLoading && !isError && !searchPending && !searchFailed ? (
                  <p aria-live="polite" className="catalog-results-count">{visibleProducts.length} sản phẩm</p>
                ) : null}
              </div>

              <label className="catalog-sort-control">
                <span>Sắp xếp</span>
                <Select
                  aria-label="Sắp xếp"
                  options={[...sortOptions]}
                  size="large"
                  suffixIcon={<DownOutlined aria-hidden="true" />}
                  value={sort}
                  virtual={false}
                  onChange={(value) => { setSort(value); setPage(1); }}
                />
              </label>
            </div>

            <section
              aria-label="Danh sách sản phẩm"
              className="product-grid"
              id="product-grid"
            >
              {isLoading || searchPending ? <div className="catalog-state" key="loading"><PageLoading /></div> : null}
              {isError ? <Alert key="error" className="catalog-state" title="Không thể tải danh mục sản phẩm" type="error" showIcon action={<Button onClick={() => void refetch()}>Thử lại</Button>} /> : null}
              {searchFailed ? <Alert key="search-error" className="catalog-state" title="Chưa thể tìm theo nhu cầu" type="warning" showIcon action={<Button onClick={() => void semantic.refetch()}>Thử lại</Button>} /> : null}
              {!isLoading && !isError && products.length === 0 ? (
                <Empty key="empty-all" className="catalog-state" description="Chưa có sản phẩm và gói giá được công bố." />
              ) : null}
              {!isLoading && !isError && visibleProducts.slice((currentPage - 1) * 12, currentPage * 12).map((product) => (
                <ProductCard
                  key={product.id}
                  onPurchase={authenticated ? () => setPurchase(product) : undefined}
                  product={product}
                  to={productPath + product.id}
                />
              ))}
              {!isLoading && !isError && !searchPending && !searchFailed && products.length > 0 && visibleProducts.length === 0 ? (
                <Empty key="empty-filtered" className="catalog-state" description="Không tìm thấy sản phẩm phù hợp">
                  {hasActiveFilters ? <Button onClick={clearFilters}>Xóa bộ lọc</Button> : null}
                </Empty>
              ) : null}
            </section>
            {!isLoading && !isError ? <Pagination className="catalog-pagination" {...paginationTextControls} current={currentPage} pageSize={12} total={visibleProducts.length} onChange={setPage} hideOnSinglePage showSizeChanger={false} /> : null}
          </div>
        </div>

        <Drawer
          open={filtersOpen}
          placement="left"
          title="Bộ lọc sản phẩm"
          width={320}
          onClose={() => setFiltersOpen(false)}
        >
          {filterPanel}
        </Drawer>
      </main>
      {purchase ? (
        <PurchaseFlowModal
          onClose={() => setPurchase(null)}
          open
          product={purchase}
        />
      ) : null}
    </div>
  );
}

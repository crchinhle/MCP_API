import { PageLoading } from '../components/WorkspacePrimitives';
import { Alert, Button, Empty } from 'antd';
import {
  ArrowRightOutlined,
  BlockOutlined,
  CheckCircleOutlined,
  KeyOutlined,
  ShoppingCartOutlined,
} from '@ant-design/icons';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { formatVnd, useProducts } from '../../application/catalog/catalogQueries';
import { ProductArtwork } from '../components/ProductArtwork';
import { ProductCard } from '../components/ProductCard';
import { SiteHeader } from '../components/SiteHeader';
import type { Product } from '../../domain/product';

const publicHomeStyles = `
  .public-home-screen {
    min-height: 100vh;
    background: var(--canvas);
    font-family: 'IBM Plex Sans Variable', 'IBM Plex Sans', 'Segoe UI', sans-serif;
  }

  .public-home-screen h1,
  .public-home-screen h2,
  .public-home-screen h3,
  .public-home-screen button {
    font-family: inherit;
  }

  .public-home-content {
    width: min(100% - 48px, 1280px);
    margin: 0 auto;
    padding-block: 24px 64px;
  }

  .public-home-hero {
    padding: 28px 36px;
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(300px, 0.7fr);
    align-items: center;
    gap: 32px;
    overflow: hidden;
    border-radius: 20px;
    color: var(--on-primary);
    background: #122952;
  }

  .public-home-hero-copy {
    padding-block: 4px;
  }

  .public-home-hero-showcase {
    background: var(--surface);
    color: var(--text);
    border-radius: 16px;
    padding: 16px;
    display: grid;
    gap: 12px;
  }

  .public-home-hero-showcase .product-artwork {
    width: 100%;
    height: auto;
    aspect-ratio: 16 / 9;
    border-radius: 10px;
    object-fit: cover;
  }

  .public-home-hero-showcase-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .public-home-hero-showcase h2 {
    margin: 0;
    font-size: 18px;
    line-height: 1.3;
    color: var(--text);
  }

  .public-home-hero-showcase-footer {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0 12px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }

  .public-home-hero-showcase-footer strong {
    color: var(--primary);
    font-size: 15px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .public-home-hero-showcase-footer .product-card-link {
    white-space: nowrap;
  }

  .public-home-hero h1 {
    max-width: 16ch;
    margin: 0 0 12px;
    font-size: clamp(1.85rem, 3.6vw, 3rem);
    line-height: 1.08;
    letter-spacing: -0.03em;
  }

  .public-home-hero p {
    max-width: 46ch;
    margin: 0;
    color: #e0eaff;
    font-size: clamp(0.95rem, 1.25vw, 1.08rem);
    line-height: 1.5;
  }

  .public-home-hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 18px;
  }

  .public-home-hero-actions .ant-btn:first-child {
    color: var(--primary-dark);
    background: var(--surface);
  }

  .public-home-hero-actions .ant-btn:first-child:hover {
    color: var(--primary-dark);
    background: var(--info-surface);
  }

  .public-home-hero-actions .ant-btn-background-ghost {
    color: var(--on-primary);
    border-color: #becff1;
  }

  .public-home-hero-actions .ant-btn-background-ghost:is(:hover, :focus-visible) {
    color: var(--on-primary);
    border-color: var(--on-primary);
    background: rgb(255 255 255 / 12%);
  }

  .public-home-hero-flow {
    margin-bottom: 24px;
    padding: 20px 24px;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
  }

  .public-home-hero-flow ol {
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 20px;
    list-style: none;
  }

  .public-home-hero-flow li {
    display: grid;
    grid-template-columns: 42px minmax(0, 1fr);
    align-items: start;
    gap: 12px;
  }

  .public-home-flow-icon {
    width: 42px;
    height: 42px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 9px;
    color: var(--primary);
    background: var(--info-surface);
    font-size: 16px;
  }

  .public-home-hero-flow strong {
    display: block;
    margin-bottom: 3px;
    font-size: 14px;
  }

  .public-home-hero-flow p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 13px;
    line-height: 1.45;
  }

  .public-home-introduction {
    padding: clamp(40px, 5vw, 64px);
    display: grid;
    grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
    align-items: start;
    gap: clamp(40px, 6vw, 88px);
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--info-surface);
  }

  .public-home-introduction-heading {
    align-self: center;
  }

  .public-home-introduction h2 {
    max-width: 560px;
    margin: 0;
    font-size: clamp(2.2rem, 3.6vw, 3.5rem);
    font-weight: 650;
    line-height: 1.08;
    letter-spacing: -0.03em;
  }

  .public-home-introduction-summary {
    max-width: 520px;
    margin: 22px 0 0;
    color: var(--text-secondary);
    font-size: 20px;
    line-height: 1.6;
  }

  .public-home-introduction-copy > p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 16px;
    line-height: 1.7;
  }

  .public-home-introduction-copy > p + p {
    margin-top: 14px;
  }

  .public-home-introduction-copy > .public-home-introduction-lead {
    color: var(--text);
    font-size: 19px;
    line-height: 1.6;
  }

  .public-home-introduction-points {
    margin: 28px 0 0;
    padding: 0;
    display: grid;
    list-style: none;
    border-top: 1px solid var(--border);
  }

  .public-home-introduction-points li {
    padding: 15px 0;
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    gap: 12px;
    border-bottom: 1px solid var(--border);
    line-height: 1.5;
  }

  .public-home-introduction-points .anticon {
    margin-top: 3px;
    color: var(--primary);
    font-size: 17px;
  }

  .public-home-introduction-points strong {
    display: block;
    margin-bottom: 2px;
    font-size: 15px;
  }

  .public-home-introduction-points span {
    color: var(--text-secondary);
    font-size: 14px;
  }

  .public-home-introduction-actions {
    margin-top: 28px;
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }

  .public-home-featured {
    margin-block: clamp(28px, 4vw, 52px);
  }

  .public-home-featured-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 20px;
    margin-bottom: 24px;
  }

  .public-home-featured-header h2 {
    margin: 0;
    font-size: clamp(1.75rem, 3vw, 2.75rem);
    letter-spacing: -.035em;
  }

  .public-home-carousel {
    position: relative;
  }

  .public-home-viewport {
    overflow: hidden;
  }

  .public-home-track {
    width: 100%;
    display: flex;
    transition: transform 350ms ease;
    will-change: transform;
  }

  .public-home-page {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 24px;
    flex: 0 0 100%;
    width: 100%;
    min-width: 100%;
    box-sizing: border-box;
  }

  .public-home-nav {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 20px;
    margin-top: 24px;
  }

  .public-home-arrow {
    min-width: 48px;
    padding-inline: 12px;
    height: 40px;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font-size: 14px;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease;
  }

  .public-home-arrow:hover:not(:disabled) {
    background: var(--subtle);
    border-color: var(--border-hover);
  }

  .public-home-arrow:disabled {
    color: var(--text-disabled);
    cursor: not-allowed;
    opacity: 0.6;
  }

  .public-home-dots {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 4px;
  }

  .public-home-dots button {
    width: 32px;
    height: 32px;
    padding: 0;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
  }

  .public-home-dots button::before {
    content: '';
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--border);
    transition: background 120ms ease, transform 120ms ease;
  }

  .public-home-dots button.active::before {
    background: var(--primary);
    transform: scale(1.15);
  }

  @media (max-width: 1100px) {
    .public-home-hero {
      grid-template-columns: minmax(0, 1fr) minmax(300px, 0.7fr);
      gap: 32px;
    }

    .public-home-page { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }

  @media (max-width: 960px) {
    .public-home-hero {
      padding: 32px;
      grid-template-columns: minmax(0, 1fr) minmax(180px, .62fr);
    }

    .public-home-introduction {
      grid-template-columns: 1fr;
      gap: 32px;
    }
  }

  @media (max-width: 760px) {
    .public-home-content { width: calc(100% - 32px); padding-top: 16px; }
    .public-home-hero {
      grid-template-columns: minmax(0, 1fr);
      padding: 28px 22px;
      border-radius: 18px;
    }

    .public-home-hero-copy { padding: 0; }
    .public-home-hero-actions { gap: 8px; }
    .public-home-hero-actions .ant-btn { padding-inline: 12px; font-size: 15px; }
    .public-home-hero-visual { display: none; }
    .public-home-hero-flow { padding: 16px; }
    .public-home-hero-flow ol { grid-template-columns: minmax(0, 1fr); gap: 12px; }

    .public-home-introduction {
      padding: 32px 20px;
    }

    .public-home-introduction h2 {
      font-size: clamp(1.75rem, 7vw, 2.1rem);
    }
    .public-home-introduction-copy > p + p { display: none; }
    .public-home-introduction-points { gap: 8px; }

    .public-home-featured-header {
      align-items: flex-start;
      flex-direction: column;
      gap: 8px;
    }

    .public-home-page {
      grid-template-columns: 1fr;
      gap: 16px;
    }

    .public-home-introduction-actions {
      width: 100%;
    }

    .public-home-introduction-actions .ant-btn {
      flex: 1 1 180px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .public-home-track { transition: none; }
    .public-home-dots button,
    .public-home-dots button::before { transition: none; }
  }
`;

function cardsPerPage(): number {
  if (typeof window === 'undefined') return 3;
  const w = window.innerWidth;
  if (w <= 760) return 1;
  if (w <= 1100) return 2;
  return 3;
}

function FeaturedCarousel({ products }: { readonly products: readonly Product[] }) {
  const [perPage, setPerPage] = useState(cardsPerPage);
  useEffect(() => {
    const onResize = () => setPerPage(cardsPerPage());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const pageCount = Math.max(1, Math.ceil(products.length / perPage));
  const hasMorePages = pageCount > 1;

  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount - 1));
  }, [pageCount]);

  const goPrev = useCallback(() => setPage((current) => Math.max(0, current - 1)), []);
  const goNext = useCallback(() => setPage((current) => (current + 1) % pageCount), [pageCount]);
  const goFirst = useCallback(() => setPage(0), []);
  const goLast = useCallback(() => setPage(pageCount - 1), [pageCount]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (event.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); goPrev(); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); goNext(); }
    else if (event.key === 'Home') { event.preventDefault(); goFirst(); }
    else if (event.key === 'End') { event.preventDefault(); goLast(); }
  };

  const pages: Product[][] = [];
  for (let i = 0; i < products.length; i += perPage) {
    pages.push(products.slice(i, i + perPage));
  }

  return (
    <div
      aria-label="Sản phẩm nổi bật"
      className="public-home-carousel"
      onKeyDown={handleKeyDown}
      role="region"
    >
      <div className="public-home-viewport">
        <div
          className="public-home-track"
          style={{ transform: `translateX(-${page * 100}%)` }}
        >
          {pages.map((pageProducts, pageIndex) => (
            <div aria-hidden={pageIndex !== page} className="public-home-page" inert={pageIndex !== page} key={`page-${pageIndex}`}>
              {pageProducts.map((product) => (
                <ProductCard featured key={product.slug} product={product} to={`/products/${product.slug}`} />
              ))}
            </div>
          ))}
        </div>
      </div>

      {hasMorePages ? (
        <div className="public-home-nav">
          <button aria-label="Trước" className="public-home-arrow" disabled={page === 0} onClick={goPrev} type="button">Trước</button>
          <div aria-label="Chọn trang sản phẩm" className="public-home-dots" role="tablist">
            {pages.map((_, pageIndex) => (
              <button
                aria-label={`Trang ${pageIndex + 1}`}
                aria-selected={pageIndex === page}
                className={pageIndex === page ? 'active' : undefined}
                key={`dot-${pageIndex}`}
                onClick={() => setPage(pageIndex)}
                role="tab"
                type="button"
              />
            ))}
          </div>
          <button aria-label="Sau" className="public-home-arrow" onClick={goNext} type="button">Sau</button>
        </div>
      ) : null}
    </div>
  );
}

export function PublicHomeScreen() {
  const { data: products = [], isLoading, isError, refetch } = useProducts();
  // The public catalog is the authority; this is an A–Z preview, not popularity data.
  const featured = [...products].sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.slug.localeCompare(b.slug)).slice(0, 6);
  const spotlight = featured[0];
  const spotlightMinPrice = spotlight?.plans.length
    ? Math.min(...spotlight.plans.map((plan) => plan.priceVnd))
    : null;

  return (
    <div className="page-shell public-home-screen">
      <style>{publicHomeStyles}</style>
      <SiteHeader />
      <main className="public-home-content" id="main-content" tabIndex={-1}>
        <section aria-labelledby="public-home-title" className="public-home-hero">
          <div className="public-home-hero-copy">
            <h1 id="public-home-title">Phần mềm bản quyền cho công việc của bạn</h1>
            <p>Chọn gói, quản lý bản quyền đã mua và xác minh trạng thái trên Blockchain.</p>
            <div className="public-home-hero-actions">
              <Button href="/products" size="large" type="primary">
                Xem sản phẩm
              </Button>
              <Button ghost href="/verify" size="large" type="primary">Xác minh bản quyền</Button>
            </div>
          </div>

          {spotlight ? (
            <article className="public-home-hero-showcase">
              <ProductArtwork imageUrl={spotlight.imageUrl} productName={spotlight.name} tone={spotlight.tone} />
              <div className="public-home-hero-showcase-meta">
                <span>Sản phẩm nổi bật</span>
                <span>{spotlight.plans.length} gói</span>
              </div>
              <h2>{spotlight.name}</h2>
              <div className="public-home-hero-showcase-footer">
                <strong>{spotlightMinPrice !== null ? `Từ ${formatVnd(spotlightMinPrice)}` : 'Chưa có gói'}</strong>
                <Link className="product-card-link" to={`/products/id/${spotlight.id}`}>
                  Xem chi tiết <ArrowRightOutlined aria-hidden="true" />
                </Link>
              </div>
            </article>
          ) : (
            <div className="public-home-hero-showcase">
              <div className="public-home-hero-showcase-meta">
                <span>Danh mục phần mềm</span>
              </div>
              <h2>Khám phá các gói bản quyền</h2>
              <div className="public-home-hero-showcase-footer">
                <Link className="product-card-link" to="/catalog">
                  Mở danh mục <ArrowRightOutlined aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}
        </section>

        {isLoading ? <div className="public-home-featured"><PageLoading /></div> : (
          <section aria-labelledby="public-home-featured-title" className="public-home-featured">
            <div className="public-home-featured-header">
              <h2 id="public-home-featured-title">Sản phẩm đang phát hành</h2>
              <Button href="/products" icon={<ArrowRightOutlined />} iconPlacement="end">Xem danh mục</Button>
            </div>
            {isError ? (
              <Alert
                action={<Button onClick={() => void refetch()}>Thử lại</Button>}
                message="Không thể tải danh mục sản phẩm"
                showIcon
                type="error"
              />
            ) : featured.length === 0 ? (
              <Empty description="Chưa có sản phẩm." />
            ) : (
              <FeaturedCarousel products={featured} />
            )}
          </section>
        )}

        <aside aria-label="Quy trình cấp phép" className="public-home-hero-flow">
          <ol>
            <li>
              <span className="public-home-flow-icon"><ShoppingCartOutlined aria-hidden="true" /></span>
              <div>
                <strong>Chọn sản phẩm</strong>
                <p>So sánh gói và số lượng thiết bị phù hợp.</p>
              </div>
            </li>
            <li>
              <span className="public-home-flow-icon"><KeyOutlined aria-hidden="true" /></span>
              <div>
                <strong>Hoàn tất đơn hàng</strong>
                <p>Thanh toán theo hướng dẫn và nhận license trong tài khoản.</p>
              </div>
            </li>
            <li>
              <span className="public-home-flow-icon"><BlockOutlined aria-hidden="true" /></span>
              <div>
                <strong>Xác minh on-chain</strong>
                <p>Tra cứu trạng thái công khai mà không lộ dữ liệu người mua.</p>
              </div>
            </li>
          </ol>
        </aside>

        <section aria-labelledby="public-home-introduction-title" className="public-home-introduction">
          <div className="public-home-introduction-heading">
            <h2 id="public-home-introduction-title">Chọn bản quyền phù hợp cho bạn</h2>
            <p className="public-home-introduction-summary">
              Khám phá, sở hữu và quản lý phần mềm theo một quy trình rõ ràng từ lúc chọn gói đến khi xác minh.
            </p>
          </div>

          <div className="public-home-introduction-copy">
            <p className="public-home-introduction-lead">
              EmuKey là nền tảng kết nối người mua với các nhà cung cấp phần mềm, giúp quá trình chọn gói,
              thanh toán, nhận license và xác minh quyền sử dụng diễn ra liền mạch.
            </p>
            <p>
              Thay vì quản lý đơn hàng, mã bản quyền và tình trạng bản quyền ở nhiều nơi, bạn có thể theo dõi
              toàn bộ vòng đời license trong một tài khoản và chủ động kiểm tra trạng thái công khai khi cần.
            </p>
            <ul className="public-home-introduction-points">
              <li>
                <CheckCircleOutlined aria-hidden="true" />
                <div><strong>Chọn đúng gói</strong><span>So sánh mức giá, thời hạn và số lượng thiết bị trước khi mua.</span></div>
              </li>
              <li>
                <CheckCircleOutlined aria-hidden="true" />
                <div><strong>Theo dõi xuyên suốt</strong><span>Quản lý đơn hàng, bản quyền và trạng thái bàn giao từ một khu vực tài khoản thống nhất.</span></div>
              </li>
              <li>
                <CheckCircleOutlined aria-hidden="true" />
                <div><strong>Chủ động xác minh</strong><span>Kiểm tra trạng thái và finality on-chain mà không công khai dữ liệu người mua.</span></div>
              </li>
            </ul>
            <div className="public-home-introduction-actions">
              <Button href="/products" type="primary">Khám phá sản phẩm</Button>
              <Button href="/help">Tìm hiểu quy trình</Button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

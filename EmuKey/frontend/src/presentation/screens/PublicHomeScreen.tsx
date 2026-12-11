/**
 * Trang chủ công khai của EmuKey (tầng presentation).
 * Giới thiệu sản phẩm nổi bật, danh sách phát hành, quy trình cấp phép và lợi ích nền tảng.
 */
import {
  ArrowRightOutlined,
  BlockOutlined,
  CheckCircleFilled,
  CheckCircleOutlined,
  KeyOutlined,
  SafetyCertificateOutlined,
  ShoppingCartOutlined,
} from '@ant-design/icons';
import { Button } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { useProducts } from '../../application/catalog/catalogQueries';
import type { Product } from '../../domain/product';
import { ProductCard } from '../components/ProductCard';
import { PublicFooter, useInAppLinkClick } from '../components/PublicFooter';
import { SiteHeader } from '../components/SiteHeader';
import {
  EmptyState,
  ErrorState,
  KeyValueList,
  LoadingState,
  MoneyValue,
  StatusChip,
} from '../components/WorkspacePrimitives';

// Xác định số thẻ sản phẩm hiển thị trên mỗi trang carousel theo chiều rộng viewport.
function cardsPerPage(): number {
  if (typeof window === 'undefined') return 3;
  const w = window.innerWidth;
  if (w <= 760) return 1;
  if (w <= 1100) return 2;
  return 3;
}

/**
 * Carousel sản phẩm nổi bật hỗ trợ điều hướng bằng bàn phím (ArrowLeft/Right, Home, End)
 * và tự điều chỉnh số thẻ mỗi trang khi thay đổi kích thước cửa sổ.
 */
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
            <div
              aria-hidden={pageIndex !== page}
              className="public-home-page"
              inert={pageIndex !== page}
              key={`page-${pageIndex}`}
            >
              {pageProducts.map((product) => (
                <ProductCard
                  featured
                  key={product.slug}
                  product={product}
                  to={`/products/${product.slug}`}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      {hasMorePages ? (
        <div className="public-home-nav">
          <button
            aria-label="Trước"
            className="public-home-arrow"
            disabled={page === 0}
            onClick={goPrev}
            type="button"
          >
            Trước
          </button>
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
          <button
            aria-label="Sau"
            className="public-home-arrow"
            onClick={goNext}
            type="button"
          >
            Sau
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Màn hình trang chủ công khai.
 * Hiển thị khu vực hero, thẻ sản phẩm tiêu điểm, carousel sản phẩm đang phát hành và quy trình cấp phép 3 bước.
 */
export function PublicHomeScreen() {
  const { data: products = [], isLoading, isError, refetch } = useProducts();
  const inAppLink = useInAppLinkClick();
  // The public catalog is the authority; this is an A–Z preview, not popularity data.
  const featured = [...products]
    .sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.slug.localeCompare(b.slug))
    .slice(0, 6);
  const spotlight = featured[0];
  const spotlightPlan = spotlight?.plans.length
    ? [...spotlight.plans].sort((a, b) => a.priceVnd - b.priceVnd)[0]
    : null;
  const spotlightMinPrice = spotlightPlan ? spotlightPlan.priceVnd : null;

  return (
    <div className="page-shell public-home-screen">
      <SiteHeader />
      <main className="public-home-content page-enter" id="main-content" tabIndex={-1}>
        <section aria-labelledby="public-home-title" className="pub-home-hero">
          <div className="pub-home-hero-copy">
            <h1 className="heading-display" id="public-home-title">
              Phần mềm bản quyền cho công việc của bạn
            </h1>
            <p className="pub-home-hero-lead">
              Chọn gói, quản lý bản quyền đã mua và xác minh trạng thái trên Blockchain.
            </p>
            <div className="pub-home-hero-actions">
              <Button href="/products" onClick={inAppLink('/products')} size="large" type="primary">
                Xem sản phẩm
              </Button>
              <Button href="/verify" onClick={inAppLink('/verify')} size="large">
                Xác minh bản quyền
              </Button>
            </div>
          </div>

          {spotlight ? (
            <article className="pub-home-verify-card">
              <div className="pub-home-verify-banner">
                <span aria-hidden="true" className="pub-home-verify-icon">
                  <CheckCircleFilled />
                </span>
                <div className="pub-home-verify-banner-copy">
                  <span className="pub-home-verify-kicker">Sản phẩm nổi bật</span>
                  <h2 className="heading-display">{spotlight.name}</h2>
                </div>
                <StatusChip tone="success">{spotlight.plans.length} gói</StatusChip>
              </div>

              <div className="pub-home-verify-body">
                <KeyValueList
                  compact
                  items={[
                    {
                      key: 'plan',
                      label: 'Gói tiêu biểu',
                      value: spotlightPlan ? spotlightPlan.label : 'Chưa có gói',
                    },
                    ...(spotlightPlan
                      ? [
                          {
                            key: 'devices',
                            label: 'Thiết bị tối đa',
                            value: `${spotlightPlan.devices} thiết bị`,
                          },
                          ...(spotlightPlan.durationMonths
                            ? [
                                {
                                  key: 'duration',
                                  label: 'Thời hạn',
                                  value: `${spotlightPlan.durationMonths} tháng`,
                                },
                              ]
                            : []),
                        ]
                      : []),
                    {
                      key: 'price',
                      label: 'Mức giá',
                      value:
                        spotlightMinPrice !== null ? (
                          <MoneyValue amount={spotlightMinPrice} prefix="Từ " strong />
                        ) : (
                          'Chưa có gói'
                        ),
                    },
                  ]}
                />
              </div>

              <div className="pub-home-verify-footer">
                <span className="pub-home-verify-proof">
                  <SafetyCertificateOutlined aria-hidden="true" />
                  Xác minh on-chain công khai
                </span>
                <Link className="product-card-link" to={`/products/id/${spotlight.id}`}>
                  Xem chi tiết <ArrowRightOutlined aria-hidden="true" />
                </Link>
              </div>
            </article>
          ) : (
            <article className="pub-home-verify-card">
              <div className="pub-home-verify-banner">
                <span aria-hidden="true" className="pub-home-verify-icon">
                  <SafetyCertificateOutlined />
                </span>
                <div className="pub-home-verify-banner-copy">
                  <span className="pub-home-verify-kicker">Danh mục phần mềm</span>
                  <h2 className="heading-display">Khám phá các gói bản quyền</h2>
                </div>
              </div>
              <div className="pub-home-verify-footer">
                <span className="pub-home-verify-proof">
                  <SafetyCertificateOutlined aria-hidden="true" />
                  Xác minh on-chain công khai
                </span>
                <Link className="product-card-link" to="/catalog">
                  Mở danh mục <ArrowRightOutlined aria-hidden="true" />
                </Link>
              </div>
            </article>
          )}
        </section>

        {isLoading ? (
          <section className="pub-home-section">
            <LoadingState label="Đang tải danh mục sản phẩm" rows={3} variant="cards" />
          </section>
        ) : (
          <section aria-labelledby="public-home-featured-title" className="pub-home-section">
            <div className="pub-home-section-header">
              <h2 className="heading-display" id="public-home-featured-title">
                Sản phẩm đang phát hành
              </h2>
              <Button href="/products" onClick={inAppLink('/products')} icon={<ArrowRightOutlined />} iconPlacement="end">
                Xem danh mục
              </Button>
            </div>
            {isError ? (
              <ErrorState
                message="Vui lòng thử lại sau ít phút."
                onRetry={() => void refetch()}
                title="Không thể tải danh mục sản phẩm"
              />
            ) : featured.length === 0 ? (
              <EmptyState
                action={<Button href="/catalog" onClick={inAppLink('/catalog')}>Mở danh mục</Button>}
                description="Các phần mềm bản quyền sẽ hiển thị tại đây ngay khi được phát hành."
                title="Chưa có sản phẩm."
              />
            ) : (
              <FeaturedCarousel products={featured} />
            )}
          </section>
        )}

        <aside aria-label="Quy trình cấp phép" className="pub-home-section public-home-hero-flow">
          <div className="pub-home-section-header">
            <h2 className="heading-display">Quy trình cấp phép</h2>
          </div>
          <ol className="pub-home-steps-grid">
            <li className="pub-home-step-card">
              <div className="pub-home-step-top">
                <span className="pub-home-step-icon">
                  <ShoppingCartOutlined aria-hidden="true" />
                </span>
                <span aria-hidden="true" className="pub-home-step-num">01</span>
              </div>
              <strong className="heading-display">Chọn sản phẩm</strong>
              <p>So sánh gói và số lượng thiết bị phù hợp.</p>
            </li>
            <li className="pub-home-step-card">
              <div className="pub-home-step-top">
                <span className="pub-home-step-icon">
                  <KeyOutlined aria-hidden="true" />
                </span>
                <span aria-hidden="true" className="pub-home-step-num">02</span>
              </div>
              <strong className="heading-display">Hoàn tất đơn hàng</strong>
              <p>Thanh toán theo hướng dẫn và nhận license trong tài khoản.</p>
            </li>
            <li className="pub-home-step-card">
              <div className="pub-home-step-top">
                <span className="pub-home-step-icon">
                  <BlockOutlined aria-hidden="true" />
                </span>
                <span aria-hidden="true" className="pub-home-step-num">03</span>
              </div>
              <strong className="heading-display">Xác minh on-chain</strong>
              <p>Tra cứu trạng thái công khai mà không lộ dữ liệu người mua.</p>
            </li>
          </ol>
        </aside>

        <section
          aria-labelledby="public-home-introduction-title"
          className="pub-home-section public-home-introduction"
        >
          <div className="pub-home-intro-grid">
            <div className="pub-home-intro-copy">
              <h2 className="heading-display" id="public-home-introduction-title">
                Chọn bản quyền phù hợp cho bạn
              </h2>
              <p className="pub-home-intro-summary">
                Khám phá, sở hữu và quản lý phần mềm theo một quy trình rõ ràng từ lúc chọn gói đến
                khi xác minh.
              </p>
              <p>
                EmuKey là nền tảng kết nối người mua với các nhà cung cấp phần mềm, giúp quá trình
                chọn gói, thanh toán, nhận license và xác minh quyền sử dụng diễn ra liền mạch.
              </p>
              <p>
                Thay vì quản lý đơn hàng, mã bản quyền và tình trạng bản quyền ở nhiều nơi, bạn có
                thể theo dõi toàn bộ vòng đời license trong một tài khoản và chủ động kiểm tra trạng
                thái công khai khi cần.
              </p>
              <div className="pub-home-intro-actions">
                <Button href="/products" onClick={inAppLink('/products')} size="large" type="primary">
                  Khám phá sản phẩm
                </Button>
                <Button href="/help" onClick={inAppLink('/help')} size="large">
                  Tìm hiểu quy trình
                </Button>
              </div>
            </div>

            <ul className="pub-home-intro-points">
              <li>
                <span aria-hidden="true" className="pub-home-point-icon">
                  <CheckCircleOutlined />
                </span>
                <div>
                  <strong className="heading-display">Chọn đúng gói</strong>
                  <span>So sánh mức giá, thời hạn và số lượng thiết bị trước khi mua.</span>
                </div>
              </li>
              <li>
                <span aria-hidden="true" className="pub-home-point-icon">
                  <CheckCircleOutlined />
                </span>
                <div>
                  <strong className="heading-display">Theo dõi xuyên suốt</strong>
                  <span>
                    Quản lý đơn hàng, bản quyền và trạng thái bàn giao từ một khu vực tài khoản
                    thống nhất.
                  </span>
                </div>
              </li>
              <li>
                <span aria-hidden="true" className="pub-home-point-icon">
                  <CheckCircleOutlined />
                </span>
                <div>
                  <strong className="heading-display">Chủ động xác minh</strong>
                  <span>
                    Kiểm tra trạng thái và finality on-chain mà không công khai dữ liệu người mua.
                  </span>
                </div>
              </li>
            </ul>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}

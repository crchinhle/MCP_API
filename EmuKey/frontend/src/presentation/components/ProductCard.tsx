import { ArrowRightOutlined } from '@ant-design/icons';
import { Button, Card } from 'antd';
import { Link } from 'react-router-dom';

import { formatVnd } from '../../application/catalog/catalogQueries';
import type { Product } from '../../domain/product';
import { ProductArtwork } from './ProductArtwork';

interface ProductCardProps {
  readonly product: Product;
  readonly to: string;
  readonly featured?: boolean;
  readonly onPurchase?: (() => void) | undefined;
}

export function ProductCard({ product, to, featured = false, onPurchase }: ProductCardProps) {
  const Heading = featured ? 'h3' : 'h2';
  const price = product.plans.length
    ? `Từ ${formatVnd(Math.min(...product.plans.map((plan) => plan.priceVnd)))}`
    : 'Chưa có gói';

  return (
    <Card className={`product-card${featured ? ' public-home-featured-card' : ''}`}>
      <Link className="product-card-media" to={to} tabIndex={-1}>
        <ProductArtwork
          imageUrl={product.imageUrl}
          productName={product.name}
          tone={product.tone}
          variant="auto"
        />
      </Link>
      <div className="product-card-copy">
        <div className="product-card-meta">
          <span>{product.plans.length > 0 ? `${product.plans.length} gói bản quyền` : 'Đang cập nhật'}</span>
        </div>
        <Heading className="heading-display" title={product.name}>
          <Link className="product-card-title-link" to={to}>{product.name}</Link>
        </Heading>
        <p>{product.summary}</p>
      </div>
      <div className="product-card-footer">
        <strong>{price}</strong>
        <div className="product-actions">
          <Link className="product-card-link" to={to}>
            {featured ? 'Xem chi tiết' : 'Xem gói & chi tiết'}
            <ArrowRightOutlined aria-hidden="true" />
          </Link>
          {onPurchase && product.plans.length > 0 ? (
            <Button onClick={onPurchase} type="primary">Mua gói</Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

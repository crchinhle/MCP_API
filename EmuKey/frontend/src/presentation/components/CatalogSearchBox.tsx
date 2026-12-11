/**
 * Tầng presentation: Ô tìm kiếm danh mục sản phẩm có gợi ý tự động (AutoComplete) phía client.
 */
import { SearchOutlined } from '@ant-design/icons';
import { AutoComplete, Button, Input } from 'antd';
import { useMemo } from 'react';

import { rankCatalogProducts } from '../../domain/catalog-search';
import type { Product } from '../../domain/product';

interface CatalogSearchBoxProps {
  readonly className?: string;
  readonly label: string;
  readonly placeholder: string;
  readonly products: readonly Product[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onSelect: (id: string) => void;
}

/**
 * Ô tìm kiếm sản phẩm: xếp hạng tối đa 6 gợi ý theo từ khóa bằng `rankCatalogProducts`,
 * gọi `onSelect(productId)` khi chọn gợi ý và `onSubmit()` khi gửi biểu mẫu.
 */
export function CatalogSearchBox({
  className,
  label,
  placeholder,
  products,
  value,
  onChange,
  onSubmit,
  onSelect,
}: CatalogSearchBoxProps) {
  const options = useMemo(
    () =>
      value.trim()
        ? rankCatalogProducts(products, value)
            .slice(0, 6)
            .map((product) => ({
              value: product.id,
              label: product.providerDisplayName ? (
                <>
                  {product.name}{' '}
                  <small className="catalog-search-provider">{product.providerDisplayName}</small>
                </>
              ) : (
                product.name
              ),
            }))
        : [],
    [products, value],
  );

  return (
    <form
      aria-label={label}
      className={`pub-catalog-search${className ? ` ${className}` : ''}`}
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <AutoComplete
        className="catalog-search-control"
        defaultActiveFirstOption={false}
        options={options}
        showSearch={{ filterOption: false }}
        value={value}
        virtual={false}
        // Chỉ cập nhật text tìm kiếm khi người dùng gõ tay; bỏ qua lần onChange mang option object chứa product.id lúc click chọn gợi ý.
        onChange={(text, option) => {
          if (!option || !('value' in option)) onChange(text ?? '');
        }}
        onSelect={onSelect}
      >
        <Input
          aria-label={label}
          enterKeyHint="search"
          maxLength={160}
          placeholder={placeholder}
          suffix={
            <Button
              aria-label="Tìm kiếm"
              className="pub-catalog-search-btn"
              htmlType="submit"
              icon={<SearchOutlined aria-hidden="true" />}
              type="text"
            />
          }
        />
      </AutoComplete>
    </form>
  );
}

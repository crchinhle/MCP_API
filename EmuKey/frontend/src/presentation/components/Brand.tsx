/**
 * Tầng presentation: Wordmark thương hiệu EmuKey gắn ở header và sidebar.
 */
import { Link } from 'react-router-dom';

interface BrandProps {
  readonly inverted?: boolean;
}

/**
 * Hiển thị tên thương hiệu EmuKey dạng liên kết về trang chủ (`/`).
 * Truyền `inverted` khi đặt trên nền tối (như sidebar hoặc thanh điều hướng mobile).
 */
export function Brand({ inverted = false }: BrandProps) {
  return (
    <Link
      aria-label="Về trang chủ EmuKey"
      className={`brand-wordmark brand-wordmark--header heading-display${inverted ? ' brand-wordmark--inverted' : ''}`}
      to="/"
    >
      EmuKey
    </Link>
  );
}

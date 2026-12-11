/**
 * Điểm khởi chạy (entry point) của ứng dụng frontend EmuKey: nạp CSS nền tảng, font chữ
 * theo thứ tự ưu tiên rồi mount component gốc `<App />` vào phần tử `#root` trong `StrictMode`.
 */
// Nạp reset CSS của Ant Design trước các stylesheet nội bộ để tránh ghi đè style tùy biến.
import 'antd/dist/reset.css';
import './presentation/styles/fonts.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/vietnamese-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/vietnamese-500.css';
import './presentation/styles.css';
import './presentation/styles/public.css';
import './presentation/styles/buyer.css';
import './presentation/styles/buyer-account.css';
import './presentation/styles/provider.css';
import './presentation/styles/ops.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './presentation/app/App';

// Kiểm tra sự tồn tại của `#root` và thất bại sớm nếu HTML shell không hợp lệ.
const root = document.getElementById('root');

if (!root) {
  throw new Error('KhÃ´ng tÃ¬m tháº¥y pháº§n tá»­ #root Ä‘á»ƒ khá»Ÿi táº¡o Emukey.');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

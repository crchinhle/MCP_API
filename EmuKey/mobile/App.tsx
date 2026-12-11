/**
 * Entry point gốc của ứng dụng mobile EmuKey được Expo khởi chạy.
 * Chỉ ủy quyền trực tiếp sang tầng presentation (`EmuKeyMobileApp`).
 */
import { EmuKeyMobileApp } from './src/presentation/EmuKeyMobileApp';

/** Root component mà Expo đăng ký làm màn hình khởi đầu của ứng dụng. */
export default function App() {
  return <EmuKeyMobileApp />;
}

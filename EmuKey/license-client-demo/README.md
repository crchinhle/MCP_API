# Ứng dụng demo kích hoạt bản quyền

APK minh họa cách ứng dụng của nhà cung cấp sử dụng giấy phép đã mua trên EmuKey. Receiver dùng PostgreSQL riêng để kiểm tra khóa, ghi nhận lần kích hoạt đầu tiên và quản lý suất thiết bị.

## Luồng demo

1. Chạy `backend/provider-demo/main.mjs` với DB riêng tên `emukey_provider_demo`. Danh mục `PROVIDER_DEMO_PRODUCTS` cần có `plans: [{id, name}]` cho các ứng dụng trong `PROVIDER_DEMO_VISIBLE_PRODUCT_IDS`. Với cấu hình quản lý trên VPS, tạo lại danh mục để lấy các gói đã công bố. Chọn một gói cho phép ít nhất hai thiết bị.
2. Đăng nhập với vai trò nhà cung cấp. Vào **Thanh toán & đối soát → Tích hợp → Kết nối hệ thống nhận bản quyền** tại `/provider/operations?tab=integration`. Lưu endpoint `/receive` và token ở đây, kiểm tra kết nối rồi bật.
3. Trong APK, bấm **Tạo máy mới** và nhập tên, mã máy, ứng dụng và gói. Sau khi đơn trên EmuKey báo **Đã bàn giao khóa**, nhập khóa vào máy ảo và bấm **Kích hoạt**. Khóa sai gói bị từ chối trước khi chiếm suất. Tạo máy thứ hai với mã khác để thử cùng khóa. Nhập lại mã máy cũ sẽ mở máy đã tạo.
4. Gỡ một máy tại **Bản quyền → Chi tiết → Thiết bị** trên web, rồi bấm **Kiểm tra lại** trong APK. Chi tiết máy tự kiểm tra mỗi 30 giây khi đang mở. Danh sách tự kiểm tra khi mở hoặc quay lại app, và có thể kéo xuống hoặc bấm **Làm mới**. Dùng **Nhập lại key** để kích hoạt lại máy bị gỡ. Có thể thử tạm ngưng, khôi phục và thu hồi từ cùng trang trên web.

Debug emulator dùng `http://10.0.2.2:4123`. Khi thử qua Caddy, đặt `-PemukeyReceiverUrl=https://<tên-miền-thử>/provider-demo` lúc build. Trang HTML `/provider-demo/activate` tra cứu mã qua cùng receiver. APK mã hóa danh sách máy và mã đăng ký bằng Android Keystore. Khóa bản quyền chỉ dùng trong lần nhập.

Build/test bằng JDK 17 và Android SDK 36:

```powershell
./gradlew.bat --offline :app:testDebugUnitTest :app:lintDebug :app:assembleDebug -PemukeyTestSources=D:/TLHT/KLTN/UY/tests/emukey/license-client-demo
```

Các helper EIP-191 cũ còn được giữ cho regression kỹ thuật legacy, không được màn hình demo hiện tại gọi. Phần tham chiếu dưới đây mô tả quy trình cũ, không dùng để thử license thuộc mode PROVIDER_HANDOFF.

Ca integration Android legacy chỉ chạy khi chỉ định cả emulator qua `EMUKEY_ANDROID_SERIAL` và đường dẫn APK cũ qua `EMUKEY_LEGACY_ANDROID_APK`. Không dùng APK hiện tại cho ca activation/CSV này; việc build thành công chưa chứng minh demo đã chạy trên emulator với receiver.

## Tham chiếu lịch sử: client kích hoạt thiết bị trước cutover

`license-client-demo/` là ứng dụng Android riêng, không phải mobile quản lý. Cần JDK 17, Android SDK 36/build tools 36.0.0 và biến `ANDROID_HOME`.

```sh
cd license-client-demo
bash ./gradlew :app:lintDebug :app:assembleDebug
```

Windows dùng `gradlew.bat`. APK debug ở `app/build/outputs/apk/debug/app-debug.apk` (không commit). Trong app: lưu URL API `/api/v1`, nhập key, kích hoạt, kiểm tra quyền, xuất báo cáo CSV. Plan phải có entitlement `desktop: true`. App xác minh quyền trước khi mở hộp chọn nơi lưu và xác minh lại sau khi chọn, ngay trước khi ghi; mất mạng, hết hạn, suspend/revoke hoặc thiết bị bị thu hồi sẽ chặn xuất. Thời gian hiệu lực hiển thị là của phản hồi entitlement, không phải ngày hết hạn gói. Demo không có offline grace và không phải giải pháp chống sửa binary.

Bouncy Castle `bcprov-jdk18on` 1.86 được pin riêng; Gradle distribution có SHA-256 từ kênh phát hành chính thức. Tra cứu OSV ngày 01/11/2026 không trả advisory khớp cho ba dependency crypto đã chọn; vẫn cần kiểm tra lại khi phát hành. Kiểm thử chữ ký đối chiếu viem và Android lint/build đã chạy trong workspace; nghiệm thu thành công xuyên suốt dịch vụ thật là gate riêng.

Khóa thiết bị secp256k1 được bọc bằng AES-GCM trong Android Keystore, không gửi private key lên server; activation key/token không lưu lâu dài. Tắt backup/transfer dữ liệu khóa; đổi máy cần thu hồi thiết bị cũ. Bản debug chỉ cho phép HTTP tới `10.0.2.2`, `localhost`, `127.0.0.1`; bản release yêu cầu HTTPS. Web3j crypto/utils 4.12.3 (Apache-2.0) dùng riêng phần EIP-191, không kéo native KZG/wallet/RPC; đây là bản bytecode Java 17 đã kiểm tra. Compose BOM 2025.08.01 tương thích SDK 36 đã chọn. Đối chiếu [Web3j signing](https://docs.web3j.io/4.12.3/advanced/message_signing/), [Keystore](https://developer.android.com/privacy-and-security/keystore), [AGP 9.4](https://developer.android.com/build/releases/agp-9-4-0-release-notes).

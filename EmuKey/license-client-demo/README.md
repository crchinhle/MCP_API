# Ứng dụng demo kích hoạt bản quyền

APK minh họa cách ứng dụng của nhà cung cấp nhận và sử dụng giấy phép đã mua trên EmuKey. Receiver dùng PostgreSQL riêng để kiểm tra khóa, ghi nhận lần kích hoạt đầu tiên và quản lý suất của từng bản cài.

## Luồng demo

1. Chạy `backend/provider-demo/main.mjs` với DB riêng tên `emukey_provider_demo`. Cấu hình `PROVIDER_DEMO_VISIBLE_PRODUCT_IDS` là mảng JSON gồm 2–3 UUID thuộc danh mục receiver, gồm hai sản phẩm đang bán của cùng nhà cung cấp. Chọn một gói A cho phép ít nhất hai thiết bị. Với cấu hình quản lý trên VPS, bước chuẩn bị danh mục chọn từ các sản phẩm và gói đã công bố.
2. Đăng nhập với vai trò nhà cung cấp. Vào **Thanh toán & đối soát → Tích hợp → Kết nối hệ thống nhận bản quyền** tại `/provider/operations?tab=integration`. Lưu endpoint `/receive` và token ở đây, kiểm tra kết nối rồi bật.
3. Trong APK, chọn tên A. Mua đúng A trên EmuKey bằng tài khoản khách. Từ đơn gốc, chờ **Đã bàn giao khóa**, lấy mã và dán vào APK. Bấm **Kích hoạt**, đối chiếu sản phẩm, gói, thời hạn, mốc đầu và mã thiết bị.
4. Trên bản cài thứ hai, kích hoạt cùng mã. Trong Web của khách, mở **Bản quyền → Chi tiết → Thiết bị** của giấy phép A. Có thể xem và gỡ cùng thiết bị trong chi tiết giấy phép với vai trò nhà cung cấp. Đối chiếu mã, tên model, thời điểm đăng ký và lần kiểm tra quyền thành công gần nhất trước khi gỡ. Bấm **Kiểm tra quyền sử dụng** trên cả hai APK. Muốn đăng ký lại thiết bị vừa gỡ, khách chủ động nhập khóa còn hiệu lực rồi bấm **Kích hoạt**.
5. Tạm ngưng, khôi phục và thu hồi A từ cùng chi tiết giấy phép. Sau mỗi lần receiver nhận revision mới, kiểm tra lại quyền trên APK. Dùng **Xem lịch sử giấy phép** để đối chiếu theo mã công khai.

Debug emulator dùng `http://10.0.2.2:4123`. Khi thử qua Caddy, đặt `-PemukeyReceiverUrl=https://<tên-miền-thử>/provider-demo` lúc build. Trang HTML `/provider-demo/activate` tra cứu mã qua cùng receiver. APK giữ khóa trong bộ nhớ của lần nhập, lưu định danh bản cài và mã đăng ký trong dữ liệu riêng của app để truy vấn quyền khi mở lại.

Build/test bằng JDK 17 và Android SDK 36:

```powershell
./gradlew.bat --offline -PemukeyTestSources=D:/TLHT/KLTN/UY/tests/emukey/license-client-demo testDebugUnitTest assembleDebug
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

# Kiểm thử phân phối khóa và quản lý thiết bị EmuKey

**Trạng thái ngày 03/12/2026** — Cả hai đơn trên `emukey.app` đã được SePay Sandbox xác nhận. Đã tạm ngưng và khôi phục SecureDesk Business trên VPS, đối chiếu cả hai thay đổi trên Sepolia và receiver. Phần kích hoạt trên APK và quản lý thiết bị cần API mới của receiver.

## Bản chạy

- Đường dẫn xuất bản debug là [app-debug.apk](../../EmuKey/license-client-demo/app/build/outputs/apk/debug/app-debug.apk). APK dùng trong lượt nghiệm thu ban đầu có SHA-256 `a9785201396988b64daa7b6e5f68abebb58f773d7afe0d8237a955582345fb8e`.
- APK đã cài trên `emulator-5554`, Android API 35. Bản debug gọi receiver trên máy phát triển qua `http://10.0.2.2:4123`.
- Web thử tại `http://localhost:5187`, API tại `http://localhost:5301`. PostgreSQL của EmuKey và receiver dùng hai database riêng trong môi trường thử cục bộ. API trả tình trạng PostgreSQL, Redis và blockchain đều sẵn sàng tại `/api/v1/health/ready`.
- Nhà cung cấp thử quản lý cả **SecureDesk Business** và **RetailFlow Business**. Mỗi gói đang bán cho phép tối đa 10 thiết bị.
- Ảnh vùng cấu hình và log đã lược dữ liệu nằm trong thư mục tạm Windows với tên `emukey-dec03-provider-integration.png` và `emukey-dec03-acceptance.log`.

## Quản lý thiết bị trên giấy phép bàn giao

- Đường quản lý thiết bị cũ trong `LicensingService` dùng challenge và chữ ký của ứng dụng, ghi lệnh blockchain theo quyền của khách hàng. Các thao tác đó kiểm tra mode và từ chối giấy phép `PROVIDER_HANDOFF`.
- Giấy phép bàn giao dùng định danh riêng cho mỗi bản cài APK. Receiver lưu hash của định danh và mã đăng ký thiết bị trong PostgreSQL, dùng chung khóa giao dịch với cập nhật revision. Web kiểm tra quyền sở hữu trước khi gửi yêu cầu xem hoặc gỡ. Thiết bị đã gỡ chỉ đăng ký lại qua thao tác **Kích hoạt**.
- Bản cập nhật bổ sung **Bản quyền → Chi tiết → Thiết bị** cho khách mua giấy phép bàn giao. Khách xem và gỡ từng thiết bị của giấy phép mình sở hữu. Cả hai vai trò thấy tên model, mã thiết bị, thời điểm kích hoạt và lần kiểm tra quyền thành công gần nhất. Receiver lưu thời điểm theo đồng hồ máy chủ. Thiết bị chưa gửi tên được nhận diện bằng mã, còn lần kiểm tra chưa có dữ liệu hiện **Chưa ghi nhận**. Bản cập nhật dùng dữ liệu thiết bị từ APK, không thu vị trí.

## Bằng chứng trên môi trường local

| Thao tác | Kết quả mong đợi | Kết quả quan sát | Bằng chứng |
|---|---|---|---|
| Bật tích hợp bằng tài khoản nhà cung cấp | Kiểm tra HTTP thành công rồi chuyển sang **Đang bật** | Đã lưu URL, kiểm tra kết nối và bật qua giao diện | Ảnh `emukey-dec03-provider-integration.png` ở thư mục tạm của máy kiểm thử |
| Mở danh mục APK và qua Caddy | Hai sản phẩm cùng nhà cung cấp khớp tên trên Web | APK và Caddy đều trả SecureDesk Business, RetailFlow Business. API quản lý gọi qua Caddy thiếu token trả HTTP 401 | Log kiểm tra emulator và Caddy |
| Tạo đơn A cho SecureDesk Business | Đơn qua điều khoản và mở SePay Sandbox | Đơn `bcaaf798-121c-498a-8406-0ad968bf762a` mở `pay-sandbox.sepay.vn`. EmuKey ghi `WAITING_PAYMENT`, attempt `PENDING` | Log Playwright và truy vấn đọc trạng thái đơn |
| Tạo đơn B cho RetailFlow Business | Đơn độc lập qua cổng hiện hành | Đơn `57fa7de5-9733-40c8-b5e7-750dcd364ecd` mở `pay-sandbox.sepay.vn`. EmuKey ghi `WAITING_PAYMENT`, attempt `PENDING` | Log Playwright và truy vấn đọc trạng thái đơn |
| Nhập khóa A vào B rồi nhập vào A trên APK | B báo sai ứng dụng, A hiện gói và mốc đầu | Với cặp fixture Classroom Hub Starter và SecureDesk Starter, APK báo “Mã không hợp lệ hoặc không tồn tại cho ứng dụng này.” ở B. Khi chuyển sang A, hiện “Bản quyền hợp lệ”, “Gói Kiểm thử” và mốc kích hoạt | Log giao diện emulator lúc 08:54:17, giờ Việt Nam |
| Hai thiết bị, gỡ một, kiểm tra lại | Cùng bản cài không tốn thêm suất. Thiết bị bị gỡ mất quyền, thiết bị kia còn hợp lệ | Đạt trong fixture HTTP với PostgreSQL thật. Backend thử đồng thời ba bản cài cho gói hai suất và xác nhận chỉ hai bản được đăng ký | `provider-delivery.integration.test.ts` |
| Tạm ngưng, khôi phục, gia hạn, xoay khóa và thu hồi | Receiver áp trạng thái mới, giữ mốc đúng phiên bản | Đạt trong fixture HTTP với PostgreSQL thật. Khôi phục và gia hạn giữ mốc cũ, xoay khóa tạo mốc riêng, thu hồi giữ mốc lịch sử. Ca cạnh tranh cho thấy khi revision thu hồi đi trước, lần kích hoạt đang chờ trả `REVOKED` | `provider-delivery.integration.test.ts` |
| 20 giấy phép, 10 khóa từng dùng | Đếm 10 khóa dù gửi lại kích hoạt. Hạn mức thiết bị hiển thị riêng | Đạt với 20 giấy phép fixture trên receiver và test giao diện danh sách chia trang | `provider-delivery.integration.test.ts`, `provider-licenses.test.tsx` |
| IPN → Sepolia → bàn giao → APK → gỡ thiết bị → thu hồi cùng giấy phép A | Cùng một mã công khai xuất hiện ở đơn, Web và lịch sử blockchain | Hai đơn trên chưa nhận IPN thanh toán. Chưa phát hành giấy phép, chưa có mã công khai để đối chiếu | Trạng thái hai đơn `WAITING_PAYMENT` |

Hai đơn local dùng để kiểm tra đến cổng thanh toán. Cơ sở dữ liệu local chứa lệnh blockchain fixture từ seed, nên worker Sepolia chưa được khởi chạy trên cơ sở dữ liệu đó. Lượt thanh toán và phát hành bên dưới dùng VPS có IPN do người dùng cấu hình.

Lệnh đẩy revision fixture qua Caddy bị công cụ thực thi từ chối với thông báo `blocked by policy`. Ca thu hồi trong bảng chạy qua HTTP trực tiếp vào receiver.

## Bằng chứng trên emukey.app

| Sản phẩm | Đơn mua | Thanh toán | Mã giấy phép công khai | Bằng chứng Sepolia |
|---|---|---|---|---|
| SecureDesk Business | [b9f77037-9716-4a5f-b692-9aa4bd2e9eb4](https://emukey.app/buyer/orders/b9f77037-9716-4a5f-b692-9aa4bd2e9eb4/payment) | `PAYMENT_ACCEPTED` | `EMU-A4B02639FBFA435486F5` | [LICENSE_ISSUED, block 12260392](https://sepolia.etherscan.io/tx/0x63e87b4bf3c3a46a536e211096779bbdc5bf6119e8312fa0120d9221a83564e3) |
| RetailFlow Business | [092f4320-eaaf-4b91-bc30-a794f94a15e7](https://emukey.app/buyer/orders/092f4320-eaaf-4b91-bc30-a794f94a15e7/payment) | `PAYMENT_ACCEPTED` | `EMU-27DD85CF5AD44F74BFDE` | [LICENSE_ISSUED, block 12260396](https://sepolia.etherscan.io/tx/0xc59511cab6fdd2e1d5a24c06937d9eca9ddd73211d86e0c95ceb212d3ae343b5) |

- Sau thao tác trên giao diện chính thức của SePay Sandbox, cả hai đơn chuyển sang `PAYMENT_ACCEPTED`. Cả hai mã tra cứu công khai trả `CHAIN_CONFIRMED`, `ACTIVE` và `rpcStatus: VERIFIED`. Nút **Sao chép mã** xuất hiện ở cả hai đơn dưới trạng thái bàn giao của bản Web đang chạy.
- Receiver trên VPS xác nhận khóa SecureDesk Business và khóa RetailFlow Business đều hợp lệ cho đúng sản phẩm. Thử chéo hai chiều đều trả `valid: false`. Kết quả này đến từ API tra cứu `/provider-demo/verify`.
- `GET /provider-demo/products` trên VPS trả HTTP 200 kèm trang HTML của Web. APK mới cần danh mục JSON từ đường dẫn này. Hai mã công khai trên là điểm đối chiếu cho phần nghiệm thu còn lại sau khi chạy bản mới cùng receiver/Caddy.
- Log kết quả tra cứu công khai nằm ở `emukey-dec03-hosted-blockchain.log` trong thư mục tạm Windows.

### Thời gian từ thanh toán đến bàn giao

Các mốc tính theo giờ Việt Nam ngày 03/12/2026, lấy từ biên lai thanh toán, block phát hành và biên nhận revision 1.

| Sản phẩm | SePay ghi giao dịch | EmuKey nhận IPN | Block phát hành | EmuKey ghi nhận bàn giao | IPN → bàn giao |
|---|---|---|---|---|---|
| SecureDesk Business | 09:19:20 | 09:19:21.725 | 09:19:48 | 09:20:16 | 54 giây |
| RetailFlow Business | 09:20:15 | 09:20:16.407 | 09:20:48 | 09:21:04 | 48 giây |

IPN đến sau mốc SePay ghi giao dịch khoảng 1–2 giây. Từ IPN đến block phát hành mất khoảng 26–32 giây. Từ block đến lúc EmuKey ghi nhận bàn giao mất 16–28 giây, gồm thời gian chờ xác nhận blockchain và gửi nhận bản bàn giao. Phiên SecureDesk được mở lại trước khi xác nhận trên SePay, nên khoảng từ lúc đồng ý điều khoản đến IPN dài hơn phiên RetailFlow.

### Kiểm tra quyền quản lý trên VPS

Trước lượt thử vòng đời, cả hai giấy phép thuộc Công ty Cổ phần An Việt Digital và trả `PROVIDER_HANDOFF`, `ACTIVE`, `DELIVERED` ở revision 1. Tài khoản khách nhận HTTP 403 khi truy cập API tích hợp nhà cung cấp. Đường đọc thiết bị cũ trả HTTP 410 cho cả hai giấy phép. OpenAPI trên VPS có thao tác vòng đời dành cho nhà cung cấp và chưa công bố nhóm API danh sách, trạng thái kích hoạt và gỡ thiết bị của bản mới.

### Tạm ngưng và khôi phục trên giấy phép đã mua

Dùng tài khoản nhà cung cấp đã được xác nhận để gọi API vòng đời mà Web sử dụng. Đối chiếu trên cùng giấy phép SecureDesk Business `EMU-A4B02639FBFA435486F5` và dùng RetailFlow Business `EMU-27DD85CF5AD44F74BFDE` làm đối chứng. Thời điểm biên nhận theo giờ Việt Nam.

| Thao tác | Bằng chứng Sepolia | Biên nhận | Receiver kiểm tra SecureDesk | Receiver kiểm tra RetailFlow |
|---|---|---|---|---|
| Trước khi thay đổi | Cả hai giấy phép đang hiệu lực | Revision 1 của cả hai | Hợp lệ | Hợp lệ |
| Tạm ngưng SecureDesk | [LICENSE_SUSPENDED, block 12260486](https://sepolia.etherscan.io/tx/0x8edd879a5aa9cf9b7a4456677222bef4afdce36fdb01f94639f28cd1ef8ea9d1) | Revision 2 lúc 09:40:52 | Từ chối | Hợp lệ |
| Khôi phục SecureDesk | [LICENSE_RESUMED, block 12260488](https://sepolia.etherscan.io/tx/0xb24afad9903aa44c43c893afeeabb2ba219992df9bd4343a71d3f3dd10a0be4e) | Revision 3 lúc 09:41:18 | Hợp lệ | Hợp lệ |

Hai lệnh trả `CONFIRMED`, và tra cứu công khai trả `rpcStatus: VERIFIED` cho cả hai sự kiện. Kết thúc lượt thử, SecureDesk ở `ACTIVE`, `DELIVERED` revision 3. RetailFlow ở `ACTIVE`, `DELIVERED` revision 1. Log lượt thử nằm ở `emukey-dec03-hosted-lifecycle.log` trong thư mục tạm Windows.

## Kết quả các lệnh kiểm thử đã thu được

| Lệnh | Kết quả |
|---|---|
| `node tooling/emukey/run.mjs backend:unit --maxWorkers=2` | 556 đạt |
| `node tooling/emukey/run.mjs backend:integration` | 157 đạt, 55 ca có điều kiện bị bỏ qua theo cấu hình repo. Chạy lại riêng file `provider-delivery.integration.test.ts`, 8/8 đạt. Lượt chạy tập trung sau đó đã kiểm tra cạnh tranh với thu hồi, mất phản hồi và snapshot cũ |
| `node tooling/emukey/run.mjs backend:contract --maxWorkers=1` | 24 đạt |
| `node tooling/emukey/run.mjs backend:security` | 35 đạt |
| Vitest frontend với `vitest.frontend.config.cjs --maxWorkers=4` | 28 bộ, 331 test đạt |
| Vitest cho `provider-licenses`, `buyer-handoff-support`, `public-verification` | Lượt tập trung 23 đạt. Hai lượt bổ sung kiểm tra liên kết lịch sử và xác nhận gỡ thiết bị đều đạt |
| `node tooling/emukey/run.mjs frontend:e2e provider-key-handoff.spec.ts` với Web thử và một worker | 7 đạt. Bộ này dùng fixture kiểm tra giao diện |
| `node EmuKey/scripts/generate-openapi.mjs --check` | Đạt cho backend, Web và mobile |
| Gradle `:app:testDebugUnitTest :app:lintDebug :app:assembleDebug` với JDK 17 và SDK 36 | 5 test đạt, lint và build thành công |

## Kịch bản trình bày theo bản debug này

1. **Nhà cung cấp** mở **Thanh toán & đối soát → Tích hợp → Kết nối hệ thống nhận bản quyền**. Chỉ vào trạng thái **Đang bật** và thời điểm kiểm tra kết nối.
2. **Khách hàng** mở APK và chọn SecureDesk Business, rồi mở đúng sản phẩm trên Web. Chọn gói, xem điều khoản, bấm **Tiếp tục thanh toán** và chỉ vào trang SePay Sandbox. Hai bước này đã được kiểm tra qua giao diện thật.
3. Sau khi SePay xác nhận và EmuKey nhận IPN, ở chi tiết đơn chỉ vào mã giấy phép công khai và nhãn **Đã bàn giao khóa**. Sao chép mã, nhập vào RetailFlow Business rồi SecureDesk Business trong APK để đối chiếu kết quả A/B.
4. Kích hoạt SecureDesk Business trên bản cài thứ hai. Với vai trò **Nhà cung cấp**, mở **Bản quyền**, chọn đúng mã công khai, đối chiếu số suất và hai mã thiết bị. Bấm **Gỡ thiết bị**, xác nhận mã thiết bị trong hộp thoại và kiểm tra quyền trên cả hai APK. Thiết bị còn lại tiếp tục sử dụng.
5. Tại cùng giấy phép, bấm **Tạm ngưng khóa**, **Khôi phục khóa**, rồi **Thu hồi giấy phép**. Sau mỗi biên nhận, kiểm tra lại quyền bằng APK. Mở **Xem lịch sử giấy phép**, đối chiếu sự kiện thu hồi và trạng thái **Đã từng kích hoạt**. Phần kích hoạt và quản lý thiết bị trong các bước 3–5 cần VPS chạy bản mới.

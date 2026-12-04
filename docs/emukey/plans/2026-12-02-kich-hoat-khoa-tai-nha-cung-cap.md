# Triển khai kích hoạt khóa EmuKey tại nhà cung cấp

**Mục tiêu nghiệm thu** — Khách chọn sản phẩm A trong APK, mua đúng A trên EmuKey, nhận khóa đã bàn giao và kích hoạt thành công. Nhà cung cấp xem được thời điểm kích hoạt đầu tiên. Khi nhà cung cấp thu hồi chính giấy phép đó, APK báo “Đã thu hồi” sau khi receiver nhận thay đổi.

**Điểm xuất phát** — Workspace tại `1cfcc1a`. Các đường dẫn trong checklist tính từ gốc workspace. Người triển khai đọc cùng [kế hoạch nghiệp vụ gốc](../../../Ke_hoach_EmuKey%20%281%29.md) và [hướng dẫn chạy môi trường local](../runbooks/local-development.md).

**Phạm vi** — Dùng APK Kotlin `EmuKey/license-client-demo` và luồng mua hiện hành của EmuKey, gồm checkout, SePay, phát hành trên blockchain, biên nhận và lấy khóa từ đơn gốc. Một giấy phép có một khóa hiện hành, kể cả gói 20 thiết bị. Cấp thủ công, bán lô khóa, theo dõi thiết bị, CSV, mô phỏng chức năng phần mềm, thay đổi ứng dụng mua hàng Expo và băm lại toàn bộ điều kiện gói nằm ngoài đợt này.

## Thứ tự thực hiện

| Bước | Đầu ra có thể kiểm tra độc lập | Phụ thuộc |
|---|---|---|
| 1 | Snapshot mới mang tên gói lúc mua, delivery cũ gửi lại được | Luồng bàn giao hiện có |
| 2 | APK đọc được danh mục nhỏ qua URL receiver | Cấu hình sản phẩm thử |
| 3 | Receiver ghi một lần cho mỗi phiên bản khóa hợp lệ | Snapshot hiện có, dùng thêm tên gói từ bước 1 nếu có |
| 4 | APK chọn sản phẩm, dán khóa, nhận kết quả đúng yêu cầu hiện tại | 2, 3 |
| 5 | Backend EmuKey đọc được trạng thái theo lô và tính đúng số khóa | 3 |
| 6 | Web hiển thị bàn giao, sử dụng, hiệu lực và lịch sử giấy phép | 5 |
| 7 | Có bằng chứng A/B và thu hồi trên thiết bị với đơn thử | 1–6 |

Các đường dẫn API mới dưới đây là hợp đồng đề xuất cho hai phía cùng triển khai. Mỗi bước bắt đầu bằng ca kiểm thử tương ứng, chạy để thấy hành vi còn thiếu, rồi sửa và chạy lại.

## 1. Đưa tên gói lúc mua vào bản bàn giao mới

- [ ] Mở `EmuKey/backend/src/modules/licensing/infrastructure/provider-delivery.repository.ts`. Trong `snapshotBasis`, lấy thêm `o.plan_name_snapshot` từ đơn gốc đang được join. Dùng một đơn thử mà tên gói trong danh mục đã thay đổi sau khi mua.
- [ ] Trong `domain/provider-delivery-policy.ts` của cùng module, bổ sung `name?: string` vào `ProviderLicenseMessage.plan`. Tại `application/provider-handoff.service.ts`, gán tên khi tạo snapshot mới trong `publish`. Giữ các giá trị `periodStart`, `expiresAt`, `keyVersion` và `maxDevices` từ nguồn hiện hành.
- [ ] Mở rộng `tests/emukey/backend/unit/provider-handoff.service.test.ts` và `tests/emukey/backend/integration/licensing/provider-delivery.integration.test.ts`. Kiểm tra snapshot mới có tên trên đơn. Với delivery cũ thiếu tên, mô phỏng mất phản hồi sau commit rồi gửi lại payload đã lưu với cùng delivery ID. Receiver phải trả đúng receipt cũ vì digest khớp. Phần hiển thị dùng “Chưa có tên gói” và vẫn đọc hai ngày thật.

## 2. Công bố danh mục dành cho APK

- [ ] Đối chiếu sản phẩm đang bán với `products` mà `EmuKey/backend/provider-demo/main.mjs` nạp. Chọn 2–3 ID trùng cả sản phẩm lẫn nhà cung cấp, trong đó có hai sản phẩm cùng nhà cung cấp để thử A/B. “Classroom Hub Starter” và “SecureDesk Starter” có trong seed của `EmuKey/backend/database/schema.sql`; chỉ chọn cặp này nếu môi trường thử thực sự đáp ứng điều kiện. Giữ nguyên tên phiên bản trên màn hình.
- [ ] Trong `main.mjs`, truyền tập ID hiển thị riêng cho `createProviderLicenseReceiver`. Trong `EmuKey/backend/provider-demo/receiver.mjs`, thêm `GET /products` trả `{"products":[{"id":"…","name":"…"}]}` từ giao của tập đã chọn với danh mục tiếp nhận hợp lệ. Tập hiển thị rỗng trả HTTP 200 với `{"products":[]}`. Duy trì kiểm tra cấu hình tích hợp hiện hành khi khởi động.
- [ ] Trong `EmuKey/frontend/provider-demo.caddy`, khai báo chính xác `GET /provider-demo/products` và chuyển tiếp sang `/products`. Kiểm tra qua proxy thật. Test thêm một sản phẩm ngoài danh mục APK nhưng vẫn được `/receive` tiếp nhận. Phản hồi công khai chỉ có ID và tên.

## 3. Ghi nhận lần kích hoạt đầu tiên tại receiver

**Hợp đồng cho APK** — `POST /activations` nhận JSON gồm `productId` và `licenseKey`. Với yêu cầu hợp lệ về định dạng, trả HTTP 200 và một trong các kết quả dưới đây. Thời gian truyền dưới dạng ISO 8601 có múi giờ. Dùng HTTP 503 cho sự cố DB. Client xử lý riêng lỗi mạng, lỗi máy chủ và dữ liệu trả về sai định dạng.

| Kết quả đề xuất | Điều kiện kiểm tra theo thứ tự | Hiển thị trên APK |
|---|---|---|
| `INVALID` | Không tìm thấy hash của khóa hiện hành trong đúng sản phẩm và nhà cung cấp, kể cả chưa bàn giao hoặc đã xoay khóa | Mã không hợp lệ hoặc không tồn tại cho ứng dụng này. |
| `REVOKED` | Khớp khóa và snapshot đã thu hồi | Đã thu hồi |
| `SUSPENDED` | Khớp khóa và snapshot đang tạm ngưng | Tạm ngưng |
| `EXPIRED` | Trạng thái hết hạn hoặc đã tới `expiresAt` theo đồng hồ server | Hết hạn |
| `NOT_READY` | Khớp khóa nhưng chưa đủ điều kiện sử dụng | Bản quyền hiện chưa sẵn sàng sử dụng. |
| `ACTIVE` | `status === 'ACTIVE'`, `usable === true` và còn hạn | Bản quyền hợp lệ, tên sản phẩm, tên gói, ngày bắt đầu, ngày hết hạn và thời điểm kích hoạt đầu tiên |

- [ ] Mở rộng phần khởi tạo PostgreSQL riêng trong `receiver.mjs`. Tạo bảng theo dõi từng phiên bản với khóa chính `(provider_id, license_id, key_version)`, cờ thể hiện lịch sử có đầy đủ từ lúc bàn giao và `first_activated_at` có thể rỗng. Trong một lần chuyển đổi nhất quán với đường nhận delivery, đánh dấu các phiên bản đang có là lịch sử chưa đầy đủ. Khi nhận bàn giao phiên bản mới lần đầu sau chuyển đổi, đánh dấu theo dõi từ đầu. Dùng insert khi chưa tồn tại để restart, gia hạn và retry giữ nguyên cờ cùng thời điểm. Lưu bảng trong DB receiver `emukey_provider_demo`.
- [ ] Tách phần đánh giá snapshot dùng chung trong `receiver.mjs`. Giữ đầu ra cũ của `POST /verify` và form HTML `/activate` ở chế độ tra cứu. Với đường kích hoạt mới, xác định provider từ danh mục sản phẩm, chuẩn hóa và hash khóa như đường tra cứu hiện hành. Chỉ tra trong phạm vi sản phẩm và provider đã chọn.
- [ ] Trong một transaction, tìm ID ứng viên rồi lấy cùng `pg_advisory_xact_lock` theo `providerId:licenseId` mà `/receive` đang dùng. Đọc lại bản hiện hành sau khi có lock, kiểm tra product, hash, phiên bản, revision mới nhất, trạng thái và hạn. Chỉ với `ACTIVE`, đặt `first_activated_at` bằng giờ DB nếu đang rỗng và đọc lại giá trị đã lưu. Commit trước khi trả kết quả. Trả `productName`, `planName` tùy chọn, `periodStart`, `expiresAt`, `firstActivatedAt` và `maxDevices` nếu có. Với phiên bản có trước khi theo dõi, lần thành công chỉ chứng minh **lần đầu ghi nhận**. Giữ cờ lịch sử để Web và APK ghi nhãn chính xác.
- [ ] Thêm matcher `POST /provider-demo/activations` vào Caddy, giới hạn body như `/verify`. Trong integration test, dùng PostgreSQL thật để kiểm tra hai request đồng thời, retry sau mất phản hồi, thứ tự cạnh tranh với thu hồi và xoay khóa. Nếu thu hồi đã commit trước, kích hoạt phải trả `REVOKED` và giữ nguyên số bản ghi đã kích hoạt. Sau xoay khóa, key cũ trả `INVALID`; key mới có mốc riêng. Gia hạn hoặc khôi phục cùng phiên bản giữ mốc cũ.
- [ ] Chạy thêm ca khởi động lại receiver, tra cứu web, `/verify`, mở danh mục, copy key và gửi lại delivery. Tất cả phải giữ nguyên số phiên bản có `first_activated_at`.

## 4. Cho khách chọn sản phẩm và kích hoạt trên Android

- [ ] Trong `EmuKey/license-client-demo/app/build.gradle.kts`, đưa URL gốc vào cấu hình build. Debug emulator dùng `http://10.0.2.2:4123` khi receiver chạy trên máy phát triển. Bản dùng qua proxy lấy URL HTTPS có tiền tố `/provider-demo`. Chỉ URL gốc được đóng gói trong APK.
- [ ] Trong `app/src/main/java/vn/emukey/licensedemo/LicenseApi.kt` của app, dùng lại quy tắc URL, timeout, giới hạn phản hồi và xử lý kết nối. Bổ sung đọc danh mục và gửi yêu cầu kích hoạt. Ánh xạ từng kết quả ở bước 3; dùng quyết định hiệu lực của server ngay cả khi đồng hồ điện thoại lệch.
- [ ] Trong `MainActivity.kt` cùng thư mục, thay hai ô URL/UUID bằng danh sách chọn sản phẩm. Hiện tên sản phẩm, ô khóa được che và nút **Kích hoạt**. Danh mục trống hiển thị hướng dẫn kiểm tra cấu hình demo; lỗi tải có nút thử lại. Lỗi kết nối khi kích hoạt hiển thị “Chưa kiểm tra được. Vui lòng thử lại.”
- [ ] Khi đổi sản phẩm, sửa khóa hoặc app dừng, xóa kết quả và tăng số thứ tự yêu cầu. Chỉ cập nhật giao diện nếu phản hồi mang số hiện hành. Giữ khóa trong bộ nhớ, xóa khi app dừng. Thử trả kết quả A sau khi đã chọn B, kể cả trường hợp A trả lỗi. B phải tiếp tục hiện đúng trạng thái của B.
- [ ] Thêm test Kotlin tại `tests/emukey/license-client-demo/` cho ánh xạ kết quả, snapshot thiếu tên, lỗi mạng, hai lần kích hoạt cùng mốc và phản hồi đến muộn. Cập nhật `EmuKey/license-client-demo/README.md` với danh mục minh họa, cách mua đúng sản phẩm, lấy khóa từ đơn và đường dẫn **Thanh toán & đối soát → Tích hợp → Kết nối hệ thống nhận bản quyền** tại `/provider/operations?tab=integration`.

## 5. Đọc trạng thái theo lô và tính bộ đếm cho nhà cung cấp

- [ ] Đề xuất `POST /activation-status` tại receiver, chuyển tiếp qua `POST /provider-demo/activation-status` nếu tích hợp dùng proxy. Đây là truy vấn chỉ đọc. Xác định provider bằng token tích hợp trên server. Body chứa danh sách cặp `licenseId, keyVersion`; kết quả trả theo cặp với trạng thái, `firstActivatedAt`, cờ lịch sử và revision receiver đang giữ. Mục ngoài phạm vi hoặc thiếu phiên bản trả kết quả chưa xác định, cùng hình dạng với mục không tìm thấy. Kiểm tra giới hạn lô ở cả hai đầu.
- [ ] Mở rộng port `application/ports/provider-license-gateway.port.ts` và adapter `infrastructure/http-provider-license.gateway.ts` trong module licensing. Nhận diện khả năng đọc trạng thái qua phản hồi kiểm tra kết nối của receiver demo; mặc định coi tích hợp cũ là chưa hỗ trợ. Khi đã hỗ trợ, dựng URL cùng origin và tiền tố từ endpoint cấu hình. Dùng lại xác thực, kiểm tra URL/DNS và timeout hiện có. Token chỉ đi từ backend tới receiver. Truy vấn trạng thái chỉ cần ID và phiên bản, kể cả khi có lỗi.
- [ ] Tại lớp ứng dụng EmuKey, chọn giấy phép theo quyền của provider đăng nhập và bộ lọc đang dùng (gồm khách và sản phẩm khi được chọn). Lấy tập cặp phân biệt trên **toàn bộ kết quả trước phân trang**. Một cặp đủ điều kiện khi phiên bản hiện hành đã từng có receipt được chấp nhận cho chính phiên bản đó. Tách điều kiện này khỏi điều kiện lấy khóa của khách vốn yêu cầu revision mới nhất khớp. Nhờ vậy, một phiên bản đã bàn giao vẫn thuộc mẫu số khi thu hồi hoặc đang chờ đồng bộ gia hạn; phiên bản vừa xoay chỉ vào mẫu số sau biên nhận mới.
- [ ] Chia tập thành các lô có giới hạn rồi ghép kết quả theo cặp. Phân loại thành đã từng kích hoạt, chưa kích hoạt (theo dõi đầy đủ, chưa có mốc), hoặc chưa xác định (lịch sử thiếu, receiver lỗi, thiếu mục hoặc sai phiên bản). Với dữ liệu cũ chưa có mốc, dùng nhãn “Chưa có dữ liệu kích hoạt trước khi bắt đầu theo dõi”. Khi có phần chưa xác định, hiển thị số đã xác nhận và số chưa xác định riêng, tạm ẩn tỷ lệ. Receiver chậm hoặc lỗi một lô vẫn phải mở được danh sách giấy phép.
- [ ] Mở rộng integration test với 20 giấy phép đã bàn giao, chia ít nhất hai trang, kích hoạt 10 khóa phân biệt nhiều lần. Kết quả đầy đủ phải là **10/20 khóa đã từng kích hoạt** ở mọi trang cùng bộ lọc. Thử riêng một giấy phép có `maxDevices = 20`, đổi bộ lọc khách/sản phẩm, lô trả thiếu, receiver offline và token của provider khác. Danh mục và kết quả kích hoạt công khai trên APK chỉ chứa dữ liệu cần cho khách.

## 6. Hiển thị đúng ý nghĩa trên Web và nối sang lịch sử blockchain

- [ ] Mở rộng DTO/truy vấn backend cho Web và hook tại `EmuKey/frontend/src/application/licenses/licenseQueries.ts` nếu cần theo hợp đồng bước 5. Tách trạng thái tải/lỗi của dữ liệu kích hoạt khỏi truy vấn danh sách chính. Đưa toàn bộ bộ lọc có ảnh hưởng vào query key. Khi đổi provider hoặc bộ lọc, cập nhật cả hàng và tổng theo đúng phạm vi.
- [ ] Trong `EmuKey/frontend/src/presentation/screens/ProviderLicensesScreen.tsx`, ưu tiên sản phẩm/gói, người nhận, hạn và hiệu lực. Trong `components/ProviderLicenseDetailsDrawer.tsx` và `components/ProviderDeliveryPanel.tsx` dưới `presentation/`, đặt **Bàn giao** cạnh **Kích hoạt khóa hiện hành**. Cho phép đồng thời hiển thị “Đã từng kích hoạt” và “Đã thu hồi”. Dùng “Gói cho phép tối đa 20 thiết bị” cho hạn mức. Duy trì các thao tác tạm ngưng, khôi phục, thu hồi.
- [ ] Tại `components/OrderProviderLicense.tsx`, đổi nhãn dựa trên receipt thành **Đã bàn giao khóa**. Kiểm tra đơn có receipt cũ vẫn bị chặn lấy khóa theo chính sách hiện tại. Dùng trạng thái thanh toán hiện hành của đơn.
- [ ] Từ drawer, mở **Xem lịch sử giấy phép** tới trang `/verify` của EmuKey với `publicLicenseId` đã encode. Cho `screens/PublicVerificationScreen.tsx` nhận mã từ liên kết và giữ khả năng nhập tay. Dùng dữ liệu của `EmuKey/backend/src/modules/blockchain/application/license-query.service.ts` để phân biệt đối chiếu qua RPC, dữ liệu đã lập chỉ mục khi RPC gián đoạn, và cảnh báo `REORGED` khi hash lệch. Khi chain xác nhận nhưng receipt chưa khớp revision mới, drawer hiện **Đang chờ bàn giao thay đổi**. Chỉ đưa mã tra cứu công khai vào URL.
- [ ] Mở rộng `tests/emukey/frontend/provider-licenses.test.tsx`, `buyer-handoff-support.test.tsx` và `public-verification.test.tsx` trong cùng thư mục. Kiểm tra bộ đếm qua phân trang, receipt có trước kích hoạt, lỗi từng phần, trạng thái chờ revision mới và liên kết lịch sử với RPC gián đoạn hoặc hash lệch.

## 7. Chạy kiểm thử và lưu bằng chứng nghiệm thu

Chạy từ gốc workspace sau khi triển khai. Dùng dependency ở các thư mục sản phẩm theo runbook local, Docker cho integration Testcontainers, JDK 17 và Android SDK 36 cho APK. Nếu DTO EmuKey thay đổi, chạy `node EmuKey/scripts/generate-openapi.mjs` trước, rồi kiểm tra bản sinh cho cả Web và mobile.

```powershell
node tooling/emukey/run.mjs backend:unit
node tooling/emukey/run.mjs backend:integration
node tooling/emukey/run.mjs backend:contract
node tooling/emukey/run.mjs frontend:unit
node EmuKey/scripts/generate-openapi.mjs --check
$kotlinTests = (Resolve-Path tests/emukey/license-client-demo).Path
Push-Location EmuKey/license-client-demo
.\gradlew.bat "-PemukeyTestSources=$kotlinTests" :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
Pop-Location
```

- [ ] **Mua và kích hoạt.** Mở APK trên emulator hoặc điện thoại. Ghi tên A và B. Tại tab Tích hợp, kiểm tra endpoint và trạng thái đã bật. Mua A và B trên EmuKey bằng tài khoản thử, đi qua thanh toán và chờ từng biên nhận. Đối chiếu tên gói và hai ngày với đơn sau khi kích hoạt A. Kiểm tra lại để xác nhận cùng thời điểm đầu.
- [ ] **Thử chéo.** Nhập khóa A vào B, ghi nhận thông báo chung. Nhập khóa hợp lệ của B vào B, rồi trở lại A với khóa A. Đổi sản phẩm trong khi một yêu cầu đang chờ để xác nhận kết quả cũ không xuất hiện.
- [ ] **Kiểm tra vòng đời.** Tạm ngưng, khôi phục khi còn hạn, gia hạn, xoay khóa và thử trường hợp hết hạn. Đợi receiver nhận đúng revision trước khi so kết quả APK. Đối chiếu mốc kích hoạt qua mỗi thay đổi theo bước 3.
- [ ] **Thu hồi đúng giấy phép đã kích hoạt.** Ghi mã tra cứu công khai của A và thời điểm kích hoạt đã quan sát. Thu hồi A trên Web, mở lịch sử cùng mã để nhận diện sự kiện thu hồi, ghi nguồn RPC/chỉ mục và revision cần bàn giao. Đợi receipt khớp revision, thử lại khóa hiện hành của A trên APK và ghi “Đã thu hồi”. Đối chiếu drawer vẫn có mốc kích hoạt trước đó.
- [ ] **Bàn giao kết quả.** Ghi môi trường, bản build, thiết bị, mã tra cứu công khai, revision/receipt, thời điểm và kết quả từng bước. Phân biệt ca chạy trên thiết bị với ca dùng fixture như 10/20 hoặc mất phản hồi sau commit. Chỉ đánh dấu hoàn thành khi có lần chạy A/B và chuỗi kích hoạt → thu hồi cùng giấy phép. Ghi rõ ca chưa chạy, lỗi còn lại; che khóa, token và dữ liệu khách trong ảnh/log.

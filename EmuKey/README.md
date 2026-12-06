# EmuKey

Nền tảng bán và quản lý license: NestJS API/worker, PostgreSQL external, Redis, React web, Expo mobile quản lý. Build/runtime của sản phẩm nằm trong thư mục này; không cần workspace `agent/`, `context/` hoặc `tooling/` để chạy sản phẩm.

## Chuẩn bị môi trường

- Node 22.21.0, Corepack và pnpm 11.25.0; Docker Compose v2.
- PostgreSQL 15 hoặc mới hơn, database riêng đã tạo và tài khoản có quyền cài `pgcrypto`, `citext`, tạo schema/bảng/function/trigger. Không dùng database chung có dữ liệu ngoài EmuKey.
- `backend/database/schema.sql` là nguồn cấu trúc database duy nhất, gồm 24 bảng; PostgreSQL cần extension `vector` (pgvector) bên cạnh `pgcrypto` và `citext`. Database có dữ liệu phải được nâng cấp bằng SQL có kiểm chứng trên bản sao disposable; không dùng initializer làm migration.
- Blockchain runtime dùng Sepolia thật. Cần RPC, relayer testnet có gas và địa chỉ contract hợp lệ để nghiệm thu phát hành/gia hạn trên chain. API/worker ở `NODE_ENV=development` yêu cầu SePay sandbox, Brevo, Gemini và FCM cùng credentials tương ứng. Adapter `fake` chỉ được dùng trong `NODE_ENV=test` với fixture cô lập; không khởi động được runtime development thông thường và không chứng minh tích hợp thật.

Từ thư mục `EmuKey/`, sao chép `backend/.env.example` thành `backend/.env`, điền PostgreSQL, JWT secret, các credentials provider, activation envelope key 32 bytes dạng 64 ký tự hex và cấu hình Sepolia. Mẫu chỉ liệt kê biến cần điền, chưa thể chạy bằng các placeholder. Giữ `.env` ngoài Git. Với Compose, PostgreSQL phải truy cập được từ container: `localhost` trong container không phải máy host; Docker Desktop có thể dùng `host.docker.internal`.

Bảo đảm `pnpm --version` chạy được trước khi install/build: Corepack và Expo có thể gọi `pnpm` qua tiến trình con. Nếu thiếu shim, dùng `corepack enable`; với thư mục Node không có quyền ghi, dùng `corepack enable --install-directory <thư-mục-tools>` và thêm thư mục tools đó vào `PATH`.

```sh
corepack pnpm --dir backend install --frozen-lockfile
corepack pnpm --dir frontend install --frozen-lockfile
corepack pnpm --dir mobile install --frozen-lockfile
corepack pnpm --dir backend build
docker compose config --quiet
```

Không in `docker compose config` ra log chia sẻ vì cấu hình đã nội suy có thể chứa secrets. `--quiet` chỉ kiểm tra cấu hình. `db:verify` đọc cấu trúc thực tế, không sửa dữ liệu:

```sh
corepack pnpm --dir backend db:verify
```

Với **database mới, rỗng và dành riêng cho phát triển**, khởi tạo rồi kiểm tra:

```sh
corepack pnpm --dir backend db:initialize
corepack pnpm --dir backend db:verify
```

Initializer từ chối `NODE_ENV=production` và từ chối database không rỗng nếu không có `--allow-destructive`. Không dùng flag đó để nâng cấp. Demo seed là tùy chọn phát triển: `corepack pnpm --dir backend db:initialize --demo` trên database rỗng với `NODE_ENV=development`; tài khoản/mã trong demo không phải dữ liệu vận hành.

`db:initialize --demo` và `db:seed:demo` dùng registry Sepolia trong `EVM_*` để xếp hàng phát hành license mẫu; worker dùng relayer và Sepolia ETH khi xử lý hàng đợi. Dùng CLI để tạo demo vì command được thêm trong cùng transaction với license. Dùng database và relayer phát triển riêng cho demo.

Các truy vấn chẩn đoán blockchain chỉ đọc nằm trong [diagnose-chain-ingest.sql](../tooling/emukey/maintenance/diagnose-chain-ingest.sql) và [inspect-license-projection.sql](../tooling/emukey/maintenance/inspect-license-projection.sql).

Với dữ liệu demo cũ `emukey-root-demo-v1`, dừng worker trước khi chạy entrypoint dưới đây từ thư mục gốc. Account PostgreSQL của container cần quyền sở hữu bảng `chain_events` và `chain_commands`. Dry run thử các thay đổi trong transaction rồi rollback. Kiểm tra từng license, số dư relayer và ước tính phí ở output trước khi thêm `--apply`.

```powershell
docker compose build api worker
docker compose stop worker
docker compose run --rm --no-deps api node dist/entrypoints/database/reissue-seed-licenses.js
docker compose run --rm --no-deps api node dist/entrypoints/database/reissue-seed-licenses.js --apply
docker compose up -d --no-deps api worker
```

Sau khi apply, khởi động worker để xử lý command mới. License đã hết hạn giữ kỳ hạn gốc, mang `status_reason=SEED_LICENSE_EXPIRED_NOT_ISSUED` và có command `ABANDONED`. Trạng thái license vẫn là `PENDING_ONCHAIN` vì schema yêu cầu bằng chứng canonical cho các trạng thái đã cấp, kể cả `EXPIRED`.

## Database có dữ liệu và thay đổi cấu trúc

Không chạy `db:initialize` hoặc `db:reset` để nâng cấp database cần giữ dữ liệu. Trước khi nâng cấp cần xác định schema nguồn thực tế, chuẩn bị SQL tăng dần có review và cập nhật schema đích duy nhất. Kiểm tra backup/restore trên database disposable, đối chiếu row counts, khóa ngoại, snapshot Terms, key material và outbox; chạy `db:verify`, regression giao dịch và reconcile ở môi trường cô lập. Giữ backup và bản runtime tương ứng để phục hồi; không tự tạo SQL bằng cách so chuỗi schema. Chưa chứng minh các bước này thì chưa được coi là nâng cấp production an toàn.

`corepack pnpm --dir backend db:migrate` hỗ trợ nâng cấp ràng buộc giữ nonce cho lệnh blockchain và chuyển bảng metadata cũ `public.schema_versions` sang `emukey_maintenance`. Lệnh mặc định diễn tập rồi rollback. Với database đang chạy, kiểm tra backup và diễn tập trước khi chạy `db:migrate --apply` bằng bản build mới, trước khi triển khai worker. Bước nâng cấp nonce giữ nguyên nội dung các lệnh và thay index trong transaction. CLI kiểm tra cấu trúc nguồn và đích, rồi từ chối drift ngoài phạm vi hỗ trợ. Chạy lại trên baseline chuẩn là no-op.

Phục hồi vị trí ledger sau khi apply chỉ dành operator đã kiểm tra phụ thuộc: trong một transaction, `ALTER TABLE emukey_maintenance.schema_versions SET SCHEMA public`. Dữ liệu ledger không bị xóa; `db:verify` sẽ lại báo extra table như trước. Không dùng thao tác này để hoàn tác thay đổi nghiệp vụ hoặc trạng thái blockchain.

Chỉ dựng lại **database phát triển disposable có thể bỏ toàn bộ dữ liệu**, với quyết định reset rõ ràng:

Dừng API và worker, cập nhật `backend/database/schema.sql`, rồi chạy từ `EmuKey/` với `NODE_ENV=development`:

```sh
corepack pnpm --dir backend build
corepack pnpm --dir backend db:initialize --allow-destructive
corepack pnpm --dir backend db:verify
```

Lệnh xóa toàn bộ dữ liệu trong schema `public` và các đối tượng phụ thuộc, rồi tạo lại 24 bảng trong một transaction. Database và role PostgreSQL vẫn được giữ. Nếu tự drop và tạo lại database rỗng, chạy `db:initialize` không cần flag. Khởi tạo ở production vẫn bị chặn. `db:reset` là tên gọi khác của init; thêm `--demo` khi cần dữ liệu mẫu. Khởi động lại API/worker sau khi kiểm tra đạt.

Schema chuẩn không tạo bảng ghi phiên bản mới; ledger cũ được bảo toàn ngoài `public` khi operator áp dụng migration giới hạn ở trên. Init không phục hồi dữ liệu cũ. Dữ liệu blockchain và hệ thống nhà cung cấp nằm bên ngoài, không bị xóa khi reset database; dùng môi trường demo riêng khi bắt đầu lại.

## Phê duyệt điều khoản cho production

Chủ dự án cần duyệt nội dung chính xác của `backend/config/service-terms.md`, đặt `SERVICE_TERMS_VERSION` (tối đa 40 ký tự) và `SERVICE_TERMS_APPROVED_SHA256` theo SHA-256 của đúng bytes UTF-8 đã duyệt. Production kiểm tra lúc khởi động và mỗi lần tạo snapshot; thiếu approval hoặc hash lệch sẽ từ chối. Không lấy hash fixture làm bằng chứng phê duyệt pháp lý. Development/test vẫn dùng fixture v1. Order giữ nguyên snapshot/version/hash của lúc tạo; thay tài liệu hiện hành không đổi sự chấp thuận của đơn cũ. `config/license-terms/v1.md` là baseline lịch sử, không phải văn bản đã được phê duyệt.

`TRUST_PROXY_CIDRS` chỉ nhận IP/CIDR của ingress thực tế. Mặc định rỗng sẽ bỏ qua forwarded headers do client gửi; không dùng `true`, subnet toàn Internet hoặc số hop. Cần xác định network của reverse proxy và chặn truy cập trực tiếp API trước khi cấu hình production để giữ đúng IP cho rate limit.

## Chạy local

```sh
docker compose up -d --build redis api worker web
docker compose ps
```

Web mặc định `http://localhost:5173`, API `http://localhost:3000/api/v1`. Kiểm tra `/health/live` và `/health/ready`; readiness API không thay thế kiểm tra worker. Notification delivery, nhắc hết hạn và trả hội thoại hết lease về hàng đợi chỉ chạy trong worker. Dùng `docker compose logs --tail=100 worker` và hàng đợi/trạng thái thao tác để chẩn đoán; không đưa key/token/password vào log.

Notification lưu durable intent và lease trong PostgreSQL. Worker khởi động lại có thể thử gửi lại khi lần trước vendor đã nhận nhưng chưa lưu được xác nhận; không coi trạng thái retry là bằng chứng vendor chưa nhận. Log `notification.delivery.failed` có notification/delivery ID, attempt và mã lỗi; `providerAcknowledged` cho biết worker đã quan sát receipt trước lỗi lưu xác nhận. Kiểm tra dead-letter/backlog trên console; không gửi lại thủ công khi chưa đối chiếu kết quả bên vendor. Lỗi Redis heartbeat được ghi riêng và không ngăn worker xử lý claim đã lấy từ PostgreSQL.

Phiên hỗ trợ có lease 120 giây và heartbeat 30 giây khi tab đang hiển thị. Tab ẩn ngừng heartbeat; khi quay lại, console xác minh quyền rồi mới mở form. Worker trả phiên hết hạn về hàng đợi mỗi 30 giây khi đang hoạt động. Nếu kết nối tạm lỗi, nội dung chưa gửi vẫn giữ lại; dùng Làm mới để xác minh phiên. Khi quyền đã chuyển cho người khác, phiên cũ không được gửi, đóng hoặc trả hội thoại.

Sau khi Redis restart, client tự kết nối lại với backoff tối đa 2 giây; từng command vẫn chỉ retry một lần. Worker nhận sự kiện kết nối sẵn sàng để đăng ký lại lịch quét notification và quét nhắc hết hạn/ghi heartbeat. Theo dõi `notification.poller.ready`, `notification.poller.restore.failed` và trạng thái worker trên console. PostgreSQL giữ các kết quả SENT, DEAD_LETTER và lịch retry khi queue Redis mất dữ liệu. Nếu nạp lại dữ liệu vào Redis đang chạy mà không ngắt kết nối, khởi động lại worker sau restore để đăng ký lại poller; không dùng FLUSHDB trên môi trường vận hành như cách sửa lỗi.

Khôi phục backup Redis không mở lại receipt nhận key đã ACK hoặc kéo dài cửa sổ retry đã hết trong PostgreSQL. Envelope chưa ACK bị mất thì API không tái tạo secret từ receipt metadata; dùng quy trình khôi phục key nếu không thể lấy lại envelope hợp lệ trong thời hạn. Không lưu dump hoặc key thật trong source/log.

Mobile: cấu hình `mobile/.env` theo mẫu rồi chạy `corepack pnpm --dir mobile start`. Android emulator dùng `EXPO_PUBLIC_API_URL=http://10.0.2.2:3000/api/v1`; điện thoại thật cần địa chỉ HTTPS hoặc mạng phát triển truy cập được. Đăng nhập native chỉ nhận CUSTOMER, refresh token và mã đã nhận lưu trong SecureStore theo tài khoản. Đăng xuất xóa các mã/receipt được ứng dụng hiện tại quản lý. Mở app từ thanh toán/thông báo luôn đọc lại API; URL return không xác nhận tiền.

`mobile/patches/decode-uri-component@0.5.1.patch` giữ thuật toán decoder đã vá bảo mật và đổi export sang CommonJS để tương thích `query-string` 7 của navigation. pnpm áp dụng patch qua `patchedDependencies`; Docker cần copy patch trước frozen install. Không bỏ patch để làm install xanh: chỉ gỡ khi dependency phía gọi hỗ trợ export upstream và regression URL/navigation, export, dependency audit đều đạt.

Để build Android manager, cần JDK 17, Android SDK 36 và NDK mà Expo prebuild chọn. Đặt `ANDROID_HOME` và `ANDROID_SDK_ROOT` cùng trỏ tới SDK đã cài, thêm platform-tools vào `PATH`. Expo gọi `pnpm` trong tiến trình con: bảo đảm `pnpm --version` chạy được (có thể dùng `corepack enable` hoặc `corepack enable --install-directory <thư-mục-tools>` rồi thêm thư mục đó vào `PATH`). Trong `mobile/`, chạy:

```sh
corepack pnpm exec expo prebuild --platform android --no-install
cd android
./gradlew :app:assembleRelease --max-workers=2
```

Windows dùng `gradlew.bat`. `mobile/pnpm-workspace.yaml` chọn `nodeLinker: hoisted` để đường dẫn CMake/codegen không vượt giới hạn công cụ Windows. Nếu thư mục `android/` cũ được sinh bằng layout isolated, sinh lại trong checkout build riêng bằng `expo prebuild --clean --platform android --no-install`; `--clean` xóa native project đã sinh, nên phải giữ lại mọi chỉnh sửa native cần thiết trước. APK release ở `android/app/build/outputs/apk/release/app-release.apk`, yêu cầu API HTTPS. Bản debug dùng cho API HTTP local và thường cần Metro; build APK thành công chưa chứng minh login, SecureStore, push hay thanh toán đã chạy đúng trên thiết bị. Tham khảo [Expo native generation](https://docs.expo.dev/workflow/continuous-native-generation/) và [pnpm với Expo](https://docs.expo.dev/guides/monorepos/).

## Kiểm tra hợp đồng và build

```sh
corepack pnpm --dir backend lint
corepack pnpm --dir backend typecheck
corepack pnpm --dir backend openapi:check
corepack pnpm --dir frontend build
corepack pnpm --dir mobile typecheck
```

Sau đổi API: sinh `backend` OpenAPI, sao chép sang `frontend/openapi/` và `mobile/openapi/`, chạy `openapi:generate` của mỗi client; không sửa generated types bằng tay. Bộ unit/integration/browser cùng fixtures nằm trong workspace review tại `tests/emukey/`; CI workspace chạy chúng với PostgreSQL/Redis disposable, không trỏ vào database vận hành.

## CI/CD cho VPS `emukey.app`

Workflow **CI** chạy các kiểm tra hiện có trên pull request và khi cập nhật `main` hoặc `ChinhLe`. Khi bật triển khai, push vào `main` hoặc chạy **Actions → CI → Run workflow** trên `main` sẽ đưa đúng commit đã qua CI lên VPS. API, worker và web được build từ commit đó ngay trên VPS. Redis và database Neon hiện có tiếp tục được sử dụng.

### Thiết lập một lần

1. Chuẩn bị stack đang chạy trong `/srv/emukey` với `docker-compose.yml`, `backend/.env` và `/etc/emukey/compose.vps.yml`. Từ tài khoản SSH dùng để triển khai, kiểm tra `git fetch origin`, `docker compose version` và quyền đọc các file cấu hình VPS. Nếu repo private, cấp cho checkout trên VPS quyền đọc repo bằng deploy key GitHub riêng.
2. Tạo một cặp SSH key riêng cho runner trên máy quản trị. Đặt **public key** vào `~/.ssh/authorized_keys` của tài khoản sẽ chạy triển khai trên VPS. Dùng VPS console đáng tin cậy để đọc public host key bằng `cat /etc/ssh/ssh_host_ed25519_key.pub`. Dòng `known_hosts` phải có dạng `HOST ssh-ed25519 KEY` hoặc `[HOST]:PORT ssh-ed25519 KEY` nếu cổng khác `22`. Dùng địa chỉ SSH trực tiếp của VPS, ví dụ IPv4 quản trị. Runner GitHub phải kết nối được cổng SSH.
3. Trên GitHub, vào **Settings → Secrets and variables → Actions → Variables** và tạo **repository variables** `VPS_HOST`, `VPS_SSH_USER`, cùng `VPS_SSH_PORT` nếu dùng cổng khác `22`. Với GitHub Environment `production`, cũng có thể đặt thông tin SSH ở cấp environment, trừ `VPS_DEPLOY_ENABLED` dùng ở cấp repo để điều khiển job.
4. Tạo secrets `VPS_SSH_KEY` chứa **private key của runner** và `VPS_SSH_KNOWN_HOSTS` chứa dòng đã đối chiếu ở bước 2. Ưu tiên **Settings → Environments → production** và giới hạn triển khai từ `main` nếu gói GitHub hỗ trợ. Nếu dùng secrets cấp repo, chỉ cấp quyền sửa workflow cho người vận hành đáng tin cậy. Giữ thông tin Neon, SePay và các dịch vụ trong `/etc/emukey/backend.env` trên VPS.
5. Tạo repository variable **`VPS_DEPLOY_ENABLED`** với giá trị **`true`**. Chạy workflow **CI** trên `main` và theo dõi job **Deploy production VPS** từ màn hình Actions. Muốn tạm dừng CD, đặt biến thành `false`.

Tham khảo [GitHub deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) và [Docker Compose up](https://docs.docker.com/reference/cli/docker/compose/up/).

### Kiểm tra bản phát hành và quay lại

Job giữ khóa triển khai trên VPS để mỗi lần chỉ có một bản cập nhật. Trước khi thay container, job build image, xác minh hash điều khoản đã duyệt, chạy `db:verify` ở chế độ đọc và kiểm tra Caddy. Job tạo lại riêng các container API, worker và web, rồi đối chiếu image ID đang chạy, kiểm tra API công khai, trang web và trạng thái worker. Nếu có lỗi sau khi bắt đầu cập nhật, job thử khôi phục commit trước và các image chạy trước đó, rồi báo lỗi trên Actions để bạn kiểm tra log. Log cũng cho biết nếu việc khôi phục chưa đạt readiness hoặc còn chạy sai image.

Pipeline dùng lại cấu hình và volume của stack hiện tại. Nếu phát hành cần thay đổi schema, chuẩn bị và kiểm chứng riêng theo mục [Database có dữ liệu và thay đổi cấu trúc](#database-có-dữ-liệu-và-thay-đổi-cấu-trúc). Sau phát hành đầu tiên, dùng SePay Sandbox để kiểm chứng một giao dịch và callback qua Cloudflare.

## Phát hành và bàn giao cho nhà cung cấp




Backup `ACTIVATION_ENVELOPE_KEY` cùng chính sách bảo vệ database: biến này mã hóa cả key material và token tích hợp. `secrets:rotate:dev` chỉ đổi JWT/session secret, giữ nguyên khóa lưu trữ. Đổi khóa lưu trữ cần quy trình giải mã/mã hóa lại ciphertext có kiểm chứng; không thay giá trị trực tiếp trong `.env`.

`PROVIDER_HANDOFF_ENABLED=true` là mặc định cho đơn mua mới. Provider lưu endpoint/token, xác nhận ủy quyền, kiểm tra kết nối và bật tiếp nhận trong tab Tích hợp trước khi bán. Trên VPS demo, `docker-compose.provider-demo.yml` chạy hệ thống nhà cung cấp độc lập, dùng database riêng và nhận bàn giao qua HTTPS. Sau khi nhận biên nhận, chi tiết đơn tự hiện **Đã kích hoạt** và cho sao chép mã. Trang **Kiểm tra bản quyền** tại `/provider-demo/activate` dùng để đối chiếu bản quyền đã lưu.

Worker bàn giao dùng PostgreSQL outbox và BullMQ poller. Key ciphertext lưu bền vững với AES-GCM, dùng secret cấu hình `ACTIVATION_ENVELOPE_KEY`; giữ backup khóa này an toàn cùng chính sách dữ liệu. Không thay secret đó khi chưa di chuyển ciphertext cũ có kiểm chứng.

Token kết nối là credential máy chủ nhà cung cấp chấp nhận; EmuKey mã hóa khi lưu, chỉ gửi trong Authorization qua HTTPS. URL được kiểm tra DNS/SSRF và không theo redirect. `PROVIDER_TEST_ORIGIN` chỉ dành loopback origin chính xác trong môi trường test/development, bị cấm trong production.

Nhà cung cấp phải lưu receipt idempotent trước ACK. Thời hạn/quyền lợi được gửi bằng snapshot đầy đủ có revision tăng dần; ứng dụng của bên bán kiểm tra whitelist tại máy chủ của họ. EmuKey không cung cấp activation/entitlement cho license mới. Buyer nhận key sau ACK hiện hành và xác nhận đã lưu như trước.

Đổi cấu hình đưa công việc đang chờ về lỗi cấu hình để xử lý; probe/bật cấu hình mới rồi gửi lại có lý do. Khi rollback, dừng checkout mới/worker và giữ dữ liệu outbox/ciphertext; không xóa dữ liệu hoặc coi key đã giao là chưa tồn tại.
# AI Assistant: nâng cấp và vận hành

Luồng Gemini hiểu câu hỏi theo ngữ nghĩa trước khi truy xuất: chuyển cách gọi tự nhiên, viết tắt/không dấu/lỗi gõ và câu tiếp nối thành intent, truy vấn tìm kiếm, điều kiện và tham chiếu có cấu trúc. Backend lấy ứng viên Catalog bằng tên đã đối chiếu hoặc embedding, rồi Gemini chọn nguồn liên quan trong danh sách ID được phép. Không buộc khách gõ đúng tên đầy đủ hoặc một mẫu câu. Khi cách gọi vẫn mơ hồ, trợ lý hỏi lại; lỗi provider được báo riêng. Giá/thiết bị/thời hạn/nhà cung cấp luôn dựng từ dữ liệu công bố, không lấy giá trị do mô hình tự tạo.

AI dùng Catalog công khai và tài liệu Knowledge `READY`/hiện hành. Khách có phiên Redis hết hạn sau 30 phút; Customer dùng Conversation/Message hiện có. Việc chuyển nhân viên chỉ thực hiện khi người dùng bấm xác nhận. AI dừng khi hội thoại đã vào hàng đợi Support.

Tại thư mục `backend`, dùng tài khoản bảo trì được phép cài extension `vector`, tạo view/table và role để chạy nâng cấp bổ sung, giữ nguyên dữ liệu hiện có:

```powershell
corepack pnpm build
corepack pnpm ai:catalog:index --upgrade-only
```

SQL nâng cấp được lấy từ vùng `emukey:ai-retrieval` trong `database/schema.sql`; không chạy lại trình khởi tạo database cho mục đích nâng cấp AI. Cấp membership `emukey_ai_reader` cho login của `AI_RETRIEVAL_DATABASE_URL` (hoặc `DATABASE_URL` nếu dùng mặc định), ví dụ `GRANT emukey_ai_reader TO your_inference_login;`. Reader chỉ có quyền SELECT trên ba view công khai; adapter luôn mở transaction `READ ONLY` và `SET LOCAL ROLE`, tương thích transaction pooler. Một login riêng cho `AI_RETRIEVAL_DATABASE_URL` giúp tách credentials khỏi trusted conversation/indexing services.

```powershell
corepack pnpm ai:catalog:index
corepack pnpm ai:catalog:index --status
```

Đặt `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_EMBEDDING_MODEL` (mặc định `gemini-embedding-001`) và `GEMINI_EMBEDDING_DIMENSIONS` (mặc định `768`) trong cấu hình runtime. Worker kiểm tra thay đổi mỗi phút; chỉ embed lại nội dung có hash thay đổi và thử lại ở lần kiểm tra tiếp theo khi provider lỗi. Truy vấn luôn đối chiếu publication/hash/model/dimensions hiện tại, có fallback lexical được ghi log rõ ràng. Sau khi đổi model hoặc dimensions, chạy backfill và kiểm tra `--status` trước khi dựa vào tìm kiếm ngữ nghĩa.

API mới: `POST /api/v1/public/assistant/ask` nhận `question`, UUID `clientMessageId`, và `sessionId` do server cấp ở lượt trước. Endpoint Customer hiện có được mở rộng metadata `intent`, `outcome`, `catalogSources`, `recommendations`. Giá và card được dựng từ dữ liệu backend; hướng dẫn kỹ thuật chỉ trả đoạn trích đã xác minh, không tự thêm bước. Retry giữ nguyên intent nhưng sẽ trả `AI_SOURCES_CHANGED` nếu nguồn cũ không còn hợp lệ.

Kiểm thử Gemini thật là opt-in qua `EMUKEY_TEST_REAL_EMBEDDINGS=1` và `EMUKEY_TEST_REAL_AI=1`; chỉ dùng dữ liệu kiểm thử trong container biệt lập. Kiểm thử giao diện dùng API mô phỏng được ghi nhãn riêng.

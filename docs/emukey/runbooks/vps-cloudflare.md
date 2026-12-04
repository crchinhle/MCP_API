# Triển khai EmuKey lên VPS qua Cloudflare

Hướng dẫn dùng Ubuntu 24.04 LTS, Docker Compose, một VPS và một tên miền. Ví dụ dùng `example.com`, IP `203.0.113.10`, thư mục repo `/srv/emukey` và cấu hình VPS `/etc/emukey`. Thay tên miền, IP và URL Git bằng giá trị của bạn. Nếu dùng `app.tenmien.vn`, hãy thêm zone `tenmien.vn` vào Cloudflare, tạo bản ghi `app`, rồi dùng `app.tenmien.vn` ở toàn bộ cấu hình HTTPS, EmuKey và SePay.

```text
Trình duyệt ── HTTPS ──┐
SePay ──────── HTTPS ──┴─ Cloudflare ── HTTPS ── Caddy trên VPS
                                                 ├─ /        → React
                                                 └─ /api/*   → NestJS :3000
                                                               ├─ PostgreSQL
                                                               └─ Redis ↔ Worker
```

**Kết luận về IPN.** EmuKey có sẵn tuyến `POST https://example.com/api/v1/payments/ipn`. SePay có thể gửi IPN qua Cloudflare nếu HTTPS hoạt động, request tới NestJS và header `X-Secret-Key` khớp. Web đọc trạng thái đơn từ API sau khi backend đối soát. Phần [kiểm thử IPN](#7-kiểm-thử-ipn-và-đối-soát-trên-web) hướng dẫn cách xác nhận trên tên miền thật. Chưa có kết quả kiểm thử với VPS, tên miền và merchant thực tế của bạn.

## 1. Chuẩn bị VPS và lấy mã nguồn

1. Tạo VPS có IPv4 công khai tĩnh. Nếu build cả hai image trên VPS, có thể bắt đầu với 2 vCPU, 4 GB RAM và theo dõi RAM, dung lượng đĩa khi build. Xác nhận có quyền quản lý nameserver tại nơi mua tên miền và quyền cấu hình Cổng thanh toán SePay.
2. Đăng nhập bằng SSH key với tài khoản có `sudo`. Trong firewall của nhà cung cấp VPS, cho phép TCP `22` từ IP quản trị và TCP `80`, `443` cho web. Giữ một phiên SSH đang mở khi đổi firewall. Chặn inbound `3000`, `5173`, `5432`, `6379`. Docker có thể định tuyến cổng publish qua các quy tắc UFW, vì vậy Compose dưới đây bỏ hẳn các cổng nội bộ. [Docker Engine trên Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
3. Cài Docker từ kho APT chính thức. Nếu VPS đã chạy Docker hoặc dịch vụ khác, kiểm tra cấu hình và cổng đang dùng trước khi thay đổi. [Hướng dẫn cài đặt chính thức](https://docs.docker.com/engine/install/ubuntu/)

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git dnsutils openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker compose version
sudo ss -ltnp
```

4. Clone repo bằng tài khoản triển khai. Với repo private, dùng deploy key chỉ đọc. Checkout tag hoặc SHA đã kiểm tra trước khi build.

```bash
sudo install -d -m 0750 -o "$(id -un)" -g "$(id -gn)" /srv/emukey
git clone '<URL_GIT_CUA_REPO>' /srv/emukey
cd /srv/emukey
git switch --detach '<TAG_HOAC_COMMIT_SHA>'
git rev-parse HEAD
test -f EmuKey/docker-compose.yml
```

Các lệnh dùng repo có thư mục `EmuKey/`. Nếu clone trực tiếp repo sản phẩm và thấy `docker-compose.yml`, `backend/`, `frontend/` ngay ở thư mục gốc, đổi đường dẫn `/srv/emukey/EmuKey` thành thư mục thực tế.

## 2. Kết nối tên miền với Cloudflare

1. Trong Cloudflare, thêm tên miền gốc. Đối chiếu DNS được nhập tự động với DNS cũ, nhất là MX và TXT dùng cho email, SPF, DKIM, DMARC và xác minh dịch vụ. Nếu DNSSEC đang bật tại DNS cũ, xử lý DS theo hướng dẫn Cloudflare trước khi đổi nameserver và bật lại sau khi zone hoạt động. [Cloudflare Full setup](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/)
2. Tại nơi mua tên miền, thay nameserver cũ bằng đúng hai nameserver Cloudflare cấp. Đợi trạng thái zone `Active` và kiểm tra bằng `dig +short NS example.com`.
3. Vào **DNS → Records**, thêm bản ghi `A` tên `@`, giá trị `203.0.113.10`, proxy **Proxied**, TTL **Auto**. Nếu dùng subdomain ứng dụng, tạo bản ghi `A` với tên subdomain tương ứng. Chỉ giữ bản ghi `AAAA` ở hostname ứng dụng khi origin thực sự có IPv6 và đã kiểm tra cấu hình. Thiết lập này dùng một hostname cho cả frontend và `/api/v1`. Nếu cần `www`, cấu hình riêng DNS, HTTPS và redirect về hostname chính. Đăng ký IPN trực tiếp trên hostname chính để tránh redirect.
4. Đợi chứng chỉ edge trong **SSL/TLS → Edge Certificates** có trạng thái `Active`. Khi origin đã chạy ở bước 5, chọn **SSL/TLS → Overview → Full (strict)**. Nếu zone có các website khác, kiểm tra ảnh hưởng của thay đổi SSL/TLS cấp zone lên các origin đó. [Cloudflare Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/)

## 3. Cấp chứng chỉ origin và tạo Compose cho VPS

Trong Cloudflare, vào **SSL/TLS → Origin Server → Create Certificate**. Chọn hostname ứng dụng, xuất chứng chỉ và private key dạng PEM. Lưu hai tệp trên VPS với quyền chỉ root đọc. Giữ DNS ở chế độ **Proxied** khi dùng Origin CA vì trình duyệt thông thường không tin CA này khi kết nối trực tiếp. Lên lịch thay chứng chỉ trước ngày hết hạn. [Cloudflare Origin CA](https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/) · [Caddy TLS](https://caddyserver.com/docs/caddyfile/directives/tls)

```bash
sudo install -d -m 0700 /etc/emukey /etc/emukey/tls
sudoedit /etc/emukey/tls/origin.pem
sudoedit /etc/emukey/tls/origin.key
sudo chmod 0600 /etc/emukey/tls/origin.pem /etc/emukey/tls/origin.key
sudo openssl x509 -in /etc/emukey/tls/origin.pem -noout -dates -ext subjectAltName
```

Tạo `/etc/emukey/compose.vps.yml` bằng `sudoedit` với nội dung sau. Override giữ các image build, healthcheck và routing của repo. `!reset` bỏ các cổng publish nội bộ, `!override` thay danh sách cổng web bằng `80` và `443`. Dùng Compose từ 2.24.4 trở lên. PostgreSQL 16 đi kèm pgvector vì schema hiện tại tạo `pgcrypto`, `citext` và `vector`. [Compose merge và override](https://docs.docker.com/reference/compose-file/merge/) · [Image pgvector](https://github.com/pgvector/pgvector#docker)

```yaml
services:
  postgres:
    image: pgvector/pgvector:0.8.7-pg16-trixie
    restart: unless-stopped
    env_file: /etc/emukey/postgres.env
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres -d emukey"]
      interval: 5s
      timeout: 5s
      retries: 20
    volumes:
      - postgres-data:/var/lib/postgresql/data

  redis:
    restart: unless-stopped
    ports: !reset []

  api:
    ports: !reset []
    depends_on:
      postgres:
        condition: service_healthy

  worker:
    depends_on:
      postgres:
        condition: service_healthy

  web:
    restart: unless-stopped
    environment:
      EMUKEY_DOMAIN: example.com
    ports: !override
      - "80:80"
      - "443:443"
    volumes:
      - /etc/emukey/Caddyfile:/etc/caddy/Caddyfile:ro
      - /etc/emukey/tls:/etc/caddy/tls:ro

volumes:
  postgres-data:
```

Sao chép Caddyfile từ đúng bản release. Thêm dòng `tls` ngay sau dòng đầu `{$EMUKEY_DOMAIN:localhost} {`. Giữ `handle /api/*` và `reverse_proxy api:3000` để NestJS nhận nguyên đường dẫn IPN. Giữ cả rule upload và fallback SPA để các màn hình React mở được khi truy cập bằng URL trực tiếp.

```bash
sudo install -m 0644 /srv/emukey/EmuKey/frontend/Caddyfile /etc/emukey/Caddyfile
sudoedit /etc/emukey/Caddyfile
```

```caddyfile
    tls /etc/caddy/tls/origin.pem /etc/caddy/tls/origin.key
```

## 4. Thiết lập biến môi trường và khởi tạo dữ liệu

Tạo `/etc/emukey/postgres.env` với quyền `0600`. Dùng `openssl rand -hex 32` để tạo từng giá trị ngẫu nhiên riêng cho mật khẩu quản trị DB, mật khẩu `emukey_app`, `JWT_SECRET` và `ACTIVATION_ENVELOPE_KEY`. Lưu chúng trong trình quản lý bí mật. Mật khẩu hex dùng được trực tiếp trong URL kết nối PostgreSQL.

```bash
sudo touch /etc/emukey/postgres.env
sudo chmod 0600 /etc/emukey/postgres.env
sudoedit /etc/emukey/postgres.env
```

```dotenv
POSTGRES_USER=postgres
POSTGRES_DB=emukey
POSTGRES_PASSWORD=THAY_BANG_MAT_KHAU_HEX_QUAN_TRI_DB
```

Tạo file môi trường backend từ mẫu. Link giúp Compose nạp đúng vị trí, còn bí mật nằm ngoài repo. Nếu checkout đã có `backend/.env`, kiểm tra nội dung và quyền trước khi chuyển sang cấu hình mới.

```bash
sudo install -m 0600 /srv/emukey/EmuKey/backend/.env.example /etc/emukey/backend.env
sudo ln -s /etc/emukey/backend.env /srv/emukey/EmuKey/backend/.env
sudoedit /etc/emukey/backend.env
```

Chỉnh các giá trị tương ứng trong mẫu. Giữ nguyên tên biến, bỏ các giá trị mẫu và dùng đúng bộ thông tin của từng môi trường.

```dotenv
NODE_ENV=production
DATABASE_URL=postgresql://emukey_app:MAT_KHAU_HEX_CUA_APP@postgres:5432/emukey
CORS_ORIGINS=https://example.com
WEB_APP_URL=https://example.com
JWT_SECRET=GIA_TRI_NGAU_NHIEN_RIENG
ACTIVATION_ENVELOPE_KEY=GIA_TRI_HEX_64_KY_TU_RIENG
PAYMENT_ADAPTER=sepay
SEPAY_ENV=sandbox
SEPAY_MERCHANT_ID=MERCHANT_ID_SANDBOX
SEPAY_SECRET_KEY=MERCHANT_SECRET_KEY_SANDBOX
SEPAY_SANDBOX_CLOCK_OFFSET_SECONDS=0
SEPAY_SANDBOX_RECEIPT_TIMING=false
STORAGE_ADAPTER=cloudinary
TRUST_PROXY_CIDRS=
SERVICE_TERMS_VERSION=PHIEN_BAN_DA_DUYET
SERVICE_TERMS_APPROVED_SHA256=SHA256_CUA_FILE_DA_DUYET
```

- `NODE_ENV=production` vẫn dùng được với `SEPAY_ENV=sandbox`. Dùng hostname, DB và bộ thông tin riêng cho staging. Khi chuyển LIVE, dùng `SEPAY_ENV=production` và merchant LIVE. `WEB_APP_URL` tạo link quay về sau checkout, `CORS_ORIGINS` là origin trình duyệt, còn địa chỉ IPN được lưu riêng ở SePay.
- Điền các khóa Cloudinary, Brevo (sender đã xác minh), Gemini và FCM theo `backend/.env.example`. Repo yêu cầu blockchain Sepolia với chain ID `11155111`, contract và block triển khai khớp nhau, RPC HTTPS và ví relayer có Sepolia ETH. `EVM_RPC_FALLBACK_HTTP_URL` nếu cần đổi phải đặt trong môi trường nội suy Compose hoặc `EmuKey/.env`, vì Compose gốc ghi đè biến này khi chạy container. Compose cũng tự đặt `PORT=3000` và `REDIS_URL=redis://redis:6379` cho API và worker.
- Điều khoản cần được phê duyệt trước khi chạy production. Tính hash của đúng bản `backend/config/service-terms.md` được đưa vào image bằng `sha256sum /srv/emukey/EmuKey/backend/config/service-terms.md`. Giữ `PROVIDER_TEST_ORIGIN` rỗng.
- Mặc định API bỏ qua forwarded headers từ proxy. Những tính năng giới hạn theo IP có thể chia sẻ hạn mức qua địa chỉ Caddy. Trước khi mở cho nhiều người dùng, kiểm thử các giới hạn này và cấu hình chuỗi proxy tin cậy dựa trên mạng triển khai. Chỉ chấp nhận IP thực được chuyển tiếp qua ingress đã xác thực. Khi giới hạn origin về Cloudflare, dùng danh sách IP chính thức và kiểm tra cả IPv4 lẫn IPv6. [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) · [Cloudflare IP ranges](https://www.cloudflare.com/ips/)

Dùng hàm `dc` trong Bash để mọi lệnh dùng đúng hai file Compose. Chạy lại khai báo hàm khi mở phiên SSH mới. `config --quiet` kiểm tra cấu hình mà không in bí mật.

```bash
dc() {
  sudo docker compose --project-directory /srv/emukey/EmuKey \
    -f /srv/emukey/EmuKey/docker-compose.yml \
    -f /etc/emukey/compose.vps.yml "$@"
}

dc config --quiet
dc up -d --wait postgres redis
dc build api worker web
dc --profile maintenance build database-initialize
```

### 4.1. Áp schema cho PostgreSQL mới

Chạy phần này một lần cho DB mới, trước khi khởi động `api` và `worker`. Repo chỉ có schema khởi tạo và schema này có `DROP SCHEMA public CASCADE`. Database đã có dữ liệu cần quy trình nâng cấp riêng. Lệnh dưới dùng initializer có kiểm tra DB còn trống, đưa quyền quản trị vào đúng container bảo trì và giữ `NODE_ENV=production` cho ứng dụng. Khi được hỏi, nhập mật khẩu quản trị DB dạng hex đã lưu ở trên.

```bash
(
  read -rsp 'Mat khau postgres bootstrap: ' BOOTSTRAP_PASSWORD
  printf '\n'
  printf '%s\n' "$BOOTSTRAP_PASSWORD" | dc --profile maintenance run --rm -T --no-deps \
    -e NODE_ENV=development --entrypoint sh database-initialize -ec '
      IFS= read -r password
      export DATABASE_URL="postgresql://postgres:${password}@postgres:5432/emukey"
      exec node dist/entrypoints/database/initialize.js
    '
)
```

Sau đó tạo tài khoản DB của ứng dụng. Trong lệnh `\password`, nhập hai lần mật khẩu `emukey_app` đã đặt ở `DATABASE_URL`. Quyền đọc AI được cấp vì repo chạy truy vấn AI dưới role `emukey_ai_reader`.

```bash
dc exec postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d emukey
```

```sql
CREATE ROLE emukey_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
\password emukey_app
GRANT CONNECT ON DATABASE emukey TO emukey_app;
GRANT USAGE ON SCHEMA public TO emukey_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO emukey_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO emukey_app;
GRANT emukey_ai_reader TO emukey_app;
\q
```

```bash
dc run --rm --no-deps api node dist/entrypoints/database/verify.js
```

### 4.2. Chuẩn bị tài khoản và dữ liệu để bán hàng

DB mới không có admin, nhà cung cấp hay sản phẩm. Repo chỉ cung cấp lệnh seed cho phát triển. Nếu chuyển hệ thống đang chạy, khôi phục DB và giữ thông tin mã hóa cần thiết theo quy trình phục hồi. Với hệ thống mới, người sở hữu cần cấp tài khoản `SYSTEM_ADMIN` đầu tiên. Cách bên dưới là thao tác bootstrap thủ công, chỉ chạy trên DB mới được phép quản trị. Sau đó dùng giao diện admin để mời nhà cung cấp, cấu hình tích hợp giao key và chuẩn bị sản phẩm/gói đã xuất bản. Dùng tài khoản khách hàng riêng, đã xác minh email, cho bài thử SePay.

Trên VPS, sinh hash Argon2 từ mật khẩu admin riêng, đủ mạnh, bằng image backend. Cất mật khẩu vào trình quản lý bí mật. Chép dòng hash vào phiên `psql` khi được hỏi.

```bash
(
  read -rsp 'Mat khau admin EmuKey: ' EMUKEY_ADMIN_PASSWORD
  printf '\n'
  printf '%s' "$EMUKEY_ADMIN_PASSWORD" | dc run --rm -T --no-deps api \
    node -e 'const fs = require("node:fs"); const argon2 = require("argon2"); argon2.hash(fs.readFileSync(0)).then(console.log).catch(() => process.exit(1));'
)
dc exec postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d emukey
```

```sql
\prompt 'Email admin: ' admin_email
\prompt 'Hash Argon2: ' admin_hash
INSERT INTO public.users (email, password_hash, display_name, role, status)
VALUES (:'admin_email', :'admin_hash', 'EmuKey Administrator', 'SYSTEM_ADMIN', 'ACTIVE')
RETURNING id, email, role, status;
\q
```

## 5. Khởi động và kiểm tra HTTPS, web, API

```bash
dc run --rm --no-deps web caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
dc up -d --wait
dc ps
dc logs --tail=100 api worker web
```

Trong `dc ps`, chỉ `web` được publish `80` và `443`. Bật **Full (strict)** ở Cloudflare sau khi Caddy phục vụ chứng chỉ origin. Có thể bật **Always Use HTTPS** để chuyển khách truy cập từ HTTP sang HTTPS. Đặt Cache Rule **Bypass cache** cho `/api/*` của hostname ứng dụng nếu zone có quy tắc cache toàn bộ, rồi kiểm tra API đăng nhập, đơn hàng và thanh toán đi thẳng về origin. [Cloudflare Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/)

```bash
dig +short NS example.com
dig +short A example.com
curl -fsSI https://example.com/
curl -fsS https://example.com/api/v1/health/ready
```

`dig` có thể trả IP Cloudflare khi bật proxy. Health phải trả HTTP `200` và JSON. Trên trình duyệt, kiểm tra mở trang, đăng nhập, tải lại trên một đường dẫn React như `/buyer/orders` và xem tab Network để xác nhận request dùng `https://example.com/api/v1/...`. Nếu health chưa sẵn sàng, xem log `api`, `worker` và trạng thái PostgreSQL, Redis, RPC trước khi cấu hình SePay.

## 6. Cấu hình Cổng thanh toán SePay

1. Dùng merchant **Cổng thanh toán**, chọn **Test mode** tương ứng với `SEPAY_ENV=sandbox`. Vào **Cổng thanh toán → Cấu hình → IPN** và lưu URL `https://example.com/api/v1/payments/ipn`. Nhập URL HTTPS cuối cùng, đúng path. Chọn xác thực **`SECRET_KEY`** để SePay gửi `X-Secret-Key`. [Tài liệu IPN Cổng thanh toán](https://developer.sepay.vn/vi/cong-thanh-toan/IPN)
2. **Điểm cần kiểm tra trước LIVE.** SePay có hai khóa độc lập. Merchant Secret Key ký checkout, IPN Secret Key được gửi kèm callback. Adapter hiện tại dùng duy nhất `SEPAY_SECRET_KEY` cho cả SDK và xác thực IPN. Với code này, thử đặt khóa ở tab IPN trùng Merchant Secret Key của **cùng** môi trường, nếu portal cho phép. Nếu hai khóa khác nhau, checkout vẫn có thể chạy nhưng backend trả `401` cho IPN. Nếu portal hoặc quy trình quản lý bí mật yêu cầu tách khóa, cần cập nhật adapter để có một biến IPN riêng trước khi bật thu tiền thật. [Hai loại khóa theo SePay](https://developer.sepay.vn/vi/cong-thanh-toan/IPN#secret-key-c%E1%BB%A7a-%C4%91%C6%A1n-v%E1%BB%8B-b%C3%A1n-h%C3%A0ng-v%C3%A0-c%C3%A1ch-t%E1%BA%A1o-l%E1%BA%A1i) · [Adapter trong repo](../../../EmuKey/backend/src/modules/commerce-payment/infrastructure/sepay-payment.gateway.ts)
3. Bảo đảm IPN không bị Cloudflare Access yêu cầu đăng nhập, CAPTCHA, Managed Challenge hoặc rate limit chặn. Chỉ sửa rule đang cản request. Với WAF hoặc Super Bot Fight Mode có hỗ trợ ngoại lệ, giới hạn theo hostname, path và phương thức như dưới đây. Bot Fight Mode gói Free không hỗ trợ `Skip` bằng custom rule. Nếu Security Events xác nhận tính năng này chặn SePay, đánh giá cấu hình Bot Fight Mode của zone. Giữ xác thực bằng secret ở backend. [Cloudflare Skip](https://developers.cloudflare.com/waf/custom-rules/skip/options/) · [Cloudflare Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/)

```text
(http.host eq "example.com" and
 http.request.uri.path eq "/api/v1/payments/ipn" and
 http.request.method eq "POST")
```

Nếu đã sửa biến môi trường sau khi container chạy, tạo lại container để nạp chúng.

```bash
dc up -d --wait --force-recreate api worker web
```

### Checkout VietQR ngay trên EmuKey

1. Giữ cấu hình Cổng thanh toán/IPN cho các phiên đã khởi tạo qua Cổng thanh toán. Để bật QR cho phiên mới trên web, thiết lập `SEPAY_QR_ENV` và nhóm `SEPAY_QR_*` theo [file môi trường mẫu](../../../EmuKey/backend/.env.example). `SEPAY_QR_BANK` là mã ngân hàng dùng khi tạo ảnh. `SEPAY_QR_WEBHOOK_GATEWAY` là tên ngân hàng trong trường `gateway` của webhook. Đặt `SEPAY_QR_ACCOUNT_NUMBER` trùng trường `accountNumber` của đúng tài khoản nhận. [Tài liệu payload webhook](https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook)
2. Trong SePay Webhooks, đăng ký `POST https://example.com/api/v1/payments/sepay-bank/webhook` cho tài khoản nhận và loại **Tiền vào**. Chọn xác thực **API Key**, dùng cùng giá trị với `SEPAY_QR_WEBHOOK_KEY`. Lọc theo mã thanh toán EmuKey. Với Live, cấu hình tiền tố `EMU`, hậu tố 16 ký tự, loại số và chữ. Dùng tiền tố `ET`, hậu tố 8 ký tự, loại số và chữ trong Test mode. [Cấu hình mã thanh toán](https://developer.sepay.vn/vi/sepay-webhooks/cau-hinh-ma-thanh-toan)
3. Để thử nút **Giả lập thanh toán**, chạy backend demo riêng với `NODE_ENV=development` hoặc `test` và `SEPAY_QR_ENV=sandbox`. Dùng PostgreSQL, Redis và tài khoản ngân hàng SePay Test mode riêng. Cài SePay CLI và đăng nhập bằng tài khoản chạy tiến trình API. Đặt `SEPAY_QR_SANDBOX_BANK_XID` theo XID tài khoản thử và `SEPAY_QR_SIMULATION_BUYER_IDS` theo danh sách UUID khách thử, phân cách bằng dấu phẩy. Image backend chuẩn dùng `NODE_ENV=production`. Chạy demo từ backend local có CLI đã đăng nhập. [SePay CLI Sandbox](https://developer.sepay.vn/vi/agents/cli/sandbox)
4. Tạo đơn, chấp nhận điều khoản và mở trang thanh toán. Bấm **Giả lập thanh toán**, kiểm tra webhook SePay trả HTTP `200` với `success: true`, rồi đối chiếu đơn `PAYMENT_ACCEPTED` và trạng thái cấp bản quyền. QR trong demo chỉ dùng để xem giao diện. Khi bật Live, dùng `SEPAY_QR_ENV=production` cùng `SEPAY_ENV=production` và tài khoản nhận hỗ trợ nội dung chuyển khoản theo mẫu `EMU`. [Mô phỏng giao dịch ngân hàng](https://developer.sepay.vn/vi/tien-ich-khac/test-mode/mo-phong-giao-dich)

## 7. Kiểm thử IPN và đối soát trên web

### 7.1. Kiểm tra tuyến công khai không dùng bí mật

Chạy từ máy bên ngoài VPS. Kỳ vọng HTTP `401` cùng mã JSON `INVALID_PAYMENT_SIGNATURE`. Kết quả đó xác nhận request thử đã đi qua DNS, HTTPS, Cloudflare và Caddy tới đúng controller. Đây mới là phép thử định tuyến của máy gọi `curl`. Chính request từ SePay ở bước tiếp theo mới xác nhận chính sách Cloudflare, secret và xử lý thanh toán thực tế.

```bash
curl --silent --show-error --include --max-time 20 \
  -X POST https://example.com/api/v1/payments/ipn \
  -H 'Content-Type: application/json' --data '{}'
```

### 7.2. Kiểm tra một đơn Sandbox từ đầu đến cuối

1. Trên web staging, dùng khách hàng đã xác minh email để tạo đơn mới cho sản phẩm/gói hợp lệ. Chấp nhận điều khoản, vào thanh toán và ghi mã đơn, mã checkout và thời gian thử.
2. Hoàn tất thanh toán mô phỏng tại cổng Sandbox. Mở lịch sử IPN của đơn trong SePay và kiểm tra callback `ORDER_PAID` đã gửi đến đúng hostname, đúng path và nhận HTTP `200`. Tra log API cùng thời điểm bằng `dc logs --since=15m api worker`. Khi chia sẻ bằng chứng, giữ mã đơn, mã giao dịch, `x-request-id` hoặc `cf-ray`, thời gian và kết quả. [SePay Sandbox](https://developer.sepay.vn/vi/cong-thanh-toan/sandbox)
3. Đối chiếu phản hồi `classification: MATCHED` nếu xem được response body, rồi xác nhận web có `PAYMENT_ACCEPTED` và lịch sử thanh toán ghi đúng số tiền. Hai số tiền trong payload phải khớp nhau, khớp đơn, cùng VND và mã `order_invoice_number` phải khớp checkout. Backend cũng kiểm tra loại sự kiện, trạng thái giao dịch và thời gian giao dịch. HTTP `200` có thể đi kèm `DUPLICATE`, `UNMATCHED` hoặc `AMOUNT_MISMATCH`. Những trường hợp cần xử lý phải đối chiếu trong màn hình rà soát thanh toán của System Admin.
4. Để kiểm tra IPN độc lập với trang kết quả, dùng một phiên khách hàng khác đã đăng nhập để theo dõi cùng đơn trong lúc thanh toán. Màn hình nhận trạng thái từ API kể cả khi trình duyệt thanh toán không quay lại web. URL `?sepay=success` chỉ báo lượt quay về. Sau `PAYMENT_ACCEPTED`, xem tiến trình cấp license riêng. Nếu thanh toán đã xác nhận nhưng license chưa có, kiểm tra worker, Sepolia và luồng bàn giao key của nhà cung cấp.
5. Trước khi thu tiền thật, chạy bài thử Sandbox đạt đủ các bước, rồi lặp lại bằng một giao dịch LIVE được phép với cấu hình LIVE. Ghi riêng kết quả SePay đã giao IPN, đơn đã `PAYMENT_ACCEPTED` và license đã được cấp. Nếu một môi trường còn đơn chờ, giữ endpoint và bộ khóa tương ứng cho tới khi đối soát xong.

### 7.3. Tra lỗi nhanh

| Triệu chứng | Kiểm tra |
| --- | --- |
| DNS chưa phân giải hoặc trỏ nhầm | Kiểm tra nameserver ở registrar, zone `Active`, bản ghi `A` và `AAAA` của hostname. |
| Cloudflare `521`, `522`, `525`, `526` | Kiểm tra firewall TCP `443`, `dc ps`, log Caddy, SAN, hạn chứng chỉ và chế độ Full (strict). |
| Redirect `301`/`302`/`308`, HTML challenge hoặc `403` | So sánh URL IPN với hostname HTTPS chính. Xem Cloudflare Security Events theo thời gian hoặc `cf-ray`, cùng ứng dụng Access và quy tắc redirect. |
| `404` hoặc trả `200` kèm HTML | Xem path/method và rule Caddy. Payload cần được POST đến `/api/v1/payments/ipn` và API upstream giữ nguyên path. |
| `401 INVALID_PAYMENT_SIGNATURE` do NestJS | Kiểm tra Auth Type, header `X-Secret-Key`, hai khóa SePay, môi trường merchant và việc recreate API. |
| `400 INVALID_PAYMENT_PAYLOAD` | Xem sự kiện có đến từ Cổng thanh toán và khớp format `ORDER_PAID` mà adapter nhận. Đối chiếu trạng thái `CAPTURED`/`APPROVED`, loại `PAYMENT`, VND, số tiền và thời gian. |
| `502` hoặc `503` | Kiểm tra Caddy → `api:3000`, readiness, log API, DB, Redis và RPC. |
| IPN `200` mà đơn vẫn chờ | Đối chiếu `classification`, mã checkout, lần thanh toán, giá, thời gian và trạng thái đơn. Xem giờ hệ thống bằng `timedatectl`. Không bù giờ Sandbox trên production hoặc sửa trực tiếp trạng thái thanh toán trong DB. |

### 7.4. Nhà cung cấp demo và trang kích hoạt

Luồng cũ trong `MCP_API` ở commit `0dd8d14` dùng receiver `tooling/emukey/fixtures/provider-license-server.mjs`. Bộ kiểm thử chạy nó với PostgreSQL riêng. Receiver lưu hash key và dữ liệu quyền lợi trong `provider_licenses`, lưu biên nhận theo delivery trong `provider_receipts`, rồi trả xác nhận. App Android trong `EmuKey/license-client-demo` gọi `POST /verify` để tra key theo sản phẩm.

Trên VPS, service `provider-demo` chạy bộ nhận từ `docker-compose.provider-demo.yml`. Các bước cấu hình chỉ dành cho người triển khai.

1. Dùng `/etc/emukey/provider-demo-providers` để chỉ định các nhà cung cấp demo, mỗi dòng một UUID thực tế từ `users.id`. UUID của **Dữ liệu Minh Tâm**, đơn vị sở hữu các sản phẩm Classroom Hub trên VPS demo, là `e83b1c0a-d09d-6f0a-7d2c-afc7ad989f40`. Đưa tất cả nhà cung cấp do VPS mô phỏng vào danh sách. Pipeline lấy danh mục của từng nhà cung cấp từ database EmuKey.

2. Tạo database độc lập `emukey_provider_demo` và lưu URL của nó trong `/etc/emukey/provider-demo.managed.env` với quyền `0600`. Ví dụ cho PostgreSQL từ xa:

   ```dotenv
   PROVIDER_DEMO_DATABASE_URL='postgresql://DEMO_USER:DEMO_PASSWORD@DEMO_DB_HOST/emukey_provider_demo?sslmode=verify-full'
   ```

   Nếu dùng PostgreSQL riêng trên cùng VPS, tạo `/etc/emukey/provider-demo-db.env` với `POSTGRES_DB=emukey_provider_demo`, `POSTGRES_USER=provider_demo` và `POSTGRES_PASSWORD` ngẫu nhiên. Đặt URL thành `postgresql://provider_demo:MAT_KHAU@provider-demo-db:5432/emukey_provider_demo`. Pipeline sẽ khởi động database với volume bền vững và cổng nội bộ.

3. Thêm nội dung `frontend/provider-demo.caddy` vào site `emukey.app` trong `/etc/emukey/Caddyfile`, trước khối `handle` mặc định. Từ `/srv/emukey`, kiểm tra và nạp cấu hình:

   ```bash
   cd /srv/emukey
   dc() { docker compose --project-name emukey -f docker-compose.yml -f /etc/emukey/compose.vps.yml "$@"; }
   dc exec -T web caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
   dc exec -T web caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
   ```

   Caddy nối đường dẫn `/provider-demo/receive`, `/provider-demo/activate` và `/provider-demo/verify` đến container. Cổng 4123 và database nằm phía trong.

   Chạy workflow deploy chứa bước tự thiết lập provider demo. Pipeline tạo token riêng cho từng nhà cung cấp, khởi động receiver, kiểm tra đường dẫn HTTPS, rồi lưu, xác minh và bật tích hợp ở EmuKey. Nhà cung cấp đủ điều kiện nếu thuộc danh sách và đang dùng URL demo cũ `http://127.0.0.1:4123/receive`, đã trỏ tới receiver của VPS, hoặc chưa có tích hợp. Những lần deploy sau tái sử dụng token đã lưu và cập nhật danh mục. Để thêm sản phẩm mới vào receiver, chạy lại deploy sau khi tạo sản phẩm. Người mua và nhà cung cấp demo có thể dùng luồng mua ngay sau khi pipeline báo kết nối đã được xác minh.

4. **Demo thành công.** Thử **Tiếp tục** với **Classroom Hub Business** và **Classroom Hub Starter**. Hoàn tất một đơn bằng Sandbox. Giữ trang kết quả thanh toán hoặc mở **Đơn hàng của tôi → Xem chi tiết**. Đợi đơn tự hiện **Đã kích hoạt**, sau đó bấm **Sao chép mã**. Worker chuyển bản quyền sau khi blockchain xác nhận. Đơn tự cập nhật khi nhà cung cấp đã lưu bản quyền và trả biên nhận.
5. **Đối chiếu sau khi đã lấy mã.** Xem **Đã bàn giao** và thời điểm nhận trong bảng **Bàn giao bản quyền** ở tab **Tích hợp**. Sau đó có thể mở `https://emukey.app/provider-demo/activate`, trang **Kiểm tra bản quyền**, và tra mã đúng sản phẩm. Trang này đọc dữ liệu đã lưu. Dùng mã tự bịa hoặc chọn sai sản phẩm để đối chiếu trường hợp bị từ chối. App Android cũng có thể dùng URL gốc `https://emukey.app/provider-demo` cùng UUID sản phẩm.
6. **Demo gián đoạn trên môi trường thử nghiệm.** Mở checkout khi receiver đang chạy, tạm dừng service `provider-demo`, rồi hoàn tất Sandbox và đợi blockchain xác nhận. Đơn hiện **Đã thanh toán – đang bàn giao** và chưa có nút sao chép. Khởi động receiver trước khi hết lượt thử lại. Worker gửi lại theo lịch, cùng đơn tự chuyển thành **Đã kích hoạt** và cho sao chép mã.

**Nghiệm thu trên local bằng trình duyệt.** Khởi động Vite trong `EmuKey/frontend` bằng `corepack pnpm exec vite --host 127.0.0.1 --port 5192`. Từ `EmuKey/backend` trong cửa sổ PowerShell khác, chạy lệnh dưới. Ca này dùng PostgreSQL tạm, HTTP receiver thật và sự kiện thanh toán/blockchain mô phỏng. Nó sao chép mã trong đơn trước khi gọi `/verify` lần đầu.

```powershell
$env:PROVIDER_HANDOFF_BROWSER_URL = 'http://127.0.0.1:5192'
node node_modules/vitest/vitest.mjs run --config ../../tooling/emukey/verification/vitest.backend.config.ts provider-delivery.integration --maxWorkers=1 -t "copies a paid key before the first supplier lookup"
```

Nếu cần bằng chứng trực tiếp từ phía nhà cung cấp, lấy UUID bản quyền ở bảng bàn giao và dùng truy vấn chỉ đọc sau trên database `emukey_provider_demo`. Truy vấn chỉ hiển thị UUID sản phẩm, phiên bản và biên nhận.

```sql
SELECT l.product_id, l.license_id, l.revision, r.receipt->>'receiptId' AS receipt_id
FROM provider_licenses l
JOIN provider_receipts r ON r.provider_id = l.provider_id
  AND r.receipt->>'licenseId' = l.license_id::text
  AND r.receipt->>'revision' = l.revision::text
WHERE l.license_id = 'THAY_BANG_UUID_BAN_QUYEN';
```

### 7.5. Link xác minh email không mở được

Nếu bấm xác minh email gặp `DNS_PROBE_FINISHED_NXDOMAIN` ở `r.send.emukey.app`, mở **Settings → Senders, Domains, IPs → Domains** trong Brevo. Sao chép **Redirection Record** mà Brevo cấp cho hostname đó vào Cloudflare dưới dạng CNAME **DNS only**. Chạy `dig +short CNAME r.send.emukey.app` để kiểm tra, rồi yêu cầu email xác minh mới. Mẫu xác minh có địa chỉ EmuKey dạng văn bản để người dùng sao chép vào thanh địa chỉ nếu nút trong thư gặp lỗi. [Cấu hình tên miền Brevo](https://help.brevo.com/hc/en-us/articles/35337929909778-Set-up-your-domain-in-Brevo)

## 8. Sao lưu và cập nhật

Lưu backup PostgreSQL ngoài máy VPS và thử phục hồi vào DB riêng. Bảo vệ bản sao bí mật dùng để phục hồi theo quy trình quản lý khóa. Lệnh dưới tạo bản PostgreSQL custom format, quyền chỉ người tạo đọc. `pg_dump` không chứa các role cấp cụm, vì vậy lưu thông tin cấp lại `emukey_app` và `emukey_ai_reader` cùng quy trình restore. [Runbook phát hành và phục hồi](phase-8-release.md)

```bash
umask 077
mkdir -p "$HOME/emukey-backups"
backup_file="$HOME/emukey-backups/emukey-$(date -u +%Y%m%dT%H%M%SZ).dump"
dc exec -T postgres pg_dump -U postgres -d emukey -Fc > "$backup_file" &&
  test -s "$backup_file" &&
  dc exec -T postgres pg_restore --list < "$backup_file" > /dev/null
```

Trước mỗi lần cập nhật, ghi lại SHA đang chạy, sao lưu, kiểm tra release và thay đổi schema. Với thay đổi tương thích DB, checkout SHA đã duyệt, xem diff Caddyfile của repo để đồng bộ các rule cần thiết, rồi `dc config --quiet`, `dc build api worker web` và `dc up -d --wait`. Chạy lại health, đăng nhập và bài thử IPN phù hợp môi trường. Nếu cần quay lại, chỉ dùng image hoặc SHA cũ khi schema vẫn tương thích. Với thay đổi schema, chuẩn bị đường nâng cấp và phục hồi riêng. Giữ volume DB và Redis khi cập nhật hoặc xử lý sự cố.

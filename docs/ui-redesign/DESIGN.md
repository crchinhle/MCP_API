# EmuKey – Quy chuẩn giao diện (UI Redesign v2)

> Tài liệu gốc cho mọi agent (Claude, Codex, Antigravity) khi sửa giao diện `EmuKey/frontend`.
> Bản thiết kế đã duyệt: trang chủ EmuKey trên Claude Design (người dùng giữ link).
> Khi tài liệu này mâu thuẫn với thói quen của agent: **làm theo tài liệu này**.

---

## 0. Ba nguyên tắc không được vi phạm

1. **KHÔNG CẮT THÔNG TIN.** Lượt này chỉ sửa giao diện. Không được xoá, ẩn, rút gọn hoặc gộp mất:
   - bất kỳ trường form nào (bắt buộc lẫn tuỳ chọn), quy tắc validation, thông báo lỗi;
   - giá, thuế, phí, tổng tiền, đơn vị tiền tệ, thời hạn, số thiết bị, hạn mức;
   - license key, mã đơn hàng, hash giao dịch, địa chỉ ví, block, finality, trạng thái;
   - hướng dẫn thanh toán, điều khoản, chú thích pháp lý, cảnh báo, empty state, loading state;
   - cột bảng, bộ lọc, phân trang, hành động trên từng dòng;
   - `data-testid`, `aria-*`, `id`, `name`, `htmlFor` mà test hoặc code đang dùng.

   Được phép: sắp xếp lại, nhóm thành section có tiêu đề, đưa thông tin **phụ** (không bắt buộc, không ảnh hưởng quyết định mua hay thanh toán) vào `Collapse` hoặc `Drawer` "Xem chi tiết". **Trường bắt buộc và thông tin tiền, license, trạng thái luôn hiển thị.** Thiếu chỗ thì xếp lại bố cục, không cắt bỏ.
2. **KHÔNG ĐỔI LOGIC.** Không sửa API call, hook, React Query key, route, điều kiện quyền, validation rule, nội dung câu chữ (chỉ được sửa lỗi chính tả hiển nhiên, và phải ghi lại trong báo cáo).
3. **KHÔNG TỰ THÊM THƯ VIỆN.** Chỉ dùng Ant Design 6 + CSS có sẵn. Hai gói font ở mục 2 là ngoại lệ duy nhất, do bước Foundation cài.

---

## 1. Màu sắc (thay giá trị trong `src/presentation/theme.ts`, giữ nguyên tên key)

| Key trong `colorPalette` | Giá trị mới | Ghi chú |
|---|---|---|
| canvas | `#F9FAFB` | nền vùng xen kẽ, nền layout |
| surface / baseWhite | `#FFFFFF` | card, form, bảng |
| surfaceSelected, subtle | `#F3F4F6` | |
| text | `#111827` | |
| textSecondary | `#4B5563` | |
| muted, textDisabled | `#6B7280` | tối thiểu 4.5:1 trên trắng |
| border, borderDecorative | `#E5E7EB` | |
| control | `#D1D5DB` | viền input, nút phụ |
| borderHover | `#9CA3AF` | |
| primary | `#0F766E` | xanh ngọc đậm, màu nhấn duy nhất |
| primaryHover, primaryDark | `#115E59` | |
| link | `#0F766E` · linkHover `#115E59` | |
| onPrimary | `#FFFFFF` | |
| sidebar | `#111827` | sidebar RoleShell, dải tối |
| sidebarBorder, sidebarSelected | `#1F2937` | |
| sidebarText | `#F9FAFB` · sidebarMuted `#9CA3AF` | |
| infoSurface / Border / Text | `#EFF6FF` / `#BFDBFE` / `#1D4ED8` | |
| successSurface / Border / Text | `#F0FDF4` / `#BBF7D0` / `#166534` | |
| warningSurface / Border / Text | `#FFFBEB` / `#FDE68A` / `#92400E` | |
| errorSurface / Border / Text | `#FEF2F2` / `#FECACA` / `#B91C1C` | |

Thêm 3 key mới: `primarySurface: '#F0FDFA'`, `primaryBorder: '#CCFBF1'`, `primaryText: '#115E59'`, kèm CSS variable tương ứng (`--primary-surface`, `--primary-border`, `--primary-text`).
Các nhóm `realtime*`, `module*`, `neutral*`, `commerce*` giữ nguyên.
Đổi mọi `rgb(26 77 199 / 14%)` (focus ring xanh cũ) thành `rgb(15 118 110 / 18%)`.

**Cấm:** gradient nền, màu neon, nhiều màu nhấn cùng lúc, chữ xám nhạt dưới 4.5:1, viền trái màu kiểu "callout", emoji làm icon.

## 2. Chữ

| Vai trò | Font | Ghi chú |
|---|---|---|
| Tiêu đề (h1–h3, số liệu lớn, logo) | **Bricolage Grotesque Variable**, weight 600 | `letter-spacing: -0.03em` (h1 hero `-0.04em`) |
| Nội dung, form, bảng | **Inter Variable**, 400/500/600 | thay IBM Plex Sans |
| License key, hash, mã đơn, địa chỉ ví | **IBM Plex Mono** (đã có) | |

Cài trong bước Foundation: `@fontsource-variable/bricolage-grotesque`, `@fontsource-variable/inter` (pnpm, pin version chính xác như các gói khác; kiểm tra gói có subset `vietnamese` trước khi cài). Import trong `main.tsx`; bỏ import IBM Plex Sans sau khi không còn chỗ nào dùng.

Thang cỡ chữ:
- Hero trang công khai: 56–68px / 1.04
- Tiêu đề trang trong app: 32px · Section: 24px · Tiêu đề card: 18px
- Nội dung: 16px / 1.6 · Phụ: 14px · Nhỏ nhất: 13px (chỉ caption, nhãn bảng)

Antd token: `fontFamily` = Inter; `fontSize: 16`; thêm `fontFamilyCode` = IBM Plex Mono. Tiêu đề dùng class `.heading-display` (font Bricolage) do Foundation tạo, hoặc áp qua `Typography` CSS.

## 3. Hình khối, khoảng cách, bóng

- Khoảng cách theo bội số 4: 4, 8, 12, 16, 24, 32, 48, 64, 80, 96.
- Container: `max-width: 1200px`, padding ngang 24px (16px dưới 576px).
- Bo góc: input và nút 10px (`borderRadius: 10`), card 16px (`borderRadiusLG: 16`), tag và pill 999px.
- Card: viền `#E5E7EB` 1px, **không bóng**. Chỉ popover, modal, dropdown và "thẻ nổi" ở hero mới có bóng: `0 1px 2px rgba(17,24,39,.04), 0 16px 40px -12px rgba(17,24,39,.14)`.
- Khoảng cách giữa các section trên trang công khai: 80–96px. Trong app: 24–32px.

## 4. Thành phần

**Nút.** Cao 44px (mặc định), 52px (CTA lớn), 36px (trong bảng). Mỗi khu vực chỉ một nút `type="primary"`. Nút phụ: viền `#D1D5DB`, nền trắng. Nút nguy hiểm: `danger`, luôn có xác nhận (giữ nguyên `Popconfirm`/`Modal` hiện có).

**Form.**
- `layout="vertical"`, nhãn trên ô nhập, weight 500, 14px.
- Trường bắt buộc có dấu `*` (antd `required`), giữ nguyên `rules`.
- Không dùng placeholder thay nhãn. Placeholder chỉ để gợi ý định dạng.
- Helper text (`extra`) 14px màu `#4B5563`; lỗi hiển thị dưới ô, màu error, có icon.
- Form dài: chia section bằng tiêu đề 18px và khoảng cách 32px. Desktop từ 992px trở lên được chia 2 cột cho các trường ngắn (họ tên, SĐT…). Trường dài, textarea và upload luôn full width.
- Thanh hành động cuối form: nút chính bên phải, nút huỷ bên trái nút chính; form dài thì thanh hành động dính đáy (`position: sticky; bottom: 0`) có nền trắng và viền trên.

**Bảng.** Header nền `#F9FAFB`, chữ `#4B5563` 14px weight 500; dòng cao tối thiểu 52px; số và tiền căn phải, dùng `font-variant-numeric: tabular-nums`; mã và hash dùng font mono, rút gọn giữa (`0x4be1…9a07`), có nút copy và tooltip giá trị đầy đủ. Bảng rộng: bọc trong box `overflow-x: auto`, **không ẩn cột**.

**Trạng thái (Tag).** Luôn có icon + chữ, không chỉ màu. Bảng màu: success, warning, error, info, primary (mục 1).

**Thẻ license / kết quả xác minh.** Theo mẫu hero của trang chủ: ô kết quả nền success/error có icon tròn, các dòng "nhãn trái – giá trị phải", hash là link mở explorer.

**Ảnh sản phẩm (`ProductArtwork`).** Trong danh sách và card: dùng ô "monogram" thay ảnh minh hoạ: 2 chữ cái đầu tên sản phẩm, Bricolage 48px, cao 128px, màu theo gói: Starter `#F3F4F6`/chữ `#111827`; Professional `#E6F2F0`/chữ `#0B4F4A`; Business `#111827`/chữ trắng; kèm tag tên gói. Trang chi tiết sản phẩm: hiển thị ảnh nhà cung cấp tải lên nếu có, nếu không thì dùng monogram lớn.

**Sidebar (RoleShell).** Nền `#111827`, mục đang chọn nền `#1F2937` + chữ trắng + vạch nhấn 3px màu primary bên trái mục; icon 20px; chữ 15px.

**Empty, loading, error state.** Giữ đầy đủ nội dung hiện có; trình bày căn giữa trong card, icon 40px stroke, tiêu đề 18px, mô tả 15px, một nút hành động. Loading dùng `Skeleton` đúng hình khối nội dung thay vì spinner toàn trang.

## 5. Khả năng truy cập (bắt buộc)

- Tương phản chữ ≥ 4.5:1 (chữ ≥ 24px: ≥ 3:1). `tests/emukey/frontend/color-contrast.test.tsx` phải pass.
- Vùng bấm ≥ 44×44px. Focus thấy được: `outline: 2px solid var(--primary); outline-offset: 2px` cho `a, button, input, [tabindex]` khi `:focus-visible`.
- Nút chỉ có icon phải có `aria-label`. Ô nhập phải có nhãn liên kết.
- Không truyền đạt thông tin chỉ bằng màu.

## 6. Responsive

Phải đẹp và đủ thông tin ở 4 mốc: **375, 768, 1280, 1440px**. Dưới 768px: sidebar chuyển thành menu (giữ cơ chế hiện có của RoleShell), lưới card 1 cột, form 1 cột, bảng cuộn ngang.

## 7. Cách tổ chức CSS

- Token chỉ nằm trong `theme.ts` (antd + CSS variables). Không hard-code mã màu trong component; luôn dùng `var(--…)`.
- `styles.css` hiện dài khoảng 6.400 dòng. **Mỗi nhóm chỉ sửa selector thuộc màn hình và component của nhóm mình.** CSS mới của nhóm đặt trong `src/presentation/styles/<nhóm>.css` (Foundation tạo sẵn file rỗng và import trong `main.tsx`), tránh xung đột khi làm song song.
- Không dùng `!important` trừ khi đè style antd không có token; nếu dùng phải ghi chú lý do.

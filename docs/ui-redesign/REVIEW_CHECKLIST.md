# EmuKey UI Redesign v2 – Checklist duyệt và mẫu báo cáo

Người duyệt kiểm tra từng màn hình theo danh sách dưới đây. Một mục **Chặn** không đạt thì trả lại, dù các mục khác đều tốt.

## A. Thông tin (Chặn)
- [ ] Mọi mục trong `inventory/<nhóm>.md` vẫn hiển thị: trường form, cột bảng, khối thông tin, nút hành động.
- [ ] Trường bắt buộc luôn hiển thị, có dấu `*`, `rules` không đổi.
- [ ] Giá, phí, thuế, tổng, thời hạn, số thiết bị, license key, mã đơn, hash, trạng thái đầy đủ, không bị cắt chữ (truncate thì phải có tooltip/copy giá trị đầy đủ).
- [ ] Câu chữ không đổi (trừ lỗi chính tả đã ghi trong báo cáo).
- [ ] `data-testid`, `aria-*`, `name` còn nguyên; test pass.

## B. Đúng quy chuẩn (Chặn)
- [ ] Chỉ dùng màu trong DESIGN.md; không hard-code hex trong component; không gradient, neon hay emoji.
- [ ] Tiêu đề dùng Bricolage Grotesque, nội dung dùng Inter, mã dùng IBM Plex Mono.
- [ ] Mỗi khu vực chỉ một nút primary.
- [ ] Tương phản ≥ 4.5:1, vùng bấm ≥ 44px, có focus-visible, nhãn cho mọi ô nhập.
- [ ] 375px: không tràn ngang (trừ bảng trong box cuộn), không mất thông tin.

## C. Chất lượng thị giác (Chặn nếu rõ ràng kém hơn trang chủ đã duyệt)
- [ ] Phân cấp rõ: tiêu đề trang, section, nội dung khác cỡ rõ rệt.
- [ ] Khoảng cách đều theo thang 4/8; các cột và card thẳng hàng.
- [ ] Form dài được chia section, không là một khối trường dài liên tục.
- [ ] Bảng dễ đọc: dòng ≥ 52px, số căn phải, mã dùng font mono.
- [ ] Empty, loading và error state được thiết kế, không phải chữ trơn.
- [ ] Cảm giác cùng "họ" với trang chủ đã duyệt: nền trắng/xám rất nhạt, một màu nhấn xanh ngọc, viền mảnh, ít bóng.

## D. Kỹ thuật
- [ ] Chỉ sửa file trong phạm vi nhóm; không đụng backend hay mobile.
- [ ] Không thêm thư viện (trừ 2 gói font của Foundation).
- [ ] Không dùng `!important` khi không cần thiết.
- [ ] typecheck, lint và test frontend pass.

---

## Mẫu báo cáo gửi người duyệt (`docs/ui-redesign/reports/<nhóm>.md`)

```
# Nhóm [X] – [tên nhóm] – lần nộp [n]

## Kết quả test
- typecheck: pass/fail
- lint: pass/fail
- test frontend: [số pass]/[tổng], color-contrast: pass/fail

## Thay đổi
- git diff --stat: (dán)
- File ngoài phạm vi bị sửa: không / có (lý do)

## Từng màn hình
### [Tên màn hình] – route [/…]
- Ảnh: before/…1440.png, before/…375.png → after/…1440.png, after/…375.png (+ ảnh lỗi form/empty nếu có)
- Đối chiếu inventory: [n]/[n] mục còn hiển thị. Mục được chuyển vào "Xem chi tiết": (liệt kê, kèm lý do; không được là trường bắt buộc)
- Thay đổi bố cục chính: (2–4 gạch đầu dòng)
- Sửa chính tả (nếu có): "cũ" → "mới"

## Vấn đề cần người điều phối hoặc người duyệt quyết định
- …
```

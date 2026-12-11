// Dựng trang kích hoạt bản quyền cho ứng dụng demo của nhà cung cấp.
const entities = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
// Escape dữ liệu trước khi chèn vào HTML để ký tự trong nội dung không trở thành markup.
const escape = (text) => String(text).replace(/[&<>"']/g, character => entities[character]);

/** Hiển thị danh mục và kết quả kích hoạt trong HTML của nhà cung cấp. */
export function renderActivationPage(products, result) {
  const options = products.map(({id, name}) =>
    `<option value="${escape(id)}"${id === result?.productId ? ' selected' : ''}>${escape(name)}</option>`).join('');
  const feedback = result
    ? `<p class="result ${result.valid ? 'success' : 'error'}" role="status">${result.valid
      ? `Mã hợp lệ cho ${escape(result.productName)}. Nhà cung cấp đã ghi nhận bản quyền có hiệu lực.`
      : escape(result.message)}</p>`
    : '';
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kiểm tra bản quyền</title>
<style>
  *{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#17223b;font:16px/1.55 system-ui,sans-serif}
  main{max-width:540px;margin:clamp(24px,9vh,80px) auto;padding:24px}
  section{border:1px solid #dbe3ef;background:white;padding:clamp(20px,5vw,32px);border-radius:14px}
  h1{font-size:clamp(24px,5vw,32px);line-height:1.15;margin:0 0 12px}p{margin:0 0 20px;color:#47556d}
  label{display:grid;gap:6px;margin-bottom:16px;font-weight:600}
  input,select,button{font:inherit;min-height:44px;border-radius:8px;padding:8px 12px}
  input,select{width:100%;border:1px solid #9aaac3;color:inherit;background:white}
  button{color:white;background:#1745b5;border:1px solid #1745b5;cursor:pointer;font-weight:600}
  :focus-visible{outline:2px solid #1745b5;outline-offset:3px}
  .result{margin:20px 0 0;padding:12px;border-radius:8px}.success{background:#e7f5eb;color:#145233}.error{background:#fceced;color:#8f222c}
</style></head>
<body><main><section aria-labelledby="title">
<h1 id="title">Kiểm tra bản quyền</h1>
<p>Chọn phần mềm đã mua và nhập mã để đối chiếu với dữ liệu của nhà cung cấp.</p>
<form method="post">
<label>Phần mềm <select name="productId" required>${options}</select></label>
<label>Mã bản quyền <input name="licenseKey" type="password" required maxlength="256" autocomplete="off" spellcheck="false"></label>
<button type="submit">Kiểm tra bản quyền</button>
</form>${feedback}</section></main></body></html>`;
}

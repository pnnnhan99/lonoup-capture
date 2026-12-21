# Kiểm tra và khôi phục kết nối

[Kết nối ChatGPT](README.md) · [Mẫu lệnh](MAU_LENH.md) · [Cấu hình Worker chi tiết](../CLOUD_MCP.md)

## Kiểm tra nhanh, không chụp ảnh

Chạy trong PowerShell trên máy có Bun. Đoạn này chỉ kiểm tra các địa chỉ công khai, không cần token và không khởi động Browser Run.

~~~powershell
bun -e "const base='https://screenshot-worker.pnnn240299.workers.dev'; for(const path of ['/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/mcp','/mcp','/authorize']){const opts=path==='/mcp'?{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}:{};const r=await fetch(base+path,{...opts,redirect:'manual'});console.log(path,r.status,r.headers.get('content-type'),r.headers.has('www-authenticate'));}"
~~~

| Đường dẫn | Kết quả mong đợi khi chưa đăng nhập |
| --- | --- |
| Hai đường dẫn `/.well-known/...` | 200 và JSON. Nếu thấy HTML đăng nhập, kiểm tra Cloudflare Access. |
| `POST /mcp` | 401 và có `WWW-Authenticate` (cột cuối là `true`). Đây là phản hồi đúng với yêu cầu thiếu token. |
| `/authorize` | Chuyển hướng đến Access, thường là 302. |

Kết quả trên chỉ xác minh đường dẫn và bước kiểm tra đăng nhập. Để xác nhận kết nối có quyền, dùng **Refresh tools** trong ChatGPT. Để xác nhận đầu ra, kiểm tra ảnh thực tế.

## Xử lý theo dấu hiệu

| Dấu hiệu | Việc cần kiểm tra |
| --- | --- |
| Thiếu `logo`, `preset`, `overlay` | So sánh URL plugin với [bảng kết nối](README.md). Kiểm tra commit production, [Refresh tools](README.md#lam-moi) rồi mở chat mới. Nếu còn thiếu, ghi lại tên công cụ và các trường đang có. Gateway tự vận hành cũng dùng tên `capture_and_send_image`. |
| `logo_not_configured` | Kiểm tra Secret logo trên đúng Worker và môi trường Production. |
| `logo_required` | Thêm `logo` khi truyền `overlay`, hoặc dùng preset `dev-lang-thang`. |
| `preset_size_conflict` | Bỏ `width` và `height` hoặc bỏ preset để đặt kích thước riêng. |
| Chỉ có metadata hoặc “Image unavailable” | Xác nhận production có thay đổi từ PR #28, làm mới công cụ và thử ảnh ngắn. Phản hồi cần có khối `type: image` trong `content`. Metadata về kích thước chưa chứng minh ảnh đã hiển thị. |
| `image_too_large` | Giảm `readme.height` hoặc chuyển sang JPEG. Giới hạn 3 MiB trước khi mã hóa Base64. |
| 401 khi gọi từ ChatGPT, đăng nhập lặp lại | Kiểm tra đúng tài khoản chủ sở hữu, CIMD, callback, Resource và hai quyền mặc định. Kết nối lại nếu phiên hết hiệu lực. |
| 503 `mcp_not_configured` | Kiểm tra Secret xác thực, KV và hai bộ giới hạn bên dưới. |
| 502 `page_unavailable`, `-32603` | Ghi thời điểm và múi giờ, URL công khai, mode, định dạng và mã lỗi. Đối chiếu log Worker nếu có. Mã lỗi riêng lẻ chưa xác định nguyên nhân. |
| 429, `rate_limited`, `cloud_quota` | Dừng thử liên tục. Phân biệt giới hạn theo phút với hết thời gian Browser Run trong ngày. Xem mức sử dụng trong Cloudflare trước khi thử lại. |

## Danh sách kiểm tra dành cho chủ Worker

- **Workers & Pages → screenshot-worker → Settings → Production**. Kiểm tra Secret `MCP_OWNER_EMAIL` khớp email đã xác thực, `ACCESS_ISSUER` là URL nhóm Access không có dấu gạch chéo cuối, `ACCESS_AUD` là Audience của ứng dụng bảo vệ `/authorize`. Không dùng Policy ID hoặc chuỗi ví dụ.
- **Bindings** cần có `BROWSER`, `OAUTH_KV`, `CAPTURE_LIMIT` và `MCP_LIMIT`. Đối chiếu [wrangler.jsonc](../../wrangler.jsonc). `keep_vars` giữ biến hiện có qua lần triển khai, không khôi phục giá trị đã xóa.
- **Logo** dùng PNG trong suốt mã hóa Base64 thuần. Lưu 4800 ký tự đầu vào Secret `DEV_LANG_THANG_LOGO`, phần còn lại tối đa 4800 ký tự vào `DEV_LANG_THANG_LOGO_2`. Nếu đổi sang logo một phần, bỏ phần thứ hai cũ. Không đưa dữ liệu logo, token, cookie hay Secret vào Git, chat hoặc báo lỗi.
- **Cloudflare Access** giữ trang gốc, `/authorize`, `/api/*` và `/screenshot` sau đăng nhập. Chỉ cấu hình ngoại lệ cho [năm đường dẫn máy chủ cần dùng](../CLOUD_MCP.md#after-the-automatic-deployment). Không thêm hostname trống phần Path vào quy tắc Bypass.
- **Hạn mức** trên [Workers Free](https://developers.cloudflare.com/browser-run/limits/) là 10 phút trình duyệt mỗi ngày, dùng chung với giao diện web. Thời gian mỗi ảnh khác nhau. Kiểm tra cấu hình và làm mới công cụ trước khi chụp thử.
- **Kiểm thử mã nguồn** từ thư mục gốc với Node 24 và Bun đã cài phụ thuộc, chạy `bun run test:worker:mcp`. Bài kiểm thử dùng dữ liệu mẫu, không chứng minh phiên ChatGPT thực tế đang nhận schema mới.

## Ghi nhận sau mỗi lần cập nhật

Ghi commit production, thời điểm làm mới công cụ, tên trường ChatGPT nhận được, kích thước PNG, kết quả xem và tải ảnh, trạng thái logo. Chủ dự án đã xác nhận xem trực tiếp PNG tối 878 × 854 trong ChatGPT. Lần thử đó chưa truyền logo. Giữ trạng thái `CHATGPT_E2E_NOT_VERIFIED` cho quy trình đầy đủ đến khi kiểm tra cả ảnh tải về và logo trên phiên thật khi máy chủ cục bộ đã tắt.

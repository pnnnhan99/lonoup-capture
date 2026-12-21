# Kết nối LonoUp Capture với ChatGPT

Dùng hướng dẫn này để chụp trang công khai trên Cloudflare khi máy tính đã tắt. Worker hiện tại chỉ cho phép chủ tài khoản đã cấu hình đăng nhập. Không cần chạy Bun, mở cổng máy tính hay tạo tunnel.

| Anh cần làm gì? | Bắt đầu ở đâu? |
| --- | --- |
| Đã kết nối nhưng thiếu logo hoặc preset | [Làm mới công cụ](#lam-moi) |
| Đổi máy, mất kết nối hoặc tạo plugin lần đầu | [Kết nối](#ket-noi) |
| Chụp README, giữ nguyên kích thước hoặc tạo ảnh Facebook | [Mẫu lệnh và tham số](MAU_LENH.md) |
| Gặp lỗi, kiểm tra Worker hoặc khôi phục cấu hình | [Chẩn đoán và vận hành](VAN_HANH.md) |

<a id="lam-moi"></a>

## Làm mới công cụ sau khi cập nhật

1. Nếu vừa merge mã, vào Cloudflare → Workers & Pages → **screenshot-worker → Deployments**. Kiểm tra bản **Production** đã triển khai thành công đúng commit trên `main`.
2. Mở [Settings → Plugins](https://chatgpt.com/settings/plugins-settings) trên ChatGPT web bằng đúng tài khoản và workspace. Nếu tìm trong Settings, gõ **plugins**. Mục **Account** chỉ hiển thị thông tin tài khoản.
3. Chọn **LonoUp Capture**. Đối chiếu URL với bảng bên dưới. Trong **Manage app**, bấm **Refresh tools** một lần và đợi **Tools refreshed**.
4. Mở cuộc trò chuyện mới và chọn LonoUp Capture. Trước khi chụp, có thể hỏi câu dưới đây để kiểm tra sơ bộ.

> Chưa chụp ảnh. Hãy liệt kê các tham số đầu vào mà bạn thấy của capture_and_send_image trong LonoUp Capture. Có preset, logo và overlay không?

Thông báo **Tools refreshed** xác nhận ChatGPT đã làm mới công cụ. Câu trả lời bằng chữ chưa chứng minh logo xuất hiện trong ảnh. Dùng [mẫu chụp có logo](MAU_LENH.md) để kiểm tra bằng mắt. Nếu vẫn thiếu trường, xem [cách phân biệt phiên bản và kết nối](VAN_HANH.md).

<a id="ket-noi"></a>

## Kết nối lần đầu hoặc kết nối lại

**Nếu đã có plugin**, kiểm tra **Connected accounts** trước. Khi phiên đăng nhập hết hiệu lực, kết nối lại tài khoản từ trang plugin, hoàn tất OAuth và làm mới công cụ. Không cần tạo bản trùng khi đổi máy nếu tài khoản vẫn kết nối.

**Nếu chưa có plugin**, mở khu vực Plugins và chọn **Add custom MCP server**. Tên mục có thể khác theo phiên bản và quyền workspace. Nếu thiếu nút tạo, kiểm tra quyền tạo ứng dụng riêng và Developer mode theo [hướng dẫn OpenAI](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

| Trường | Giá trị cho Worker hiện tại |
| --- | --- |
| Name | `LonoUp Capture` |
| Description | Chụp trang web và README GitHub thành PNG hoặc JPEG trên Cloudflare. |
| Connection | **Server URL** |
| Server URL | `https://screenshot-worker.pnnn240299.workers.dev/mcp` |
| Authentication | **OAuth** |
| Advanced OAuth settings → Registration method | **Client Identifier Metadata Document (CIMD)** |
| Default scopes | Chọn cả `capture:write` và `image:read` |
| Base scopes, Registration URL | Để trống |
| OIDC enabled | Tắt |

Để ChatGPT tự nhận các địa chỉ OAuth. Cảnh báo **DCR is unavailable** có thể xuất hiện vì Worker dùng CIMD. Không nhập Client Secret, token Cloudflare hay giá trị Secret của Worker vào form.

1. Kiểm tra tên miền, đọc cảnh báo quyền truy cập và chỉ xác nhận nếu tin cậy Worker. Chọn **Create as a plugin** rồi **Connect** nếu được hỏi.
2. Đăng nhập Cloudflare Access bằng email chủ sở hữu đã cấu hình. Kiểm tra màn hình đồng ý của LonoUp Capture và chọn **Cho phép** để quay về ChatGPT.
3. Kiểm tra tài khoản trong **Connected accounts**. Mở chat mới, chọn plugin và thử một [mẫu lệnh](MAU_LENH.md). Chỉ dùng URL công khai. Ảnh có thể được lưu trong cuộc trò chuyện.

### Đối chiếu khi tự nhận cấu hình thất bại

| Trường | Giá trị |
| --- | --- |
| Authorization server base | `https://screenshot-worker.pnnn240299.workers.dev` |
| Auth URL | `https://screenshot-worker.pnnn240299.workers.dev/authorize` |
| Token URL | `https://screenshot-worker.pnnn240299.workers.dev/oauth/token` |
| Resource | Trùng Server URL, có đuôi `/mcp` |
| CIMD client metadata URL | `https://chatgpt.com/oauth/client.json` |
| Callback URL | `https://chatgpt.com/connector_platform_oauth_redirect` |

Các giá trị này dành cho Worker của dự án. Nếu tự triển khai trên tên miền khác, xem [cấu hình Cloudflare](../CLOUD_MCP.md) và cập nhật origin trong mã trước khi dùng. [Gateway tự vận hành](../CHATGPT_INTEGRATION.md) là lựa chọn riêng, có yêu cầu máy chủ và OAuth khác.

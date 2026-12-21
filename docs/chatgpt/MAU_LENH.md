# Mẫu lệnh LonoUp Capture

[Hướng dẫn kết nối](README.md) · [Chẩn đoán lỗi](VAN_HANH.md)

Chọn **LonoUp Capture** trong chat mới. Mỗi mẫu dưới đây là một yêu cầu độc lập. Để tiết kiệm thời gian Browser Run, chỉ chạy mẫu cần dùng.

## README tối, phần đầu cao tối đa 854 px

> Dùng LonoUp Capture chụp README https://github.com/pnnnhan99/awesome-free-dev-tools ở dark mode, giới hạn readme.height bằng 854, xuất PNG, giữ nguyên chiều rộng và hiển thị ảnh trực tiếp.

Với cùng bố cục GitHub đã thử, ảnh có kích thước 878 × 854 px. Chiều rộng thực tế có thể thay đổi theo trang. Muốn chụp toàn bộ README, bỏ giới hạn `readme.height`.

## Thêm logo, giữ nguyên kích thước

> Chụp README https://github.com/pnnnhan99/awesome-free-dev-tools bằng LonoUp Capture, nền giao diện tối, giới hạn phần README ở 854 px, PNG. Gắn logo dev-lang-thang ở góc trái dưới, giữ kích thước gốc. Nếu công cụ thiếu logo hoặc overlay thì dừng trước khi chụp.

Đầu vào tương ứng cho `capture_and_send_image` khi cần đối chiếu.

~~~json
{
  "url": "https://github.com/pnnnhan99/awesome-free-dev-tools",
  "mode": "readme",
  "theme": "dark",
  "readme": { "height": 854 },
  "format": "png",
  "logo": "dev-lang-thang",
  "overlay": { "position": "bottom-left", "size": 0.18, "opacity": 1, "padding": 0.022 }
}
~~~

Kiểm tra logo trên ảnh tải về. Nếu thiếu, xem lần gọi công cụ có truyền `logo` hay không. Tên trường là `logo`. Từ “watermark” trong câu lệnh chỉ mô tả mục đích.

## Ảnh Facebook có thương hiệu

> Dùng LonoUp Capture chụp https://github.com/pnnnhan99/awesome-free-dev-tools với preset dev-lang-thang và hiển thị ảnh PNG.

~~~json
{
  "url": "https://github.com/pnnnhan99/awesome-free-dev-tools",
  "preset": "dev-lang-thang"
}
~~~

Mặc định ảnh 1080 × 1350 px, nền trắng, giao diện sáng, lề 9%, logo góc trái dưới. Khung ưu tiên phần đầu của README dài. Muốn giữ toàn bộ nội dung, thêm `"fit": "contain"` và kiểm tra cỡ chữ.

## Tra nhanh

| Tham số | Cách chọn |
| --- | --- |
| `mode` | `auto`, `readme`, `overview`, `viewport`, `full`. Dùng `overview` khi kho không có README. |
| `theme`, `format` | `light` hoặc `dark`, `png` hoặc `jpeg`. |
| `readme.height` | Giới hạn vùng nội dung nguồn, từ 64 đến 10000 px. |
| `width`, `height` | Kích thước ảnh xuất. Mỗi chiều đặt trực tiếp từ 64 đến 4096 px. Chỉ đặt một chiều để giữ tỉ lệ. |
| `preset` | `facebook-portrait` 1080 × 1350, `facebook-square` 1080 × 1080, `facebook-landscape` 1200 × 630, `dev-lang-thang` 1080 × 1350 có logo. Bỏ kích thước riêng nếu dùng preset. |
| `background`, `padding` | Màu khung dạng `#RRGGBB`, lề từ 0 đến 0.3. Màu khung độc lập với giao diện trang. |
| `logo`, `overlay` | Chọn `dev-lang-thang` rồi đặt vị trí, kích thước, độ đậm và khoảng cách mép. Dùng số thập phân, ví dụ `0.18` cho 18%. |

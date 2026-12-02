# Hướng dẫn Triển khai cho Cả Team dùng chung trên Tên miền riêng (Cách 3)

Hệ thống đã tích hợp sẵn **Đăng nhập tài khoản nhân sự**, **Phân quyền Admin / Người duyệt**, **Khóa báo người đang xem (`👀 ... đang xem`)**, **Docker**, và **Extension đóng gói sẵn**.

---

## Phần 1: Chuẩn bị biến môi trường (`.env`) trên Server

Tạo file `.env` từ `.env.example` và **bắt buộc thay các giá trị bảo mật sau**:

```env
PORT=3000
GEMINI_API_KEY=AIza...
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODELS=gemini-3.5-flash,gemini-3.1-flash-lite,gemini-flash-lite-latest

# Bật đăng nhập team
AUTH_ENABLED=true
SESSION_SECRET=hay_dien_mot_chuoi_ngau_nhien_dai_it_nhat_32_ky_tu
ADMIN_USERNAME=admin
ADMIN_PASSWORD=MatKhauManhCuaAdmin2026!
ADMIN_DISPLAY_NAME=Admin Pythaverse

# Khóa bảo vệ Extension khi gửi tin nhắn từ trình duyệt nhân sự lên tên miền công khai
BRIDGE_API_KEY=pythaverse_bridge_bi_mat_2026
CORS_ALLOWED_ORIGINS=https://chatbox.pythaverse.vn
```

---

## Phần 2: Deploy Server lên Internet (chọn 1 trong 2 cách)

### Cách A: Deploy lên VPS riêng bằng Docker Compose + Caddy HTTPS (Chủ động nhất)
1. Trỏ bản ghi DNS `A` của tên miền (vd: `chatbox.pythaverse.vn`) về IP của VPS.
2. Copy mã nguồn dự án và file `.env` lên VPS.
3. Tạo file `Caddyfile` cạnh `docker-compose.yml`:
   ```caddy
   chatbox.pythaverse.vn {
     reverse_proxy chatbox:3000
   }
   ```
4. Trong `docker-compose.yml`, bỏ `ports: - "3000:3000"` ở service `chatbox` và mở chú thích khối `caddy` + `volumes`.
5. Chạy:
   ```bash
   docker compose up -d --build
   ```
   Caddy sẽ tự xin chứng chỉ SSL miễn phí (HTTPS) cho `https://chatbox.pythaverse.vn`. Dữ liệu hội thoại & FAQ được lưu bền vững trong thư mục `./data`.

### Cách B: Deploy nhanh lên Railway / Render (Không cần quản trị VPS)
1. Đẩy mã nguồn lên repo Git riêng tư (Private GitHub/GitLab). *(Kiểm tra `.gitignore` đã chặn `.env` và `data/`).*
2. Tạo dịch vụ mới từ `Dockerfile` trên **Railway** hoặc **Render**.
3. Gắn một **Persistent Volume** vào đường dẫn `/app/data` để không mất dữ liệu SQLite khi restart/deploy lại.
4. Dán toàn bộ biến `.env` ở Phần 1 vào mục **Environment Variables**.
5. Vào mục **Custom Domain** gắn tên miền riêng (vd: `chatbox.pythaverse.vn`).

---

## Phần 3: Chia sẻ cho cả Team sử dụng

### 1. Tạo tài khoản riêng cho từng nhân sự duyệt
1. Admin mở `https://chatbox.pythaverse.vn` và đăng nhập bằng `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
2. Vào tab **👥 Nhân sự** → tạo tài khoản riêng cho từng bạn tư vấn/kiểm duyệt (vai trò `Nhân sự duyệt`).
3. Các bạn duyệt chỉ cần mở `https://chatbox.pythaverse.vn` trên máy tính hoặc điện thoại để duyệt tin nhắn phụ huynh (không cần cài Extension).
   - Khi bạn A bấm xem một hội thoại, hệ thống tự hiện nhãn **`👀 Bạn A đang xem`** cho bạn B thấy để tránh sửa trùng.
   - Nếu 2 người lỡ cùng bấm duyệt 1 nháp, hệ thống tự chặn người bấm sau (`409 Conflict`), đảm bảo phụ huynh chỉ nhận đúng 1 câu trả lời.

### 2. Cài Extension cho máy trực Fanpage / WhatsApp / Telegram / Zalo
1. Chạy lệnh sau trên máy bạn để đóng gói Extension thành 1 file `.zip`:
   ```bash
   npm run pack:extension
   ```
   File đầu ra: `dist/pythaverse-airoc-extension.zip`.
2. Gửi file `.zip` này cho nhân sự đang mở tab **Meta Business Suite (`business.facebook.com`)** / WhatsApp Web / Zalo Web.
3. Nhân sự giải nén → vào `chrome://extensions` → bật **Developer mode** → **Load unpacked** chọn thư mục vừa giải nén.
4. Bấm vào icon Extension trên Chrome:
   - **Địa chỉ Dashboard**: đổi thành `https://chatbox.pythaverse.vn`
   - **Bridge API Key**: nhập đúng giá trị `BRIDGE_API_KEY` ở Phần 1
   - Bấm **Lưu cấu hình** và **F5** lại tab Facebook.

*(Lưu ý: Nếu sau này gắn thêm Meta Messenger Webhook API chính thức vào `https://chatbox.pythaverse.vn/webhooks/messenger`, thì kể cả khi mọi người tắt máy, tin nhắn phụ huynh vẫn tự đổ về Dashboard 24/7.)*

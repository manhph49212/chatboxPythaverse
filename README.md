# Pythaverse AIROC 2026 — Chatbox Phê Duyệt Đa Kênh (Human-in-the-Loop)

Hệ thống trợ lý tư vấn phụ huynh cho cuộc thi **AIROC 2026: Synapse City** hoạt động theo cơ chế **Human-in-the-Loop (HITL)**:
- Phụ huynh nhắn tin qua **Facebook Messenger**, **WhatsApp**, **Telegram** (hoặc **Simulator** để test nội bộ).
- AI tự động đọc kho tri thức tổng hợp từ **9 tài liệu chính thức trên `airoc.space/airoc`** (`knowledge/airoc-2026-knowledge-base.md`) và **soạn bản nháp trả lời kèm trích dẫn điều khoản**.
- **Hệ thống tuyệt đối KHÔNG tự gửi tin nhắn ra ngoài** cho đến khi nhân sự Pythaverse bấm **✅ Duyệt & Gửi** (hoặc sửa lại rồi gửi) trên Dashboard.

---

## 1. Khởi chạy nhanh tại máy (Local)

```bash
npm install
copy .env.example .env
```

Mở `.env` và điền `GEMINI_API_KEY` (nếu chưa điền, hệ thống vẫn chạy ở **Local Demo Mode** bằng bộ trích xuất nội bộ để bạn test quy trình duyệt ngay).

Chạy server:
```bash
npm run dev
```

Mở trình duyệt vào: `http://localhost:3000`

---

## 2. Test quy trình duyệt ngay với Simulator tích hợp

1. Vào tab **🧪 Giả lập phụ huynh**.
2. Chọn kênh giả lập (**Messenger / WhatsApp / Telegram**) và bấm một câu hỏi mẫu (hoặc tự nhập câu hỏi).
3. Kiểm tra khung điện thoại bên phải: tin nhắn ở trạng thái **chờ duyệt**, chưa hề nhận được câu trả lời.
4. Chuyển sang tab **📥 Hộp thư duyệt**:
   - Xem bản nháp AI, độ tin cậy, trích dẫn thể lệ AIROC, cảnh báo `⚠️` (nếu câu hỏi ngoài thể lệ).
   - Chỉnh sửa nếu cần, có thể tích **💾 Lưu vào Kho FAQ chuẩn**, rồi bấm **✅ Duyệt & Gửi cho phụ huynh**.
5. Quay lại tab **Giả lập phụ huynh**: câu trả lời đã duyệt xuất hiện ngay lập tức.

---

## 3. Tự động đồng bộ 2 chiều qua Chrome Extension (KHÔNG CẦN mã Facebook)

Cách dùng tiện nhất: chỉ mở tab hộp thư (**Meta Business Suite `business.facebook.com`**, **Messenger**, **WhatsApp Web**, **Telegram Web** hoặc **Zalo Web**), mọi tin nhắn mới sẽ tự động đổ về `http://localhost:3000/` (hoặc tên miền riêng của bạn) để AI soạn sẵn câu trả lời và bạn chỉ việc ngồi trên Dashboard bấm duyệt:

1. Đảm bảo server local đang chạy (`npm run dev`).
2. Mở Chrome và truy cập: `chrome://extensions`
3. Bật công tắc **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
4. Bấm **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục:
   `c:\laragon\www\chatboxPythaverse\chrome-extension`
5. Mở trang **Meta Business Suite** (`business.facebook.com/...`) và bấm **F5**:
   - Extension tự đọc tin nhắn phụ huynh → đẩy về Dashboard `http://localhost:3000/` → AI soạn nháp sẵn.
   - Bạn chỉ cần mở **`http://localhost:3000/`** để xem, sửa (nếu cần) rồi bấm **✅ Duyệt & Gửi**.
   - Extension sẽ tự điền câu trả lời đã duyệt vào đúng ô chat trên Facebook và bấm gửi (có thể tắt chế độ tự bấm gửi trong icon Extension nếu bạn muốn tự bấm Enter).
6. **Khi sau này đưa lên tên miền riêng** (vd: `https://chatbox.pythaverse.vn`):
   - Điền `BRIDGE_API_KEY` và `CORS_ALLOWED_ORIGINS` trong `.env` trên server.
   - Bấm vào icon Extension trên thanh Chrome → đổi **Địa chỉ Dashboard** thành tên miền của bạn + nhập **Bridge API Key** → bấm **Lưu cấu hình**.

---

## 4. Kết nối từng kênh chat thật qua Webhook API (tùy chọn nâng cao)

Khi chạy trên máy cá nhân (Laragon/Windows), bạn cần một đường hầm HTTPS công khai (như **Cloudflare Tunnel** `cloudflared tunnel --url http://localhost:3000` hoặc **ngrok** `ngrok http 3000`) để Meta và Telegram gửi Webhook vào máy bạn.

### A. Telegram Bot (Nhanh nhất — test thật trong 1 phút)
1. Mở Telegram, chat với `@BotFather` → gửi `/newbot` → lấy `TELEGRAM_BOT_TOKEN`.
2. Điền vào `.env`:
   - `TELEGRAM_BOT_TOKEN=...`
   - `TELEGRAM_WEBHOOK_SECRET=chuoi_bi_mat_cua_ban`
3. Đăng ký Webhook (thay `<TOKEN>`, `<DOMAIN>`, `<SECRET>`):
   ```bash
   curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" ^
     -H "Content-Type: application/json" ^
     -d "{\"url\":\"https://<DOMAIN>/webhooks/telegram\",\"secret_token\":\"<SECRET>\"}"
   ```

### B. Facebook Messenger (Fanpage Pythaverse)
1. Tạo **Meta App** (loại Business) tại `developers.facebook.com`, thêm sản phẩm **Messenger** và liên kết với Fanpage Pythaverse.
2. Lấy **App Secret** → điền vào `META_APP_SECRET` trong `.env`.
3. Tạo **Page Access Token** (quyền `pages_messaging`, `pages_manage_metadata`) → điền vào `MESSENGER_PAGE_ACCESS_TOKEN`.
4. Cấu hình Webhook Messenger:
   - Callback URL: `https://<DOMAIN>/webhooks/messenger`
   - Verify Token: trùng giá trị `MESSENGER_VERIFY_TOKEN` trong `.env`
   - Subscribe fields: `messages`, `messaging_postbacks`, và **`message_echoes`** (rất quan trọng để hệ thống tự động hủy nháp nếu nhân sự tự trả lời trực tiếp trên Meta Business Suite).
5. **Lưu ý chính sách Meta**:
   - Chỉ được gửi phản hồi API trong **cửa sổ 24 giờ** tính từ tin nhắn cuối của phụ huynh (Dashboard có đồng hồ đếm ngược).
   - Ở chế độ Development chỉ tài khoản Admin/Tester nhắn được; cần hoàn tất **Meta App Review** và bật Live để mọi phụ huynh nhắn vào Fanpage.

### C. WhatsApp Cloud API
1. Trong cùng Meta App, thêm sản phẩm **WhatsApp**.
2. Lấy **Phone Number ID** và **Permanent Access Token** → điền `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` vào `.env`.
3. Cấu hình Webhook WhatsApp:
   - Callback URL: `https://<DOMAIN>/webhooks/whatsapp`
   - Verify Token: trùng giá trị `WHATSAPP_VERIFY_TOKEN` trong `.env`
   - Subscribe field: `messages`.

---

## 5. Cập nhật / Kiểm tra thể lệ AIROC 2026

- Tài liệu tổng hợp: [`knowledge/airoc-2026-knowledge-base.md`](knowledge/airoc-2026-knowledge-base.md)
- 11 tệp trích xuất gốc từ `airoc.space`: [`knowledge/sources/`](knowledge/sources/)
- Có thể thêm nhanh quy định riêng của Pythaverse Việt Nam (như lịch thi/lệ phí Vòng loại Quốc gia) trong tab **📚 Kho FAQ chuẩn**.

---

## 6. Lệnh kiểm tra kỹ thuật

```bash
npm run typecheck
npm run test:smoke
```

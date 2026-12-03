# Hướng dẫn Triển khai Miễn phí 100% trên Supabase + Vercel (Khuyên dùng)

Hệ thống hỗ trợ lưu trữ bền vững trên **Supabase (PostgreSQL)** và chạy serverless trên **Vercel**, kèm sẵn **Đăng nhập nhân sự**, **Khóa báo người đang xem (`👀 ... đang xem`)**, và **Chrome Extension hai chiều**.

---

## Phần 1: Tạo Database miễn phí trên Supabase

1. Truy cập https://supabase.com → tạo project mới (gói **Free** $0).
2. Khi project khởi tạo xong, bấm nút **Connect** (trên thanh đầu) → chọn tab **ORMs** / **Connection String** → đổi mục **Method** sang **Transaction pooler** (cổng `6543`).
   - Chuỗi kết nối có dạng:
     `postgresql://postgres.<PROJECT_REF>:<MAT_KHAU>@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`
3. Hệ thống tự động khởi tạo toàn bộ 7 bảng khi chạy lần đầu, hoặc bạn có thể mở **SQL Editor** trên Supabase và chạy sẵn nội dung file [supabase/schema.sql](supabase/schema.sql).

---

## Phần 2: Deploy Server lên Vercel

1. Truy cập https://vercel.com/new → chọn Import repo GitHub **`manhph49212/chatboxPythaverse`**.
2. Trong mục **Environment Variables**, thêm 4 biến bắt buộc sau:
   - `DATABASE_URL` = chuỗi **Transaction pooler** ở Phần 1
   - `GEMINI_API_KEY` = key Google AI Studio (`AIza...`)
   - `SESSION_SECRET` = chuỗi bí mật ngẫu nhiên dài ít nhất 32 ký tự
   - `BRIDGE_API_KEY` = mật khẩu kết nối Extension (tự đặt, vd: `pythaverse_airoc_2026`)
   *(Tùy chọn: đặt thêm `ADMIN_PASSWORD` để không dùng mật khẩu mặc định `pythaverse2026`.)*
3. Bấm **Deploy** và đợi ~1 phút lấy link `https://<ten-app>.vercel.app`.
4. Kiểm tra `https://<ten-app>.vercel.app/api/health` thấy `"mode":"supabase-postgres","persistent":true` là lưu trữ Supabase đã hoạt động.

---

## Phần 3: Trỏ Chrome Extension sang link Vercel mới

1. Mở Dashboard `https://<ten-app>.vercel.app` và đăng nhập tài khoản **Admin**.
2. Bấm icon Extension 🤖 trên góc phải Chrome:
   - Ô **Địa chỉ Dashboard**: dán `https://<ten-app>.vercel.app`
   - Bấm **🔑 Tự lấy Key (Admin)** → **Lưu cấu hình**
3. Quay lại tab `business.facebook.com`, bấm **`Ctrl + F5`**. Khi Dashboard hiện chấm xanh **`● Supabase DB`** và **`● Extension (Đang nối)`** là xong.

---

## Ghi chú triển khai thay thế (Docker / VPS / Render)

- Nếu chạy cục bộ hoặc VPS bằng Docker Compose (`docker-compose.yml`), khi không đặt `DATABASE_URL`, ứng dụng tự động dùng SQLite cục bộ lưu trong `data/chatbox.sqlite`.
- Khi cần chia sẻ cho nhân sự duyệt tin nhắn, Admin vào tab **👥 Nhân sự** trên Dashboard để tạo tài khoản `Nhân sự duyệt (Reviewer)` riêng cho từng người.

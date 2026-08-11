# Đưa WIHA BABY lên mạng — hướng dẫn từng bước

Tổng thời gian: **~30–40 phút**. Chi phí: **0đ** (chưa tính tên miền).

Kiến trúc:

```
Khách truy cập ──► Tên miền của bạn ──► Render (chạy web + API, miễn phí)
                                              │
                                              ▼
                                        Supabase (database, miễn phí)
```

Code đã được chuẩn bị sẵn để **tự nhận Supabase** khi có biến `DATABASE_URL` —
không có biến này thì chạy bằng file như trên máy bạn, nên máy bạn không bị
ảnh hưởng gì.

---

## Bước 1 — Tạo database trên Supabase (~10 phút)

1. Vào **https://supabase.com** → **Start your project** → đăng ký bằng Google/GitHub (miễn phí).
2. Bấm **New project**:
   - **Name**: `wiha-home`
   - **Database Password**: đặt mật khẩu mạnh và **LƯU LẠI** (sẽ dùng ở bước 3)
   - **Region**: `Southeast Asia (Singapore)` — gần Việt Nam nhất
3. Đợi ~2 phút cho project khởi tạo xong.
4. Lấy chuỗi kết nối: bấm nút **Connect** (trên cùng) → tab **Connection String** →
   chọn **Session pooler** → copy chuỗi dạng:
   ```
   postgresql://postgres.xxxx:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres
   ```
   Thay `[YOUR-PASSWORD]` bằng mật khẩu ở mục 2. **Giữ chuỗi này bí mật** —
   ai có nó là có toàn quyền database.

> Không cần tạo bảng gì cả — web tự tạo bảng và nạp sẵn 24 sản phẩm + bài blog
> trong lần chạy đầu tiên.

---

## Bước 2 — Đưa code lên GitHub (~5 phút)

Repo git ở `D:\website` đã được tạo và commit sẵn. Bạn chỉ cần:

1. Vào **https://github.com** → đăng nhập (hoặc đăng ký miễn phí).
2. Bấm **New repository**: đặt tên `wiha-home`, chọn **Private**, **không** tick
   thêm README, bấm **Create repository**.
3. Chạy 2 lệnh sau (thay `TEN-GITHUB` bằng tên tài khoản của bạn):

```bash
cd D:\website && git remote add origin https://github.com/TEN-GITHUB/wiha-home.git
```

```bash
cd D:\website && git push -u origin master
```

(Lần đầu push, Git sẽ mở cửa sổ đăng nhập GitHub — đăng nhập là xong.)

---

## Bước 3 — Chạy web trên Render (~10 phút)

1. Vào **https://render.com** → **Get Started** → đăng ký bằng chính tài khoản GitHub.
2. Bấm **New → Web Service** → chọn repo `wiha-home` → **Connect**.
3. Render tự đọc file `render.yaml` nên hầu hết cài đặt đã đúng sẵn. Kiểm tra:
   - **Runtime**: Python
   - **Build Command**: `pip install -r requirements.txt`
   - **Start Command**: `uvicorn server:app --host 0.0.0.0 --port $PORT`
   - **Plan**: Free
4. Mục **Environment Variables** → **Add Environment Variable**:
   - **Key**: `DATABASE_URL`
   - **Value**: dán chuỗi kết nối Supabase ở Bước 1
5. Bấm **Deploy Web Service**. Đợi ~3–5 phút.
6. Xong! Web của bạn chạy ở địa chỉ dạng `https://wiha-home.onrender.com`

**Việc cần làm NGAY sau khi web sống:**
- Vào `https://wiha-home.onrender.com/quan-tri.html`
- Đăng nhập `admin` / `wiha123` → bấm **Đổi mật khẩu** ngay lập tức
  (mật khẩu mặc định này ai đọc code cũng biết!)

> Lưu ý gói Free của Render: web "ngủ" sau 15 phút không ai truy cập, lần mở
> lại đầu tiên chậm ~30 giây. Muốn hết ngủ: nâng gói ~$7/tháng, hoặc dùng
> dịch vụ ping miễn phí như UptimeRobot gọi web 5 phút/lần.

---

## Bước 4 — Gắn tên miền (~10 phút + thời gian chờ DNS)

### Chưa có tên miền? Gợi ý:

| Tên miền | Mua ở đâu | Giá tham khảo/năm |
|---|---|---|
| `wihahome.com` | Namecheap, Cloudflare | ~250–300k |
| `wihahome.vn` / `wihahome.com.vn` | Mắt Bão, Tenten, iNET | ~500–800k |
| `wihahome.shop` | Namecheap | ~100k năm đầu |

(Đuôi `.vn` tạo niềm tin tốt với khách Việt nhưng đắt hơn và cần CCCD để đăng ký.)

### Trỏ tên miền về web:

1. Trong Render: **Settings → Custom Domains → Add Custom Domain** →
   nhập `wihahome.com` (và thêm cả `www.wihahome.com`).
2. Render sẽ hiện cho bạn bản ghi DNS cần tạo, dạng:
   - `www` → CNAME → `wiha-home.onrender.com`
   - `@` (gốc) → A → IP Render đưa (hoặc ALIAS/ANAME nếu nhà cung cấp hỗ trợ)
3. Vào trang quản lý tên miền (nơi bạn mua) → mục **DNS** → tạo đúng các bản
   ghi đó.
4. Đợi 5 phút – 1 tiếng cho DNS lan truyền. Render tự cấp **HTTPS miễn phí**
   khi DNS trỏ đúng.

---

## Sau này cập nhật web thế nào?

Sửa code xong, chạy:

```bash
cd D:\website && git add -A && git commit -m "cap nhat" && git push
```

Render tự thấy code mới và tự deploy lại trong ~3 phút. Dữ liệu (sản phẩm,
đơn hàng, tài khoản, bài viết) nằm ở Supabase nên **không bao giờ mất** khi
deploy lại.

## Xem dữ liệu trực tiếp trong Supabase

Vào project Supabase → **Table Editor** → bảng `collections` — mỗi dòng là một
nhóm dữ liệu (products, orders, users, posts) dạng JSON. Bình thường không cần
đụng vào đây; mọi thao tác nên làm qua trang quản trị của web.

## Nếu gặp lỗi

- **Web báo lỗi 500 sau deploy** → kiểm tra `DATABASE_URL` đã dán đúng, đúng
  mật khẩu chưa (Render → Environment).
- **Đăng nhập admin không được trên web mới** → tài khoản trên mây là tài
  khoản mới (`admin`/`wiha123`), không dùng chung mật khẩu đã đổi trên máy.
- **Render logs**: mục **Logs** trong dashboard Render — copy lỗi gửi cho
  Claude là dò được.

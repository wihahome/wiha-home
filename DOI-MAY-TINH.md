# Đổi máy tính — cần làm gì?

## Tin tốt: web vẫn chạy bình thường

Website **không phụ thuộc vào máy tính của bạn**. Nó đang chạy 24/7 trên mây:

| Thứ gì | Nằm ở đâu | Mất máy có sao không? |
|---|---|---|
| Code website | GitHub (`wihahome/wiha-home`) | Không — tải lại được |
| Dữ liệu (sản phẩm, đơn hàng, tài khoản, blog) | Supabase | Không — nằm trên database |
| Web đang chạy | Render | Không — chạy độc lập |
| Tên miền | TenTen | Không |

👉 Kể cả máy tính hỏng ngay lúc này, **web vẫn bán hàng bình thường**, bạn vẫn vào
`/quan-tri.html` từ điện thoại để check đơn được.

---

## Danh sách tài khoản cần nhớ (quan trọng nhất!)

Thứ duy nhất thật sự cần giữ là **mật khẩu các tài khoản**. Ghi ra sổ hoặc lưu
trong trình quản lý mật khẩu:

1. **GitHub** — `wihahome` (nơi chứa code)
2. **Supabase** — đăng nhập bằng GitHub · mật khẩu database riêng
3. **Render** — đăng nhập bằng GitHub
4. **TenTen** — tài khoản quản lý tên miền `wihahome.click`
5. **Admin website** — tài khoản `admin` trên `/quan-tri.html`

> Mật khẩu database Supabase là thứ dễ quên nhất. Quên thì không sao — vào
> Supabase → Settings → Database → Reset password, rồi cập nhật lại
> `DATABASE_URL` bên Render.

---

## Trên máy mới: 3 bước để tiếp tục sửa code

### 1. Cài 2 phần mềm

- **Git**: https://git-scm.com/download/win
- **Python 3.12**: https://www.python.org/downloads/
  (khi cài nhớ tick ô **Add Python to PATH**)

### 2. Tải code về

Mở PowerShell, chạy:

```bash
cd D:\
git clone https://github.com/wihahome/wiha-home.git website
```

Lần đầu sẽ hỏi đăng nhập GitHub — đăng nhập là xong.

### 3. Cài thư viện & chạy thử

```bash
cd D:\website
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe -m uvicorn server:app --port 8899
```

Mở http://localhost:8899 là thấy web chạy trên máy mới.

> Chạy kiểu này dùng dữ liệu mẫu trong thư mục `data/`, **không đụng vào dữ liệu
> thật trên Supabase** — sửa thoải mái không sợ hỏng shop.

---

## Muốn sửa code rồi đưa lên web thật

```bash
cd D:\website
git add -A
git commit -m "mo ta thay doi"
git push
```

Render tự nhận code mới và deploy lại sau ~3 phút. Không cần làm gì thêm.

---

## ⚠️ Lưu ý: thư mục D:\wiha CHƯA có bản sao lưu

Dự án trợ lý nội dung ở `D:\wiha` (hệ thống sinh bài đăng Facebook) **không nằm
trên GitHub**. Nếu đổi máy mà không chép tay, các thứ sau sẽ mất:

- `config/brands.json` — thông tin thương hiệu, sản phẩm đã khai
- `.env` — các khoá API đã nhập
- `workspace/` — nội dung đã sinh ra

**Cách bảo vệ**: chép cả thư mục `D:\wiha` sang USB hoặc Google Drive trước khi
đổi máy. (Hoặc nhờ Claude đưa nó lên GitHub private giống website — an toàn hơn.)

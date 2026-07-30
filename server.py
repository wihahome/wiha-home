"""WIHA HOME — backend cho web bán hàng + quản trị phân quyền.

Chạy trên máy:   uvicorn server:app --app-dir D:\\website --port 8899
Chạy trên mây:   đặt biến DATABASE_URL (Supabase) — xem HUONG-DAN-DEPLOY.md

- Trang bán hàng:  /
- Trang quản trị:  /quan-tri.html

Tài khoản khởi tạo lần đầu:  admin / wiha123  (đủ mọi quyền — nhớ đổi mật khẩu!)

Các quyền:
    quan-tri   — quản lý tài khoản & phân quyền
    san-pham   — thêm/sửa/xoá sản phẩm
    don-hang   — xem & xử lý đơn hàng
    blog       — viết & đăng bài blog
    khach-hang — xem danh sách khách đăng ký thành viên
    danh-gia   — duyệt / ẩn / xoá đánh giá sản phẩm của khách
    cai-dat    — cài mã theo dõi (pixel) & chèn mã vào head/body
                 ⚠ Quyền này cho phép chèn mã chạy trên toàn web — chỉ giao cho
                 người thật sự tin tưởng.
"""

import base64
import hashlib
import hmac
import json
import re
import secrets
import unicodedata
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import Body, FastAPI, Header, HTTPException, Response
from fastapi.staticfiles import StaticFiles

import storage

ROOT = Path(__file__).parent

ALL_PERMS = [
    "quan-tri", "san-pham", "don-hang", "blog", "khach-hang", "danh-gia", "cai-dat",
]
SESSION_DAYS = 7

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s.]+\.[^@\s]+$")
DATA_URL_RE = re.compile(r"^data:(image/(?:jpeg|png|webp));base64,(.+)$", re.S)
IMAGE_ID_RE = re.compile(r"^[a-f0-9]{16}$")

MAX_IMAGE_BYTES = 3_000_000  # ~3MB sau khi trình duyệt đã nén
MAX_IMAGES_PER_PRODUCT = 6

app = FastAPI(title="WIHA HOME API")


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFD", text)
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    text = text.replace("đ", "d").replace("Đ", "d").lower()
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    return text or "muc"


# ---------------- Mật khẩu & phiên ----------------

def hash_password(pw: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 100_000).hex()
    return f"{salt}${digest}"


def verify_password(pw: str, stored: str) -> bool:
    try:
        salt, digest = stored.split("$")
    except ValueError:
        return False
    calc = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 100_000).hex()
    return hmac.compare_digest(calc, digest)


def load_sessions() -> dict:
    sessions = storage.read("sessions", {}) or {}
    now = datetime.now().isoformat()
    alive = {t: s for t, s in sessions.items() if s.get("exp", "") > now}
    if len(alive) != len(sessions):
        storage.write("sessions", alive)
    return alive


def create_session(username: str) -> str:
    sessions = load_sessions()
    token = secrets.token_hex(32)
    sessions[token] = {
        "username": username,
        "exp": (datetime.now() + timedelta(days=SESSION_DAYS)).isoformat(),
    }
    storage.write("sessions", sessions)
    return token


def drop_session(token: str):
    sessions = load_sessions()
    if token in sessions:
        del sessions[token]
        storage.write("sessions", sessions)


def get_user(username: str) -> dict | None:
    return next((u for u in storage.read("users", []) if u["username"] == username), None)


def public_user(u: dict) -> dict:
    return {"username": u["username"], "name": u["name"], "perms": u["perms"]}


def current_user(token: str | None) -> dict:
    if not token:
        raise HTTPException(401, "Chưa đăng nhập")
    session = load_sessions().get(token)
    if not session:
        raise HTTPException(401, "Phiên hết hạn, đăng nhập lại nhé")
    user = get_user(session["username"])
    if not user:
        raise HTTPException(401, "Tài khoản không còn tồn tại")
    return user


def require_perm(token: str | None, perm: str) -> dict:
    user = current_user(token)
    if perm not in user["perms"]:
        raise HTTPException(403, "Tài khoản của bạn không có quyền này")
    return user


# ---------------- Khởi tạo dữ liệu lần đầu ----------------

def bundled(name: str, default):
    """Dữ liệu mẫu đóng gói kèm code — dùng làm hạt giống khi database còn trống."""
    path = ROOT / "data" / f"{name}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def ensure_seed():
    if storage.read("users", None) is None:
        storage.write("users", [{
            "username": "admin",
            "name": "Chủ shop",
            "password": hash_password("wiha123"),
            "perms": ALL_PERMS,
        }])
    if storage.read("products", None) is None:
        storage.write("products", bundled("products", []))
    if storage.read("posts", None) is None:
        storage.write("posts", bundled("posts", [{
            "id": "checklist-di-sinh",
            "title": "Checklist đi sinh — trong túi bỉm sữa cần có gì?",
            "content": (
                "Lần đầu đi sinh, mẹ nào cũng sợ thiếu đồ. Đây là danh sách tụi mình "
                "tổng hợp từ kinh nghiệm của hàng trăm mẹ đã mua túi ở WIHA HOME.\n\n"
                "1. Giấy tờ: sổ khám thai, CCCD, thẻ BHYT — để ngăn khoá kéo trên cùng "
                "cho dễ lấy.\n\n"
                "2. Đồ cho bé: 5 bộ quần áo sơ sinh, mũ, bao tay bao chân, khăn quấn, "
                "1 bịch bỉm sơ sinh và 10 khăn sữa.\n\n"
                "3. Đồ cho mẹ: 2 bộ đồ sau sinh, bỉm mẹ, tất chân, đồ vệ sinh cá nhân.\n\n"
                "4. Đồ ăn nhẹ + sạc dự phòng — cho cả mẹ lẫn bố.\n\n"
                "Mẹo nhỏ: xếp đồ theo từng ngăn của balo bỉm sữa, dán nhãn nếu cần — "
                "lúc vào viện chỉ việc xách đi, không phải soạn lại."
            ),
            "status": "published",
            "author": "Chủ shop",
            "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
        }]))


def migrate():
    """Nâng cấp dữ liệu cũ khi thêm tính năng mới."""
    meta = storage.read("meta", {}) or {}

    # Thêm quyền xem khách hàng cho những tài khoản đang có quyền quản trị
    if meta.get("v_khach_hang") != 1:
        users = storage.read("users", [])
        changed = False
        for u in users:
            if "quan-tri" in u["perms"] and "khach-hang" not in u["perms"]:
                u["perms"].append("khach-hang")
                changed = True
        if changed:
            storage.write("users", users)
        meta["v_khach_hang"] = 1
        storage.write("meta", meta)

    # Thêm quyền cài mã theo dõi cho tài khoản quản trị
    if meta.get("v_cai_dat") != 1:
        users = storage.read("users", [])
        changed = False
        for u in users:
            if "quan-tri" in u["perms"] and "cai-dat" not in u["perms"]:
                u["perms"].append("cai-dat")
                changed = True
        if changed:
            storage.write("users", users)
        meta["v_cai_dat"] = 1
        storage.write("meta", meta)

    # Tạo slide trang chủ đầu tiên từ nội dung hero cũ, để có sẵn cái mà sửa
    if meta.get("v_slides") != 1:
        if storage.read("slides", None) is None:
            storage.write("slides", [{
                "id": "SL0001",
                "image": "",
                "title": "WIHA HOME",
                "subtitle": "Túi bỉm sữa & đồ yêu cho bé — đồng hành cùng mẹ trên mọi hành trình",
                "text": (
                    "Từ chiếc balo bỉm sữa gọn gàng cho ngày đầu ra ngoài, đến từng "
                    "chiếc khăn sữa mềm mại — tụi mình chọn từng món như chọn cho "
                    "con của chính mình."
                ),
                "btnText": "Mua sắm ngay",
                "btnLink": "san-pham.html",
                "btn2Text": "",
                "btn2Link": "",
                "active": True,
            }])
        meta["v_slides"] = 1
        storage.write("meta", meta)

    # Thêm quyền duyệt đánh giá cho tài khoản quản trị
    if meta.get("v_danh_gia") != 1:
        users = storage.read("users", [])
        changed = False
        for u in users:
            if "quan-tri" in u["perms"] and "danh-gia" not in u["perms"]:
                u["perms"].append("danh-gia")
                changed = True
        if changed:
            storage.write("users", users)
        meta["v_danh_gia"] = 1
        storage.write("meta", meta)


ensure_seed()
migrate()


# ---------------- Kiểm tra sống (dùng cho ping giữ web thức) ----------------

@app.get("/api/health")
def health():
    """Endpoint siêu nhẹ — không đọc database, chỉ để dịch vụ ping gọi vào
    cho web không bị Render cho ngủ."""
    return {"ok": True}


# ---------------- Đăng nhập ----------------

@app.post("/api/auth/login")
def login(body: dict = Body(...)):
    username = (body.get("username") or "").strip().lower()
    password = body.get("password") or ""
    user = get_user(username)
    if not user or not verify_password(password, user["password"]):
        raise HTTPException(401, "Sai tên đăng nhập hoặc mật khẩu")
    return {"token": create_session(username), "user": public_user(user)}


@app.post("/api/auth/logout")
def logout(x_auth_token: str | None = Header(None)):
    if x_auth_token:
        drop_session(x_auth_token)
    return {"ok": True}


@app.get("/api/auth/me")
def me(x_auth_token: str | None = Header(None)):
    return public_user(current_user(x_auth_token))


@app.post("/api/auth/change-password")
def change_password(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    user = current_user(x_auth_token)
    if not verify_password(body.get("current") or "", user["password"]):
        raise HTTPException(400, "Mật khẩu hiện tại chưa đúng")
    new = body.get("new") or ""
    if len(new) < 6:
        raise HTTPException(400, "Mật khẩu mới cần ít nhất 6 ký tự")
    users = storage.read("users", [])
    for u in users:
        if u["username"] == user["username"]:
            u["password"] = hash_password(new)
    storage.write("users", users)
    return {"ok": True}


# ---------------- Tài khoản (quyền: quan-tri) ----------------

def count_admins(users: list, skip: str | None = None) -> int:
    return sum(1 for u in users if "quan-tri" in u["perms"] and u["username"] != skip)


def clean_perms(raw) -> list:
    return [p for p in (raw or []) if p in ALL_PERMS]


@app.get("/api/users")
def list_users(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "quan-tri")
    return [public_user(u) for u in storage.read("users", [])]


@app.post("/api/users")
def create_user(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "quan-tri")
    users = storage.read("users", [])

    username = slugify(body.get("username") or "")
    if not username:
        raise HTTPException(400, "Cần tên đăng nhập")
    if any(u["username"] == username for u in users):
        raise HTTPException(400, "Tên đăng nhập đã tồn tại")
    password = body.get("password") or ""
    if len(password) < 6:
        raise HTTPException(400, "Mật khẩu cần ít nhất 6 ký tự")

    user = {
        "username": username,
        "name": (body.get("name") or username).strip(),
        "password": hash_password(password),
        "perms": clean_perms(body.get("perms")),
    }
    users.append(user)
    storage.write("users", users)
    return public_user(user)


@app.put("/api/users/{username}")
def update_user(username: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "quan-tri")
    users = storage.read("users", [])
    for u in users:
        if u["username"] == username:
            new_perms = clean_perms(body.get("perms"))
            # Không để hệ thống mất người quản trị cuối cùng
            if "quan-tri" in u["perms"] and "quan-tri" not in new_perms:
                if count_admins(users, skip=username) == 0:
                    raise HTTPException(400, "Đây là tài khoản quản trị cuối cùng — không thể bỏ quyền quản trị")
            u["name"] = (body.get("name") or u["name"]).strip()
            u["perms"] = new_perms
            if body.get("password"):
                if len(body["password"]) < 6:
                    raise HTTPException(400, "Mật khẩu cần ít nhất 6 ký tự")
                u["password"] = hash_password(body["password"])
            storage.write("users", users)
            return public_user(u)
    raise HTTPException(404, "Không tìm thấy tài khoản")


@app.delete("/api/users/{username}")
def delete_user(username: str, x_auth_token: str | None = Header(None)):
    actor = require_perm(x_auth_token, "quan-tri")
    if actor["username"] == username:
        raise HTTPException(400, "Không thể tự xoá tài khoản đang đăng nhập")
    users = storage.read("users", [])
    target = next((u for u in users if u["username"] == username), None)
    if not target:
        raise HTTPException(404, "Không tìm thấy tài khoản")
    if "quan-tri" in target["perms"] and count_admins(users, skip=username) == 0:
        raise HTTPException(400, "Đây là tài khoản quản trị cuối cùng — không thể xoá")
    storage.write("users", [u for u in users if u["username"] != username])
    return {"ok": True}


# ---------------- Kho ảnh (tải lên: san-pham hoặc blog, xem: công khai) ----------------

@app.post("/api/images")
def upload_image(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    user = current_user(x_auth_token)
    if not ({"san-pham", "blog"} & set(user["perms"])):
        raise HTTPException(403, "Tài khoản của bạn không có quyền tải ảnh")

    m = DATA_URL_RE.match((body.get("data") or "").strip())
    if not m:
        raise HTTPException(400, "Ảnh không hợp lệ (chỉ nhận JPG, PNG, WEBP)")

    mime, b64 = m.group(1), m.group(2)
    try:
        raw_size = len(base64.b64decode(b64, validate=True))
    except Exception:
        raise HTTPException(400, "Dữ liệu ảnh bị hỏng")
    if raw_size > MAX_IMAGE_BYTES:
        raise HTTPException(400, "Ảnh vẫn còn nặng quá — mẹ thử ảnh khác nhẹ hơn nhé")

    iid = secrets.token_hex(8)
    storage.write(f"img_{iid}", {"mime": mime, "b64": b64})
    return {"ok": True, "url": f"/api/images/{iid}", "size": raw_size}


@app.get("/api/images/{iid}")
def get_image(iid: str):
    if not IMAGE_ID_RE.match(iid):
        raise HTTPException(404, "Không tìm thấy ảnh")
    rec = storage.read(f"img_{iid}", None)
    if not rec:
        raise HTTPException(404, "Không tìm thấy ảnh")
    return Response(
        content=base64.b64decode(rec["b64"]),
        media_type=rec["mime"],
        # Ảnh có id ngẫu nhiên, không bao giờ đổi nội dung -> cache lâu cho web nhẹ
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


# ---------------- Sản phẩm (đọc: công khai, ghi: san-pham) ----------------

def clean_images(raw) -> list:
    """Chỉ nhận đường dẫn ảnh nội bộ hoặc link https, tối đa 6 ảnh."""
    out = []
    for u in (raw or [])[:MAX_IMAGES_PER_PRODUCT]:
        u = str(u).strip()
        if u.startswith("/api/images/") or u.startswith("https://"):
            out.append(u)
    return out


def clean_youtube(raw) -> str:
    """Giữ nguyên link YouTube người dùng dán, chỉ chặn link lạ."""
    u = (raw or "").strip()
    if not u:
        return ""
    if re.match(r"^https?://(www\.|m\.)?(youtube\.com|youtu\.be)/", u):
        return u
    # Người dùng chỉ dán mã video
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", u):
        return f"https://www.youtube.com/watch?v={u}"
    raise HTTPException(400, "Link video phải là link YouTube")


def clean_usp(raw) -> list:
    if isinstance(raw, str):
        raw = raw.split("\n")
    return [str(x).strip() for x in (raw or []) if str(x).strip()][:8]

@app.get("/api/products")
def list_products():
    return storage.read("products", [])


@app.get("/api/products/{pid}")
def get_product(pid: str):
    for p in storage.read("products", []):
        if p["id"] == pid:
            return p
    raise HTTPException(404, "Không tìm thấy sản phẩm")


@app.post("/api/products")
def create_product(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "san-pham")
    products = storage.read("products", [])

    pid = body.get("id") or slugify(body.get("name", ""))
    base, n = pid, 2
    while any(p["id"] == pid for p in products):
        pid = f"{base}-{n}"
        n += 1

    product = {
        "id": pid,
        "name": body.get("name", "").strip(),
        "price": int(body.get("price") or 0),
        "oldPrice": int(body["oldPrice"]) if body.get("oldPrice") else None,
        "cat": body.get("cat", "tui"),
        "emoji": body.get("emoji") or "🛍️",
        "bag": body.get("bag") or None,
        "thumb": body.get("thumb") or "cream",
        "tag": body.get("tag") or "",
        "featured": bool(body.get("featured")),
        "images": clean_images(body.get("images")),
        "shortDesc": (body.get("shortDesc") or "").strip()[:300],
        "desc": (body.get("desc") or "").strip(),
        "contentImages": clean_images(body.get("contentImages")),
        "usp": clean_usp(body.get("usp")),
        "video": clean_youtube(body.get("video")),
    }
    if not product["name"] or product["price"] <= 0:
        raise HTTPException(400, "Cần tên sản phẩm và giá > 0")

    products.append(product)
    storage.write("products", products)
    return product


@app.put("/api/products/{pid}")
def update_product(pid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "san-pham")
    products = storage.read("products", [])
    for p in products:
        if p["id"] == pid:
            p["name"] = (body.get("name") or p["name"]).strip()
            p["price"] = int(body.get("price") or p["price"])
            p["oldPrice"] = int(body["oldPrice"]) if body.get("oldPrice") else None
            p["cat"] = body.get("cat", p["cat"])
            p["emoji"] = body.get("emoji") or p["emoji"]
            p["bag"] = body.get("bag") or None
            p["thumb"] = body.get("thumb") or p["thumb"]
            p["tag"] = body.get("tag") or ""
            p["featured"] = bool(body.get("featured"))
            p["images"] = clean_images(body.get("images"))
            p["shortDesc"] = (body.get("shortDesc") or "").strip()[:300]
            p["desc"] = (body.get("desc") or "").strip()
            p["contentImages"] = clean_images(body.get("contentImages"))
            p["usp"] = clean_usp(body.get("usp"))
            p["video"] = clean_youtube(body.get("video"))
            storage.write("products", products)
            return p
    raise HTTPException(404, "Không tìm thấy sản phẩm")


@app.delete("/api/products/{pid}")
def delete_product(pid: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "san-pham")
    products = storage.read("products", [])
    remaining = [p for p in products if p["id"] != pid]
    if len(remaining) == len(products):
        raise HTTPException(404, "Không tìm thấy sản phẩm")
    storage.write("products", remaining)
    return {"ok": True}


# ---------------- Phí vận chuyển (đọc: công khai, sửa: cai-dat) ----------------

SHIPPING_DEFAULT = {
    "fee": 30000,       # Phí giao hàng khi chưa đạt ngưỡng (0 = luôn miễn phí)
    "freeFrom": 399000,  # Đơn từ mức này được miễn phí (0 = không có ngưỡng)
    "note": "",
}


def shipping_config() -> dict:
    return {**SHIPPING_DEFAULT, **(storage.read("shipping", {}) or {})}


def calc_ship_fee(subtotal: int, cfg: dict | None = None) -> int:
    """Tính phí ship theo tạm tính. Đây là nơi duy nhất quyết định phí,
    dùng cho cả giỏ hàng và lúc chốt đơn nên hai bên luôn khớp."""
    cfg = cfg or shipping_config()
    fee = int(cfg.get("fee") or 0)
    free_from = int(cfg.get("freeFrom") or 0)
    if fee <= 0:
        return 0
    if free_from > 0 and subtotal >= free_from:
        return 0
    return fee


@app.get("/api/shipping")
def get_shipping():
    return shipping_config()


@app.put("/api/shipping")
def update_shipping(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")

    def money(key):
        raw = body.get(key)
        try:
            v = int(raw or 0)
        except (TypeError, ValueError):
            raise HTTPException(400, f"Ô '{key}' phải là số")
        if v < 0:
            raise HTTPException(400, "Số tiền không được âm")
        if v > 100_000_000:
            raise HTTPException(400, "Số tiền lớn quá, kiểm tra lại nhé")
        return v

    cfg = {
        "fee": money("fee"),
        "freeFrom": money("freeFrom"),
        "note": (body.get("note") or "").strip()[:200],
    }
    storage.write("shipping", cfg)
    return cfg


# ---------------- Đơn hàng (tạo: công khai, xem/sửa: don-hang) ----------------

@app.post("/api/orders")
def create_order(body: dict = Body(...)):
    name = (body.get("name") or "").strip()
    phone = (body.get("phone") or "").strip()
    address = (body.get("address") or "").strip()
    items = body.get("items") or []
    if not name or not phone or not address:
        raise HTTPException(400, "Cần tên, số điện thoại và địa chỉ")
    if not items:
        raise HTTPException(400, "Giỏ hàng trống")

    # Tính lại tiền theo giá trên server, không tin giá client gửi lên
    products = {p["id"]: p for p in storage.read("products", [])}
    clean_items, subtotal = [], 0
    for it in items:
        p = products.get(it.get("id"))
        qty = max(1, int(it.get("qty") or 1))
        if not p:
            continue
        clean_items.append({"id": p["id"], "name": p["name"], "price": p["price"], "qty": qty})
        subtotal += p["price"] * qty
    if not clean_items:
        raise HTTPException(400, "Không có sản phẩm hợp lệ trong giỏ")

    ship_fee = calc_ship_fee(subtotal)
    total = subtotal + ship_fee

    orders = storage.read("orders", [])
    order = {
        "id": f"DH{len(orders) + 1:04d}",
        "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "name": name,
        "phone": phone,
        "address": address,
        "note": (body.get("note") or "").strip(),
        "items": clean_items,
        "subtotal": subtotal,
        "shipFee": ship_fee,
        "total": total,
        "status": "moi",
    }
    orders.append(order)
    storage.write("orders", orders)
    return {"ok": True, "id": order["id"], "subtotal": subtotal, "shipFee": ship_fee, "total": total}


@app.get("/api/orders")
def list_orders(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "don-hang")
    return list(reversed(storage.read("orders", [])))


@app.patch("/api/orders/{oid}")
def update_order(oid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "don-hang")
    status = body.get("status")
    if status not in ("moi", "xac-nhan", "da-gui", "huy"):
        raise HTTPException(400, "Trạng thái không hợp lệ")
    orders = storage.read("orders", [])
    for o in orders:
        if o["id"] == oid:
            o["status"] = status
            storage.write("orders", orders)
            return o
    raise HTTPException(404, "Không tìm thấy đơn")


# ---------------- Khách hàng (đăng ký: công khai, xem: khach-hang) ----------------

def digits_only(s: str) -> str:
    return re.sub(r"\D", "", s)


@app.post("/api/customers")
def register_customer(body: dict = Body(...)):
    name = (body.get("name") or "").strip()
    phone = (body.get("phone") or "").strip()
    email = (body.get("email") or "").strip().lower()

    if not name:
        raise HTTPException(400, "Mẹ cho tụi mình xin tên với nhé")

    phone_digits = digits_only(phone)
    if not (9 <= len(phone_digits) <= 15):
        raise HTTPException(400, "Số điện thoại chưa đúng, mẹ kiểm tra lại giúp")

    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Email chưa đúng định dạng, mẹ kiểm tra lại giúp")

    customers = storage.read("customers", [])

    # Không cho đăng ký trùng — coi số điện thoại và email là duy nhất
    for c in customers:
        if digits_only(c["phone"]) == phone_digits:
            raise HTTPException(400, "Số điện thoại này đã đăng ký rồi — mẹ đã là thành viên của tụi mình 🧡")
        if c["email"].lower() == email:
            raise HTTPException(400, "Email này đã đăng ký rồi — mẹ đã là thành viên của tụi mình 🧡")

    customer = {
        "id": f"KH{len(customers) + 1:04d}",
        "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "name": name,
        "phone": phone,
        "email": email,
        "baby": (body.get("baby") or "").strip(),
        "note": "",
    }
    customers.append(customer)
    storage.write("customers", customers)
    return {"ok": True, "id": customer["id"], "name": customer["name"]}


@app.get("/api/customers")
def list_customers(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khach-hang")
    return list(reversed(storage.read("customers", [])))


@app.patch("/api/customers/{cid}")
def update_customer(cid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khach-hang")
    customers = storage.read("customers", [])
    for c in customers:
        if c["id"] == cid:
            c["note"] = (body.get("note") or "").strip()
            storage.write("customers", customers)
            return c
    raise HTTPException(404, "Không tìm thấy khách hàng")


@app.delete("/api/customers/{cid}")
def delete_customer(cid: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khach-hang")
    customers = storage.read("customers", [])
    remaining = [c for c in customers if c["id"] != cid]
    if len(remaining) == len(customers):
        raise HTTPException(404, "Không tìm thấy khách hàng")
    storage.write("customers", remaining)
    return {"ok": True}


# ---------------- Đánh giá sản phẩm (gửi: công khai, duyệt: danh-gia) ----------------

@app.get("/api/reviews")
def list_reviews(product: str = "", all: int = 0, x_auth_token: str | None = Header(None)):
    reviews = storage.read("reviews", [])

    if all:
        require_perm(x_auth_token, "danh-gia")
        items = list(reversed(reviews))
    else:
        # Khách chỉ thấy đánh giá đã được duyệt hiện
        items = [r for r in reversed(reviews) if not r.get("hidden")]

    if product:
        items = [r for r in items if r["productId"] == product]
    return items


@app.post("/api/reviews")
def create_review(body: dict = Body(...)):
    product_id = (body.get("productId") or "").strip()
    name = (body.get("name") or "").strip()
    content = (body.get("content") or "").strip()

    if not any(p["id"] == product_id for p in storage.read("products", [])):
        raise HTTPException(404, "Không tìm thấy sản phẩm")
    if not name:
        raise HTTPException(400, "Mẹ cho tụi mình xin tên với nhé")
    if len(content) < 10:
        raise HTTPException(400, "Mẹ viết thêm vài chữ nữa nhé (ít nhất 10 ký tự)")
    if len(content) > 2000:
        raise HTTPException(400, "Đánh giá dài quá, mẹ rút gọn giúp nhé")

    try:
        rating = int(body.get("rating") or 5)
    except (TypeError, ValueError):
        raise HTTPException(400, "Số sao không hợp lệ")
    if not 1 <= rating <= 5:
        raise HTTPException(400, "Số sao phải từ 1 đến 5")

    reviews = storage.read("reviews", [])
    review = {
        "id": f"DG{len(reviews) + 1:04d}",
        "productId": product_id,
        "name": name[:60],
        "rating": rating,
        "content": content,
        "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
        # Ẩn sẵn, chờ quản trị duyệt — tránh spam hiện thẳng lên web
        "hidden": True,
    }
    reviews.append(review)
    storage.write("reviews", reviews)
    return {"ok": True, "id": review["id"]}


@app.patch("/api/reviews/{rid}")
def update_review(rid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "danh-gia")
    reviews = storage.read("reviews", [])
    for r in reviews:
        if r["id"] == rid:
            if "hidden" in body:
                r["hidden"] = bool(body["hidden"])
            storage.write("reviews", reviews)
            return r
    raise HTTPException(404, "Không tìm thấy đánh giá")


@app.delete("/api/reviews/{rid}")
def delete_review(rid: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "danh-gia")
    reviews = storage.read("reviews", [])
    remaining = [r for r in reviews if r["id"] != rid]
    if len(remaining) == len(reviews):
        raise HTTPException(404, "Không tìm thấy đánh giá")
    storage.write("reviews", remaining)
    return {"ok": True}


# ---------------- Slide trang chủ (đọc: công khai, sửa: cai-dat) ----------------

def clean_link(raw) -> str:
    """Chỉ nhận link nội bộ (trang.html, #muc) hoặc https — chặn javascript:."""
    u = (raw or "").strip()
    if not u:
        return ""
    if re.match(r"^(javascript|data|vbscript):", u, re.I):
        raise HTTPException(400, "Đường dẫn không hợp lệ")
    if u.startswith(("http://", "https://", "/", "#")) or re.match(r"^[\w.-]+\.html", u):
        return u[:300]
    raise HTTPException(400, "Đường dẫn phải là trang trong web hoặc link https")


def slide_from_body(body: dict, sid: str) -> dict:
    return {
        "id": sid,
        "image": (clean_images([body.get("image")]) or [""])[0],
        "title": (body.get("title") or "").strip()[:120],
        "subtitle": (body.get("subtitle") or "").strip()[:250],
        "text": (body.get("text") or "").strip()[:400],
        "btnText": (body.get("btnText") or "").strip()[:60],
        "btnLink": clean_link(body.get("btnLink")),
        "btn2Text": (body.get("btn2Text") or "").strip()[:60],
        "btn2Link": clean_link(body.get("btn2Link")),
        "active": bool(body.get("active", True)),
    }


@app.get("/api/slides")
def list_slides(all: int = 0, x_auth_token: str | None = Header(None)):
    slides = storage.read("slides", [])
    if all:
        require_perm(x_auth_token, "cai-dat")
        return slides
    return [s for s in slides if s.get("active")]


@app.post("/api/slides")
def create_slide(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    slides = storage.read("slides", [])
    if len(slides) >= 10:
        raise HTTPException(400, "Tối đa 10 slide — xoá slide cũ trước nhé")

    # Mã tăng dần, không trùng dù đã xoá slide giữa
    used = {s["id"] for s in slides}
    n = 1
    while f"SL{n:04d}" in used:
        n += 1

    slide = slide_from_body(body, f"SL{n:04d}")
    if not slide["title"] and not slide["image"]:
        raise HTTPException(400, "Slide cần ít nhất tiêu đề hoặc ảnh")

    slides.append(slide)
    storage.write("slides", slides)
    return slide


@app.put("/api/slides/{sid}")
def update_slide(sid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    slides = storage.read("slides", [])
    for i, s in enumerate(slides):
        if s["id"] == sid:
            updated = slide_from_body(body, sid)
            if not updated["title"] and not updated["image"]:
                raise HTTPException(400, "Slide cần ít nhất tiêu đề hoặc ảnh")
            slides[i] = updated
            storage.write("slides", slides)
            return updated
    raise HTTPException(404, "Không tìm thấy slide")


@app.delete("/api/slides/{sid}")
def delete_slide(sid: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    slides = storage.read("slides", [])
    remaining = [s for s in slides if s["id"] != sid]
    if len(remaining) == len(slides):
        raise HTTPException(404, "Không tìm thấy slide")
    storage.write("slides", remaining)
    return {"ok": True}


@app.post("/api/slides/reorder")
def reorder_slides(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    slides = storage.read("slides", [])
    order = body.get("ids") or []
    by_id = {s["id"]: s for s in slides}
    if sorted(order) != sorted(by_id.keys()):
        raise HTTPException(400, "Danh sách thứ tự không khớp với slide hiện có")
    storage.write("slides", [by_id[i] for i in order])
    return {"ok": True}


# ---------------- Mã theo dõi / Pixel (đọc: công khai, sửa: cai-dat) ----------------

TRACKING_DEFAULT = {
    "enabled": True,
    "ga4": "",        # G-XXXXXXXXXX
    "gtm": "",        # GTM-XXXXXXX
    "facebook": "",   # Meta Pixel ID (chuỗi số)
    "tiktok": "",     # TikTok Pixel ID
    "headCode": "",   # Mã dán ngay trước </head>
    "bodyCode": "",   # Mã dán trong <body>
}

MAX_CODE_LEN = 20_000


@app.get("/api/tracking")
def get_tracking():
    """Công khai — các mã này vốn hiện trong mã nguồn trang nên không phải bí mật."""
    cfg = {**TRACKING_DEFAULT, **(storage.read("tracking", {}) or {})}
    if not cfg.get("enabled"):
        # Tắt theo dõi thì không trả gì cả
        return {**TRACKING_DEFAULT, "enabled": False}
    return cfg


@app.put("/api/tracking")
def update_tracking(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")

    def txt(key, limit=200):
        v = (body.get(key) or "").strip()
        if len(v) > limit:
            raise HTTPException(400, f"Nội dung ô '{key}' dài quá mức cho phép")
        return v

    cfg = {
        "enabled": bool(body.get("enabled", True)),
        "ga4": txt("ga4"),
        "gtm": txt("gtm"),
        "facebook": txt("facebook"),
        "tiktok": txt("tiktok"),
        "headCode": txt("headCode", MAX_CODE_LEN),
        "bodyCode": txt("bodyCode", MAX_CODE_LEN),
    }

    # Kiểm tra định dạng ID cho đỡ gõ nhầm (chỉ cảnh báo những trường hợp chắc chắn sai)
    checks = [
        ("ga4", r"^G-[A-Z0-9]{6,}$", "Mã Google Analytics phải dạng G-XXXXXXXXXX"),
        ("gtm", r"^GTM-[A-Z0-9]{4,}$", "Mã Google Tag Manager phải dạng GTM-XXXXXXX"),
        ("facebook", r"^\d{10,20}$", "Facebook Pixel ID chỉ gồm chữ số (10–20 số)"),
        ("tiktok", r"^[A-Za-z0-9]{10,30}$", "TikTok Pixel ID chỉ gồm chữ và số"),
    ]
    for key, pattern, message in checks:
        if cfg[key] and not re.match(pattern, cfg[key]):
            raise HTTPException(400, message)

    storage.write("tracking", cfg)
    return cfg


# ---------------- Blog (đọc bài đã đăng: công khai, viết: blog) ----------------

@app.get("/api/posts")
def list_posts(all: int = 0, x_auth_token: str | None = Header(None)):
    posts = storage.read("posts", [])
    if all:
        require_perm(x_auth_token, "blog")
        return list(reversed(posts))
    return [p for p in reversed(posts) if p["status"] == "published"]


@app.get("/api/posts/{pid}")
def get_post(pid: str):
    for p in storage.read("posts", []):
        if p["id"] == pid and p["status"] == "published":
            return p
    raise HTTPException(404, "Không tìm thấy bài viết")


@app.post("/api/posts")
def create_post(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    user = require_perm(x_auth_token, "blog")
    title = (body.get("title") or "").strip()
    content = (body.get("content") or "").strip()
    if not title or not content:
        raise HTTPException(400, "Cần tiêu đề và nội dung")

    posts = storage.read("posts", [])
    pid = slugify(title)
    base, n = pid, 2
    while any(p["id"] == pid for p in posts):
        pid = f"{base}-{n}"
        n += 1

    post = {
        "id": pid,
        "title": title,
        "content": content,
        "status": "published" if body.get("status") == "published" else "draft",
        "author": user["name"],
        "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "cover": (clean_images([body.get("cover")]) or [""])[0],
        "images": clean_images(body.get("images")),
        "video": clean_youtube(body.get("video")),
    }
    posts.append(post)
    storage.write("posts", posts)
    return post


@app.put("/api/posts/{pid}")
def update_post(pid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "blog")
    posts = storage.read("posts", [])
    for p in posts:
        if p["id"] == pid:
            p["title"] = (body.get("title") or p["title"]).strip()
            p["content"] = (body.get("content") or p["content"]).strip()
            if body.get("status") in ("draft", "published"):
                p["status"] = body["status"]
            p["cover"] = (clean_images([body.get("cover")]) or [""])[0]
            p["images"] = clean_images(body.get("images"))
            p["video"] = clean_youtube(body.get("video"))
            storage.write("posts", posts)
            return p
    raise HTTPException(404, "Không tìm thấy bài viết")


@app.delete("/api/posts/{pid}")
def delete_post(pid: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "blog")
    posts = storage.read("posts", [])
    remaining = [p for p in posts if p["id"] != pid]
    if len(remaining) == len(posts):
        raise HTTPException(404, "Không tìm thấy bài viết")
    storage.write("posts", remaining)
    return {"ok": True}


# Phục vụ file tĩnh (đặt cuối để không che các route /api)
app.mount("/", StaticFiles(directory=ROOT, html=True), name="static")

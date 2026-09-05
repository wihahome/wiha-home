"""WIHA BABY — backend cho web bán hàng + quản trị phân quyền.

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
import html
import json
import random
import re
import secrets
import smtplib
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from email.message import EmailMessage
from pathlib import Path

import time
from fastapi import Body, FastAPI, Header, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles

import storage

ROOT = Path(__file__).parent

ALL_PERMS = [
    "quan-tri", "san-pham", "don-hang", "blog", "khach-hang", "danh-gia", "cai-dat", "khuyen-mai",
]
SESSION_DAYS = 7
CUSTOMER_SESSION_DAYS = 30  # Khách mua sắm, không cần siết như phiên quản trị

# Mật khẩu cấp lần đầu. Ai cũng đoán được nên trang quản trị sẽ cảnh báo đỏ
# cho tới khi đổi — xem cờ "matKhauMacDinh" trả về lúc đăng nhập.
DEFAULT_PASSWORD = "wiha123"

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s.]+\.[^@\s]+$")
USERNAME_RE = re.compile(r"^[a-z0-9_]{3,20}$")
# SĐT di động VN: 10 số, bắt đầu bằng 0 rồi tới 1 trong 5 đầu số nhà mạng
# (03/05/07/08/09) — cũng nhận dạng gõ +84/84 thay cho số 0 đầu.
VN_PHONE_RE = re.compile(r"^0[35789]\d{8}$")
DATA_URL_RE = re.compile(r"^data:(image/(?:jpeg|png|webp));base64,(.+)$", re.S)
IMAGE_ID_RE = re.compile(r"^[a-f0-9]{16}$")

MAX_IMAGE_BYTES = 3_000_000  # ~3MB sau khi trình duyệt đã nén
MAX_IMAGES_PER_PRODUCT = 9
MAX_VARIANTS_PER_PRODUCT = 100  # số tổ hợp, VD 10 màu × 8 size
MAX_VARIANT_GROUPS = 2          # tối đa 2 tầng, giống Shopee
MAX_OPTIONS_PER_GROUP = 15

CATEGORY_SEED = [
    {"id": "tui", "label": "Túi bỉm sữa", "icon": "🎒"},
    {"id": "anbu", "label": "Ăn & bú", "icon": "🍼"},
    {"id": "soSinh", "label": "Sơ sinh", "icon": "👶"},
    {"id": "raNgoai", "label": "Ra ngoài", "icon": "🚼"},
    {"id": "doChoi", "label": "Đồ chơi", "icon": "🧸"},
    {"id": "me", "label": "Cho mẹ", "icon": "🤱"},
    {"id": "combo", "label": "Combo", "icon": "🎁"},
]

app = FastAPI(title="WIHA BABY API")


@app.middleware("http")
async def them_header_bao_mat(request: Request, call_next):
    """Vài dòng header giúp trình duyệt tự bảo vệ khách."""
    res = await call_next(request)
    # Đừng đoán kiểu file — chặn trò gửi ảnh nhưng ép trình duyệt chạy như script
    res.headers.setdefault("X-Content-Type-Options", "nosniff")
    # Không cho web khác nhúng trang mình vào iframe để lừa khách bấm nhầm
    res.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    # Sang web khác thì đừng gửi kèm đường dẫn đầy đủ đang xem
    res.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    # Bắt buộc HTTPS cho lần sau — chỉ khai khi đang thật sự chạy HTTPS
    if request.headers.get("x-forwarded-proto") == "https":
        res.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    return res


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


# ---------------- Phiên đăng nhập của khách hàng (tách riêng khỏi phiên quản trị) ----------------

def load_customer_sessions() -> dict:
    sessions = storage.read("customer_sessions", {}) or {}
    now = datetime.now().isoformat()
    alive = {t: s for t, s in sessions.items() if s.get("exp", "") > now}
    if len(alive) != len(sessions):
        storage.write("customer_sessions", alive)
    return alive


def create_customer_session(cid: str) -> str:
    sessions = load_customer_sessions()
    token = secrets.token_hex(32)
    sessions[token] = {
        "customerId": cid,
        "exp": (datetime.now() + timedelta(days=CUSTOMER_SESSION_DAYS)).isoformat(),
    }
    storage.write("customer_sessions", sessions)
    return token


def drop_customer_session(token: str):
    sessions = load_customer_sessions()
    if token in sessions:
        del sessions[token]
        storage.write("customer_sessions", sessions)


def get_customer_by_id(cid: str) -> dict | None:
    return next((c for c in storage.read("customers", []) if c["id"] == cid), None)


def public_customer(c: dict) -> dict:
    return {
        "id": c["id"], "name": c["name"], "phone": c["phone"],
        "email": c["email"], "username": c.get("username", ""),
        "unlimitedSpins": bool(c.get("unlimitedSpins")),
    }


def current_customer(token: str | None) -> dict:
    if not token:
        raise HTTPException(401, "Chưa đăng nhập")
    session = load_customer_sessions().get(token)
    if not session:
        raise HTTPException(401, "Phiên hết hạn, đăng nhập lại nhé")
    cust = get_customer_by_id(session["customerId"])
    if not cust:
        raise HTTPException(401, "Tài khoản không còn tồn tại")
    return cust


def optional_customer(token: str | None) -> dict | None:
    """Như current_customer nhưng không bắt buộc — dùng cho những chỗ đăng
    nhập là tuỳ chọn (VD gắn customerId vào đơn hàng nếu khách đã đăng nhập)."""
    if not token:
        return None
    session = load_customer_sessions().get(token)
    if not session:
        return None
    return get_customer_by_id(session["customerId"])


RESET_TOKEN_HOURS = 1


def load_reset_tokens() -> dict:
    tokens = storage.read("password_resets", {}) or {}
    now = datetime.now().isoformat()
    alive = {t: v for t, v in tokens.items() if v.get("exp", "") > now}
    if len(alive) != len(tokens):
        storage.write("password_resets", alive)
    return alive


def create_reset_token(customer_id: str) -> str:
    tokens = load_reset_tokens()
    token = secrets.token_urlsafe(32)
    tokens[token] = {
        "customerId": customer_id,
        "exp": (datetime.now() + timedelta(hours=RESET_TOKEN_HOURS)).isoformat(),
    }
    storage.write("password_resets", tokens)
    return token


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
            "password": hash_password(DEFAULT_PASSWORD),
            "perms": ALL_PERMS,
        }])
    if storage.read("products", None) is None:
        storage.write("products", bundled("products", []))
    if storage.read("categories", None) is None:
        storage.write("categories", CATEGORY_SEED)
    if storage.read("posts", None) is None:
        storage.write("posts", bundled("posts", [{
            "id": "checklist-di-sinh",
            "title": "Checklist đi sinh — trong túi bỉm sữa cần có gì?",
            "content": (
                "Lần đầu đi sinh, mẹ nào cũng sợ thiếu đồ. Đây là danh sách tụi mình "
                "tổng hợp từ kinh nghiệm của hàng trăm mẹ đã mua túi ở WIHA BABY.\n\n"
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
                "title": "WIHA BABY",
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

    # Thêm quyền quản lý mã giảm giá / vòng quay cho tài khoản quản trị
    if meta.get("v_khuyen_mai") != 1:
        users = storage.read("users", [])
        changed = False
        for u in users:
            if "quan-tri" in u["perms"] and "khuyen-mai" not in u["perms"]:
                u["perms"].append("khuyen-mai")
                changed = True
        if changed:
            storage.write("users", users)
        meta["v_khuyen_mai"] = 1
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

LOGIN_MAX_TRIES = 8      # Sai quá số này trong khoảng dưới thì phải chờ
LOGIN_WINDOW = 300       # 5 phút
_login_tries: dict[str, list[float]] = {}


def client_ip(request: Request) -> str:
    """IP thật của khách. Render đứng sau proxy nên phải đọc X-Forwarded-For."""
    fwd = request.headers.get("x-forwarded-for", "")
    ip = fwd.split(",")[0].strip() or (request.client.host if request.client else "?")
    return ip[:45]


def chan_do_mat_khau(ip: str):
    """Chặn dò mật khẩu: gõ sai nhiều lần từ cùng một máy thì bắt chờ.

    Không có cái này thì máy tự động thử vài nghìn mật khẩu mỗi phút, mật khẩu
    ngắn kiểu gì cũng ra.
    """
    now = time.time()
    lan = [t for t in _login_tries.get(ip, []) if now - t < LOGIN_WINDOW]
    _login_tries[ip] = lan
    if len(lan) >= LOGIN_MAX_TRIES:
        cho = int((LOGIN_WINDOW - (now - lan[0])) / 60) + 1
        raise HTTPException(429, f"Sai quá nhiều lần — thử lại sau khoảng {cho} phút")


@app.post("/api/auth/login")
def login(body: dict = Body(...), request: Request = None):
    ip = client_ip(request) if request else "?"
    chan_do_mat_khau(ip)

    username = (body.get("username") or "").strip().lower()
    password = body.get("password") or ""
    user = get_user(username)
    if not user or not verify_password(password, user["password"]):
        _login_tries.setdefault(ip, []).append(time.time())
        raise HTTPException(401, "Sai tên đăng nhập hoặc mật khẩu")

    _login_tries.pop(ip, None)  # Vào được rồi thì xoá lịch sử gõ sai
    return {
        "token": create_session(username),
        "user": public_user(user),
        "matKhauMacDinh": verify_password(DEFAULT_PASSWORD, user["password"]),
    }


@app.post("/api/auth/logout")
def logout(x_auth_token: str | None = Header(None)):
    if x_auth_token:
        drop_session(x_auth_token)
    return {"ok": True}


@app.get("/api/auth/me")
def me(x_auth_token: str | None = Header(None)):
    user = current_user(x_auth_token)
    return {**public_user(user), "matKhauMacDinh": verify_password(DEFAULT_PASSWORD, user["password"])}


@app.post("/api/auth/change-password")
def change_password(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    user = current_user(x_auth_token)
    if not verify_password(body.get("current") or "", user["password"]):
        raise HTTPException(400, "Mật khẩu hiện tại chưa đúng")
    new = body.get("new") or ""
    if len(new) < 6:
        raise HTTPException(400, "Mật khẩu mới cần ít nhất 6 ký tự")
    if new == DEFAULT_PASSWORD:
        raise HTTPException(400, "Mật khẩu này ai cũng đoán được — chọn mật khẩu khác nhé")

    users = storage.read("users", [])
    for u in users:
        if u["username"] == user["username"]:
            u["password"] = hash_password(new)
    storage.write("users", users)

    # Đá mọi phiên khác của chính người này ra. Đổi mật khẩu thường là vì nghi
    # bị lộ — mà không cắt phiên cũ thì kẻ cầm token vẫn vào được như thường.
    sessions = load_sessions()
    con_lai = {
        t: s for t, s in sessions.items()
        if s["username"] != user["username"] or t == x_auth_token
    }
    if len(con_lai) != len(sessions):
        storage.write("sessions", con_lai)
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


# ---------------- Kho ảnh (tải lên: san-pham, blog hoặc cai-dat, xem: công khai) ----------------

@app.post("/api/images")
def upload_image(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    user = current_user(x_auth_token)
    if not ({"san-pham", "blog", "cai-dat"} & set(user["perms"])):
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


SAFE_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,16}")


def safe_id(raw, used: set) -> str:
    """Giữ nguyên id cũ nếu đang sửa (để giỏ hàng/đơn cũ không bị lệch), còn
    lại thì sinh id mới. Trùng nhau cũng sinh mới cho khỏi lẫn."""
    sid = str(raw or "").strip()
    if not SAFE_ID_RE.fullmatch(sid) or sid in used:
        sid = secrets.token_hex(4)
        while sid in used:
            sid = secrets.token_hex(4)
    used.add(sid)
    return sid


def money_or_none(raw):
    if not raw:
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def clean_sku(raw) -> str:
    """Mã SKU nội bộ của shop — để trống cũng được."""
    return re.sub(r"\s+", " ", str(raw or "")).strip()[:40]


def clean_stock(raw):
    """Số lượng còn trong kho.

    Để trống (None) nghĩa là *không theo dõi tồn* — bán không giới hạn, giống
    hệt trước khi có tính năng này. Nhờ vậy toàn bộ sản phẩm cũ không tự nhiên
    thành "hết hàng". Điền 0 mới là hết hàng thật.
    """
    if raw is None or raw == "":
        return None
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return None


def clean_variant_groups(raw) -> list:
    """Nhóm phân loại kiểu Shopee — tối đa 2 tầng, tên nhóm do người bán tự đặt
    (VD "Màu sắc" × "Kích cỡ"). Chỉ tầng 1 mới gắn ảnh riêng cho từng lựa chọn,
    giống Shopee. Nhóm thiếu tên hoặc không có lựa chọn nào thì bỏ."""
    out = []
    used_ids = set()
    for gi, g in enumerate((raw or [])[:MAX_VARIANT_GROUPS]):
        name = (g.get("name") or "").strip()[:40]
        options, seen_names = [], set()
        for o in (g.get("options") or [])[:MAX_OPTIONS_PER_GROUP]:
            oname = (o.get("name") or "").strip()[:60]
            if not oname or oname.lower() in seen_names:
                continue
            seen_names.add(oname.lower())
            opt = {"id": safe_id(o.get("id"), used_ids), "name": oname}
            if gi == 0:
                opt["image"] = (clean_images([o.get("image")]) or [""])[0]
            options.append(opt)
        if not name or not options:
            continue
        out.append({"name": name, "options": options})
    return out


def clean_variants(raw, groups=None) -> list:
    """Các tổ hợp phân loại kèm giá riêng.

    Có nhóm thì mỗi tổ hợp phải chọn đúng 1 lựa chọn của từng nhóm (optIds),
    tên và ảnh suy ra từ chính các lựa chọn đó. Không có nhóm thì mỗi dòng là
    một phân loại phẳng (dữ liệu cũ trước khi có 2 tầng vẫn dùng được).

    Bỏ trống hết thì sản phẩm dùng đúng giá/ảnh gốc như thường, không đổi gì.
    """
    groups = groups or []
    # Tra cứu lựa chọn theo id, kèm nhóm của nó để chặn kiểu chọn 2 màu cùng lúc
    opt_of = {o["id"]: (gi, o) for gi, g in enumerate(groups) for o in g["options"]}

    out, used_ids, seen_combos = [], set(), set()
    for v in (raw or [])[:MAX_VARIANTS_PER_PRODUCT]:
        price = money_or_none(v.get("price"))
        if not price or price <= 0:
            continue
        old_price = money_or_none(v.get("oldPrice"))
        vid = safe_id(v.get("id"), used_ids)

        if not groups:
            name = (v.get("name") or "").strip()[:60]
            if not name:
                continue
            out.append({
                "id": vid,
                "name": name,
                "price": price,
                "oldPrice": old_price,
                "image": (clean_images([v.get("image")]) or [""])[0],
                "sku": clean_sku(v.get("sku")),
                "stock": clean_stock(v.get("stock")),
            })
            continue

        opt_ids = [str(x) for x in (v.get("optIds") or [])]
        if len(opt_ids) != len(groups) or tuple(opt_ids) in seen_combos:
            continue
        picked = []
        for gi, oid in enumerate(opt_ids):
            found = opt_of.get(oid)
            if not found or found[0] != gi:
                picked = None
                break
            picked.append(found[1])
        if not picked:
            continue
        seen_combos.add(tuple(opt_ids))
        out.append({
            "id": vid,
            "optIds": opt_ids,
            "name": " / ".join(o["name"] for o in picked),
            "price": price,
            "oldPrice": old_price,
            "image": picked[0].get("image", ""),
            "sku": clean_sku(v.get("sku")),
            "stock": clean_stock(v.get("stock")),
        })
    return out


def clean_variant_payload(body: dict) -> tuple[list, list]:
    """Nhóm + tổ hợp phải khớp nhau. Khai nhóm mà chưa điền giá tổ hợp nào thì
    coi như sản phẩm không có phân loại, khỏi hiện bộ chọn rỗng cho khách."""
    groups = clean_variant_groups(body.get("variantGroups"))
    variants = clean_variants(body.get("variants"), groups)
    return ([], []) if not variants else (groups, variants)


# ---------------- Danh mục sản phẩm (đọc: công khai, sửa: san-pham) ----------------

@app.get("/api/categories")
def list_categories():
    return storage.read("categories", [])


@app.post("/api/categories")
def create_category(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "san-pham")
    cats = storage.read("categories", [])

    label = (body.get("label") or "").strip()[:60]
    if not label:
        raise HTTPException(400, "Cần tên danh mục")
    icon = (body.get("icon") or "🏷️").strip()[:8] or "🏷️"

    cid = slugify(label)
    base, n = cid, 2
    while any(c["id"] == cid for c in cats):
        cid = f"{base}-{n}"
        n += 1

    cat = {"id": cid, "label": label, "icon": icon}
    cats.append(cat)
    storage.write("categories", cats)
    return cat


@app.put("/api/categories/{cid}")
def update_category(cid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "san-pham")
    cats = storage.read("categories", [])
    for c in cats:
        if c["id"] == cid:
            label = (body.get("label") or "").strip()[:60]
            if not label:
                raise HTTPException(400, "Cần tên danh mục")
            c["label"] = label
            c["icon"] = (body.get("icon") or c["icon"]).strip()[:8] or c["icon"]
            storage.write("categories", cats)
            return c
    raise HTTPException(404, "Không tìm thấy danh mục")


@app.delete("/api/categories/{cid}")
def delete_category(cid: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "san-pham")
    cats = storage.read("categories", [])
    if not any(c["id"] == cid for c in cats):
        raise HTTPException(404, "Không tìm thấy danh mục")

    used = sum(1 for p in storage.read("products", []) if p.get("cat") == cid)
    if used > 0:
        raise HTTPException(
            400,
            f"Còn {used} sản phẩm đang dùng danh mục này — chuyển họ sang danh mục khác trước nhé",
        )

    storage.write("categories", [c for c in cats if c["id"] != cid])
    return {"ok": True}


@app.get("/api/products")
def list_products(all: int = 0, x_auth_token: str | None = Header(None)):
    products = storage.read("products", [])
    if all:
        require_perm(x_auth_token, "san-pham")
        return products
    # Khách chỉ thấy sản phẩm đang bật — sản phẩm cũ chưa có trường "active"
    # thì coi như đang hiện (mặc định True)
    return [p for p in products if p.get("active", True)]


@app.get("/api/products/{pid}")
def get_product(pid: str, x_auth_token: str | None = Header(None)):
    for p in storage.read("products", []):
        if p["id"] == pid:
            if not p.get("active", True):
                # Sản phẩm đang ẩn: chỉ người có quyền sản phẩm mới xem được
                # (để kiểm tra lại trước khi hiện), khách ngoài coi như 404
                try:
                    require_perm(x_auth_token, "san-pham")
                except HTTPException:
                    raise HTTPException(404, "Không tìm thấy sản phẩm")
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
        "sku": clean_sku(body.get("sku")),
        "stock": clean_stock(body.get("stock")),
        "thumb": body.get("thumb") or "cream",
        "tag": body.get("tag") or "",
        "featured": bool(body.get("featured")),
        "active": bool(body.get("active", True)),
        "images": clean_images(body.get("images")),
        "shortDesc": (body.get("shortDesc") or "").strip()[:300],
        "desc": (body.get("desc") or "").strip(),
        "contentImages": clean_images(body.get("contentImages")),
        "usp": clean_usp(body.get("usp")),
        "video": clean_youtube(body.get("video")),
    }
    product["variantGroups"], product["variants"] = clean_variant_payload(body)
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
            p["sku"] = clean_sku(body.get("sku"))
            p["stock"] = clean_stock(body.get("stock"))
            # "bag" (ảnh balo vẽ bằng SVG) không còn khai được trong form nữa,
            # nhưng vài sản phẩm cũ chưa có ảnh thật vẫn đang dùng — để nguyên,
            # đừng xoá khi lưu, kẻo chúng mất hình.
            p["thumb"] = body.get("thumb") or p["thumb"]
            p["tag"] = body.get("tag") or ""
            p["featured"] = bool(body.get("featured"))
            p["active"] = bool(body.get("active", True))
            p["images"] = clean_images(body.get("images"))
            p["shortDesc"] = (body.get("shortDesc") or "").strip()[:300]
            p["desc"] = (body.get("desc") or "").strip()
            p["contentImages"] = clean_images(body.get("contentImages"))
            p["usp"] = clean_usp(body.get("usp"))
            p["video"] = clean_youtube(body.get("video"))
            p["variantGroups"], p["variants"] = clean_variant_payload(body)
            storage.write("products", products)
            return p
    raise HTTPException(404, "Không tìm thấy sản phẩm")


@app.patch("/api/products/{pid}")
def patch_product(pid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    """Ẩn/hiện nhanh — không cần mở lại cả form sửa."""
    require_perm(x_auth_token, "san-pham")
    products = storage.read("products", [])
    for p in products:
        if p["id"] == pid:
            if "active" in body:
                p["active"] = bool(body["active"])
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


# ---------------- Mã giảm giá (xem/áp dụng: công khai, quản lý: khuyen-mai) ----------------

CODE_RE = re.compile(r"^[A-Z0-9]{3,20}$")


def gen_coupon_code() -> str:
    """Sinh mã ngẫu nhiên không trùng — dùng cho quà vòng quay, khách khỏi tự nghĩ mã."""
    coupons = storage.read("coupons", [])
    used = {c["code"] for c in coupons}
    bang_chu = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # bỏ ký tự dễ lẫn: I/1, O/0
    while True:
        code = "".join(secrets.choice(bang_chu) for _ in range(6))
        if code not in used:
            return code


def clean_coupon_body(body: dict, existing: dict | None = None) -> dict:
    """Chuẩn hoá + kiểm tra dữ liệu một mã giảm giá. `existing` có giá trị khi
    đang sửa — giữ nguyên usedCount, code, source thay vì cho ghi đè."""
    kind = str(body.get("type") or "percent").strip()
    if kind not in ("percent", "fixed"):
        raise HTTPException(400, "Loại giảm giá chỉ chọn được theo % hoặc số tiền")

    try:
        value = int(body.get("value") or 0)
    except (TypeError, ValueError):
        raise HTTPException(400, "Giá trị giảm phải là số")
    if value <= 0:
        raise HTTPException(400, "Giá trị giảm phải lớn hơn 0")
    if kind == "percent" and value > 100:
        raise HTTPException(400, "Giảm theo % không quá 100")

    def so_khong_am(key, mac_dinh=None):
        raw = body.get(key)
        if raw in (None, ""):
            return mac_dinh
        try:
            n = int(raw)
        except (TypeError, ValueError):
            raise HTTPException(400, f"Ô '{key}' phải là số")
        if n < 0:
            raise HTTPException(400, f"Ô '{key}' không được âm")
        return n

    expires = str(body.get("expiresAt") or "").strip()[:10]
    if expires and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", expires):
        raise HTTPException(400, "Ngày hết hạn phải theo dạng YYYY-MM-DD")

    # Để trống = áp dụng toàn shop. Có chọn = mã chỉ giảm giá được đúng sản
    # phẩm đó thôi, sản phẩm khác trong giỏ không được tính vào.
    product_id = str(body.get("productId") or "").strip()
    product_name = ""
    if product_id:
        product = next((p for p in storage.read("products", []) if p["id"] == product_id), None)
        if not product:
            raise HTTPException(400, "Sản phẩm áp dụng mã không tồn tại")
        product_name = product["name"]

    return {
        **(existing or {}),
        "type": kind,
        "value": value,
        "maxDiscount": so_khong_am("maxDiscount"),
        "minOrder": so_khong_am("minOrder", 0),
        "active": bool(body.get("active", True)),
        "expiresAt": expires,
        "usageLimit": so_khong_am("usageLimit"),
        "usedCount": (existing or {}).get("usedCount", 0),
        "note": str(body.get("note") or "").strip()[:200],
        "productId": product_id or None,
        "productName": product_name,
    }


def coupon_eligible_items(coupon: dict, items: list) -> list:
    """Những dòng trong giỏ mà mã này tính giảm được — cả giỏ nếu mã áp dụng
    toàn shop, chỉ đúng dòng sản phẩm đó nếu mã gắn riêng cho 1 sản phẩm
    (`items` mỗi dòng cần có "id" dạng productId hoặc productId::variantId)."""
    if not coupon.get("productId"):
        return items
    return [it for it in items if str(it.get("id") or "").partition("::")[0] == coupon["productId"]]


def tinh_giam_gia(coupon: dict, items: list) -> int:
    """Số tiền được giảm cho một mã — chỉ tính trên phần giỏ mã áp dụng
    được, đã kẹp trong khoảng hợp lệ."""
    elig_subtotal = sum(it["price"] * it["qty"] for it in coupon_eligible_items(coupon, items))
    if coupon["type"] == "percent":
        giam = elig_subtotal * coupon["value"] // 100
        if coupon.get("maxDiscount"):
            giam = min(giam, coupon["maxDiscount"])
    else:
        giam = coupon["value"]
    return max(0, min(giam, elig_subtotal))


def kiem_tra_coupon(code: str, items: list) -> dict:
    """Mã có dùng được cho giỏ hàng này không. Ném lỗi kèm lý do cụ thể nếu
    không — validate ở giỏ hàng lẫn lúc đặt hàng đều gọi chung chỗ này để
    khỏi lệch logic. `items` mỗi dòng cần có "id"/"price"/"qty"."""
    code = code.strip().upper()
    coupon = next((c for c in storage.read("coupons", []) if c["code"] == code), None)
    if not coupon:
        raise HTTPException(404, "Mã giảm giá không tồn tại")
    if not coupon.get("active", True):
        raise HTTPException(400, "Mã này đang tạm ngưng")
    if coupon.get("expiresAt") and coupon["expiresAt"] < datetime.now().strftime("%Y-%m-%d"):
        raise HTTPException(400, "Mã đã hết hạn")
    if coupon.get("usageLimit") is not None and coupon["usedCount"] >= coupon["usageLimit"]:
        raise HTTPException(400, "Mã đã hết lượt dùng")
    elig_items = coupon_eligible_items(coupon, items)
    if coupon.get("productId") and not elig_items:
        raise HTTPException(400, f'Mã này chỉ áp dụng cho sản phẩm "{coupon.get("productName") or "đã chọn"}"')
    elig_subtotal = sum(it["price"] * it["qty"] for it in elig_items)
    if elig_subtotal < coupon.get("minOrder", 0):
        raise HTTPException(400, f"Đơn cần từ {coupon['minOrder']:,}đ mới dùng được mã này".replace(",", "."))
    return coupon


def purge_expired_wheel_coupons() -> None:
    """Mã tự sinh từ vòng quay may mắn (hạn 7 ngày) hết hạn thì xoá luôn khỏi
    danh sách, khỏi rác — mã chủ shop tự tạo tay thì giữ nguyên dù hết hạn,
    để còn biết mà bật lại/gia hạn. Gọi mỗi khi có người xem hoặc quay
    thêm, thay cho việc phải chạy cron riêng."""
    coupons = storage.read("coupons", [])
    today = datetime.now().strftime("%Y-%m-%d")
    con_lai = [
        c for c in coupons
        if not (c.get("source") == "wheel" and c.get("expiresAt") and c["expiresAt"] < today)
    ]
    if len(con_lai) != len(coupons):
        storage.write("coupons", con_lai)


@app.get("/api/coupons")
def list_coupons(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khuyen-mai")
    purge_expired_wheel_coupons()
    return list(reversed(storage.read("coupons", [])))


@app.post("/api/coupons")
def create_coupon(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khuyen-mai")
    coupons = storage.read("coupons", [])

    code = str(body.get("code") or "").strip().upper()
    if not code:
        raise HTTPException(400, "Cần nhập mã")
    if not CODE_RE.fullmatch(code):
        raise HTTPException(400, "Mã chỉ gồm chữ IN HOA và số, 3-20 ký tự")
    if any(c["code"] == code for c in coupons):
        raise HTTPException(400, f'Mã "{code}" đã tồn tại rồi')

    coupon = {
        "code": code,
        "source": "manual",
        "createdAt": datetime.now().strftime("%Y-%m-%d %H:%M"),
        **clean_coupon_body(body),
    }
    coupons.append(coupon)
    storage.write("coupons", coupons)
    return coupon


@app.put("/api/coupons/{code}")
def update_coupon(code: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khuyen-mai")
    coupons = storage.read("coupons", [])
    for i, c in enumerate(coupons):
        if c["code"] == code.strip().upper():
            coupons[i] = {**c, **clean_coupon_body(body, c)}
            storage.write("coupons", coupons)
            return coupons[i]
    raise HTTPException(404, "Không tìm thấy mã")


@app.delete("/api/coupons/{code}")
def delete_coupon(code: str, x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khuyen-mai")
    coupons = storage.read("coupons", [])
    con_lai = [c for c in coupons if c["code"] != code.strip().upper()]
    if len(con_lai) == len(coupons):
        raise HTTPException(404, "Không tìm thấy mã")
    storage.write("coupons", con_lai)
    return {"ok": True}


@app.post("/api/coupons/validate")
def validate_coupon(body: dict = Body(...)):
    """Công khai — khách gõ mã vào giỏ hàng để xem trước số tiền được giảm.
    Số tiền cuối cùng vẫn được server tính lại một lần nữa lúc đặt hàng thật,
    kết quả ở đây chỉ để hiển thị cho khách xem trước. Giá luôn lấy lại từ
    server theo đúng sản phẩm/phân loại, không tin giá client gửi lên."""
    code = str(body.get("code") or "")
    product_list = storage.read("products", [])
    products_by_id = {p["id"]: p for p in product_list}

    items = []
    for it in body.get("items") or []:
        raw_id = str(it.get("id") or "")
        product_id, _, variant_id = raw_id.partition("::")
        p = products_by_id.get(product_id)
        if not p:
            continue
        qty = max(1, int(it.get("qty") or 1))
        price = p["price"]
        if variant_id:
            variant = next((v for v in p.get("variants", []) if v["id"] == variant_id), None)
            if not variant:
                continue
            price = variant["price"]
        items.append({"id": raw_id, "price": price, "qty": qty})

    coupon = kiem_tra_coupon(code, items)
    return {
        "ok": True,
        "code": coupon["code"],
        "type": coupon["type"],
        "value": coupon["value"],
        "discount": tinh_giam_gia(coupon, items),
    }


# ---------------- Vòng quay may mắn (xem: công khai, quay: phải đăng nhập, cấu hình: khuyen-mai) ----------------

MAX_WHEEL_SLOTS = 12

WHEEL_DEFAULT = {
    "enabled": False,
    "title": "Quay là trúng 🎡",
    "subtitle": "Quay một lần mỗi ngày, biết đâu trúng mã giảm giá!",
    "spinsPerDay": 1,
    "slots": [],
}


def wheel_config() -> dict:
    return {**WHEEL_DEFAULT, **(storage.read("wheel", {}) or {})}


def clean_wheel_slot(s: dict) -> dict | None:
    label = str(s.get("label") or "").strip()[:40]
    if not label:
        return None
    try:
        weight = max(0, int(s.get("weight") or 0))
    except (TypeError, ValueError):
        weight = 0
    kind = str(s.get("type") or "none").strip()
    if kind not in ("percent", "fixed", "none", "luck"):
        kind = "none"
    value = 0
    if kind in ("percent", "fixed"):
        try:
            value = max(0, int(s.get("value") or 0))
        except (TypeError, ValueError):
            value = 0
        if kind == "percent":
            value = min(100, value)
        if value <= 0:
            kind, value = "none", 0  # Giải "0đ / 0%" thì coi như ô trật, khỏi sinh mã rác
    color = str(s.get("color") or "#f0d9c8").strip()
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        color = "#f0d9c8"
    sid = str(s.get("id") or "").strip()
    if not re.fullmatch(r"[a-f0-9]{1,16}", sid):
        sid = secrets.token_hex(4)
    return {"id": sid, "label": label, "type": kind, "value": value, "weight": weight, "color": color}


@app.get("/api/wheel")
def get_wheel():
    """Công khai — KHÔNG trả trọng số (weight) ra ngoài, chỉ đủ để vẽ vòng quay.
    Kết quả quay luôn do server quyết định ở /api/wheel/spin, tỉ lệ thật giữ
    kín thì khách mới không dò được ô nào dễ trúng."""
    cfg = wheel_config()
    return {
        "enabled": cfg["enabled"] and any(s["weight"] > 0 for s in cfg["slots"]),
        "title": cfg["title"],
        "subtitle": cfg["subtitle"],
        "slots": [{"id": s["id"], "label": s["label"], "color": s["color"]} for s in cfg["slots"]],
    }


@app.get("/api/wheel/admin")
def get_wheel_admin(x_auth_token: str | None = Header(None)):
    """Cho quản trị viên xem đủ cấu hình để sửa, bao gồm cả trọng số — chỗ
    duy nhất trọng số được trả ra, và phải có quyền khuyen-mai mới gọi được."""
    require_perm(x_auth_token, "khuyen-mai")
    return wheel_config()


@app.put("/api/wheel")
def update_wheel(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khuyen-mai")

    def so_nguyen(key, mac_dinh, lo, hi):
        try:
            n = int(body.get(key, mac_dinh))
        except (TypeError, ValueError):
            n = mac_dinh
        return max(lo, min(hi, n))

    slots = [clean_wheel_slot(s) for s in (body.get("slots") or [])[:MAX_WHEEL_SLOTS]]
    cfg = {
        "enabled": bool(body.get("enabled", False)),
        "title": str(body.get("title") or "").strip()[:80] or WHEEL_DEFAULT["title"],
        "subtitle": str(body.get("subtitle") or "").strip()[:160],
        "spinsPerDay": so_nguyen("spinsPerDay", 1, 1, 20),
        "slots": [s for s in slots if s],
    }
    storage.write("wheel", cfg)
    return cfg


def hom_nay() -> str:
    return datetime.now().strftime("%Y-%m-%d")


@app.post("/api/wheel/spin")
def spin_wheel(x_customer_token: str | None = Header(None)):
    """Server tự bốc ô trúng theo trọng số đã cấu hình — không nhận ô trúng
    từ client, tránh client tự sửa JS để luôn thắng giải to.

    Bắt buộc đăng nhập mới quay được — dùng luôn mã khách hàng thật để chặn
    quay spam trong ngày (khó lách hơn hẳn kiểu định danh trình duyệt cũ), và
    mã giảm giá trúng được tự gắn theo số điện thoại của tài khoản, khỏi cần
    khách nhập lại."""
    cust = current_customer(x_customer_token)

    cfg = wheel_config()
    slots = [s for s in cfg["slots"] if s["weight"] > 0]
    if not cfg["enabled"] or not slots:
        raise HTTPException(400, "Vòng quay hiện chưa mở")

    spins = storage.read("wheel_spins", {})
    ngay = hom_nay()
    da_quay = spins.get(cust["id"], {}).get(ngay, 0)
    # Tài khoản được đánh dấu "không giới hạn" (bật trong tab Khách hàng) thì
    # bỏ qua giới hạn lượt/ngày — dùng để chủ shop tự quay test thoải mái
    if not cust.get("unlimitedSpins") and da_quay >= cfg["spinsPerDay"]:
        raise HTTPException(400, "Hôm nay quay hết lượt rồi, mai quay tiếp nhé")

    # Ô "Không trúng" chỉ để vẽ cho vòng quay đỡ trống, KHÔNG bao giờ được bốc
    # làm kết quả thật. Ô "Chúc bạn may mắn" thì ngược lại — vẫn tính vào lượt
    # bốc bình thường như ô có quà, khách có thể quay trúng thật vào đây, chỉ
    # là không có mã giảm giá nào được cấp thôi.
    kho_qua = [s for s in slots if s["type"] != "none"] or slots

    # Bốc ngẫu nhiên có trọng số bằng random.choices — an toàn cho trò chơi
    # thông thường (không phải mật mã), và đơn giản hơn hẳn tự viết CSPRNG
    # có trọng số
    trung = random.choices(kho_qua, weights=[s["weight"] for s in kho_qua], k=1)[0]

    spins.setdefault(cust["id"], {})[ngay] = da_quay + 1
    # Dọn bớt ngày cũ, khỏi phình file vô hạn theo thời gian
    spins[cust["id"]] = {ngay: spins[cust["id"]][ngay]}
    storage.write("wheel_spins", spins)

    prize = None
    if trung["type"] in ("percent", "fixed"):
        purge_expired_wheel_coupons()  # dọn mã cũ trước, khỏi phình file vô hạn
        code = gen_coupon_code()
        coupon = {
            "code": code,
            "type": trung["type"],
            "value": trung["value"],
            "maxDiscount": None,
            "minOrder": 0,
            "active": True,
            "expiresAt": (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d"),
            "usageLimit": 1,
            "usedCount": 0,
            "source": "wheel",
            "phone": digits_only(cust["phone"]),
            "createdAt": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "note": f'Quà từ vòng quay may mắn — {cust["name"]}',
        }
        coupons = storage.read("coupons", [])
        coupons.append(coupon)
        storage.write("coupons", coupons)
        prize = {
            "code": code, "type": trung["type"], "value": trung["value"],
            "expiresAt": coupon["expiresAt"],
        }

    return {"slotId": trung["id"], "label": trung["label"], "prize": prize}


@app.get("/api/coupons/lookup")
def lookup_coupons(x_customer_token: str | None = Header(None)):
    """Chỉ khách đã đăng nhập mới tra được, và luôn dùng SĐT của chính tài
    khoản đang đăng nhập — không nhận SĐT tuỳ ý từ client nữa, tránh việc
    ai đó dò/đoán số điện thoại người khác để lấy trộm mã giảm giá của họ."""
    cust = current_customer(x_customer_token)
    phone_digits = digits_only(cust["phone"])
    if not phone_digits:
        return []
    today = hom_nay()
    out = []
    for c in storage.read("coupons", []):
        if digits_only(c.get("phone") or "") != phone_digits:
            continue
        if not c.get("active", True):
            continue
        if c.get("expiresAt") and c["expiresAt"] < today:
            continue
        if c.get("usageLimit") is not None and c["usedCount"] >= c["usageLimit"]:
            continue
        out.append({
            "code": c["code"], "type": c["type"], "value": c["value"], "expiresAt": c.get("expiresAt"),
        })
    return out


# ---------------- Đơn hàng (tạo: công khai, xem/sửa: don-hang) ----------------

def stock_holder(product: dict, variant_id: str) -> dict:
    """Nơi giữ số lượng của một dòng hàng: phân loại nếu khách mua theo phân
    loại, còn không thì chính sản phẩm. Trả dict rỗng nếu phân loại đã bị xoá."""
    if variant_id:
        v = next((v for v in product.get("variants", []) if v["id"] == variant_id), None)
        return v or {}
    return product


def adjust_stock(items, products_by_id: dict, sign: int) -> bool:
    """Trừ (sign=-1, lúc bán) hoặc hoàn (sign=+1, lúc huỷ đơn) số lượng kho.

    Dòng nào không khai số lượng thì bỏ qua. Trả True nếu có gì thay đổi, để
    bên gọi biết có cần ghi lại file sản phẩm hay không.
    """
    changed = False
    for it in items:
        product_id, _, variant_id = str(it.get("id") or "").partition("::")
        p = products_by_id.get(product_id)
        if not p:
            continue
        holder = stock_holder(p, variant_id)
        if holder.get("stock") is None:
            continue
        holder["stock"] = max(0, holder["stock"] + sign * max(1, int(it.get("qty") or 1)))
        changed = True
    return changed


@app.post("/api/orders")
def create_order(body: dict = Body(...), x_customer_token: str | None = Header(None)):
    # Đăng nhập lúc đặt hàng là tuỳ chọn — có thì gắn đơn vào tài khoản, không
    # có vẫn đặt được bình thường như khách vãng lai
    cust = optional_customer(x_customer_token)

    name = (body.get("name") or "").strip()
    phone = (body.get("phone") or "").strip()
    address = (body.get("address") or "").strip()
    items = body.get("items") or []
    if not name or not phone or not address:
        raise HTTPException(400, "Cần tên, số điện thoại và địa chỉ")
    if not valid_vn_phone(phone):
        raise HTTPException(400, "Số điện thoại chưa đúng định dạng SĐT Việt Nam (10 số, bắt đầu 03/05/07/08/09), mẹ kiểm tra lại giúp")
    if not items:
        raise HTTPException(400, "Giỏ hàng trống")

    # Tính lại tiền theo giá trên server, không tin giá client gửi lên
    product_list = storage.read("products", [])
    products = {p["id"]: p for p in product_list}
    clean_items, subtotal = [], 0
    for it in items:
        # id có thể là "productId" (mua thẳng) hoặc "productId::variantId"
        # (mua theo phân loại màu/size…)
        raw_id = str(it.get("id") or "")
        product_id, _, variant_id = raw_id.partition("::")
        p = products.get(product_id)
        qty = max(1, int(it.get("qty") or 1))
        if not p or not p.get("active", True):
            continue  # Sản phẩm không tồn tại hoặc đang ẩn thì bỏ qua

        # Đặt tên khác `name` — biến đó đang giữ tên khách hàng, đè vào là mất
        price, item_name = p["price"], p["name"]
        if variant_id:
            variant = next((v for v in p.get("variants", []) if v["id"] == variant_id), None)
            if not variant:
                continue  # Phân loại đã bị xoá/đổi từ lúc khách thêm vào giỏ
            price, item_name = variant["price"], f'{p["name"]} — {variant["name"]}'

        # Chặn bán quá số lượng còn trong kho. Sản phẩm không khai số lượng
        # (stock = None) thì bán không giới hạn như trước giờ.
        left = stock_holder(p, variant_id).get("stock")
        if left is not None and left < qty:
            raise HTTPException(
                400,
                f'"{item_name}" đã hết hàng rồi ạ'
                if left == 0
                else f'"{item_name}" chỉ còn {left} sản phẩm, mẹ giảm số lượng giúp nhé',
            )

        clean_items.append({"id": raw_id, "name": item_name, "price": price, "qty": qty})
        subtotal += price * qty
    if not clean_items:
        raise HTTPException(400, "Không có sản phẩm hợp lệ trong giỏ")

    # Mã giảm giá: tính lại từ đầu trên server, không tin số tiền client gửi
    coupon_code = str(body.get("couponCode") or "").strip()
    discount = 0
    if coupon_code:
        coupon = kiem_tra_coupon(coupon_code, clean_items)
        discount = tinh_giam_gia(coupon, clean_items)

    ship_fee = calc_ship_fee(subtotal)
    total = max(0, subtotal - discount) + ship_fee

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
        "couponCode": coupon_code if discount else "",
        "discount": discount,
        "shipFee": ship_fee,
        "total": total,
        "status": "moi",
        "customerId": cust["id"] if cust else "",
        # Web tự ghi nhớ nguồn khách bấm vào (link có ?utm_source=... hoặc
        # trang giới thiệu tới) rồi gắn vào đây lúc đặt hàng — xem
        # captureUtmSource() trong main.js
        "utmSource": (body.get("utmSource") or "").strip()[:60],
        "utmMedium": (body.get("utmMedium") or "").strip()[:60],
        "utmCampaign": (body.get("utmCampaign") or "").strip()[:100],
    }
    orders.append(order)
    storage.write("orders", orders)

    # Dùng mã rồi thì tính vào lượt đã dùng, huỷ đơn sau này sẽ trả lại
    if discount:
        coupons = storage.read("coupons", [])
        for c in coupons:
            if c["code"] == coupon_code.strip().upper():
                c["usedCount"] = c.get("usedCount", 0) + 1
        storage.write("coupons", coupons)

    # Bán xong thì trừ kho. Huỷ đơn sau này sẽ được hoàn lại (xem update_order).
    if adjust_stock(clean_items, products, -1):
        storage.write("products", product_list)

    push_order_to_pancake(order)

    return {
        "ok": True, "id": order["id"], "subtotal": subtotal,
        "discount": discount, "shipFee": ship_fee, "total": total,
    }


@app.get("/api/orders/mine")
def list_my_orders(x_customer_token: str | None = Header(None)):
    """Chỉ khách đã đăng nhập mới xem được, và chỉ thấy đúng đơn của mình —
    đơn đặt lúc chưa đăng nhập (khách vãng lai) sẽ không gắn customerId nên
    không hiện ở đây được, kể cả sau này khách có tạo tài khoản."""
    cust = current_customer(x_customer_token)
    orders = [o for o in storage.read("orders", []) if o.get("customerId") == cust["id"]]
    return list(reversed(orders))


@app.get("/api/orders")
def list_orders(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "don-hang")
    return list(reversed(storage.read("orders", [])))


# ---------------- Đếm lượt click từ link UTM (không cần đăng nhập, khách vào trang là ghi nhận) ----------------

@app.post("/api/track/utm-click")
def track_utm_click(body: dict = Body(...)):
    source = str(body.get("source") or "").strip()[:60]
    if not source:
        return {"ok": True}
    today = datetime.now().strftime("%Y-%m-%d")
    clicks = storage.read("utm_clicks", {})
    day = clicks.setdefault(today, {})
    day[source] = day.get(source, 0) + 1
    storage.write("utm_clicks", clicks)
    return {"ok": True}


@app.get("/api/track/utm-click")
def get_utm_clicks(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "don-hang")
    return storage.read("utm_clicks", {})


# ---------------- Kết nối Pancake POS (đọc/ghi cấu hình: cai-dat, webhook: xác thực bằng secret riêng) ----------------

PANCAKE_DEFAULT = {
    "enabled": False,
    "shopId": "",
    "apiKey": "",
    "warehouseId": "",
    "pushOrders": True,
    "webhookSecret": "",
}

# Trạng thái đơn của Pancake là số, WIHA BABY dùng chữ — chỉ map những trạng
# thái có nghĩa tương ứng rõ ràng (0 Mới, 1 Đã xác nhận, 2 Đã gửi hàng,
# 3 Đã nhận, 6 Đã huỷ). Các trạng thái khác của Pancake (đang đóng hàng,
# đang hoàn, hoàn một phần, chờ in...) không có nghĩa tương ứng rõ ràng bên
# web nên bỏ qua, không đoán mò kẻo cập nhật sai.
PANCAKE_STATUS_MAP = {0: "moi", 1: "xac-nhan", 2: "da-gui", 3: "da-nhan", 6: "huy"}


def pancake_settings() -> dict:
    return {**PANCAKE_DEFAULT, **(storage.read("pancake", {}) or {})}


def public_pancake_settings() -> dict:
    cfg = pancake_settings()
    return {
        "enabled": cfg["enabled"],
        "shopId": cfg["shopId"],
        "hasApiKey": bool(cfg["apiKey"]),
        "warehouseId": cfg["warehouseId"],
        "pushOrders": cfg["pushOrders"],
        # Không phải khoá bí mật một chiều như apiKey — cần hiện ra để mẹ copy
        # dán vào ô "Webhook Headers" bên Pancake
        "webhookSecret": cfg["webhookSecret"],
        # Đơn đẩy sang lỗi trước giờ bị nuốt âm thầm (để không làm hỏng luồng
        # đặt hàng của khách) nên mẹ không cách nào biết vì sao — lưu lại kết
        # quả lần đẩy gần nhất để hiện ngay trên trang cài đặt, khỏi phải đoán
        "lastPushAt": cfg.get("lastPushAt", ""),
        "lastPushOk": cfg.get("lastPushOk"),
        "lastPushOrderId": cfg.get("lastPushOrderId", ""),
        "lastPushError": cfg.get("lastPushError", ""),
    }


def push_order_to_pancake(order: dict):
    """Đẩy đơn mới sang Pancake để đóng gói/giao hàng — cố gắng hết sức, lỗi
    thì không làm hỏng luồng đặt hàng của khách (giống send_email), nhưng có
    lưu lại kết quả/lỗi lần gần nhất để hiện trên trang cài đặt — trước đây
    lỗi bị nuốt hoàn toàn âm thầm nên không có cách nào biết vì sao đơn không
    sang được Pancake.

    custom_id = mã đơn của web, dùng để khớp lại đúng đơn khi Pancake báo đổi
    trạng thái qua webhook.

    Sản phẩm chưa được đối chiếu với danh mục hàng của Pancake (cần biết
    variation_id từng món mới gửi được dòng hàng có cấu trúc), nên tạm thời
    danh sách sản phẩm được gửi dưới dạng ghi chú — đơn vẫn tạo được ngay,
    chỉ là Pancake sẽ không tự trừ kho theo từng sản phẩm."""
    cfg = pancake_settings()
    if not cfg["enabled"] or not cfg["pushOrders"] or not cfg["apiKey"] or not cfg["shopId"]:
        return

    def log_result(ok: bool, error: str = ""):
        c = pancake_settings()
        c["lastPushAt"] = datetime.now().strftime("%Y-%m-%d %H:%M")
        c["lastPushOk"] = ok
        c["lastPushOrderId"] = order["id"]
        c["lastPushError"] = error
        storage.write("pancake", c)

    try:
        items_note = "\n".join(f'{it["name"]} x{it["qty"]}' for it in order["items"])
        payload = {
            "shop_id": int(cfg["shopId"]),
            "custom_id": order["id"],
            "bill_full_name": order["name"],
            "bill_phone_number": order["phone"],
            "shipping_address": {
                "full_name": order["name"],
                "phone_number": order["phone"],
                "address": order["address"],
            },
            "note": items_note + (f'\nGhi chú khách: {order["note"]}' if order.get("note") else ""),
            "shipping_fee": order.get("shipFee", 0),
            "total_discount": order.get("discount", 0),
            "status": 0,
        }
        if cfg["warehouseId"]:
            payload["warehouse_id"] = cfg["warehouseId"]
        url = f'https://pos.pages.fm/api/v1/shops/{cfg["shopId"]}/orders?api_key={cfg["apiKey"]}'
        req = urllib.request.Request(
            url, data=json.dumps(payload).encode("utf-8"), method="POST",
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=10) as res:
            body = json.loads(res.read().decode("utf-8"))
        if body.get("success") is False:
            log_result(False, body.get("message") or "Pancake báo thất bại nhưng không rõ lý do")
        else:
            log_result(True)
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        log_result(False, f"Pancake báo lỗi ({e.code}): {detail}")
    except Exception as e:
        log_result(False, f"Không gửi được: {e}")


@app.get("/api/pancake/settings")
def get_pancake_settings(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    return public_pancake_settings()


@app.put("/api/pancake/settings")
def update_pancake_settings(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    cfg = pancake_settings()

    cfg["enabled"] = bool(body.get("enabled", cfg["enabled"]))
    cfg["pushOrders"] = bool(body.get("pushOrders", cfg["pushOrders"]))

    shop_id = str(body.get("shopId") or "").strip()
    if shop_id:
        # Shop ID của Pancake luôn là số (VD: 1943072197) — gõ nhầm tên/chữ vào
        # đây thì đơn sẽ lặng lẽ không đẩy sang được, nên chặn ngay lúc lưu
        if not shop_id.isdigit():
            raise HTTPException(400, "Shop ID phải là số (xem trong Pancake: Cấu hình → Nâng cao → Kết nối bên thứ 3)")
        cfg["shopId"] = shop_id

    # Khoá để trống = giữ khoá cũ (khỏi phải dán lại mỗi lần sửa cài đặt khác)
    if body.get("clearApiKey"):
        cfg["apiKey"] = ""
    else:
        new_key = (body.get("apiKey") or "").strip()
        if new_key:
            cfg["apiKey"] = new_key

    if "warehouseId" in body:
        cfg["warehouseId"] = str(body.get("warehouseId") or "").strip()

    # Tự sinh 1 lần — mẹ copy dán vào Pancake, không phải tự nghĩ ra
    if not cfg["webhookSecret"]:
        cfg["webhookSecret"] = secrets.token_hex(16)

    storage.write("pancake", cfg)
    return public_pancake_settings()


@app.get("/api/pancake/test")
def test_pancake_connection(x_auth_token: str | None = Header(None)):
    """Gọi thử API "Thông tin cửa hàng/kho" bằng khoá đã lưu — xác nhận khoá
    còn dùng được, và trả về danh sách kho để mẹ chọn kho mặc định khi tạo
    đơn (không tự đoán kho nào)."""
    require_perm(x_auth_token, "cai-dat")
    cfg = pancake_settings()
    if not cfg["apiKey"] or not cfg["shopId"]:
        raise HTTPException(400, "Chưa khai Shop ID và API Key")
    try:
        req = urllib.request.Request(
            f'https://pos.pages.fm/api/v1/shops/{cfg["shopId"]}/warehouses?api_key={cfg["apiKey"]}',
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=10) as res:
            data = json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise HTTPException(400, f"Pancake báo lỗi ({e.code}) — kiểm tra lại Shop ID/API Key")
    except Exception:
        raise HTTPException(400, "Không kết nối được tới Pancake, thử lại nhé")
    if not data.get("success"):
        raise HTTPException(400, "Pancake từ chối yêu cầu — kiểm tra lại Shop ID/API Key")
    return {"ok": True, "warehouses": [{"id": w["id"], "name": w["name"]} for w in data.get("data", [])]}


@app.post("/api/webhooks/pancake")
async def pancake_webhook(request: Request):
    """Pancake tự gọi vào đây mỗi khi đơn đổi trạng thái (cấu hình bên
    Pancake: Cấu hình → Nâng cao → Kết nối bên thứ 3 → Webhook/API → tab
    Webhook URL). Xác thực bằng 1 header bí mật tự sinh (dán vào ô "Webhook
    Headers" bên Pancake) thay vì để công khai — chặn người lạ giả mạo báo
    đổi trạng thái đơn hàng của khách."""
    cfg = pancake_settings()
    if not cfg["enabled"] or not cfg["webhookSecret"]:
        raise HTTPException(404, "Chưa bật kết nối Pancake")
    if request.headers.get("x-webhook-secret") != cfg["webhookSecret"]:
        raise HTTPException(401, "Sai khoá xác thực webhook")

    body = await request.json()
    # Thực tế đã kiểm tra: Pancake lưu custom_id lúc tạo đơn nhưng khi trả về
    # (kể cả qua webhook) lại để ở field "id" chứ không phải "custom_id" như
    # tài liệu mô tả — kiểm tra cả 2 field cho chắc, không tin đúng 1 chỗ
    order_ref = str(body.get("custom_id") or body.get("id") or "").strip()
    new_status = PANCAKE_STATUS_MAP.get(body.get("status"))
    if not order_ref or new_status is None:
        return {"ok": True}  # Không nhận diện được thì bỏ qua êm, không báo lỗi cho Pancake

    orders = storage.read("orders", [])
    for o in orders:
        if o["id"] == order_ref:
            was_cancelled = o["status"] == "huy"
            o["status"] = new_status
            storage.write("orders", orders)
            sign = 1 if (new_status == "huy" and not was_cancelled) else -1 if (was_cancelled and new_status != "huy") else 0
            if sign:
                product_list = storage.read("products", [])
                if adjust_stock(o["items"], {p["id"]: p for p in product_list}, sign):
                    storage.write("products", product_list)
            break
    return {"ok": True}


@app.patch("/api/orders/{oid}")
def update_order(oid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "don-hang")
    status = body.get("status")
    if status not in ("moi", "xac-nhan", "da-gui", "da-nhan", "huy"):
        raise HTTPException(400, "Trạng thái không hợp lệ")
    orders = storage.read("orders", [])
    for o in orders:
        if o["id"] == oid:
            was_cancelled = o["status"] == "huy"
            o["status"] = status
            storage.write("orders", orders)

            # Huỷ đơn thì hoàn số lượng về kho, mở lại đơn đã huỷ thì trừ lại.
            # Dựa trên trạng thái đang lưu nên bấm nhiều lần cũng không lệch.
            sign = 1 if (status == "huy" and not was_cancelled) else -1 if (was_cancelled and status != "huy") else 0
            if sign:
                product_list = storage.read("products", [])
                if adjust_stock(o["items"], {p["id"]: p for p in product_list}, sign):
                    storage.write("products", product_list)

                # Đơn có dùng mã giảm giá thì lượt dùng cũng hoàn/trừ theo,
                # cùng logic dấu như trên
                if o.get("couponCode"):
                    coupons = storage.read("coupons", [])
                    for c in coupons:
                        if c["code"] == o["couponCode"]:
                            c["usedCount"] = max(0, c.get("usedCount", 0) - sign)
                    storage.write("coupons", coupons)
            return o
    raise HTTPException(404, "Không tìm thấy đơn")


# ---------------- Khách hàng (đăng ký: công khai, xem: khach-hang) ----------------

def digits_only(s: str) -> str:
    return re.sub(r"\D", "", s)


def valid_vn_phone(phone: str) -> bool:
    d = digits_only(phone)
    if d.startswith("84") and len(d) == 11:
        d = "0" + d[2:]
    return bool(VN_PHONE_RE.match(d))


@app.post("/api/customers")
def register_customer(body: dict = Body(...)):
    """Đăng ký thành viên = tạo tài khoản thật (có mật khẩu, đăng nhập lại được).

    Khách đã đăng ký trước đây theo kiểu cũ (chỉ tên/SĐT/email, chưa có mật
    khẩu) mà quay lại đăng ký với đúng SĐT hoặc email đó thì được coi là
    "kích hoạt" tài khoản cũ — giữ nguyên mã khách/ngày đăng ký, chỉ gắn thêm
    username + mật khẩu, không tạo bản ghi trùng."""
    name = (body.get("name") or "").strip()
    phone = (body.get("phone") or "").strip()
    email = (body.get("email") or "").strip().lower()
    username = (body.get("username") or "").strip().lower()
    password = body.get("password") or ""

    if not name:
        raise HTTPException(400, "Mẹ cho tụi mình xin tên với nhé")

    if not valid_vn_phone(phone):
        raise HTTPException(400, "Số điện thoại chưa đúng định dạng SĐT Việt Nam (10 số, bắt đầu 03/05/07/08/09), mẹ kiểm tra lại giúp")
    phone_digits = digits_only(phone)

    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Email chưa đúng định dạng, mẹ kiểm tra lại giúp")

    if not USERNAME_RE.fullmatch(username):
        raise HTTPException(400, "Username chỉ gồm chữ thường, số, dấu gạch dưới, 3-20 ký tự")

    if len(password) < 6:
        raise HTTPException(400, "Mật khẩu cần ít nhất 6 ký tự")

    customers = storage.read("customers", [])

    if any((c.get("username") or "") == username for c in customers):
        raise HTTPException(400, f'Username "{username}" đã có người dùng rồi, mẹ đổi tên khác giúp nhé')

    existing_phone = next((c for c in customers if digits_only(c["phone"]) == phone_digits), None)
    existing_email = next((c for c in customers if c["email"].lower() == email), None)
    if existing_phone and existing_email and existing_phone is not existing_email:
        raise HTTPException(400, "Số điện thoại và email đang khớp với 2 khách khác nhau, mẹ kiểm tra lại giúp")

    target = existing_phone or existing_email
    if target and target.get("password"):
        raise HTTPException(400, "Số điện thoại/email này đã có tài khoản rồi — mẹ đăng nhập thử nhé")

    hashed = hash_password(password)
    if target:
        target.update({
            "name": name, "phone": phone, "email": email,
            "username": username, "password": hashed,
            "baby": (body.get("baby") or "").strip() or target.get("baby", ""),
        })
        storage.write("customers", customers)
        customer = target
    else:
        customer = {
            "id": f"KH{len(customers) + 1:04d}",
            "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "name": name, "phone": phone, "email": email,
            "username": username, "password": hashed,
            "baby": (body.get("baby") or "").strip(),
            "note": "",
        }
        customers.append(customer)
        storage.write("customers", customers)

    return {
        "ok": True, "id": customer["id"], "name": customer["name"],
        "token": create_customer_session(customer["id"]),
        "customer": public_customer(customer),
    }


@app.post("/api/customers/login")
def customer_login(body: dict = Body(...), request: Request = None):
    ip = client_ip(request) if request else "?"
    chan_do_mat_khau(ip)

    identifier = (body.get("identifier") or "").strip().lower()
    id_digits = digits_only(identifier)
    password = body.get("password") or ""

    customers = storage.read("customers", [])
    cust = next((c for c in customers if (
        (c.get("username") or "") == identifier
        or c["email"].lower() == identifier
        or (id_digits and digits_only(c["phone"]) == id_digits)
    )), None)

    if not cust or not cust.get("password") or not verify_password(password, cust["password"]):
        _login_tries.setdefault(ip, []).append(time.time())
        raise HTTPException(401, "Sai thông tin đăng nhập hoặc mật khẩu")

    _login_tries.pop(ip, None)
    return {"token": create_customer_session(cust["id"]), "customer": public_customer(cust)}


@app.post("/api/customers/logout")
def customer_logout(x_customer_token: str | None = Header(None)):
    if x_customer_token:
        drop_customer_session(x_customer_token)
    return {"ok": True}


@app.get("/api/customers/me")
def customer_me(x_customer_token: str | None = Header(None)):
    return public_customer(current_customer(x_customer_token))


@app.post("/api/customers/change-password")
def customer_change_password(body: dict = Body(...), x_customer_token: str | None = Header(None)):
    cust = current_customer(x_customer_token)
    if not verify_password(body.get("current") or "", cust.get("password") or ""):
        raise HTTPException(400, "Mật khẩu hiện tại chưa đúng")
    new = body.get("new") or ""
    if len(new) < 6:
        raise HTTPException(400, "Mật khẩu mới cần ít nhất 6 ký tự")

    customers = storage.read("customers", [])
    for c in customers:
        if c["id"] == cust["id"]:
            c["password"] = hash_password(new)
    storage.write("customers", customers)

    # Đá mọi phiên khác của chính khách này ra, giữ lại phiên đang đổi mật khẩu
    sessions = load_customer_sessions()
    con_lai = {
        t: s for t, s in sessions.items()
        if s["customerId"] != cust["id"] or t == x_customer_token
    }
    if len(con_lai) != len(sessions):
        storage.write("customer_sessions", con_lai)
    return {"ok": True}


@app.post("/api/customers/forgot-password")
def forgot_password(body: dict = Body(...), request: Request = None):
    """Luôn trả {"ok": True} dù email có trong hệ thống hay không — tránh lộ
    email nào đã đăng ký tài khoản. Có khoá Resend mới gửi được email thật."""
    ip = client_ip(request) if request else "?"
    chan_do_mat_khau(ip)

    email = (body.get("email") or "").strip().lower()
    cust = next(
        (c for c in storage.read("customers", []) if c["email"].lower() == email and c.get("password")),
        None,
    )
    if cust:
        token = create_reset_token(cust["id"])
        base = str(request.base_url).rstrip("/") if request else ""
        link = f"{base}/dat-lai-mat-khau.html?token={token}"
        send_email(
            cust["email"],
            "Đặt lại mật khẩu — WIHA BABY",
            f"""
            <p>Chào {html.escape(cust['name'])},</p>
            <p>Bạn (hoặc ai đó) vừa yêu cầu đặt lại mật khẩu cho tài khoản WIHA BABY.
            Bấm vào link bên dưới để đặt mật khẩu mới — link có hiệu lực trong {RESET_TOKEN_HOURS} giờ:</p>
            <p><a href="{link}">{link}</a></p>
            <p>Nếu không phải bạn yêu cầu, cứ bỏ qua email này, mật khẩu hiện tại vẫn giữ nguyên.</p>
            """,
        )
    return {"ok": True}


@app.post("/api/customers/reset-password")
def reset_password(body: dict = Body(...)):
    token = str(body.get("token") or "").strip()
    new_password = body.get("password") or ""
    if len(new_password) < 6:
        raise HTTPException(400, "Mật khẩu cần ít nhất 6 ký tự")

    entry = load_reset_tokens().get(token)
    if not entry:
        raise HTTPException(400, "Link đặt lại mật khẩu đã hết hạn hoặc không hợp lệ, mẹ yêu cầu gửi lại nhé")

    customers = storage.read("customers", [])
    cust = next((c for c in customers if c["id"] == entry["customerId"]), None)
    if not cust:
        raise HTTPException(404, "Không tìm thấy tài khoản")

    cust["password"] = hash_password(new_password)
    storage.write("customers", customers)

    tokens = load_reset_tokens()
    tokens.pop(token, None)
    storage.write("password_resets", tokens)

    # Lỡ mật khẩu cũ bị lộ mới cần đổi thì nên đăng xuất hết các phiên cũ luôn
    sessions = load_customer_sessions()
    con_lai = {t: s for t, s in sessions.items() if s["customerId"] != cust["id"]}
    if len(con_lai) != len(sessions):
        storage.write("customer_sessions", con_lai)

    return {"token": create_customer_session(cust["id"]), "customer": public_customer(cust)}


@app.get("/api/customers")
def list_customers(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khach-hang")
    # Không trả chuỗi mật khẩu (dù đã băm) ra ngoài — quản trị chỉ cần biết
    # có/chưa kích hoạt, không cần thấy dữ liệu băm
    out = []
    for c in reversed(storage.read("customers", [])):
        c = {**c, "hasPassword": bool(c.get("password"))}
        c.pop("password", None)
        out.append(c)
    return out


@app.patch("/api/customers/{cid}")
def update_customer(cid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "khach-hang")
    customers = storage.read("customers", [])
    for c in customers:
        if c["id"] == cid:
            # Chỉ đụng tới ô nào thật sự có trong yêu cầu — gửi mỗi
            # unlimitedSpins thôi thì đừng xoá mất ghi chú đang có, và ngược lại
            if "note" in body:
                c["note"] = (body.get("note") or "").strip()[:500]
            if "unlimitedSpins" in body:
                c["unlimitedSpins"] = bool(body.get("unlimitedSpins"))
            storage.write("customers", customers)
            # Không trả chuỗi mật khẩu ra ngoài, kể cả cho quản trị viên đã có
            # quyền — giống cách GET /api/customers đang làm
            out = {**c, "hasPassword": bool(c.get("password"))}
            out.pop("password", None)
            return out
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
    """Chỉ nhận link nội bộ (trang.html, #muc) hoặc https — chặn javascript:.
    Mẹ hay dán link kiểu "tiktok.com/@wihahome" hoặc "www.facebook.com/..."
    quên mất "https://" ở đầu — trước đây bị coi là link lỗi và âm thầm biến
    thành "#" (mẹ tưởng đã lưu nhưng link vẫn không bấm được), giờ tự thêm
    "https://" vào giúp nếu thấy giống 1 tên miền."""
    u = (raw or "").strip()
    if not u:
        return ""
    if re.match(r"^(javascript|data|vbscript):", u, re.I):
        raise HTTPException(400, "Đường dẫn không hợp lệ")
    if u.startswith(("http://", "https://", "/", "#")) or re.match(r"^[\w.-]+\.html", u):
        return u[:300]
    if re.match(r"^[\w.-]+\.[a-zA-Z]{2,}(/\S*)?$", u):
        return ("https://" + u)[:300]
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


# ---------------- Nút liên hệ nổi (đọc: công khai, sửa: cai-dat) ----------------

CONTACT_DEFAULT = {"on": True, "phone": "", "messenger": "", "zalo": ""}


def contact_config() -> dict:
    return {**CONTACT_DEFAULT, **(storage.read("contact", {}) or {})}


@app.get("/api/contact")
def get_contact():
    """Công khai — mấy thông tin này vốn để khách bấm gọi, không phải bí mật."""
    return contact_config()


@app.put("/api/contact")
def update_contact(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")

    # Số gọi: giữ dấu + và chữ số, bỏ khoảng trắng/gạch cho tel: chạy đúng
    phone = re.sub(r"[^\d+]", "", str(body.get("phone") or ""))[:20]

    def link_hoac_ten(raw: str, mau: str) -> str:
        """Khai được cả link đầy đủ lẫn mỗi tên trang / số điện thoại."""
        v = str(raw or "").strip()
        if not v:
            return ""
        if v.startswith(("http://", "https://")):
            return clean_link(v)
        # Chỉ còn là tên trang hoặc số — ghép vào mẫu sẵn
        v = re.sub(r"[^\w.\-]", "", v)[:60]
        return mau.format(v) if v else ""

    cfg = {
        "on": bool(body.get("on", True)),
        "phone": phone,
        "messenger": link_hoac_ten(body.get("messenger"), "https://m.me/{}"),
        "zalo": link_hoac_ten(body.get("zalo"), "https://zalo.me/{}"),
    }
    storage.write("contact", cfg)
    return cfg


# ---------------- Chân trang (đọc: công khai, sửa: cai-dat) ----------------

MAX_FOOTER_COLS = 3
MAX_FOOTER_LINKS = 8

FOOTER_DEFAULT = {
    "about": (
        "Túi bỉm sữa & đồ yêu cho bé — chọn lọc kỹ, chất liệu an toàn, "
        "đồng hành cùng mẹ từ ngày đầu tiên."
    ),
    "cols": [
        {
            "title": "Mua sắm",
            "links": [
                {"text": "Tất cả sản phẩm", "url": "san-pham.html"},
                {"text": "Cẩm nang mẹ", "url": "cam-nang.html"},
                {"text": "Đăng ký ưu đãi", "url": "dang-ky.html"},
            ],
        },
        {
            "title": "Hỗ trợ",
            "links": [
                {"text": "Chính sách đổi trả 30 ngày", "url": "chinh-sach-doi-tra.html"},
                {"text": "Hướng dẫn đặt hàng", "url": "huong-dan-dat-hang.html"},
                {"text": "Vận chuyển & thanh toán", "url": "van-chuyen-thanh-toan.html"},
                {"text": "Câu hỏi thường gặp", "url": "cau-hoi-thuong-gap.html"},
                {"text": "Chính sách bảo mật", "url": "chinh-sach-bao-mat.html"},
                {"text": "Điều khoản sử dụng", "url": "dieu-khoan-su-dung.html"},
                {"text": "Miễn trừ trách nhiệm", "url": "mien-tru-trach-nhiem.html"},
            ],
        },
        {
            "title": "Kết nối với tụi mình",
            "links": [
                {"text": "📘 Facebook", "url": "#"},
                {"text": "🎵 TikTok", "url": "#"},
                {"text": "💬 Zalo", "url": "#"},
            ],
        },
    ],
    "bottom": "© 2026 WIHA BABY — Túi bỉm sữa & đồ cho bé. Made with 🤎 cho các mẹ Việt.",
}


def footer_config() -> dict:
    return {**FOOTER_DEFAULT, **(storage.read("footer", {}) or {})}


@app.get("/api/footer")
def get_footer():
    return footer_config()


@app.put("/api/footer")
def update_footer(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")

    cols = []
    for c in (body.get("cols") or [])[:MAX_FOOTER_COLS]:
        title = str(c.get("title") or "").strip()[:60]
        links = []
        for l in (c.get("links") or [])[:MAX_FOOTER_LINKS]:
            text = str(l.get("text") or "").strip()[:60]
            if not text:
                continue  # Dòng thiếu chữ hiện ra chỉ là gạch trống, bỏ đi
            # Gõ sai đường dẫn thì để thành "#" chứ đừng chặn cả lần lưu — một
            # dòng lỗi mà mất hết công gõ 3 cột thì quá phí, và báo lỗi cũng
            # không chỉ được là sai ở dòng nào
            try:
                url = clean_link(l.get("url")) or "#"
            except HTTPException:
                url = "#"
            links.append({"text": text, "url": url})
        if title or links:
            cols.append({"title": title, "links": links})

    cfg = {
        "about": str(body.get("about") or "").strip()[:400],
        # Xoá sạch hết thì trả về mặc định, khỏi để chân trang trống hoác
        "cols": cols or FOOTER_DEFAULT["cols"],
        "bottom": str(body.get("bottom") or "").strip()[:300] or FOOTER_DEFAULT["bottom"],
    }
    storage.write("footer", cfg)
    return cfg


# ---------------- Logo thương hiệu (đọc: công khai, sửa: cai-dat) ----------------

@app.get("/api/branding")
def get_branding():
    """Công khai — logo hiện thẳng trên trang nên không phải bí mật."""
    return {"logo": (storage.read("branding", {}) or {}).get("logo", "")}


@app.put("/api/branding")
def update_branding(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    logo = str(body.get("logo") or "").strip()
    if logo and not (logo.startswith("/api/images/") or logo.startswith("https://")):
        raise HTTPException(400, "Logo không hợp lệ")
    storage.write("branding", {"logo": logo})
    return {"logo": logo}


# ---------------- Các phần trên trang chủ (đọc: công khai, sửa: cai-dat) ----------------

# Mặc định = đúng nội dung đang có sẵn trong index.html, để lần đầu mở tab quản
# trị là thấy y hệt web đang chạy, sửa tới đâu đổi tới đó.
HOMEPAGE_DEFAULT = {
    "usp": {
        "on": True,
        "items": [
            {"icon": "🚚", "title": "{freeship}", "sub": "Giao nhanh toàn quốc"},
            {"icon": "🔄", "title": "Đổi trả 30 ngày", "sub": "Lỗi là đổi, không hỏi nhiều"},
            {"icon": "🌿", "title": "Chất liệu an toàn", "sub": "Chọn lọc kỹ cho làn da bé"},
            {"icon": "💬", "title": "Tư vấn mẹ bỉm", "sub": "Nhắn là rep, kể cả nửa đêm"},
        ],
    },
    "cats": {
        "on": True,
        "title": "Mẹ cần gì cho bé hôm nay?",
        "sub": "Chọn theo nhu cầu — tụi mình xếp sẵn từng góc như xếp kệ trong phòng bé.",
    },
    "featured": {
        "on": True,
        "title": "Túi bỉm sữa bán chạy 🎒",
        "sub": "4 màu pastel đúng tông kệ nhà mình — ngăn giữ nhiệt bình sữa, khoang riêng đồ ướt, cổng USB.",
        "ids": [],  # Rỗng = tự lấy các sản phẩm có tick "Hiện ở trang chủ"
        "limit": 4,
    },
    "live": {
        "on": True,
        "badge": "WIHA BABY LIVE!",
        "title": "Xem live — hỏi trực tiếp, chốt deal riêng 🔴",
        "text": (
            "Tối thứ 3 · 5 · 7 lúc 20h trên TikTok, tụi mình mở túi cho xem từng ngăn, "
            "test chống thấm tại chỗ và trả lời mọi câu hỏi của mẹ. Giá trong live luôn tốt hơn giá web."
        ),
        "btnText": "Theo dõi kênh TikTok",
        "btnLink": "https://www.tiktok.com/",
    },
    "combo": {
        "on": True,
        "title": "Combo quà tặng 🎁",
        "sub": "Đi thăm em bé mới sinh mà chưa biết mua gì? Tụi mình gói sẵn — đẹp từ hộp đến từng món bên trong.",
        "cat": "combo",
        "limit": 3,
    },
    "guide": {
        "on": True,
        "title": "Cẩm nang mẹ bỉm 📖",
        "text": (
            "Kinh nghiệm thật từ các mẹ đi trước — không lý thuyết suông. Mỗi bài đều gắn "
            "checklist tải về được, tick từng món cho khỏi sót."
        ),
        "btnText": "Đọc cẩm nang →",
        "btnLink": "cam-nang.html",
        "cardTitle": "🧺 Checklist đi sinh — trong túi cần có:",
        "items": [
            "Giấy tờ: sổ khám thai, CCCD, BHYT (ngăn khoá kéo trên cùng)",
            "Đồ bé: 5 bộ sơ sinh, mũ, bao tay chân, khăn quấn",
            "Bỉm sơ sinh 1 bịch + khăn sữa 10 cái",
            "Bình sữa + hộp sữa công thức nhỏ (phòng khi sữa chưa về)",
            "Đồ mẹ: 2 bộ sau sinh, bỉm mẹ, tất chân",
            "Sạc dự phòng + ít đồ ăn vặt cho bố 😄",
        ],
    },
    "join": {
        "on": True,
        "icon": "🎁",
        "title": "Thành viên WIHA BABY — giảm 10% đơn đầu tiên",
        "text": (
            "Đăng ký một lần để nhận ưu đãi riêng, biết trước hàng mới và có quà "
            "sinh nhật cho bé. Miễn phí, chỉ mất 30 giây."
        ),
        "btnText": "Đăng ký thành viên →",
        "btnLink": "dang-ky.html",
    },
    "reviews": {
        "on": True,
        "title": "Các mẹ nói gì? 💬",
        "sub": "Những dòng tụi mình quý nhất từ các mẹ đã mua hàng.",
    },
}

MAX_USP_ITEMS = 4
MAX_GUIDE_ITEMS = 10


def homepage_config() -> dict:
    """Ghép cấu hình đã lưu lên trên mặc định, theo từng phần một, để khi thêm
    phần mới vào code thì shop không phải khai lại từ đầu."""
    saved = storage.read("homepage", {}) or {}
    return {key: {**base, **(saved.get(key) or {})} for key, base in HOMEPAGE_DEFAULT.items()}


@app.get("/api/homepage")
def get_homepage():
    return homepage_config()


@app.put("/api/homepage")
def update_homepage(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")

    def txt(section: str, key: str, limit: int) -> str:
        raw = (body.get(section) or {}).get(key)
        if raw is None:
            raw = HOMEPAGE_DEFAULT[section][key]
        return str(raw).strip()[:limit]

    def on(section: str) -> bool:
        return bool((body.get(section) or {}).get("on", True))

    def link(section: str, key: str) -> str:
        return clean_link((body.get(section) or {}).get(key, HOMEPAGE_DEFAULT[section][key]))

    def limit_num(section: str, lo: int, hi: int) -> int:
        try:
            n = int((body.get(section) or {}).get("limit") or HOMEPAGE_DEFAULT[section]["limit"])
        except (TypeError, ValueError):
            n = HOMEPAGE_DEFAULT[section]["limit"]
        return max(lo, min(hi, n))

    usp_items = []
    for it in ((body.get("usp") or {}).get("items") or [])[:MAX_USP_ITEMS]:
        title = str(it.get("title") or "").strip()[:60]
        if not title:
            continue  # Ô trống thì bỏ luôn, khỏi hiện ô rỗng trên web
        usp_items.append({
            "icon": str(it.get("icon") or "").strip()[:8],
            "title": title,
            "sub": str(it.get("sub") or "").strip()[:80],
        })

    # Chỉ nhận id sản phẩm có thật, giữ đúng thứ tự shop xếp
    known = {p["id"] for p in storage.read("products", [])}
    picked, seen = [], set()
    for pid in ((body.get("featured") or {}).get("ids") or [])[:12]:
        pid = str(pid)
        if pid in known and pid not in seen:
            seen.add(pid)
            picked.append(pid)

    cfg = {
        "usp": {"on": on("usp"), "items": usp_items or HOMEPAGE_DEFAULT["usp"]["items"]},
        "cats": {"on": on("cats"), "title": txt("cats", "title", 120), "sub": txt("cats", "sub", 300)},
        "featured": {
            "on": on("featured"),
            "title": txt("featured", "title", 120),
            "sub": txt("featured", "sub", 300),
            "ids": picked,
            "limit": limit_num("featured", 1, 12),
        },
        "live": {
            "on": on("live"),
            "badge": txt("live", "badge", 60),
            "title": txt("live", "title", 160),
            "text": txt("live", "text", 600),
            "btnText": txt("live", "btnText", 60),
            "btnLink": link("live", "btnLink"),
        },
        "combo": {
            "on": on("combo"),
            "title": txt("combo", "title", 120),
            "sub": txt("combo", "sub", 300),
            # Thiếu ô này thì lấy mặc định, giống mọi ô chữ khác — không để rơi
            # về rỗng, vì rỗng nghĩa là không khớp danh mục nào và khối tự ẩn
            "cat": txt("combo", "cat", 60),
            "limit": limit_num("combo", 1, 12),
        },
        "guide": {
            "on": on("guide"),
            "title": txt("guide", "title", 120),
            "text": txt("guide", "text", 600),
            "btnText": txt("guide", "btnText", 60),
            "btnLink": link("guide", "btnLink"),
            "cardTitle": txt("guide", "cardTitle", 160),
            "items": [
                str(x).strip()[:200]
                for x in ((body.get("guide") or {}).get("items") or [])[:MAX_GUIDE_ITEMS]
                if str(x).strip()
            ],
        },
        "join": {
            "on": on("join"),
            "icon": txt("join", "icon", 8),
            "title": txt("join", "title", 160),
            "text": txt("join", "text", 600),
            "btnText": txt("join", "btnText", 60),
            "btnLink": link("join", "btnLink"),
        },
        "reviews": {"on": on("reviews"), "title": txt("reviews", "title", 120), "sub": txt("reviews", "sub", 300)},
    }
    storage.write("homepage", cfg)
    return cfg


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


# ---------------- Gửi email (quên mật khẩu) — qua Gmail SMTP, quyền: cai-dat ----------------

EMAIL_DEFAULT = {
    "gmailAddress": "",
    "gmailAppPassword": "",
    "fromName": "WIHA BABY",
}


def email_settings() -> dict:
    return {**EMAIL_DEFAULT, **(storage.read("email", {}) or {})}


def public_email_settings() -> dict:
    cfg = email_settings()
    return {
        "gmailAddress": cfg["gmailAddress"],
        "hasAppPassword": bool(cfg["gmailAppPassword"]),
        "fromName": cfg["fromName"],
    }


def send_email(to: str, subject: str, html: str) -> bool:
    """Gửi email qua Gmail SMTP (Mật khẩu ứng dụng). Chưa cấu hình hoặc gửi lỗi
    thì lặng lẽ trả False — các chỗ gọi hàm này không nên để cả API sập chỉ vì
    gửi email trục trặc."""
    cfg = email_settings()
    if not cfg["gmailAddress"] or not cfg["gmailAppPassword"]:
        return False
    try:
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = f'{cfg["fromName"]} <{cfg["gmailAddress"]}>'
        msg["To"] = to
        msg.set_content("Mẹ cần trình đọc email hỗ trợ HTML để xem nội dung này.")
        msg.add_alternative(html, subtype="html")
        with smtplib.SMTP("smtp.gmail.com", 587, timeout=15) as server:
            server.starttls()
            server.login(cfg["gmailAddress"], cfg["gmailAppPassword"])
            server.send_message(msg)
        return True
    except Exception:
        return False


@app.get("/api/email/settings")
def get_email_settings(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    return public_email_settings()


@app.put("/api/email/settings")
def update_email_settings(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    cfg = email_settings()

    gmail = (body.get("gmailAddress") or "").strip().lower()
    if gmail:
        if not EMAIL_RE.match(gmail):
            raise HTTPException(400, "Email Gmail chưa đúng định dạng")
        cfg["gmailAddress"] = gmail

    if body.get("clearAppPassword"):
        cfg["gmailAppPassword"] = ""
    else:
        new_pw = (body.get("gmailAppPassword") or "").strip()
        if new_pw:
            # Google hiện Mật khẩu ứng dụng có khoảng trắng cho dễ đọc (dạng "abcd efgh
            # ijkl mnop") nhưng mật khẩu thật không có khoảng trắng — lỡ khách dán
            # nguyên cả khoảng trắng thì đăng nhập SMTP sẽ sai, nên bỏ đi cho chắc
            cfg["gmailAppPassword"] = new_pw.replace(" ", "")[:100]

    from_name = (body.get("fromName") or "").strip()
    if from_name:
        cfg["fromName"] = from_name[:100]

    storage.write("email", cfg)
    return public_email_settings()


# ============================================================================
#  AI viết bài & sinh ảnh — dùng ChatGPT (OpenAI) hoặc Gemini (Google)
#  Khoá API chỉ nằm trên server, KHÔNG bao giờ trả về cho trình duyệt.
# ============================================================================

AI_DEFAULT = {
    "provider": "openai",              # openai | gemini — dùng cho phần viết chữ
    "openaiKey": "",
    "geminiKey": "",
    "openaiTextModel": "gpt-4o-mini",
    "openaiImageModel": "gpt-image-1",
    "geminiTextModel": "gemini-2.5-flash",
    "geminiImageModel": "gemini-2.5-flash-image",
    # Cloudflare Workers AI — chỉ dùng để sinh ảnh. Mỗi ngày được 10.000 neuron
    # miễn phí (reset 00:00 UTC), một ảnh tốn ~43 neuron nên khoảng 200 ảnh/ngày.
    "imageProvider": "openai",         # openai | gemini | cloudflare
    "cloudflareAccountId": "",
    "cloudflareToken": "",
    "cloudflareImageModel": "@cf/black-forest-labs/flux-1-schnell",
    "brandVoice": (
        "Thân thiện, gần gũi như người rành nghề nói chuyện với bạn bè. "
        "Xưng 'tụi mình' - gọi 'mẹ'. Câu ngắn, dễ đọc. Emoji tiết chế."
    ),
}

AI_TIMEOUT_TEXT = 90
AI_TIMEOUT_IMAGE = 90


def ai_settings() -> dict:
    return {**AI_DEFAULT, **(storage.read("ai", {}) or {})}


def public_ai_settings() -> dict:
    """Bản gửi ra ngoài — chỉ cho biết ĐÃ có khoá hay chưa, không gửi khoá."""
    cfg = ai_settings()
    return {
        "provider": cfg["provider"],
        "imageProvider": cfg["imageProvider"],
        "hasOpenaiKey": bool(cfg["openaiKey"]),
        "hasGeminiKey": bool(cfg["geminiKey"]),
        "hasCloudflareKey": bool(cfg["cloudflareToken"] and cfg["cloudflareAccountId"]),
        "openaiTextModel": cfg["openaiTextModel"],
        "openaiImageModel": cfg["openaiImageModel"],
        "geminiTextModel": cfg["geminiTextModel"],
        "geminiImageModel": cfg["geminiImageModel"],
        "cloudflareAccountId": cfg["cloudflareAccountId"],
        "cloudflareImageModel": cfg["cloudflareImageModel"],
        "brandVoice": cfg["brandVoice"],
    }


def ai_error_message(detail: str) -> str:
    """Lấy đúng câu mô tả lỗi trong phản hồi của nhà cung cấp.

    Phải đọc trọn khối JSON rồi mới cắt ngắn — cắt trước thì JSON gãy, parse
    hỏng và cuối cùng đổ nguyên khối {"error": {...}} ra cho người dùng đọc.
    """
    try:
        data = json.loads(detail)
        # OpenAI/Gemini dùng {"error": {...}}, Cloudflare dùng {"errors": [{...}]}
        msg = (data.get("error") or {}).get("message")
        if not msg:
            msg = (data.get("errors") or [{}])[0].get("message")
    except (json.JSONDecodeError, AttributeError, TypeError, IndexError):
        msg = None
    return str(msg or detail).strip()[:220]


def http_post_json(url: str, payload: dict, headers: dict, timeout: int) -> dict:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url, data=body, method="POST",
        headers={"Content-Type": "application/json", **headers},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:4000]
        low = detail.lower()
        msg = ai_error_message(detail)

        # Gemini trả 400 khi khoá sai, OpenAI trả 401 — gộp về một thông báo dễ hiểu.
        # Luôn kèm câu nguyên văn của nhà cung cấp, vì nếu giấu đi thì gặp lỗi
        # kiểu "model này khoá của bạn không dùng được" là chịu, không biết vì sao.
        if e.code in (401, 403) or "api key not valid" in low or "api_key_invalid" in low:
            raise HTTPException(400, f"Khoá API bị từ chối — {msg}")
        if e.code == 429 or "quota" in low or "insufficient_quota" in low:
            # Gói ChatGPT Plus/Pro (chat.openai.com) KHÔNG cấp credit cho API —
            # hai thứ tính tiền tách biệt. Rất nhiều người tưởng trả tiền Plus
            # là dùng API được luôn, nên nói rõ ra.
            if "openai" in low or "no credits" in low:
                raise HTTPException(
                    400,
                    "Tài khoản API của OpenAI hết credit — gói ChatGPT Plus/Pro bạn "
                    "đang trả không dùng cho API, hai thứ tính tiền riêng. Vào "
                    "platform.openai.com → Settings → Billing để nạp credit.",
                )
            raise HTTPException(400, f"Hết hạn mức hoặc hết credit — {msg}")
        if e.code == 404 or "not found" in low or "is not found" in low:
            raise HTTPException(400, f"Không tìm thấy model — {msg} (bấm “Xem model dùng được” để lấy đúng tên)")

        raise HTTPException(400, f"AI báo lỗi ({e.code}): {msg}")
    except urllib.error.URLError as e:
        raise HTTPException(400, f"Không kết nối được tới AI: {e.reason}")
    except TimeoutError:
        raise HTTPException(400, "AI phản hồi quá lâu, thử lại nhé")


def http_get_json(url: str, headers: dict, timeout: int) -> dict:
    req = urllib.request.Request(url, method="GET", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:4000]
        raise HTTPException(400, f"Không lấy được danh sách model ({e.code}): {ai_error_message(detail)}")
    except urllib.error.URLError as e:
        raise HTTPException(400, f"Không kết nối được tới AI: {e.reason}")
    except TimeoutError:
        raise HTTPException(400, "AI phản hồi quá lâu, thử lại nhé")


def require_ai_key(cfg: dict, provider: str) -> str:
    key = cfg["openaiKey"] if provider == "openai" else cfg["geminiKey"]
    if not key:
        ten = "ChatGPT (OpenAI)" if provider == "openai" else "Gemini (Google)"
        raise HTTPException(400, f"Chưa khai khoá API cho {ten} — vào tab 🤖 AI để điền")
    return key


def pick_provider(raw, cfg: dict) -> str:
    p = (raw or "").strip().lower() or cfg["provider"]
    if p not in ("openai", "gemini"):
        raise HTTPException(400, "Chỉ chọn được openai hoặc gemini")
    return p


def pick_image_provider(raw, cfg: dict) -> str:
    """Bên sinh ảnh chọn riêng với bên viết chữ — hay gặp cảnh viết chữ dùng
    Gemini miễn phí, còn ảnh thì đẩy sang Cloudflare cũng miễn phí."""
    p = (raw or "").strip().lower() or cfg["imageProvider"] or cfg["provider"]
    if p not in ("openai", "gemini", "cloudflare"):
        raise HTTPException(400, "Chỉ chọn được openai, gemini hoặc cloudflare")
    return p


# ---------------- Gọi AI: sinh chữ ----------------

def ai_text(provider: str, cfg: dict, system: str, user: str) -> str:
    key = require_ai_key(cfg, provider)

    if provider == "openai":
        data = http_post_json(
            "https://api.openai.com/v1/chat/completions",
            {
                "model": cfg["openaiTextModel"],
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
                "response_format": {"type": "json_object"},
            },
            {"Authorization": f"Bearer {key}"},
            AI_TIMEOUT_TEXT,
        )
        try:
            return data["choices"][0]["message"]["content"]
        except (KeyError, IndexError):
            raise HTTPException(400, "OpenAI trả về dữ liệu không đọc được")

    model = cfg["geminiTextModel"]
    data = http_post_json(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": {"responseMimeType": "application/json"},
        },
        {"x-goog-api-key": key},
        AI_TIMEOUT_TEXT,
    )
    try:
        parts = data["candidates"][0]["content"]["parts"]
        return "".join(p.get("text", "") for p in parts)
    except (KeyError, IndexError):
        raise HTTPException(400, "Gemini trả về dữ liệu không đọc được")


# ---------------- Gọi AI: sinh ảnh ----------------

def cloudflare_image(cfg: dict, prompt: str) -> tuple[str, str]:
    """Sinh ảnh bằng Cloudflare Workers AI (FLUX.1 schnell).

    Mỗi ngày 10.000 neuron miễn phí, một ảnh 512×512 tốn ~43 neuron nên khoảng
    200 ảnh/ngày, hết thì ngưng chứ không tính tiền. Ảnh ra vuông 512×512.
    """
    account = (cfg["cloudflareAccountId"] or "").strip()
    token = (cfg["cloudflareToken"] or "").strip()
    if not account or not token:
        raise HTTPException(400, "Chưa khai Account ID và API Token của Cloudflare — vào tab 🤖 AI để điền")
    if not re.fullmatch(r"[A-Za-z0-9]{8,64}", account):
        raise HTTPException(400, "Account ID của Cloudflare không hợp lệ (chỉ gồm chữ và số)")

    model = (cfg["cloudflareImageModel"] or AI_DEFAULT["cloudflareImageModel"]).strip()
    try:
        data = http_post_json(
            f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{model}",
            # steps 4 là mặc định của schnell — nhanh và tốn ít neuron nhất
            {"prompt": prompt[:2048], "steps": 4, "seed": secrets.randbelow(2**31)},
            {"Authorization": f"Bearer {token}"},
            AI_TIMEOUT_IMAGE,
        )
    except HTTPException as e:
        # Thông báo chung nói về "model" và mách nút "Xem model dùng được" —
        # nút đó chỉ có ở ChatGPT/Gemini, với Cloudflare thì lạc đề. Nói lại
        # cho đúng thứ shop cần kiểm tra.
        low = str(e.detail).lower()
        if "could not route" in low or "object identifier" in low:
            raise HTTPException(
                400,
                "Cloudflare không nhận — kiểm tra lại Account ID và tên model trong tab 🤖 AI. "
                "Account ID lấy ở trang tổng quan Cloudflare, cột bên phải.",
            )
        if "authentication" in low or "khoá api bị từ chối" in low:
            raise HTTPException(
                400,
                "Cloudflare từ chối token — token phải có quyền Workers AI. "
                "Tạo lại ở dash.cloudflare.com → My Profile → API Tokens.",
            )
        if "hạn mức" in low or "quota" in low or "capacity" in low:
            raise HTTPException(
                400,
                "Hết 10.000 neuron miễn phí hôm nay rồi — hạn mức làm mới lúc 7h sáng, "
                "hoặc tạm chuyển sang bên sinh ảnh khác.",
            )
        raise

    # Cloudflare vẫn trả HTTP 200 khi lỗi, phải xem cờ success trong thân phản hồi
    if not data.get("success", True):
        loi = "; ".join(str(e.get("message", e)) for e in (data.get("errors") or []))
        raise HTTPException(400, f"Cloudflare báo lỗi: {loi[:220] or 'không rõ lý do'}")

    b64 = (data.get("result") or {}).get("image")
    if not b64:
        raise HTTPException(400, "Cloudflare không trả về ảnh")

    # Đoán định dạng từ vài byte đầu, vì phản hồi không nói mime
    mime = "image/png" if b64.startswith("iVBORw0KGgo") else "image/jpeg"
    return mime, b64


def ai_image(provider: str, cfg: dict, prompt: str, landscape: bool) -> tuple[str, str]:
    """Trả về (mime, base64)."""
    if provider == "cloudflare":
        return cloudflare_image(cfg, prompt)

    key = require_ai_key(cfg, provider)

    if provider == "openai":
        model = cfg["openaiImageModel"]
        payload = {"model": model, "prompt": prompt, "n": 1}
        if model.startswith("dall-e"):
            payload["size"] = "1792x1024" if landscape else "1024x1024"
            payload["response_format"] = "b64_json"
        else:
            payload["size"] = "1536x1024" if landscape else "1024x1024"

        data = http_post_json(
            "https://api.openai.com/v1/images/generations",
            payload, {"Authorization": f"Bearer {key}"}, AI_TIMEOUT_IMAGE,
        )
        try:
            return "image/png", data["data"][0]["b64_json"]
        except (KeyError, IndexError):
            raise HTTPException(400, "OpenAI không trả về ảnh")

    model = cfg["geminiImageModel"]
    try:
        data = http_post_json(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            {"contents": [{"role": "user", "parts": [{"text": prompt}]}]},
            {"x-goog-api-key": key},
            AI_TIMEOUT_IMAGE,
        )
    except HTTPException as e:
        # Gemini KHÔNG có gói miễn phí cho sinh ảnh (viết chữ thì có). Nên rất
        # hay gặp cảnh: viết bài chạy ngon, tới sinh ảnh là báo hết hạn mức —
        # nói rõ ra, kẻo cứ tưởng tài khoản bị lỗi.
        if "hạn mức" in str(e.detail) or "quota" in str(e.detail).lower():
            raise HTTPException(
                400,
                "Sinh ảnh bằng Gemini cần bật thanh toán — gói miễn phí của Google "
                "chỉ cho viết chữ, không cho sinh ảnh. Vào Google AI Studio → API Keys "
                "→ bấm “Set up billing” cho khoá này, hoặc chuyển sang dùng ChatGPT để sinh ảnh.",
            )
        raise
    try:
        for part in data["candidates"][0]["content"]["parts"]:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                return inline.get("mimeType") or inline.get("mime_type") or "image/png", inline["data"]
    except (KeyError, IndexError):
        pass
    raise HTTPException(400, "Gemini không trả về ảnh — model này có sinh ảnh được không?")


def save_ai_image(mime: str, b64: str) -> dict:
    if mime not in ("image/png", "image/jpeg", "image/webp"):
        mime = "image/png"
    try:
        size = len(base64.b64decode(b64, validate=True))
    except Exception:
        raise HTTPException(400, "Ảnh AI trả về bị lỗi")
    if size > 8_000_000:
        raise HTTPException(400, "Ảnh AI quá nặng, thử lại với kích thước nhỏ hơn")
    iid = secrets.token_hex(8)
    storage.write(f"img_{iid}", {"mime": mime, "b64": b64})
    return {"url": f"/api/images/{iid}", "size": size}


# ---------------- API cấu hình AI (quyền: cai-dat) ----------------

@app.get("/api/ai/settings")
def get_ai_settings(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    return public_ai_settings()


@app.put("/api/ai/settings")
def update_ai_settings(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    cfg = ai_settings()

    provider = (body.get("provider") or cfg["provider"]).strip().lower()
    if provider not in ("openai", "gemini"):
        raise HTTPException(400, "Chỉ chọn được ChatGPT hoặc Gemini")
    cfg["provider"] = provider

    image_provider = (body.get("imageProvider") or cfg["imageProvider"]).strip().lower()
    if image_provider not in ("openai", "gemini", "cloudflare"):
        raise HTTPException(400, "Bên sinh ảnh chỉ chọn được ChatGPT, Gemini hoặc Cloudflare")
    cfg["imageProvider"] = image_provider

    # Khoá để trống = giữ khoá cũ (khỏi phải dán lại mỗi lần sửa cài đặt)
    for field, clear_flag in (
        ("openaiKey", "clearOpenai"),
        ("geminiKey", "clearGemini"),
        ("cloudflareToken", "clearCloudflare"),
    ):
        if body.get(clear_flag):
            cfg[field] = ""
        else:
            new = (body.get(field) or "").strip()
            if new:
                cfg[field] = new[:300]

    if body.get("clearCloudflare"):
        cfg["cloudflareAccountId"] = ""
    else:
        acc = (body.get("cloudflareAccountId") or "").strip()
        if acc:
            if not re.fullmatch(r"[A-Za-z0-9]{8,64}", acc):
                raise HTTPException(400, "Account ID của Cloudflare chỉ gồm chữ và số")
            cfg["cloudflareAccountId"] = acc

    for field in ("openaiTextModel", "openaiImageModel", "geminiTextModel", "geminiImageModel"):
        v = (body.get(field) or "").strip()
        if v:
            if not re.fullmatch(r"[A-Za-z0-9._\-]{1,80}", v):
                raise HTTPException(400, f"Tên model '{v}' không hợp lệ")
            cfg[field] = v

    # Tên model Cloudflare có dấu @ và / nên phải cho riêng, VD @cf/.../flux-1-schnell
    cf_model = (body.get("cloudflareImageModel") or "").strip()
    if cf_model:
        if not re.fullmatch(r"@[A-Za-z0-9._/\-]{3,90}", cf_model):
            raise HTTPException(400, f"Tên model Cloudflare '{cf_model}' không hợp lệ")
        cfg["cloudflareImageModel"] = cf_model

    if body.get("brandVoice") is not None:
        cfg["brandVoice"] = (body.get("brandVoice") or "").strip()[:1000]

    storage.write("ai", cfg)
    return public_ai_settings()


@app.post("/api/ai/test")
def test_ai(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    cfg = ai_settings()
    provider = pick_provider(body.get("provider"), cfg)
    out = ai_text(
        provider, cfg,
        'Bạn trả lời bằng JSON. Chỉ trả về đúng {"ok": true}.',
        "Kiểm tra kết nối.",
    )
    return {
        "ok": True,
        "provider": provider,
        "model": cfg["openaiTextModel"] if provider == "openai" else cfg["geminiTextModel"],
        "raw": out[:200],
    }


@app.get("/api/ai/models")
def list_ai_models(provider: str = "", x_auth_token: str | None = Header(None)):
    """Danh sách model mà đúng khoá API của shop dùng được.

    Tên model bên nhà cung cấp đổi liên tục, và mỗi khoá lại mở khác nhau tuỳ
    gói. Hỏi thẳng nhà cung cấp là cách duy nhất biết chắc, khỏi phải đoán.
    """
    require_perm(x_auth_token, "cai-dat")
    cfg = ai_settings()
    provider = pick_provider(provider, cfg)
    key = require_ai_key(cfg, provider)

    if provider == "openai":
        data = http_get_json(
            "https://api.openai.com/v1/models",
            {"Authorization": f"Bearer {key}"},
            AI_TIMEOUT_TEXT,
        )
        names = sorted(m.get("id", "") for m in data.get("data", []))
        text = [n for n in names if n.startswith(("gpt-", "o1", "o3", "o4", "chatgpt"))]
        image = [n for n in names if "image" in n or n.startswith("dall-e")]
    else:
        data = http_get_json(
            "https://generativelanguage.googleapis.com/v1beta/models",
            {"x-goog-api-key": key},
            AI_TIMEOUT_TEXT,
        )
        # Bỏ tiền tố "models/" cho khớp cách điền trong form
        usable = [
            (m.get("name", "").removeprefix("models/"), m.get("supportedGenerationMethods") or [])
            for m in data.get("models", [])
        ]
        sinh = sorted(n for n, methods in usable if "generateContent" in methods and n)
        text = [n for n in sinh if "image" not in n]
        image = [n for n in sinh if "image" in n]

    return {"provider": provider, "text": text, "image": image}


def clean_hashtags(raw) -> list:
    """Chuẩn hoá danh sách hashtag AI trả về: bỏ dấu tiếng Việt (không cắt xén
    chữ), bỏ dấu #, giới hạn độ dài, loại trùng."""
    if isinstance(raw, str):
        raw = re.split(r"[,\s]+", raw)
    out, seen = [], set()
    for tag in raw or []:
        # Dùng lại cách bỏ dấu của slugify() để "túi" -> "tui" thay vì mất chữ i
        t = slugify(str(tag).lstrip("#")).replace("-", "")[:30]
        if t and t not in ("muc",) and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
        if len(out) >= 10:
            break
    return out


# ---------------- API sinh nội dung (quyền: blog) ----------------

@app.post("/api/ai/write")
def ai_write(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "blog")
    cfg = ai_settings()
    provider = pick_provider(body.get("provider"), cfg)

    topic = (body.get("topic") or "").strip()
    if len(topic) < 5:
        raise HTTPException(400, "Cho tụi mình biết chủ đề bài viết (ít nhất 5 ký tự)")
    if len(topic) > 500:
        raise HTTPException(400, "Chủ đề dài quá, rút gọn giúp nhé")

    try:
        paragraphs = max(3, min(12, int(body.get("paragraphs") or 6)))
    except (TypeError, ValueError):
        paragraphs = 6

    system = (
        "Bạn là người viết nội dung cho WIHA BABY — shop bán túi bỉm sữa và đồ cho bé "
        "tại Việt Nam. Viết TIẾNG VIỆT tự nhiên, đúng chính tả, không dùng markdown, "
        "không dùng dấu ** hay ##.\n\n"
        f"Giọng văn thương hiệu: {cfg['brandVoice']}\n\n"
        "Nguyên tắc bắt buộc:\n"
        "- KHÔNG bịa số liệu, nghiên cứu, hay cam kết y tế.\n"
        "- KHÔNG khuyên điều trị bệnh; việc sức khoẻ thì nhắc mẹ hỏi bác sĩ.\n"
        "- Viết thực tế, hữu ích, tránh sáo rỗng.\n\n"
        "Sau khi viết xong, tự nghĩ thêm 6-10 hashtag tiếng Việt không dấu liên quan "
        "trực tiếp tới bài (chủ đề, sản phẩm nhắc tới, đối tượng đọc) — không dùng "
        "hashtag chung chung.\n\n"
        'Trả về ĐÚNG JSON dạng: {"title": "tiêu đề", "content": "nội dung", '
        '"hashtags": ["tuibimsua", "mevabe", ...]}\n'
        "Trong content, các đoạn cách nhau bằng hai dấu xuống dòng. "
        "Mỗi hashtag trong mảng KHÔNG có dấu # ở đầu, không dấu tiếng Việt, không khoảng trắng."
    )
    user = f"Viết bài blog khoảng {paragraphs} đoạn về chủ đề: {topic}"

    raw = ai_text(provider, cfg, system, user)

    title, content, hashtags = "", "", []
    try:
        # Có model bọc JSON trong ```json … ``` nên cắt phần rào ra
        cleaned = re.sub(r"^\s*```(?:json)?|```\s*$", "", raw.strip())
        parsed = json.loads(cleaned)
        title = (parsed.get("title") or "").strip()
        content = (parsed.get("content") or "").strip()
        hashtags = parsed.get("hashtags") or []
    except (json.JSONDecodeError, AttributeError):
        pass

    if not content:
        # Không đọc được JSON thì dùng nguyên văn, lấy dòng đầu làm tiêu đề
        lines = [l.strip() for l in raw.strip().split("\n") if l.strip()]
        if not lines:
            raise HTTPException(400, "AI không trả về nội dung, thử lại nhé")
        title = title or lines[0][:120]
        content = "\n\n".join(lines[1:]) or raw.strip()

    clean_tags = clean_hashtags(hashtags)

    return {
        "ok": True,
        "provider": provider,
        "title": title[:200],
        "content": content,
        "hashtags": clean_tags,
    }


@app.post("/api/ai/ideas")
def ai_ideas(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    """Gợi ý danh sách chủ đề bài viết để chủ shop chọn."""
    require_perm(x_auth_token, "blog")
    cfg = ai_settings()
    provider = pick_provider(body.get("provider"), cfg)

    try:
        count = max(3, min(10, int(body.get("count") or 6)))
    except (TypeError, ValueError):
        count = 6

    theme = (body.get("theme") or "").strip()[:300]

    # Cho AI biết shop đang bán gì để gợi ý sát thực tế
    products = storage.read("products", [])
    ten_sp = ", ".join(p["name"] for p in products[:15]) or "túi bỉm sữa, đồ sơ sinh"

    # Tránh gợi ý lại chủ đề đã viết
    da_viet = " | ".join(p["title"] for p in storage.read("posts", [])[-20:]) or "(chưa có bài nào)"

    system = (
        "Bạn là người lên kế hoạch nội dung cho WIHA BABY — shop túi bỉm sữa và đồ cho bé "
        "tại Việt Nam. Nhiệm vụ: gợi ý chủ đề bài blog hữu ích, mẹ Việt thật sự tìm kiếm.\n\n"
        f"Sản phẩm shop đang bán: {ten_sp}\n"
        f"Bài đã viết (ĐỪNG gợi ý lại): {da_viet}\n\n"
        "Nguyên tắc: chủ đề thực tế, giải quyết vấn đề cụ thể của mẹ; không sáo rỗng; "
        "không hứa hẹn y tế.\n\n"
        'Trả về ĐÚNG JSON: {"ideas":[{"title":"tiêu đề bài","angle":"một câu nói bài này '
        'giúp mẹ điều gì","keywords":"3-5 từ khoá mẹ hay tìm, cách nhau bằng dấu phẩy"}]}'
    )
    user = (
        f"Gợi ý {count} chủ đề."
        + (f" Tập trung vào hướng: {theme}" if theme else "")
    )

    raw = ai_text(provider, cfg, system, user)

    ideas = []
    try:
        cleaned = re.sub(r"^\s*```(?:json)?|```\s*$", "", raw.strip())
        parsed = json.loads(cleaned)
        for it in (parsed.get("ideas") or [])[:count]:
            title = (it.get("title") or "").strip()
            if title:
                ideas.append({
                    "title": title[:200],
                    "angle": (it.get("angle") or "").strip()[:300],
                    "keywords": (it.get("keywords") or "").strip()[:200],
                })
    except (json.JSONDecodeError, AttributeError, TypeError):
        pass

    if not ideas:
        raise HTTPException(400, "AI không trả về gợi ý đọc được, thử lại nhé")

    return {"ok": True, "provider": provider, "ideas": ideas}


def prompt_from_post(cfg: dict, title: str, content: str) -> str:
    """Bỏ trống ô mô tả ảnh thì tự nghĩ ra mô tả từ chính bài viết.

    Nhờ luôn AI viết chữ đặt mô tả cho sát nội dung. Gọi hỏng (hết credit, chưa
    khai khoá…) thì vẫn có mô tả tạm từ tiêu đề, để nút sinh ảnh không chết hẳn.
    """
    tom_tat = " ".join(f"{title}. {content}".split())[:1200]
    try:
        got = ai_text(
            pick_provider(None, cfg),
            cfg,
            'Bạn đặt mô tả ảnh bìa cho bài blog. Trả JSON đúng dạng {"prompt": "..."}. '
            "Mô tả bằng tiếng Anh, một câu, tả cảnh vật cụ thể nhìn thấy được, "
            "không nhắc chữ viết hay logo.",
            f"Bài viết:\n{tom_tat}",
        )
        got = (json.loads(got).get("prompt") or "").strip()
        if len(got) >= 10:
            return got[:600]
    except (HTTPException, json.JSONDecodeError, AttributeError, TypeError):
        pass
    return f"Blog cover photo about: {title}"[:600]


MAX_AI_IMAGES = 6


@app.post("/api/ai/image-prompts")
def ai_image_prompts(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    """Nghĩ ra nhiều mô tả ảnh KHÁC NHAU cho một bài viết.

    Sinh 4 ảnh mà cùng một mô tả thì ra 4 tấm na ná nhau, chèn vào bài nhìn
    rất chán. Nên nhờ AI đọc bài rồi đặt mỗi ảnh một cảnh, bám theo từng đoạn.
    """
    require_perm(x_auth_token, "blog")
    cfg = ai_settings()
    try:
        count = int(body.get("count") or 1)
    except (TypeError, ValueError):
        count = 1
    count = max(1, min(MAX_AI_IMAGES, count))

    title = (body.get("title") or "").strip()
    content = (body.get("content") or "").strip()
    if not title and not content:
        raise HTTPException(400, "Chưa có nội dung bài viết để tự nghĩ mô tả ảnh — viết bài trước nhé")

    tom_tat = " ".join(f"{title}. {content}".split())[:2500]
    prompts = []
    try:
        got = ai_text(
            pick_provider(body.get("provider"), cfg),
            cfg,
            f'Bạn đặt mô tả ảnh minh hoạ cho bài blog. Trả JSON đúng dạng '
            f'{{"prompts": ["...", "..."]}} với đúng {count} mô tả. '
            "Mỗi mô tả bằng tiếng Anh, một câu, tả một cảnh CỤ THỂ và KHÁC NHAU "
            "bám theo từng phần của bài. Không nhắc chữ viết hay logo.",
            f"Bài viết:\n{tom_tat}",
        )
        prompts = [str(p).strip()[:600] for p in (json.loads(got).get("prompts") or []) if str(p).strip()]
    except (HTTPException, json.JSONDecodeError, AttributeError, TypeError):
        pass

    # Thiếu bao nhiêu thì bù bằng mô tả tạm, để nút không chết khi AI chữ hỏng
    while len(prompts) < count:
        prompts.append(f"Blog cover photo about: {title or content[:80]}"[:600])
    return {"prompts": prompts[:count]}


@app.post("/api/ai/image")
def ai_image_endpoint(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "blog")
    cfg = ai_settings()
    provider = pick_image_provider(body.get("provider"), cfg)

    prompt = (body.get("prompt") or "").strip()
    tu_dong = False
    if not prompt:
        title = (body.get("title") or "").strip()
        content = (body.get("content") or "").strip()
        if not title and not content:
            raise HTTPException(400, "Chưa có nội dung bài viết để tự nghĩ mô tả ảnh — viết bài trước nhé")
        prompt = prompt_from_post(cfg, title, content)
        tu_dong = True

    if len(prompt) < 5:
        raise HTTPException(400, "Mô tả ảnh cần ít nhất 5 ký tự")
    if len(prompt) > 1000:
        raise HTTPException(400, "Mô tả ảnh dài quá")

    style = (
        " Ảnh chụp thực tế, ánh sáng tự nhiên dịu, tông màu pastel ấm "
        "(kem, hồng phấn, xanh sage), gọn gàng, phong cách ảnh sản phẩm cho "
        "shop đồ mẹ và bé. Không có chữ trong ảnh."
    )
    landscape = body.get("shape", "landscape") != "square"
    saved = save_ai_image(*ai_image(provider, cfg, prompt + style, landscape))
    # Trả lại mô tả đã dùng để người viết thấy AI nghĩ ra gì, sửa rồi sinh lại
    return {"ok": True, "provider": provider, "prompt": prompt, "auto": tu_dong, **saved}


# ============================================================================
#  ĐĂNG LÊN MẠNG XÃ HỘI
#  Chỉ đăng khi người dùng bấm nút — KHÔNG có đăng tự động ngầm.
# ============================================================================

GRAPH = "https://graph.facebook.com/v21.0"
THREADS_API = "https://graph.threads.net/v1.0"

SOCIAL_DEFAULT = {
    "siteUrl": "",          # VD: https://test.wihahome.click — để tạo link bài viết
    "fbPageId": "",
    "fbToken": "",          # Page Access Token, dùng cho cả Facebook và Instagram
    "igUserId": "",
    "threadsUserId": "",
    "threadsToken": "",
    "hashtags": "#wihahome #tuibimsua #mevabe",
}


def social_settings() -> dict:
    return {**SOCIAL_DEFAULT, **(storage.read("social", {}) or {})}


def public_social_settings() -> dict:
    cfg = social_settings()
    return {
        "siteUrl": cfg["siteUrl"],
        "fbPageId": cfg["fbPageId"],
        "igUserId": cfg["igUserId"],
        "threadsUserId": cfg["threadsUserId"],
        "hashtags": cfg["hashtags"],
        "hasFbToken": bool(cfg["fbToken"]),
        "hasThreadsToken": bool(cfg["threadsToken"]),
    }


def http_post_form(url: str, params: dict, timeout: int = 45) -> dict:
    """Graph API và Threads API nhận tham số dạng form."""
    import urllib.parse
    body = urllib.parse.urlencode({k: v for k, v in params.items() if v not in (None, "")}).encode()
    req = urllib.request.Request(
        url, data=body, method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:400]
        try:
            msg = (json.loads(detail).get("error") or {}).get("message") or detail
        except (json.JSONDecodeError, AttributeError):
            msg = detail
        raise HTTPException(400, str(msg)[:250])
    except urllib.error.URLError as e:
        raise HTTPException(400, f"Không kết nối được: {e.reason}")
    except TimeoutError:
        raise HTTPException(400, "Mạng xã hội phản hồi quá lâu")


@app.get("/api/social/settings")
def get_social_settings(x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    return public_social_settings()


@app.put("/api/social/settings")
def update_social_settings(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "cai-dat")
    cfg = social_settings()

    site = (body.get("siteUrl") or "").strip().rstrip("/")
    if site and not re.match(r"^https://[\w.-]+", site):
        raise HTTPException(400, "Địa chỉ web phải bắt đầu bằng https://")
    cfg["siteUrl"] = site[:200]

    for field in ("fbPageId", "igUserId", "threadsUserId"):
        v = (body.get(field) or "").strip()
        if v and not re.fullmatch(r"\d{5,25}", v):
            raise HTTPException(400, f"'{field}' phải là dãy chữ số (ID lấy từ nền tảng)")
        cfg[field] = v

    cfg["hashtags"] = (body.get("hashtags") or "").strip()[:300]

    # Token để trống = giữ token cũ
    for field, clear in (("fbToken", "clearFb"), ("threadsToken", "clearThreads")):
        if body.get(clear):
            cfg[field] = ""
        else:
            new = (body.get(field) or "").strip()
            if new:
                cfg[field] = new[:500]

    storage.write("social", cfg)
    return public_social_settings()


def post_to_facebook(cfg: dict, message: str, link: str) -> str:
    if not (cfg["fbPageId"] and cfg["fbToken"]):
        raise HTTPException(400, "Chưa khai Page ID và Token của Facebook")
    res = http_post_form(f"{GRAPH}/{cfg['fbPageId']}/feed", {
        "message": message,
        "link": link or None,
        "access_token": cfg["fbToken"],
    })
    return res.get("id", "")


def post_to_instagram(cfg: dict, caption: str, image_url: str) -> str:
    if not (cfg["igUserId"] and cfg["fbToken"]):
        raise HTTPException(400, "Chưa khai IG User ID và Token của Facebook")
    if not image_url:
        raise HTTPException(400, "Instagram bắt buộc phải có ảnh — bài này chưa có ảnh bìa")

    created = http_post_form(f"{GRAPH}/{cfg['igUserId']}/media", {
        "image_url": image_url,
        "caption": caption,
        "access_token": cfg["fbToken"],
    })
    cid = created.get("id")
    if not cid:
        raise HTTPException(400, "Instagram không tạo được bài nháp")

    published = http_post_form(f"{GRAPH}/{cfg['igUserId']}/media_publish", {
        "creation_id": cid,
        "access_token": cfg["fbToken"],
    })
    return published.get("id", "")


def post_to_threads(cfg: dict, text: str) -> str:
    if not (cfg["threadsUserId"] and cfg["threadsToken"]):
        raise HTTPException(400, "Chưa khai Threads User ID và Token")

    created = http_post_form(f"{THREADS_API}/{cfg['threadsUserId']}/threads", {
        "media_type": "TEXT",
        "text": text,
        "access_token": cfg["threadsToken"],
    })
    cid = created.get("id")
    if not cid:
        raise HTTPException(400, "Threads không tạo được bài nháp")

    published = http_post_form(f"{THREADS_API}/{cfg['threadsUserId']}/threads_publish", {
        "creation_id": cid,
        "access_token": cfg["threadsToken"],
    })
    return published.get("id", "")


@app.post("/api/social/publish")
def social_publish(body: dict = Body(...), x_auth_token: str | None = Header(None)):
    require_perm(x_auth_token, "blog")
    cfg = social_settings()

    pid = (body.get("postId") or "").strip()
    posts = storage.read("posts", [])
    post = next((p for p in posts if p["id"] == pid), None)
    if not post:
        raise HTTPException(404, "Không tìm thấy bài viết")
    if post["status"] != "published":
        raise HTTPException(400, "Đăng bài lên web trước đã — bài đang ở trạng thái nháp")

    platforms = [p for p in (body.get("platforms") or []) if p in ("facebook", "instagram", "threads")]
    if not platforms:
        raise HTTPException(400, "Chọn ít nhất một nơi để đăng")

    if not cfg["siteUrl"]:
        raise HTTPException(400, "Chưa khai địa chỉ web trong tab 📣 Mạng xã hội (cần để tạo link bài viết)")

    link = f"{cfg['siteUrl']}/bai-viet.html?id={pid}"
    image_url = f"{cfg['siteUrl']}{post['cover']}" if post.get("cover") else ""

    caption = (body.get("caption") or "").strip()
    if not caption:
        # Không tự soạn thì lấy tiêu đề + đoạn đầu bài
        dau = post["content"].split("\n\n")[0].strip()
        caption = f"{post['title']}\n\n{dau}"
    caption = caption[:2000]
    if cfg["hashtags"]:
        caption = f"{caption}\n\n{cfg['hashtags']}"

    results = []
    for platform in platforms:
        try:
            if platform == "facebook":
                pid_out = post_to_facebook(cfg, f"{caption}", link)
            elif platform == "instagram":
                # Instagram không cho link bấm được trong caption, ghi rõ cho khách
                pid_out = post_to_instagram(cfg, f"{caption}\n\nĐọc bài đầy đủ: {link}", image_url)
            else:
                pid_out = post_to_threads(cfg, f"{caption}\n\n{link}")
            results.append({"platform": platform, "ok": True, "id": pid_out})
        except HTTPException as e:
            results.append({"platform": platform, "ok": False, "error": e.detail})

    # Ghi lại lần đăng để quản trị biết bài nào đã lên đâu
    log = post.get("social") or {}
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    for r in results:
        log[r["platform"]] = {
            "ok": r["ok"],
            "at": now,
            **({"id": r["id"]} if r["ok"] else {"error": r["error"]}),
        }
    for p in posts:
        if p["id"] == pid:
            p["social"] = log
    storage.write("posts", posts)

    return {"ok": any(r["ok"] for r in results), "results": results, "link": link}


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


@app.patch("/api/posts/{pid}")
def patch_post(pid: str, body: dict = Body(...), x_auth_token: str | None = Header(None)):
    """Ẩn/hiện nhanh (đổi status) — không đụng tới nội dung, ảnh, video của bài."""
    require_perm(x_auth_token, "blog")
    posts = storage.read("posts", [])
    for p in posts:
        if p["id"] == pid:
            if body.get("status") not in ("draft", "published"):
                raise HTTPException(400, "Trạng thái không hợp lệ")
            p["status"] = body["status"]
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
    # Dọn luôn bình luận của bài đã xoá, khỏi để mồ côi trong storage
    comments = storage.read("comments", [])
    storage.write("comments", [c for c in comments if c["postId"] != pid])
    return {"ok": True}


# ---------------- Bình luận bài viết (xem: công khai, viết: khách đăng nhập, xoá: chủ bình luận hoặc quyền blog) ----------------

MAX_COMMENT_LEN = 1000


@app.get("/api/comments")
def list_all_comments(x_auth_token: str | None = Header(None)):
    """Cho trang quản trị xem toàn bộ bình luận của mọi bài để duyệt/xoá,
    khỏi phải mở từng bài một mới thấy bình luận không phù hợp."""
    require_perm(x_auth_token, "blog")
    posts_by_id = {p["id"]: p["title"] for p in storage.read("posts", [])}
    comments = storage.read("comments", [])
    return [{**c, "postTitle": posts_by_id.get(c["postId"], "(bài đã xoá)")} for c in reversed(comments)]


@app.get("/api/posts/{pid}/comments")
def list_comments(pid: str):
    if not any(p["id"] == pid for p in storage.read("posts", [])):
        raise HTTPException(404, "Không tìm thấy bài viết")
    return [c for c in storage.read("comments", []) if c["postId"] == pid]


@app.post("/api/posts/{pid}/comments")
def create_comment(pid: str, body: dict = Body(...), x_customer_token: str | None = Header(None)):
    """Bắt buộc đăng nhập mới bình luận được — hạn chế spam nặc danh, và tên
    hiện ra là tên tài khoản thật chứ không tự gõ tuỳ ý được."""
    cust = current_customer(x_customer_token)
    post = next((p for p in storage.read("posts", []) if p["id"] == pid and p["status"] == "published"), None)
    if not post:
        raise HTTPException(404, "Không tìm thấy bài viết")

    text = (body.get("text") or "").strip()
    if not text:
        raise HTTPException(400, "Mẹ viết gì đó trước khi gửi nhé")
    if len(text) > MAX_COMMENT_LEN:
        raise HTTPException(400, "Bình luận dài quá, mẹ rút gọn giúp nhé")

    comments = storage.read("comments", [])
    comment = {
        "id": secrets.token_hex(6),
        "postId": pid,
        "customerId": cust["id"],
        "name": cust["name"],
        "text": text,
        "ts": datetime.now().strftime("%Y-%m-%d %H:%M"),
    }
    comments.append(comment)
    storage.write("comments", comments)
    return comment


@app.delete("/api/comments/{cid}")
def delete_comment(
    cid: str,
    x_customer_token: str | None = Header(None),
    x_auth_token: str | None = Header(None),
):
    """Khách xoá được đúng bình luận của chính mình; chủ shop (quyền 'blog')
    xoá được bình luận bất kỳ để dọn nội dung không phù hợp."""
    comments = storage.read("comments", [])
    comment = next((c for c in comments if c["id"] == cid), None)
    if not comment:
        raise HTTPException(404, "Không tìm thấy bình luận")

    cust = optional_customer(x_customer_token)
    is_owner = bool(cust and cust["id"] == comment["customerId"])
    if not is_owner:
        require_perm(x_auth_token, "blog")

    storage.write("comments", [c for c in comments if c["id"] != cid])
    return {"ok": True}


# ============================================================================
#  Thẻ xem trước khi chia sẻ (Open Graph)
#  Trang blog và trang sản phẩm dựng bằng JS nên robot của Facebook/Zalo không
#  đọc được nội dung. Ở đây chèn sẵn thẻ meta vào HTML để link chia sẻ có
#  tiêu đề, mô tả và ảnh đúng.
# ============================================================================

def og_escape(s: str) -> str:
    return (str(s or "").replace("&", "&amp;").replace('"', "&quot;")
            .replace("<", "&lt;").replace(">", "&gt;"))


def with_og_tags(filename: str, title: str, desc: str, image: str, url: str) -> Response:
    html = (ROOT / filename).read_text(encoding="utf-8")
    site = social_settings()["siteUrl"]
    abs_image = f"{site}{image}" if image and image.startswith("/") and site else image

    tags = (
        f'<meta property="og:type" content="article" />\n'
        f'<meta property="og:title" content="{og_escape(title)}" />\n'
        f'<meta property="og:description" content="{og_escape(desc)}" />\n'
        f'<meta property="og:site_name" content="WIHA BABY" />\n'
        f'<meta name="twitter:card" content="summary_large_image" />\n'
    )
    if abs_image:
        tags += f'<meta property="og:image" content="{og_escape(abs_image)}" />\n'
    if site and url:
        tags += f'<meta property="og:url" content="{og_escape(site + url)}" />\n'

    # Đổi luôn <title> để tab và link chia sẻ hiện đúng tên
    html = re.sub(r"<title>.*?</title>", f"<title>{og_escape(title)}</title>", html, count=1, flags=re.S)
    html = html.replace("</head>", tags + "</head>", 1)
    return Response(content=html, media_type="text/html; charset=utf-8")


@app.get("/bai-viet.html")
def blog_page(id: str = ""):
    post = next(
        (p for p in storage.read("posts", []) if p["id"] == id and p["status"] == "published"),
        None,
    )
    if not post:
        return Response(
            content=(ROOT / "bai-viet.html").read_text(encoding="utf-8"),
            media_type="text/html; charset=utf-8",
        )
    tom_tat = " ".join(post["content"].split())[:200]
    return with_og_tags(
        "bai-viet.html",
        f"{post['title']} — WIHA BABY",
        tom_tat,
        post.get("cover") or "",
        f"/bai-viet.html?id={id}",
    )


@app.get("/san-pham-chi-tiet.html")
def product_page(id: str = ""):
    product = next((p for p in storage.read("products", []) if p["id"] == id), None)
    if not product:
        return Response(
            content=(ROOT / "san-pham-chi-tiet.html").read_text(encoding="utf-8"),
            media_type="text/html; charset=utf-8",
        )
    desc = product.get("shortDesc") or " ".join((product.get("desc") or "").split())[:200]
    return with_og_tags(
        "san-pham-chi-tiet.html",
        f"{product['name']} — WIHA BABY",
        desc or f"{product['name']} tại WIHA BABY",
        (product.get("images") or [""])[0],
        f"/san-pham-chi-tiet.html?id={id}",
    )


# Phục vụ file tĩnh (đặt cuối để không che các route /api)
app.mount("/", StaticFiles(directory=ROOT, html=True), name="static")

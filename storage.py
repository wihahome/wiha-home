"""Tầng lưu trữ WIHA HOME.

- Có biến môi trường DATABASE_URL (chuỗi kết nối Postgres của Supabase)
  → lưu vào Supabase, dữ liệu không mất khi redeploy.
- Không có → lưu file JSON trong thư mục data/ như khi chạy trên máy.

Mỗi "collection" (products, orders, users, posts, sessions) là một dòng
trong bảng `collections`, cột data kiểu JSONB. Bảng tự tạo lần chạy đầu.
"""

import json
import os
from pathlib import Path

DATA = Path(__file__).parent / "data"
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()

if DATABASE_URL:
    import psycopg
    from psycopg.types.json import Jsonb

    _conn = None

    def _connect():
        global _conn
        _conn = psycopg.connect(DATABASE_URL, autocommit=True)
        with _conn.cursor() as cur:
            cur.execute(
                "CREATE TABLE IF NOT EXISTS collections ("
                " name TEXT PRIMARY KEY,"
                " data JSONB NOT NULL,"
                " updated_at TIMESTAMPTZ NOT NULL DEFAULT now())"
            )
        return _conn

    def _db():
        if _conn is None or _conn.closed:
            return _connect()
        return _conn

    def _run(fn):
        # Supabase hay ngắt kết nối để rảnh lâu — thử nối lại 1 lần
        try:
            return fn(_db())
        except psycopg.OperationalError:
            _connect()
            return fn(_db())

    def read(name, default=None):
        def go(conn):
            with conn.cursor() as cur:
                cur.execute("SELECT data FROM collections WHERE name = %s", (name,))
                row = cur.fetchone()
                return row[0] if row else default
        return _run(go)

    def write(name, data):
        def go(conn):
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO collections (name, data) VALUES (%s, %s) "
                    "ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
                    (name, Jsonb(data)),
                )
        _run(go)

else:

    def read(name, default=None):
        path = DATA / f"{name}.json"
        if not path.exists():
            return default
        return json.loads(path.read_text(encoding="utf-8"))

    def write(name, data):
        DATA.mkdir(exist_ok=True)
        (DATA / f"{name}.json").write_text(
            json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
        )

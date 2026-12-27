"""SQLite storage, authentication hashing, validation helpers, and file storage."""
import atexit
import base64
import collections
import glob
import gzip
import hashlib
import hmac
import html.parser
import http.client
import io
import ipaddress
import json
import math
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
import zipfile
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import config as cfg
from .config import (
    ACTIVE, ACTIVE_LOCK, APP_ID, AUTH_HOOKS, BUILTIN_THEMES, CFG, CHAT_HOOKS,
    CLOUD_HOOKS, COMMUNITY_DIR, CONTEXT_HOOKS, COOKIE, DEFAULT_HUB_URL,
    DEFAULT_NAME, EXTRAS, EXTRAS_DIR, FONTS_DIR, JOBS_PROVIDERS, KEEP_ALIVE,
    LIBRARY_DIR, LIBRARY_TEXT, MAX_ATTACH_TOTAL, MAX_FONT, MAX_IMAGE,
    MAX_IMPORT, MAX_JSON, MAX_PDF, MAX_PDF_TEXT, MAX_TOOL_BUNDLE, PUBLIC_PAGES,
    ROOT, ROUTES, SEARCH_PROVIDERS, SESSION_DAYS, SHUTDOWN_HOOKS, SLUG_RE,
    THEME_KEYS, THEMES_DIR, THINK_ROOM, TOOL_BINARY_EXT, TOOL_SAFE_EXT,
    TRASH_DAYS, VERSION, WEB_DIR, physical_cores, route, safe_chmod, total_ram_gb,
)

# ----------------------------------------------------------------------------
SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, pw TEXT, color TEXT, avatar TEXT,
  settings TEXT NOT NULL DEFAULT '{}', created REAL);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created REAL, expires REAL);
CREATE TABLE IF NOT EXISTS files(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime TEXT, size INTEGER, created REAL);
CREATE TABLE IF NOT EXISTS personas(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL, created REAL, updated REAL);
CREATE TABLE IF NOT EXISTS folders(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, collapsed INTEGER NOT NULL DEFAULT 0, created REAL);
CREATE TABLE IF NOT EXISTS chats(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  persona_id TEXT REFERENCES personas(id) ON DELETE SET NULL,
  model TEXT, title TEXT, auto_title INTEGER NOT NULL DEFAULT 1, created REAL, updated REAL,
  overrides TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
  thinking TEXT NOT NULL DEFAULT '', attachments TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}', created REAL);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, seq);
CREATE INDEX IF NOT EXISTS idx_chats_user ON chats(user_id, updated);
CREATE INDEX IF NOT EXISTS idx_chats_folder ON chats(folder_id);
CREATE INDEX IF NOT EXISTS idx_chats_persona ON chats(persona_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires);
CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id, created);
CREATE INDEX IF NOT EXISTS idx_personas_user ON personas(user_id);
CREATE INDEX IF NOT EXISTS idx_folders_user ON folders(user_id);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS templates(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL, created REAL, updated REAL);
CREATE INDEX IF NOT EXISTS idx_templates_user ON templates(user_id);
"""

_local = threading.local()


def db():
    c = getattr(_local, "conn", None)
    if c is None:
        c = sqlite3.connect(cfg.DB_PATH, timeout=20, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        c.execute("PRAGMA synchronous=NORMAL")
        _local.conn = c
    return c


def db_close():
    c = getattr(_local, "conn", None)
    if c is not None:
        _local.conn = None
        try:
            c.close()
        except sqlite3.Error:
            pass


class tx:
    """with tx(): ... -> one atomic write transaction."""

    def __enter__(self):
        db().execute("BEGIN IMMEDIATE")

    def __exit__(self, et, ev, tb):
        c = db()
        if c.in_transaction:
            c.execute("ROLLBACK" if et else "COMMIT")
        return False


def new_id(n=9):
    return secrets.token_urlsafe(n)


def now():
    return time.time()


def kv_get(k, default=None):
    r = db().execute("SELECT v FROM kv WHERE k=?", (k,)).fetchone()
    return json.loads(r["v"]) if r else default


def kv_set(k, v):
    db().execute("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, json.dumps(v)))


def init_storage():
    cfg.DB_PATH = os.path.join(cfg.DATA_DIR, "l1oid.db")
    cfg.FILES_DIR = os.path.join(cfg.DATA_DIR, "files")
    cfg.USER_TOOLS_DIR = os.path.join(cfg.DATA_DIR, "tools")
    os.makedirs(cfg.FILES_DIR, exist_ok=True)
    safe_chmod(cfg.DATA_DIR, 0o700)
    db().execute("PRAGMA journal_mode=WAL")
    db().executescript(SCHEMA)
    # databases made by version 1.0 lack this column
    for table, col, decl in (("chats", "overrides", "TEXT NOT NULL DEFAULT '{}'"),
                             ("chats", "memory", "TEXT NOT NULL DEFAULT '{}'"),
                             ("chats", "deleted", "REAL"),
                             ("chats", "temp", "INTEGER NOT NULL DEFAULT 0"),
                             ("messages", "variants", "TEXT NOT NULL DEFAULT ''"),
                             ("folders", "style", "TEXT NOT NULL DEFAULT '{}'")):
        if col not in [r["name"] for r in db().execute("PRAGMA table_info(%s)" % table)]:
            db().execute("ALTER TABLE %s ADD COLUMN %s %s" % (table, col, decl))
    db().execute("DELETE FROM chats WHERE temp=1")  # temporary chats never outlive the server
    db().execute("DELETE FROM chats WHERE deleted IS NOT NULL AND deleted < ?", (now() - TRASH_DAYS * 86400,))
    CFG["name"] = DEFAULT_NAME
    if not kv_get("recall_v1"):  # 1.33: notes and summaries become the chat's memory list
        for r in db().execute("SELECT id, memory FROM chats WHERE memory LIKE '%\"notes\"%' OR memory LIKE '%\"summary\"%'").fetchall():
            try:
                db().execute("UPDATE chats SET memory=? WHERE id=?", (json.dumps(clean_memory(json.loads(r["memory"] or "{}"))), r["id"]))
            except ValueError:
                pass
        kv_set("recall_v1", True)
    for d in (THEMES_DIR, FONTS_DIR, LIBRARY_DIR, cfg.USER_TOOLS_DIR, os.path.join(cfg.DATA_DIR, "digests")):
        try:
            os.makedirs(d, exist_ok=True)
        except OSError:
            pass
    shutil.rmtree(os.path.join(cfg.DATA_DIR, "tmp"), ignore_errors=True)
    db().execute("DELETE FROM sessions WHERE expires < ?", (now(),))
    # drop images that were uploaded but never attached to anything (single pass, in the background)
    cutoff = now() - 86400
    threading.Thread(target=_gc_orphan_files, args=(cutoff,), daemon=True, name="gc-files").start()
    from .routes import _auto_backup_loop
    threading.Thread(target=_auto_backup_loop, daemon=True, name="auto-backup").start()


# ----------------------------------------------------------------------------
# passwords & sessions
# ----------------------------------------------------------------------------
def _b64(b):
    return base64.b64encode(b).decode()


def hash_pw(pw):
    salt = secrets.token_bytes(16)
    try:
        dk = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
        return "scrypt$%s$%s" % (_b64(salt), _b64(dk))
    except (AttributeError, ValueError):
        dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 400000)
        return "pbkdf2$%s$%s" % (_b64(salt), _b64(dk))


def check_pw(pw, stored):
    try:
        alg, salt, dk = stored.split("$")
        salt, dk = base64.b64decode(salt), base64.b64decode(dk)
        if alg == "scrypt":
            got = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
        else:
            got = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 400000)
        return hmac.compare_digest(got, dk)
    except Exception:
        return False


def token_hash(tok):
    return hashlib.sha256(tok.encode()).hexdigest()


_fail_lock = threading.Lock()
_fails = {}  # key -> [count, locked_until]


def login_blocked(keys):
    with _fail_lock:
        wait = 0
        for k in keys:
            f = _fails.get(k)
            if f and f[1] > now():
                wait = max(wait, f[1] - now())
        return int(wait + 0.999)


def login_failed(keys):
    with _fail_lock:
        for k in keys:
            f = _fails.setdefault(k, [0, 0])
            f[0] += 1
            if f[0] >= 5:
                f[1] = now() + min(900, 15 * 2 ** (f[0] - 5))


def login_ok(keys):
    with _fail_lock:
        for k in keys:
            _fails.pop(k, None)


# ----------------------------------------------------------------------------
# small helpers
# ----------------------------------------------------------------------------
class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def clean_str(v, limit, default=""):
    if not isinstance(v, str):
        return default
    return v.replace("\x00", "")[:limit]



COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def clean_color(v, default="#8b7cf6"):
    return v if isinstance(v, str) and COLOR_RE.match(v) else default


def clamp(v, lo, hi, default):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return default
    if v != v:
        return default
    return max(lo, min(hi, v))


PARAM_SPECS = {
    "temperature": (float, 0, 5), "top_p": (float, 0, 1), "top_k": (int, 0, 1000),
    "min_p": (float, 0, 1), "repeat_penalty": (float, 0, 5), "repeat_last_n": (int, -1, 100000),
    "presence_penalty": (float, -2, 2), "frequency_penalty": (float, -2, 2),
    "num_ctx": (int, 256, 2097152), "num_predict": (int, -2, 1000000),
    "seed": (int, -2147483648, 2147483647),
}


def clean_params(p):
    out = {}
    if not isinstance(p, dict):
        return out
    for k, (typ, lo, hi) in PARAM_SPECS.items():
        v = p.get(k)
        if v is None or v == "" or isinstance(v, bool):
            continue
        try:
            v = float(v)
        except (TypeError, ValueError):
            continue
        if v != v:
            continue
        v = max(lo, min(hi, v))
        out[k] = int(round(v)) if typ is int else v
    stop = p.get("stop")
    if isinstance(stop, list):
        stop = [s[:200] for s in stop if isinstance(s, str) and s][:8]
        if stop:
            out["stop"] = stop
    knobs = p.get("knobs")  # a model built on name@knobs (extras/knobs): its own position for each knob
    if isinstance(knobs, dict):
        kn = {}
        for k, v in list(knobs.items())[:16]:
            if isinstance(k, str) and re.fullmatch(r"[\w-]{1,30}", k) and isinstance(v, (int, float)) and not isinstance(v, bool) and v == v:
                kn[k] = round(max(-2.0, min(2.0, float(v))), 3)
        if kn:
            out["knobs"] = kn
    return out



def clean_overrides(v):
    """Per-chat overrides on top of an assistant: generation parameters, thinking, model."""
    out = {}
    if not isinstance(v, dict):
        return out
    p = clean_params(v.get("params"))
    if p:
        out["params"] = p
    if v.get("think") in ("on", "off", "auto"):
        out["think"] = v["think"]
    if v.get("auto_mode") in ("auto", "fast", "strong", "cloud", "deep", "private"):
        out["auto_mode"] = v["auto_mode"]
    if isinstance(v.get("tools"), bool):
        out["tools"] = v["tools"]
    bm = clean_str(v.get("base_model"), 200).strip()
    if bm:
        out["base_model"] = bm  # this chat only: the model runs on another Ollama model
    if isinstance(v.get("training"), dict):  # a training chat: every reply comes in a few versions for you to judge
        out["training"] = {"n": int(clamp(v["training"].get("n", 2), 1, 4, 2))}
    return out


def clean_examples(v):
    return [{"user": clean_str(x.get("user"), 1000).strip(), "char": clean_str(x.get("char"), 2000).strip()}
            for x in (v if isinstance(v, list) else [])[:12] if isinstance(x, dict) and clean_str(x.get("char"), 2000).strip()]


def clean_memory(v):
    """Keep per-chat memory dict safely (delegating to installed chat hooks when present)."""
    if not isinstance(v, dict):
        return {}
    for hook in CHAT_HOOKS:
        fn = hook.get("clean_memory")
        if fn:
            try:
                return fn(v)
            except Exception as e:
                print("A chat hook clean_memory failed: %s" % e)
    return dict(v)


def folder_out(r):
    st = json.loads(r["style"] or "{}")
    return {"id": r["id"], "name": r["name"], "collapsed": bool(r["collapsed"]), "created": r["created"],
            "color": st.get("color"), "emoji": st.get("emoji") or ""}


def variants_of(row):
    """Earlier versions of a reply, kept when it is written again: {"a": active index, "v": [...]}."""
    try:
        v = json.loads(row["variants"] or "null")
    except ValueError:
        v = None
    return v if isinstance(v, dict) and isinstance(v.get("v"), list) and v["v"] else None


def user_public(u):
    return {"id": u["id"], "name": u["name"], "color": u["color"], "avatar": u["avatar"],
            "has_password": bool(u["pw"])}


def file_path(fid):
    return os.path.join(cfg.FILES_DIR, fid)


def file_owned(user_id, fid):
    if not isinstance(fid, str) or not fid:
        return False
    return db().execute("SELECT 1 FROM files WHERE id=? AND user_id=?", (fid, user_id)).fetchone() is not None


def _gc_orphan_files(cutoff):
    """Single-pass background cleanup of uploaded files older than `cutoff` not referenced anywhere."""
    try:
        c = db()
        old = c.execute("SELECT id, user_id FROM files WHERE created < ?", (cutoff,)).fetchall()
        if not old:
            return
        fid_re = re.compile(r"[A-Za-z0-9_-]{8,32}")
        by_user = {}
        for r in old:
            by_user.setdefault(r["user_id"], set()).add(r["id"])
        for uid, fids in by_user.items():
            used = set()
            u = c.execute("SELECT avatar, settings FROM users WHERE id=?", (uid,)).fetchone()
            if u:
                if u["avatar"] in fids:
                    used.add(u["avatar"])
                for tok in fid_re.findall(u["settings"] or ""):
                    if tok in fids:
                        used.add(tok)
            for r in c.execute("SELECT data FROM personas WHERE user_id=?", (uid,)):
                for tok in fid_re.findall(r["data"] or ""):
                    if tok in fids:
                        used.add(tok)
            for r in c.execute("SELECT overrides, memory FROM chats WHERE user_id=?", (uid,)):
                for blob in (r["overrides"], r["memory"]):
                    if blob and blob != "{}":
                        for tok in fid_re.findall(blob):
                            if tok in fids:
                                used.add(tok)
            for r in c.execute("SELECT m.attachments FROM messages m JOIN chats c ON c.id=m.chat_id WHERE c.user_id=? AND m.attachments<>'[]'", (uid,)):
                for tok in fid_re.findall(r["attachments"] or ""):
                    if tok in fids:
                        used.add(tok)
            for fid in fids - used:
                c.execute("DELETE FROM files WHERE id=? AND user_id=?", (fid, uid))
                try:
                    os.remove(file_path(fid))
                except OSError:
                    pass
    except Exception:
        pass
    finally:
        db_close()


def gc_file(user_id, fid):
    """Delete an uploaded image if nothing references it any more."""
    if not fid:
        return
    c = db()
    if c.execute("SELECT 1 FROM users WHERE id=? AND avatar=?", (user_id, fid)).fetchone():
        return
    # the picture of a plain Ollama model (Models > Ollama > its icon) is kept in the account's settings, and a chat can
    # have pictures in its own settings: before 1.20 these were deleted as unused at every start of the app
    like = "%%%s%%" % fid
    if c.execute("SELECT 1 FROM users WHERE id=? AND settings LIKE ?", (user_id, like)).fetchone():
        return
    if c.execute("SELECT 1 FROM chats WHERE user_id=? AND (overrides LIKE ? OR memory LIKE ?) LIMIT 1", (user_id, like, like)).fetchone():
        return
    for r in c.execute("SELECT data FROM personas WHERE user_id=?", (user_id,)):
        d = json.loads(r["data"])
        if fid in (d.get("avatar"), d.get("background")):
            return
    if c.execute("SELECT 1 FROM messages m JOIN chats c ON c.id=m.chat_id WHERE c.user_id=? AND m.attachments LIKE ? LIMIT 1",
                 (user_id, '%%"file": "%s"%%' % fid)).fetchone():
        return  # a picture attached to a message
    c.execute("DELETE FROM files WHERE id=? AND user_id=?", (fid, user_id))
    try:
        os.remove(file_path(fid))
    except OSError:
        pass


def sniff_image(b):
    if b[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if b[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image/webp"
    return None



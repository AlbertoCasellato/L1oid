"""HTTP router, static server, themes/fonts, PDF extraction, QR code, and job tracker."""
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

def slugify(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "theme"


def clean_theme(src):
    if not isinstance(src, dict):
        raise ApiError(400, "A theme file must be a JSON object.")
    name = clean_str(src.get("name"), 40).strip()
    if not name:
        raise ApiError(400, "Give the theme a name.")
    given = src.get("colors") if isinstance(src.get("colors"), dict) else {}
    colors = {}
    for k in THEME_KEYS:
        v = given.get(k)
        if isinstance(v, str) and re.match(r"^#[0-9a-fA-F]{3}$", v):
            v = "#" + "".join(ch * 2 for ch in v[1:])
        if not (isinstance(v, str) and COLOR_RE.match(v)):
            raise ApiError(400, "The colour “%s” is missing or is not written like #1a2b3c." % k)
        colors[k] = v.lower()
    return {"name": name, "dark": bool(src.get("dark")), "colors": colors,
            "font": src.get("font") if src.get("font") in ("sans", "serif", "mono") else "sans",
            "corners": "sharp" if src.get("corners") == "sharp" else "round"}


def theme_files():
    try:
        names = sorted(os.listdir(THEMES_DIR))
    except OSError:
        return {}
    return {fn[:-5].lower(): fn for fn in names if fn.lower().endswith(".json") and SLUG_RE.match(fn[:-5].lower())}


def list_themes():
    out = []
    for slug, fn in theme_files().items():
        try:
            with open(os.path.join(THEMES_DIR, fn), encoding="utf-8") as f:
                t = clean_theme(json.loads(f.read(20000)))
        except ApiError as e:
            out.append({"id": slug, "file": fn, "error": e.message})
            continue
        except (OSError, ValueError):
            out.append({"id": slug, "file": fn, "error": "This file is not valid JSON."})
            continue
        t.update(id=slug, file=fn, created=int(os.path.getmtime(os.path.join(THEMES_DIR, fn))))
        out.append(t)
    return out


def write_theme(slug, theme):
    os.makedirs(THEMES_DIR, exist_ok=True)
    fn = theme_files().get(slug, slug + ".json")
    tmp = os.path.join(THEMES_DIR, fn + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(theme, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, os.path.join(THEMES_DIR, fn))


FONT_EXT = {".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf"}
FONT_WEIGHTS = (("extralight", 200), ("ultralight", 200), ("thin", 100), ("hairline", 100), ("semibold", 600),
                ("demibold", 600), ("extrabold", 800), ("ultrabold", 800), ("light", 300), ("regular", 400),
                ("book", 400), ("medium", 500), ("bold", 700), ("black", 900), ("heavy", 900))


def parse_font_name(fn):
    """Inter-BoldItalic.ttf -> family Inter, weight 700, italic. Good enough for the usual file names."""
    stem = os.path.splitext(fn)[0]
    variable = "[" in stem or bool(re.search(r"variable|(^|[-_])vf($|[-_])|wght", stem, re.I))
    stem = re.sub(r"\[.*?\]", "", stem)
    raw, _, desc = stem.partition("-")
    desc = desc.lower()
    family = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", raw.replace("_", " ")).strip() or stem
    weight = "100 900" if variable else str(next((w for name, w in FONT_WEIGHTS if name in desc), 400))
    return {"file": fn, "family": family[:60], "weight": weight,
            "style": "italic" if ("italic" in desc or "oblique" in desc) else "normal"}


def list_fonts():
    try:
        names = sorted(os.listdir(FONTS_DIR), key=str.lower)
    except OSError:
        return []
    return [parse_font_name(fn) for fn in names
            if os.path.splitext(fn)[1].lower() in FONT_EXT and os.path.isfile(os.path.join(FONTS_DIR, fn))]


def sniff_font(b):
    return b[:4] in (b"wOF2", b"wOFF", b"OTTO", b"\x00\x01\x00\x00", b"true")


# ----------------------------------------------------------------------------
# PDF to text, with whichever converter is installed on this computer
# ----------------------------------------------------------------------------
_tools = {"at": 0.0, "list": []}


def find_exe(name):
    hit = shutil.which(name)
    if hit:
        return hit
    home = os.path.expanduser("~")
    for pat in ("%s/.local/bin/%s", "%s/.cargo/bin/%s", "%s/.npm-global/bin/%s", "%s/.nvm/versions/node/*/bin/%s",
                "%s/.volta/bin/%s", "%s/miniconda3/bin/%s", "%s/anaconda3/bin/%s", "%s/.conda/bin/%s"):
        for cand in sorted(glob.glob(pat % (home, name)), reverse=True):
            if os.path.isfile(cand) and os.access(cand, os.X_OK):
                return cand
    return None


def tool_env(path):
    env = dict(os.environ)
    env["PATH"] = os.path.dirname(path) + os.pathsep + env.get("PATH", "")
    return env


def pdf_tools():
    """[(name, path)] in order of preference. Checked at most every 30 seconds."""
    if time.time() - _tools["at"] < 30:
        return _tools["list"]
    found = []
    lit = find_exe("lit")
    if lit:
        # other programs are also called "lit" (LLVM's test runner, for one): make sure this is LiteParse
        try:
            r = subprocess.run([lit, "parse", "--help"], capture_output=True, timeout=20, env=tool_env(lit))
            if r.returncode == 0 and b"--format" in r.stdout + r.stderr:
                found.append(("liteparse", lit))
        except (OSError, subprocess.SubprocessError):
            pass
    ptt = find_exe("pdftotext")
    if ptt:
        found.append(("pdftotext", ptt))
    _tools.update(at=time.time(), list=found)
    return found


def convert_pdf(src, work):
    """Returns (text, tool, format). Raises ApiError with something the user can act on."""
    tools = pdf_tools()
    if not tools:
        raise ApiError(501, "No PDF converter is installed on this computer. Install LiteParse "
                            "(npm i -g @llamaindex/liteparse) or poppler (sudo apt install poppler-utils), then try again.")
    problem = None
    for tool, path in tools:
        attempts = ([("markdown", "md", [path, "parse", src, "--format", "markdown", "--no-ocr", "-q"]),
                     ("text", "txt", [path, "parse", src, "--format", "text", "--no-ocr", "-q"])]
                    if tool == "liteparse" else [("text", "txt", [path, "-layout", "-enc", "UTF-8", src])])
        for fmt, ext, cmd in attempts:
            out = os.path.join(work, "out-%s.%s" % (tool, ext))
            cmd = cmd + (["-o", out] if tool == "liteparse" else [out])
            try:
                r = subprocess.run(cmd, capture_output=True, timeout=300, env=tool_env(path), cwd=work)
            except subprocess.TimeoutExpired:
                problem = "The conversion took more than five minutes and was stopped."
                continue
            except OSError as e:
                problem = "%s could not be started (%s)." % (tool, e.strerror)
                continue
            if r.returncode == 0 and os.path.isfile(out):
                with open(out, "rb") as f:
                    text = f.read().decode("utf-8", "replace").replace("\x00", "")
                if text.strip():
                    return text, tool, ext
                problem = "No text was found in this PDF. It is probably a scan: pages stored as pictures."
            else:
                problem = "%s could not read this PDF: %s" % (
                    tool, (r.stderr or r.stdout).decode("utf-8", "replace").strip()[-300:] or "unknown error")
    raise ApiError(422, problem or "The PDF could not be converted.")


# ----------------------------------------------------------------------------
# a small QR code writer (versions 1-5, error correction L: plenty for an address) and the app icon
# ----------------------------------------------------------------------------
QR_SPECS = {1: (19, 7), 2: (34, 10), 3: (55, 15), 4: (80, 20), 5: (108, 26)}  # version: (data bytes, correction bytes)


def _gf_mul(x, y):
    z = 0
    for i in range(7, -1, -1):
        z = (z << 1) ^ ((z >> 7) * 0x11D)
        z ^= ((y >> i) & 1) * x
    return z


def _rs_remainder(data, degree):
    div = [0] * (degree - 1) + [1]
    root = 1
    for _ in range(degree):
        for j in range(degree):
            div[j] = _gf_mul(div[j], root)
            if j + 1 < degree:
                div[j] ^= div[j + 1]
        root = _gf_mul(root, 2)
    rem = [0] * degree
    for b in data:
        factor = b ^ rem.pop(0)
        rem.append(0)
        for i in range(degree):
            rem[i] ^= _gf_mul(div[i], factor)
    return rem


def qr_matrix(text):
    raw = text.encode("utf-8")
    version = next((v for v, (cap, _) in QR_SPECS.items() if len(raw) <= cap - 2), None)
    if version is None:
        raise ApiError(400, "That text is too long for a QR code.")
    cap, ecc = QR_SPECS[version]
    bits = [0, 1, 0, 0] + [(len(raw) >> i) & 1 for i in range(7, -1, -1)]
    for b in raw:
        bits += [(b >> i) & 1 for i in range(7, -1, -1)]
    bits += [0] * min(4, cap * 8 - len(bits))
    bits += [0] * (-len(bits) % 8)
    data = [int("".join(map(str, bits[i:i + 8])), 2) for i in range(0, len(bits), 8)]
    pad = 0
    while len(data) < cap:
        data.append((0xEC, 0x11)[pad % 2])
        pad += 1
    words = data + _rs_remainder(data, ecc)
    size = version * 4 + 17
    mod = [[False] * size for _ in range(size)]
    fixed = [[False] * size for _ in range(size)]

    def put(x, y, dark):
        if 0 <= x < size and 0 <= y < size:
            mod[y][x], fixed[y][x] = dark, True

    for i in range(size):
        put(6, i, i % 2 == 0)
        put(i, 6, i % 2 == 0)
    for cx, cy in ((3, 3), (size - 4, 3), (3, size - 4)):
        for dy in range(-4, 5):
            for dx in range(-4, 5):
                put(cx + dx, cy + dy, max(abs(dx), abs(dy)) in (0, 1, 3))
    if version > 1:
        c = size - 7
        for dy in range(-2, 3):
            for dx in range(-2, 3):
                put(c + dx, c + dy, max(abs(dx), abs(dy)) != 1)

    def put_format(mask):
        d = (1 << 3) | mask
        rem = d
        for _ in range(10):
            rem = (rem << 1) ^ ((rem >> 9) * 0x537)
        f = ((d << 10) | rem) ^ 0x5412
        bit = lambda i: (f >> i) & 1 == 1
        for i in range(6):
            put(8, i, bit(i))
        put(8, 7, bit(6))
        put(8, 8, bit(7))
        put(7, 8, bit(8))
        for i in range(9, 15):
            put(14 - i, 8, bit(i))
        for i in range(8):
            put(size - 1 - i, 8, bit(i))
        for i in range(8, 15):
            put(8, size - 15 + i, bit(i))
        put(8, size - 8, True)

    put_format(0)
    i, right = 0, size - 1
    while right >= 1:
        if right == 6:
            right = 5
        for vert in range(size):
            for j in range(2):
                x = right - j
                y = size - 1 - vert if ((right + 1) & 2) == 0 else vert
                if not fixed[y][x] and i < len(words) * 8:
                    mod[y][x] = (words[i >> 3] >> (7 - (i & 7))) & 1 == 1
                    i += 1
        right -= 2
    masks = (lambda x, y: (x + y) % 2 == 0, lambda x, y: y % 2 == 0, lambda x, y: x % 3 == 0, lambda x, y: (x + y) % 3 == 0,
             lambda x, y: (x // 3 + y // 2) % 2 == 0, lambda x, y: x * y % 2 + x * y % 3 == 0,
             lambda x, y: (x * y % 2 + x * y % 3) % 2 == 0, lambda x, y: ((x + y) % 2 + x * y % 3) % 2 == 0)

    def masked(k):
        return [[mod[y][x] != (masks[k](x, y) and not fixed[y][x]) for x in range(size)] for y in range(size)]

    def penalty(m):
        score = 0
        for lines in (m, list(zip(*m))):
            for line in lines:
                run = 1
                for a, b in zip(line, line[1:]):
                    run = run + 1 if a == b else 1
                    if run == 5:
                        score += 3
                    elif run > 5:
                        score += 1
        for y in range(size - 1):
            for x in range(size - 1):
                if m[y][x] == m[y][x + 1] == m[y + 1][x] == m[y + 1][x + 1]:
                    score += 3
        return score

    best = min(range(8), key=lambda k: penalty(masked(k)))
    put_format(best)
    return masked(best)


def qr_svg(text):
    m = qr_matrix(text)
    n = len(m) + 8  # four quiet modules on each side
    d = "".join("M%d %dh1v1h-1z" % (x + 4, y + 4) for y, row in enumerate(m) for x, dark in enumerate(row) if dark)
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges">'
            '<rect width="%d" height="%d" fill="#fff"/><path d="%s" fill="#000"/></svg>' % (n, n, n, n, d))


_icons = collections.OrderedDict()


def app_icon(size, bg, fg):
    """The two discs of the logo as a PNG, in the colours of the theme, for "install as an app"."""
    key = (size, bg, fg)
    if key in _icons:
        _icons.move_to_end(key)
        return _icons[key]
    rgb = lambda c: tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))
    b, f = rgb(bg), rgb(fg)
    mix = lambda a, c, t: tuple(int(round(a[i] + (c[i] - a[i]) * t)) for i in range(3))
    discs = ((0.36 * size, 0.62 * size, 0.22 * size, 0.45), (0.57 * size, 0.45 * size, 0.29 * size, 1.0))
    back = bytes(b) * size
    rows = []
    for y in range(size):
        if not any(abs(y - cy) <= r + 1 for _, cy, r, _ in discs):
            rows.append(b"\x00" + back)
            continue
        line = bytearray(back)
        for x in range(size):
            col = b
            for cx, cy, r, alpha in discs:
                cover = r - ((x - cx) ** 2 + (y - cy) ** 2) ** 0.5 + 0.5
                if cover > 0:
                    col = mix(col, f, alpha * min(1.0, cover))
            if col is not b:
                line[x * 3:x * 3 + 3] = bytes(col)
        rows.append(b"\x00" + bytes(line))

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b""))
    if len(_icons) >= 32:
        _icons.popitem(last=False)
    _icons[key] = png
    return png


# ----------------------------------------------------------------------------
# HTTP plumbing
# ----------------------------------------------------------------------------
# ROUTES lives in l1oid.config


# PUBLIC_PAGES lives in l1oid.config  # path prefix -> an HTML file of an extra, served without signing in (its own API decides what it shows)
# AUTH_HOOKS lives in l1oid.config  # functions(handler, path) -> a user row or None: another way in, for a few routes


def route(method, pattern, auth=True):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn, auth))
        return fn
    return deco


MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2",
        ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".txt": "text/plain; charset=utf-8",
        ".webmanifest": "application/manifest+json", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
        ".webp": "image/webp", ".md": "text/markdown; charset=utf-8"}

_GZIP_EXT = {".js", ".css", ".html", ".svg", ".json", ".md", ".webmanifest", ".txt"}
_STATIC_CACHE = {}
_STATIC_LOCK = threading.Lock()

CSP = ("default-src 'self'; media-src 'self' blob:; img-src 'self' data: blob: https://i.ytimg.com; style-src 'self' 'unsafe-inline'; script-src 'self'; "
       "frame-src https://www.youtube-nocookie.com https://www.youtube.com; "
       "connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

LOCAL_ADDRS = ("127.0.0.1", "::1", "::ffff:127.0.0.1")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "L1oid"
    sys_version = ""
    timeout = 300

    def setup(self):
        try:
            self.request.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        if isinstance(self.request, ssl.SSLSocket):
            self.request.settimeout(15)
            self.request.do_handshake()
        super().setup()

    def log_message(self, fmt, *args):
        if CFG["verbose"]:
            sys.stderr.write("%s  %s\n" % (self.client_address[0], fmt % args))

    # -- request helpers --
    @property
    def is_local(self):
        return self.client_address[0] in LOCAL_ADDRS

    def host_ok(self):
        host = self.headers.get("Host", "")
        name = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        name = name.strip("[]").lower()
        if name in CFG["hosts"]:
            return True
        try:
            ipaddress.ip_address(name)
            return True
        except ValueError:
            return False

    def origin_ok(self):
        origin = self.headers.get("Origin")
        if not origin or origin == "null":
            return origin is None
        scheme = "https" if CFG["https"] else "http"
        return origin == "%s://%s" % (scheme, self.headers.get("Host", ""))

    def read_body(self, limit):
        self._body_read = True
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n > limit:
            self.close_connection = True
            raise ApiError(413, "That's too large to send.")
        return self.rfile.read(n) if n > 0 else b""

    def read_json(self, limit=MAX_JSON):
        raw = self.read_body(limit)
        if not raw:
            return {}
        try:
            v = json.loads(raw)
        except ValueError:
            raise ApiError(400, "Malformed request.")
        if not isinstance(v, dict):
            raise ApiError(400, "Malformed request.")
        return v

    def session_user(self):
        raw = self.headers.get("Cookie", "")
        tok = None
        for part in raw.split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE:
                tok = v
        if not tok:
            return None
        r = db().execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?",
                         (token_hash(tok), now())).fetchone()
        if r and not self.is_local and not r["pw"]:
            return None  # password-less accounts never work from another device
        self._token = tok
        return r

    # -- response helpers --
    def common_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", getattr(self, "csp", None) or CSP)

    def _drain_unread(self):
        """Prevent HTTP/1.1 keep-alive corruption if a handler didn't read a request body."""
        if getattr(self, "_body_read", False):
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0:
            return
        self._body_read = True
        if n <= 8192 and not self.close_connection:
            try:
                self.rfile.read(n)
                return
            except OSError:
                pass
        self.close_connection = True

    def send_bytes(self, status, body, ctype, extra=None):
        self._drain_unread()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.common_headers()
        hdrs = dict(extra or {})
        if self.close_connection and not any(k.lower() == "connection" for k in hdrs):
            hdrs["Connection"] = "close"
        for k, v in hdrs.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def finish(self):
        try:
            super().finish()
        finally:
            SHIELD_META.pop(threading.get_ident(), None)
            db_close()

    def send_json(self, obj, status=200, extra=None):
        h = {"Cache-Control": "no-store"}
        h.update(extra or {})
        self.send_bytes(status, json.dumps(obj).encode(), "application/json", h)

    def cookie_header(self, tok, max_age):
        c = "%s=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=%d" % (COOKIE, tok, max_age)
        return c + "; Secure" if CFG["https"] else c

    def start_stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Transfer-Encoding", "chunked")
        self.common_headers()
        self.end_headers()

    def emit(self, obj):
        data = json.dumps(obj).encode() + b"\n"
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
        self.wfile.flush()

    def end_stream(self):
        try:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except OSError:
            self.close_connection = True

    # -- dispatch --
    def handle_any(self):
        self.csp = None
        self._body_read = False
        try:
            if not self.host_ok():
                self.close_connection = True
                return self.send_json({"error": "Unrecognised host name."}, 403)
            path = urllib.parse.urlsplit(self.path).path
            self.query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(self.path).query))
            if not path.startswith("/api/"):
                if self.command not in ("GET", "HEAD"):
                    self.close_connection = True
                    return self.send_json({"error": "Not found."}, 404)
                icon = re.match(r"^/icon-(192|512)\.png$", path)
                if icon or path == "/manifest.webmanifest":
                    def colour(key, default):
                        v = self.query.get(key, "")
                        return "#" + v.lower() if re.match(r"^[0-9a-fA-F]{6}$", v) else default
                    bg, fg = colour("bg", "#16141f"), colour("fg", "#f2b84b")
                    if icon:
                        return self.send_bytes(200, app_icon(int(icon.group(1)), bg, fg), "image/png",
                                               {"Cache-Control": "public, max-age=86400"})
                    q = "?bg=%s&fg=%s" % (bg[1:], fg[1:])
                    manifest = {"name": CFG["name"], "short_name": CFG["name"][:12], "start_url": "/", "scope": "/",
                                "display": "standalone", "background_color": bg, "theme_color": bg,
                                "icons": [{"src": "/icon-%d.png%s" % (n, q), "sizes": "%dx%d" % (n, n), "type": "image/png",
                                           "purpose": "any maskable"} for n in (192, 512)]}
                    return self.send_bytes(200, json.dumps(manifest).encode(), "application/manifest+json",
                                           {"Cache-Control": "no-cache"})
                for pre, page in PUBLIC_PAGES.items():  # a page an extra opens to anyone with its link (a flow's mini-app)
                    if path.startswith(pre) and os.path.isfile(page):
                        with open(page, "rb") as f:
                            return self.send_bytes(200, f.read(), "text/html; charset=utf-8", {"Cache-Control": "no-cache"})
                return self.serve_static(path)
            if self.command not in ("GET", "HEAD") and not self.origin_ok():
                self.close_connection = True
                return self.send_json({"error": "Cross-site request blocked."}, 403)
            for method, rx, fn, auth in ROUTES:
                m = rx.match(path)
                if m and (method == self.command or (method == "GET" and self.command == "HEAD")):
                    self.user = self.session_user()
                    if auth and not self.user:
                        for hook in AUTH_HOOKS:
                            try:
                                self.user = hook(self, path)
                            except Exception:  # a broken extra lets nobody in
                                self.user = None
                            if self.user:
                                break
                    if auth and not self.user:
                        self.close_connection = True
                        return self.send_json({"error": "Sign in first.", "auth": True}, 401)
                    return fn(self, **m.groupdict())
            self.close_connection = True
            self.send_json({"error": "Not found."}, 404)
        except ApiError as e:
            self.safe_error(e.status, e.message)
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            self.close_connection = True
        except Exception as e:  # keep the server alive whatever happens
            if CFG["verbose"]:
                import traceback
                traceback.print_exc()
            self.safe_error(500, "Something went wrong on the server: %s" % e)

    def safe_error(self, status, message):
        try:
            self.close_connection = True
            self.send_json({"error": message}, status, {"Connection": "close"})
        except Exception:
            pass

    do_GET = do_POST = do_PATCH = do_DELETE = do_PUT = do_HEAD = handle_any

    def serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        base, user_font = WEB_DIR, False
        if path.startswith("/user-fonts/"):  # font files you dropped into ./fonts
            base, path, user_font = FONTS_DIR, urllib.parse.unquote(path[len("/user-fonts"):]), True
        elif path.startswith("/extras/"):  # the browser half of an extra (built-in or data/tools)
            rel = path[len("/extras"):]
            if os.path.splitext(rel)[1].lower() not in (".js", ".css", ".svg", ".json", ".png", ".webp") or "\x00" in rel:
                return self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
            for cand_base in (EXTRAS_DIR, cfg.USER_TOOLS_DIR):
                cand = os.path.realpath(os.path.join(cand_base, rel.lstrip("/")))
                if cand.startswith(os.path.realpath(cand_base) + os.sep) and os.path.isfile(cand):
                    base, path = cand_base, rel
                    break
            else:
                return self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
        if "\x00" in path:
            return self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
        full = os.path.realpath(os.path.join(base, path.lstrip("/")))
        if not full.startswith(os.path.realpath(base) + os.sep) or not os.path.isfile(full):
            return self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
        ext = os.path.splitext(full)[1].lower()
        if user_font and ext not in FONT_EXT:
            return self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
        st = os.stat(full)
        etag = f'W/"{st.st_mtime_ns:x}-{st.st_size:x}"'
        cache = "private, max-age=3600" if user_font else (
            "public, max-age=31536000, immutable" if ext == ".woff2" else "no-cache")
        if (self.headers.get("If-None-Match") or "").strip() == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache)
            self.common_headers()
            self.end_headers()
            return
        ctype = MIME.get(ext, "application/octet-stream")
        with _STATIC_LOCK:
            cached = _STATIC_CACHE.get(full)
        if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            _, _, body, gz_body = cached
        else:
            with open(full, "rb") as f:
                body = f.read()
            gz_body = gzip.compress(body, compresslevel=6) if (ext in _GZIP_EXT and len(body) >= 1024) else None
            with _STATIC_LOCK:
                if len(_STATIC_CACHE) >= 128:
                    for old_k in list(_STATIC_CACHE)[:64]:
                        _STATIC_CACHE.pop(old_k, None)
                _STATIC_CACHE[full] = (st.st_mtime_ns, st.st_size, body, gz_body)
        if gz_body is not None and "gzip" in (self.headers.get("Accept-Encoding") or "").lower():
            self.send_bytes(200, gz_body, ctype, {"Cache-Control": cache, "ETag": etag, "Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
        else:
            hdrs = {"Cache-Control": cache, "ETag": etag}
            if gz_body is not None:
                hdrs["Vary"] = "Accept-Encoding"
            self.send_bytes(200, body, ctype, hdrs)


# ----------------------------------------------------------------------------
# Extras: optional pieces in extras/<name>/, each one removable by deleting its folder.
#   extra.json   {"id", "label", "icon", "order", "blurb", "sidebar", "top", "wide", "hub", "settings", "global"}: how it
#                shows in the app ("settings": its page is a tab of Settings; "global": its global.js starts with the app)
#   page.js      the page, an ES module with render(main, ctx)
#   server.py    optional: setup(api) adds its own routes under /api/x/<id>/
# ----------------------------------------------------------------------------
EXTRAS = []
SHUTDOWN_HOOKS = []


def notify_desktop(title, text=""):
    """Best-effort desktop notification (reaped in a helper thread, immune to flag injection)."""
    if sys.platform == "darwin":
        try:
            subprocess.Popen(["osascript", "-e", f'display notification {json.dumps(str(body)[:200])} with title {json.dumps(str(title)[:80])}'],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass
        return
    exe = shutil.which("notify-send")
    if not exe:
        return

    def go():
        try:
            subprocess.run([exe, "-a", CFG["name"], "--", clean_str(title, 120) or CFG["name"], clean_str(text, 400)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
        except (OSError, subprocess.SubprocessError):
            pass
    threading.Thread(target=go, daemon=True, name="notify").start()


def run_shutdown_hooks():
    for fn in list(SHUTDOWN_HOOKS):
        try:
            fn()
        except Exception:
            pass
    SHUTDOWN_HOOKS.clear()


atexit.register(run_shutdown_hooks)


def _check_public_host(url):
    import ipaddress
    import socket
    u = urllib.parse.urlsplit(url or "")
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ApiError(400, "Enter a valid http:// or https:// URL.")
    host = u.hostname.strip("[]")
    if host.lower() in ("localhost", "localhost.localdomain"):
        raise ApiError(400, "Private or local network URLs cannot be fetched.")
    try:
        infos = socket.getaddrinfo(host, u.port or (443 if u.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except OSError:
        raise ApiError(400, f"Could not resolve host “{host}”.")
    if not infos:
        raise ApiError(400, f"Could not resolve host “{host}”.")
    for info in infos:
        ip_s = info[4][0].split("%")[0]
        try:
            ip = ipaddress.ip_address(ip_s)
        except ValueError:
            continue
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
            raise ApiError(400, "Private or local network URLs cannot be fetched.")
    return u


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_public_host(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class _UrlText(html.parser.HTMLParser):
    _SKIP = {"script", "style", "noscript", "svg", "nav", "footer", "header", "form"}
    _BLOCK = {"p", "br", "div", "li", "h1", "h2", "h3", "h4", "tr", "article", "section", "blockquote", "pre"}

    def __init__(self):
        super().__init__()
        self.skip = 0
        self.in_title = False
        self.title = []
        self.parts = []

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in self._SKIP:
            self.skip += 1
        elif t == "title":
            self.in_title = True
        elif t in self._BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in self._SKIP and self.skip > 0:
            self.skip -= 1
        elif t == "title":
            self.in_title = False
        elif t in self._BLOCK:
            self.parts.append("\n")

    def handle_data(self, data):
        if self.in_title and not self.skip:
            self.title.append(data)
        elif not self.skip:
            self.parts.append(data)


def read_url_text(url):
    """Fetch a public URL safely (SSRF-checked) and extract clean readable text."""
    url = clean_str(url, 2000).strip()
    u = _check_public_host(url)
    opener = urllib.request.build_opener(_SafeRedirect())
    req = urllib.request.Request(url, headers={"User-Agent": f"L1oid/{VERSION}"})
    try:
        with opener.open(req, timeout=15) as r:
            ctype = (r.headers.get("Content-Type") or "").lower()
            if ctype and not any(x in ctype for x in ("text/", "html", "xml", "json")):
                raise ApiError(400, f"Unsupported content type ({ctype.split(';')[0]}).")
            raw = r.read(3 * 1024 * 1024)
            charset = r.headers.get_content_charset() or "utf-8"
            final_url = r.geturl() or url
    except ApiError:
        raise
    except Exception as e:
        raise ApiError(502, f"Could not fetch that URL ({e}).")
    txt_raw = raw.decode(charset, "replace")
    if "html" in ctype or "<html" in txt_raw[:500].lower():
        p = _UrlText()
        p.feed(txt_raw)
        p.close()
        title = re.sub(r"\s+", " ", "".join(p.title)).strip() or u.hostname
        lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in "".join(p.parts).splitlines()]
        clean = "\n".join(ln for ln in lines if ln)
    else:
        title = u.path.rsplit("/", 1)[-1] or u.hostname
        clean = txt_raw.strip()
    clean = clean[:60000]
    return {"url": final_url, "title": title[:120], "text": clean, "chars": len(clean)}


@route("POST", "/api/url/read")
def api_url_read(h):
    b = h.read_json()
    h.send_json(read_url_text(b.get("url")))


def bg_yield(timeout=15.0):
    """Pause background work briefly while an interactive chat reply is actively streaming."""
    deadline = time.time() + float(timeout)
    while time.time() < deadline:
        with ACTIVE_LOCK:
            busy = bool(ACTIVE)
        if not busy:
            return
        time.sleep(0.25)


_HW_CACHE = {"ts": 0.0, "val": None}


def hardware_status():
    """Lightweight stdlib cross-platform hardware telemetry (cached for 15s)."""
    now_t = time.time()
    if _HW_CACHE["val"] is not None and now_t - _HW_CACHE["ts"] < 15.0:
        return dict(_HW_CACHE["val"])
    res = {"ram_total_gb": total_ram_gb() or None, "ram_avail_gb": None, "cpu_temp_c": None, "on_battery": None}
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/meminfo", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("MemAvailable:"):
                        res["ram_avail_gb"] = round(int(line.split()[1]) / (1024 * 1024), 1)
                        break
        except (OSError, ValueError, IndexError):
            pass
    _HW_CACHE["ts"] = now_t
    _HW_CACHE["val"] = res
    return dict(res)


def _collect_jobs(user_id=None):
    jobs = []
    with ACTIVE_LOCK:
        for cid in list(ACTIVE):
            jobs.append({"id": f"chat:{cid}", "extra": "chat", "label": "Chat reply", "status": "Generating…",
                         "progress": None, "can_cancel": True, "_cancel": lambda c=cid: stop_generation(c)})
    for full, dj in list(DIGESTS.items()):
        tot = max(1, int(dj.get("total") or 1))
        done = int(dj.get("done") or 0)
        if not dj.get("error") and done < tot:
            jobs.append({"id": f"digest:{os.path.basename(full)}", "extra": "library",
                         "label": f"Reading {os.path.basename(full)}", "status": f"{done}/{tot}",
                         "progress": round(done / tot, 2), "can_cancel": False})
    for fn in list(JOBS_PROVIDERS):
        try:
            for item in (fn(user_id) or []):
                if isinstance(item, dict) and item.get("id"):
                    jobs.append(item)
        except Exception:
            pass
    return jobs


@route("GET", "/api/jobs")
def api_jobs_get(h):
    raw = _collect_jobs(h.user["id"])
    out = [{k: v for k, v in j.items() if not k.startswith("_")} for j in raw]
    h.send_json({"jobs": out, "hw": hardware_status()})


@route("POST", r"/api/jobs/(?P<jid>[^/]+)/cancel")
def api_jobs_cancel(h, jid):
    h.read_body(1024)
    jid = urllib.parse.unquote(jid)
    for j in _collect_jobs(h.user["id"]):
        if j.get("id") == jid and callable(j.get("_cancel")):
            try:
                j["_cancel"]()
                return h.send_json({"ok": True})
            except Exception as e:
                raise ApiError(500, str(e))
    raise ApiError(404, "Job not found or cannot be cancelled.")



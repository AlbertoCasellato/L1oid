"""Core configuration, constants, shared mutable state, and cross-platform OS helpers."""
import ctypes
import os
import re
import subprocess
import sys
import threading

APP_ID = "l1oid"
DEFAULT_NAME = "L1øıd"
VERSION = "2026.12.27"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, "web")
EXTRAS_DIR = os.path.join(ROOT, "extras")
COMMUNITY_DIR = os.path.join(ROOT, "community-tools")
DEFAULT_HUB_URL = "https://raw.githubusercontent.com/AlbertoCasellato/L1oid/main/community-tools/registry.json"

DATA_DIR = os.path.join(ROOT, "data")
USER_TOOLS_DIR = os.path.join(DATA_DIR, "tools")
DB_PATH = ""
FILES_DIR = ""

THEMES_DIR = os.path.join(ROOT, "themes")
FONTS_DIR = os.path.join(ROOT, "fonts")
LIBRARY_DIR = os.path.join(ROOT, "files")
LIBRARY_TEXT = {
    ".txt", ".md", ".markdown", ".rst", ".tex", ".csv", ".tsv", ".json", ".yaml",
    ".yml", ".toml", ".ini", ".log", ".py", ".ipynb", ".js", ".ts", ".html", ".css",
    ".c", ".cpp", ".h", ".java", ".rs", ".go", ".sh", ".r", ".m", ".f90",
}

TOOL_SAFE_EXT = {".json", ".py", ".js", ".css", ".html", ".txt", ".md", ".svg"}
TOOL_BINARY_EXT = {".npz", ".png", ".jpg", ".jpeg", ".webp"}
MAX_TOOL_BUNDLE = 2 * 1024 * 1024

KEEP_ALIVE = {"1m", "5m", "15m", "1h", "-1"}
THINK_ROOM = 3072

COOKIE = "l1oid_session"
SESSION_DAYS = 30
MAX_JSON = 12 * 1024 * 1024
MAX_IMAGE = 10 * 1024 * 1024
MAX_ATTACH_TOTAL = 4 * 1024 * 1024
MAX_PDF = 60 * 1024 * 1024
MAX_PDF_TEXT = 1500 * 1024
MAX_FONT = 12 * 1024 * 1024
MAX_IMPORT = 200 * 1024 * 1024
TRASH_DAYS = 3

THEME_KEYS = (
    "bg", "panel", "surface", "raise", "line", "text", "dim", "accent",
    "on-accent", "user", "on-user", "em", "danger", "ok", "code",
)
BUILTIN_THEMES = {"l1oid-dark", "l1oid-light"}
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")

CFG = {
    "lan": False,
    "lan_cli": False,
    "https": False,
    "port": 4747,
    "ollama_cli": None,
    "verbose": False,
    "hosts": set(),
    "name": DEFAULT_NAME,
}

# Shared registries mutated at startup by route decorators and extras
ROUTES = []
PUBLIC_PAGES = {}
AUTH_HOOKS = []
CHAT_HOOKS = []
CONTEXT_HOOKS = []
CLOUD_HOOKS = []
JOBS_PROVIDERS = []
SEARCH_PROVIDERS = []
SHUTDOWN_HOOKS = []
EXTRAS = []
ACTIVE = {}
ACTIVE_LOCK = threading.Lock()


def route(method, pattern, auth=True):
    """Register an HTTP route handler against the shared ROUTES table."""
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn, auth))
        return fn
    return deco


def safe_chmod(path, mode):
    """Best-effort chmod that silently ignores unsupported filesystems/OSes (e.g. Windows)."""
    try:
        os.chmod(path, mode)
    except (OSError, NotImplementedError):
        pass


def physical_cores():
    """Return physical CPU core count across Linux, macOS, and Windows."""
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/cpuinfo", encoding="utf-8") as f:
                pairs = set()
                phys = core = None
                for line in f:
                    if line.startswith("physical id"):
                        phys = line.split(":", 1)[1].strip()
                    elif line.startswith("core id"):
                        core = line.split(":", 1)[1].strip()
                    elif not line.strip() and phys is not None and core is not None:
                        pairs.add((phys, core))
                        phys = core = None
                if pairs:
                    return len(pairs)
        except OSError:
            pass
    elif sys.platform == "darwin":
        try:
            out = subprocess.check_output(["sysctl", "-n", "hw.physicalcpu"], timeout=2)
            val = int(out.strip())
            if val > 0:
                return val
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return max(1, (os.cpu_count() or 2) // 2)


def total_ram_gb():
    """Return total system RAM in GiB across Linux, macOS, and Windows (0.0 if unknown)."""
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/meminfo", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("MemTotal:"):
                        return round(int(line.split()[1]) / (1024 * 1024), 1)
        except (OSError, ValueError, IndexError):
            pass
    elif sys.platform == "darwin":
        try:
            out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], timeout=2)
            return round(int(out.strip()) / (1024 ** 3), 1)
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    elif sys.platform == "win32":
        try:
            class _MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = _MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024 ** 3), 1)
        except (OSError, AttributeError):
            pass
    return 0.0

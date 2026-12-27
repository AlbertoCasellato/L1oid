"""Server startup, TLS self-signed cert helper, LAN binding, and CLI entrypoint."""
import argparse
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
# startup
# ----------------------------------------------------------------------------
def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def ensure_cert(ip):
    crt, key = os.path.join(cfg.DATA_DIR, "cert.pem"), os.path.join(cfg.DATA_DIR, "key.pem")
    if os.path.isfile(crt) and os.path.isfile(key):
        return crt, key
    san = "subjectAltName=DNS:localhost,IP:127.0.0.1" + (",IP:%s" % ip if ip else "")
    try:
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
                        "-days", "3650", "-subj", "/CN=L1oid", "-addext", san],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        safe_chmod(key, 0o600)
    except (OSError, subprocess.CalledProcessError):
        sys.exit("--https needs the 'openssl' command to create a certificate (sudo apt install openssl).")
    return crt, key


def set_lan_url():
    ip = lan_ip() if CFG["lan"] else None
    CFG["lan_url"] = "%s://%s:%d" % ("https" if CFG["https"] else "http", ip, CFG["port"]) if ip else None


SERVER = {"httpd": None}
REBIND = threading.Event()


def make_server():
    httpd = Server(("0.0.0.0" if CFG["lan"] else "127.0.0.1", CFG["port"]), Handler)
    if CFG["https"]:
        crt, key = ensure_cert(lan_ip())
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True, do_handshake_on_connect=False)
    return httpd


REBIND_LOCK = threading.Lock()
REBIND_GEN = [0]


def rebind_soon():
    """Reopen the listening socket (this computer only <-> whole network) once the current answer has left."""
    with REBIND_LOCK:
        REBIND_GEN[0] += 1
        gen = REBIND_GEN[0]
        REBIND.set()

    def later():
        time.sleep(0.4)
        with REBIND_LOCK:
            if gen != REBIND_GEN[0]:
                return
            httpd = SERVER["httpd"]
        if httpd:
            httpd.shutdown()
    threading.Thread(target=later, daemon=True).start()


def already_running(scheme, port):
    try:
        if scheme == "https":
            conn = http.client.HTTPSConnection("localhost", port, timeout=3, context=ssl._create_unverified_context())
        else:
            conn = http.client.HTTPConnection("localhost", port, timeout=3)
        conn.request("GET", "/api/state")
        data = json.loads(conn.getresponse().read())
        conn.close()
        app = data.get("app", {})
        if app.get("id") == APP_ID or app.get("name") == DEFAULT_NAME:
            return app
        return None
    except Exception:
        return None


def reset_password(name):
    row = db().execute("SELECT * FROM users WHERE lower(name)=lower(?)", (name,)).fetchone()
    if not row:
        names = ", ".join(r["name"] for r in db().execute("SELECT name FROM users ORDER BY created")) or "(none)"
        sys.exit("No account is called “%s”. Accounts: %s" % (name, names))
    db().execute("UPDATE users SET pw=NULL WHERE id=?", (row["id"],))
    db().execute("DELETE FROM sessions WHERE user_id=?", (row["id"],))
    print("The password of “%s” has been removed. Open the app on this computer and set a new one in Settings." % row["name"])


def main():
    ap = argparse.ArgumentParser(description="L1øıd: a calm, private local web UI for Ollama.")
    ap.add_argument("--port", type=int, default=int(os.environ.get("L1OID_PORT", 4747)), help="port to listen on (default 4747)")
    ap.add_argument("--lan", action="store_true", help="allow phones and other computers on your network to connect "
                                                       "(only password-protected accounts can sign in from them). "
                                                       "The same switch is in Settings.")
    ap.add_argument("--local", action="store_true", help="this computer only, even if network access was switched on in Settings")
    ap.add_argument("--https", action="store_true", help="serve over HTTPS with a self-signed certificate "
                                                         "(recommended with network access on networks you don't fully trust)")
    ap.add_argument("--ollama", metavar="URL", help="Ollama address (default http://127.0.0.1:11434 or $OLLAMA_HOST)")
    ap.add_argument("--data", metavar="DIR", help="where to keep accounts and chats (default ./data)")
    ap.add_argument("--allow-host", action="append", default=[], metavar="NAME",
                    help="extra host name this server may be reached by (e.g. mypc.lan)")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser automatically")
    ap.add_argument("--reset-password", metavar="ACCOUNT", help="remove the password of an account you are locked out of, then exit")
    ap.add_argument("--erase-all-data", action="store_true", help="delete every account, chat, model and picture, then exit")
    ap.add_argument("--verbose", action="store_true", help="log every request")
    a = ap.parse_args()

    if a.data:
        cfg.DATA_DIR = os.path.abspath(a.data)
    CFG.update(https=a.https, port=a.port, ollama_cli=a.ollama, verbose=a.verbose, lan_cli=a.lan)
    hostname = socket.gethostname().lower()
    CFG["hosts"] = {"localhost", hostname, hostname + ".local", hostname + ".lan", hostname + ".home"}
    CFG["hosts"].update(x.lower() for x in a.allow_host)
    for stream in (sys.stdout, sys.stderr):  # a name like L1øıd must never stop the app in a terminal that is not UTF-8
        try:
            stream.reconfigure(errors="backslashreplace")
        except (AttributeError, ValueError):
            pass
    init_storage()
    load_extras()
    name = CFG["name"]
    if a.reset_password:
        return reset_password(a.reset_password)
    if a.erase_all_data:
        n = db().execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]
        print("This deletes all %d account(s) with their chats, models and pictures from %s" % (n, cfg.DATA_DIR))
        if input("Type ERASE to go ahead: ").strip() != "ERASE":
            return print("Nothing was deleted.")
        erase_all_data()
        return print("Done. The app is as new.")

    CFG["lan"] = a.lan or (bool(kv_get("lan")) and not a.local)
    set_lan_url()
    scheme = "https" if a.https else "http"
    try:
        httpd = make_server()
    except OSError as e:
        running = already_running(scheme, a.port)
        if running:
            url = "%s://localhost:%d" % (scheme, a.port)
            other_dir = running.get("data_dir")
            if other_dir and os.path.abspath(other_dir) != os.path.abspath(cfg.DATA_DIR):
                print("%s is already running at %s — using a DIFFERENT data folder:" % (name, url))
                print("  Running: %s" % other_dir)
                print("  Yours:   %s" % os.path.abspath(cfg.DATA_DIR))
                print("Stop the other server first, or run this copy on another port: python3 server.py --port %d" % (a.port + 1))
                return
            print("%s is already running at %s" % (name, url))
            if not a.no_browser:
                webbrowser.open(url)
            return
        sys.exit("Can't use port %d (%s). Try another one, for example: --port %d" % (a.port, e.strerror, a.port + 1))

    def network_lines():
        if not CFG["lan"]:
            return
        print("  On your network:    %s" % (CFG.get("lan_url") or "(no network address found)"))
        print("                      Only accounts with a password can sign in from other devices.")
        if not CFG["https"]:
            print("                      Traffic is not encrypted: use this on your own Wi-Fi, or add --https.")

    local_url = "%s://localhost:%d" % (scheme, a.port)
    print()
    print("  %s %s is running" % (name, VERSION))
    print("  On this computer:   %s" % local_url)
    network_lines()
    print("  Ollama:             %s" % ollama_url())
    print("  Data folder:        %s" % cfg.DATA_DIR)
    print("  Press Ctrl+C to stop.")
    print()
    if not a.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(local_url)).start()
    def _on_sigterm(_signum, _frame):
        srv = SERVER.get("httpd")
        if srv is not None:
            threading.Thread(target=srv.shutdown, daemon=True).start()

    try:
        if hasattr(signal, "SIGTERM"):
            signal.signal(signal.SIGTERM, _on_sigterm)
    except (ValueError, OSError):
        pass

    try:
        while True:
            SERVER["httpd"] = httpd
            httpd.serve_forever()
            httpd.server_close()
            if not REBIND.is_set():
                break
            REBIND.clear()
            for _ in range(40):  # the old socket needs a moment to let go of the port
                try:
                    httpd = make_server()
                    break
                except OSError:
                    time.sleep(0.25)
            else:
                CFG["lan"] = not CFG["lan"]
                set_lan_url()
                httpd = make_server()
            if CFG["lan"]:
                print("  Network access switched on.")
                network_lines()
            else:
                print("  Network access switched off: this computer only.")
    except KeyboardInterrupt:
        print("\n  Stopped.")
        httpd.server_close()
    finally:
        run_shutdown_hooks()


if __name__ == "__main__":
    main()

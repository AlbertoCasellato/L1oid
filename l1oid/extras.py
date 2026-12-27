"""Built-in extras loader and .l1oid-tool bundle import/export/hub routes."""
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

def _extra_api():
    import types
    return types.SimpleNamespace(
        route=route, ApiError=ApiError, ollama_json=ollama_json, ollama_url=ollama_url, kv_get=kv_get, kv_set=kv_set,
        clean_str=clean_str, db=db, now=now, new_id=new_id, model_thinks=model_thinks, model_caps=model_caps,
        THINK_RE=THINK_RE, DATA_DIR=cfg.DATA_DIR, EXTRAS_DIR=EXTRAS_DIR, THEMES_DIR=THEMES_DIR,
        USER_TOOLS_DIR=cfg.USER_TOOLS_DIR, clean_persona=clean_persona,
        persona_out=persona_out, extras=EXTRAS, unreachable_msg=unreachable_msg, clamp=clamp,
        persona_prompt=persona_prompt, VERSION=VERSION, ollama_conn=ollama_conn,
        with_threads=with_threads, add_context=CONTEXT_HOOKS.append, convert_pdf=convert_pdf,
        pdf_tools=pdf_tools, tool_env=tool_env,
        weather=weather_get, about=about_get, public_page=PUBLIC_PAGES.__setitem__,
        lan_url=lambda: CFG.get("lan_url") if CFG.get("lan") else None, port=lambda: CFG["port"],
        auth_hook=AUTH_HOOKS.append, https=lambda: CFG["https"], app_name=lambda: CFG["name"],
        lan_state=lambda: {"lan": CFG["lan"], "locked": CFG["lan_cli"], "url": CFG.get("lan_url")},
        token_hash=token_hash, training_of=training_of, cloud_cfg=cloud_cfg,
        cloud_split=cloud_split, is_cloud=is_cloud, ollama_direct=ollama_direct,
        cloud_save=cloud_save, on_shutdown=SHUTDOWN_HOOKS.append, notify=notify_desktop,
        add_cloud_hook=CLOUD_HOOKS.append, read_url_text=read_url_text,
        add_jobs_provider=JOBS_PROVIDERS.append, bg_yield=bg_yield,
        add_search_provider=SEARCH_PROVIDERS.append,
        add_chat_hook=CHAT_HOOKS.append, get_chat=get_chat, chat_out=chat_out, chat_full=chat_full,
        chat_messages=chat_messages, add_message=add_message, message_out=message_out,
        get_persona=get_persona, chat_persona=chat_persona, fill_placeholders=fill_placeholders,
        build_messages=build_messages, compose_system=compose_system, reply_request=reply_request,
        prompt_text=prompt_text, CFG=CFG, MAX_JSON=MAX_JSON, ACTIVE=ACTIVE, KEEP_ALIVE=KEEP_ALIVE,
        file_path=file_path, clean_overrides=clean_overrides, clean_params=clean_params,
        clean_examples=clean_examples, tx=tx, ROOT=ROOT, safe_name=safe_name,
        exclusive=exclusive, run_once=run_once, finish_once=finish_once, _when=_when,
    )


def _load_one_extra(root_dir, name, source, api):
    import importlib.util
    folder = os.path.join(root_dir, name)
    try:
        with open(os.path.join(folder, "extra.json"), encoding="utf-8") as f:
            info = json.load(f)
    except (OSError, ValueError):
        return False
    if not isinstance(info, dict) or not re.match(r"^[a-z][a-z0-9-]{0,30}$", str(info.get("id", ""))) or info["id"] != name:
        return False
    r_len, c_len, ch_len, ct_len, a_len, s_len, p_keys = len(ROUTES), len(CONTEXT_HOOKS), len(CLOUD_HOOKS), len(CHAT_HOOKS), len(AUTH_HOOKS), len(SHUTDOWN_HOOKS), set(PUBLIC_PAGES)
    mod_name = "extra_" + name.replace("-", "_")
    has_server = os.path.isfile(os.path.join(folder, "server.py"))
    try:
        if has_server:
            spec = importlib.util.spec_from_file_location(mod_name, os.path.join(folder, "server.py"))
            mod = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = mod
            spec.loader.exec_module(mod)
            if hasattr(mod, "setup"):
                mod.setup(api)
    except Exception as e:  # a broken extra never stops the app
        del ROUTES[r_len:]
        del CONTEXT_HOOKS[c_len:]
        del CLOUD_HOOKS[ch_len:]
        del CHAT_HOOKS[ct_len:]
        del AUTH_HOOKS[a_len:]
        del SHUTDOWN_HOOKS[s_len:]
        for k in list(PUBLIC_PAGES):
            if k not in p_keys:
                PUBLIC_PAGES.pop(k, None)
        sys.modules.pop(mod_name, None)
        print("The extra %s could not be loaded: %s" % (name, e))
        return False
    EXTRAS.append({
        "id": name, "label": clean_str(info.get("label"), 30) or name, "icon": clean_str(info.get("icon"), 20) or "spark",
        "order": int(clamp(info.get("order"), -1000, 10000, 50)), "blurb": clean_str(info.get("blurb"), 200),
        "page": "/extras/%s/page.js" % name if os.path.isfile(os.path.join(folder, "page.js")) else None,
        "css": os.path.isfile(os.path.join(folder, "page.css")),
        "sidebar": bool(info.get("sidebar")), "wide": bool(info.get("wide")), "hub": bool(info.get("hub")),
        "top": bool(info.get("top")), "settings": bool(info.get("settings")), "global": bool(info.get("global")),
        "default_off": bool(info.get("default_off")), "source": source, "has_server": has_server,
    })
    return True


def _valid_tool_relpath(rel, allow_binary=False):
    if not isinstance(rel, str) or not rel or "\x00" in rel or "\\" in rel or rel.startswith("/"):
        return False
    parts = rel.split("/")
    if len(parts) > 4 or any(not p or p in (".", "..") or p.startswith(".") or p == "__pycache__" for p in parts):
        return False
    ext = os.path.splitext(parts[-1])[1].lower()
    return ext in (TOOL_BINARY_EXT if allow_binary else TOOL_SAFE_EXT)


def _install_tool_bundle(bundle, overwrite=False):
    if not isinstance(bundle, dict) or bundle.get("format") != "l1oid-tool":
        raise ApiError(400, "Invalid tool file: expected a .l1oid-tool bundle.")
    tid = str(bundle.get("id") or "").strip()
    if not re.match(r"^[a-z][a-z0-9-]{0,30}$", tid):
        raise ApiError(400, "Invalid tool id (lowercase letters, numbers, hyphens).")
    if os.path.isdir(os.path.join(EXTRAS_DIR, tid)):
        raise ApiError(400, f"“{tid}” is a built-in tool and cannot be overwritten.")
    files = bundle.get("files")
    if not isinstance(files, dict) or not files or len(files) > 40:
        raise ApiError(400, "Tool bundle must contain between 1 and 40 text files.")
    if "extra.json" not in files or not isinstance(files["extra.json"], str):
        raise ApiError(400, "Tool bundle is missing extra.json.")
    try:
        info = json.loads(files["extra.json"])
    except ValueError:
        raise ApiError(400, "extra.json inside the bundle is not valid JSON.")
    if not isinstance(info, dict) or info.get("id") != tid:
        raise ApiError(400, "extra.json id does not match the tool bundle id.")
    total_bytes = 0
    clean_files = {}
    for rel, content in files.items():
        if not _valid_tool_relpath(rel) or not isinstance(content, str):
            raise ApiError(400, f"Unsafe or unsupported file in tool bundle: {rel}")
        raw = content.encode("utf-8")
        total_bytes += len(raw)
        if len(raw) > 512 * 1024 or total_bytes > MAX_TOOL_BUNDLE:
            raise ApiError(400, "Tool bundle exceeds the 2 MB size limit.")
        clean_files[rel] = raw
    bin_files = bundle.get("binary_files")
    if bin_files is not None:
        if not isinstance(bin_files, dict) or len(clean_files) + len(bin_files) > 40:
            raise ApiError(400, "Tool bundle exceeds the 40-file limit.")
        for rel, b64 in bin_files.items():
            if not _valid_tool_relpath(rel, allow_binary=True) or not isinstance(b64, str) or rel in clean_files:
                raise ApiError(400, f"Unsafe or unsupported binary file in tool bundle: {rel}")
            try:
                raw = base64.b64decode(b64.encode("ascii"), validate=True)
            except Exception:
                raise ApiError(400, f"Corrupt binary file in tool bundle: {rel}")
            total_bytes += len(raw)
            if len(raw) > 512 * 1024 or total_bytes > MAX_TOOL_BUNDLE:
                raise ApiError(400, "Tool bundle exceeds the 2 MB size limit.")
            clean_files[rel] = raw
    os.makedirs(cfg.USER_TOOLS_DIR, exist_ok=True)
    target = os.path.join(cfg.USER_TOOLS_DIR, tid)
    if os.path.exists(target) and not overwrite:
        raise ApiError(409, f"Tool “{tid}” is already installed.")
    tmp_dir = os.path.join(cfg.USER_TOOLS_DIR, f".{tid}.{new_id(4)}")
    try:
        os.makedirs(tmp_dir, exist_ok=True)
        for rel, raw in clean_files.items():
            dest = os.path.join(tmp_dir, rel)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest, "wb") as f:
                f.write(raw)
        if os.path.exists(target):
            shutil.rmtree(target)
        os.replace(tmp_dir, target)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    return tid, info, "server.py" in clean_files


def _export_tool_bundle(tid):
    if not re.match(r"^[a-z][a-z0-9-]{0,30}$", tid):
        raise ApiError(400, "Invalid tool id.")
    folder = None
    for base in (EXTRAS_DIR, cfg.USER_TOOLS_DIR):
        cand = os.path.join(base, tid)
        if os.path.isfile(os.path.join(cand, "extra.json")):
            folder = cand
            break
    if not folder:
        raise ApiError(404, "Tool not found.")
    files = {}
    binary_files = {}
    total_bytes = 0
    for root, dirs, names in os.walk(folder):
        dirs[:] = [d for d in sorted(dirs) if d != "__pycache__" and not d.startswith(".")]
        for fn in sorted(names):
            if fn.startswith("."):
                continue
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, folder).replace(os.sep, "/")
            is_text = _valid_tool_relpath(rel)
            is_bin = not is_text and _valid_tool_relpath(rel, allow_binary=True)
            if not is_text and not is_bin:
                continue
            try:
                if os.path.getsize(full) > 512 * 1024:
                    continue
                if is_text:
                    with open(full, encoding="utf-8") as f:
                        txt = f.read()
                    size = len(txt.encode("utf-8"))
                else:
                    with open(full, "rb") as f:
                        raw = f.read()
                    size = len(raw)
                    txt = base64.b64encode(raw).decode("ascii")
            except (OSError, UnicodeDecodeError):
                continue
            total_bytes += size
            if total_bytes > MAX_TOOL_BUNDLE or len(files) + len(binary_files) >= 40:
                break
            if is_text:
                files[rel] = txt
            else:
                binary_files[rel] = txt
    meta = json.loads(files.get("extra.json", "{}"))
    out = {
        "format": "l1oid-tool",
        "version": 1,
        "app_version": VERSION,
        "id": tid,
        "meta": meta,
        "files": files,
    }
    if binary_files:
        out["binary_files"] = binary_files
    return out


def _unpack_dropped_tools():
    """Unpack any *.l1oid-tool files dropped into data/tools/ that are not unpacked yet."""
    if not os.path.isdir(cfg.USER_TOOLS_DIR):
        return
    for fn in sorted(os.listdir(cfg.USER_TOOLS_DIR)):
        if not fn.endswith(".l1oid-tool"):
            continue
        p = os.path.join(cfg.USER_TOOLS_DIR, fn)
        if not os.path.isfile(p):
            continue
        try:
            with open(p, encoding="utf-8") as f:
                bundle = json.load(f)
            tid = str((bundle or {}).get("id") or "").strip()
            if tid and not os.path.exists(os.path.join(cfg.USER_TOOLS_DIR, tid)) and not os.path.exists(os.path.join(EXTRAS_DIR, tid)):
                _install_tool_bundle(bundle, overwrite=False)
        except Exception as e:
            print("Could not unpack %s: %s" % (fn, e))


def load_extras():
    api = _extra_api()
    _unpack_dropped_tools()
    seen = set()
    if os.path.isdir(EXTRAS_DIR):
        for name in sorted(os.listdir(EXTRAS_DIR)):
            if os.path.isdir(os.path.join(EXTRAS_DIR, name)) and _load_one_extra(EXTRAS_DIR, name, "builtin", api):
                seen.add(name)
    if os.path.isdir(cfg.USER_TOOLS_DIR):
        for name in sorted(os.listdir(cfg.USER_TOOLS_DIR)):
            if name in seen or name.startswith(".") or not os.path.isdir(os.path.join(cfg.USER_TOOLS_DIR, name)):
                continue
            if _load_one_extra(cfg.USER_TOOLS_DIR, name, "user", api):
                seen.add(name)
    EXTRAS.sort(key=lambda e: (e["order"], e["id"]))


@route("GET", "/api/extras")
def api_extras(h):
    h.send_json({"extras": EXTRAS})


@route("GET", "/api/tools/(?P<tid>[\\w-]+)/export")
def api_tool_export(h, tid):
    if not h.is_local:
        raise ApiError(403, "Tool export is only available on this computer.")
    bundle = _export_tool_bundle(tid)
    raw = json.dumps(bundle, ensure_ascii=False, indent=2).encode("utf-8")
    h.send_bytes(200, raw, "application/json; charset=utf-8", {
        "Content-Disposition": f'attachment; filename="{tid}.l1oid-tool"',
    })


@route("POST", "/api/tools/import")
def api_tool_import(h):
    if not h.is_local:
        raise ApiError(403, "Installing tools is only available on this computer.")
    b = h.read_json()
    bundle = b.get("bundle") if isinstance(b.get("bundle"), dict) else b
    bfiles = bundle.get("files") if isinstance(bundle, dict) else None
    has_py = isinstance(bfiles, dict) and any(str(k).lower().endswith(".py") for k in bfiles)
    if has_py:
        raise ApiError(403, "Tools with Python code cannot be installed from the browser. Save the .l1oid-tool file and run `python3 cli.py install <file>.l1oid-tool` (or `python cli.py install <file>.l1oid-tool` on Windows) in your terminal, or copy it into data/tools/ and restart L1øıd.")
    had = any(x["id"] == str((bundle or {}).get("id") or "").strip() for x in EXTRAS)
    tid, info, has_server = _install_tool_bundle(bundle, overwrite=bool(b.get("overwrite")))
    restart_needed = had and has_server
    if not had or not has_server:
        EXTRAS[:] = [x for x in EXTRAS if x["id"] != tid]
        if _load_one_extra(cfg.USER_TOOLS_DIR, tid, "user", _extra_api()):
            EXTRAS.sort(key=lambda e: (e["order"], e["id"]))
        else:
            restart_needed = True
    h.send_json({"ok": True, "id": tid, "label": clean_str(info.get("label"), 30) or tid,
                 "restart_needed": restart_needed, "extras": EXTRAS})


@route("DELETE", "/api/tools/(?P<tid>[\\w-]+)")
def api_tool_delete(h, tid):
    if not h.is_local:
        raise ApiError(403, "Removing tools is only available on this computer.")
    h.read_body(4096)
    if not re.match(r"^[a-z][a-z0-9-]{0,30}$", tid):
        raise ApiError(400, "Invalid tool id.")
    if os.path.isdir(os.path.join(EXTRAS_DIR, tid)):
        raise ApiError(400, "Built-in tools cannot be deleted; toggle them off instead.")
    target = os.path.join(cfg.USER_TOOLS_DIR, tid)
    if not os.path.isdir(target):
        raise ApiError(404, "Installed tool not found.")
    had_server = os.path.isfile(os.path.join(target, "server.py"))
    shutil.rmtree(target, ignore_errors=True)
    dropped = os.path.join(cfg.USER_TOOLS_DIR, f"{tid}.l1oid-tool")
    if os.path.isfile(dropped):
        try:
            os.remove(dropped)
        except OSError:
            pass
    EXTRAS[:] = [x for x in EXTRAS if x["id"] != tid]
    h.send_json({"ok": True, "restart_needed": had_server, "extras": EXTRAS})


def _fetch_https_json(url, max_bytes=MAX_TOOL_BUNDLE, timeout=6):
    import urllib.request
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ApiError(400, "Hub URL must start with https://.")
    req = urllib.request.Request(url, headers={"User-Agent": f"L1oid/{VERSION}"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read(max_bytes + 1)
    except (OSError, ValueError) as e:
        raise ApiError(502, "Could not reach the remote tool hub (%s)." % e)
    if len(raw) > max_bytes:
        raise ApiError(400, "Remote file exceeds maximum size.")
    try:
        return json.loads(raw.decode("utf-8"))
    except ValueError:
        raise ApiError(502, "Remote tool hub returned invalid JSON.")


def _local_hub_registry():
    p = os.path.join(COMMUNITY_DIR, "registry.json")
    if not os.path.isfile(p):
        return {"version": 1, "name": "Community Tools", "tools": []}
    with open(p, encoding="utf-8") as f:
        return json.load(f)


@route("GET", "/api/tools/hub")
def api_tools_hub(h):
    if not h.is_local:
        raise ApiError(403, "Community Tool Hub is only available on this computer.")
    url = str(kv_get("tools.hub_url") or DEFAULT_HUB_URL).strip()
    source, note, data = "online", "", None
    try:
        data = _fetch_https_json(url, max_bytes=512 * 1024, timeout=5)
        if not isinstance(data, dict) or not isinstance(data.get("tools"), list):
            raise ValueError("Invalid registry format")
    except Exception as e:
        source = "local"
        note = "Offline or remote registry unreachable — showing bundled catalog."
        data = _local_hub_registry()
    tools = [t for t in (data.get("tools") or []) if isinstance(t, dict) and t.get("id") and (t.get("file") or t.get("url"))]
    h.send_json({
        "url": url,
        "default_url": DEFAULT_HUB_URL,
        "source": source,
        "note": note,
        "name": clean_str(data.get("name"), 60) or "Community Tools",
        "tools": tools,
    })


@route("PUT", "/api/tools/hub")
def api_tools_hub_set(h):
    if not h.is_local:
        raise ApiError(403, "Community Tool Hub is only available on this computer.")
    b = h.read_json()
    url = clean_str(b.get("url"), 400).strip()
    if url and not url.startswith("https://"):
        raise ApiError(400, "Registry URL must start with https://.")
    kv_set("tools.hub_url", url)
    h.send_json({"ok": True, "url": url or DEFAULT_HUB_URL})


@route("POST", "/api/tools/hub/fetch")
def api_tools_hub_fetch(h):
    if not h.is_local:
        raise ApiError(403, "Community Tool Hub is only available on this computer.")
    b = h.read_json()
    rel = clean_str(b.get("file"), 120).strip()
    remote_url = clean_str(b.get("url"), 400).strip()
    bundle = None
    if remote_url:
        bundle = _fetch_https_json(remote_url, max_bytes=MAX_TOOL_BUNDLE, timeout=8)
    elif rel:
        if "/" in rel or "\\" in rel or ".." in rel or not rel.endswith(".l1oid-tool"):
            raise ApiError(400, "Invalid tool filename.")
        hub_url = str(kv_get("tools.hub_url") or DEFAULT_HUB_URL).strip()
        base = hub_url.rsplit("/", 1)[0] if "/" in hub_url else ""
        if base.startswith("https://"):
            try:
                bundle = _fetch_https_json(f"{base}/{rel}", max_bytes=MAX_TOOL_BUNDLE, timeout=8)
            except Exception:
                bundle = None
        if bundle is None:
            local_p = os.path.join(COMMUNITY_DIR, rel)
            if not os.path.isfile(local_p):
                raise ApiError(404, f"Tool bundle {rel} not found.")
            with open(local_p, encoding="utf-8") as f:
                bundle = json.load(f)
    else:
        raise ApiError(400, "Missing tool file or url.")
    if not isinstance(bundle, dict) or bundle.get("format") != "l1oid-tool":
        raise ApiError(400, "Downloaded file is not a valid .l1oid-tool bundle.")
    h.send_json({"bundle": bundle})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def handle_error(self, request, client_address):
        if CFG["verbose"]:
            super().handle_error(request, client_address)



"""Core HTTP API routes for auth, chats, models, cloud, Ollama, library, config, and backups."""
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
# API: accounts
# ----------------------------------------------------------------------------
def make_session(h, user_id):
    tok = secrets.token_urlsafe(32)
    db().execute("INSERT INTO sessions(token,user_id,created,expires) VALUES(?,?,?,?)",
                 (token_hash(tok), user_id, now(), now() + SESSION_DAYS * 86400))
    return {"Set-Cookie": h.cookie_header(tok, SESSION_DAYS * 86400)}


def me_out(u):
    d = user_public(u)
    d["settings"] = json.loads(u["settings"] or "{}")
    return d


@route("GET", "/api/state", auth=False)
def api_state(h):
    rows = db().execute("SELECT * FROM users ORDER BY created").fetchall()
    users = [user_public(u) for u in rows if h.is_local or u["pw"]]
    app_info = {"id": APP_ID, "name": CFG["name"], "version": VERSION, "lan": CFG["lan"], "https": CFG["https"],
                "remote": not h.is_local, "lan_url": CFG.get("lan_url")}
    if h.is_local:
        app_info["data_dir"] = os.path.abspath(cfg.DATA_DIR)
        app_info["ram_gb"] = total_ram_gb()
    h.send_json({
        "app": app_info,
        "first_run": len(rows) == 0,
        "users": users,
        "me": me_out(h.user) if h.user else None,
    })


@route("POST", "/api/users", auth=False)
def api_create_user(h):
    b = h.read_json()
    if not h.is_local:
        raise ApiError(403, "Accounts can only be created on the computer this app runs on.")
    name = clean_str(b.get("name"), 40).strip()
    pw = b.get("password") or ""
    if not name:
        raise ApiError(400, "Enter a name for the account.")
    if not isinstance(pw, str) or len(pw) > 256:
        raise ApiError(400, "That password won't work.")
    if db().execute("SELECT 1 FROM users WHERE lower(name)=lower(?)", (name,)).fetchone():
        raise ApiError(409, "There's already an account with that name.")
    uid = new_id()
    db().execute("INSERT INTO users(id,name,pw,color,settings,created) VALUES(?,?,?,?,?,?)",
                 (uid, name, hash_pw(pw) if pw else None, clean_color(b.get("color")), "{}", now()))
    u = db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    h.send_json({"me": me_out(u)}, 200, make_session(h, uid))


@route("POST", "/api/login", auth=False)
def api_login(h):
    b = h.read_json()
    uid = clean_str(b.get("user_id"), 40)
    pw = b.get("password") if isinstance(b.get("password"), str) else ""
    # someone on the network must never be able to lock you out of your own computer
    keys = ["ip:" + h.client_address[0]] + ([] if h.is_local else ["user:" + uid])
    wait = login_blocked(keys)
    if wait:
        raise ApiError(429, "Too many attempts. Try again in %d seconds." % wait)
    u = db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not u or (not h.is_local and not u["pw"]):
        login_failed(keys[:1])
        raise ApiError(401, "Wrong password.")
    if u["pw"] and not check_pw(pw[:256], u["pw"]):
        login_failed(keys)
        time.sleep(0.4)
        raise ApiError(401, "Wrong password.")
    login_ok(keys)
    h.send_json({"me": me_out(u)}, 200, make_session(h, uid))


@route("POST", "/api/logout", auth=False)
def api_logout(h):
    h.read_body(MAX_JSON)
    if h.user:
        db().execute("DELETE FROM sessions WHERE token=?", (token_hash(h._token),))
    h.send_json({"ok": True}, 200, {"Set-Cookie": h.cookie_header("", 0)})


@route("PATCH", "/api/me")
def api_update_me(h):
    b = h.read_json()
    u, c = h.user, db()
    old_avatar = None
    if "new_password" in b:
        new_pw = b["new_password"] or ""
        if not isinstance(new_pw, str) or len(new_pw) > 256:
            raise ApiError(400, "That password won't work.")
        if u["pw"] and not check_pw(clean_str(b.get("current_password"), 256), u["pw"]):
            time.sleep(0.4)
            raise ApiError(403, "The current password is wrong.")
        if not new_pw and not h.is_local:
            raise ApiError(403, "A password can only be removed on the computer this app runs on.")
    with tx():
        if "name" in b:
            name = clean_str(b["name"], 40).strip()
            if not name:
                raise ApiError(400, "Enter a name for the account.")
            if c.execute("SELECT 1 FROM users WHERE lower(name)=lower(?) AND id<>?", (name, u["id"])).fetchone():
                raise ApiError(409, "There's already an account with that name.")
            c.execute("UPDATE users SET name=? WHERE id=?", (name, u["id"]))
        if "color" in b:
            c.execute("UPDATE users SET color=? WHERE id=?", (clean_color(b["color"]), u["id"]))
        if "avatar" in b:
            new = b["avatar"] or None
            if new and not file_owned(u["id"], new):
                raise ApiError(400, "That image is no longer available. Upload it again.")
            c.execute("UPDATE users SET avatar=? WHERE id=?", (new, u["id"]))
            if u["avatar"] and u["avatar"] != new:
                old_avatar = u["avatar"]
        if isinstance(b.get("settings"), dict):
            s = json.loads(u["settings"] or "{}")
            s.update(b["settings"])
            raw = json.dumps(s)
            if len(raw) < 20000:
                c.execute("UPDATE users SET settings=? WHERE id=?", (raw, u["id"]))
        if "new_password" in b:
            new_pw = b["new_password"] or ""
            c.execute("UPDATE users SET pw=? WHERE id=?", (hash_pw(new_pw) if new_pw else None, u["id"]))
            c.execute("DELETE FROM sessions WHERE user_id=? AND token<>?", (u["id"], token_hash(h._token)))
    if old_avatar:
        gc_file(u["id"], old_avatar)
    h.send_json({"me": me_out(c.execute("SELECT * FROM users WHERE id=?", (u["id"],)).fetchone())})


@route("DELETE", "/api/me")
def api_delete_me(h):
    b = h.read_json()
    u = h.user
    if u["pw"] and not check_pw(clean_str(b.get("password"), 256), u["pw"]):
        time.sleep(0.4)
        raise ApiError(403, "Wrong password.")
    ids = [r["id"] for r in db().execute("SELECT id FROM files WHERE user_id=?", (u["id"],))]
    db().execute("DELETE FROM users WHERE id=?", (u["id"],))
    for fid in ids:
        try:
            os.remove(file_path(fid))
        except OSError:
            pass
    h.send_json({"ok": True}, 200, {"Set-Cookie": h.cookie_header("", 0)})


# ----------------------------------------------------------------------------
# API: images
# ----------------------------------------------------------------------------
@route("POST", "/api/files")
def api_upload(h):
    body = h.read_body(MAX_IMAGE)
    mime = sniff_image(body)
    if not mime:
        raise ApiError(400, "Use a JPEG, PNG, WebP or GIF image.")
    fid = new_id(12)
    with open(file_path(fid), "wb") as f:
        f.write(body)
    db().execute("INSERT INTO files(id,user_id,mime,size,created) VALUES(?,?,?,?,?)",
                 (fid, h.user["id"], mime, len(body), now()))
    h.send_json({"id": fid})


@route("GET", r"/api/files/(?P<fid>[A-Za-z0-9_-]{6,40})")
def api_file(h, fid):
    r = db().execute("SELECT * FROM files WHERE id=? AND user_id=?", (fid, h.user["id"])).fetchone()
    if not r or not os.path.isfile(file_path(fid)):
        raise ApiError(404, "Image not found.")
    with open(file_path(fid), "rb") as f:
        body = f.read()
    h.send_bytes(200, body, r["mime"], {"Cache-Control": "private, max-age=31536000, immutable"})


# ----------------------------------------------------------------------------
# API: everything the app needs after sign-in
# ----------------------------------------------------------------------------
@route("GET", "/api/bootstrap")
def api_bootstrap(h):
    c, uid = db(), h.user["id"]
    c.execute("DELETE FROM chats WHERE user_id=? AND deleted IS NOT NULL AND deleted < ?", (uid, now() - TRASH_DAYS * 86400))
    for r in c.execute("SELECT id FROM chats WHERE user_id=? AND temp=1", (uid,)).fetchall():
        if r["id"] not in ACTIVE:  # the page was reloaded: its temporary chat is gone
            c.execute("DELETE FROM chats WHERE id=?", (r["id"],))
    h.send_json({
        "personas": [persona_out(r) for r in c.execute("SELECT * FROM personas WHERE user_id=? ORDER BY created", (uid,))],
        "folders": [folder_out(r) for r in c.execute("SELECT * FROM folders WHERE user_id=? ORDER BY created", (uid,))],
        "chats": [chat_out(r) for r in c.execute(
            "SELECT * FROM chats WHERE user_id=? AND deleted IS NULL AND temp=0 ORDER BY updated DESC", (uid,))],
        "trash": c.execute("SELECT COUNT(*) AS n FROM chats WHERE user_id=? AND deleted IS NOT NULL", (uid,)).fetchone()["n"],
        "generating": [r["id"] for r in c.execute("SELECT id FROM chats WHERE user_id=?", (uid,)) if r["id"] in ACTIVE],
        "templates": [template_out(r) for r in c.execute("SELECT * FROM templates WHERE user_id=? ORDER BY created", (uid,))],
        "themes": list_themes(),
        "fonts": list_fonts(),
        "library": sum(1 for _d, _s, fs in os.walk(LIBRARY_DIR) for f in fs
                       if f != "README.txt" and (os.path.splitext(f)[1].lower() in LIBRARY_TEXT or f.lower().endswith(".pdf"))),
    })


# -- personas ("models" in the UI) --
def get_persona(h, pid):
    r = db().execute("SELECT * FROM personas WHERE id=? AND user_id=?", (pid, h.user["id"])).fetchone()
    if not r:
        raise ApiError(404, "That model no longer exists.")
    return r


@route("POST", "/api/personas")
def api_persona_create(h):
    d = clean_persona(h.user["id"], h.read_json())
    pid = new_id()
    db().execute("INSERT INTO personas(id,user_id,data,created,updated) VALUES(?,?,?,?,?)",
                 (pid, h.user["id"], json.dumps(d), now(), now()))
    h.send_json({"persona": persona_out(get_persona(h, pid))})


@route("PATCH", r"/api/personas/(?P<pid>[\w-]+)")
def api_persona_update(h, pid):
    b = h.read_json()
    row = get_persona(h, pid)
    old = json.loads(row["data"])
    d = clean_persona(h.user["id"], b, old)
    db().execute("UPDATE personas SET data=?, updated=? WHERE id=?", (json.dumps(d), now(), pid))
    for k in ("avatar", "background"):
        if old.get(k) and old.get(k) != d.get(k):
            gc_file(h.user["id"], old[k])
    h.send_json({"persona": persona_out(get_persona(h, pid))})


@route("DELETE", r"/api/personas/(?P<pid>[\w-]+)")
def api_persona_delete(h, pid):
    h.read_body(MAX_JSON)
    row = get_persona(h, pid)
    d = json.loads(row["data"])
    with tx():
        db().execute("UPDATE chats SET model=? WHERE persona_id=?", (d.get("base_model"), pid))
        db().execute("DELETE FROM personas WHERE id=?", (pid,))
    for k in ("avatar", "background"):
        gc_file(h.user["id"], d.get(k))
    job = CORPUS_JOBS.pop(pid, None)
    if job:
        job["stop"] = True
    CORPUS_CACHE.pop(pid, None)
    CORPUS_VEC.pop(pid, None)
    for path in (corpus_file(pid), corpus_vec_file(pid), training_file(pid)):
        try:
            os.remove(path)
        except OSError:
            pass
    h.send_json({"ok": True})


def get_folder(h, fid):
    r = db().execute("SELECT * FROM folders WHERE id=? AND user_id=?", (fid, h.user["id"])).fetchone()
    if not r:
        raise ApiError(404, "That folder no longer exists.")
    return r


def folder_style(b):
    emoji = clean_str(b.get("emoji"), 8).strip()
    return {"color": b["color"] if isinstance(b.get("color"), str) and COLOR_RE.match(b["color"]) else None, "emoji": emoji}


@route("POST", "/api/folders")
def api_folder_create(h):
    b = h.read_json()
    name = clean_str(b.get("name"), 60).strip()
    if not name:
        raise ApiError(400, "Give the folder a name.")
    fid = new_id()
    db().execute("INSERT INTO folders(id,user_id,name,created,style) VALUES(?,?,?,?,?)",
                 (fid, h.user["id"], name, now(), json.dumps(folder_style(b))))
    h.send_json({"folder": folder_out(get_folder(h, fid))})


@route("PATCH", r"/api/folders/(?P<fid>[\w-]+)")
def api_folder_update(h, fid):
    b = h.read_json()
    get_folder(h, fid)
    if "name" in b:
        name = clean_str(b["name"], 60).strip()
        if not name:
            raise ApiError(400, "Give the folder a name.")
        db().execute("UPDATE folders SET name=? WHERE id=?", (name, fid))
    if "collapsed" in b:
        db().execute("UPDATE folders SET collapsed=? WHERE id=?", (1 if b["collapsed"] else 0, fid))
    if "color" in b or "emoji" in b:
        cur = json.loads(get_folder(h, fid)["style"] or "{}")
        merged = dict(cur)
        if "color" in b:
            merged["color"] = b["color"]
        if "emoji" in b:
            merged["emoji"] = b["emoji"]
        db().execute("UPDATE folders SET style=? WHERE id=?", (json.dumps(folder_style(merged)), fid))
    h.send_json({"folder": folder_out(get_folder(h, fid))})


@route("DELETE", r"/api/folders/(?P<fid>[\w-]+)")
def api_folder_delete(h, fid):
    h.read_body(MAX_JSON)
    get_folder(h, fid)
    with tx():
        if h.query.get("chats") == "delete":  # they go to the trash like any other deleted chat
            db().execute("UPDATE chats SET deleted=? WHERE folder_id=? AND user_id=? AND deleted IS NULL", (now(), fid, h.user["id"]))
        db().execute("DELETE FROM folders WHERE id=?", (fid,))
    h.send_json({"ok": True})


# -- chats --
def get_chat(h, cid):
    r = db().execute("SELECT * FROM chats WHERE id=? AND user_id=? AND deleted IS NULL", (cid, h.user["id"])).fetchone()
    if not r:
        raise ApiError(404, "That chat no longer exists.")
    return r


def chat_persona(chat):
    """The chat's model, as this chat uses it: a chat can run it on another Ollama model without changing the model itself."""
    if not chat["persona_id"]:
        return None
    r = db().execute("SELECT * FROM personas WHERE id=?", (chat["persona_id"],)).fetchone()
    if not r:
        return None
    p = persona_out(r)
    ov = json.loads(chat["overrides"] or "{}")
    own = ov.get("base_model")
    if own:
        p["base_model"] = own
    for hook in CHAT_HOOKS:
        fn = hook.get("on_persona")
        if fn:
            try:
                p = fn(p, ov)
            except Exception as e:
                print("A chat hook on_persona failed: %s" % e)
    return p


def chat_full(h, cid):
    r = get_chat(h, cid)
    d = chat_out(r)
    d["messages"] = [message_out(m) for m in
                     db().execute("SELECT * FROM messages WHERE chat_id=? ORDER BY seq", (cid,))]
    d["generating"] = cid in ACTIVE
    return d


@route("POST", "/api/chats")
def api_chat_create(h):
    b = h.read_json()
    uid = h.user["id"]
    persona, model = None, clean_str(b.get("model"), 200).strip() or None
    if b.get("persona_id"):
        persona = persona_out(get_persona(h, b["persona_id"]))
        for hook in CHAT_HOOKS:
            fn = hook.get("on_persona")
            if fn:
                persona = fn(persona, clean_overrides(b.get("overrides")))
        model = persona["base_model"]
    if not model:
        raise ApiError(400, "Choose who to chat with.")
    folder_id = b.get("folder_id") or None
    if folder_id:
        get_folder(h, folder_id)
    cid = new_id()
    with tx():
        memory = clean_memory(b.get("memory"))
        if persona and persona.get("sheet") and "sheet" not in memory:
            memory["sheet"] = persona["sheet"]  # every chat starts with its own copy of the model's status sheet
        if persona and persona.get("rolls") and "rolls" not in memory:
            memory["rolls"] = persona["rolls"]
        if persona and persona.get("counters") and "counters" not in memory:
            memory["counters"] = persona["counters"]  # each chat counts on its own, from the model's starting values
        db().execute("INSERT INTO chats(id,user_id,folder_id,persona_id,model,title,auto_title,created,updated,overrides,memory,temp) "
                     "VALUES(?,?,?,?,?,?,1,?,?,?,?,?)",
                     (cid, uid, folder_id, persona["id"] if persona else None, model, "New chat", now(), now(),
                      json.dumps(clean_overrides(b.get("overrides"))), json.dumps(memory), 1 if b.get("temp") else 0))
        opening = clean_str(b.get("greeting"), 20000).strip() if isinstance(b.get("greeting"), str) else ""
        if persona and opening:  # written by the model for this chat only, while you looked at the new chat
            add_message(cid, "assistant", opening, meta={"greeting": True, "written": True})
        elif persona and persona.get("greeting", "").strip():
            add_message(cid, "assistant", fill_placeholders(persona["greeting"], h.user["name"], persona["name"]),
                        meta={"greeting": True})
    h.send_json({"chat": chat_full(h, cid)})


@route("GET", r"/api/chats/(?P<cid>[\w-]+)")
def api_chat_get(h, cid):
    h.send_json({"chat": chat_full(h, cid)})


@route("PATCH", r"/api/chats/(?P<cid>[\w-]+)")
def api_chat_update(h, cid):
    b = h.read_json()
    get_chat(h, cid)
    c = db()
    with tx():
        if "title" in b:
            title = clean_str(b["title"], 120).strip() or "New chat"
            c.execute("UPDATE chats SET title=?, auto_title=0 WHERE id=?", (title, cid))
        if "folder_id" in b:
            fid = b["folder_id"] or None
            if fid:
                get_folder(h, fid)
            c.execute("UPDATE chats SET folder_id=? WHERE id=?", (fid, cid))
        if "persona_id" in b or "model" in b:
            ov = json.loads(get_chat(h, cid)["overrides"] or "{}")
            if ov.pop("base_model", None) and "overrides" not in b:  # another model: its own Ollama model again
                c.execute("UPDATE chats SET overrides=? WHERE id=?", (json.dumps(ov), cid))
            if b.get("persona_id"):
                p = persona_out(get_persona(h, b["persona_id"]))
                c.execute("UPDATE chats SET persona_id=?, model=? WHERE id=?", (p["id"], p["base_model"], cid))
            else:
                model = clean_str(b.get("model"), 200).strip()
                if not model:
                    raise ApiError(400, "Choose who to chat with.")
                c.execute("UPDATE chats SET persona_id=NULL, model=? WHERE id=?", (model, cid))
        if "overrides" in b:
            c.execute("UPDATE chats SET overrides=? WHERE id=?", (json.dumps(clean_overrides(b["overrides"])), cid))
        if "memory" in b:
            old = json.loads(get_chat(h, cid)["memory"] or "{}")
            new_mem = clean_memory(b["memory"])
            for hook in CHAT_HOOKS:
                fn = hook.get("on_merge_memory")
                if fn:
                    new_mem = fn(old, new_mem)
            c.execute("UPDATE chats SET memory=? WHERE id=?", (json.dumps(new_mem), cid))
    h.send_json({"chat": chat_out(get_chat(h, cid))})


@route("DELETE", r"/api/chats/(?P<cid>[\w-]+)")
def api_chat_delete(h, cid):
    h.read_body(MAX_JSON)
    chat = get_chat(h, cid)
    stop_generation(cid)
    if chat["temp"] or h.query.get("forever"):
        db().execute("DELETE FROM chats WHERE id=?", (cid,))
    else:
        db().execute("UPDATE chats SET deleted=? WHERE id=?", (now(), cid))
    h.send_json({"ok": True})


@route("GET", r"/api/chats/(?P<cid>[\w-]+)/meta")
def api_chat_meta(h, cid):
    h.send_json({"chat": chat_out(get_chat(h, cid))})


@route("GET", r"/api/chats/(?P<cid>[\w-]+)/prompt")
def api_chat_prompt(h, cid):
    """Word for word what the next reply in this chat would be given, minus the messages themselves."""
    chat = get_chat(h, cid)
    persona = chat_persona(chat)
    msgs = build_messages(chat, persona, h.user["name"], record_info=False)
    overrides = json.loads(chat["overrides"] or "{}")
    options = dict(persona.get("params") or {}) if persona else {}
    options.update(overrides.get("params") or {})
    total = db().execute("SELECT COUNT(*) AS n FROM messages WHERE chat_id=?", (cid,)).fetchone()["n"]
    system = msgs[0]["content"] if msgs and msgs[0]["role"] == "system" else ""
    h.send_json({"system": system, "options": options, "model": persona["base_model"] if persona else chat["model"],
                 "think": overrides.get("think") or (persona.get("think") if persona else "auto"),
                 "sent": len(msgs) - (1 if system else 0), "total": total,
                 "reminder": traits_reminder(persona, overrides, h.user["name"])})


@route("POST", r"/api/chats/(?P<cid>[\w-]+)/fork")
def api_fork(h, cid):
    """A new chat that starts as a copy of this one up to a given message."""
    b = h.read_json()
    chat = get_chat(h, cid)
    m = get_message(h, clean_str(b.get("message_id"), 40))
    if m["chat_id"] != cid:
        raise ApiError(400, "That message is not part of this chat.")
    nid = new_id()
    with tx():
        db().execute("INSERT INTO chats(id,user_id,folder_id,persona_id,model,title,auto_title,created,updated,overrides,memory) "
                     "VALUES(?,?,?,?,?,?,0,?,?,?,?)",
                     (nid, h.user["id"], chat["folder_id"], chat["persona_id"], chat["model"],
                      (chat["title"] or "Chat")[:110] + " (fork)", now(), now(), chat["overrides"], chat["memory"]))
        for r in db().execute("SELECT * FROM messages WHERE chat_id=? AND seq<=? ORDER BY seq", (cid, m["seq"])).fetchall():
            db().execute("INSERT INTO messages(id,chat_id,seq,role,content,thinking,attachments,meta,created,variants) "
                         "VALUES(?,?,?,?,?,?,?,?,?,?)", (new_id(), nid, r["seq"], r["role"], r["content"], r["thinking"],
                                                        r["attachments"], r["meta"], r["created"], r["variants"]))
    h.send_json({"chat": chat_full(h, nid)})


@route("GET", "/api/trash")
def api_trash(h):
    rows = db().execute("SELECT * FROM chats WHERE user_id=? AND deleted IS NOT NULL ORDER BY deleted DESC", (h.user["id"],))
    h.send_json({"days": TRASH_DAYS, "chats": [dict(chat_out(r), deleted=r["deleted"]) for r in rows]})


@route("POST", "/api/trash")
def api_trash_act(h):
    b = h.read_json()
    uid, c = h.user["id"], db()
    ids = [r["id"] for r in c.execute("SELECT id FROM chats WHERE user_id=? AND deleted IS NOT NULL", (uid,))]
    if not b.get("all"):
        wanted = set(i for i in (b.get("ids") or []) if isinstance(i, str))
        ids = [i for i in ids if i in wanted]
    with tx():
        for i in ids:
            if b.get("action") == "restore":
                c.execute("UPDATE chats SET deleted=NULL WHERE id=?", (i,))
            elif b.get("action") == "purge":
                c.execute("DELETE FROM chats WHERE id=?", (i,))
    restored = [chat_out(r) for r in c.execute("SELECT * FROM chats WHERE user_id=? AND deleted IS NULL AND temp=0", (uid,))
                if r["id"] in ids] if b.get("action") == "restore" else []
    h.send_json({"ok": True, "restored": restored})


def get_message(h, mid):
    r = db().execute("SELECT m.* FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.id=? AND c.user_id=?",
                     (mid, h.user["id"])).fetchone()
    if not r:
        raise ApiError(404, "That message no longer exists.")
    return r


@route("PATCH", r"/api/messages/(?P<mid>[\w-]+)")
def api_message_update(h, mid):
    b = h.read_json()
    row = get_message(h, mid)
    if "version" in b:  # show another version of this reply
        v = variants_of(row)
        n = b["version"]
        if not v or not isinstance(n, int) or isinstance(n, bool) or not 0 <= n < len(v["v"]):
            raise ApiError(400, "That version no longer exists.")
        v["v"][v["a"]] = {"content": row["content"], "thinking": row["thinking"], "meta": json.loads(row["meta"])}
        new, v["a"] = v["v"][n], n
        db().execute("UPDATE messages SET content=?, thinking=?, meta=?, variants=? WHERE id=?",
                     (new.get("content") or "", new.get("thinking") or "", json.dumps(new.get("meta") or {}), json.dumps(v), mid))
    if "content" in b:
        content = clean_str(b.get("content"), 2000000)
        meta = json.loads(get_message(h, mid)["meta"] or "{}")
        if meta.get("doubt"):  # [doubt] faint words that are still there stay faint
            meta["doubt"] = doubt_fit(meta["doubt"], content)  # [doubt]
        db().execute("UPDATE messages SET content=?, meta=? WHERE id=?", (content, json.dumps(meta), mid))
    h.send_json({"message": message_out(get_message(h, mid))})


@route("DELETE", r"/api/messages/(?P<mid>[\w-]+)")
def api_message_delete(h, mid):
    h.read_body(MAX_JSON)
    get_message(h, mid)
    db().execute("DELETE FROM messages WHERE id=?", (mid,))
    h.send_json({"ok": True})


# -- generation --

# ----------------------------------------------------------------------------
# API: your own templates for new models
# ----------------------------------------------------------------------------
KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,29}$")


def template_out(row):
    d = json.loads(row["data"])
    d.update(id=row["id"], created=row["created"], updated=row["updated"])
    return d


def clean_template(src):
    name = clean_str(src.get("name"), 60).strip()
    if not name:
        raise ApiError(400, "Give the template a name.")
    fields, seen = [], set()
    for f in (src.get("fields") if isinstance(src.get("fields"), list) else [])[:24]:
        if not isinstance(f, dict):
            continue
        key, label = clean_str(f.get("key"), 30), clean_str(f.get("label"), 120).strip()
        if not KEY_RE.match(key) or key in seen or key in ("user", "char", "traits") or not label:
            continue
        seen.add(key)
        fields.append({"key": key, "label": label, "placeholder": clean_str(f.get("placeholder"), 300),
                       "long": bool(f.get("long"))})
    return {"name": name, "blurb": clean_str(src.get("blurb"), 200).strip(), "color": clean_color(src.get("color")),
            "fields": fields, "body": clean_str(src.get("body"), 100000), "greeting": clean_str(src.get("greeting"), 40000),
            "params": clean_params(src.get("params")), "traits": clean_traits(src.get("traits"))}


def get_template(h, tid):
    r = db().execute("SELECT * FROM templates WHERE id=? AND user_id=?", (tid, h.user["id"])).fetchone()
    if not r:
        raise ApiError(404, "That template no longer exists.")
    return r


@route("POST", "/api/templates")
def api_template_create(h):
    d = clean_template(h.read_json())
    tid = new_id()
    db().execute("INSERT INTO templates(id,user_id,data,created,updated) VALUES(?,?,?,?,?)",
                 (tid, h.user["id"], json.dumps(d), now(), now()))
    h.send_json({"template": template_out(get_template(h, tid))})


@route("PATCH", r"/api/templates/(?P<tid>[\w-]+)")
def api_template_update(h, tid):
    b = h.read_json()
    get_template(h, tid)
    db().execute("UPDATE templates SET data=?, updated=? WHERE id=?", (json.dumps(clean_template(b)), now(), tid))
    h.send_json({"template": template_out(get_template(h, tid))})


@route("DELETE", r"/api/templates/(?P<tid>[\w-]+)")
def api_template_delete(h, tid):
    h.read_body(MAX_JSON)
    get_template(h, tid)
    db().execute("DELETE FROM templates WHERE id=?", (tid,))
    h.send_json({"ok": True})


# ----------------------------------------------------------------------------
# API: themes, fonts, PDF
# ----------------------------------------------------------------------------
@route("GET", "/api/themes")
def api_themes(h):
    h.send_json({"themes": list_themes()})


@route("POST", "/api/themes")
def api_theme_create(h):
    t = clean_theme(h.read_json())
    base = slugify(t["name"])
    slug, n, taken = base, 1, set(theme_files()) | BUILTIN_THEMES
    while slug in taken:
        n += 1
        slug = "%s-%d" % (base[:36], n)
    write_theme(slug, t)
    h.send_json({"id": slug, "themes": list_themes()})


@route("PUT", r"/api/themes/(?P<tid>[a-z0-9][a-z0-9-]{0,39})")
def api_theme_save(h, tid):
    write_theme(tid, clean_theme(h.read_json()))
    h.send_json({"id": tid, "themes": list_themes()})


@route("DELETE", r"/api/themes/(?P<tid>[a-z0-9][a-z0-9-]{0,39})")
def api_theme_delete(h, tid):
    h.read_body(MAX_JSON)
    fn = theme_files().get(tid)
    if fn:
        try:
            os.remove(os.path.join(THEMES_DIR, fn))
        except OSError:
            raise ApiError(500, "The theme file could not be deleted.")
    h.send_json({"themes": list_themes()})


def font_file_name(raw):
    name = os.path.basename((raw or "").replace("\\", "/"))
    name = re.sub(r"[^\w .\-\[\]]", "", name).strip(" .")[:100]
    if os.path.splitext(name)[1].lower() not in FONT_EXT or len(os.path.splitext(name)[0]) < 1:
        raise ApiError(400, "Fonts must be .woff2, .woff, .ttf or .otf files.")
    return name


@route("GET", "/api/fonts")
def api_fonts(h):
    h.send_json({"fonts": list_fonts()})


@route("POST", "/api/fonts")
def api_font_upload(h):
    body = h.read_body(MAX_FONT)
    if not h.is_local:
        raise ApiError(403, "Fonts can only be added on the computer this app runs on.")
    name = font_file_name(h.query.get("name"))
    if not sniff_font(body):
        raise ApiError(400, "%s does not look like a font file." % name)
    os.makedirs(FONTS_DIR, exist_ok=True)
    with open(os.path.join(FONTS_DIR, name), "wb") as f:
        f.write(body)
    h.send_json({"fonts": list_fonts()})


@route("DELETE", "/api/fonts")
def api_font_delete(h):
    h.read_body(MAX_JSON)
    if not h.is_local:
        raise ApiError(403, "Fonts can only be removed on the computer this app runs on.")
    name = font_file_name(h.query.get("name"))
    try:
        os.remove(os.path.join(FONTS_DIR, name))
    except OSError:
        pass
    h.send_json({"fonts": list_fonts()})


@route("POST", "/api/convert/pdf")
def api_convert_pdf(h):
    body = h.read_body(MAX_PDF)
    if body[:1024].find(b"%PDF-") < 0:
        raise ApiError(400, "That file is not a PDF.")
    tmp_root = os.path.join(cfg.DATA_DIR, "tmp")
    os.makedirs(tmp_root, exist_ok=True)
    work = tempfile.mkdtemp(prefix="pdf-", dir=tmp_root)
    try:
        src = os.path.join(work, "in.pdf")
        with open(src, "wb") as f:
            f.write(body)
        text, tool, ext = convert_pdf(src, work)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if len(text.encode("utf-8", "ignore")) > MAX_PDF_TEXT:
        raise ApiError(413, "This PDF holds too much text to attach (more than about 350,000 tokens).")
    h.send_json({"content": text, "tool": tool, "format": ext})


# ----------------------------------------------------------------------------
# API: Ollama library
# ----------------------------------------------------------------------------
# ---------------------------------------------------------------- cloud models: Settings > Cloud models
def cloud_public(pid, prov, can_edit):
    """A provider as the browser sees it: never the key itself."""
    pre = CLOUD_PRESETS.get(prov.get("preset")) or {}
    key = prov.get("key") or ""
    use = cloud_use().get(pid) or {}
    if use.get("day") and use["day"] != cloud_day(prov):
        use = dict(use, models={}, day=cloud_day(prov))
    return {"id": pid, "preset": prov.get("preset"), "label": prov.get("label") or pre.get("label") or pid,
            "base": prov.get("base") if can_edit else None,
            "key": (key[:4] + "…" + key[-4:]) if len(key) > 12 else ("set" if key else ""),
            "models": [dict(v, id=k) for k, v in (prov.get("models") or {}).items()],
            "usage": {"day": use.get("day"), "models": use.get("models") or {}, "limits": use.get("limits"), "error": use.get("error")},
            "reset_at": cloud_reset_at(prov), "keys_url": pre.get("keys"), "limits_url": pre.get("limits"), "note": pre.get("note"),
            "suggest": pre.get("suggest") or [], "free_filter": bool(pre.get("free_filter"))}


def cloud_edit_check(h):
    if not h.is_local:
        raise ApiError(403, "Cloud models can only be set up on the computer the app runs on.")


@route("GET", "/api/cloud")
def api_cloud(h):
    c = cloud_cfg()
    can = h.is_local
    h.send_json({"can_edit": can, "titles": bool(c.get("titles")),
                 "presets": [{"id": k, "label": v["label"], "note": v.get("note"), "keys_url": v.get("keys"), "base": v.get("base"),
                              "taken": k in c["providers"]} for k, v in CLOUD_PRESETS.items()],
                 "providers": [cloud_public(pid, p, can) for pid, p in c["providers"].items()]})


@route("PATCH", "/api/cloud")
def api_cloud_set(h):
    cloud_edit_check(h)
    b = h.read_json()
    c = dict(cloud_cfg())
    if "titles" in b:
        c["titles"] = bool(b["titles"])
    cloud_save(c)
    h.send_json({"ok": True, "titles": c["titles"]})


@route("POST", "/api/cloud/providers")
def api_cloud_add(h):
    """A provider with its key: the key is tried (by asking the list of models) before it is kept."""
    cloud_edit_check(h)
    b = h.read_json()
    preset = b.get("preset") if b.get("preset") in CLOUD_PRESETS else None
    if not preset:
        raise ApiError(400, "Choose a service.")
    pre = CLOUD_PRESETS[preset]
    key = clean_str(b.get("key"), 400).strip()
    base = clean_str(b.get("base"), 300).strip().rstrip("/") if preset == "custom" else pre["base"]
    label = clean_str(b.get("label"), 40).strip() if preset == "custom" else pre["label"]
    if preset == "custom":
        if not re.match(r"^https?://[^\s/]+", base or ""):
            raise ApiError(400, "Write the service's address, like https://api.example.com/v1.")
        if base.startswith("http://") and urllib.parse.urlsplit(base).hostname not in ("localhost", "127.0.0.1", "::1") and \
                not re.match(r"^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.", urllib.parse.urlsplit(base).hostname or ""):
            raise ApiError(400, "Over the internet the address must start with https:// (the key would travel unencrypted).")
        label = label or (urllib.parse.urlsplit(base).hostname or "service")
    elif not key:
        raise ApiError(400, "Paste the key first.")
    c = dict(cloud_cfg())
    provs = dict(c["providers"])
    pid = preset if preset != "custom" else (slugify(label)[:24] or "custom")
    if preset == "custom":  # another service: its own id, from its name (one per address)
        root, n = pid, 2
        while pid in CLOUD_PRESETS or (pid in provs and provs[pid].get("base") != base):
            pid, n = "%s-%d" % (root, n), n + 1
    old = provs.get(pid) or {}
    prov = {"preset": preset, "label": label, "base": base, "key": key or old.get("key", ""), "models": old.get("models") or {}, "added": old.get("added") or time.time()}
    models = cloud_list(prov)  # raises with the reason when the key or the address is wrong
    if not prov["models"]:  # the first time: the suggested ones, already chosen
        ids = {m["id"]: m for m in models}
        prov["models"] = {s: {"ctx": ids[s]["ctx"], "vision": ids[s]["vision"], "free": ids[s]["free"]} for s in pre.get("suggest") or [] if s in ids}
    provs[pid] = prov
    c["providers"] = provs
    cloud_save(c)
    h.send_json({"provider": cloud_public(pid, prov, True), "available": models})


@route("GET", r"/api/cloud/providers/(?P<pid>[a-z0-9-]+)/models")
def api_cloud_models(h, pid):
    prov = cloud_cfg()["providers"].get(pid)
    if not prov:
        raise ApiError(404, "That service is not set up.")
    h.send_json({"available": cloud_list(prov), "chosen": list((prov.get("models") or {}).keys())})


@route("PATCH", r"/api/cloud/providers/(?P<pid>[a-z0-9-]+)")
def api_cloud_edit(h, pid):
    cloud_edit_check(h)
    b = h.read_json()
    c = dict(cloud_cfg())
    provs = dict(c["providers"])
    prov = dict(provs.get(pid) or {})
    if not prov:
        raise ApiError(404, "That service is not set up.")
    if isinstance(b.get("models"), list):
        chosen = {}
        for m in b["models"][:200]:
            if isinstance(m, dict) and isinstance(m.get("id"), str) and m["id"].strip() and "@" not in m["id"]:
                ctx = m.get("ctx")
                chosen[clean_str(m["id"], 200).strip()] = {"ctx": int(ctx) if isinstance(ctx, (int, float)) and ctx > 0 else None,
                                                           "vision": bool(m.get("vision")), "free": m.get("free") if isinstance(m.get("free"), bool) else None}
        prov["models"] = chosen
    if isinstance(b.get("key"), str) and b["key"].strip():
        test = dict(prov, key=clean_str(b["key"], 400).strip())
        cloud_list(test)
        prov["key"] = test["key"]
    provs[pid] = prov
    c["providers"] = provs
    cloud_save(c)
    _thinks.clear()
    h.send_json({"provider": cloud_public(pid, prov, True)})


@route("DELETE", r"/api/cloud/providers/(?P<pid>[a-z0-9-]+)")
def api_cloud_remove(h, pid):
    h.read_body(MAX_JSON)
    cloud_edit_check(h)
    c = dict(cloud_cfg())
    provs = dict(c["providers"])
    provs.pop(pid, None)
    c["providers"] = provs
    cloud_save(c)
    h.send_json({"ok": True})


@route("GET", r"/api/cloud/providers/(?P<pid>[a-z0-9-]+)/status")
def api_cloud_status(h, pid):
    """What the provider itself says about your account, where it can be asked (OpenRouter: credit and free requests left)."""
    prov = cloud_cfg()["providers"].get(pid)
    if not prov:
        raise ApiError(404, "That service is not set up.")
    if prov.get("preset") != "openrouter":
        return h.send_json({"info": None})
    conn = None
    try:
        conn, r = cloud_http(prov, "GET", "https://openrouter.ai/api/v1/key", timeout=15)
        raw = r.read()
        if r.status != 200:
            raise ApiError(400, cloud_error(prov, "your key", r.status, raw))
        d = (json.loads(raw) or {}).get("data") or {}
    except (OSError, http.client.HTTPException, ValueError):
        raise ApiError(502, "OpenRouter did not answer.")
    finally:
        if conn is not None:
            conn.close()
    free = d.get("free_model_daily_requests") or d.get("free_requests") or None
    h.send_json({"info": {"free_tier": d.get("is_free_tier"), "spent": d.get("usage"), "limit": d.get("limit"),
                          "left": d.get("limit_remaining"), "free_day": free if isinstance(free, dict) else None}})


@route("POST", r"/api/cloud/providers/(?P<pid>[a-z0-9-]+)/try")
def api_cloud_try(h, pid):
    """One short question to a model, to see that it answers (it counts as one request)."""
    prov = cloud_cfg()["providers"].get(pid)
    if not prov:
        raise ApiError(404, "That service is not set up.")
    mid = clean_str(h.read_json().get("model"), 200).strip()
    t0 = time.time()
    status, data = ollama_json("POST", "/api/chat", {"model": "%s@%s" % (mid, pid), "stream": False, "options": {"num_predict": 60, "temperature": 0.7},
                                                     "messages": [{"role": "user", "content": "Say hello in one short sentence."}]}, timeout=90)
    if status != 200:
        raise ApiError(400, data.get("error") or "No answer.")
    h.send_json({"text": THINK_RE.sub("", (data.get("message") or {}).get("content") or "").strip()[:300], "seconds": round(time.time() - t0, 1)})



@route("GET", "/api/ollama/models")
def api_models(h):
    try:
        status, data = ollama_json("GET", "/api/tags")
    except (OSError, http.client.HTTPException):
        return h.send_json({"ok": False, "url": ollama_url(), "error": unreachable_msg(), "models": []})
    ram = total_ram_gb()
    speeds = kv_get("reading_speed") or {}
    models = []
    for m in (data.get("models") or []):
        det = m.get("details") or {}
        name = m.get("name") or m.get("model")
        sz = m.get("size") or 0
        sp = speeds.get(name) if isinstance(speeds, dict) else None
        is_c = bool(m.get("cloud"))
        models.append({"name": name, "size": sz,
                       "family": det.get("family") or "", "params": det.get("parameter_size") or "",
                       "quant": det.get("quantization_level") or "", "modified": m.get("modified_at") or "",
                       "cloud": m.get("cloud") or None,
                       "fit": "" if is_c else model_fit(sz, ram),
                       "tps": round(float(sp.get("tps")), 1) if isinstance(sp, dict) and sp.get("tps") else None})
    models.sort(key=lambda m: m["name"] or "")
    h.send_json({"ok": status == 200, "url": ollama_url(), "models": models, "ollama_down": bool(data.get("ollama_down")),
                 "error": None if status == 200 else (data.get("error") or "Ollama returned an error.")})


@route("POST", "/api/ollama/benchmark")
def api_ollama_benchmark(h):
    if not h.is_local:
        raise ApiError(403, "Benchmarking runs only on this computer.")
    b = h.read_json()
    name = clean_str(b.get("model"), 200)
    if not name or is_cloud(name):
        raise ApiError(400, "Choose an installed local Ollama model.")
    payload = {"model": name, "prompt": "Count slowly from 1 to 40 with a short note on each number.",
               "stream": True, "options": {"num_predict": 64, "temperature": 0.2}}
    if model_thinks(name):
        payload["think"] = False
    t0 = time.time()
    conn = None
    tokens = 0
    eval_ns = 0
    load_ns = 0
    try:
        conn = ollama_conn(timeout=30)
        conn.request("POST", "/api/generate", body=json.dumps(with_threads(payload)).encode(),
                     headers={"Content-Type": "application/json"})
        r = conn.getresponse()
        if r.status != 200:
            raise ApiError(502, f"Ollama returned status {r.status}.")
        while True:
            if time.time() - t0 > 8.0:
                break
            line = r.readline()
            if not line:
                break
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if ev.get("response"):
                tokens += 1
            if ev.get("done"):
                eval_ns = int(ev.get("eval_duration") or 0)
                tokens = int(ev.get("eval_count") or tokens)
                load_ns = int(ev.get("load_duration") or 0)
                break
    except ApiError:
        raise
    except (OSError, http.client.HTTPException) as e:
        raise ApiError(502, unreachable_msg())
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    elapsed = max(0.05, (eval_ns / 1e9) if eval_ns > 0 else (time.time() - t0))
    tps = round(max(0.1, tokens / elapsed), 1)
    load_s = round(load_ns / 1e9, 2) if load_ns else 0.0
    speeds = kv_get("reading_speed") or {}
    if not isinstance(speeds, dict):
        speeds = {}
    cur = speeds.get(name) if isinstance(speeds.get(name), dict) else {}
    cur["tps"] = tps
    cur["load"] = load_s
    speeds[name] = cur
    kv_set("reading_speed", speeds)
    h.send_json({"model": name, "tps": tps, "load_s": load_s, "tokens": tokens, "ram_gb": total_ram_gb()})


@route("GET", "/api/ollama/ps")
def api_ps(h):
    """The models Ollama is holding in memory right now."""
    try:
        status, data = ollama_json("GET", "/api/ps")
    except (OSError, http.client.HTTPException):
        return h.send_json({"ok": False, "models": []})
    h.send_json({"ok": status == 200, "models": [
        {"name": m.get("name") or m.get("model"), "size": m.get("size") or 0, "vram": m.get("size_vram") or 0,
         "expires": m.get("expires_at") or ""} for m in (data.get("models") or [])]})


@route("POST", "/api/ollama/unload")
def api_unload(h):
    name = clean_str(h.read_json().get("name"), 200)
    try:
        status, data = ollama_json("POST", "/api/generate", {"model": name, "keep_alive": 0}, timeout=30)
    except (OSError, http.client.HTTPException):
        raise ApiError(502, unreachable_msg())
    if status != 200:
        raise ApiError(400, data.get("error") or "Ollama couldn't unload that model.")
    h.send_json({"ok": True})


@route("POST", "/api/ollama/ask")
def api_ollama_ask(h):
    b = h.read_json()
    model, prompt = clean_str(b.get("model"), 200).strip(), clean_str(b.get("prompt"), 12000).strip()
    if not model or not prompt:
        raise ApiError(400, "Choose a base model first.")
    body = {"model": model, "stream": False, "messages": [{"role": "user", "content": prompt}],
            "options": {"temperature": 1.0, "num_predict": 900}}
    if clean_str(b.get("system"), 400000).strip():
        body["messages"].insert(0, {"role": "system", "content": clean_str(b["system"], 400000)})
        body["options"] = dict(clean_params(b.get("options")), num_predict=400)
    if b.get("json"):
        body["format"] = "json"
    if model_thinks(model):
        body["think"] = False
    try:
        status, data = ollama_json("POST", "/api/chat", body, timeout=900)
    except (OSError, http.client.HTTPException):
        raise ApiError(502, unreachable_msg())
    if status != 200:
        raise ApiError(400, data.get("error") or "Ollama returned an error.")
    h.send_json({"text": THINK_RE.sub("", (data.get("message") or {}).get("content") or "").strip()})


@route("GET", "/api/ollama/show")
def api_show(h):
    name = h.query.get("name", "")
    try:
        status, data = ollama_json("POST", "/api/show", {"model": name, "name": name}, timeout=15)
    except (OSError, http.client.HTTPException):
        raise ApiError(502, unreachable_msg())
    if status != 200:
        raise ApiError(404, data.get("error") or "Model not found.")
    info = data.get("model_info") or {}
    ctx = next((v for k, v in info.items() if k.endswith(".context_length")), None)
    h.send_json({"system": data.get("system") or "", "parameters": data.get("parameters") or "",
                 "capabilities": data.get("capabilities") or [], "context_length": ctx,
                 "details": data.get("details") or {}})


@route("DELETE", "/api/ollama/models")
def api_model_delete(h):
    name = clean_str(h.read_json().get("name"), 200)
    split = cloud_split(name)
    if split:  # a cloud model is not downloaded: it only leaves your list
        cloud_edit_check(h)
        c = dict(cloud_cfg())
        provs = dict(c["providers"])
        prov = dict(provs[split[0]])
        prov["models"] = {k: v for k, v in (prov.get("models") or {}).items() if k != split[2]}
        provs[split[0]] = prov
        c["providers"] = provs
        cloud_save(c)
        return h.send_json({"ok": True})
    try:
        status, data = ollama_json("DELETE", "/api/delete", {"model": name, "name": name}, timeout=30)
    except (OSError, http.client.HTTPException):
        raise ApiError(502, unreachable_msg())
    if status != 200:
        raise ApiError(400, data.get("error") or "Ollama couldn't delete that model.")
    h.send_json({"ok": True})


@route("POST", "/api/ollama/pull")
def api_pull(h):
    name = clean_str(h.read_json().get("name"), 200).strip()
    if not name:
        raise ApiError(400, "Enter a model name, for example llama3.2")
    conn = None
    try:
        conn = ollama_conn(timeout=8)
        conn.request("POST", "/api/pull", body=json.dumps({"model": name, "name": name, "stream": True}).encode(),
                     headers={"Content-Type": "application/json"})
        if conn.sock:
            conn.sock.settimeout(600)
        resp = conn.getresponse()
    except (OSError, http.client.HTTPException):
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        raise ApiError(502, unreachable_msg())
    try:
        if resp.status != 200:
            raw = resp.read()
            try:
                msg = json.loads(raw).get("error")
            except ValueError:
                msg = None
            raise ApiError(400, msg or "Ollama couldn't download that model.")
        h.start_stream()
        last = 0
        try:
            while True:
                line = resp.readline()
                if not line:
                    break
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                final = obj.get("error") or obj.get("status") == "success"
                if final or time.time() - last > 0.15:
                    last = time.time()
                    h.emit(obj)
            h.end_stream()
        except OSError:
            h.close_connection = True
    finally:
        conn.close()


def library_path(rel):
    full = os.path.realpath(os.path.join(LIBRARY_DIR, rel or ""))
    ext = os.path.splitext(full)[1].lower()
    if not full.startswith(os.path.realpath(LIBRARY_DIR) + os.sep) or not os.path.isfile(full) or (ext != ".pdf" and ext not in LIBRARY_TEXT):
        raise ApiError(404, "That file is not in the files folder.")
    return full


def digest_file(full):
    return os.path.join(cfg.DATA_DIR, "digests", hashlib.sha1(full.encode()).hexdigest() + ".json")


def read_digest(full):
    """The saved summary of a file, as long as the file has not changed since."""
    try:
        with open(digest_file(full), encoding="utf-8") as f:
            d = json.load(f)
        st = os.stat(full)
        return d if d.get("size") == st.st_size and abs(d.get("mtime", 0) - st.st_mtime) < 1 else None
    except (OSError, ValueError):
        return None


def library_text(full):
    if full.lower().endswith(".pdf"):
        work = tempfile.mkdtemp(prefix="pdf-", dir=os.path.join(cfg.DATA_DIR, "tmp") if os.path.isdir(os.path.join(cfg.DATA_DIR, "tmp")) else None)
        try:
            return convert_pdf(full, work)[0]
        finally:
            shutil.rmtree(work, ignore_errors=True)
    with open(full, "rb") as f:
        return f.read(MAX_PDF_TEXT * 2).decode("utf-8", "replace").replace("\x00", "")


DIGESTS = {}  # path -> {"done": n, "total": n, "error": str} while a summary is being written


def digest_job(full, model):
    state = DIGESTS[full]
    try:
        bg_yield(15.0)
        text = library_text(full)
        size = 7000
        chunks = [text[i:i + size] for i in range(0, len(text), size)][:60] or [""]
        state["total"] = len(chunks) + (1 if len(chunks) > 1 else 0)
        name = os.path.basename(full)

        def ask(prompt, limit):
            body = {"model": model, "stream": False, "messages": [{"role": "user", "content": prompt}],
                    "options": {"temperature": 0.2, "num_predict": limit, "num_ctx": 4096}}
            if model_thinks(model):
                body["think"] = False
            status, data = ollama_json("POST", "/api/chat", body, timeout=3600)
            if status != 200:
                raise RuntimeError(data.get("error") or "Ollama returned an error.")
            return THINK_RE.sub("", (data.get("message") or {}).get("content") or "").strip()

        notes = []
        for i, chunk in enumerate(chunks):
            notes.append(ask("Below is part %d of %d of the document \"%s\". List its essential content as compact bullet points: "
                             "facts, figures, names, definitions, results, conclusions. Keep specific numbers. No preamble.\n\n%s"
                             % (i + 1, len(chunks), name, chunk), 450))
            state["done"] = i + 1
        result = "\n".join(notes)
        if len(chunks) > 1 and len(result) > 9000:
            result = ask("These are notes taken part by part from the document \"%s\". Merge them into one organised summary "
                         "with short headings, at most 700 words, keeping every specific fact, number and name.\n\n%s"
                         % (name, result[:24000]), 1100)
        st = os.stat(full)
        with open(digest_file(full), "w", encoding="utf-8") as f:
            json.dump({"path": full, "size": st.st_size, "mtime": st.st_mtime, "model": model, "text": result, "at": now()}, f)
        DIGESTS.pop(full, None)
    except Exception as e:  # shown next to the file
        state["error"] = getattr(e, "message", None) or str(e) or "The summary could not be written."


@route("GET", "/api/library")
def api_library(h):
    out = []
    for folder, dirs, files in os.walk(LIBRARY_DIR):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        rel = os.path.relpath(folder, LIBRARY_DIR)
        for fn in sorted(files, key=str.lower):
            ext = os.path.splitext(fn)[1].lower()
            if fn.startswith(".") or fn == "README.txt" or (ext != ".pdf" and ext not in LIBRARY_TEXT) or len(out) >= 2000:
                continue
            full = os.path.realpath(os.path.join(folder, fn))
            job = DIGESTS.get(full)
            d = None if job else read_digest(full)
            out.append({"path": fn if rel == "." else rel.replace(os.sep, "/") + "/" + fn, "size": os.path.getsize(full),
                        "digest": "working" if job and not job.get("error") else "ready" if d else "none",
                        "progress": "%d of %d" % (job.get("done", 0), job.get("total", 0)) if job and job.get("total") else "",
                        "error": job.get("error") if job else None, "by": d.get("model") if d else None})
    h.send_json({"files": out, "dir": LIBRARY_DIR if h.is_local else None})


@route("POST", "/api/library/upload")
def api_library_upload(h):
    """Adds a document to the files folder from the browser, so nobody has to go looking for the folder."""
    name = os.path.basename(clean_str(h.query.get("name"), 200).replace("\\", "/")).strip().lstrip(".")
    name = re.sub(r"[^\w .()\[\]+,'-]", "_", name)[:120].strip()
    ext = os.path.splitext(name)[1].lower()
    if not name or (ext != ".pdf" and ext not in LIBRARY_TEXT):
        raise ApiError(400, "Only PDFs and text files (notes, Markdown, code, CSV...) can go in the files folder.")
    body = h.read_body(MAX_PDF)
    if ext == ".pdf" and body[:1024].find(b"%PDF-") < 0:
        raise ApiError(400, "That file is not a PDF.")
    if shutil.disk_usage(ROOT).free < len(body) + 50 * 1024 * 1024:
        raise ApiError(507, "There is not enough free space on the disk for this file.")
    os.makedirs(LIBRARY_DIR, exist_ok=True)
    stem, n, target = os.path.splitext(name)[0], 1, os.path.join(LIBRARY_DIR, name)
    while os.path.exists(target):
        n += 1
        target = os.path.join(LIBRARY_DIR, "%s (%d)%s" % (stem, n, ext))
    with open(target, "wb") as f:
        f.write(body)
    h.send_json({"path": os.path.basename(target)})


@route("POST", "/api/library/remove")
def api_library_remove(h):
    full = library_path(clean_str(h.read_json().get("path"), 600))
    os.remove(full)
    try:
        os.remove(digest_file(full))
    except OSError:
        pass
    h.send_json({"ok": True})


@route("GET", "/api/guide/model-brief")
def api_model_brief(h):
    """The instructions you hand to a strong AI so that it writes a model file this app can import."""
    try:
        with open(os.path.join(WEB_DIR, "guide", "model-brief.md"), encoding="utf-8") as f:
            h.send_json({"text": f.read()})
    except OSError:
        raise ApiError(404, "The guide folder is missing from the app.")


@route("GET", "/api/guide/tool-brief")
def api_tool_brief(h):
    """The instructions you hand to a strong AI so that it writes a .l1oid-tool bundle."""
    try:
        with open(os.path.join(WEB_DIR, "guide", "tool-brief.md"), encoding="utf-8") as f:
            h.send_json({"text": f.read()})
    except OSError:
        raise ApiError(404, "The guide folder is missing from the app.")


@route("POST", "/api/library/read")
def api_library_read(h):
    b = h.read_json()
    full = library_path(clean_str(b.get("path"), 600))
    if b.get("digest"):
        d = read_digest(full)
        if not d:
            raise ApiError(404, "There is no summary of this file yet.")
        return h.send_json({"content": d["text"], "name": os.path.basename(full) + " (summary)"})
    text = library_text(full)
    if len(text.encode("utf-8", "ignore")) > MAX_PDF_TEXT:
        raise ApiError(413, "This file holds too much text to attach whole. Attach its summary instead.")
    h.send_json({"content": text, "name": os.path.basename(full)})


@route("POST", "/api/library/digest")
def api_library_digest(h):
    b = h.read_json()
    full = library_path(clean_str(b.get("path"), 600))
    model = clean_str(b.get("model"), 200).strip()
    if not model:
        raise ApiError(400, "Choose the model that should read the file.")
    if full in DIGESTS and not DIGESTS[full].get("error"):
        raise ApiError(409, "This file is already being summarised.")
    DIGESTS[full] = {"done": 0, "total": 0}
    threading.Thread(target=digest_job, args=(full, model), daemon=True).start()
    h.send_json({"ok": True})


@route("GET", "/api/qr.svg")
def api_qr(h):
    h.send_bytes(200, qr_svg(clean_str(h.query.get("text"), 200)).encode(), "image/svg+xml", {"Cache-Control": "no-store"})


# ---------------------------------------------------------------------------------------------- about you, and the weather
# Your birthday and your town, in Settings > Account. The town is used only for the weather in Today:
# open-meteo.com is asked with its coordinates, at most once an hour and only when a page wants it. The last
# answer is kept, so with no internet the weather stays the last one seen, with its time.
WEATHER_EVERY = 3600
WMO = {0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Fog", 51: "Light drizzle", 53: "Drizzle",
       55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain",
       66: "Freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
       80: "Showers", 81: "Showers", 82: "Heavy showers", 85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm",
       96: "Thunderstorm with hail", 99: "Thunderstorm with hail"}
WEATHER_LOCKS = {}
METEO = os.environ.get("L1OID_METEO") or "https://api.open-meteo.com"  # (another address only for tests)
GEO = os.environ.get("L1OID_METEO") or "https://geocoding-api.open-meteo.com"


def about_get(uid):
    a = kv_get("about:%s" % uid) or {}
    return {"birthday": a.get("birthday") or "", "town": a.get("town")}


def get_json_url(url, timeout=8):
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": "L1oid/%s" % VERSION})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def find_town(name):
    q = urllib.parse.urlencode({"name": name, "count": 1, "format": "json"})
    try:
        hit = ((get_json_url(GEO + "/v1/search?" + q) or {}).get("results") or [None])[0]
    except (OSError, ValueError):
        raise ApiError(502, "I could not reach open-meteo.com to find your town: is the computer online?")
    if not hit:
        raise ApiError(404, "I could not find that town: try its name in English, or with the country (Lisbon, Portugal).")
    return {"name": ", ".join(x for x in (hit.get("name"), hit.get("country")) if x), "lat": hit["latitude"], "lon": hit["longitude"],
            "tz": hit.get("timezone") or "auto"}


def weather_get(uid, fresh=False):
    """{town, at, now: {t, code, words, day, rain}, days: [{date, max, min, code, words, rain_chance}], stale, error}
    or None when no town is set. Asked again only when the last answer is over an hour old (or fresh=True)."""
    town = about_get(uid)["town"]
    if not town:
        return None
    k = "weather:%s" % uid
    with WEATHER_LOCKS.setdefault(uid, threading.Lock()):
        last = kv_get(k) or {}
        if last.get("town") == town["name"] and not fresh and time.time() - (last.get("at") or 0) < WEATHER_EVERY:
            return dict(last, stale=False)
        q = urllib.parse.urlencode({"latitude": town["lat"], "longitude": town["lon"], "timezone": town.get("tz") or "auto", "forecast_days": 3,
                                    "current": "temperature_2m,apparent_temperature,precipitation,weather_code,is_day,wind_speed_10m",
                                    "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset"})
        try:
            d = get_json_url(METEO + "/v1/forecast?" + q)
        except (OSError, ValueError) as e:  # offline: the last one, with its time
            if last.get("town") == town["name"]:
                return dict(last, stale=True, error=str(e)[:200])
            return {"town": town["name"], "at": 0, "now": None, "days": [], "stale": True, "error": "No weather yet: the computer seems offline."}
        c, dl = d.get("current") or {}, d.get("daily") or {}
        code = int(c.get("weather_code") or 0)
        out = {"town": town["name"], "at": time.time(),
               "now": {"t": c.get("temperature_2m"), "feels": c.get("apparent_temperature"), "code": code, "words": WMO.get(code, ""),
                       "day": bool(c.get("is_day")), "rain": c.get("precipitation") or 0, "wind": c.get("wind_speed_10m")},
               "days": [{"date": dl["time"][i], "max": dl["temperature_2m_max"][i], "min": dl["temperature_2m_min"][i],
                         "code": int(dl["weather_code"][i] or 0), "words": WMO.get(int(dl["weather_code"][i] or 0), ""),
                         "rain_chance": (dl.get("precipitation_probability_max") or [None] * 9)[i],
                         "sunrise": (dl.get("sunrise") or [""] * 9)[i][-5:], "sunset": (dl.get("sunset") or [""] * 9)[i][-5:]}
                        for i in range(len(dl.get("time") or []))]}
        kv_set(k, out)
        return dict(out, stale=False)


@route("GET", "/api/about")
def api_about_get(h):
    h.send_json(about_get(h.user["id"]))


@route("POST", "/api/about")
def api_about_set(h):
    """{birthday: "YYYY-MM-DD" or "MM-DD" or "", town: "Lisbon" or ""}"""
    b = h.read_json()
    k = "about:%s" % h.user["id"]
    cur = kv_get(k) or {}
    if "birthday" in b:
        v = clean_str(b["birthday"], 10).strip()
        if v and not re.fullmatch(r"(\d{4}-)?\d{2}-\d{2}", v):
            raise ApiError(400, "The birthday is a date.")
        cur["birthday"] = v
    if "town" in b:
        name = clean_str(b["town"], 80).strip()
        cur["town"] = find_town(name) if name else None
    kv_set(k, cur)
    h.send_json(about_get(h.user["id"]))


@route("GET", "/api/weather")
def api_weather(h):
    h.send_json({"weather": weather_get(h.user["id"], fresh=h.query.get("fresh") == "1")})



def system_health():
    """Lightweight status of external tools (no heavy imports)."""
    import importlib.util
    out = []
    ol_ok = False
    conn = None
    try:
        conn = ollama_direct(1)
        conn.request("GET", "/api/tags")
        ol_ok = conn.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        ol_ok = False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    if ol_ok:
        out.append({"id": "ollama", "label": "Ollama", "ok": True, "detail": "Running", "cmd": ""})
    elif shutil.which("ollama"):
        out.append({"id": "ollama", "label": "Ollama", "ok": False, "detail": "Installed, not running", "cmd": "ollama serve"})
    else:
        out.append({"id": "ollama", "label": "Ollama", "ok": False, "detail": "Not installed", "cmd": "curl -fsSL https://ollama.com/install.sh | sh"})

    tools = pdf_tools()
    if tools:
        out.append({"id": "pdf", "label": "PDF reader", "ok": True, "detail": tools[0][0], "cmd": ""})
    else:
        out.append({"id": "pdf", "label": "PDF reader", "ok": False, "detail": "Missing (needed for PDF attachments & Books)", "cmd": "sudo apt install poppler-utils"})

    if shutil.which("ffmpeg"):
        out.append({"id": "ffmpeg", "label": "FFmpeg", "ok": True, "detail": "Ready (MP3 export & video audio)", "cmd": ""})
    else:
        out.append({"id": "ffmpeg", "label": "FFmpeg", "ok": False, "detail": "Optional (for Books MP3 & video Transcribe)", "cmd": "sudo apt install ffmpeg"})

    try:
        has_stt = importlib.util.find_spec("faster_whisper") is not None
    except (ImportError, ValueError):
        has_stt = False
    try:
        has_tts = importlib.util.find_spec("piper") is not None or importlib.util.find_spec("kokoro_onnx") is not None
    except (ImportError, ValueError):
        has_tts = False
    if has_stt and has_tts:
        out.append({"id": "voice", "label": "Voice (STT / TTS)", "ok": True, "detail": "Ready", "cmd": ""})
    else:
        out.append({
            "id": "voice", "label": "Voice (STT / TTS)", "ok": False,
            "detail": "Partial" if (has_stt or has_tts) else "Optional (Voice, Transcribe, Books)",
            "cmd": "python3 -m pip install --user faster-whisper piper-tts",
        })

    if os.name == "posix":
        has_desk = bool(shutil.which("xdotool")) and bool(shutil.which("xclip") or shutil.which("xsel"))
        out.append({
            "id": "desktop", "label": "Desktop tools", "ok": has_desk,
            "detail": "Ready (Quick Bar & Actions)" if has_desk else "Optional (for Quick Bar & Actions)",
            "cmd": "" if has_desk else "sudo apt install xdotool xclip",
        })
    return out


@route("GET", "/api/config")
def api_config_get(h):
    tools = pdf_tools()
    set_lan_url()  # the network may have changed since the start (a phone's hotspot): the address shown is the one now
    h.send_json({"ollama_url": ollama_url(), "ollama_locked": bool(CFG["ollama_cli"]),
                 "can_edit": h.is_local, "lan": CFG["lan"], "lan_locked": CFG["lan_cli"],
                 "lan_url": CFG.get("lan_url"), "https": CFG["https"], "app_name": DEFAULT_NAME,
                 "pdf_tool": tools[0][0] if tools else None,
                 "health": system_health() if h.is_local else [],
                 "data_dir": cfg.DATA_DIR if h.is_local else None,
                 "themes_dir": THEMES_DIR if h.is_local else None,
                 "fonts_dir": FONTS_DIR if h.is_local else None,
                 "files_dir": LIBRARY_DIR if h.is_local else None,
                 **({k: v for hook in CHAT_HOOKS if hook.get("on_config_get") for k, v in (hook["on_config_get"](h) or {}).items()}),
                 "num_thread": cpu_threads(), "cpu_count": os.cpu_count() or 0, "cpu_cores": physical_cores(),
                 "one_model": bool(kv_get("one_model", True))})


@route("PATCH", "/api/config")
def api_config_set(h):
    b = h.read_json()
    if not h.is_local:
        raise ApiError(403, "These settings can only be changed on the computer this app runs on.")
    if "ollama_url" in b:
        kv_set("ollama_url", normalize_ollama_url(clean_str(b["ollama_url"], 300)))
    for hook in CHAT_HOOKS:
        fn = hook.get("on_config_set")
        if fn:
            fn(b)
    if "num_thread" in b:
        try:
            n = max(0, min(64, int(b["num_thread"] or 0)))
        except (TypeError, ValueError):
            raise ApiError(400, "Choose a number of threads.")
        if n != cpu_threads():
            kv_set("num_thread", n)
            # a loaded model keeps the threads it was loaded with: let it go, the next reply loads it with the new number
            try:
                status, data = ollama_json("GET", "/api/ps", timeout=3)
                for m in (data.get("models") or []) if status == 200 else []:
                    ollama_json("POST", "/api/generate", {"model": m.get("name") or m.get("model"), "keep_alive": 0}, timeout=30)
            except (OSError, http.client.HTTPException, ValueError):
                pass
    if "one_model" in b:
        kv_set("one_model", bool(b["one_model"]))
    if "lan" in b:
        if CFG["lan_cli"]:
            raise ApiError(400, "Network access was switched on with --lan when the app was started.")
        want = bool(b["lan"])
        kv_set("lan", want)
        if want != CFG["lan"]:
            CFG["lan"] = want
            set_lan_url()
            rebind_soon()
    api_config_get(h)


SHARE_SKIP_DIRS = {"__pycache__", ".git", "node_modules"}


@route("GET", "/api/share.zip")
def api_share(h):
    """The app itself, ready to hand to someone else: no accounts, no chats, no pictures."""
    if not h.is_local:
        raise ApiError(403, "This can only be done on the computer this app runs on.")
    data_real = os.path.realpath(cfg.DATA_DIR)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for folder, dirs, files in os.walk(ROOT):
            dirs[:] = sorted(d for d in dirs if d not in SHARE_SKIP_DIRS and not d.startswith(".")
                             and not (folder == ROOT and d == "data")
                             and os.path.realpath(os.path.join(folder, d)) != data_real)
            for fn in sorted(files):
                full = os.path.join(folder, fn)
                if (fn.startswith(".") or fn.endswith((".pyc", ".zip", ".db", ".pem", ".tmp")) or os.path.islink(full)
                        or (os.path.relpath(folder, ROOT).split(os.sep)[0] in ("files", "pictures") and fn != "README.txt")):
                    continue
                arc = os.path.join("L1oid", os.path.relpath(full, ROOT))
                info = zipfile.ZipInfo.from_file(full, arc)
                info.compress_type = zipfile.ZIP_DEFLATED
                with open(full, "rb") as f:
                    z.writestr(info, f.read())
    name = "%s-clean-copy.zip" % safe_name(CFG["name"], "app").lower()
    h.send_bytes(200, buf.getvalue(), "application/zip",
                 {"Cache-Control": "no-store", "X-Filename": urllib.parse.quote(name),
                  "Content-Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(name)})


@route("GET", "/api/vault")
def api_vault_get(h):
    with VAULT["lock"]:
        unlocked = VAULT["key"] is not None
    h.send_json({"available": _aesgcm() is not None, "enabled": bool(kv_get("vault")), "unlocked": unlocked})


@route("POST", "/api/vault/setup")
def api_vault_setup(h):
    if not h.is_local:
        raise ApiError(403, "Vault setup is only available on this computer.")
    if _aesgcm() is None:
        raise ApiError(400, "Install `cryptography` (`pip install cryptography`) to enable Vault encryption.")
    b = h.read_json()
    pw = str(b.get("passphrase") or "")
    if len(pw) < 6:
        raise ApiError(400, "Passphrase must be at least 6 characters.")
    if kv_get("vault"):
        raise ApiError(409, "Vault encryption is already enabled.")
    salt = os.urandom(16)
    k = _scrypt_key(pw, salt)
    check = _encrypt_bytes(b"l1oid-vault-v1", key=k)
    cur_cloud = cloud_cfg()
    kv_set("vault", {"salt": base64.b64encode(salt).decode("ascii"), "check": check})
    with VAULT["lock"]:
        VAULT["key"] = k
    cloud_save(cur_cloud)
    h.send_json({"ok": True, "enabled": True, "unlocked": True})


@route("POST", "/api/vault/unlock")
def api_vault_unlock(h):
    b = h.read_json()
    pw = str(b.get("passphrase") or "")
    vmeta = kv_get("vault")
    if not isinstance(vmeta, dict) or not vmeta.get("salt") or not vmeta.get("check"):
        raise ApiError(400, "Vault encryption is not enabled.")
    k = _scrypt_key(pw, base64.b64decode(vmeta["salt"]))
    plain = _decrypt_bytes(vmeta["check"], key=k)
    if plain != b"l1oid-vault-v1":
        raise ApiError(403, "Wrong vault passphrase.")
    with VAULT["lock"]:
        VAULT["key"] = k
    with CLOUD_LOCK:
        CLOUD["cfg"] = None
    h.send_json({"ok": True, "unlocked": True})


@route("POST", "/api/vault/lock")
def api_vault_lock(h):
    h.read_body(1024)
    with VAULT["lock"]:
        VAULT["key"] = None
    with CLOUD_LOCK:
        CLOUD["cfg"] = None
    h.send_json({"ok": True, "unlocked": False})


@route("POST", "/api/vault/disable")
def api_vault_disable(h):
    if not h.is_local:
        raise ApiError(403, "Vault settings can only be changed on this computer.")
    b = h.read_json()
    pw = str(b.get("passphrase") or "")
    vmeta = kv_get("vault")
    if not isinstance(vmeta, dict) or not vmeta.get("salt") or not vmeta.get("check"):
        raise ApiError(400, "Vault encryption is not enabled.")
    k = _scrypt_key(pw, base64.b64decode(vmeta["salt"]))
    if _decrypt_bytes(vmeta["check"], key=k) != b"l1oid-vault-v1":
        raise ApiError(403, "Wrong vault passphrase.")
    with VAULT["lock"]:
        VAULT["key"] = k
    with CLOUD_LOCK:
        CLOUD["cfg"] = None
    cur_cloud = cloud_cfg()
    kv_set("vault", None)
    with VAULT["lock"]:
        VAULT["key"] = None
    cloud_save(cur_cloud)
    h.send_json({"ok": True, "enabled": False, "unlocked": False})


def _build_backup_bundle(user_row):
    uid = user_row["id"]
    c = db()
    ref_files = set()
    if user_row["avatar"]:
        ref_files.add(user_row["avatar"])
    personas = []
    for row in c.execute("SELECT id, data, created, updated FROM personas WHERE user_id=? ORDER BY created", (uid,)).fetchall():
        try:
            pd = json.loads(row["data"])
            for fk in ("avatar", "background"):
                if pd.get(fk):
                    ref_files.add(pd[fk])
            personas.append({"id": row["id"], "data": pd, "created": row["created"], "updated": row["updated"]})
        except ValueError:
            continue
    templates = []
    for row in c.execute("SELECT id, data, created, updated FROM templates WHERE user_id=? ORDER BY created", (uid,)).fetchall():
        try:
            templates.append({"id": row["id"], "data": json.loads(row["data"]), "created": row["created"], "updated": row["updated"]})
        except ValueError:
            continue
    folders = []
    proj_root = os.path.join(cfg.DATA_DIR, "projects")
    for row in c.execute("SELECT id, name, collapsed, style, created FROM folders WHERE user_id=? ORDER BY created", (uid,)).fetchall():
        try:
            fstyle = json.loads(row["style"] or "{}")
        except ValueError:
            fstyle = {}
        item = {"id": row["id"], "name": row["name"], "collapsed": bool(row["collapsed"]), "style": fstyle, "created": row["created"]}
        pdir = os.path.join(proj_root, row["id"])
        pjson = os.path.join(pdir, "project.json")
        if os.path.isfile(pjson):
            try:
                with open(pjson, encoding="utf-8") as f:
                    pdata = json.load(f)
                pfiles = []
                fdir = os.path.join(pdir, "files")
                if os.path.isdir(fdir):
                    for fn in sorted(os.listdir(fdir))[:40]:
                        fp = os.path.join(fdir, fn)
                        if not os.path.isfile(fp) or os.path.getsize(fp) > 2 * 1024 * 1024:
                            continue
                        try:
                            with open(fp, encoding="utf-8") as pf:
                                clean_fn = fn[:-4] if fn.lower().endswith(".txt") else fn
                                pfiles.append({"name": clean_fn, "text": pf.read()})
                        except (OSError, UnicodeDecodeError):
                            continue
                item["project"] = {
                    "instructions": pdata.get("instructions") or "",
                    "about": pdata.get("about") or "",
                    "search": pdata.get("search") or "words",
                    "amount": pdata.get("amount") or 3,
                    "sources": pdata.get("sources", True),
                    "embed": pdata.get("embed") or "",
                    "off": bool(pdata.get("off", False)),
                    "files": pfiles,
                }
            except (OSError, ValueError):
                pass
        folders.append(item)
    chats = []
    for row in c.execute(
        "SELECT id, folder_id, persona_id, model, title, auto_title, created, updated, overrides, memory FROM chats WHERE user_id=? AND deleted IS NULL AND temp=0 ORDER BY created",
        (uid,),
    ).fetchall():
        msgs = []
        for m in c.execute("SELECT seq, role, content, thinking, attachments, meta, variants, created FROM messages WHERE chat_id=? ORDER BY seq", (row["id"],)).fetchall():
            try:
                meta = json.loads(m["meta"] or "{}")
            except ValueError:
                meta = {}
            try:
                atts = json.loads(m["attachments"] or "[]")
                if not isinstance(atts, list):
                    atts = []
            except ValueError:
                atts = []
            for a in atts:
                if isinstance(a, dict) and a.get("file"):
                    ref_files.add(a["file"])
            msgs.append({"seq": m["seq"], "role": m["role"], "content": m["content"], "thinking": m["thinking"],
                         "attachments": atts, "meta": meta, "variants": m["variants"] or "", "created": m["created"]})
        try:
            ov = json.loads(row["overrides"] or "{}")
        except ValueError:
            ov = {}
        try:
            mem_obj = json.loads(row["memory"] or "{}")
        except ValueError:
            mem_obj = {}
        chats.append({
            "id": row["id"], "folder_id": row["folder_id"], "persona_id": row["persona_id"],
            "model": row["model"], "title": row["title"], "auto_title": bool(row["auto_title"]),
            "created": row["created"], "updated": row["updated"], "overrides": ov, "memory": mem_obj, "messages": msgs,
        })
    files_out = {}
    total_fbytes = 0
    for fid in sorted(ref_files):
        frow = c.execute("SELECT id, mime, size FROM files WHERE id=? AND user_id=?", (fid, uid)).fetchone()
        if not frow:
            continue
        fp = file_path(fid)
        if not os.path.isfile(fp):
            continue
        sz = os.path.getsize(fp)
        if sz > 10 * 1024 * 1024 or total_fbytes + sz > 48 * 1024 * 1024:
            continue
        try:
            with open(fp, "rb") as ff:
                raw_f = ff.read()
            total_fbytes += len(raw_f)
            files_out[fid] = {"mime": frow["mime"] or "application/octet-stream", "b64": base64.b64encode(raw_f).decode("ascii")}
        except OSError:
            continue
    try:
        uset = json.loads(user_row["settings"] or "{}")
    except ValueError:
        uset = {}
    return {
        "format": "l1oid-backup",
        "version": 2,
        "app_version": VERSION,
        "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "user": {"name": user_row["name"], "color": user_row["color"], "avatar": user_row["avatar"], "settings": uset},
        "personas": personas,
        "templates": templates,
        "folders": folders,
        "chats": chats,
        "files": files_out,
        "today": kv_get(f"today:{uid}"),
    }


@route("GET", "/api/account/backup")
def api_account_backup(h):
    """Export the current user's account (v2: includes files/attachments & Today) as JSON."""
    bundle = _build_backup_bundle(h.user)
    raw = json.dumps(bundle, ensure_ascii=False).encode("utf-8")
    fn = "%s-backup-%s.l1oid-backup.json" % (safe_name(h.user["name"], "account").lower(), time.strftime("%Y-%m-%d"))
    h.send_bytes(200, raw, "application/json; charset=utf-8",
                 {"Cache-Control": "no-store", "X-Filename": urllib.parse.quote(fn),
                  "Content-Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(fn)})


@route("POST", "/api/account/backup")
def api_account_backup_enc(h):
    b = h.read_json()
    pw = str(b.get("passphrase") or "")
    bundle = _build_backup_bundle(h.user)
    raw = json.dumps(bundle, ensure_ascii=False).encode("utf-8")
    if pw:
        if len(pw) < 6:
            raise ApiError(400, "Backup passphrase must be at least 6 characters.")
        enc = _encrypt_bytes(raw, passphrase=pw)
        out = json.dumps({"format": "l1oid-backup-encrypted", "version": 2, "app_version": VERSION, "enc": enc}).encode("utf-8")
        fn = "%s-backup-%s.l1oid-backup.enc.json" % (safe_name(h.user["name"], "account").lower(), time.strftime("%Y-%m-%d"))
    else:
        out = raw
        fn = "%s-backup-%s.l1oid-backup.json" % (safe_name(h.user["name"], "account").lower(), time.strftime("%Y-%m-%d"))
    h.send_bytes(200, out, "application/json; charset=utf-8",
                 {"Cache-Control": "no-store", "X-Filename": urllib.parse.quote(fn),
                  "Content-Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(fn)})


@route("GET", "/api/account/backup/schedule")
def api_backup_sched_get(h):
    if not h.is_local:
        raise ApiError(403, "Backup schedule is only available on this computer.")
    h.send_json({"schedule": kv_get("backup_schedule") or {"dir": "", "interval_hours": 0, "last_at": 0}})


@route("PUT", "/api/account/backup/schedule")
def api_backup_sched_put(h):
    if not h.is_local:
        raise ApiError(403, "Backup schedule is only available on this computer.")
    b = h.read_json()
    dpath = clean_str(b.get("dir"), 400).strip()
    hrs = int(clamp(b.get("interval_hours"), 0, 720, 0))
    if hrs > 0 and not dpath:
        raise ApiError(400, "Choose a folder path for automatic backups.")
    cur = kv_get("backup_schedule") or {}
    sched = {"dir": dpath, "interval_hours": hrs, "last_at": float(cur.get("last_at") or 0)}
    kv_set("backup_schedule", sched)
    h.send_json({"schedule": sched})


def _auto_backup_loop():
    while True:
        time.sleep(600)
        try:
            sched = kv_get("backup_schedule")
            if not isinstance(sched, dict) or not sched.get("interval_hours") or not sched.get("dir"):
                continue
            if time.time() - float(sched.get("last_at") or 0) < float(sched["interval_hours"]) * 3600:
                continue
            dest_dir = os.path.abspath(os.path.expanduser(sched["dir"]))
            os.makedirs(dest_dir, exist_ok=True)
            with VAULT["lock"]:
                vk = VAULT["key"]
            users = db().execute("SELECT * FROM users").fetchall()
            for u in users:
                bundle = _build_backup_bundle(u)
                raw = json.dumps(bundle, ensure_ascii=False).encode("utf-8")
                stamp = time.strftime("%Y%m%d-%H%M")
                uname = safe_name(u["name"], "account").lower()
                if vk is not None and _aesgcm() is not None:
                    enc = _encrypt_bytes(raw, key=vk)
                    payload = json.dumps({"format": "l1oid-backup-encrypted", "version": 2, "enc": enc}).encode("utf-8")
                    fn = f"{uname}-auto-{stamp}.l1oid-backup.enc.json"
                else:
                    payload = raw
                    fn = f"{uname}-auto-{stamp}.l1oid-backup.json"
                with open(os.path.join(dest_dir, fn), "wb") as f:
                    f.write(payload)
                autos = sorted(x for x in os.listdir(dest_dir) if x.startswith(f"{uname}-auto-"))
                for old in autos[:-5]:
                    try:
                        os.remove(os.path.join(dest_dir, old))
                    except OSError:
                        pass
            sched["last_at"] = time.time()
            kv_set("backup_schedule", sched)
        except Exception:
            pass


@route("POST", "/api/account/restore")
def api_account_restore(h):
    """Non-destructively import an account backup (v1, v2, or encrypted v2) into the signed-in user."""
    b = h.read_json(64 * 1024 * 1024)
    bundle = b.get("bundle") if isinstance(b.get("bundle"), dict) else b
    if isinstance(bundle, dict) and bundle.get("format") == "l1oid-backup-encrypted":
        pw = str(b.get("passphrase") or "")
        if not pw:
            raise ApiError(400, "Enter the passphrase to decrypt this backup.")
        raw = _decrypt_bytes(bundle.get("enc"), passphrase=pw)
        try:
            bundle = json.loads(raw.decode("utf-8"))
        except ValueError:
            raise ApiError(400, "Decrypted backup is not valid JSON.")
    if not isinstance(bundle, dict) or bundle.get("format") != "l1oid-backup" or bundle.get("version") not in (1, 2):
        raise ApiError(400, "That does not look like a valid L1øıd backup file.")
    uid = h.user["id"]
    c = db()
    now_t = now()
    file_map = {}
    persona_map = {}
    folder_map = {}
    counts = {"personas": 0, "templates": 0, "folders": 0, "projects": 0, "chats": 0, "files": 0}

    restored_projects = []
    with tx():
        raw_files = bundle.get("files") if isinstance(bundle.get("files"), dict) else {}
        os.makedirs(cfg.FILES_DIR, exist_ok=True)
        for old_fid, fobj in list(raw_files.items())[:1000]:
            if not isinstance(fobj, dict) or not isinstance(fobj.get("b64"), str):
                continue
            try:
                fbytes = base64.b64decode(fobj["b64"].encode("ascii"), validate=True)
            except Exception:
                continue
            if not fbytes or len(fbytes) > 10 * 1024 * 1024:
                continue
            nfid = new_id(12)
            with open(file_path(nfid), "wb") as ff:
                ff.write(fbytes)
            mime = clean_str(fobj.get("mime"), 80) or sniff_image(fbytes) or "application/octet-stream"
            c.execute("INSERT INTO files(id,user_id,mime,size,created) VALUES(?,?,?,?,?)",
                      (nfid, uid, mime, len(fbytes), now_t))
            file_map[str(old_fid)] = nfid
            counts["files"] += 1

        u_av = (bundle.get("user") or {}).get("avatar")
        if u_av and u_av in file_map and not h.user["avatar"]:
            c.execute("UPDATE users SET avatar=? WHERE id=?", (file_map[u_av], uid))

        existing_personas = {}
        for r in c.execute("SELECT id, data, created FROM personas WHERE user_id=?", (uid,)).fetchall():
            try:
                nm = str((json.loads(r["data"]) or {}).get("name") or "").strip().lower()
                existing_personas[(nm, round(float(r["created"] or 0)))] = r["id"]
            except ValueError:
                pass
        existing_templates = set()
        for r in c.execute("SELECT data, created FROM templates WHERE user_id=?", (uid,)).fetchall():
            try:
                nm = str((json.loads(r["data"]) or {}).get("name") or "").strip().lower()
                existing_templates.add((nm, round(float(r["created"] or 0))))
            except ValueError:
                pass
        existing_folders = {}
        for r in c.execute("SELECT id, name, created FROM folders WHERE user_id=?", (uid,)).fetchall():
            existing_folders[(str(r["name"] or "").strip().lower(), round(float(r["created"] or 0)))] = r["id"]
        existing_chats = set()
        for r in c.execute("SELECT title, created FROM chats WHERE user_id=? AND deleted IS NULL", (uid,)).fetchall():
            existing_chats.add((str(r["title"] or "").strip().lower(), round(float(r["created"] or 0))))

        for p in (bundle.get("personas") or [])[:500]:
            if not isinstance(p, dict) or not isinstance(p.get("data"), dict):
                continue
            pd = dict(p["data"])
            for k in ("avatar", "background"):
                if pd.get(k):
                    if pd[k] in file_map:
                        pd[k] = file_map[pd[k]]
                    elif not file_owned(uid, pd[k]):
                        pd[k] = None
            cleaned = clean_persona(uid, pd)
            created_ts = float(p.get("created") or now_t)
            pkey = (str(cleaned.get("name") or "").strip().lower(), round(created_ts))
            old_id = str(p.get("id") or "")
            if pkey in existing_personas:
                if old_id:
                    persona_map[old_id] = existing_personas[pkey]
                continue
            nid = new_id()
            existing_personas[pkey] = nid
            if old_id:
                persona_map[old_id] = nid
            c.execute(
                "INSERT INTO personas(id,user_id,data,created,updated) VALUES(?,?,?,?,?)",
                (nid, uid, json.dumps(cleaned), created_ts, float(p.get("updated") or now_t)),
            )
            counts["personas"] += 1

        for t in (bundle.get("templates") or [])[:300]:
            if not isinstance(t, dict) or not isinstance(t.get("data"), dict):
                continue
            created_ts = float(t.get("created") or now_t)
            tkey = (str(t["data"].get("name") or "").strip().lower(), round(created_ts))
            if tkey in existing_templates:
                continue
            existing_templates.add(tkey)
            nid = new_id()
            c.execute(
                "INSERT INTO templates(id,user_id,data,created,updated) VALUES(?,?,?,?,?)",
                (nid, uid, json.dumps(t["data"]), created_ts, float(t.get("updated") or now_t)),
            )
            counts["templates"] += 1

        for fl in (bundle.get("folders") or [])[:300]:
            if not isinstance(fl, dict):
                continue
            fname = clean_str(fl.get("name"), 80) or "Folder"
            created_ts = float(fl.get("created") or now_t)
            fkey = (fname.strip().lower(), round(created_ts))
            old_fid = str(fl.get("id") or "")
            if fkey in existing_folders:
                if old_fid:
                    folder_map[old_fid] = existing_folders[fkey]
                continue
            nfid = new_id()
            existing_folders[fkey] = nfid
            if old_fid:
                folder_map[old_fid] = nfid
            fstyle = fl.get("style") if isinstance(fl.get("style"), dict) else {}
            c.execute(
                "INSERT INTO folders(id,user_id,name,collapsed,style,created) VALUES(?,?,?,?,?,?)",
                (nfid, uid, fname, 1 if fl.get("collapsed") else 0, json.dumps(fstyle), created_ts),
            )
            counts["folders"] += 1
            proj = fl.get("project")
            if isinstance(proj, dict):
                pdir = os.path.join(cfg.DATA_DIR, "projects", nfid)
                fdir = os.path.join(pdir, "files")
                os.makedirs(fdir, exist_ok=True)
                files_meta = []
                for pf in (proj.get("files") or [])[:40]:
                    if not isinstance(pf, dict) or not isinstance(pf.get("text"), str):
                        continue
                    pfn = os.path.basename(clean_str(pf.get("name"), 140) or "note")
                    if not pfn or pfn in (".", ".."):
                        continue
                    clean_name = pfn[:-4] if pfn.lower().endswith(".txt") else pfn
                    if not clean_name:
                        continue
                    with open(os.path.join(fdir, clean_name + ".txt"), "w", encoding="utf-8") as f:
                        f.write(pf["text"][:2_000_000])
                    files_meta.append({"name": clean_name, "chars": len(pf["text"])})
                pdata = {
                    "instructions": clean_str(proj.get("instructions"), 12000),
                    "about": clean_str(proj.get("about"), 1000),
                    "search": proj.get("search") if proj.get("search") in ("words", "meaning") else "words",
                    "amount": int(clamp(proj.get("amount"), 1, 10, 3)),
                    "sources": bool(proj.get("sources", True)),
                    "embed": clean_str(proj.get("embed"), 200),
                    "off": bool(proj.get("off", False)),
                    "files": files_meta,
                }
                with open(os.path.join(pdir, "project.json"), "w", encoding="utf-8") as f:
                    json.dump(pdata, f, ensure_ascii=False, indent=1)
                restored_projects.append(nfid)
                counts["projects"] += 1

        for ch in (bundle.get("chats") or [])[:2000]:
            if not isinstance(ch, dict):
                continue
            ctitle = clean_str(ch.get("title"), 120) or "Chat"
            created_ts = float(ch.get("created") or now_t)
            ckey = (ctitle.strip().lower(), round(created_ts))
            if ckey in existing_chats:
                continue
            existing_chats.add(ckey)
            ncid = new_id()
            nfid = folder_map.get(str(ch.get("folder_id") or ""))
            npid = persona_map.get(str(ch.get("persona_id") or ""))
            c.execute(
                "INSERT INTO chats(id,user_id,folder_id,persona_id,model,title,auto_title,created,updated,overrides,memory) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    ncid, uid, nfid, npid,
                    clean_str(ch.get("model"), 200) or None,
                    ctitle,
                    1 if ch.get("auto_title", True) else 0,
                    created_ts,
                    float(ch.get("updated") or now_t),
                    json.dumps(ch.get("overrides") if isinstance(ch.get("overrides"), dict) else {}),
                    json.dumps(ch.get("memory") if isinstance(ch.get("memory"), dict) else {}),
                ),
            )
            for idx, m in enumerate(ch.get("messages") or [], 1):
                if not isinstance(m, dict):
                    continue
                role = m.get("role") if m.get("role") in ("user", "assistant", "system") else "user"
                atts = []
                for a in (m.get("attachments") or []):
                    if not isinstance(a, dict):
                        continue
                    na = dict(a)
                    if na.get("file") and na["file"] in file_map:
                        na["file"] = file_map[na["file"]]
                    atts.append(na)
                c.execute(
                    "INSERT INTO messages(id,chat_id,seq,role,content,thinking,attachments,meta,variants,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (
                        new_id(), ncid, int(m.get("seq") or idx), role,
                        str(m.get("content") or ""), str(m.get("thinking") or ""),
                        json.dumps(atts), json.dumps(m.get("meta") if isinstance(m.get("meta"), dict) else {}),
                        str(m.get("variants") or ""),
                        float(m.get("created") or now_t),
                    ),
                )
            counts["chats"] += 1

        if b.get("restore_settings") and isinstance((bundle.get("user") or {}).get("settings"), dict):
            try:
                cur_s = json.loads(h.user["settings"] or "{}")
            except ValueError:
                cur_s = {}
            cur_s.update(bundle["user"]["settings"])
            cur_s["welcomed"] = True
            c.execute("UPDATE users SET settings=? WHERE id=?", (json.dumps(cur_s), uid))

    td = bundle.get("today")
    if isinstance(td, dict):
        cur_td = kv_get(f"today:{uid}") or {"rev": 0, "tasks": [], "notes": ""}
        seen_ids = {t.get("id") for t in (cur_td.get("tasks") or []) if isinstance(t, dict)}
        seen_txt = {str(t.get("t") or "").strip().lower() for t in (cur_td.get("tasks") or []) if isinstance(t, dict)}
        merged_tasks = list(cur_td.get("tasks") or [])
        for t in (td.get("tasks") or []):
            if isinstance(t, dict) and t.get("id") not in seen_ids and str(t.get("t") or "").strip().lower() not in seen_txt:
                merged_tasks.append(t)
        notes = cur_td.get("notes") or td.get("notes") or ""
        kv_set(f"today:{uid}", {"rev": int(cur_td.get("rev") or 0) + 1, "tasks": merged_tasks[:600], "notes": notes})

    ep = sys.modules.get("extra_projects")
    if ep and restored_projects and hasattr(ep, "rebuild"):
        for r_fid in restored_projects:
            try:
                ep.rebuild(r_fid, with_vectors=False)
            except Exception:
                pass

    h.send_json({"ok": True, "counts": counts})


def erase_all_data():
    """Every account, chat, model and picture. Themes and fonts are not personal and stay."""
    with VAULT["lock"]:
        VAULT["key"] = None
    with ACTIVE_LOCK:
        running = list(ACTIVE)
    for cid in running:
        stop_generation(cid)
    c = db()
    with tx():
        for table in ("messages", "chats", "folders", "personas", "templates", "files", "sessions", "users", "kv"):
            c.execute("DELETE FROM %s" % table)
    try:
        c.execute("VACUUM")
    except sqlite3.Error:
        pass
    for fn in os.listdir(cfg.FILES_DIR):
        try:
            os.remove(os.path.join(cfg.FILES_DIR, fn))
        except OSError:
            pass
    for fn in ("cert.pem", "key.pem"):
        try:
            os.remove(os.path.join(cfg.DATA_DIR, fn))
        except OSError:
            pass
    for sub in ("corpus", "training", "digests", "pictures", "tmp"):
        shutil.rmtree(os.path.join(cfg.DATA_DIR, sub), ignore_errors=True)
    with CLOUD_LOCK:
        CLOUD["cfg"] = None
        CLOUD["use"] = None
    CORPUS_CACHE.clear()
    CORPUS_VEC.clear()
    SEEN.clear()
    PREFILL.clear()
    _thinks.clear()
    CFG["name"] = DEFAULT_NAME
    CFG["pictures"] = ""


@route("POST", "/api/erase-everything")
def api_erase(h):
    b = h.read_json()
    if not h.is_local:
        raise ApiError(403, "This can only be done on the computer this app runs on.")
    if b.get("confirm") != "ERASE":
        raise ApiError(400, "Type ERASE to confirm.")
    if h.user["pw"] and not check_pw(clean_str(b.get("password"), 256), h.user["pw"]):
        time.sleep(0.4)
        raise ApiError(403, "Wrong password.")
    erase_all_data()
    if CFG["lan"] and not CFG["lan_cli"]:
        CFG["lan"] = False
        set_lan_url()
        rebind_soon()
    h.send_json({"ok": True}, 200, {"Set-Cookie": h.cookie_header("", 0)})



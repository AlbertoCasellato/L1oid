"""Assistants (Models), chat/message formatting, prompt composition, and training lessons."""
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

# personas / chats / messages
# ----------------------------------------------------------------------------
def persona_out(row):
    d = json.loads(row["data"])
    d.update(id=row["id"], created=row["created"], updated=row["updated"])
    return d


def clean_persona(user_id, src, old=None):
    old = old or {}

    def pick(k, default):
        return src[k] if k in src else old.get(k, default)

    name = clean_str(pick("name", ""), 80).strip()
    base = clean_str(pick("base_model", ""), 200).strip()
    if not name:
        raise ApiError(400, "Give the model a name.")
    if not base:
        raise ApiError(400, "Choose a base model.")
    d = {
        "name": name,
        "tagline": clean_str(pick("tagline", ""), 200).strip(),
        "about": clean_str(pick("about", ""), 3000).strip(),  # shown on its profile, never sent to the model
        "base_model": base,
        "system": clean_str(pick("system", ""), 400000),
        "greeting": clean_str(pick("greeting", ""), 40000),
        # "fixed": the opening message above; "model": the model writes a new one for every chat, of the kind in greeting_hint
        "greeting_mode": "model" if pick("greeting_mode", "fixed") == "model" else "fixed",
        "greeting_hint": clean_str(pick("greeting_hint", ""), 400).strip(),
        "params": clean_params(pick("params", {})),
        "think": pick("think", "auto") if pick("think", "auto") in ("auto", "on", "off") else "auto",
        "color": clean_color(pick("color", None)),
        "avatar": None, "template": None,
        "examples": clean_examples(pick("examples", [])),
        "tags": [t for t in (clean_str(x, 20).strip() for x in (pick("tags", []) if isinstance(pick("tags", []), list) else [])[:8]
                             if isinstance(x, str)) if t],
        "theme": pick("theme", "") if isinstance(pick("theme", ""), str) and SLUG_RE.match(pick("theme", "")) else "",
        # what it learned from the replies you liked and disliked in training chats: a few short lines, in its system prompt
        "lessons": clean_str(pick("lessons", ""), 1500).strip(),
    }
    _handled_persona = False
    for hook in CHAT_HOOKS:
        fn = hook.get("clean_persona")
        if fn:
            try:
                fn(d, pick)
                _handled_persona = True
            except Exception as e:
                print("A chat hook clean_persona failed: %s" % e)
    if not _handled_persona:
        for k in ("rolls", "album", "lore", "sheet", "tables", "counters", "scenarios", "recall_model"):
            if k in old:
                d[k] = old[k]
    for k in ("avatar",):
        v = pick(k, None)
        if v:
            if not file_owned(user_id, v):
                raise ApiError(400, "That image is no longer available. Upload it again.")
            d[k] = v
    t = pick("template", None)
    if isinstance(t, dict) and len(json.dumps(t)) < 100000:
        flds = t.get("fields") if isinstance(t.get("fields"), dict) else {}
        d["template"] = {"id": clean_str(t.get("id"), 40),
                         "fields": {clean_str(k, 40): clean_str(v, 20000) for k, v in flds.items()
                                    if isinstance(k, str)},
                         "detached": bool(t.get("detached"))}
    return d


def chat_out(row):
    return {"id": row["id"], "title": row["title"], "folder_id": row["folder_id"],
            "persona_id": row["persona_id"], "model": row["model"], "auto_title": bool(row["auto_title"]),
            "created": row["created"], "updated": row["updated"],
            "overrides": json.loads(row["overrides"] or "{}"), "memory": json.loads(row["memory"] or "{}"),
            "temp": bool(row["temp"])}


def message_out(row):
    v = variants_of(row)
    return {"id": row["id"], "seq": row["seq"], "role": row["role"], "content": row["content"], "thinking": row["thinking"],
            "attachments": json.loads(row["attachments"]), "meta": json.loads(row["meta"]),
            "created": row["created"], "versions": len(v["v"]) if v else 1, "version": v["a"] if v else 0}


def add_message(chat_id, role, content, thinking="", attachments=None, meta=None):
    c = db()
    def _ins():
        seq = c.execute("SELECT COALESCE(MAX(seq),0)+1 AS s FROM messages WHERE chat_id=?", (chat_id,)).fetchone()["s"]
        mid = new_id()
        c.execute("INSERT INTO messages(id,chat_id,seq,role,content,thinking,attachments,meta,created) VALUES(?,?,?,?,?,?,?,?,?)",
                  (mid, chat_id, seq, role, content, thinking, json.dumps(attachments or []), json.dumps(meta or {}), now()))
        c.execute("UPDATE chats SET updated=? WHERE id=?", (now(), chat_id))
        return mid
    if c.in_transaction:
        mid = _ins()
    else:
        with tx():
            mid = _ins()
    return message_out(c.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone())


def clean_attachments(v, user_id=None):
    out, total = [], 0
    if not isinstance(v, list):
        return out
    for a in v[:12]:
        if isinstance(a, dict) and a.get("kind") == "image" and user_id and file_owned(user_id, a.get("file")):
            out.append({"name": clean_str(a.get("name"), 200, "image") or "image", "kind": "image", "file": a["file"]})
            continue
        if not isinstance(a, dict) or not isinstance(a.get("content"), str):
            continue
        content = a["content"].replace("\x00", "")
        total += len(content.encode("utf-8", "ignore"))
        if total > MAX_ATTACH_TOTAL:
            raise ApiError(413, "Those files are too large. Keep attachments under 4 MB in total.")
        out.append({"name": clean_str(a.get("name"), 200, "file.txt") or "file.txt", "content": content,
                    "size": len(content)})
    return out


def fill_placeholders(text, user_name, char_name):
    return (text or "").replace("{{user}}", user_name).replace("{{char}}", char_name)


TRAITS_HEAD = ("## Right now\nThis is how {{char}} is at this moment. It overrides anything below that contradicts it. "
               "Show it in what you say and do, and never mention these lines.\n")



def join_gap(old, new):
    """What goes between a reply and its continuation, so the two do not run into each other."""
    if not old or not new or old[-1].isspace() or new[0].isspace():
        return ""
    if old[-1] in '.!?…"”*)':
        return "\n\n" if (new[0] in '*"“(' or new[0].isupper()) else " "
    return ""


_thinks = {}


def model_caps(model):
    """What Ollama says the model can do ("thinking", "tools", "vision"…), asked once per model."""
    if model not in _thinks:
        try:
            status, data = ollama_json("POST", "/api/show", {"model": model, "name": model}, timeout=15)
        except (OSError, http.client.HTTPException):
            return set()
        _thinks[model] = set(data.get("capabilities") or []) if status == 200 else set()
        if status == 200:  # a chat template that refuses instructions anywhere but at the start (Qwen 3.5 from Hugging Face)
            tpl = str(data.get("template") or "") + str((data.get("model_info") or {}).get("tokenizer.chat_template") or "")
            if SYSTEM_FIRST_RE.search(tpl):
                _thinks[model].add("system-first")
    return _thinks[model]


SYSTEM_FIRST_RE = re.compile(r"[Ss]ystem message must be at the beginning")


def system_first(model, learn=False):
    """Whether this model takes instructions only as the very first message. Learned from its template, or from the
    error it gave once (kept, so it is never asked again)."""
    known = kv_get("system_first_models") or []
    if learn and model not in known:
        kv_set("system_first_models", (known + [model])[-50:])
        return True
    return model in known or "system-first" in model_caps(model)


def fold_system(msgs):
    """For such a model: the notes the app puts later in the chat (the state of a game, a reminder of the character,
    a stage direction) go inside the next message of yours, marked as notes; with no message of yours after them,
    they join the instructions at the start."""
    out, late = [], []
    for i, m in enumerate(msgs):
        if m.get("role") == "system" and i > 0:
            nxt = next((j for j in range(i + 1, len(msgs)) if msgs[j].get("role") == "user"), None)
            if nxt is None:
                late.append(m["content"])
            else:
                msgs[nxt] = dict(msgs[nxt], content="(Note for your reply, not part of the message: %s)\n\n%s" % (m["content"], msgs[nxt].get("content") or ""))
            continue
        out.append(m)
    if late:
        if out and out[0].get("role") == "system":
            out[0] = dict(out[0], content=out[0]["content"] + "\n\n" + "\n\n".join(late))
        else:
            out.insert(0, {"role": "system", "content": "\n\n".join(late)})
    return out


def model_thinks(model):
    """Whether Ollama lists this model as able to "think"."""
    return "thinking" in model_caps(model)


def compose_system(persona, overrides, user_name, memory=None, recent="", state=True):
    """The whole system prompt: what you wrote, the current value of each custom parameter, and the chat's memory."""
    system = (persona or {}).get("system") or ""
    values = (overrides or {}).get("traits") or {}
    lines = [trait_line(t, values.get(t["id"], t.get("value"))) for t in (persona or {}).get("traits") or []]
    lines = [x for x in lines if x]
    block = TRAITS_HEAD + "\n".join(lines) if lines else ""
    if "{{traits}}" in system:
        system = system.replace("{{traits}}", block)
    elif block:  # first thing the model reads
        system = block + "\n\n" + system.lstrip() if system.strip() else block
    examples = [x for x in (persona or {}).get("examples") or [] if x.get("char")]
    if examples:  # a few lines of yours showing how the character talks
        shown = "\n".join(("{{user}}: %s\n" % x["user"] if x.get("user") else "") + "{{char}}: %s" % x["char"] for x in examples)
        extra = "## How {{char}} talks\nExamples of the style only. They never happened in this conversation.\n" + shown
        system = system.rstrip() + "\n\n" + extra if system.strip() else extra
    lessons = (persona or {}).get("lessons") or ""
    if lessons.strip():  # learned in training chats, from the replies {{user}} liked and disliked
        extra = "## What {{user}} wants from your replies\n" + lessons.strip()
        system = system.rstrip() + "\n\n" + extra if system.strip() else extra
    for hook in CHAT_HOOKS:
        fn = hook.get("on_system_blocks")
        if fn:
            try:
                for extra in (fn(persona, memory or {}, recent, "all" if state else "story") or []):
                    system = system.rstrip() + "\n\n" + extra if system.strip() else extra
            except Exception as e:
                print("A chat hook on_system_blocks failed: %s" % e)
    return fill_placeholders(system, user_name, persona["name"] if persona else "").strip()


THINK_RE = re.compile(r"^\s*<think>.*?(</think>\s*|$)", re.S)
def title_from(text, attachments):
    for line in (text or "").splitlines():
        line = re.sub(r"[#*_`>\[\]]", "", line).strip()
        if line:
            return line[:60] + ("…" if len(line) > 60 else "")
    if attachments:
        return attachments[0]["name"][:60]
    return "New chat"



CONTEXT_INFO = {}  # chat id -> the sources the extras used for the reply being written
# CLOUD_HOOKS lives in l1oid.config  # functions(body, pid, prov, mid) -> {"body": ..., "restorer": ..., "meta": ...} or None, added by extras
# CHAT_HOOKS lives in l1oid.config  # optional dict hooks added by extras (e.g. personal tools)
SHIELD_META = {}  # thread_id -> latest shield summary for the reply being written


def _is_local_url(url):
    try:
        host = (urllib.parse.urlsplit(str(url or "")).hostname or "").lower()
        return host in ("127.0.0.1", "localhost", "::1")
    except ValueError:
        return False


def build_messages(chat, persona, user_name, before_seq=None, pending=False, record_info=True):
    """Exactly what the model sees: the system prompt (yours, plus this chat's memory) and this chat's messages.
    pending: as it will begin once you write your next message (the reminder moves next to it), without that message."""
    memory = json.loads(chat["memory"] or "{}")
    rows = db().execute("SELECT * FROM messages WHERE chat_id=? ORDER BY seq", (chat["id"],)).fetchall()
    if before_seq is not None:
        rows = [r for r in rows if r["seq"] < before_seq]
    for hook in CHAT_HOOKS:
        fn = hook.get("on_trim_rows")
        if fn:
            try:
                rows = fn(chat, persona, memory, rows)
            except Exception as e:
                print("A chat hook on_trim_rows failed: %s" % e)
    msgs = []
    overrides = json.loads(chat["overrides"] or "{}")
    recent = "\n".join(r["content"] for r in rows[-6:])
    # What changes between replies (status, counters, lore that came up) goes next to your latest message, not in the
    # system prompt: the beginning of the prompt then stays the same from one reply to the next, and Ollama can reuse
    # what it has already read instead of reading the whole conversation again. Small models also follow it better there.
    system = compose_system(persona, overrides, user_name, memory, recent, state=False)
    state_blocks = []
    for hook in CHAT_HOOKS:
        fn = hook.get("on_system_blocks")
        if fn:
            try:
                state_blocks.extend(fn(persona, memory, recent, "state") or [])
            except Exception as e:
                print("A chat hook state blocks failed: %s" % e)
    state = fill_placeholders("\n\n".join(state_blocks), user_name, persona["name"] if persona else "").strip()
    # extras that bring knowledge into a chat (Projects): a part that stays the same goes in the system prompt, the
    # part found for your latest message goes next to it
    asked = "" if pending else next((r["content"] for r in reversed(rows) if r["role"] == "user"), "")
    found = []
    if record_info:
        CONTEXT_INFO.pop(chat["id"], None)
    for hook in CONTEXT_HOOKS:
        try:
            fixed, now_, *info = hook(chat, asked)
        except Exception as e:  # a broken extra never stops a chat
            print("A context extra failed: %s" % e)
            continue
        if record_info and info and info[0]:  # what it used (the passages of a project), shown under the reply
            CONTEXT_INFO.setdefault(chat["id"], []).extend(info[0])
        if fixed:
            system = ((system or "") + "\n\n" + fixed).strip()
        if now_:
            found.append(now_)
    if system:
        msgs.append({"role": "system", "content": system})
    char = persona["name"] if persona else ""
    for p in (persona or {}).get("dialogue") or []:  # a real conversation the model goes on from (models made from a chat)
        if p.get("user"):
            msgs.append({"role": "user", "content": fill_placeholders(p["user"], user_name, char)})
        msgs.append({"role": "assistant", "content": fill_placeholders(p["char"], user_name, char)})
    for r in rows:
        content = r["content"]
        if r["role"] == "assistant":
            content = THINK_RE.sub("", content)
            line = json.loads(r["meta"] or "{}").get("photo")
            if line and not content.lstrip().lower().startswith("*sends a photo"):
                content = line + ("\n\n" + content.strip() if content.strip() else "")
            if not content.strip():
                continue
        else:
            parts, images = [], []
            for a in json.loads(r["attachments"]):
                if a.get("kind") == "image":
                    try:
                        with open(file_path(a["file"]), "rb") as f:
                            images.append(base64.b64encode(f.read()).decode())
                    except OSError:
                        pass
                else:
                    parts.append("--- %s ---\n%s\n--- end of %s ---" % (a["name"], a["content"], a["name"]))
            if parts:
                content = "\n\n".join(parts) + ("\n\n" + content if content else "")
            if images:
                msgs.append({"role": "user", "content": content, "images": images})
                continue
        msgs.append({"role": r["role"], "content": content})
    if pending:
        msgs.append({"role": "user", "content": ""})
    alike = ""

    remind = "\n\n".join(x for x in (state, *found) if x)
    if remind:  # its own system line, placed before your latest message so that your words stay the last thing said
        for i in range(len(msgs) - 1, -1, -1):
            if msgs[i]["role"] == "user":
                msgs.insert(i, {"role": "system", "content": remind})
                break
        else:
            if state and msgs and msgs[0]["role"] == "system":
                msgs[0] = {"role": "system", "content": msgs[0]["content"] + "\n\n" + state}
            elif state:
                msgs.insert(0, {"role": "system", "content": state})
    if pending:
        msgs.pop()
    return msgs




def persona_prompt(pid, user_name="you"):
    """A model of yours as an extra can use it: its name, Ollama model, settings and full system prompt."""
    r = db().execute("SELECT * FROM personas WHERE id=?", (pid,)).fetchone()
    if not r:
        return None
    p = persona_out(r)
    system = fill_placeholders(compose_system(p, {}, user_name, {}, "", state=False), user_name, p["name"])
    return {"name": p["name"], "model": p["base_model"], "params": p.get("params") or {}, "system": system,
            "think": p.get("think")}


# -- training: you judge replies, and the model sums up what you liked in a few lines --
TRAIN_LOCK = threading.Lock()


def training_file(pid):
    return os.path.join(cfg.DATA_DIR, "training", re.sub(r"[^\w-]", "", pid) + ".json")


def training_of(pid):
    try:
        with open(training_file(pid), encoding="utf-8") as f:
            items = json.load(f)
        return items if isinstance(items, list) else []
    except (OSError, ValueError):
        return []


def training_save(pid, items):
    path = training_file(pid)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items[-400:], f, ensure_ascii=False)
    os.replace(tmp, path)


def training_stats(pid):
    items = training_of(pid)
    return {"total": len(items), "fresh": sum(1 for x in items if not x.get("learned")),
            "good": sum(1 for x in items if x.get("verdict") > 0), "bad": sum(1 for x in items if x.get("verdict") < 0)}


@route("POST", r"/api/messages/(?P<mid>[\w-]+)/judge")
def api_message_judge(h, mid):
    """Liked or disliked, with an optional reason: for the version of the reply you are looking at."""
    b = h.read_json()
    row = get_message(h, mid)
    chat = get_chat(h, row["chat_id"])
    if row["role"] != "assistant":
        raise ApiError(400, "Only replies can be judged.")
    if not chat["persona_id"]:
        raise ApiError(400, "Only models you made can learn. Make one from this Ollama model first.")
    verdict = b.get("verdict")
    if verdict not in (1, -1, 0):
        raise ApiError(400, "Like it, dislike it, or neither.")
    note = clean_str(b.get("note"), 300).strip()
    v = variants_of(row)
    key = "%s:%d" % (mid, v["a"] if v else 0)
    before = db().execute("SELECT content FROM messages WHERE chat_id=? AND seq<? AND role='user' ORDER BY seq DESC LIMIT 1",
                          (row["chat_id"], row["seq"])).fetchone()
    prev = db().execute("SELECT content FROM messages WHERE chat_id=? AND seq<? AND role='assistant' ORDER BY seq DESC LIMIT 1",
                        (row["chat_id"], row["seq"])).fetchone()
    pid = chat["persona_id"]
    with TRAIN_LOCK:
        items = [x for x in training_of(pid) if x.get("key") != key]
        if verdict:
            items.append({"key": key, "msg": mid, "at": now(), "verdict": verdict, "note": note, "learned": False,
                          "said": THINK_RE.sub("", prev["content"]).strip()[-300:] if prev else "",
                          "user": (before["content"] if before else "").strip()[-500:],
                          "reply": THINK_RE.sub("", row["content"]).strip()[:1500]})
        training_save(pid, items)
    meta = json.loads(row["meta"] or "{}")
    if verdict:
        meta["verdict"], meta["note"] = verdict, note
    else:
        meta.pop("verdict", None)
        meta.pop("note", None)
    db().execute("UPDATE messages SET meta=? WHERE id=?", (json.dumps(meta), mid))
    h.send_json({"message": message_out(get_message(h, mid)), "training": training_stats(pid)})


@route("GET", r"/api/personas/(?P<pid>[\w-]+)/training")
def api_training_get(h, pid):
    get_persona(h, pid)
    h.send_json({"training": training_stats(pid)})


@route("DELETE", r"/api/personas/(?P<pid>[\w-]+)/training")
def api_training_forget(h, pid):
    h.read_body(MAX_JSON)
    get_persona(h, pid)
    with TRAIN_LOCK:
        training_save(pid, [])
    h.send_json({"training": training_stats(pid)})


@route("GET", r"/api/personas/(?P<pid>[\w-]+)/training/export")
def api_training_export(h, pid):
    """Your judgements as a dataset, one JSON object per line: the same message with a liked and a disliked reply
    ("chosen" and "rejected", what preference training such as DPO expects), and liked replies on their own."""
    persona = persona_out(get_persona(h, pid))
    groups = {}
    for x in training_of(pid):
        groups.setdefault(x.get("msg"), []).append(x)
    lines = []
    for g in groups.values():
        good = [x for x in g if x["verdict"] > 0]
        bad = [x for x in g if x["verdict"] < 0]
        prompt = g[0].get("user") or ""
        for gd in good:
            if bad:
                for bd in bad:
                    lines.append({"prompt": prompt, "chosen": gd["reply"], "rejected": bd["reply"], "why": bd.get("note") or ""})
            else:
                lines.append({"prompt": prompt, "chosen": gd["reply"]})
    body = "\n".join(json.dumps(x, ensure_ascii=False) for x in lines).encode()
    name = re.sub(r"[^A-Za-z0-9_-]+", "-", persona["name"]).strip("-") or "model"  # a header takes no accents
    h.send_bytes(200, body, "application/x-ndjson; charset=utf-8",
                 {"Content-Disposition": 'attachment; filename="%s-judgements.jsonl"' % name, "Cache-Control": "no-store"})


LEARN_PROMPT = """You help a chat model called {name} give {user} the replies {user} wants.
{about}
{user} read replies written by {name} and marked each one LIKED or DISLIKED, sometimes saying why.

Lessons {name} follows now:
{lessons}

The judged replies:
{cases}

Write the lessons {name} should follow from now on, learned from what the liked replies do and the disliked ones do not.
Rules:
- At most 7 lines. Each line starts with "- " and has fewer than 25 words.
- Each line is a direct instruction to {name}, for example "- Keep replies under five sentences." or "- Never end with a question."
- Write about how to reply (length, tone, words, format, behaviour), never about the plot or the facts of one conversation.
- Keep the old lessons that still hold, merge the ones that say the same thing, drop the ones the judgements contradict.
- Write in English, whatever the language of the replies.
Write only the list."""


def learn_cases(items, limit=14):
    """The newest judgements first (the ones not learned yet before the others), grouped by the message they answer."""
    fresh = [x for x in items if not x.get("learned")]
    older = [x for x in items if x.get("learned")]
    picked = (fresh[::-1] + older[::-1])[:limit]
    order, groups = [], {}
    for x in picked:
        if x["msg"] not in groups:
            order.append(x["msg"])
            groups[x["msg"]] = []
        groups[x["msg"]].append(x)
    out = []
    for i, k in enumerate(order, 1):
        g = groups[k]
        lines = ["### %d" % i, "{user} wrote: \"%s\"" % (g[0].get("user") or "(nothing: the reply opens the chat)")[-400:]]
        for x in sorted(g, key=lambda y: -y["verdict"]):
            lines.append("%s reply: \"%s\"" % ("LIKED" if x["verdict"] > 0 else "DISLIKED", x["reply"][:600]))
            if x.get("note"):
                lines.append("(why: %s)" % x["note"])
        out.append("\n".join(lines))
    return "\n\n".join(out), [x["key"] for x in picked]


def clean_lessons(text):
    lines = []
    for raw in THINK_RE.sub("", text or "").splitlines():
        m = re.match(r"^\s*(?:[-*•]|\d+[.)])\s+(.+)$", raw)
        if not m:
            continue
        line = re.sub(r"\*\*|__", "", m.group(1)).strip().rstrip()
        if 3 < len(line) <= 220 and line.lower() not in (x.lower() for x in lines):
            lines.append(line)
    return "\n".join("- " + x for x in lines[:7])


@route("POST", r"/api/personas/(?P<pid>[\w-]+)/learn")
def api_persona_learn(h, pid):
    """The model reads your judgements and writes its new lessons, streamed. Nothing is saved: you look at them first."""
    b = h.read_json()
    persona = persona_out(get_persona(h, pid))
    items = training_of(pid)
    if not any(x.get("verdict") for x in items):
        raise ApiError(400, "Judge a few replies first: like the ones you would want, dislike the others.")
    model = clean_str(b.get("model"), 200).strip() or persona["base_model"]
    cases, keys = learn_cases(items)
    prompt = fill_placeholders(LEARN_PROMPT.format(
        name="{{char}}", user="{{user}}", about=("About {{char}}: " + persona["tagline"]) if persona.get("tagline") else "",
        lessons=persona.get("lessons") or "(none yet)", cases=cases.replace("{user}", "{{user}}")), h.user["name"], persona["name"])
    chat = {"persona_id": None, "overrides": "{}", "model": model}
    gen = {"stop": threading.Event(), "conn": None}
    text, error, ok = run_once(h, chat, [{"role": "user", "content": prompt}], {"temperature": 0.3, "num_predict": 450, "num_ctx": 8192}, gen, keep_going=False)
    lessons = clean_lessons(text)
    if not error and not lessons:
        error = "The model did not write any lessons. Try again, or let a stronger model learn."
    finish_once(h, {"type": "done", "text": text, "lessons": lessons, "keys": keys, "error": error}, ok)


@route("POST", r"/api/personas/(?P<pid>[\w-]+)/lessons")
def api_persona_lessons(h, pid):
    """Keep the lessons (as you edited them) and mark the judgements they came from as learned."""
    b = h.read_json()
    row = get_persona(h, pid)
    d = json.loads(row["data"])
    d["lessons"] = clean_str(b.get("lessons"), 1500).strip()
    db().execute("UPDATE personas SET data=?, updated=? WHERE id=?", (json.dumps(d), now(), pid))
    keys = set(x for x in (b.get("keys") or []) if isinstance(x, str))
    if keys:
        with TRAIN_LOCK:
            items = training_of(pid)
            for x in items:
                if x.get("key") in keys:
                    x["learned"] = True
            training_save(pid, items)
    h.send_json({"persona": persona_out(get_persona(h, pid)), "training": training_stats(pid)})


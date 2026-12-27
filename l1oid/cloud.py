"""Cloud provider catalog, encrypted vault storage, and streaming adapter."""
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
# Cloud models: models that run on someone else's computers (Google Gemini, Groq, OpenRouter, Mistral, GitHub Models,
# or any service that speaks the OpenAI chat API, LM Studio included), next to your own. They are named
# "model@provider" (gemini-3.5-flash@gemini) and travel through the same door as Ollama: ollama_conn() returns a
# connection that answers Ollama's own API (/api/chat, /api/tags, /api/show…) and, for a cloud model, translates the
# request into the provider's and its answer back. So every part of the app (chats, characters, flows, Compare, the
# extensions) can use them with nothing changed. What you send to a cloud model leaves this computer: Settings says so.
# ----------------------------------------------------------------------------
CLOUD_PRESETS = {
    "gemini": {"label": "Google Gemini", "base": "https://generativelanguage.googleapis.com/v1beta/openai",
               "keys": "https://aistudio.google.com/apikey", "limits": "https://aistudio.google.com/rate-limit?timeRange=last-28-days",
               "reset": "pacific", "vision": True, "ctx": 1048576, "usage_opts": False,
               "skip": r"embed|tts|image|imagen|veo|aqa|live|native-audio|robotics|computer-use|learnlm|lyria|banana|gemma-3n",
               "suggest": ["gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite"],
               "note": "Free with a Google account and no card, with a few requests a day per model (Flash-Lite many more than Flash). "
                       "Limits are per Google Cloud project; daily ones reset at midnight in California."},
    "groq": {"label": "Groq", "base": "https://api.groq.com/openai/v1", "keys": "https://console.groq.com/keys",
             "limits": "https://console.groq.com/settings/limits", "reset": "rolling",
             "skip": r"whisper|guard|orpheus|tts|safeguard|distil|playai|compound",
             "suggest": ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile"],
             "note": "Free, no card, very fast. Open models (GPT-OSS, Qwen, Llama) with limits per minute and per day for each model."},
    "openrouter": {"label": "OpenRouter", "base": "https://openrouter.ai/api/v1", "keys": "https://openrouter.ai/settings/keys",
                   "limits": "https://openrouter.ai/activity", "reset": "utc", "free_filter": True,
                   "suggest": ["openrouter/free"],
                   "note": "One key for hundreds of models; the ones ending in “:free” cost nothing: 20 requests a minute and 50 a day "
                           "in all (1,000 a day once you have bought 10 dollars of credit). Free models may log what you send."},
    "mistral": {"label": "Mistral", "base": "https://api.mistral.ai/v1", "keys": "https://console.mistral.ai/api-keys",
                "limits": "https://console.mistral.ai/", "reset": "local",
                "skip": r"embed|ocr|moderation|transcribe|voxtral|codestral-embed",
                "suggest": ["mistral-small-latest", "mistral-medium-latest", "mistral-large-latest", "magistral-small-latest"],
                "note": "European, free mode with no card (a phone number is asked). On the free mode what you send may be used to "
                        "train their models unless you turn it off: Admin console > Privacy."},
    "github": {"label": "GitHub Models", "base": "https://models.github.ai/inference", "models_url": "https://models.github.ai/catalog/models",
               "keys": "https://github.com/settings/personal-access-tokens/new", "reset": "rolling",
               "limits": "https://docs.github.com/en/github-models/use-github-models/prototyping-with-ai-models#rate-limits",
               "suggest": ["openai/gpt-4.1-mini", "openai/gpt-4.1", "meta/llama-3.3-70b-instruct"],
               "note": "Free with a GitHub account: a token with the “Models” permission (read). Few requests a day (50–150 per model) "
                       "and short messages (about 8,000 tokens in), so better for trying than for long chats."},
    "custom": {"label": "Another service", "base": "", "keys": "", "limits": "", "reset": "local",
               "note": "Any service that speaks the OpenAI chat API: OpenAI, DeepSeek, Together, Cerebras, a LM Studio or llama.cpp "
                       "server… Its address ends with /v1, as its documentation says."},
}
CLOUD_LOCK = threading.Lock()
CLOUD = {"cfg": None, "use": None}
CLOUD_NAME = re.compile(r"^(.+)@([a-z0-9][a-z0-9-]{0,30})$")
VAULT = {"lock": threading.Lock(), "key": None}


def _aesgcm():
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        return AESGCM
    except ImportError:
        return None


def _scrypt_key(passphrase, salt):
    return hashlib.scrypt(passphrase.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)


def _encrypt_bytes(raw, passphrase=None, key=None):
    AESGCM = _aesgcm()
    if AESGCM is None:
        raise ApiError(400, "Optional encryption requires the `cryptography` Python package (`pip install cryptography`).")
    salt = os.urandom(16) if key is None else None
    k = key if key is not None else _scrypt_key(passphrase, salt)
    nonce = os.urandom(12)
    ct = AESGCM(k).encrypt(nonce, raw, None)
    out = {"v": 1, "nonce": base64.b64encode(nonce).decode("ascii"), "ct": base64.b64encode(ct).decode("ascii")}
    if salt is not None:
        out["salt"] = base64.b64encode(salt).decode("ascii")
    return out


def _decrypt_bytes(env, passphrase=None, key=None):
    AESGCM = _aesgcm()
    if AESGCM is None:
        raise ApiError(400, "Decrypting requires the `cryptography` Python package (`pip install cryptography`).")
    if not isinstance(env, dict) or not env.get("nonce") or not env.get("ct"):
        raise ApiError(400, "Invalid encrypted payload.")
    try:
        k = key if key is not None else _scrypt_key(passphrase, base64.b64decode(env["salt"]))
        return AESGCM(k).decrypt(base64.b64decode(env["nonce"]), base64.b64decode(env["ct"]), None)
    except Exception:
        raise ApiError(403, "Wrong passphrase or corrupted encrypted data.")


def cloud_cfg():
    with CLOUD_LOCK:
        if CLOUD["cfg"] is None:
            raw = kv_get("cloud") or {}
            if isinstance(raw, dict) and "_enc" in raw:
                with VAULT["lock"]:
                    vk = VAULT["key"]
                if vk is None:
                    return {"providers": {}, "titles": False, "locked": True}
                try:
                    c = json.loads(_decrypt_bytes(raw["_enc"], key=vk).decode("utf-8"))
                except Exception:
                    return {"providers": {}, "titles": False, "locked": True}
            else:
                c = raw
            c.setdefault("providers", {})
            c.setdefault("titles", False)
            CLOUD["cfg"] = c
        return CLOUD["cfg"]


def cloud_save(c):
    with CLOUD_LOCK:
        vmeta = kv_get("vault")
        if vmeta:
            with VAULT["lock"]:
                vk = VAULT["key"]
            if vk is None:
                raise ApiError(423, "Vault is locked. Unlock it in Settings > Workspace first.")
            kv_set("cloud", {"_enc": _encrypt_bytes(json.dumps(c).encode("utf-8"), key=vk)})
        else:
            kv_set("cloud", c)
        CLOUD["cfg"] = c


def cloud_split(model):
    """(provider id, provider, the provider's own name of the model) for a cloud model, else None."""
    m = CLOUD_NAME.match(model or "") if isinstance(model, str) and "@" in model else None
    if not m:
        return None
    prov = cloud_cfg()["providers"].get(m.group(2))
    return (m.group(2), prov, m.group(1)) if prov else None


def is_cloud(model):
    return cloud_split(model) is not None


def _pacific_now():
    """The time in California, where Google's daily limits start again at midnight."""
    import datetime
    try:
        from zoneinfo import ZoneInfo
        return datetime.datetime.now(ZoneInfo("America/Los_Angeles"))
    except Exception:  # Python 3.8, or no time-zone data: winter time
        return datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-8)))


def cloud_day(prov):
    """The provider's day, the one its daily limits count (California for Google, UTC for OpenRouter)."""
    kind = (CLOUD_PRESETS.get(prov.get("preset")) or {}).get("reset")
    if kind == "pacific":
        return _pacific_now().strftime("%Y-%m-%d")
    if kind == "utc":
        return time.strftime("%Y-%m-%d", time.gmtime())
    return time.strftime("%Y-%m-%d")


def cloud_reset_at(prov):
    """When the daily limits start again, as a Unix time (None when the provider counts a rolling day)."""
    import datetime
    kind = (CLOUD_PRESETS.get(prov.get("preset")) or {}).get("reset")
    if kind == "utc":
        return (int(time.time() // 86400) + 1) * 86400
    if kind == "pacific":
        t = _pacific_now()
        return int((t + datetime.timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    return None


def cloud_use():
    with CLOUD_LOCK:
        if CLOUD["use"] is None:
            CLOUD["use"] = kv_get("cloud_use") or {}
        return CLOUD["use"]


def cloud_count(pid, prov, mid, status, usage=None, headers=None, error=None):
    """Every request to a provider, counted on its own day: requests, tokens, limits it reported, the last refusal."""
    use = cloud_use()
    with CLOUD_LOCK:
        p = use.setdefault(pid, {})
        day = cloud_day(prov)
        if p.get("day") != day:
            if p.get("day"):
                p["yesterday"] = {"day": p["day"], "models": p.get("models") or {}}
            p["day"], p["models"] = day, {}
        m = p["models"].setdefault(mid, {"req": 0, "in": 0, "out": 0, "refused": 0})
        m["req"] += 1
        if status == 429:
            m["refused"] += 1
        if usage:
            m["in"] += int(usage.get("prompt_tokens") or 0)
            m["out"] += int(usage.get("completion_tokens") or 0)
        rl = {k.lower(): v for k, v in (headers or []) if k.lower().startswith(("x-ratelimit", "retry-after"))}
        if rl:
            p["limits"] = dict(rl, at=time.time(), model=mid)
        if error:
            p["error"] = {"t": time.time(), "status": status, "msg": error[:400], "model": mid}
        elif status == 200:
            p.pop("error", None)
        try:
            kv_set("cloud_use", use)
        except sqlite3.Error:
            pass


def cloud_tags():
    """The cloud models you chose, written like Ollama's list of installed models."""
    out = []
    for pid, prov in cloud_cfg()["providers"].items():
        label = prov.get("label") or pid
        for mid in prov.get("models") or {}:
            out.append({"name": "%s@%s" % (mid, pid), "model": "%s@%s" % (mid, pid), "size": 0, "modified_at": "",
                        "cloud": label, "details": {"family": label, "parameter_size": "cloud · %s" % label, "quantization_level": ""}})
    return out


def cloud_http(prov, method, url, body=None, timeout=60, stream=False):
    """One request to a provider: (connection, response). The connection is closed by the caller."""
    u = urllib.parse.urlsplit(url)
    if u.scheme == "https":
        conn = http.client.HTTPSConnection(u.hostname, u.port or 443, timeout=timeout, context=ssl.create_default_context())
    else:
        conn = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=timeout)
    headers = {"Authorization": "Bearer %s" % prov.get("key", ""), "Accept": "text/event-stream" if stream else "application/json",
               "User-Agent": "L1oid/%s" % VERSION}
    if (prov.get("preset") or "") == "openrouter":  # how OpenRouter names the app in your activity
        headers.update({"HTTP-Referer": "http://localhost:4747", "X-Title": "L1oid"})
    if body is not None:
        headers["Content-Type"] = "application/json"
    path = (u.path or "/") + ("?" + u.query if u.query else "")
    try:
        conn.request(method, path, body=json.dumps(body).encode() if body is not None else None, headers=headers)
        return conn, conn.getresponse()
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        raise


def cloud_error(prov, mid, status, raw):
    """What a refusal of the provider means, in a sentence."""
    label = prov.get("label") or "The service"
    try:
        j = json.loads(raw)
        if isinstance(j, list) and j:
            j = j[0]
        e = j.get("error") if isinstance(j, dict) else None
        msg = (e.get("message") if isinstance(e, dict) else e) or (j.get("message") if isinstance(j, dict) else "") or ""
    except (ValueError, AttributeError, TypeError):
        msg = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
    msg = " ".join(str(msg).split())[:300]
    if status in (401, 403):
        return "%s refused the key (%d): check it in Settings > Cloud models.%s" % (label, status, " (%s)" % msg if msg else "")
    if status == 429:
        return ("%s says you have used up the requests allowed for now with %s: wait a minute (a limit per minute) or until "
                "the limits start again (a limit per day). Settings > Cloud models shows what you used.%s" % (label, mid, " (%s)" % msg if msg else ""))
    if status == 404:
        return "%s does not have “%s” (any more?): choose another one in Settings > Cloud models.%s" % (label, mid, " (%s)" % msg if msg else "")
    if status == 402:
        return "%s wants credit for this model (402): choose a free one.%s" % (label, " (%s)" % msg if msg else "")
    if status >= 500:
        return "%s has a problem right now (%d): try again in a moment.%s" % (label, status, " (%s)" % msg if msg else "")
    return "%s answered %d: %s" % (label, status, msg or "an error.")


def _mime(b64):
    for head, mime in (("/9j/", "image/jpeg"), ("iVBOR", "image/png"), ("R0lG", "image/gif"), ("UklGR", "image/webp")):
        if b64.startswith(head):
            return mime
    return "image/jpeg"


def cloud_payload(prov, mid, body, lean=False):
    """Ollama's /api/chat request, as an OpenAI chat request."""
    msgs = []
    # notes in the middle of a chat go into the next message of yours: some services take instructions only at the start
    for m in fold_system([dict(x) for x in body.get("messages") or [] if isinstance(x, dict)]):
        role = m.get("role") if m.get("role") in ("system", "user", "assistant") else "user"
        text = m.get("content") or ""
        imgs = [i for i in (m.get("images") or []) if isinstance(i, str) and i]
        if imgs and role == "user":
            content = ([{"type": "text", "text": text}] if text else []) + \
                [{"type": "image_url", "image_url": {"url": "data:%s;base64,%s" % (_mime(i), i)}} for i in imgs]
        else:
            content = text
        if role == "assistant" and not text:
            continue
        msgs.append({"role": role, "content": content})
    out = {"model": mid, "messages": msgs, "stream": body.get("stream", True) is not False}
    o = body.get("options") or {}
    if isinstance(o.get("knobs"), dict) and "/api/x/knobs/" in str(prov.get("base") or ""):
        out["l1oid_knobs"] = o["knobs"]  # the knobs a model of yours sets for itself (extras/knobs reads it)

    def num(v, lo, hi):
        try:
            return max(lo, min(hi, float(v)))
        except (TypeError, ValueError):
            return None
    if num(o.get("temperature"), 0.0, 2.0) is not None:
        out["temperature"] = num(o["temperature"], 0.0, 2.0)
    if (num(o.get("num_predict"), -2, 1e7) or 0) > 0:
        out["max_tokens"] = int(o["num_predict"])
    fmt = body.get("format")
    if not lean:
        if num(o.get("top_p"), 0.0, 1.0) is not None:
            out["top_p"] = num(o["top_p"], 0.0, 1.0)
        if o.get("stop"):
            out["stop"] = [s for s in (o["stop"] if isinstance(o["stop"], list) else [o["stop"]]) if isinstance(s, str) and s][:4]
        for k in ("presence_penalty", "frequency_penalty", "seed"):
            if o.get(k) is not None:
                out[k] = o[k]
        if fmt == "json":
            out["response_format"] = {"type": "json_object"}
        elif isinstance(fmt, dict):
            out["response_format"] = {"type": "json_schema", "json_schema": {"name": "answer", "schema": fmt}}
        if out["stream"] and (CLOUD_PRESETS.get(prov.get("preset")) or {}).get("usage_opts", True) and prov.get("preset") != "mistral":
            out["stream_options"] = {"include_usage": True}
    elif fmt:  # the plainest request a service takes: the JSON is asked in words
        rule = "Answer with JSON only, no other text." + (" It must follow this JSON schema: %s" % json.dumps(fmt) if isinstance(fmt, dict) else "")
        if msgs and msgs[0]["role"] == "system" and isinstance(msgs[0]["content"], str):
            msgs[0] = dict(msgs[0], content=msgs[0]["content"] + "\n\n" + rule)
        else:
            msgs.insert(0, {"role": "system", "content": rule})
    return out


def _now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class _FakeSock:
    """What the app does to a connection's socket (a timeout, a shutdown to stop a reply), for a cloud request."""

    def __init__(self, owner):
        self.owner, self.timeout = owner, 300

    def settimeout(self, t):
        self.timeout = t
        up = self.owner.up
        if up is not None and up.sock is not None:
            try:
                up.sock.settimeout(t)
            except OSError:
                pass

    def shutdown(self, how=None):
        self.owner.close()


class _FakeResp:
    """An answer written here, read like Ollama's (status, read, readline)."""

    def __init__(self, status, obj=None, lines=None):
        self.status = status
        self.reason = "OK" if status == 200 else "Error"
        self.headers = {}
        self._buf = io.BytesIO(json.dumps(obj).encode() if lines is None else b"".join(json.dumps(x).encode() + b"\n" for x in lines))

    def read(self, n=-1):
        return self._buf.read(n)

    def readline(self, n=-1):
        return self._buf.readline(n)

    def getheader(self, name, default=None):
        return default

    def close(self):
        pass


class _CloudStream:
    """A provider's streamed answer (server-sent events), read line by line as Ollama's (one JSON per line)."""

    def __init__(self, owner, resp, body, pid, prov, mid, restorer=None):
        self.owner, self.resp, self.body, self.pid, self.prov, self.mid = owner, resp, body, pid, prov, mid
        self.restorer = restorer
        self._think_restorer = restorer.clone_for_stream() if restorer is not None and hasattr(restorer, "clone_for_stream") else None
        self.status, self.reason, self.headers = 200, "OK", {}
        self.done, self.pending, self.usage, self.finish = False, [], None, "stop"
        self.t0, self.first, self.counted = time.time(), None, False
        self.think = body.get("think") is True

    def _line(self, obj):
        return json.dumps(obj).encode() + b"\n"

    def _end(self):
        self.done = True
        if not self.counted:
            self.counted = True
            cloud_count(self.pid, self.prov, self.mid, 200, self.usage, self.resp.getheaders())
        tail_c = self.restorer.flush() if self.restorer is not None else ""
        tail_t = self._think_restorer.flush() if self._think_restorer is not None else ""
        t1 = time.time()
        u = self.usage or {}
        first = self.first or t1
        done_line = self._line({"model": self.body.get("model"), "created_at": _now_iso(), "message": {"role": "assistant", "content": ""},
                                "done": True, "done_reason": self.finish, "total_duration": int((t1 - self.t0) * 1e9), "load_duration": 0,
                                "prompt_eval_count": int(u.get("prompt_tokens") or 0), "prompt_eval_duration": int((first - self.t0) * 1e9),
                                "eval_count": int(u.get("completion_tokens") or 0), "eval_duration": int(max(0.001, t1 - first) * 1e9)})
        if tail_c or tail_t:
            msg = {"role": "assistant", "content": tail_c}
            if tail_t:
                msg["thinking"] = tail_t
            self.pending.append(done_line)
            return self._line({"model": self.body.get("model"), "created_at": _now_iso(), "message": msg, "done": False})
        return done_line

    def readline(self, n=-1):
        while True:
            if self.pending:
                return self.pending.pop(0)
            if self.done:
                return b""
            raw = self.resp.readline()
            if not raw:
                return self._end()
            line = raw.decode("utf-8", "replace").strip()
            if not line or line.startswith(":") or not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                return self._end()
            try:
                chunk = json.loads(data)
            except ValueError:
                continue
            if chunk.get("error"):
                e = chunk["error"]
                msg = cloud_error(self.prov, self.mid, int((e.get("code") if isinstance(e, dict) and str(e.get("code") or "").isdigit() else 0) or 502),
                                  json.dumps({"error": e}))
                self.done, self.counted = True, True
                cloud_count(self.pid, self.prov, self.mid, 502, None, None, msg)
                return self._line({"error": msg})
            if chunk.get("usage"):
                self.usage = chunk["usage"]
            for ch in chunk.get("choices") or []:
                d = ch.get("delta") or ch.get("message") or {}
                text = d.get("content") or ""
                if isinstance(text, list):
                    text = "".join(p.get("text", "") for p in text if isinstance(p, dict))
                thought = (d.get("reasoning_content") or d.get("reasoning") or "") if self.think else ""
                if ch.get("finish_reason"):
                    self.finish = "length" if ch["finish_reason"] == "length" else "stop"
                if text or thought:
                    if self.restorer is not None and text:
                        text = self.restorer.feed(text)
                    if self._think_restorer is not None and thought:
                        thought = self._think_restorer.feed(thought)
                if text or thought:
                    if self.first is None:
                        self.first = time.time()
                    msg = {"role": "assistant", "content": text}
                    if thought:
                        msg["thinking"] = thought
                    self.pending.append(self._line({"model": self.body.get("model"), "created_at": _now_iso(), "message": msg, "done": False}))

    def read(self, n=-1):
        out = []
        while True:
            line = self.readline()
            if not line:
                return b"".join(out)
            out.append(line)

    def getheader(self, name, default=None):
        return default

    def close(self):
        self.owner.close()



# ---------------------------------------------------------------- the providers' own lists of models
def cloud_list(prov):
    """Every chat model a provider offers: [{"id", "name", "ctx", "vision", "free"}]."""
    pre = CLOUD_PRESETS.get(prov.get("preset")) or {}
    url = pre.get("models_url") or prov["base"].rstrip("/") + "/models"
    conn = None
    try:
        conn, r = cloud_http(prov, "GET", url, timeout=25)
        raw = r.read()
        if r.status != 200:
            raise ApiError(400 if r.status != 401 else 401, cloud_error(prov, "the list of models", r.status, raw))
        j = json.loads(raw)
    except (OSError, http.client.HTTPException) as e:
        raise ApiError(502, "Can't reach %s (%s): is this computer online, and the address right?" % (prov.get("label") or "the service", e.__class__.__name__))
    except ValueError:
        raise ApiError(502, "%s answered something that is not a list of models: is the address right (it usually ends with /v1)?" % (prov.get("label") or "The service"))
    finally:
        if conn is not None:
            conn.close()
    items = j if isinstance(j, list) else (j.get("data") or j.get("models") or [])
    skip = re.compile(pre["skip"], re.I) if pre.get("skip") else None
    out, seen = [], set()
    for it in items:
        if not isinstance(it, dict):
            continue
        mid = str(it.get("id") or it.get("name") or "")
        if mid.startswith("models/"):
            mid = mid[7:]
        if not mid or mid in seen or (skip and skip.search(mid)):
            continue
        caps = it.get("capabilities") if isinstance(it.get("capabilities"), dict) else {}
        if caps and caps.get("completion_chat") is False:
            continue
        if it.get("active") is False:
            continue
        seen.add(mid)
        mods = (it.get("architecture") or {}).get("input_modalities") or it.get("supported_input_modalities") or []
        price = it.get("pricing") or {}
        free = mid.endswith(":free") or mid == "openrouter/free" or (str(price.get("prompt")) in ("0", "0.0") and str(price.get("completion")) in ("0", "0.0"))
        out.append({"id": mid, "name": str(it.get("name") or it.get("display_name") or "")[:80],
                    "ctx": it.get("context_length") or it.get("context_window") or it.get("max_context_length")
                    or ((it.get("limits") or {}).get("max_input_tokens") if isinstance(it.get("limits"), dict) else None) or pre.get("ctx"),
                    "vision": bool(pre.get("vision") or caps.get("vision") or "image" in mods or "image" in [str(x).lower() for x in mods]),
                    "free": True if free else (None if prov.get("preset") != "openrouter" else False)})
    out.sort(key=lambda x: (x["id"] not in (pre.get("suggest") or []), x["id"]))
    return out





ACTIVE = {}  # chat_id -> {"stop": Event, "conn": HTTPConnection}
ACTIVE_LOCK = threading.Lock()


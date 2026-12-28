"""Ollama HTTP client, connection pooling, model capabilities, and reading estimates."""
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
# Ollama
# ----------------------------------------------------------------------------
def normalize_ollama_url(v):
    v = (v or "").strip().rstrip("/")
    if not v:
        return "http://127.0.0.1:11434"
    if "://" not in v:
        v = "http://" + v
    u = urllib.parse.urlsplit(v)
    host = u.hostname or "127.0.0.1"
    if host == "0.0.0.0":
        host = "127.0.0.1"
    if ":" in host:
        host = "[%s]" % host
    port = u.port or (443 if u.scheme == "https" else 11434)
    return "%s://%s:%d" % (u.scheme if u.scheme in ("http", "https") else "http", host, port)


def ollama_url():
    if CFG["ollama_cli"]:
        return normalize_ollama_url(CFG["ollama_cli"])
    saved = kv_get("ollama_url")
    if saved:
        return normalize_ollama_url(saved)
    return normalize_ollama_url(os.environ.get("OLLAMA_HOST"))


def ollama_direct(timeout=8):
    """A plain connection to Ollama (ollama_conn() adds the cloud models on top of it)."""
    u = urllib.parse.urlsplit(ollama_url())
    if u.scheme == "https":
        return http.client.HTTPSConnection(u.hostname, u.port, timeout=timeout)
    return http.client.HTTPConnection(u.hostname, u.port, timeout=timeout)



def cpu_threads():
    """How many CPU threads Ollama may use for the models (0: Ollama decides, usually one per core)."""
    try:
        return max(0, min(64, int(kv_get("num_thread") or 0)))
    except (TypeError, ValueError):
        return 0


def with_threads(payload, alone=True):
    """Called on every chat request to Ollama, just before it goes. Every request carries the same thread count (if
    two differed, Ollama would load the model again), and with "one model at a time" any other model is let go first."""
    if not isinstance(payload, dict) or "messages" not in payload:
        return payload
    if is_cloud(payload.get("model")):
        return payload  # a cloud model: no threads to set, and the models of this computer stay where they are
    n = cpu_threads()
    if n:
        payload["options"] = dict(payload.get("options") or {}, num_thread=n)
    if payload.get("model") and any(m.get("role") == "system" for m in payload["messages"][1:]) and system_first(payload["model"]):
        payload["messages"] = fold_system(list(payload["messages"]))
    if alone and kv_get("one_model", True) and payload.get("model"):
        only_model(payload["model"])
    return payload


ONE_LOCK = threading.Lock()


def only_model(model):
    """Unloads every model Ollama holds except `model`, so that two never share the memory of a small computer."""
    if not model or model == "auto":
        return
    with ONE_LOCK:
        try:
            status, data = ollama_json("GET", "/api/ps", timeout=3)
        except (OSError, http.client.HTTPException, ValueError):
            return
        names = [m.get("name") or m.get("model") for m in (data.get("models") or [])] if status == 200 else []
        for name in names:
            if re.search(r"embed|bge|minilm|e5-|nomic", name or "", re.I):
                continue  # an embedding model (a project reading by meaning) is small: reloading it at every message would cost more
            if name and name.lower() not in (model.lower(), model.lower() + ":latest") and name.lower().replace(":latest", "") != model.lower():
                try:
                    ollama_json("POST", "/api/generate", {"model": name, "keep_alive": 0}, timeout=60)
                except (OSError, http.client.HTTPException, ValueError):
                    pass
                PS_CACHE["t"] = 0


def ollama_json(method, path, body=None, timeout=8, alone=True, track=None):
    """Returns (status, parsed_json_or_text). Raises OSError when Ollama is unreachable.
    alone=False: other models may stay loaded (flows run several small models side by side).
    track: a set the connection is kept in while it works, so another thread can close it (Ollama then stops
    generating: a flow stopped halfway)."""
    conn = ollama_conn(timeout)
    if track is not None:
        track.add(conn)
    try:
        data = json.dumps(with_threads(body, alone) if path == "/api/chat" else body).encode() if body is not None else None
        conn.request(method, path, body=data, headers={"Content-Type": "application/json"} if data else {})
        r = conn.getresponse()
        raw = r.read()
        try:
            return r.status, json.loads(raw) if raw else {}
        except ValueError:
            return r.status, {"error": raw.decode("utf-8", "replace")[:500]}
    finally:
        if track is not None:
            track.discard(conn)
        conn.close()


def unreachable_msg():
    return "Can't reach Ollama at %s. Start it with “ollama serve” (or check the address in Settings)." % ollama_url()



class OllamaConn:
    """What ollama_conn() returns: Ollama itself, or a cloud provider when the request names a cloud model.
    The app uses it exactly like http.client's connection: request(), sock.settimeout(), getresponse(), close()."""

    def __init__(self, timeout=8):
        self.timeout, self.real, self.up, self.job, self._sock, self.closed = timeout, None, None, None, None, False

    @property
    def sock(self):
        if self.real is not None:
            return self.real.sock
        if self.job is not None:
            if self._sock is None:
                self._sock = _FakeSock(self)
            return self._sock
        return None

    def request(self, method, path, body=None, headers=None):
        model, parsed = None, None
        if body:
            try:
                parsed = json.loads(body)
                model = parsed.get("model") or parsed.get("name")
            except (ValueError, AttributeError, TypeError):
                parsed = None
        split = cloud_split(model) if model else None
        if not split and isinstance(parsed, dict) and isinstance(parsed.get("options"), dict) and "knobs" in parsed["options"]:
            parsed["options"].pop("knobs")  # only for the knobs' own models: Ollama does not know it
            body = json.dumps(parsed).encode()
            if headers and "Content-Length" in headers:
                headers = dict(headers, **{"Content-Length": str(len(body))})
        if path == "/api/tags" and cloud_cfg()["providers"]:
            self.job = ("tags", None, None)
            return
        if split:
            self.job = (path, parsed, split)
            return
        self.real = ollama_direct(self.timeout)
        self.real.request(method, path, body=body, headers=headers or {})

    def getresponse(self):
        if self.real is not None:
            return self.real.getresponse()
        path, body, split = self.job
        if path == "tags":
            return self._tags()
        pid, prov, mid = split
        if path == "/api/show":
            caps = ["completion"] + (["vision"] if (prov.get("models") or {}).get(mid, {}).get("vision") else [])
            ctx = (prov.get("models") or {}).get(mid, {}).get("ctx") or (CLOUD_PRESETS.get(prov.get("preset")) or {}).get("ctx") or 131072
            return _FakeResp(200, {"capabilities": caps, "model_info": {"cloud.context_length": ctx}, "template": "", "parameters": "",
                                   "system": "", "details": {"family": prov.get("label") or pid, "parameter_size": "cloud"}})
        if path == "/api/generate":  # loading or letting go of a model: nothing to do for a cloud one
            return _FakeResp(200, {"model": body.get("model"), "done": True, "response": ""})
        if path != "/api/chat":
            return _FakeResp(400, {"error": "%s is a cloud model: it can only chat (not embed or be downloaded)." % body.get("model")})
        return self._chat(body, pid, prov, mid)

    def _tags(self):
        cloud = cloud_tags()
        try:
            self.real = ollama_direct(self.timeout)
            self.real.request("GET", "/api/tags")
            r = self.real.getresponse()
            raw = r.read()
            data = json.loads(raw) if r.status == 200 and raw else None
        except (OSError, http.client.HTTPException, ValueError):
            if not cloud:
                raise
            return _FakeResp(200, {"models": cloud, "ollama_down": True})
        finally:
            if self.real is not None:
                self.real.close()
                self.real = None
        if data is None:
            try:
                err_obj = json.loads(raw) if raw else {}
            except ValueError:
                err_obj = {"error": raw.decode("utf-8", "replace")[:300] or "Ollama returned %s." % r.status}
            return _FakeResp(r.status, err_obj)
        data["models"] = list(data.get("models") or []) + cloud
        return _FakeResp(200, data)

    def _chat(self, body, pid, prov, mid):
        o = body.get("options") or {}
        if body.get("stream") is False and o.get("num_predict") in (0, 1) and not body.get("format"):
            return _FakeResp(200, {"model": body.get("model"), "created_at": _now_iso(), "done": True,  # a warm-up: not one request spent on it
                                   "message": {"role": "assistant", "content": ""}, "eval_count": 0, "prompt_eval_count": 0})
        if not prov.get("key") and prov.get("preset") != "custom":
            return _FakeResp(401, {"error": "%s has no key: add it in Settings > Cloud models." % (prov.get("label") or pid)})
        stream = body.get("stream", True) is not False
        timeout = min(600, max(30, (self._sock.timeout if self._sock else self.timeout) or 300))
        restorer = None
        if CLOUD_HOOKS and not body.get("skip_shield") and not _is_local_url(prov.get("base") or ""):
            for hook in CLOUD_HOOKS:
                try:
                    res = hook(body, pid, prov, mid)
                except Exception:
                    return _FakeResp(422, {"error": "Privacy Shield encountered an error and blocked this cloud request to protect your data."})
                if isinstance(res, dict):
                    if res.get("block"):
                        return _FakeResp(422, {"error": res.get("error") or "Request blocked by Privacy Shield."})
                    if res.get("body") is not None:
                        body = res["body"]
                    if res.get("restorer") is not None:
                        restorer = res["restorer"]
                    if res.get("meta") is not None:
                        SHIELD_META[threading.get_ident()] = res["meta"]
                    break
        resp, last = None, None
        for lean in (False, True):
            try:
                self.up, resp = cloud_http(prov, "POST", prov["base"].rstrip("/") + "/chat/completions", cloud_payload(prov, mid, body, lean),
                                           timeout=timeout, stream=stream)
            except (OSError, http.client.HTTPException) as e:
                if self.closed:
                    raise
                msg = "Can't reach %s (%s): is this computer online?" % (prov.get("label") or pid, e.__class__.__name__)
                cloud_count(pid, prov, mid, 0, error=msg)
                return _FakeResp(502, {"error": msg})
            if resp.status == 200:
                break
            try:
                last = (resp.status, resp.read(), resp.getheaders())
            except (OSError, http.client.HTTPException):
                last = (resp.status, b"", resp.getheaders())
            finally:
                if self.up is not None:
                    self.up.close()
                    self.up = None
            if resp.status != 400:  # a 400 may be an option this service does not take: once more, plainer
                break
        if resp is None or resp.status != 200:
            status, raw, hdrs = last
            msg = cloud_error(prov, mid, status, raw)
            cloud_count(pid, prov, mid, status, None, hdrs, msg)
            return _FakeResp(404 if status == 404 else status if status in (400, 401, 402, 403, 429) else 502, {"error": msg})
        if stream:
            return _CloudStream(self, resp, body, pid, prov, mid, restorer=restorer)
        try:
            raw = resp.read()
            hdrs = resp.getheaders()
        except (OSError, http.client.HTTPException) as e:
            cloud_count(pid, prov, mid, 502, None, None, e.__class__.__name__)
            return _FakeResp(502, {"error": "%s closed the connection early." % (prov.get("label") or pid)})
        finally:
            if self.up is not None:
                self.up.close()
                self.up = None
        try:
            j = json.loads(raw)
            ch = (j.get("choices") or [{}])[0]
            m = ch.get("message") or {}
            text = m.get("content") or ""
            if isinstance(text, list):
                text = "".join(p.get("text", "") for p in text if isinstance(p, dict))
        except (ValueError, AttributeError, IndexError):
            cloud_count(pid, prov, mid, 502, None, hdrs, "unreadable answer")
            return _FakeResp(502, {"error": "%s gave an answer that could not be read." % (prov.get("label") or pid)})
        u = j.get("usage") or {}
        cloud_count(pid, prov, mid, 200, u, hdrs)
        if restorer is not None:
            text = restorer.restore_all(text)
        msg = {"role": "assistant", "content": text}
        thought = m.get("reasoning_content") or m.get("reasoning") or ""
        if thought and body.get("think") is True:
            msg["thinking"] = restorer.restore_all(thought) if restorer is not None else thought
        return _FakeResp(200, {"model": body.get("model"), "created_at": _now_iso(), "message": msg, "done": True,
                               "done_reason": "length" if ch.get("finish_reason") == "length" else "stop",
                               "prompt_eval_count": int(u.get("prompt_tokens") or 0), "eval_count": int(u.get("completion_tokens") or 0)})

    def close(self):
        self.closed = True
        for c in (self.real, self.up):
            if c is not None:
                try:
                    if c.sock is not None:
                        c.sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                try:
                    c.close()
                except Exception:
                    pass


def ollama_conn(timeout=8):
    """A connection to Ollama, or through it to a cloud model (see OllamaConn)."""
    return OllamaConn(timeout)



# ----------------------------------------------------------------------------
SEEN = {}  # model -> the text Ollama read last with it (in prompt_text form)
READ_LOCK = threading.Lock()
PS_CACHE = {"t": 0, "names": None}


def prompt_text(messages):
    return "".join("\x00%s\x01%s%s" % (m.get("role"), m.get("content") or "", "\x02" * len(m.get("images") or []))
                   for m in messages)


def reading_speed(model):
    sp = (kv_get("reading_speed") or {}).get(model) or {}
    return {"tps": float(sp.get("tps") or 20.0), "cpt": float(sp.get("cpt") or 3.6), "load": float(sp.get("load") or 6.0)}


def loaded_models():
    """The names Ollama holds in memory, asked at most every two seconds; None if Ollama did not answer."""
    if time.time() - PS_CACHE["t"] < 2:
        return PS_CACHE["names"]
    try:
        status, data = ollama_json("GET", "/api/ps", timeout=2)
        names = {m.get("name") or m.get("model") for m in (data.get("models") or [])} if status == 200 else None
    except (OSError, http.client.HTTPException, ValueError, AttributeError):
        names = None
    PS_CACHE.update(t=time.time(), names=names)
    return names


def reading_estimate(model, messages, seen=None, loaded=None):
    """{"tokens", "read", "load"}: tokens Ollama still has to read and the seconds it will take."""
    if is_cloud(model):  # read on someone else's computers, in a moment
        return {"tokens": int(len(prompt_text(messages)) / 3.6), "read": 0, "load": 0}
    sp = reading_speed(model)
    if loaded is None:
        names = loaded_models()
        loaded = names is None or any(
            (n or "").lower() in (model.lower(), model.lower() + ":latest") or (n or "").lower().replace(":latest", "") == model.lower()
            for n in names
        )
    text = prompt_text(messages)
    seen = SEEN.get(model, "") if seen is None else seen
    same = len(os.path.commonprefix([seen, text])) if (seen and loaded) else 0
    rest = text[same:]
    tokens = (len(rest) - rest.count("\x02")) / sp["cpt"] + 280 * rest.count("\x02") + 6 * rest.count("\x00")
    return {"tokens": int(tokens), "read": round(tokens / sp["tps"], 1), "load": 0 if loaded else round(sp["load"], 1)}


def note_read(model, messages, reply="", stats=None, est=None):
    """After a request: what is now in Ollama's memory for this model, and how fast it read (to estimate better)."""
    text = prompt_text(messages) + ("\x00assistant\x01" + reply if reply else "")
    with READ_LOCK:
        SEEN[model] = text
        if not stats or not est:
            return
        try:
            speeds = kv_get("reading_speed") or {}
            sp = dict(speeds.get(model) or {})
            dur = (stats.get("prompt_eval_duration") or 0) / 1e9
            count = stats.get("prompt_eval_count") or 0
            new_tok = est.get("tokens") or 0
            # depending on its version, Ollama counts all the prompt or only the part it had to read
            total_chars = len(prompt_text(messages))
            if count > 50:
                cpt_all = total_chars / count
                old = float(sp.get("cpt") or 3.6)
                if 1.8 < cpt_all < 6.5 and (new_tok * 1.4 >= count or abs(cpt_all - old) < 0.8):
                    sp["cpt"] = round(old * 0.7 + cpt_all * 0.3, 3)
            if dur > 0.8 and new_tok > 120:
                tps = min(new_tok, count or new_tok) / dur
                if 1 < tps < 5000:
                    sp["tps"] = round(float(sp.get("tps") or tps) * 0.6 + tps * 0.4, 2) if sp.get("tps") else round(tps, 2)
            load = (stats.get("load_duration") or 0) / 1e9
            if load > 1.0:
                sp["load"] = round(float(sp.get("load") or load) * 0.5 + load * 0.5, 2)
            speeds[model] = sp
            kv_set("reading_speed", speeds)
        except (TypeError, ValueError, sqlite3.Error):
            pass



def model_fit(size_bytes, ram_gb):
    if not size_bytes or not ram_gb:
        return ""
    gb = size_bytes / 1e9
    ratio = gb / max(1.0, ram_gb)
    if ratio <= 0.28:
        return "instant"
    if ratio <= 0.55:
        return "smooth"
    if ratio <= 0.78:
        return "tight"
    return "heavy"



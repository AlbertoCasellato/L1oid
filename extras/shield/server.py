"""Privacy Shield (Redact & Burst): replaces sensitive data with placeholders locally before a request
leaves for a cloud provider, and restores the real values in real time as the reply streams back.

Nothing is stored on disk except your rules/glossary in kv("shield.cfg"). Recent redaction previews and
the Hybrid entity cache live only in memory so you stay fast across multi-turn chats without leaking history.
Delete extras/shield to remove Privacy Shield from the app.
"""
from collections import OrderedDict
import copy
import hashlib
import json
import re
import threading
import time

api = None
LOCK = threading.RLock()
EVENTS = []  # newest first, max 40, in-memory only
STATS = {"requests": 0, "redacted": 0}
MAX_EVENTS = 40
ENTITY_CACHE = OrderedDict()  # (model, frozenset(kinds), sha256) -> [(text, kind), ...], max 500
MAX_ENTITY_CACHE = 500
_PROFILE_CACHE = {"ts": 0.0, "terms": []}


class ShieldBlockedError(Exception):
    """Raised when Privacy Shield must fail-closed and block an outbound cloud request."""


DEFAULT_CFG = {
    "enabled": True,
    "mode": "rules",  # "rules" | "hybrid"
    "local_model": "",
    "categories": {
        "person_name": True,
        "org": True,
        "address": True,
        "path": True,
        "email": True,
        "phone": True,
        "iban": True,
        "tax_id": True,
        "card": True,
        "secret": True,
        "ip": True,
        "amount": False,
        "date": False,
    },
    "custom": [],  # [{"term": "...", "label": "CLIENT"}]
    "providers_skip": [],
    "fail_closed": True,
    "block_images": True,
    "protect_profile": True,
    "opaque_tags": False,
    "review_before_send": False,
}

SAMPLE_TEXT = (
    "Hi Alex Rivera,\n"
    "Please send the contract for Acme Ltd. (EIN 12-3456789) at 742 Evergreen Ave\n"
    "to alex.rivera@acme-corp.com or call +1 415-555-0192.\n"
    "Draft path: /home/alex/projects/report.pdf — wire € 4.850,00 to IBAN DE89 3704 0044 0532 0130 00\n"
    "before 18/12/2026. Internal node: 192.168.10.42, token sk-proj-9a8b7c6d5e4f3a2b1c0d.\n"
)

TAG_RE = re.compile(r"\[[A-Za-z][A-Za-z0-9_]{1,36}\]")
TAIL_RE = re.compile(r"\[[A-Za-z0-9_]{0,36}$")

SECRET_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{24,}|xox[baprs]-[A-Za-z0-9-]{16,}|gsk_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b"
    r"|(?i:\bBearer\s+[A-Za-z0-9._-]{20,})"
    r"|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"
)
IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b")
CF_RE = re.compile(r"\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b")
VAT_RE = re.compile(r"\b(?:IT|DE|FR|ES|NL|BE|AT|CH|GB)\s?\d{8,12}\b|(?i:\bP\.?\s*IVA\s*:?\s*\d{11}\b)")
CARD_RE = re.compile(r"\b\d(?:[ -]?\d){12,18}\b")
EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
PHONE_RE = re.compile(
    r"(?<!\w)(?:\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}|0\d{1,3}[\s.-]\d{3,4}[\s.-]\d{3,4}|3\d{2}[\s.-]\d{3}[\s.-]\d{4})\b"
)
PRIV_IP_RE = re.compile(r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b")
AMOUNT_RE = re.compile(r"(?:(?:€|\$|£|EUR|USD|GBP)\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:€|EUR|USD|GBP|\$))")
DATE_RE = re.compile(r"\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b")
GREETING_NAME_RE = re.compile(
    r"(\b(?:Ciao|Salve|Gentile|Egregio|Egregia|Caro|Cara|Spett\.le|Dear|Hi|Hello|Dott\.|Dott\.ssa|Dr\.|Prof\.|Ing\.|Avv\.|Sig\.|Sig\.ra|Mr\.|Mrs\.|Ms\.)\s+)"
    r"([A-ZÀ-Ý][a-zà-ÿ'-]{1,24}(?:\s+(?:De|Di|Da|Del|Della|Van|Von|Mc|Mac)?\s*[A-ZÀ-Ý][a-zà-ÿ'-]{1,24}){1,2})\b"
)
ORG_SUFFIX_RE = re.compile(
    r"\b[A-ZÀ-Ý][A-Za-zÀ-ÿ0-9&'. -]{1,40}\s+(?:S\.r\.l\.|S\.p\.A\.|S\.n\.c\.|S\.a\.s\.|S\.r\.l\.s\.|Inc\.|Ltd\.|LLC|GmbH|AG|S\.A\.)(?=\W|$)"
)
PATH_USER_RE = re.compile(r"((?:/home/|/Users/|C:\\Users\\))([A-Za-z0-9._-]{2,40})(?=[/\\]|$)")
ADDRESS_RE = re.compile(
    r"\b(?:Via|Viale|Piazza|Piazzale|Corso|Largo|Vicolo|Strada|Contrada)\s+"
    r"[A-ZÀ-Ý][A-Za-zÀ-ÿ' .]{2,35}(?:,?\s*(?:n\.?\s*)?\d{1,4}[a-zA-Z]?)?\b"
    r"|\b\d{1,5}\s+[A-Z][A-Za-z'. -]{2,30}\s+(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Boulevard|Blvd\.?|Lane|Ln\.?|Drive|Dr\.?)\b"
)

_COMMON_WORDS = {
    "casa", "roma", "test", "user", "data", "work", "from", "with", "this", "that",
    "come", "sono", "dell", "dalla", "more", "info", "note", "file", "chat", "code",
    "text", "name", "mail", "time", "date", "line", "page", "book", "list", "link",
    "help", "part", "send", "read", "ciao", "buon", "giorno", "sera", "grazie",
    "hello", "dear", "true", "false", "null", "none", "auto", "home", "root",
}


def _luhn_ok(raw):
    digits = [int(c) for c in raw if c.isdigit()]
    if not (13 <= len(digits) <= 19):
        return False
    total = 0
    for i, d in enumerate(reversed(digits)):
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def _sanitize_cfg(raw):
    raw = raw if isinstance(raw, dict) else {}
    c = copy.deepcopy(DEFAULT_CFG)
    if isinstance(raw.get("enabled"), bool):
        c["enabled"] = raw["enabled"]
    if raw.get("mode") in ("rules", "hybrid"):
        c["mode"] = raw["mode"]
    if isinstance(raw.get("local_model"), str):
        c["local_model"] = api.clean_str(raw["local_model"], 200).strip()
    if isinstance(raw.get("categories"), dict):
        for k in c["categories"]:
            if k in raw["categories"]:
                c["categories"][k] = bool(raw["categories"][k])
    if isinstance(raw.get("custom"), list):
        items = []
        for x in raw["custom"][:100]:
            if isinstance(x, dict) and str(x.get("term") or "").strip():
                term = api.clean_str(x["term"], 120).strip()
                label = re.sub(r"[^A-Z0-9_]", "_", api.clean_str(x.get("label") or "TERM", 20).upper()).strip("_") or "TERM"
                items.append({"term": term, "label": label})
        c["custom"] = items
    if isinstance(raw.get("providers_skip"), list):
        c["providers_skip"] = [api.clean_str(p, 40) for p in raw["providers_skip"][:30] if isinstance(p, str)]
    for bk in ("fail_closed", "block_images", "protect_profile", "opaque_tags", "review_before_send"):
        if isinstance(raw.get(bk), bool):
            c[bk] = raw[bk]
    return c


def _cfg():
    return _sanitize_cfg(api.kv_get("shield.cfg") or {})


def _chunk_text(text, chunk_size=3500, overlap=120, max_chunks=4):
    """Split long text into overlapping chunks so Hybrid scans beyond 4000 chars without cutting names."""
    s = text or ""
    if len(s) <= chunk_size:
        return [s] if s else []
    chunks = []
    step = max(1, chunk_size - overlap)
    pos = 0
    while pos < len(s) and len(chunks) < max_chunks:
        chunks.append(s[pos:pos + chunk_size])
        if pos + chunk_size >= len(s):
            break
        pos += step
    return chunks


def _profile_terms():
    """Fetch user display names & configured towns (cached 60s in RAM) for automatic self-protection."""
    now = time.time()
    with LOCK:
        if now - _PROFILE_CACHE["ts"] < 60.0 and _PROFILE_CACHE["terms"]:
            return list(_PROFILE_CACHE["terms"])
    terms = []
    try:
        db = api.db()
        rows = db.execute("SELECT name, settings FROM users").fetchall()
        seen = set()
        for row in rows:
            name = (row["name"] if isinstance(row, dict) or hasattr(row, "keys") else row[0]) or ""
            raw_set = (row["settings"] if isinstance(row, dict) or hasattr(row, "keys") else row[1]) or "{}"
            name = str(name).strip()
            if len(name) >= 3 and name.lower() not in _COMMON_WORDS and name.lower() not in seen:
                seen.add(name.lower())
                terms.append((name, "PERSON"))
            try:
                st = json.loads(raw_set) if isinstance(raw_set, str) else {}
            except ValueError:
                st = {}
            town = str(st.get("town") or "").strip()
            if len(town) >= 3 and town.lower() not in _COMMON_WORDS and town.lower() not in seen:
                seen.add(town.lower())
                terms.append((town, "ADDRESS"))
    except Exception:
        return []
    with LOCK:
        _PROFILE_CACHE["ts"] = now
        _PROFILE_CACHE["terms"] = list(terms)
    return terms


def _has_images(messages):
    """Return True if any message in the request carries an image."""
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        if any(isinstance(i, str) and i for i in (m.get("images") or [])):
            return True
        c = m.get("content")
        if isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and part.get("type") in ("image_url", "image"):
                    return True
    return False


class StreamRestorer:
    """Replaces [TAG_N] placeholders with real values, buffering partial bracketed tags across stream chunks."""

    def __init__(self, tag_to_real):
        self.tag_to_real = dict(tag_to_real)
        self.lower_map = {k.lower(): v for k, v in self.tag_to_real.items()}
        self._buf = ""

    def clone_for_stream(self):
        return StreamRestorer(self.tag_to_real)

    def restore_all(self, text):
        if not text or not self.lower_map:
            return text or ""
        return TAG_RE.sub(lambda m: self.lower_map.get(m.group(0).lower(), m.group(0)), text)

    def feed(self, chunk):
        if not chunk:
            return ""
        if not self.lower_map:
            return chunk
        buf = self.restore_all(self._buf + chunk)
        m = TAIL_RE.search(buf)
        if m:
            self._buf = m.group(0)
            return buf[:m.start()]
        self._buf = ""
        return buf

    def flush(self):
        if not self._buf:
            return ""
        out = self.restore_all(self._buf)
        self._buf = ""
        return out


class ShieldSession:
    """Deterministic ordered redactor for one request (consistent placeholders across all messages)."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.real_to_tag = {}
        self.tag_to_real = {}
        self.counters = {}
        self.kinds = {}
        self.mappings = []
        self.used_llm = ""
        self._avoid_tags = set()

    def _scan_existing_tags(self, text):
        if text:
            self._avoid_tags.update(TAG_RE.findall(text))

    def _tag_for(self, real_text, kind):
        key = real_text.strip()
        if not key:
            return real_text
        norm = key.lower()
        if norm in self.real_to_tag:
            return self.real_to_tag[norm]
        label = "ITEM" if self.cfg.get("opaque_tags") else kind
        n = self.counters.get(label, 0) + 1
        tag = "[%s_%d]" % (label, n)
        while tag in self._avoid_tags:
            n += 1
            tag = "[%s_%d]" % (label, n)
        self.counters[label] = n
        self.real_to_tag[norm] = tag
        self.tag_to_real[tag] = key
        self.kinds[kind] = self.kinds.get(kind, 0) + 1
        self.mappings.append({"tag": tag, "kind": kind, "preview": key[:4] + "…" if len(key) > 6 else "***"})
        return tag

    def _sub(self, text, pattern, kind, check=None):
        def repl(m):
            val = m.group(0)
            if TAG_RE.fullmatch(val):
                return val
            if check and not check(val):
                return val
            return self._tag_for(val, kind)
        return pattern.sub(repl, text)

    def _apply_term(self, text, term, kind):
        if not text or not term or len(term) < 2 or TAG_RE.search(term):
            return text
        pat = re.compile(r"(?<!\w)%s(?!\w)" % re.escape(term), re.I)
        return self._sub(text, pat, kind)

    def _apply_rules(self, text):
        if not text:
            return text
        cats = self.cfg.get("categories") or {}
        out = text
        # 1. High-precision structured regexes first (so profile/custom words never break emails or paths)
        if cats.get("secret", True):
            out = self._sub(out, SECRET_RE, "SECRET")
        if cats.get("iban", True):
            out = self._sub(out, IBAN_RE, "IBAN", check=lambda v: len(re.sub(r"\s+", "", v)) >= 15)
        if cats.get("tax_id", True):
            out = self._sub(out, CF_RE, "TAX_ID")
            out = self._sub(out, VAT_RE, "VAT")
        if cats.get("card", True):
            out = self._sub(out, CARD_RE, "CARD", check=_luhn_ok)
        if cats.get("email", True):
            out = self._sub(out, EMAIL_RE, "EMAIL")
        if cats.get("phone", True):
            out = self._sub(out, PHONE_RE, "PHONE")
        if cats.get("ip", True):
            out = self._sub(out, PRIV_IP_RE, "IP")
        if cats.get("path", True):
            out = PATH_USER_RE.sub(
                lambda m: m.group(1) + (m.group(2) if TAG_RE.search(m.group(2)) else self._tag_for(m.group(2), "USER")),
                out,
            )
        if cats.get("address", True):
            out = self._sub(out, ADDRESS_RE, "ADDRESS")
        if cats.get("amount", False):
            out = self._sub(out, AMOUNT_RE, "AMOUNT")
        if cats.get("date", False):
            out = self._sub(out, DATE_RE, "DATE")
        # 2. Custom glossary (longest terms first)
        for item in sorted(self.cfg.get("custom") or [], key=lambda x: -len(x["term"])):
            out = self._apply_term(out, item["term"], item["label"])
        # 3. Auto-protect user profile (name + town)
        if self.cfg.get("protect_profile", True):
            for term, kind in _profile_terms():
                out = self._apply_term(out, term, kind)
        # 4. Contextual name & org suffixes
        if cats.get("person_name", True):
            out = GREETING_NAME_RE.sub(
                lambda m: m.group(1) + (m.group(2) if TAG_RE.search(m.group(2)) else self._tag_for(m.group(2), "PERSON")),
                out,
            )
        if cats.get("org", True):
            out = self._sub(out, ORG_SUFFIX_RE, "ORG")
        return out

    def _hybrid_model(self):
        cats = self.cfg.get("categories") or {}
        want_kinds = {
            k for k, enabled in (
                ("PERSON", cats.get("person_name", True)),
                ("ORG", cats.get("org", True)),
                ("ADDRESS", cats.get("address", True)),
            ) if enabled
        }
        if not want_kinds:
            return "", set()
        lm = (self.cfg.get("local_model") or "").strip()
        if not lm:
            mods = _local_models()
            lm = mods[0] if mods else ""
        if not lm or api.is_cloud(lm):
            return "", want_kinds
        return lm, want_kinds

    def _partial_variants(self):
        """Derive safe standalone surname/username variants from already-redacted entities."""
        variants = []
        seen = set()
        for kind, real in [(m["kind"], self.tag_to_real.get(m["tag"], "")) for m in self.mappings]:
            if kind == "PERSON":
                parts = [p.strip(".,;:'\"") for p in real.split()]
                if len(parts) >= 2:
                    for w in parts:
                        wl = w.lower()
                        if len(w) >= 4 and wl not in _COMMON_WORDS and wl not in self.real_to_tag and wl not in seen:
                            seen.add(wl)
                            variants.append((w, "PERSON"))
            elif kind == "EMAIL" and "@" in real:
                local = real.split("@", 1)[0]
                ll = local.lower()
                if len(local) >= 5 and ("." in local or "_" in local) and ll not in self.real_to_tag and ll not in seen:
                    seen.add(ll)
                    variants.append((local, "USER"))
        variants.sort(key=lambda x: -len(x[0]))
        return variants

    def redact_text(self, text, use_llm=False, strict=False):
        if not text:
            return text
        self._scan_existing_tags(text)
        out = self._apply_rules(text)
        self.used_llm = ""
        if use_llm and self.cfg.get("mode") == "hybrid":
            lm, want_kinds = self._hybrid_model()
            if want_kinds and not lm:
                if strict:
                    raise ShieldBlockedError("Privacy Shield (Hybrid) has no local Ollama model available and blocked this cloud request. Start Ollama or switch to Rules only.")
            elif want_kinds and lm and len(out.strip()) >= 8:
                self.used_llm = lm
                for ent, kind in self._llm_entities(out, lm, want_kinds, strict=strict):
                    out = self._apply_term(out, ent, kind)
        for v_term, v_kind in self._partial_variants():
            out = self._apply_term(out, v_term, v_kind)
        return out

    def _llm_entities(self, text, model, want_kinds=None, strict=False):
        want_kinds = frozenset(want_kinds or {"PERSON", "ORG", "ADDRESS"})
        digest = hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()
        cache_key = (model, want_kinds, digest)
        with LOCK:
            if cache_key in ENTITY_CACHE:
                ENTITY_CACHE.move_to_end(cache_key)
                return list(ENTITY_CACHE[cache_key])

        ask_bits = []
        if "PERSON" in want_kinds:
            ask_bits.append("every person's full name (first name + last name, e.g. 'Alex Rivera', 'Jordan Patel', 'John Smith') as kind='PERSON'")
        if "ORG" in want_kinds:
            ask_bits.append("company/organization names as kind='ORG'")
        if "ADDRESS" in want_kinds:
            ask_bits.append("street addresses as kind='ADDRESS'")
        sys_prompt = (
            "Extract from the text: " + "; ".join(ask_bits) + ". "
            "Return exact verbatim substrings only. NEVER include placeholders like [EMAIL_1] or [ITEM_1], greetings, or generic words."
        )

        found_map = {}
        for chunk in _chunk_text(text):
            body = {
                "model": model,
                "stream": False,
                "keep_alive": "3m",
                "options": {"temperature": 0.0, "num_ctx": 4096},
                "format": {
                    "type": "object",
                    "properties": {
                        "entities": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {"text": {"type": "string"}, "kind": {"type": "string"}},
                                "required": ["text", "kind"],
                            },
                        }
                    },
                    "required": ["entities"],
                },
                "messages": [{"role": "user", "content": f"{sys_prompt}\n\nText:\n{chunk}"}],
            }
            if api.model_thinks(model):
                body["think"] = False
            try:
                status, out = api.ollama_json("POST", "/api/chat", body, timeout=25, alone=False)
                if status != 200 or not isinstance(out, dict):
                    if strict:
                        raise ShieldBlockedError("Privacy Shield (Hybrid) could not reach the local Ollama model and blocked the cloud request. Start Ollama, switch to Rules only, or pick another local model.")
                    continue
                raw = api.THINK_RE.sub("", ((out.get("message") or {}).get("content") or ""))
                m = re.search(r"\{.*\}", raw, re.S)
                data = json.loads(m.group(0) if m else raw)
                for e in data.get("entities") or []:
                    if isinstance(e, dict) and isinstance(e.get("text"), str):
                        t = e["text"].strip()
                        k = re.sub(r"[^A-Z_]", "", str(e.get("kind") or "ENTITY").upper())
                        if len(t) >= 3 and k in want_kinds and not TAG_RE.search(t):
                            found_map.setdefault(t, k)
            except ShieldBlockedError:
                raise
            except Exception:
                if strict:
                    raise ShieldBlockedError("Privacy Shield (Hybrid) failed while scanning with the local model and blocked the cloud request.")
                continue

        found = sorted(found_map.items(), key=lambda x: -len(x[0]))[:30]
        with LOCK:
            ENTITY_CACHE[cache_key] = list(found)
            ENTITY_CACHE.move_to_end(cache_key)
            while len(ENTITY_CACHE) > MAX_ENTITY_CACHE:
                ENTITY_CACHE.popitem(last=False)
        return found

    def redact_messages(self, messages, strict=False):
        new_msgs = copy.deepcopy(messages or [])
        for m in new_msgs:
            c = m.get("content") if isinstance(m, dict) else None
            if isinstance(c, str):
                self._scan_existing_tags(c)
            elif isinstance(c, list):
                for part in c:
                    if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                        self._scan_existing_tags(part["text"])
        session_entities = {}  # term -> kind

        # Pass 1: apply rules across all messages and run cached Hybrid LLM on all system/user messages
        lm, want_kinds = ("", set())
        if self.cfg.get("mode") == "hybrid":
            lm, want_kinds = self._hybrid_model()
            if want_kinds and not lm and strict:
                raise ShieldBlockedError("Privacy Shield (Hybrid) has no local Ollama model available and blocked this cloud request. Start Ollama or switch to Rules only.")

        def _collect_text(txt, run_llm=False):
            red = self._apply_rules(txt)
            if run_llm and lm and want_kinds and len(red.strip()) >= 8:
                self.used_llm = lm
                for ent, kind in self._llm_entities(red, lm, want_kinds, strict=strict):
                    session_entities.setdefault(ent, kind)
            return red

        for m in new_msgs:
            run_llm = m.get("role") in ("system", "user")
            c = m.get("content")
            if isinstance(c, str) and c:
                m["content"] = _collect_text(c, run_llm=run_llm)
            elif isinstance(c, list):
                for part in c:
                    if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                        part["text"] = _collect_text(part["text"], run_llm=run_llm)

        # Pass 2: propagate all discovered entities + partial variants across ALL messages (including assistant history)
        sorted_ents = sorted(session_entities.items(), key=lambda x: -len(x[0]))
        local_samples = []
        outbound_samples = []

        def _apply_pass2(orig, cur):
            out = cur
            for ent, kind in sorted_ents:
                out = self._apply_term(out, ent, kind)
            return out

        # First run pass2 on system/user to populate tag_to_real for _partial_variants
        for orig_m, m in zip(messages or [], new_msgs):
            oc = orig_m.get("content") if isinstance(orig_m, dict) else ""
            c = m.get("content")
            if isinstance(c, str) and c:
                m["content"] = _apply_pass2(oc, c)
            elif isinstance(c, list):
                for part in c:
                    if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                        part["text"] = _apply_pass2("", part["text"])

        # Now apply partial variants across every message in history and collect samples
        partials = self._partial_variants()
        for orig_m, m in zip(messages or [], new_msgs):
            oc = orig_m.get("content") if isinstance(orig_m, dict) else ""
            c = m.get("content")
            if isinstance(c, str) and c:
                for vt, vk in partials:
                    c = self._apply_term(c, vt, vk)
                m["content"] = c
                if isinstance(oc, str) and c != oc and m.get("role") in ("user", "system"):
                    local_samples.append(oc)
                    outbound_samples.append(c)
            elif isinstance(c, list):
                for part in c:
                    if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                        txt = part["text"]
                        for vt, vk in partials:
                            txt = self._apply_term(txt, vt, vk)
                        part["text"] = txt

        count = sum(self.kinds.values())
        if count > 0:
            ex = "[ITEM_1], [ITEM_2]" if self.cfg.get("opaque_tags") else "[EMAIL_1], [TAX_ID_1], [IBAN_1], [PERSON_1]"
            rule = (
                f"Privacy note: bracketed placeholders like {ex} represent redacted private values. "
                "Refer to them using those exact bracketed tokens unchanged in your reply."
            )
            if new_msgs and new_msgs[0].get("role") == "system" and isinstance(new_msgs[0].get("content"), str):
                new_msgs[0]["content"] = new_msgs[0]["content"] + "\n\n" + rule
            else:
                new_msgs.insert(0, {"role": "system", "content": rule})
        restorer = StreamRestorer(self.tag_to_real)
        local_prev = "\n---\n".join(local_samples)[-3500:]
        out_prev = "\n---\n".join(outbound_samples)[-3500:]
        return new_msgs, restorer, {
            "count": count,
            "kinds": dict(self.kinds),
            "mappings": list(self.mappings),
            "local_preview": local_prev,
            "outbound_preview": out_prev,
        }


def _shield_hook(body, pid, prov, mid):
    c = _cfg()
    if not c["enabled"] or pid in c["providers_skip"]:
        return None
    msgs = body.get("messages")
    if not isinstance(msgs, list) or not msgs:
        return None
    if c.get("block_images", True) and _has_images(msgs):
        return {
            "block": True,
            "error": "Privacy Shield blocked this cloud request because attached images cannot be redacted locally. Use a local Ollama model for sensitive images, or turn off 'Block images on cloud' in Privacy Shield.",
        }
    sess = ShieldSession(c)
    try:
        new_msgs, restorer, info = sess.redact_messages(msgs, strict=bool(c.get("fail_closed", True)))
    except ShieldBlockedError as e:
        return {"block": True, "error": str(e)}
    with LOCK:
        STATS["requests"] += 1
        STATS["redacted"] += info["count"]
    if info["count"] == 0:
        return None
    new_body = dict(body)
    new_body["messages"] = new_msgs
    eid = api.new_id(8)
    ev = {
        "id": eid,
        "at": time.time(),
        "provider": prov.get("label") or pid,
        "model": mid,
        "count": info["count"],
        "kinds": info["kinds"],
        "mappings": info["mappings"],
        "local_preview": info["local_preview"],
        "outbound_preview": info["outbound_preview"],
    }
    with LOCK:
        EVENTS.insert(0, ev)
        del EVENTS[MAX_EVENTS:]
    return {
        "body": new_body,
        "restorer": restorer,
        "meta": {"count": info["count"], "kinds": info["kinds"], "event_id": eid},
    }


_EMBED_RE = re.compile(r"embed|bge|minilm|nomic|mxbai|snowflake-arctic|\be5\b|gte", re.I)


_LOCAL_MODELS_CACHE = {"at": 0.0, "items": None}


def _local_models_info():
    now_t = time.time()
    if _LOCAL_MODELS_CACHE["items"] is not None and now_t - _LOCAL_MODELS_CACHE["at"] < 15.0:
        return _LOCAL_MODELS_CACHE["items"]
    try:
        conn = api.ollama_direct(2)
        conn.request("GET", "/api/tags")
        r = conn.getresponse()
        raw = r.read()
        conn.close()
        if r.status == 200:
            items = [
                m for m in (json.loads(raw).get("models") or [])
                if m.get("name") and not _EMBED_RE.search(m["name"])
            ]
            items.sort(key=lambda m: (m.get("size") or 0, m["name"]))
            out = [{"name": m["name"], "gb": round((m.get("size") or 0) / 1e9, 1)} for m in items]
            _LOCAL_MODELS_CACHE["at"] = now_t
            _LOCAL_MODELS_CACHE["items"] = out
            return out
    except Exception:
        pass
    return _LOCAL_MODELS_CACHE["items"] or []


def _local_models():
    return [m["name"] for m in _local_models_info()]


def _remote_providers():
    out = []
    try:
        provs = (api.cloud_cfg() or {}).get("providers") or {}
        for pid, prov in provs.items():
            if not isinstance(prov, dict):
                continue
            base = str(prov.get("base") or "").lower()
            if "127.0.0.1" in base or "localhost" in base or "[::1]" in base:
                continue
            out.append({"id": pid, "label": prov.get("label") or pid})
    except Exception:
        pass
    return out


def setup(a):
    global api
    api = a
    api.add_cloud_hook(_shield_hook)

    @api.route("GET", "/api/x/shield")
    def shield_get(h):
        with LOCK:
            ev_list = [
                {"id": e["id"], "at": e["at"], "provider": e["provider"], "model": e["model"],
                 "count": e["count"], "kinds": e["kinds"]}
                for e in EVENTS
            ]
            stats = dict(STATS)
        models_info = _local_models_info()
        h.send_json({
            "cfg": _cfg(),
            "events": ev_list,
            "stats": stats,
            "local_models": [m["name"] for m in models_info],
            "local_models_info": models_info,
            "providers": _remote_providers(),
            "sample": SAMPLE_TEXT,
        })

    @api.route("GET", r"/api/x/shield/events/(?P<eid>[\w-]+)")
    def shield_event(h, eid):
        with LOCK:
            ev = next((e for e in EVENTS if e["id"] == eid), None)
        if not ev:
            raise api.ApiError(404, "That Privacy Shield event is no longer in memory.")
        h.send_json(ev)

    @api.route("PUT", "/api/x/shield")
    def shield_put(h):
        b = h.read_json()
        cur = _cfg()
        for k in (
            "enabled", "mode", "local_model", "categories", "custom", "providers_skip",
            "fail_closed", "block_images", "protect_profile", "opaque_tags", "review_before_send",
        ):
            if k in b:
                cur[k] = b[k]
        api.kv_set("shield.cfg", _sanitize_cfg(cur))
        h.send_json({"cfg": _cfg()})

    @api.route("POST", "/api/x/shield/test")
    def shield_test(h):
        b = h.read_json()
        text = api.clean_str(b.get("text"), 50000)
        c = _cfg()
        if b.get("mode") in ("rules", "hybrid"):
            c["mode"] = b["mode"]
        if isinstance(b.get("local_model"), str):
            c["local_model"] = api.clean_str(b["local_model"], 200).strip()
        t0 = time.time()
        sess = ShieldSession(c)
        redacted = sess.redact_text(text, use_llm=(c["mode"] == "hybrid"), strict=False)
        restorer = StreamRestorer(sess.tag_to_real)
        restored = restorer.restore_all(redacted)
        h.send_json({
            "redacted": redacted,
            "restored": restored,
            "roundtrip_ok": restored == text,
            "mappings": sess.mappings,
            "kinds": sess.kinds,
            "count": sum(sess.kinds.values()),
            "llm_model": getattr(sess, "used_llm", ""),
            "ms": int((time.time() - t0) * 1000),
        })

    @api.route("POST", "/api/x/shield/clear")
    def shield_clear(h):
        h.read_json()
        with LOCK:
            EVENTS.clear()
            ENTITY_CACHE.clear()
        h.send_json({"ok": True})

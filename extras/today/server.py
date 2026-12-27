"""Today, the server half: your list for the day, a list for later, and a page of notes. Not a chat: no model here.

Kept per person in the app's database (key "today:<user id>"), as one small document with a revision number: two
devices that write at the same time do not overwrite each other (the second is told to load again). Tasks done more
than 30 days ago are let go. Delete extras/today to remove Today from the app.
"""
import re
import shutil
import subprocess
import threading
import time

api = None
LOCK = threading.Lock()
WAKE = threading.Event()  # a task with a time was added or changed: the clock looks again
MAX_TASKS, MAX_TEXT, MAX_NOTES, KEEP_DONE = 600, 300, 40000, 30 * 86400


def key(h):
    return "today:%s" % h.user["id"]


def load(h):
    d = api.kv_get(key(h)) or {}
    return {"rev": int(d.get("rev") or 0), "tasks": d.get("tasks") or [], "notes": d.get("notes") or ""}


def clean(tasks):
    out, seen, cut = [], set(), time.time() - KEEP_DONE
    for t in tasks if isinstance(tasks, list) else []:
        if not isinstance(t, dict):
            continue
        text = re.sub(r"\s+", " ", api.clean_str(t.get("t"), MAX_TEXT)).strip()
        tid = api.clean_str(t.get("id"), 24) or api.new_id(6)
        if not text or tid in seen:
            continue
        done = t.get("done")
        done = float(done) if isinstance(done, (int, float)) and not isinstance(done, bool) and done > 0 else None
        if done and done < cut:
            continue
        seen.add(tid)
        at = t.get("at")
        item = {"id": tid, "t": text, "done": done, "star": bool(t.get("star")),
                "list": "later" if t.get("list") == "later" else "today",
                "added": float(t["added"]) if isinstance(t.get("added"), (int, float)) and not isinstance(t.get("added"), bool) else time.time()}
        if isinstance(at, (int, float)) and not isinstance(at, bool) and at > 0:  # a reminder: at that moment, a notice
            item["at"], item["rung"] = float(at), bool(t.get("rung"))
        out.append(item)
    return out[:MAX_TASKS]


def notify(title, text):
    """Show a desktop notification on Linux/macOS when supported."""
    if hasattr(api, "notify"):
        api.notify(title, text[:300])
        return
    if shutil.which("notify-send"):
        try:
            subprocess.run(["notify-send", "-a", "L1øıd", "-u", "critical", "-i", "alarm-symbolic", "--", title, text[:300]],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
        except (OSError, subprocess.SubprocessError):
            pass


def clock():
    """Reminders: it sleeps until the next one is due (or a task changes), rings it, and sleeps again. Nothing runs in
    between: no polling, the thread just waits."""
    while True:
        WAKE.clear()
        nxt = None
        try:
            uids = [r[0] for r in api.db().execute("SELECT id FROM users").fetchall()]
        except Exception:  # noqa: BLE001 - the database closing as the app quits
            uids = []
        now = time.time()
        for uid in uids:
            k = "today:%s" % uid
            with LOCK:
                d = api.kv_get(k) or {}
                rang = False
                for t in d.get("tasks") or []:
                    if t.get("at") and not t.get("rung") and not t.get("done"):
                        if t["at"] <= now + 1:
                            if now - t["at"] < 6 * 3600:  # not a reminder from long ago, found at start-up
                                notify("Reminder", t["t"])
                            t["rung"] = rang = True
                        else:
                            nxt = t["at"] if nxt is None else min(nxt, t["at"])
                if rang:
                    api.kv_set(k, d)
        WAKE.wait(max(1.0, min(6 * 3600, (nxt - time.time()) if nxt else 6 * 3600)))


def setup(a):
    global api
    api = a
    threading.Thread(target=clock, daemon=True, name="reminders").start()

    def _search_today(uid, low):
        d = api.kv_get(f"today:{uid}") or {}
        out = []
        for t in (d.get("tasks") or []):
            txt = t.get("t") or ""
            if low in txt.lower():
                out.append({"kind": "Today", "title": txt[:90], "snippet": "Task" if not t.get("done") else "Done task", "hash": "#/x/today", "icon": "check"})
                if len(out) >= 5:
                    return out
        notes = d.get("notes") or ""
        pos = notes.lower().find(low)
        if pos >= 0:
            out.append({"kind": "Today", "title": "Today · Notes", "snippet": notes[max(0, pos - 20):pos + 100].replace("\n", " "), "hash": "#/x/today", "icon": "check"})
        return out

    api.add_search_provider(_search_today)

    @api.route("GET", "/api/x/today")
    def today_get(h):
        h.send_json(load(h))

    @api.route("POST", "/api/x/today")
    def today_put(h):
        b = h.read_json(2 * 1024 * 1024)
        with LOCK:
            d = load(h)
            if int(b.get("rev") or 0) != d["rev"]:
                raise api.ApiError(409, "Changed on another device: loading it again.")
            if "tasks" in b:
                rung_map = {t["id"]: t.get("at") for t in d.get("tasks") or [] if t.get("rung")}
                cleaned = clean(b["tasks"])
                for t in cleaned:
                    if t["id"] in rung_map and t.get("at") == rung_map[t["id"]]:
                        t["rung"] = True
                d["tasks"] = cleaned
            if "notes" in b:
                d["notes"] = api.clean_str(b["notes"], MAX_NOTES)
            d["rev"] += 1
            api.kv_set(key(h), d)
        WAKE.set()
        h.send_json(d)

    @api.route("POST", "/api/x/today/add")
    def today_add(h):
        """One task from anywhere in the app (/todo, and /remind with "at": the moment of the reminder)."""
        b = h.read_json()
        text = re.sub(r"\s+", " ", api.clean_str(b.get("t") or b.get("text"), MAX_TEXT)).strip()
        if not text:
            raise api.ApiError(400, "Write the task after /todo.")
        star = text.startswith("!") or text.endswith("!")
        text = text.strip("! ").strip() or text
        with LOCK:
            d = load(h)
            if len(d["tasks"]) >= MAX_TASKS:
                raise api.ApiError(400, "Task list is full (%d tasks). Clear some completed tasks first." % MAX_TASKS)
            d["tasks"] = clean(d["tasks"] + [{"id": api.new_id(6), "t": text, "star": star, "list": "today", "added": time.time(), "at": b.get("at")}])
            d["rev"] += 1
            api.kv_set(key(h), d)
        WAKE.set()
        h.send_json({"ok": True, "open": sum(1 for t in d["tasks"] if t["list"] == "today" and not t["done"]), "tasks": d["tasks"]})

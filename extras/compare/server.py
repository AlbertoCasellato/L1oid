"""Compare, the server half: the same questions to several Ollama models, one model at a time.

Every model the computer holds is let go first; then each model is loaded, answers every question, and is let go
before the next one is loaded. So only one is ever in memory, and the times are fair (each pays its own loading).
Your verdicts (good or wrong, per model and per skill) and the blind votes (a rating per model) are kept in
data/compare/scores.json.

Delete extras/compare to remove Compare from the app (the scores stay until you delete data/compare too).
"""
import json
import os
import threading
import time

api = None
LOCK = threading.Lock()


def loaded():
    try:
        status, data = api.ollama_json("GET", "/api/ps", timeout=8)
        return [m.get("name") or m.get("model") for m in (data.get("models") or [])] if status == 200 else []
    except OSError:
        return []


def unload(names):
    for m in names:
        try:
            api.ollama_json("POST", "/api/generate", {"model": m, "keep_alive": 0}, timeout=60)
        except OSError:
            pass


def ask(model, prompt, system, opts, think, emit, cancel):
    """One answer, streamed: its words go to the page as they come; the numbers Ollama gives at the end come back."""
    body = {"model": model, "stream": True, "keep_alive": "2m", "options": opts,
            "messages": ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]}
    if api.model_thinks(model):
        body["think"] = bool(think)
    body = api.with_threads(body, alone=False)
    try:
        conn = api.ollama_conn(timeout=1800)
        conn.request("POST", "/api/chat", body=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        r = conn.getresponse()
    except OSError:
        raise RuntimeError(api.unreachable_msg())
    try:
        if r.status != 200:
            try:
                msg = json.loads(r.read() or b"{}").get("error")
            except ValueError:
                msg = None
            raise RuntimeError(msg or "Ollama answered %s." % r.status)
        while not cancel.is_set():
            line = r.readline()
            if not line:
                break
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get("error"):
                raise RuntimeError(d["error"])
            m = d.get("message") or {}
            if m.get("thinking"):
                emit({"type": "think", "t": m["thinking"]})
            if m.get("content"):
                emit({"type": "tok", "t": m["content"]})
            if d.get("done"):
                ms = lambda k: int((d.get(k) or 0) / 1e6)  # noqa: E731
                tokens, gen = d.get("eval_count") or 0, d.get("eval_duration") or 0
                return {"load_ms": ms("load_duration"), "total_ms": ms("total_duration"), "tokens": tokens,
                        "tps": round(tokens / (gen / 1e9), 1) if gen else 0, "prompt_tokens": d.get("prompt_eval_count") or 0,
                        "cut": d.get("done_reason") == "length"}
        return None
    finally:
        conn.close()


def scores_path():
    return os.path.join(api.DATA_DIR, "compare", "scores.json")


def read_scores():
    try:
        with open(scores_path(), encoding="utf-8") as f:
            d = json.load(f)
            return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def write_scores(d):
    os.makedirs(os.path.dirname(scores_path()), exist_ok=True)
    tmp = scores_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    os.replace(tmp, scores_path())


def resolve_entry(h, entry, base_opts, default_think):
    """Turn a model key ('gemma4:e2b' or 'persona:<id>') into (actual_model, system_prompt, opts, think)."""
    if entry.startswith("persona:"):
        pid = entry.split(":", 1)[1]
        row = api.db().execute("SELECT id FROM personas WHERE id=? AND user_id=?", (pid, h.user["id"])).fetchone()
        if not row:
            raise RuntimeError("That custom model no longer exists.")
        spec = api.persona_prompt(pid, h.user["name"])
        if not spec:
            raise RuntimeError("That custom model no longer exists.")
        opts = dict(base_opts)
        for k in ("temperature", "top_p", "top_k", "repeat_penalty", "min_p", "num_ctx"):
            v = (spec.get("params") or {}).get(k)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                opts[k] = v
        opts["num_ctx"] = max(4096, int(opts.get("num_ctx") or 4096))
        opts["num_predict"] = base_opts["num_predict"]
        th = spec.get("think")
        think = True if th == "on" else False if th == "off" else default_think
        return spec["model"], (spec.get("system") or "").strip(), opts, think
    return entry, "", dict(base_opts), default_think


def setup(a):
    global api
    api = a

    @api.route("POST", "/api/x/compare/run")
    def compare_run(h):
        b = h.read_json(1024 * 1024)
        models = list(dict.fromkeys(api.clean_str(m, 200).strip() for m in (b.get("models") or [])[:8] if isinstance(m, str) and m.strip()))
        prompts = [{"text": api.clean_str(p.get("text"), 20000).strip(), "system": api.clean_str(p.get("system"), 8000).strip()}
                   for p in (b.get("prompts") or [])[:20] if isinstance(p, dict) and str(p.get("text") or "").strip()]
        if not models or not prompts:
            raise api.ApiError(400, "Choose at least one model, and ask something.")
        opts = {"temperature": api.clamp(b.get("temperature", 0.3), 0, 2, 0.3), "num_predict": int(api.clamp(b.get("length", 700), 32, 8000, 700)),
                "num_ctx": 4096}
        think = bool(b.get("think"))
        cancel = threading.Event()
        h.start_stream()

        def emit(ev):
            try:
                h.emit(ev)
            except OSError:  # the page was closed or Stop was pressed
                cancel.set()

        others = loaded()
        if others:
            emit({"type": "free", "models": others})
            unload(others)
        for i, m in enumerate(models):
            if cancel.is_set():
                break
            emit({"type": "model", "model": m, "i": i})
            try:
                actual_model, persona_sys, run_opts, run_think = resolve_entry(h, m, opts, think)
            except RuntimeError as e:
                for j, _ in enumerate(prompts):
                    emit({"type": "error", "model": m, "q": j, "error": str(e), "ms": 0})
                continue
            for j, p in enumerate(prompts):
                if cancel.is_set():
                    break
                emit({"type": "start", "model": m, "q": j})
                t = time.time()
                combined_sys = "\n\n".join(x for x in (persona_sys, p["system"]) if x)
                try:
                    st = ask(actual_model, p["text"], combined_sys, run_opts, run_think, lambda ev: emit(dict(ev, model=m, q=j)), cancel)
                    if st is not None:
                        emit({"type": "done", "model": m, "q": j, "stats": st})
                        if st["tps"]:
                            with LOCK:  # how fast it writes on this computer, kept with the scores
                                d = read_scores()
                                sp = d.setdefault("_speed", {}).setdefault(m, [0, 0])
                                sp[0], sp[1] = round(sp[0] + st["tps"], 1), sp[1] + 1
                                write_scores(d)
                except RuntimeError as e:
                    emit({"type": "error", "model": m, "q": j, "error": str(e), "ms": int((time.time() - t) * 1000)})
                    if "not found" in str(e).lower():
                        for k in range(j + 1, len(prompts)):
                            emit({"type": "error", "model": m, "q": k, "error": str(e), "ms": 0})
                        break
            if not api.is_cloud(actual_model):
                unload([actual_model])  # one at a time: it goes before the next one comes
            emit({"type": "unloaded", "model": m})
        if not cancel.is_set():
            try:
                h.emit({"type": "end"})
                h.end_stream()
            except OSError:
                h.close_connection = True
        else:
            h.close_connection = True

    @api.route("GET", "/api/x/compare/scores")
    def compare_scores(h):
        h.send_json({"scores": read_scores()})

    @api.route("POST", "/api/x/compare/arena")
    def compare_arena(h):
        """A blind vote: {models: [the ones that answered], winner: one of them, or null for a tie}. Each pair plays a
        game of chess-like rating (Elo, K 32): beating a strong model is worth more than beating a weak one."""
        b = h.read_json()
        models = list(dict.fromkeys(api.clean_str(m, 200).strip() for m in (b.get("models") or [])[:8] if isinstance(m, str) and m.strip()))
        winner = api.clean_str(b.get("winner"), 200).strip() if b.get("winner") else None
        if len(models) < 2 or (winner and winner not in models):
            raise api.ApiError(400, "A blind vote needs two models or more, and the winner among them.")
        with LOCK:
            d = read_scores()
            ar = d.setdefault("_arena", {})
            for m in models:
                ar.setdefault(m, {"elo": 1000.0, "w": 0, "l": 0, "t": 0})
            before = {m: ar[m]["elo"] for m in models}
            k_eff = 32.0 / max(1, len(models) - 1)
            for i, a in enumerate(models):
                for bm in models[i + 1:]:
                    if winner is None:
                        sa = 0.5
                    elif winner in (a, bm):
                        sa = 1.0 if winner == a else 0.0
                    else:
                        continue  # two losers: no game between them
                    ea = 1 / (1 + 10 ** ((before[bm] - before[a]) / 400))
                    ar[a]["elo"] += k_eff * (sa - ea)
                    ar[bm]["elo"] -= k_eff * (sa - ea)
            for m in models:
                ar[m]["elo"] = round(ar[m]["elo"], 1)
                if winner is None:
                    ar[m]["t"] += 1
                elif m == winner:
                    ar[m]["w"] += 1
                else:
                    ar[m]["l"] += 1
            write_scores(d)
        h.send_json({"arena": d["_arena"], "change": {m: round(d["_arena"][m]["elo"] - before[m], 1) for m in models}})

    @api.route("POST", "/api/x/compare/scores")
    def compare_score(h):
        """A verdict changed: {model, skill, was: good|bad|"", now: good|bad|"", tps}. Or {reset: "arena"|"verdicts"|true}."""
        b = h.read_json()
        with LOCK:
            if b.get("reset"):  # "arena": the blind ranking; "verdicts": Good and Wrong; anything else: all of it
                d = read_scores()
                if b["reset"] == "arena":
                    d.pop("_arena", None)
                elif b["reset"] == "verdicts":
                    d = {k: v for k, v in d.items() if k in ("_arena", "_speed")}
                else:
                    d = {}
                write_scores(d)
                return h.send_json({"scores": d})
            d = read_scores()
            m, skill = api.clean_str(b.get("model"), 200).strip(), api.clean_str(b.get("skill"), 40).strip() or "Other"
            if not m or m in ("_arena", "_speed"):
                raise api.ApiError(400, "Which model?")
            row = d.setdefault(m, {}).setdefault(skill, {"good": 0, "bad": 0})
            if b.get("was") in ("good", "bad"):
                row[b["was"]] = max(0, row[b["was"]] - 1)
            if b.get("now") in ("good", "bad"):
                row[b["now"]] += 1
            if not row["good"] and not row["bad"]:
                del d[m][skill]
            if not d[m]:
                del d[m]
            write_scores(d)
        h.send_json({"scores": d})

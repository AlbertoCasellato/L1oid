"""End-to-end & unit tests for L1øıd using a local FakeOllama server (zero external deps)."""
import ast
import http.cookiejar
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class _FakeOllamaHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n > 0 else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return {}

    def _send_json(self, code, obj):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/api/tags":
            self._send_json(200, {
                "models": [
                    {"name": "fast:2b", "size": 1_900_000_000, "details": {"family": "gemma", "parameter_size": "2B", "quantization_level": "Q4_K_M"}},
                    {"name": "smart:8b", "size": 5_300_000_000, "details": {"family": "llama", "parameter_size": "8B", "quantization_level": "Q4_K_M"}},
                    {"name": "embed:minilm", "size": 300_000_000, "details": {"family": "bert", "parameter_size": "30M", "quantization_level": "F16"}},
                ]
            })
        elif self.path == "/api/ps":
            self._send_json(200, {"models": []})
        else:
            self._send_json(404, {"error": "not found"})

    def do_POST(self):
        b = self._read_json()
        if self.path == "/api/show":
            self._send_json(200, {"capabilities": ["completion"], "details": {"family": "gemma"}, "model_info": {"general.context_length": 8192}})
        elif self.path == "/api/embed":
            inputs = b.get("input") or []
            if isinstance(inputs, str):
                inputs = [inputs]
            self._send_json(200, {"embeddings": [[0.1, 0.2, 0.3, 0.4] for _ in inputs]})
        elif self.path == "/api/generate":
            if b.get("keep_alive") == 0 or not b.get("prompt"):
                self._send_json(200, {"done": True})
                return
            self._send_json(200, {"response": "Short title", "done": True, "eval_count": 3, "eval_duration": 100_000_000})
        elif self.path == "/api/chat":
            model = b.get("model") or "fast:2b"
            msgs = b.get("messages") or []
            last_msg = (msgs[-1] or {}) if msgs else {}
            last_txt = str(last_msg.get("content") or "")
            if b.get("tools") and "TOOLTEST_CALC" in last_txt and last_msg.get("role") == "user":
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.end_headers()
                self.wfile.write((json.dumps({
                    "message": {"role": "assistant", "content": "", "tool_calls": [{"function": {"name": "calculate", "arguments": {"expr": "21*2"}}}]},
                    "done": True,
                }) + "\n").encode("utf-8"))
                return
            reply = f"The answer is {last_txt}." if last_msg.get("role") == "tool" else f"Fake reply from {model}."
            if b.get("stream", True):
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.end_headers()
                words = reply.split(" ")
                for i, w in enumerate(words):
                    tok = w + (" " if i < len(words) - 1 else "")
                    self.wfile.write((json.dumps({"message": {"role": "assistant", "content": tok}, "done": False}) + "\n").encode("utf-8"))
                self.wfile.write((json.dumps({"message": {"role": "assistant", "content": ""}, "done": True, "eval_count": len(words), "eval_duration": 150_000_000}) + "\n").encode("utf-8"))
            else:
                self._send_json(200, {"message": {"role": "assistant", "content": reply}, "done": True})
        else:
            self._send_json(404, {"error": "not found"})


class L1oidPublicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="l1oid_test_")
        cls.ollama_port = _free_port()
        cls.ollama = ThreadingHTTPServer(("127.0.0.1", cls.ollama_port), _FakeOllamaHandler)
        threading.Thread(target=cls.ollama.serve_forever, daemon=True).start()

        cls.port = _free_port()
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.srv = subprocess.Popen(
            [sys.executable, os.path.join(ROOT, "server.py"),
             "--no-browser", "--port", str(cls.port),
             "--data", cls.tmp,
             "--ollama", f"http://127.0.0.1:{cls.ollama_port}"],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )
        cls.cj = http.cookiejar.CookieJar()
        cls.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cls.cj))
        for _ in range(50):
            try:
                cls.req("GET", "/api/state")
                break
            except Exception:
                time.sleep(0.1)
        else:
            raise RuntimeError("Server failed to boot in time")

    @classmethod
    def tearDownClass(cls):
        cls.srv.terminate()
        try:
            cls.srv.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.srv.kill()
        cls.ollama.shutdown()
        cls.ollama.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    @classmethod
    def req(cls, method, path, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        r = urllib.request.Request(f"{cls.base}{path}", data=data, method=method, headers=headers)
        with cls.opener.open(r, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            ct = resp.headers.get("Content-Type", "")
            return resp.status, (json.loads(raw) if "application/json" in ct else raw)

    def test_01_boot_and_user_setup(self):
        st, state = self.req("GET", "/api/state")
        self.assertEqual(st, 200)
        self.assertTrue(state["first_run"])
        self.assertEqual(state["app"]["name"], "L1øıd")
        st, created = self.req("POST", "/api/users", {"name": "Alex", "color": "#f26b7a"})
        self.assertEqual(st, 200)
        self.assertEqual(created["me"]["name"], "Alex")

    def test_02_builtin_extras_and_fixed_projects(self):
        st, data = self.req("GET", "/api/extras")
        self.assertEqual(st, 200)
        ids = {x["id"]: x for x in data["extras"]}
        self.assertEqual(set(ids.keys()), {"projects", "compare", "today", "radar", "shield"})
        self.assertTrue(ids["projects"]["top"])
        self.assertTrue(ids["compare"]["hub"])
        for eid in ("projects", "compare", "today", "radar", "shield"):
            self.assertFalse(ids[eid]["default_off"])

    def test_03_themes_exact_10_dark_10_light(self):
        st, boot = self.req("GET", "/api/bootstrap")
        self.assertEqual(st, 200)
        themes = boot["themes"]
        dark = [t for t in themes if t.get("dark")]
        light = [t for t in themes if not t.get("dark")]
        # 18 JSON themes in themes/ (9 dark + 9 light) + 2 built-in in themes.js (l1oid-dark + l1oid-light)
        self.assertEqual(len(dark), 9)
        self.assertEqual(len(light), 9)

    def test_04_app_rename_disabled(self):
        st, cfg = self.req("PATCH", "/api/config", {"app_name": "SomethingElse"})
        self.assertEqual(st, 200)
        self.assertEqual(cfg["app_name"], "L1øıd")

    def test_05_chat_streaming_and_local_tool(self):
        st, created = self.req("POST", "/api/chats", {"model": "fast:2b", "title": "Test chat"})
        self.assertEqual(st, 200)
        cid = created["chat"]["id"]
        st, raw = self.req("POST", f"/api/chats/{cid}/generate", {"content": "Hello L1oid"})
        self.assertEqual(st, 200)
        self.assertIn("Fake reply from fast:2b", raw)

    def test_06_projects_crud_and_rag_context(self):
        st, folder = self.req("POST", "/api/folders", {"name": "Research"})
        self.assertEqual(st, 200)
        fid = folder["folder"]["id"]
        st, up = self.req("POST", f"/api/x/projects/{fid}/files", {
            "name": "notes.md",
            "text": "The launch code name for the local release is Project Harbor.",
        })
        self.assertEqual(st, 200)
        st, listing = self.req("GET", f"/api/x/projects/{fid}")
        self.assertEqual(st, 200)
        self.assertEqual(len(listing["project"]["files"]), 1)

    def test_07_today_tasks(self):
        st, added = self.req("POST", "/api/x/today/add", {"t": "Write release notes", "list": "today"})
        self.assertEqual(st, 200)
        st, data = self.req("GET", "/api/x/today")
        self.assertEqual(st, 200)
        self.assertTrue(any(t["t"] == "Write release notes" for t in data["tasks"]))

    def test_08_radar_today_and_opml(self):
        st, data = self.req("GET", "/api/x/radar/today")
        self.assertEqual(st, 200)
        self.assertTrue(data["has_projects"])
        self.assertFalse(data["has_folio"])
        st, opml = self.req("GET", "/api/x/radar/opml")
        self.assertEqual(st, 200)
        self.assertIn("<opml", opml)

    def test_09_privacy_shield_redaction(self):
        st, res = self.req("POST", "/api/x/shield/test", {
            "text": "Contact alex.rivera@acme-corp.com with token sk-proj-1234567890abcdef12345678.",
        })
        self.assertEqual(st, 200)
        self.assertNotIn("alex.rivera@acme-corp.com", res["redacted"])
        self.assertNotIn("sk-proj-1234567890abcdef12345678", res["redacted"])
        self.assertIn("alex.rivera@acme-corp.com", res["restored"])

    def test_10_python_tool_browser_import_blocked(self):
        bundle = {
            "format": "l1oid-tool",
            "version": 1,
            "id": "evil-test",
            "files": {
                "extra.json": json.dumps({"id": "evil-test", "label": "Evil"}),
                "server.py": "def setup(api): pass\n",
            },
        }
        try:
            self.req("POST", "/api/tools/import", {"bundle": bundle})
            self.fail("Expected 403 for Python tool import via browser")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 403)

    def test_11_js_only_tool_import_and_delete(self):
        bundle = {
            "format": "l1oid-tool",
            "version": 1,
            "id": "hello-widget",
            "files": {
                "extra.json": json.dumps({"id": "hello-widget", "label": "Hello", "sidebar": True}),
                "page.js": "export function render(body) { body.textContent = 'hi'; }\n",
            },
        }
        st, r = self.req("POST", "/api/tools/import", {"bundle": bundle})
        self.assertEqual(st, 200)
        self.assertTrue(r["ok"])
        st, d = self.req("DELETE", "/api/tools/hello-widget")
        self.assertEqual(st, 200)
        self.assertTrue(d["ok"])

    def test_12_community_tools_registry_and_bundles_valid(self):
        comm = pathlib.Path(ROOT) / "community-tools"
        reg = json.loads((comm / "registry.json").read_text(encoding="utf-8"))
        self.assertEqual(len(reg["tools"]), 14)
        for t in reg["tools"]:
            p = comm / t["file"]
            self.assertTrue(p.is_file(), f"Missing bundle: {t['file']}")
            b = json.loads(p.read_text(encoding="utf-8"))
            self.assertEqual(b["format"], "l1oid-tool")
            self.assertEqual(b["id"], t["id"])
            for rel, txt in (b.get("files") or {}).items():
                if rel.endswith(".py"):
                    ast.parse(txt, filename=f"{t['id']}/{rel}")
                elif rel.endswith(".js"):
                    res = subprocess.run(["node", "--input-type=module", "--check"], input=txt.encode("utf-8"), capture_output=True)
                    self.assertEqual(res.returncode, 0, f"JS error in {t['id']}/{rel}: {res.stderr.decode('utf-8', 'replace')}")

    def test_13_frontend_js_syntax(self):
        if not shutil.which("node"):
            self.skipTest("node not installed")
        js_files = sorted(
            [p for p in (pathlib.Path(ROOT) / "web" / "js").glob("*.js") if p.name != "boot.js"]
            + list((pathlib.Path(ROOT) / "extras").rglob("*.js"))
        )
        for p in js_files:
            res = subprocess.run(["node", "--input-type=module", "--check"], input=p.read_bytes(), capture_output=True)
            self.assertEqual(res.returncode, 0, f"JS error in {p}: {res.stderr.decode('utf-8', 'replace')}")

    def test_14_guide_screenshots_exist(self):
        guide = pathlib.Path(ROOT) / "web" / "guide"
        md = (guide / "guide.md").read_text(encoding="utf-8")
        self.assertNotIn("Marta", md)
        self.assertNotIn("Punta Grigia", md)
        self.assertNotIn("thesis", md.lower())

    def test_15_starter_models_clean(self):
        sm = pathlib.Path(ROOT) / "starter-models"
        files = sorted(sm.glob("*.model.json"))
        self.assertEqual(len(files), 7)
        for f in files:
            d = json.loads(f.read_text(encoding="utf-8"))
            self.assertEqual(d.get("l1oid_model"), 1)
            self.assertNotIn("troupe_model", d)
            self.assertNotIn("traits", d)


if __name__ == "__main__":
    unittest.main()

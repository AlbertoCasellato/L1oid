# Building a Community Tool (`.l1oid-tool`) for L1øıd

A L1øıd tool is a self-contained folder packaged as a single JSON file ending in `.l1oid-tool` (no zip archives, no build step).

## Bundle Format

```json
{
  "format": "l1oid-tool",
  "version": 1,
  "app_version": "2026.12.27",
  "id": "my-tool",
  "meta": {
    "id": "my-tool",
    "label": "My Tool",
    "icon": "spark",
    "order": 20,
    "sidebar": true,
    "wide": false,
    "blurb": "Short description shown in Settings and the Tool Hub."
  },
  "files": {
    "extra.json": "{...}",
    "page.js": "export function render(body, c) { ... }",
    "page.css": "/* optional styles */"
  }
}
```

## Rules & API
- `id`: lowercase letters, numbers, and hyphens (`^[a-z][a-z0-9-]{0,30}$`).
- Pure JS/CSS tools can be installed directly from **Settings → Workspace → Tools & extensions**.
- Tools that include a `server.py` (`def setup(api):`) must be installed locally via terminal:
  - Linux / macOS: `python3 cli.py install my-tool.l1oid-tool`
  - Windows: `python cli.py install my-tool.l1oid-tool`
  - Or by copying the `.l1oid-tool` file into `data/tools/` and restarting L1øıd.
- Keep everything lightweight, cross-platform (Linux, macOS, Windows), and dependency-free whenever possible.
- Every `POST`/`PUT`/`PATCH` handler in `server.py` should call `h.read_json()` or `h.read_body()` for HTTP/1.1 keep-alive safety.
- Maximum bundle size: 2 MB, maximum 40 files.

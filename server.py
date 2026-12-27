#!/usr/bin/env python3
"""
L1øıd — a calm, private, zero-dependency local web UI for Ollama.

Python standard library only: no pip install, no build step.
    python3 server.py            -> http://localhost:4747 (this computer only)
    python3 server.py --lan      -> also reachable from phones/PCs on your network
    python3 server.py --help     -> all options

Everything (accounts, chats, assistants, files) lives in ./data next to this file.
Extra themes are small JSON files in ./themes, extra fonts live in ./fonts.
"""
import sys

if sys.version_info < (3, 8):
    sys.exit("L1øıd needs Python 3.8 or newer.")

from l1oid import APP_ID, DEFAULT_NAME, VERSION, load_package, main  # noqa: E402

load_package()

__all__ = ["APP_ID", "DEFAULT_NAME", "VERSION", "main"]

if __name__ == "__main__":
    main()

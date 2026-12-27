#!/usr/bin/env sh
# Starts L1øıd and opens it in your browser.
#   ./start.sh          only this computer
#   ./start.sh --lan    also reachable from phones/PCs on your network (password accounts only)
#   ./start.sh --help   every option
cd "$(dirname "$0")" || exit 1
if command -v python3 >/dev/null 2>&1; then
  exec python3 server.py "$@"
elif command -v python >/dev/null 2>&1; then
  exec python server.py "$@"
else
  echo "L1øıd needs Python 3.8 or newer (https://www.python.org/downloads/)." >&2
  exit 1
fi

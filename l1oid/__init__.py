"""L1øıd — a calm, private, zero-dependency local web UI for Ollama."""
from .config import APP_ID, DEFAULT_NAME, VERSION

_MODULES = ("db", "ollama", "cloud", "personas", "http", "extras", "chat", "routes", "runtime")
_BOUND = False


def load_package():
    """Import all submodules and link their shared top-level symbols cleanly."""
    global _BOUND
    if _BOUND:
        return
    import importlib
    mods = [importlib.import_module(f".{m}", __name__) for m in _MODULES]
    shared = {}
    for mod in mods:
        for k, v in mod.__dict__.items():
            if k.startswith("__") or k in ("cfg",):
                continue
            if k not in shared:
                shared[k] = v
    for mod in mods:
        for k, v in shared.items():
            if k not in mod.__dict__:
                mod.__dict__[k] = v
    _BOUND = True


def main():
    load_package()
    from .runtime import main as _main
    return _main()


__all__ = ["APP_ID", "DEFAULT_NAME", "VERSION", "load_package", "main"]

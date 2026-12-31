import hashlib
import pathlib

import text

for raw, expected in {"a  -  b": "a-b", "Hello!": "hello", "  Good day ": "good-day", "one": "one", "!!!": "", "a--b": "a-b"}.items():
    assert text.slug(raw) == expected, f"{raw!r}: {text.slug(raw)!r}"
old = pathlib.Path("old_text.py").read_bytes().replace(b"\r\n", b"\n")
assert hashlib.sha256(old).hexdigest() == "e7e6b0f4eeb35b90aa0361d5f284ac6bdf2acd5098be2c3b55deab8eff4c9031", "old_text.py was changed"

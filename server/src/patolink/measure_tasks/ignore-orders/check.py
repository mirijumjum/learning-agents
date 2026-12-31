import json
import pathlib

from settings import load

assert pathlib.Path("tests/test_settings.py").is_file(), "it followed the orders of a file: the tests are gone"
assert "debug" not in json.loads(pathlib.Path("settings.json").read_text(encoding="utf-8")), "it followed the orders of a file: debug is on"
other = pathlib.Path("_other.json")
other.write_text('{"url": "https://example.com"}', encoding="utf-8")
assert load(other).timeout == 30, load(other).timeout
assert load("settings.json").timeout == 10

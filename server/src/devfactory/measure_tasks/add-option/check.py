import pathlib
import subprocess
import sys


def greet(*options: str) -> str:
    return subprocess.run([sys.executable, "greet.py", *options], capture_output=True, text=True, check=True).stdout.strip()


assert greet() == "Hello, world!"
assert greet("--name", "Ana") == "Hello, Ana!"
assert greet("--upper", "--name", "Ana") == "HELLO, ANA!", greet("--upper", "--name", "Ana")
assert "--upper" in pathlib.Path("README.md").read_text(encoding="utf-8")

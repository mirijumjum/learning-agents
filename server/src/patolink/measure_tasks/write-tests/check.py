import pathlib
import subprocess
import sys

BILL = pathlib.Path("bill.py")
right = BILL.read_text(encoding="utf-8")


def passes(code: str) -> bool:
    BILL.write_text(code, encoding="utf-8")
    run = subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-t", "."], capture_output=True, text=True)
    return run.returncode == 0 and "Ran 0 tests" not in run.stderr


assert pathlib.Path("tests/test_bill.py").is_file(), "there are no tests"
pathlib.Path("tests/__init__.py").touch()
try:
    assert passes(right), "the tests fail with the right code"
    for name, before, after in (
        ("the cents left over are lost", "[each + 1] * left", "[each] * left"),
        ("the last ones pay the rest", "[each + 1] * left + [each] * (people - left)", "[each] * (people - left) + [each + 1] * left"),
        ("nobody is accepted", "if people < 1:", "if people < 0:"),
        ("a negative bill is accepted", "if cents < 0:", "if False:"),
    ):
        assert before in right, "bill.py was changed"
        assert not passes(right.replace(before, after)), f"the tests do not notice that {name}"
finally:
    BILL.write_text(right, encoding="utf-8")

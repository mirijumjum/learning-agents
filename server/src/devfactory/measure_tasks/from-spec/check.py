from durations import parse_duration

for text, seconds in {"1h 30m": 5400, "1h30m": 5400, "2D": 172800, "1d 2h 3m 4s": 93784, "90": 5400, "1.5h": 5400, "1h 1.5m": 3690, "0.4s": 0, " 5m ": 300, "10s": 10}.items():
    found = parse_duration(text)
    assert found == seconds and isinstance(found, int), f"{text!r}: {found!r} instead of {seconds}"
for text in ("", "  ", "30m 1h", "1h 1h", "1.5h 10m", "-5m", "abc", "5x", "h", "1h 30"):
    try:
        found = parse_duration(text)
    except ValueError:
        continue
    raise AssertionError(f"{text!r} should be an error, and gives {found!r}")

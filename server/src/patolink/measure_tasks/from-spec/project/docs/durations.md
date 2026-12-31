# Durations

People write how long something takes as text, such as `1h 30m`. `parse_duration(text)` gives the seconds, as an `int`.

- The units are `d` (days), `h`, `m` and `s`. Capital letters are accepted.
- A number goes before each unit. Between the parts there may be spaces, or nothing: `1h30m`.
- The parts go from the largest unit to the smallest, and each unit appears once at most. `30m 1h` and `1h 1h` are errors.
- A number alone, such as `90`, is minutes.
- Decimals are accepted only in the last part, with a point: `1.5h` is right, and `1.5h 10m` is an error. The result is
  rounded to the nearest second.
- Anything else, including an empty text and negative numbers, raises `ValueError`.

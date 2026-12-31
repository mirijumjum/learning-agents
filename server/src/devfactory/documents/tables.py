"""The tables of a document. Those that come from the data of the request are worked out here: the model says
"the sum of Amount by Region" and never adds anything itself.
"""

from __future__ import annotations

from collections.abc import Callable

from devfactory.documents.data import Cell, Table, clean_text, is_number, kind_of, total, typed, unique_names
from devfactory.documents.fields import find_column, names_of, as_object, text_of
from devfactory.files import FileProtocolError

MEASURES = ("sum", "average", "count", "min", "max")
PERIODS = ("month", "quarter", "year")
_OPERATORS: dict[str, Callable] = {
    "=": lambda a, b: a == b, "!=": lambda a, b: a != b, ">": lambda a, b: a > b, ">=": lambda a, b: a >= b,
    "<": lambda a, b: a < b, "<=": lambda a, b: a <= b, "contains": lambda a, b: str(b).lower() in str(a).lower(),
}  # fmt: skip


def read_table(raw: dict, tables: list[Table]) -> tuple[Table, set[int]]:
    """The table and the columns whose total means something."""
    if raw.get("source") is None:
        table = _written(raw)
        addable = set(range(len(table.columns)))
    else:
        wanted = str(raw["source"]).strip().lower()
        source = next((t for t in tables if t.name.lower() == wanted), None)
        if source is None:
            there = ", ".join(repr(t.name) for t in tables) or "none: write its 'columns' and 'rows'"
            raise FileProtocolError(f"there is no data called {raw['source']!r}. There is: {there}.")
        table = Table(source.name, source.columns, _filtered(raw, source))
        if not table.rows:
            raise FileProtocolError("no row of the data meets the conditions of 'where'.")
        if raw.get("group_by") or raw.get("values"):
            table, addable = _grouped(raw, table)
        else:
            addable = set(range(len(table.columns)))
            if names := names_of(raw, "columns"):
                chosen = list(dict.fromkeys(find_column(table.columns, name) for name in names))
                # Sorted before choosing: it may be by a column that is not shown.
                table = _sorted(raw, table)
                raw = {**raw, "sort": None}
                table = Table(table.name, [table.columns[i] for i in chosen], [[row[i] for i in chosen] for row in table.rows])
                addable = set(range(len(chosen)))
        table = _sorted(raw, table)
    limit = raw.get("limit")
    if limit is not None:
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise FileProtocolError("'limit' must be a number of rows.")
        table.rows = table.rows[:limit]
    if not table.rows:
        raise FileProtocolError("its table has no rows.")
    return table, addable


def _written(raw: dict) -> Table:
    columns, rows = raw.get("columns"), raw.get("rows")
    if not isinstance(columns, list) or not columns or not all(isinstance(c, (str, int, float)) for c in columns):
        raise FileProtocolError("a table needs 'source', or its 'columns' and 'rows'.")
    if not isinstance(rows, list) or not all(isinstance(row, list) for row in rows):
        raise FileProtocolError("'rows' must be a list of lists.")
    for number, row in enumerate(rows, 1):
        if len(row) != len(columns):
            raise FileProtocolError(f"row {number} of the table has {len(row)} values and there are {len(columns)} columns.")
        if not all(cell is None or isinstance(cell, (str, int, float, bool)) for cell in row):
            raise FileProtocolError(f"row {number} of the table has something that is not text or a number.")
    clean = [[(clean_text(cell).strip() or None) if isinstance(cell, str) else cell for cell in row] for row in rows]
    typed_columns = [typed([row[i] for row in clean]) for i in range(len(columns))]
    return Table("", unique_names([clean_text(str(c)) for c in columns]), [list(row) for row in zip(*typed_columns, strict=True)])


def _filtered(raw: dict, source: Table) -> list[list[Cell]]:
    conditions = raw.get("where") or []
    conditions = conditions if isinstance(conditions, list) else [conditions]
    rows = source.rows
    for item in conditions:
        condition = as_object(item, "condition of 'where'")
        index, sign, value = find_column(source.columns, condition.get("column")), condition.get("is", "="), condition.get("value")
        if sign not in _OPERATORS:
            raise FileProtocolError(f"'is' must be one of: {' '.join(_OPERATORS)}")
        if value is not None and not isinstance(value, (str, int, float, bool)):
            raise FileProtocolError("the 'value' of a condition must be a text or a number.")
        if value is None:
            if sign not in ("=", "!="):
                raise FileProtocolError("a condition with no 'value' can only be = or !=.")
            rows = [row for row in rows if (row[index] is None) == (sign == "=")]
            continue
        kind = kind_of(source.column(index))
        if sign == "contains":
            convert = str
        elif kind == "number":
            convert = _same
            if not is_number(value):
                value = typed([value])[0]
            if not is_number(value):
                raise FileProtocolError(f"{condition.get('column')!r} has numbers: compare it with a number.")
        else:  # dates are compared as 2026-01-31, which has the same order
            convert, value = _comparable, str(value).strip().lower()
        compare = _OPERATORS[sign]
        rows = [row for row in rows if row[index] is not None and compare(convert(row[index]), value)]
    return rows


def _same(value: Cell) -> Cell:
    return value


def _comparable(value: Cell) -> str:
    return str(value).strip().lower()


def _period(value: Cell, period: str) -> Cell:
    if value is None:
        return None
    if period == "year":
        return str(value.year)
    return f"{value.year}-{value.month:02}" if period == "month" else f"{value.year}-Q{(value.month + 2) // 3}"


def _grouped(raw: dict, table: Table) -> tuple[Table, set[int]]:
    keys = [find_column(table.columns, name) for name in names_of(raw, "group_by")]
    period = raw.get("period")
    if period is not None and period not in PERIODS:
        raise FileProtocolError(f"'period' must be one of: {', '.join(PERIODS)}.")
    dates = {key for key in keys if kind_of(table.column(key)) == "date"}
    if period and not dates:
        raise FileProtocolError("'period' needs a column of dates in 'group_by'.")
    values = raw.get("values") or [{"how": "count"}]
    if not isinstance(values, list):
        raise FileProtocolError("'values' must be a list.")
    names, measures, addable = [table.columns[key] for key in keys], [], set()
    for item in values:
        value = as_object(item, "one of 'values'")
        how = value.get("how", "sum")
        if how not in MEASURES:
            raise FileProtocolError(f"'how' must be one of: {', '.join(MEASURES)}.")
        index = None if how == "count" and value.get("column") is None else find_column(table.columns, value.get("column"))
        if how in ("sum", "average") and kind_of(table.column(index)) != "number":
            raise FileProtocolError(f"{table.columns[index]!r} is not a column of numbers: it has no {how}.")
        if how in ("sum", "count"):
            addable.add(len(names))
        names.append(text_of(value, "name") or (table.columns[index] if index is not None else "") or how)
        measures.append((index, how))

    groups: dict[tuple, list[list[Cell]]] = {}
    for row in table.rows:
        key = tuple(_period(row[k], period) if period and k in dates else row[k] for k in keys)
        groups.setdefault(key, []).append(row)
    ordered = sorted(groups.items(), key=lambda group: [_order(cell) for cell in group[0]])
    rows = [[*key, *(_measure(group, *measure) for measure in measures)] for key, group in ordered]
    return Table(table.name, unique_names(names), rows), addable


def _measure(rows: list[list[Cell]], index: int | None, how: str) -> Cell:
    if index is None:
        return len(rows)
    found = [row[index] for row in rows if row[index] is not None]
    if how == "count":
        return len(found)
    if not found:
        return None
    if how == "average":
        return round(total(found) / len(found), 6)
    return total(found) if how == "sum" else (min if how == "min" else max)(found, key=_order)


def _order(cell: Cell) -> tuple:
    """Sorts anything: numbers, then texts and dates."""
    if cell is None:
        return (2, 0, "")
    return (0, cell, "") if is_number(cell) else (1, 0, str(cell).lower())


def _sorted(raw: dict, table: Table) -> Table:
    if raw.get("sort") is None:
        return table
    index = find_column(table.columns, raw["sort"])
    empty = [row for row in table.rows if row[index] is None]  # always at the end
    there = sorted((row for row in table.rows if row[index] is not None), key=lambda row: _order(row[index]), reverse=raw.get("descending") is True)
    return Table(table.name, table.columns, there + empty)


def read_totals(raw: dict, table: Table, addable: set[int]) -> dict[int, int | float]:
    totals = {}
    for name in names_of(raw, "total"):
        index = find_column(table.columns, name)
        if index not in addable or kind_of(table.column(index)) != "number":
            raise FileProtocolError(f"the total of {name!r} means nothing: only sums, counts and columns of numbers have one.")
        totals[index] = total(table.column(index))
    return totals

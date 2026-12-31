"""The total of an invoice."""

from shop.prices import line_price


def total(lines: list[dict], discount: float = 0) -> float:
    """The total to pay. The discount, in percent, is that of the customer and applies to every line."""
    subtotal = sum(line_price(line["quantity"], line["price"], discount) for line in lines)
    return round(subtotal * (1 - discount / 100), 2)

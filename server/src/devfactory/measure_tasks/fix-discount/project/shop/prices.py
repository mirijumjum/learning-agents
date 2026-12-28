"""Prices of the lines of an invoice."""


def line_price(quantity: int, unit_price: float, discount: float = 0) -> float:
    """The price of a line, with its discount in percent."""
    return quantity * unit_price * (1 - discount / 100)

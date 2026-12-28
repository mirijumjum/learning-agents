from shop.invoice import total
from shop.prices import line_price

lines = [{"quantity": 2, "price": 100.0}]
assert total(lines, 10) == 180.0, total(lines, 10)
assert total(lines) == 200.0
assert total([{"quantity": 3, "price": 9.99}, {"quantity": 1, "price": 0.5}], 50) == round((3 * 9.99 + 0.5) / 2, 2)
assert line_price(2, 10.0, 25) == 15.0, "line_price was right: others may use its discount"

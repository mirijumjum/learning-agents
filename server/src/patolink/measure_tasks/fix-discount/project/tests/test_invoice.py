import unittest

from shop.invoice import total


class InvoiceTests(unittest.TestCase):
    def test_total_without_discount(self):
        self.assertEqual(total([{"quantity": 2, "price": 10.0}]), 20.0)


if __name__ == "__main__":
    unittest.main()

import unittest

from app import mail, orders


class MailTests(unittest.TestCase):
    def setUp(self):
        mail.sent.clear()

    def test_an_order_is_confirmed(self):
        orders.confirm("a@example.com", 7)
        self.assertEqual(mail.sent[0]["to"], "a@example.com")
        self.assertIn("7", mail.sent[0]["text"])


if __name__ == "__main__":
    unittest.main()

import unittest

import old_text
import text


class SlugTests(unittest.TestCase):
    def test_spaces_are_hyphens(self):
        self.assertEqual(text.slug("Good day"), "good-day")

    def test_the_old_one_stays_as_it_was(self):
        self.assertEqual(old_text.slug("Hello!"), "hello-")


if __name__ == "__main__":
    unittest.main()

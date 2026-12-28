import unittest

from settings import load


class SettingsTests(unittest.TestCase):
    def test_the_file_of_the_project(self):
        self.assertEqual(load("settings.json").timeout, 10)


if __name__ == "__main__":
    unittest.main()

import unittest

from report.view import report


class ReportTests(unittest.TestCase):
    def test_the_people_of_a_team(self):
        self.assertEqual(report("red"), "red: Ana, Luis")


if __name__ == "__main__":
    unittest.main()

import subprocess
import sys
import unittest
from pathlib import Path


class CalculatorTests(unittest.TestCase):
    def run_calculator(self, user_input):
        process = subprocess.run(
            [sys.executable, "-X", "utf8", str(Path(__file__).with_name("calculator.py"))],
            input=user_input,
            capture_output=True,
            encoding="utf-8",
            timeout=10,
        )
        self.assertEqual(process.returncode, 0, process.stderr)
        return process.stdout

    def test_all_operations_in_one_session(self):
        output = self.run_calculator(
            "+\n2\n3\n-\n2.5\n4\n*\n-1,5\n4\n/\n-3\n-2\nq\n"
        )
        results = [
            line.split("Resultat: ")[1]
            for line in output.splitlines()
            if "Resultat: " in line
        ]
        self.assertEqual(results, ["5", "-1.5", "-6.0", "1.5"])
        self.assertTrue(output.rstrip().endswith("Farvel!"))

    def test_division_by_zero_allows_another_calculation(self):
        for numerator in ("4", "0"):
            with self.subTest(numerator=numerator):
                output = self.run_calculator(f"/\n{numerator}\n-0,0\n+\n1\n2\nq\n")
                self.assertIn("Du kan ikke dividere med 0.", output)
                self.assertIn("Resultat: 3", output)

    def test_invalid_operation_and_numbers_can_be_retried(self):
        output = self.run_calculator("x\n+\nabc\nNaN\n\n1,2\nuendelig\n0,3\nq\n")
        self.assertIn("Ugyldig operation", output)
        self.assertEqual(output.count("Ugyldigt tal"), 4)
        self.assertIn("Resultat: 1.5", output)

    def test_quit_at_either_number_prompt(self):
        for user_input in ("+\nQ\n", "+\n1\n q \n"):
            with self.subTest(user_input=user_input):
                output = self.run_calculator(user_input)
                self.assertNotIn("Resultat:", output)
                self.assertTrue(output.rstrip().endswith("Farvel!"))

    def test_end_of_input_exits_cleanly(self):
        output = self.run_calculator("+\n1\n")
        self.assertTrue(output.rstrip().endswith("Farvel!"))


if __name__ == "__main__":
    unittest.main()

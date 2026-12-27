import importlib.util
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("check-resource-baseline.py")
SPEC = importlib.util.spec_from_file_location("check_resource_baseline", SCRIPT)
CHECKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECKER)


class ResourceBaselineCoverageTests(unittest.TestCase):
    def test_missing_baseline_row_fails(self):
        with self.assertRaisesRegex(SystemExit, "neither a resource baseline"):
            CHECKER.validate_function_coverage(
                {"create_escrow", "release"},
                {"create_escrow"},
                set(),
            )

    def test_allowlisted_function_passes(self):
        CHECKER.validate_function_coverage(
            {"create_escrow", "new_function"},
            {"create_escrow"},
            {"new_function"},
        )

    def test_stale_allowlist_entry_fails(self):
        with self.assertRaisesRegex(SystemExit, "already have resource baselines"):
            CHECKER.validate_function_coverage(
                {"create_escrow", "release"},
                {"create_escrow", "release"},
                {"release"},
            )

    def test_profile_variant_covers_its_public_function(self):
        CHECKER.validate_function_coverage(
            {"release"},
            {"release_split_8"},
            set(),
        )

    def test_stale_baseline_row_fails(self):
        with self.assertRaisesRegex(SystemExit, "no longer public contract functions"):
            CHECKER.validate_function_coverage(
                {"create_escrow"},
                {"create_escrow", "deleted_function"},
                set(),
            )


if __name__ == "__main__":
    unittest.main()

"""Offline controls for the local composed outcome gate, not canonical validation."""

import importlib.util
from pathlib import Path
from types import SimpleNamespace as Record
import unittest

spec = importlib.util.spec_from_file_location(
    "verify_release", Path(__file__).resolve().parents[1] / "scripts/lib/verify_release.py"
)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def result(case_id, outcome="passed", exit_code=0, cleanup="passed"):
    return Record(case_id=case_id, outcome=Record(value=outcome), exit_code=exit_code, cleanup_status=cleanup)


class ComposedOutcomes(unittest.TestCase):
    def setUp(self):
        self.suite = Record(cases=[Record(id="required", mandatory=True, quarantined=False),
                                   Record(id="optional", mandatory=False, quarantined=False)])
        self.assembly = Record(kind="composed", owner="getticketstub.com", selected_cases=None,
                               integration_revision="revision", fixture_digest="fixture",
                               configuration_digest="config", runtime="runtime", components=(), providers=())

    def run_record(self, results):
        return Record(scope="composed", working_tree_dirty=False, execution_kind="owner-execution",
                      selected_case_ids=["required", "optional"], integration_revision="revision",
                      source_digest="source", manifest_digest="manifest", fixture_digest="fixture",
                      configuration_digest="config", runtime="runtime", components=(), providers=(), results=results)

    def check(self, runs):
        bridge.composed_outcomes(self.assembly, Record(runs=runs, quarantines=[]), self.suite, "manifest", "source")

    def rejected(self, runs, code):
        with self.assertRaises(bridge.Rejected) as raised:
            self.check(runs)
        self.assertEqual(raised.exception.code, code)

    def test_valid_two_runs_and_optional_failure(self):
        self.check([self.run_record([result("required"), result("optional", "failed")]),
                    self.run_record([result("required")])])

    def test_empty_history(self):
        self.rejected([], "release_retained_runs_required")

    def test_duplicate_required_results_in_both_orders(self):
        for rows in ([result("required", "failed"), result("required")],
                     [result("required"), result("required", "failed")]):
            with self.subTest(rows=rows):
                self.rejected([self.run_record(rows)], "release_duplicate_result_case_id")

    def test_duplicate_optional_results_are_rejected(self):
        self.rejected([self.run_record([result("required"), result("optional"), result("optional")])],
                      "release_duplicate_result_case_id")

    def test_missing_mandatory_result(self):
        self.rejected([self.run_record([result("optional")])], "release_required_case_not_passed")

    def test_earlier_cleanup_failure_blocks_later_pass(self):
        self.rejected([self.run_record([result("required", cleanup="failed")]),
                       self.run_record([result("required")])], "release_required_cleanup_or_exit_failed")


if __name__ == "__main__":
    unittest.main()

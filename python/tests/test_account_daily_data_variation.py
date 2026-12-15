"""Every annotation in the account digest is rendered from the input data, never fixed text."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import test_daily_caller_presentation as fixture
from test_daily_caller_presentation import EXPECTED, ROW, snapshot, with_facts

GIFT = {"symbol": "ABC", "quantity": 0.0466, "asset_type": "stock", "origin": "account_opening_gift"}
HELD = {"symbol": "TQQQ", "quantity": 300, "asset_type": "stock"}


class AccountDailyDataVariationTests(unittest.TestCase):
    setUp = fixture.DailyCallerPresentationTests.setUp
    report = fixture.DailyCallerPresentationTests.report

    @staticmethod
    def header(text):
        return next(line for line in text.splitlines() if line.startswith("🏦"))

    def render(self, *, holdings=(HELD,), as_of=None, locale="zh", plan_status=None):
        updates = {"holdings": list(holdings)}
        if as_of:
            updates["as_of"] = as_of
        expected = [{**EXPECTED[0], **({"plan_status": plan_status} if plan_status else {})}]
        row = with_facts(ROW, snapshots=[snapshot(**updates)])
        return self.report([row], ["present"], locale=locale, expected=expected)[0]

    def test_position_note_follows_the_position_record(self):
        text = self.render(holdings=(GIFT,))
        self.assertIn("📦 Holdings: ABC 0.0466 shares (account-opening gift)", text)
        self.assertNotIn("conflict", text)
        self.assertIn("(account-opening gift)", self.render(holdings=(GIFT,), locale="en"))
        # The same record without the attribute carries no note.
        self.assertNotIn("account-opening gift", self.render(holdings=({**GIFT, "origin": "other"},)))
        # Closing the position removes the note together with the line.
        closed = self.render(holdings=())
        self.assertNotIn("account-opening gift", closed)
        self.assertIn("📦 Holdings: No holdings", closed)
        # With another position left, only the gift line loses its note.
        both = self.render(holdings=(HELD, GIFT))
        self.assertEqual(both.count("account-opening gift"), 1)
        self.assertNotIn("account-opening gift", self.render(holdings=(HELD,)))

    def test_snapshot_age_is_computed_against_the_window(self):
        stale = self.render(as_of="2026-10-14T05:10:00+08:00")
        self.assertIn("Snapshot 2026-10-14 05:10 UTC+8 (48 hours before the cutoff, earlier than the reporting window)", stale)
        self.assertIn("(48 hours before the cutoff, earlier than the reporting window)",
                      self.render(as_of="2026-10-14T05:10:00+08:00", locale="en"))
        older = self.render(as_of="2026-10-13T05:10:00+08:00")
        self.assertIn("72 hours before the cutoff", older)
        inside = self.render(as_of="2026-10-15T07:00:00+08:00")
        self.assertIn("Snapshot 2026-10-15 07:00 UTC+8", inside)
        for text in (inside, self.render(as_of="2026-10-15T07:00:00+08:00", locale="en")):
            self.assertNotIn("earlier than the reporting window", text)
            self.assertNotIn("earlier than the reporting window", text)
            self.assertNotIn("before the cutoff", text)

    def test_plan_label_follows_the_plan_status_record(self):
        self.assertIn(" (stopped)", self.header(self.render(plan_status="stopped")))
        self.assertIn(" (enabled)", self.header(self.render(plan_status="enabled")))
        self.assertIn("(stopped)", self.header(self.render(plan_status="stopped", locale="en")))
        for text in (self.render(), self.render(plan_status="unrecognised")):
            self.assertNotIn("stopped", text)
            self.assertNotIn("enabled", text)


if __name__ == "__main__":
    unittest.main()

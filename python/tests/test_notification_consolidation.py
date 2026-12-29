"""Offline default-off selector and daily sender safety regressions."""
import io
import json
import os
import re
import subprocess
import tempfile
import textwrap
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import daily_digest_aggregator as aggregator
from notification_mode import consolidation_enabled, routine_mode
from unified_daily_digest import render
from test_unified_daily_digest import payload, row
from test_daily_digest_ux import config
from notification_snapshot.unified_contract import NotificationEvent, select_notification_route

ON = {"QRS_UNIFIED_NOTIFICATION_ENABLED": "true"}


def candidate(run="run-a", kind="routine_cycle", **updates):
    fact = NotificationEvent(kind, datetime.fromisoformat("2026-10-16T05:50:00+08:00"),
                             platform_id="schwab", opaque_account_uid="synthetic-account", target_id="synthetic-target",
                             strategy_profile="synthetic_core", source_run_id=run,
                             order_count=0, fill_count=0)
    value = {name: getattr(fact, name) for name in
             ("platform_id", "opaque_account_uid", "target_id", "strategy_profile", "source_run_id")}
    value.update(actually_ran=True, business_day="2026-10-15", order_count=0, fill_count=0, cycle_count=1,
                 notification_event=fact.to_candidate())
    value.update(updates)
    return value


def build(rows, expected=None, **kwargs):
    kwargs.setdefault("locale", "zh")  # zh assertions; English is the unconfigured default
    with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, ON, clear=True):
        path = Path(directory) / "candidates.json"
        path.write_text(json.dumps({"runs": rows}))
        with patch.object(aggregator, "load_platform_config", return_value=config([candidate()] if expected is None else expected)):
            result = aggregator.build_digest_payload(business_day="2026-10-15",
                                                     candidates_path=path, **kwargs)
            receipt = aggregator.build_receipt(result[0], result[2], message_chars=len(result[1]))
            return *result, receipt


class ConsolidationSelectorTests(unittest.TestCase):
    def test_only_valid_true_maps_to_the_existing_mode(self):
        for value in (None, "", "false", "invalid", "1", "yes"):
            env = {} if value is None else {"QRS_UNIFIED_NOTIFICATION_ENABLED": value}
            self.assertFalse(consolidation_enabled(env))
            self.assertEqual(routine_mode(env), "immediate")
            self.assertEqual(routine_mode({**env, "QSL_ROUTINE_NOTIFICATION_MODE": "daily_digest"}), "daily_digest")
        self.assertEqual(routine_mode({**ON, "QSL_ROUTINE_NOTIFICATION_MODE": "immediate"}), "daily_digest")


    def test_completed_sgt_window_is_used_even_for_late_manual_calls(self):
        with patch.dict(os.environ, ON, clear=True):
            for stamp, day in (("2026-10-16T21:59:00+00:00", "2026-10-15"),
                               ("2026-10-16T22:00:00+00:00", "2026-10-16"),
                               ("2026-10-17T12:00:00+00:00", "2026-10-16")):
                self.assertEqual(aggregator.resolve_business_day(now=datetime.fromisoformat(stamp)), day)
            self.assertEqual(aggregator.resolve_business_day(explicit="2026-10-10"), "2026-10-10")


class ConsolidationLanguageTests(unittest.TestCase):
    def test_utf16_budget_rejects_unfitting_required_account_context_in_both_locales(self):
        from dataclasses import replace
        item = row(order_count=1, status="alert", block_reason=dict(reason_code="strategy_risk_rejected", order_submitted_this_run=False))
        with patch.dict(os.environ, ON, clear=True):
            for locale in ("zh", "en"):
                # Required failures must retain each account association; an
                # impossible budget must fail rather than merge their reasons.
                with self.assertRaisesRegex(ValueError, "notification_required_fields_exceed_budget"):
                    render(replace(payload(*(row(order_count=1, account_hint=f"synthetic-{index}", status="alert", block_reason=item.block_reason) for index in range(100))), locale=locale), max_units=1024)

    def test_zero_runs_and_verified_zero_trade_runs_keep_scoped_idle_summary(self):
        with patch.dict(os.environ, ON, clear=True):
            self.assertNotIn("😴 已核验目标无交易", render(payload()))
            self.assertIn("😴 已核验目标无交易", render(payload(row())))

    def test_localized_schwab_reason_is_run_scoped_and_does_not_infer_fills(self):
        from dataclasses import replace
        reason = dict(reason_code="consecutive_loss_limit_exceeded", observed_value=4, limit=3,
                      order_submitted_this_run=False)
        item = row(block_reason=reason, fill_count=None, fill_count_status="unknown", status="alert")
        with patch.dict(os.environ, ON, clear=True):
            zh = render(payload(item))
            en = render(replace(payload(item), locale="en"))
            self.assertIn("连续亏损 4 次，超过上限 3 次", zh)
            self.assertIn("本轮 0 单", zh)
            self.assertIn("成交：全窗口统计未知", zh)
            self.assertNotIn("No orders", zh)
            self.assertIn("Consecutive losses 4 exceed limit 3", en)
            self.assertIn("0 orders this run", en)
            self.assertNotRegex(en, r"[\u4e00-\u9fff]")


class ConsolidationCandidateTests(unittest.TestCase):
    def test_non_execution_coverage_keeps_unknown_trade_counts_in_receipt(self):
        for reason in ("not_due", "market_closed"):
            for with_live in (False, True):
                with self.subTest(reason=reason, with_live=with_live):
                    skipped = candidate(actually_ran=False, reason_code=reason,
                        order_count=None, fill_count=None, cycle_count=0,
                        field_status={"order_count": "unknown", "fill_count": "unknown", "cycle_count": "known"})
                    skipped.pop("notification_event")
                    if reason == "not_due":
                        skipped.pop("source_run_id")
                        skipped["scheduled_idle"] = True
                    _, _, _, receipt = build([skipped] + ([candidate()] if with_live else []))
                    self.assertEqual(receipt["run_count"], int(with_live))
                    self.assertIsNone(receipt["total_fills"])
                    self.assertEqual(receipt["total_fills_status"], "unknown")
                    summary = receipt["notification_summary"]
                    self.assertTrue(summary["counts_unknown"])
                    self.assertFalse(summary["counts_scope_unknown"])
                    self.assertEqual(summary["source_inventory"]["schwab"]["covered_targets"], 1)

    def test_identity_in_event_is_bound_before_expected_target_coverage(self):
        a = candidate(order_count=2, fill_count=None)
        for name in ("opaque_account_uid", "target_id", "source_run_id", "business_day"):
            a.pop(name)
        p, text, _, receipt = build([a])
        self.assertEqual(len(p.runs), 1)
        self.assertIn("订单：2", text)
        self.assertEqual(receipt["notification_summary"]["source_inventory"]["schwab"]["covered_targets"], 1)

    def test_raw_event_counts_cannot_replace_archive_run_counters(self):
        a = candidate()["notification_event"]
        a["actually_ran"] = True
        _, text, _, receipt = build([a])
        self.assertIn("全窗口统计未知", text)
        self.assertIsNone(receipt["total_fills"])

    def test_off_intake_keeps_legacy_rows_byte_equivalent(self):
        from merge_digest_candidates import _rows
        legacy = candidate(cycle_count=2)
        legacy.pop("source_run_id")
        envelope = dict(runs=[legacy], notification_source_runs={"run-a": legacy})
        for flag in (None, "false", "invalid"):
            env = {} if flag is None else {"QRS_UNIFIED_NOTIFICATION_ENABLED": flag}
            with patch.dict(os.environ, env, clear=True):
                self.assertEqual(_rows(envelope), [legacy])

    def test_archive_resolves_raw_event_counts_in_both_input_orders(self):
        archive = candidate()
        raw = dict(archive["notification_event"], actually_ran=True)
        for rows in ([raw, archive], [archive, raw]):
            with self.subTest(raw_first=rows[0] is raw):
                p, text, _, receipt = build(rows)
                self.assertEqual(len(p.runs), 1)
                self.assertEqual(receipt["total_fills"], 0)
                self.assertFalse(receipt["notification_summary"]["counts_unknown"])
                self.assertIn("😴 已核验目标无交易", text)
                self.assertNotIn("全窗口统计未知", text)

    def test_raw_event_cannot_clear_real_archive_conflict(self):
        archive = candidate()
        raw = dict(archive["notification_event"], actually_ran=True)
        conflict = candidate(order_count=1)
        for rows in ([raw, archive, conflict, archive], [conflict, archive, raw, archive]):
            _, _, _, receipt = build(rows)
            self.assertTrue(receipt["notification_summary"]["counts_unknown"])
            self.assertEqual(receipt["notification_summary"]["count_conflicts"], 1)
            self.assertIsNone(receipt["total_fills"])

    def test_window_aggregate_and_other_runs_events_are_rejected(self):
        from merge_digest_candidates import _rows
        missing_count = candidate()
        missing_count.pop("order_count")
        for value in (candidate(source_run_id=""), candidate(cycle_count=2), missing_count,
                      candidate(actually_ran=False),
                      candidate(order_count=True), candidate(fill_count=-1),
                      dict(candidate(), notification_events=[candidate("run-b")["notification_event"]])):
            # Do not let a singular event rescue an invalid aggregate identity.
            if value.get("source_run_id") == "":
                value.pop("notification_event")
            with self.assertRaisesRegex(ValueError, "notification_candidate"):
                build([value])
        with patch.dict(os.environ, ON, clear=True):
            with self.assertRaisesRegex(ValueError, "per_run_required"):
                _rows(dict(runs=[candidate()], source_runs={"run-a": {}}))

    def test_invalid_event_types_and_naive_time_are_rejected(self):
        for field, value in (("event_kind", 1), ("opaque_account_uid", 123),
                             ("occurred_at", "2026-10-16T05:50:00")):
            a = candidate()
            a["notification_event"][field] = value
            with self.assertRaisesRegex(ValueError, "notification_event_invalid"):
                build([a])

    def test_archive_facts_old_new_producers_and_heartbeat_count_one_run(self):
        a = candidate(order_count=2, fill_count=1)
        heartbeat = candidate(kind="healthy_heartbeat", order_count=2, fill_count=1)
        old = {name: value for name, value in a.items() if name != "notification_event"}
        p, text, collected, receipt = build([a, a, old, heartbeat, candidate("run-b", order_count=3, fill_count=2)])
        self.assertEqual(len(p.runs), 2)
        self.assertIn("订单：5", text)
        self.assertIn("成交：3", text)
        self.assertEqual(receipt["total_fills"], 3)
        self.assertEqual(collected.notification_summary["source_inventory"]["schwab"]["runs"], 2)
        self.assertEqual(len(collected.notification_summary["source_inventory"]), 5)
        self.assertIn("未纳入本期汇总，运行状态未知", text)

    def test_conflicting_revision_stays_unknown_and_earlier_alert_survives(self):
        a = candidate(status="alert", order_count=1, fill_count=None)
        b = candidate(order_count=2, fill_count=0)
        p, text, collected, receipt = build([a, b, b])
        self.assertEqual(len(p.runs), 1)
        self.assertEqual(p.runs[0].status, "alert")
        self.assertIsNone(p.runs[0].order_count)
        self.assertIn("全窗口统计未知", text)
        self.assertIsNone(receipt["total_fills"])
        self.assertGreater(collected.notification_summary["count_conflicts"], 0)

    def test_unknown_identity_is_never_zero_or_merged_across_accounts(self):
        a = candidate(opaque_account_uid="")
        a["notification_event"]["opaque_account_uid"] = None
        for name in ("dedupe_key", "coverage_status", "order_count", "fill_count"):
            a["notification_event"].pop(name)
        p, text, _, receipt = build([a, a])
        self.assertEqual(len(p.runs), 2)
        self.assertIn("全窗口统计未知", text)
        self.assertIsNone(receipt["total_fills"])
        self.assertEqual(receipt["notification_summary"]["source_inventory"]["schwab"]["covered_targets"], 0)
        self.assertIsNone(receipt["run_count"])

    def test_zero_runs_distinguishes_unknown_coverage_from_verified_idle(self):
        p, text, _, receipt = build([])
        self.assertIn("全窗口统计未知", text)
        self.assertNotIn("无交易", text)
        self.assertEqual(len(p.runs), 0)
        self.assertEqual(receipt["evidence_status"], "evidence_unknown")
        self.assertIsNone(receipt["total_fills"])
        idle = candidate(actually_ran=False)
        idle.pop("notification_event")
        _, text, _, receipt = build([idle])
        self.assertIn("已核验范围本窗口未运行", text)
        self.assertNotIn("无交易", text)
        self.assertEqual(receipt["evidence_status"], "verified_idle")

    def test_missing_expected_binding_is_visible_without_filling_unknown_counts(self):
        other = dict(candidate(), target_id="synthetic-other")
        _, text, _, receipt = build([candidate()], expected=[candidate(), other])
        self.assertIn("覆盖 1/2", text)
        self.assertIn("全窗口统计未知", text)
        self.assertIsNone(receipt["total_fills"])
        for expected in ([], [dict(candidate(), opaque_account_uid="")]):
            with self.assertRaisesRegex(ValueError, "digest_expected_targets"):
                build([candidate()], expected=expected)

    def test_event_timestamp_and_window_boundary_are_enforced(self):
        a = candidate()
        a["notification_event"]["occurred_at"] = "2026-10-16T06:00:00+08:00"
        for name in ("business_day", "report_date", "window_id"):
            a["notification_event"].pop(name)
        with self.assertRaisesRegex(ValueError, "window_mismatch"):
            build([a])
        a["business_day"] = "2026-10-16"
        p, text, _, receipt = build([a])
        self.assertEqual(len(p.runs), 0)
        self.assertIn("全窗口统计未知", text)
        self.assertNotIn("无交易", text)
        self.assertEqual(len(receipt["stale_candidates"]), 1)

    def test_orders_are_routine_and_digest_counts_only_archive_facts(self):
        a = candidate(kind="order_submitted", order_count=2, fill_count=None)
        a["notification_event"]["order_execution_digest"] = "a" * 64
        a["notification_event"].pop("dedupe_key")
        a["notification_event"].pop("coverage_status")
        self.assertEqual(select_notification_route(event_kind="order_submitted", env=ON,
                                                   flag_key="QRS_UNIFIED_NOTIFICATION_ENABLED"), "digest_candidate")
        _, text, _, receipt = build([a, a])
        self.assertIn("订单：2", text)
        self.assertIn("成交：全窗口统计未知", text)
        self.assertEqual(receipt["notification_summary"]["immediate_events"], 0)
        self.assertIsNone(receipt["total_fills"])
        self.assertEqual(select_notification_route(event_kind="blocked_run", env=ON,
                                                   flag_key="QRS_UNIFIED_NOTIFICATION_ENABLED"), "immediate")

    def test_successful_fill_is_daily_but_unknown_outcome_remains_urgent(self):
        fill = candidate(kind="fill", order_count=1, fill_count=1)
        fill["notification_event"].update(order_execution_digest="b" * 64)
        for name in ("dedupe_key", "coverage_status"):
            fill["notification_event"].pop(name)
        _, text, _, receipt = build([fill, fill])
        self.assertEqual(receipt["notification_summary"]["immediate_events"], 0)
        self.assertEqual(receipt["total_fills"], 1)
        self.assertNotIn("紧急事项", text)
        _, text, _, receipt = build([fill, candidate("run-b", kind="order_status_unknown")])
        self.assertEqual(receipt["notification_summary"]["immediate_events"], 1)
        self.assertIn("紧急事项 1 项（日报留档）", text)

    def test_acknowledged_order_text_keeps_fill_uncertainty_and_independent_issues(self):
        a = candidate(order_count=1, fill_count=None, execution_status="order_submitted")
        _, zh, _, _ = build([a])
        self.assertIn("订单已提交，成交待确认", zh)
        self.assertIn("成交：全窗口统计未知", zh)
        self.assertNotIn("已成交", zh)
        _, english, _, _ = build([a], locale="en")
        self.assertIn("Orders submitted; fill confirmation pending", english)
        self.assertNotRegex(english, r"[\u4e00-\u9fff]")
        _, issue, _, _ = build([dict(a, evidence_persistence_status="persistence_failed")])
        self.assertIn("需核对", issue)
        self.assertIn("订单已提交，成交待确认", issue)
        self.assertIn("证据留存失败", issue)

    def test_verified_idle_text_does_not_apply_to_unknown_counts(self):
        _, known, _, _ = build([candidate(execution_status="no_action")])
        self.assertIn("😴 已核验目标无交易", known)
        _, unknown, _, _ = build([candidate(execution_status="no_action", fill_count=None)])
        self.assertNotIn("无交易", unknown)

    def test_observations_from_candidate_archive_and_heartbeat_count_once(self):
        counts = {"watch": 2, "opportunity_watch": 1, "taco_rebound": 0}
        a = candidate(order_count=1, routine_observation_counts=counts)
        archived = {key: value for key, value in a.items() if key != "notification_event"}
        heartbeat = candidate(kind="healthy_heartbeat", order_count=1, routine_observation_counts=counts)
        p, text, _, receipt = build([a, archived, heartbeat, a])
        self.assertEqual(len(p.runs), 1)
        self.assertEqual(p.runs[0].routine_observation_counts, counts)
        self.assertEqual(receipt["notification_summary"]["source_inventory"]["schwab"]["runs"], 1)
        self.assertEqual(receipt["notification_summary"]["immediate_events"], 0)
        self.assertEqual(receipt["total_fills"], 0)
        self.assertEqual(text.count("策略观察 2"), 1)
        self.assertIn("机会观察 1", text)
        self.assertNotIn("反弹观察", text)
        _, english, _, _ = build([a, heartbeat], locale="en")
        self.assertIn("Strategy watch 2; Opportunity watch 1", english)
        self.assertNotRegex(english, r"[\u4e00-\u9fff]")

    def test_observation_disagreement_is_sticky_unknown_without_changing_trade_counts(self):
        known = candidate(order_count=1, routine_observation_counts={"watch": 2})
        for other in ({"watch": 3}, {}, {"watch": None}):
            with self.subTest(other=other):
                p, text, _, receipt = build([known, candidate(order_count=1, routine_observation_counts=other), known])
                self.assertIsNone(p.runs[0].routine_observation_counts["watch"])
                self.assertIn("策略观察 统计待核对", text)
                self.assertEqual(receipt["total_fills"], 0)
                self.assertEqual(len(p.runs), 1)
        p, _, _, _ = build([candidate(), known, candidate()])
        self.assertEqual(p.runs[0].routine_observation_counts, {"watch": 2})

    def test_observation_contract_rejects_private_and_invalid_values(self):
        for invalid in ([], "watch", {"watch": True}, {"watch": -1}, {"watch": 1.5},
                        {"source_uri": "gs://private/report"}, {"local_path": "/private/report"},
                        {"watch": "raw exception"}):
            with self.subTest(invalid=invalid):
                with self.assertRaisesRegex(ValueError, "^routine_observation_counts_invalid$"):
                    build([candidate(routine_observation_counts=invalid)])

    def test_changed_protected_target_cannot_enter_the_summary(self):
        with self.assertRaisesRegex(ValueError, "identity_mismatch"):
            build([candidate(target_id="synthetic-unapproved")])

    def test_snapshot_bytes_match_the_pinned_qpk_contract(self):
        import hashlib
        root = Path(aggregator.__file__).parent / "notification_snapshot"
        source = json.loads((root / "source.json").read_text())
        self.assertEqual(source["commit"], "0a5a47d1d746e4018f0c313f64459a22357ee26a")
        for name, expected in source["files"].items():
            self.assertEqual(hashlib.sha256((root / name).read_bytes()).hexdigest(), expected)

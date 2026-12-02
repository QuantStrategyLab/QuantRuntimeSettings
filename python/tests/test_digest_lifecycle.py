"""Lifecycle validation and rendering use synthetic bindings, never private data."""
from dataclasses import replace
from datetime import timedelta
import json
import os
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import account_daily_digest
import cloud_run_daily_digest as app
import notification_candidate_adapter as adapter
from digest_target_lifecycle import (
    LIFECYCLE_STATES,
    lifecycle_of,
    validate_lifecycle,
)
from test_cloud_run_daily_digest import EXPECTED, JOB, NOW, ROW, MemoryStore
from test_daily_digest_ux import config

ROOT = Path(__file__).resolve().parents[2]
DAY = ROW["business_day"]
ON = {"QRS_UNIFIED_NOTIFICATION_ENABLED": "true"}


def binding(**updates):
    value = {**EXPECTED[0], **updates}
    # Every account group needs a distinct platform/opaque identity.
    for name, default in (("opaque_account_uid", "synthetic-account"),
                          ("target_id", "synthetic-target"),
                          ("candidate_slot", "synthetic-slot")):
        if name in updates:
            continue
        value[name] = default
    return value


def row_for(item, **updates):
    value = {**ROW, **{key: item[key] for key in app.IDENTITY}, **updates}
    value.pop("notification_event", None)
    return value


class LifecycleRenderingTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, ON, clear=True)
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.configuration = app.Configuration(EXPECTED, JOB, "synthetic", "2026-10-16", False, "zh")

    def report(self, expected, rows, outcomes, *, locale="zh"):
        configuration = replace(self.configuration, locale=locale, expected=expected)
        text, _ = app._report(configuration, rows, outcomes, DAY, config(expected))
        return text

    def pipeline(self, expected, candidates, *, locale="zh"):
        """Run the real reader, aggregation and fact projection for one day."""
        configuration = replace(self.configuration, locale=locale, expected=expected)
        table = {f"{item['platform_id']}/{DAY}/{item['candidate_slot']}.json": {"runs": rows}
                 for item, rows in zip(expected, candidates, strict=True) if rows}
        rows, outcomes, stale = app._sources(
            configuration, MemoryStore(table), DAY, NOW + timedelta(minutes=5),
            now=lambda: NOW, monotonic=lambda: 0,
        )
        with patch.dict(os.environ, {"DIGEST_CANDIDATES_JSON": json.dumps({"runs": rows})}):
            payload, _, _ = app.aggregator.build_digest_payload(
                business_day=DAY, locale=locale, config=config(expected),
                include_github=False, render_text=False,
            )
        facts = app.collect_account_facts([*rows, *stale], expected, DAY)
        return payload, outcomes, facts

    def render_pipeline(self, expected, candidates, *, locale="zh", max_units=3850):
        payload, outcomes, facts = self.pipeline(expected, candidates, locale=locale)
        text = account_daily_digest.render_account_daily(
            payload, expected, outcomes, facts=facts, max_units=max_units,
        )
        return text, payload, outcomes

    @staticmethod
    def block(text, header):
        lines = text.splitlines()
        start = next(index for index, line in enumerate(lines) if line.startswith("🏦") and header in line)
        stop = min([index for index in range(start + 1, len(lines)) if lines[index].startswith("🏦")]
                   or [len(lines)])
        return "\n".join(lines[start:stop])

    def test_dormant_and_disabled_suppress_activity_lines_and_are_not_unconfirmed(self):
        dormant = binding(platform_id="binance", opaque_account_uid="dormant-account",
                          target_id="dormant-target", candidate_slot="dormant-slot",
                          lifecycle="dormant")
        disabled = binding(platform_id="longbridge", opaque_account_uid="disabled-account",
                           target_id="disabled-target", candidate_slot="disabled-slot",
                           lifecycle="disabled")
        active = EXPECTED[0]
        for locale, dormant_text, disabled_text in (
            ("zh", "💤 已休眠（按计划不运行）", "⏹ 已停用（live=OFF）"),
            ("en", "💤 Dormant (not planned to run)", "⏹ Disabled (live=OFF)"),
        ):
            with self.subTest(locale=locale):
                text = self.report([dormant, disabled, active], [], ["missing"] * 3, locale=locale)
                for header, state in (("Binance", dormant_text), ("LongBridge", disabled_text)):
                    block = self.block(text, header)
                    self.assertIn(state, block)
                    for suppressed in ("提交订单", "Orders submitted", "总资产", "Total assets",
                                       "持仓", "Holdings", "报告缺失", "Report missing"):
                        self.assertNotIn(suppressed, block)
                self.assertEqual(text.count("报告缺失（原因未明）" if locale == "zh"
                                            else "Report missing (cause unknown)"), 1)
                summary = next(line for line in text.splitlines() if line.startswith("📋"))
                expected = ("3 账户｜2 休眠/停用｜1 待核实" if locale == "zh"
                            else "3 accounts | 2 dormant/disabled | 1 unconfirmed")
                self.assertIn(expected, summary)

    def test_experiment_and_frozen_tag_the_header_but_render_normally(self):
        experiment = binding(platform_id="firstrade", opaque_account_uid="experiment-account",
                             target_id="experiment-target", candidate_slot="experiment-slot",
                             lifecycle="experiment")
        frozen = binding(platform_id="ibkr", opaque_account_uid="frozen-account",
                         target_id="frozen-target", candidate_slot="frozen-slot",
                         lifecycle="frozen")
        text = self.report([experiment, frozen], [], ["missing", "missing"])
        self.assertIn(" · 🧪 实验", self.block(text, "Firstrade"))
        self.assertIn(" · 🧊 冻结", self.block(text, "IBKR"))
        self.assertEqual(text.count("报告缺失（原因未明）"), 2)
        self.assertIn("提交订单 未知", text)
        self.assertIn("总资产：未取得", text)
        summary = next(line for line in text.splitlines() if line.startswith("📋"))
        self.assertIn("2 待核实", summary)
        self.assertNotIn("休眠/停用", summary)

        english = self.report([experiment, frozen], [], ["missing", "missing"], locale="en")
        self.assertIn(" · 🧪 experiment", self.block(english, "Firstrade"))
        self.assertIn(" · 🧊 frozen", self.block(english, "IBKR"))

    def test_active_is_the_default_and_adds_no_header_tag(self):
        explicit = binding(lifecycle="active")
        implicit = binding()
        explicit_text = self.report([explicit], [], ["missing"])
        self.assertEqual(explicit_text, self.report([implicit], [], ["missing"]))
        block = self.block(explicit_text, "Schwab")
        self.assertNotIn("🧪", block)
        self.assertNotIn("🧊", block)
        self.assertIn("报告缺失（原因未明）", block)
        self.assertIn("提交订单 未知", block)
        self.assertIn("持仓：未取得", block)

    def test_dormant_activity_is_rendered_and_flagged(self):
        for state, platform, header in (("dormant", "binance", "Binance"),
                                        ("disabled", "longbridge", "LongBridge")):
            with self.subTest(state=state):
                inactive = binding(platform_id=platform, opaque_account_uid=f"{state}-account",
                                   target_id=f"{state}-target", candidate_slot=f"{state}-slot",
                                   lifecycle=state)
                item = row_for(inactive, order_count=1, fill_count=0)
                text = self.report([inactive, EXPECTED[0]], [item], ["present", "missing"])
                block = self.block(text, header)
                self.assertIn("⚠️ 状态为休眠但有活动", block)
                self.assertIn("提交订单 1笔", block)
                self.assertNotIn("💤 已休眠", block)
                self.assertNotIn("⏹ 已停用", block)
                summary = next(line for line in text.splitlines() if line.startswith("📋"))
                self.assertIn("2 账户", summary)
                self.assertIn("1 待核实", summary)
                self.assertNotIn("休眠/停用", summary)

    def test_same_account_active_binding_never_hides_inactive_activity(self):
        for state in ("dormant", "disabled"):
            with self.subTest(state=state):
                active = binding()
                inactive = binding(lifecycle=state, candidate_slot=f"{state}-slot",
                                   target_id=f"{state}-target")
                text, payload, outcomes = self.render_pipeline(
                    [active, inactive],
                    [[row_for(active, actually_ran=False, scheduled_idle=True)],
                     [row_for(inactive, order_count=1)]],
                )
                self.assertEqual(outcomes, ["scheduled_idle", "present"])
                self.assertEqual(len(payload.runs), 1)
                self.assertIn("⚠️ 状态为休眠但有活动", text)
                self.assertNotIn("全天交易未确认", text)
                self.assertIn("已见 1 笔", text)

    def test_missing_planned_inactive_binding_does_not_make_account_unconfirmed(self):
        active = binding()
        inactive = binding(lifecycle="dormant", candidate_slot="dormant-slot",
                           target_id="dormant-target")
        text, payload, outcomes = self.render_pipeline(
            [active, inactive],
            [[row_for(active, actually_ran=False, scheduled_idle=True)], []],
        )
        self.assertEqual(outcomes, ["scheduled_idle", "missing"])
        self.assertEqual(len(payload.runs), 0)
        self.assertNotIn("全天交易未确认", text)
        self.assertIn("💤 已休眠（按计划不运行）", text)
        self.assertNotIn("报告缺失", text)

    def test_fresh_run_behind_a_stale_outcome_flags_inactive_activity(self):
        inactive = binding(lifecycle="dormant", candidate_slot="dormant-slot",
                           target_id="dormant-target")
        text, payload, outcomes = self.render_pipeline(
            [inactive],
            [[row_for(inactive), row_for(inactive, business_day="2026-10-14")]],
        )
        self.assertEqual(outcomes, ["stale"])
        self.assertEqual(len(payload.runs), 1)
        self.assertIn("⚠️ 状态为休眠但有活动", text)
        self.assertNotIn("💤 已休眠（按计划不运行）", text)
        self.assertNotIn("全天交易未确认", text)
        self.assertIn("无交易", text)

    def test_reason_code_that_looks_like_a_broker_account_is_never_rendered(self):
        active = EXPECTED[0]
        private_id = "1" * 12
        self.assertTrue(account_daily_digest.broker_account_identity("schwab", private_id))
        self.assertFalse(account_daily_digest.safe_display_text(private_id))
        payload, outcomes, facts = self.pipeline(
            [active], [[row_for(active, actually_ran=False, reason_code=private_id)]],
        )
        self.assertEqual(outcomes, ["not_run"])
        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertNotIn(private_id, text)
        self.assertIn("原因码格式无效", text)
        fake_catalog = types.SimpleNamespace(
            REASON_CODES=frozenset(),
            render_reason=lambda code, _lang: code,
        )
        with patch.object(account_daily_digest, "import_module", return_value=fake_catalog):
            catalog_text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertNotIn(private_id, catalog_text)
        self.assertIn("原因码格式无效", catalog_text)

    def test_dormant_activity_uses_execution_time_not_candidate_day(self):
        active = binding()
        dormant = binding(lifecycle="dormant", target_id="dormant-target",
                          candidate_slot="dormant-slot")
        fill = {"id": "synthetic-fill", "occurred_at": "2026-10-15T12:30:00+08:00",
                "symbol": "ABC", "quantity": 1, "asset_type": "stock"}
        text, _, outcomes = self.render_pipeline(
            [active, dormant],
            [[row_for(active, actually_ran=False, scheduled_idle=True)],
             [row_for(dormant, business_day="2026-10-14",
                      account_daily_facts={"fills": [fill]})]],
        )
        self.assertEqual(outcomes, ["scheduled_idle", "stale"])
        self.assertIn("⚠️ 状态为休眠但有活动", text)
        self.assertIn("ABC", text)
        self.assertNotIn("💤 已休眠（按计划不运行）", text)

        old_fill = {**fill, "id": "old-synthetic-fill",
                    "occurred_at": "2026-10-14T12:30:00+08:00"}
        stale_text, _, stale_outcomes = self.render_pipeline(
            [dormant],
            [[row_for(dormant, actually_ran=False,
                      account_daily_facts={"fills": [old_fill]})]],
        )
        self.assertEqual(stale_outcomes, ["not_run"])
        self.assertNotIn("⚠️ 状态为休眠但有活动", stale_text)
        self.assertIn("💤 已休眠（按计划不运行）", stale_text)

    def test_non_run_fill_count_is_shown_and_not_counted_unconfirmed(self):
        dormant = binding(lifecycle="dormant", target_id="dormant-target",
                          candidate_slot="dormant-slot")
        other = binding(opaque_account_uid="other-account", target_id="other-target",
                        candidate_slot="other-slot")
        text, _, outcomes = self.render_pipeline(
            [dormant, other],
            [[row_for(dormant, actually_ran=False, fill_count=1)], []],
        )
        self.assertEqual(outcomes, ["not_run", "missing"])
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("成交回报 1笔", block)
        self.assertIn("✅ 有交易", block)
        summary = next(line for line in text.splitlines() if line.startswith("📋"))
        self.assertIn("1 有交易", summary)
        self.assertIn("1 待核实", summary)
        self.assertNotIn("2 待核实", summary)

    def test_dormant_unknown_fill_window_keeps_recovered_fill_count_unknown(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        text, _, outcomes = self.render_pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, fill_count=1,
                      account_daily_facts={"fills_window_unknown": True})]],
        )
        self.assertEqual(outcomes, ["not_run"])
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("成交回报 未知", block)
        self.assertIn("结算含已确认成交，发生时段未核实", block)
        self.assertNotIn("成交回报 1笔", block)
        self.assertNotIn("✅ 有交易", block)

    def test_unknown_field_status_keeps_activity_of_unknown_size(self):
        for status in ("unknown", "counts_unknown", "unverified"):
            with self.subTest(status=status):
                inactive = binding(lifecycle="dormant", target_id="dormant-target",
                                   candidate_slot="dormant-slot")
                payload, outcomes, facts = self.pipeline(
                    [inactive],
                    [[row_for(inactive, actually_ran=False, fill_count=1,
                              field_status={"fill_count": status})]],
                )
                self.assertEqual(outcomes, ["not_run"])
                key = (inactive["platform_id"], inactive["opaque_account_uid"])
                target = (inactive["platform_id"], inactive["opaque_account_uid"],
                          inactive["target_id"], inactive["strategy_profile"])
                self.assertTrue(facts[key]["binding_activity"][target])
                self.assertFalse(any(facts[key]["binding_counts"].values()))
                text = account_daily_digest.render_account_daily(
                    payload, [inactive], outcomes, facts=facts,
                )
                block = self.block(text, "Schwab")
                self.assertIn("⚠️ 状态为休眠但有活动", block)
                self.assertIn("成交回报 未知", block)
                self.assertNotIn("成交回报 1笔", block)
                self.assertNotIn("✅ 有交易", block)

    def test_positive_count_from_one_row_is_not_overwritten_by_zero_in_another(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        text, payload, outcomes = self.render_pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, order_count=2),
              row_for(inactive, actually_ran=True, order_count=0, fill_count=0)]],
        )
        self.assertEqual(outcomes, ["present"])
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("⏳ 已提交，成交待确认", block)
        self.assertIn("提交订单 已见 2 笔，总数未知", block)
        self.assertNotIn("提交订单 0笔", block)
        self.assertNotIn("✅ 有交易", block)

    def test_non_run_order_count_is_shown_as_activity(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        text, payload, outcomes = self.render_pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, order_count=2)]],
        )
        self.assertEqual(outcomes, ["not_run"])
        self.assertEqual(len(payload.runs), 0)
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("提交订单 已见 2 笔，总数未知", block)
        self.assertIn("⏳ 已提交，成交待确认", block)
        self.assertNotIn("策略未运行，账户交易未知", block)
        self.assertNotIn("提交订单 2笔", block)

    def test_unknown_fill_in_one_row_is_not_hidden_by_zero_in_another(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        payload, outcomes, facts = self.pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, fill_count=1,
                      field_status={"fill_count": "unknown"}),
              row_for(inactive, actually_ran=True, order_count=0, fill_count=0)]],
        )
        self.assertEqual(outcomes, ["present"])
        key = (inactive["platform_id"], inactive["opaque_account_uid"])
        target = (inactive["platform_id"], inactive["opaque_account_uid"],
                  inactive["target_id"], inactive["strategy_profile"])
        self.assertTrue(facts[key]["binding_count_unknown"][target]["fill"])
        text = account_daily_digest.render_account_daily(payload, [inactive], outcomes, facts=facts)
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("有活动，数量未知", block)
        self.assertIn("成交回报 未知", block)
        self.assertNotIn("😴 无交易", block)
        self.assertNotIn("成交回报 0笔", block)
        self.assertNotIn("✅ 有交易", block)

    def test_unknown_order_count_in_one_row_is_not_hidden_by_zero_in_another(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        payload, outcomes, facts = self.pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, order_count=1,
                      field_status={"order_count": "unknown"}),
              row_for(inactive, actually_ran=True, order_count=0, fill_count=0)]],
        )
        self.assertEqual(outcomes, ["present"])
        key = (inactive["platform_id"], inactive["opaque_account_uid"])
        target = (inactive["platform_id"], inactive["opaque_account_uid"],
                  inactive["target_id"], inactive["strategy_profile"])
        self.assertTrue(facts[key]["binding_count_unknown"][target]["order"])
        text = account_daily_digest.render_account_daily(payload, [inactive], outcomes, facts=facts)
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("有活动，数量未知", block)
        self.assertIn("提交订单 未知", block)
        self.assertNotIn("😴 无交易", block)
        self.assertNotIn("提交订单 0笔", block)
        self.assertNotIn("✅ 有交易", block)

    def test_fractional_count_is_not_truncated_into_a_confirmed_number(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        for bad in (1.7, 2.5):
            with self.subTest(fill_count=bad):
                payload, outcomes, facts = self.pipeline(
                    [inactive],
                    [[row_for(inactive, actually_ran=False, fill_count=bad),
                      row_for(inactive, actually_ran=True, order_count=0, fill_count=0)]],
                )
                self.assertEqual(outcomes, ["present"])
                text = account_daily_digest.render_account_daily(payload, [inactive], outcomes, facts=facts)
                block = self.block(text, "Schwab")
                self.assertIn("成交回报 未知", block)
                self.assertNotIn("成交回报 2笔", block)
                self.assertNotIn("成交回报 1笔", block)
                self.assertNotIn("成交回报 0笔", block)
                self.assertNotIn("😴 无交易", block)

    def test_camel_case_simulation_row_does_not_override_a_real_count(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        payload, outcomes, facts = self.pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, fill_count=1, executionMode="dry_run",
                      field_status={"fill_count": "unknown"}),
              row_for(inactive, actually_ran=True, order_count=0, fill_count=0)]],
        )
        text = account_daily_digest.render_account_daily(payload, [inactive], outcomes, facts=facts)
        block = self.block(text, "Schwab")
        self.assertNotIn("成交回报 未知", block)

    def test_simulation_only_run_is_not_dormant_activity(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        for mode in ("dry_run", "paper"):
            with self.subTest(execution_mode=mode):
                payload, outcomes, facts = self.pipeline(
                    [inactive],
                    [[row_for(inactive, actually_ran=True, execution_mode=mode,
                              order_count=1, fill_count=1)]],
                )
                text = account_daily_digest.render_account_daily(payload, [inactive], outcomes, facts=facts)
                block = self.block(text, "Schwab")
                self.assertNotIn("状态为休眠但有活动", block)

    def test_additional_fills_keep_recovered_fill_count_unknown(self):
        inactive = binding(lifecycle="dormant", target_id="dormant-target",
                           candidate_slot="dormant-slot")
        payload, outcomes, facts = self.pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, fill_count=1)]],
        )
        key = (inactive["platform_id"], inactive["opaque_account_uid"])
        facts[key]["additional_fills"] = True
        text = account_daily_digest.render_account_daily(payload, [inactive], outcomes, facts=facts)
        block = self.block(text, "Schwab")
        self.assertNotIn("成交回报 1笔", block)

    def test_multi_binding_recovered_fill_counts_stay_unknown(self):
        first = binding(lifecycle="dormant", target_id="dormant-a", candidate_slot="slot-a")
        second = binding(lifecycle="disabled", target_id="dormant-b", candidate_slot="slot-b")
        other = binding(opaque_account_uid="other-account", target_id="other-target",
                        candidate_slot="other-slot")
        text, _, _ = self.render_pipeline(
            [first, second, other],
            [[row_for(first, actually_ran=False, fill_count=1)],
             [row_for(second, actually_ran=False, fill_count=2)],
             []],
        )
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ 状态为休眠但有活动", block)
        self.assertIn("✅ 有交易", block)
        self.assertIn("成交回报 已见 2 笔，总数未知", block)
        self.assertNotIn("成交回报 2笔", block)
        self.assertNotIn("成交回报 1笔", block)
        self.assertNotIn("策略未运行，账户交易未知", block)
        summary = next(line for line in text.splitlines() if line.startswith("📋"))
        self.assertIn("1 有交易", summary)
        self.assertIn("1 待核实", summary)
        self.assertNotIn("2 待核实", summary)

    def test_attributed_inactive_activity_keeps_silent_sibling_disabled(self):
        dormant = binding(lifecycle="dormant", target_id="dormant-target",
                          candidate_slot="dormant-slot")
        disabled = binding(lifecycle="disabled", target_id="disabled-target",
                           candidate_slot="disabled-slot")
        order = {"id": "synthetic-order", "occurred_at": "2026-10-15T12:30:00+08:00",
                 "symbol": "ABC", "quantity": 1, "side": "buy",
                 "status": "open", "asset_type": "stock"}
        text, _, outcomes = self.render_pipeline(
            [dormant, disabled],
            [[row_for(dormant, actually_ran=False,
                      account_daily_facts={"orders": [order]})],
             []],
            locale="en",
        )
        self.assertEqual(outcomes, ["not_run", "missing"])
        block = self.block(text, "Schwab")
        self.assertIn("⚠️ State is dormant but activity was found", block)
        self.assertIn("⏹ Disabled (live=OFF)", block)
        self.assertNotIn("Report missing", block)

    def test_unknown_activity_is_not_standing_by_in_the_summary(self):
        dormant = binding(lifecycle="dormant", target_id="dormant-target",
                          candidate_slot="dormant-slot")
        other = binding(opaque_account_uid="other-account", target_id="other-target",
                        candidate_slot="other-slot")
        text, _, _ = self.render_pipeline(
            [dormant, other],
            [[row_for(dormant, actually_ran=False, scheduled_idle=True, fill_count=None)], []],
        )
        self.assertIn("有活动，数量未知", self.block(text, "Schwab"))
        summary = next(line for line in text.splitlines() if line.startswith("📋"))
        self.assertNotIn("待机", summary)
        self.assertIn("2 待核实", summary)

    def test_binding_without_lifecycle_keeps_head_stale_presentation(self):
        active = EXPECTED[0]
        text, _, outcomes = self.render_pipeline(
            [active],
            [[row_for(active), row_for(active, business_day="2026-10-14")]],
        )
        self.assertEqual(outcomes, ["stale"])
        self.assertIn("全天交易未确认", text)
        self.assertIn("成交回报 未知", text)
        self.assertNotIn("😴 无交易", text)
        self.assertNotIn("成交回报 0笔", text)

    def test_empty_candidate_producer_reason_reaches_the_digest(self):
        active = EXPECTED[0]
        configuration = replace(self.configuration, expected=[active])
        store = MemoryStore({
            f"{active['platform_id']}/{DAY}/{active['candidate_slot']}.json": {
                "schema_version": "qsl.digest_candidates.v1",
                "producer_status": "empty",
                "producer_reason": "no_covering_runs",
                "runs": [],
            },
        })
        rows, outcomes, stale = app._sources(
            configuration, store, DAY, NOW + timedelta(minutes=5),
            now=lambda: NOW, monotonic=lambda: 0,
        )
        self.assertEqual(outcomes, ["missing"])
        text, _ = app._report(configuration, rows, outcomes, DAY, config([active]),
                              stale_observations=stale)
        self.assertIn("no_covering_runs", text)
        self.assertNotIn("报告缺失（原因未明）", text)

    def test_all_inactive_account_shows_each_state_and_reason(self):
        dormant = binding(lifecycle="dormant", target_id="dormant-target",
                          candidate_slot="dormant-slot")
        disabled = binding(lifecycle="disabled", target_id="disabled-target",
                           candidate_slot="disabled-slot")
        text, _, outcomes = self.render_pipeline(
            [dormant, disabled],
            [[], [row_for(disabled, actually_ran=False, reason_code="target_disabled")]],
        )
        self.assertEqual(outcomes, ["missing", "not_run"])
        self.assertIn("💤 已休眠（按计划不运行）", text)
        self.assertIn("⏹ 已停用（live=OFF）", text)
        self.assertIn("target_disabled", text)

    def test_composite_reason_code_keeps_known_joined_codes(self):
        active = EXPECTED[0]
        payload, outcomes, facts = self.pipeline(
            [active], [[row_for(active, reason_code="schwab_fills_not_connected+equity_absent")]],
        )
        self.assertEqual(outcomes, ["present"])
        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertIn("schwab_fills_not_connected+equity_absent", text)
        self.assertNotIn("原因码格式无效", text)

    def test_actual_run_reason_wins_over_earlier_non_run_reason(self):
        active = EXPECTED[0]
        payload, outcomes, facts = self.pipeline(
            [active],
            [[row_for(active, source_run_id="run-1", actually_ran=False,
                      reason_code="market_closed"),
              row_for(active, source_run_id="run-2",
                      reason_code="receipt_not_accepted")]],
        )
        self.assertEqual(outcomes, ["present"])
        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertIn("receipt_not_accepted", text)
        self.assertNotIn("market_closed", text)

    def test_non_run_binding_with_a_broker_count_flags_activity(self):
        inactive = binding(lifecycle="dormant", candidate_slot="dormant-slot",
                           target_id="dormant-target")
        text, payload, outcomes = self.render_pipeline(
            [inactive],
            [[row_for(inactive, actually_ran=False, fill_count=1)]],
        )
        self.assertEqual(outcomes, ["not_run"])
        self.assertEqual(len(payload.runs), 0)
        self.assertIn("⚠️ 状态为休眠但有活动", text)
        self.assertNotIn("💤 已休眠（按计划不运行）", text)

    def test_not_run_reason_code_reaches_the_renderer(self):
        active = EXPECTED[0]
        payload, outcomes, facts = self.pipeline(
            [active],
            [[row_for(active, actually_ran=False, reason_code="candidate_due_source_absent")]],
        )
        self.assertEqual(outcomes, ["not_run"])
        self.assertEqual(len(payload.runs), 0)
        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertIn("candidate_due_source_absent", text)
        self.assertNotIn("：未运行", text)

    def test_present_reason_code_reaches_the_renderer(self):
        active = EXPECTED[0]
        payload, outcomes, facts = self.pipeline(
            [active],
            [[row_for(active, reason_code="candidate_due_source_absent")]],
        )
        self.assertEqual(outcomes, ["present"])
        self.assertEqual(len(payload.runs), 1)
        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertIn("candidate_due_source_absent", text)

    def test_producer_free_text_reason_is_rejected_before_fallback(self):
        active = EXPECTED[0]
        payload, outcomes, facts = self.pipeline(
            [active],
            [[row_for(active, reason_code="synthetic-marker\nsynthetic-second-line"),
              row_for(active, business_day="2026-10-14")]],
        )
        self.assertEqual(outcomes, ["stale"])
        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            text = account_daily_digest.render_account_daily(payload, [active], outcomes, facts=facts)
        self.assertIn("原因码格式无效", text)
        self.assertNotIn("synthetic-marker", text)
        self.assertNotIn("synthetic-second-line", text)

    def test_known_uppercase_reason_codes_are_allowed_and_unknown_text_is_not(self):
        active = EXPECTED[0]
        for code, expected in (("FUSE_SESSION_BLOCKED", "FUSE_SESSION_BLOCKED"),
                               ("EVIDENCE_NOT_FOUND", "EVIDENCE_NOT_FOUND"),
                               ("NOT_A_REAL_CODE", "原因码格式无效")):
            with self.subTest(code=code):
                payload, outcomes, facts = self.pipeline(
                    [active], [[row_for(active, reason_code=code)]],
                )
                with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
                    text = account_daily_digest.render_account_daily(
                        payload, [active], outcomes, facts=facts,
                    )
                self.assertIn(expected, text)

    def test_activity_warning_is_not_dropped_by_the_message_budget(self):
        expected = [binding(opaque_account_uid=f"synthetic-{index}",
                            candidate_slot=f"s{index}", target_id=f"t{index}",
                            lifecycle="dormant" if index == 8 else "active")
                    for index in range(9)]
        candidates = []
        for index, item in enumerate(expected):
            count = 63 if index == 0 else 1
            orders = [{"id": f"test-{order}", "occurred_at": "2026-10-15T12:30:00+08:00",
                       "side": "buy", "quantity": 1, "symbol": "ABC",
                       "asset_type": "stock", "status": "submitted"}
                      for order in range(count if index == 0 else 0)]
            candidates.append([row_for(item, account_daily_facts={"orders": orders},
                                       order_count=count)])
        text, _, outcomes = self.render_pipeline(expected, candidates, max_units=3850)
        self.assertEqual(outcomes, ["present"] * 9)
        self.assertEqual(text.count("🏦"), 9)
        self.assertIn("⚠️ 状态为休眠但有活动", text)
        self.assertIn("项省略", text)
        self.assertLessEqual(len(text.encode("utf-16-le")) // 2, 3850)

    def test_legacy_top_level_equity_counts_as_a_snapshot(self):
        active = EXPECTED[0]
        text, _, _ = self.render_pipeline(
            [active], [[row_for(active, equity=20, equity_currency="USD")]],
        )
        self.assertIn("总资产：USD 20.00", text)
        self.assertIn("持仓：快照未含持仓", text)
        self.assertNotIn("持仓：未取得", text)

    def test_producer_reason_uses_catalog_or_the_code_itself(self):
        item = row_for(EXPECTED[0], reason_code="candidate_due_source_absent")
        catalog = types.ModuleType("quant_platform_kit.notifications.reason_catalog")
        catalog.render_reason = lambda code, language: f"{code}:{language}:catalog"
        package = types.ModuleType("quant_platform_kit")
        package.__path__ = []
        notifications = types.ModuleType("quant_platform_kit.notifications")
        notifications.__path__ = []
        with patch.dict(sys.modules, {
            "quant_platform_kit": package,
            "quant_platform_kit.notifications": notifications,
            "quant_platform_kit.notifications.reason_catalog": catalog,
        }):
            text = self.report([EXPECTED[0]], [item], ["not_run"])
        self.assertIn("candidate_due_source_absent:zh:catalog", text)
        self.assertNotIn("：未运行", text)

        with patch.object(account_daily_digest, "import_module", side_effect=ImportError):
            fallback = self.report([EXPECTED[0]], [item], ["not_run"])
        self.assertIn("candidate_due_source_absent", fallback)
        self.assertNotIn("candidate_due_source_absent:zh:catalog", fallback)

        missing = self.report([EXPECTED[0]], [], ["missing"])
        self.assertIn("报告缺失（原因未明）", missing)

    def test_stale_equity_is_historical_and_holdings_state_is_attributed(self):
        stale = {"as_of": "2026-10-14T05:10:00+08:00", "equity": 50000,
                 "equity_currency": "USD", "holdings_scope": "account",
                 "holdings_complete": True,
                 "holdings": [{"symbol": "TQQQ", "quantity": 300, "asset_type": "stock"}]}
        text = self.report([EXPECTED[0]], [row_for(EXPECTED[0], account_daily_facts={"snapshots": [stale]})],
                           ["present"])
        self.assertIn("早于统计区间", text)
        self.assertIn("USD 50,000.00（历史值）", text)
        english = self.report([EXPECTED[0]],
                              [row_for(EXPECTED[0], account_daily_facts={"snapshots": [stale]})],
                              ["present"], locale="en")
        self.assertIn("earlier than the reporting window", english)
        self.assertIn("USD 50,000.00 (historical value)", english)

        equity_only = {"as_of": "2026-10-16T05:10:00+08:00", "equity": 250,
                       "equity_currency": "USD", "holdings_scope": "account",
                       "holdings_complete": True, "holdings": None}
        no_holdings = self.report([EXPECTED[0]],
                                  [row_for(EXPECTED[0], account_daily_facts={"snapshots": [equity_only]})],
                                  ["present"])
        self.assertIn("持仓：快照未含持仓", no_holdings)
        self.assertNotIn("持仓：未取得", no_holdings)
        unavailable = self.report([EXPECTED[0]], [row_for(EXPECTED[0])], ["present"])
        self.assertIn("持仓：未取得", unavailable)

    def test_configuration_accepts_every_state_and_rejects_unknown_values(self):
        for state in LIFECYCLE_STATES:
            with self.subTest(state=state):
                configured = app.Configuration([{**EXPECTED[0], "lifecycle": state}],
                                               JOB, "synthetic", "2026-10-16")
                self.assertEqual(configured.expected[0]["lifecycle"], state)
        self.assertEqual(lifecycle_of({}), "active")
        for invalid in ("zombie", "", None, True, 1, ["dormant"]):
            with self.subTest(invalid=invalid):
                with self.assertRaisesRegex(ValueError, "^digest_lifecycle_invalid$"):
                    app.Configuration([{**EXPECTED[0], "lifecycle": invalid}],
                                      JOB, "synthetic", "2026-10-16")
                with self.assertRaisesRegex(ValueError, "^digest_lifecycle_invalid$"):
                    validate_lifecycle({"lifecycle": invalid})
                with self.assertRaisesRegex(ValueError, "^digest_lifecycle_invalid$"):
                    adapter.validate_expected([{**EXPECTED[0], "lifecycle": invalid}])

    def test_environment_binding_keeps_lifecycle_and_rejects_unknown_values(self):
        env = {
            "QRS_UNIFIED_NOTIFICATION_ENABLED": "true",
            "DIGEST_EXPECTED_TARGETS_JSON": json.dumps([{**EXPECTED[0], "lifecycle": "dormant"}]),
            "DIGEST_SCHEDULER_JOB_NAME": JOB,
            "DIGEST_RECIPIENT_SCOPE": "synthetic",
            "DIGEST_CUTOVER_REPORT_DATE": "2026-10-16",
        }
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(app.Configuration.from_environment().expected[0]["lifecycle"], "dormant")
        env["DIGEST_EXPECTED_TARGETS_JSON"] = json.dumps([{**EXPECTED[0], "lifecycle": "zombie"}])
        with patch.dict(os.environ, env, clear=True), \
                self.assertRaisesRegex(ValueError, "^digest_lifecycle_invalid$"):
            app.Configuration.from_environment()

    def test_example_json_covers_every_accepted_state(self):
        rows = json.loads((ROOT / "examples" / "digest-target-bindings.example.json").read_text())
        self.assertEqual({row["lifecycle"] for row in rows}, set(LIFECYCLE_STATES))
        for row in rows:
            self.assertEqual(validate_lifecycle(row), row["lifecycle"])


if __name__ == "__main__":
    unittest.main()

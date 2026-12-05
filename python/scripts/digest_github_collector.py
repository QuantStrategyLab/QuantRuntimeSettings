#!/usr/bin/env python3
"""GitHub Actions workflow evidence collector for the daily digest.

Kept out of the Cloud Run / Azure digest image on purpose: only the GitHub
Actions runner needs workflow-run existence evidence. `daily_digest_aggregator`
delegates here lazily so that image never imports this module.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Mapping, Sequence
from zoneinfo import ZoneInfo

import daily_digest_notify as digest

NY_TZ = ZoneInfo("America/New_York")


@dataclass
class GithubEvidenceResult:
    rows: list[dict[str, Any]] = field(default_factory=list)
    failures: list[dict[str, Any]] = field(default_factory=list)
    sources_queried: int = 0
    sources_matched: int = 0


def _gh_api_get(url: str, token: str) -> Any:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "QuantRuntimeSettings-daily-digest-aggregator",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"GitHub API HTTP {exc.code} for {url}: {body}") from exc


def business_day_utc_window(business_day: str) -> tuple[datetime, datetime]:
    """Inclusive NY business-day window expressed in UTC."""

    day = date.fromisoformat(business_day)
    start_ny = datetime(day.year, day.month, day.day, 0, 0, 0, tzinfo=NY_TZ)
    end_ny = start_ny + timedelta(days=1)
    return start_ny.astimezone(timezone.utc), end_ny.astimezone(timezone.utc)


def default_workflow_allowlist(config: Mapping[str, Any]) -> list[dict[str, str]]:
    """Allowlisted workflows that may contribute *run existence* evidence only.

    Counts remain unknown unless a candidates file supplies them. Heartbeat-only
    monitor workflows are intentionally omitted. The list is explicit platform
    configuration; an absent list stays empty rather than falling back to a
    second copy that can drift from calibrated paths.
    """

    platforms = config.get("platforms") or {}
    rows: list[dict[str, str]] = []
    configured = (
        (config.get("notifications") or {})
        .get("quant_sentinel", {})
        .get("daily_digest", {})
        .get("aggregator", {})
        .get("github_workflow_allowlist")
    )
    if isinstance(configured, list) and configured:
        for item in configured:
            if not isinstance(item, Mapping):
                continue
            platform_id = str(item.get("platform_id") or "").strip()
            workflow = str(item.get("workflow") or "").strip()
            strategy = str(item.get("strategy_profile") or "unspecified").strip()
            repo = str(item.get("repository") or "").strip()
            if not platform_id or not workflow:
                continue
            if not repo and platform_id in platforms:
                repo = str(platforms[platform_id].get("repository") or "").strip()
            if not repo:
                continue
            row = {
                "platform_id": platform_id,
                "repository": repo,
                "workflow": workflow,
                "strategy_profile": strategy or "unspecified",
            }
            evidence_role = str(item.get("evidence_role") or "").strip()
            if evidence_role:
                row["evidence_role"] = evidence_role
            path_status = str(item.get("path_status") or "").strip()
            if path_status:
                row["path_status"] = path_status
            rows.append(row)
        return rows

    return rows


def collect_from_github_workflows(
    *,
    business_day: str,
    config: Mapping[str, Any],
    token: str | None = None,
    allowlist: Sequence[Mapping[str, str]] | None = None,
    gh_api_get: Callable[[str, str], Any] | None = None,
    allowlist_loader: Callable[[Mapping[str, Any]], list[dict[str, str]]] | None = None,
    utc_window: Callable[[str], tuple[datetime, datetime]] | None = None,
) -> GithubEvidenceResult:
    """Include a platform only when an allowlisted workflow succeeded that day.

    Never invents fill/order counts (null + counts_unknown). API errors are
    recorded as source failures — callers must not treat empty rows alone as
    verified idle / link-healthy.
    """

    result = GithubEvidenceResult()
    gh_token = (
        token or os.environ.get("DIGEST_GH_TOKEN") or os.environ.get("GH_TOKEN") or ""
    ).strip()
    load_allowlist = allowlist_loader or default_workflow_allowlist
    entries = list(allowlist or load_allowlist(config))
    if not entries:
        return result
    if not gh_token:
        result.failures.append(
            {
                "platform_id": "*",
                "workflow": "*",
                "repository": "*",
                "reason_code": "github_token_missing",
                "message": "DIGEST_GH_TOKEN/GH_TOKEN absent; github evidence not queried",
            }
        )
        return result

    fetcher = gh_api_get or _gh_api_get
    resolve_window = utc_window or business_day_utc_window
    start_utc, end_utc = resolve_window(business_day)
    seen: set[tuple[str, str, str, str]] = set()
    for entry in entries:
        platform_id = entry["platform_id"]
        repository = entry["repository"]
        workflow = entry["workflow"]
        strategy = entry["strategy_profile"]
        evidence_role = str(entry.get("evidence_role") or "").strip()
        owner_repo = repository.split("/", 1)
        if len(owner_repo) != 2:
            result.failures.append(
                {
                    "platform_id": platform_id,
                    "workflow": workflow,
                    "repository": repository,
                    "reason_code": "invalid_repository",
                    "message": f"repository must be owner/repo, got {repository!r}",
                }
            )
            continue
        owner, repo = owner_repo
        result.sources_queried += 1
        matched = False
        failure_reason = "github_api_error"
        try:
            # GitHub accepts one event value, not a comma-separated OR filter.
            # Exhaust both event queries/pages before declaring no match.
            for event in ("workflow_dispatch", "schedule"):
                page = 1
                seen_run_count = 0
                while True:
                    query = urllib.parse.urlencode({
                        "event": event,
                        "status": "completed",
                        "per_page": "100",
                        "page": str(page),
                        "created": f">={start_utc.date().isoformat()}",
                    })
                    url = (
                        f"https://api.github.com/repos/{owner}/{repo}/actions/workflows/"
                        f"{urllib.parse.quote(workflow)}/runs?{query}"
                    )
                    payload = fetcher(url, gh_token)
                    runs = payload.get("workflow_runs") if isinstance(payload, Mapping) else None
                    if not isinstance(runs, list):
                        failure_reason = "github_payload_invalid"
                        raise ValueError("workflow_runs missing or not a list")
                    for run in runs:
                        if not isinstance(run, Mapping):
                            continue
                        if str(run.get("conclusion") or "") != "success":
                            continue
                        updated = str(run.get("updated_at") or run.get("created_at") or "")
                        try:
                            stamp = datetime.fromisoformat(updated.replace("Z", "+00:00"))
                            if stamp.tzinfo is None:
                                raise ValueError("workflow timestamp lacks timezone")
                        except ValueError:
                            continue
                        if start_utc <= stamp < end_utc:
                            matched = True
                            break
                    seen_run_count += len(runs)
                    count = payload.get("total_count")
                    if matched:
                        break
                    if type(count) is not int or count < seen_run_count:
                        failure_reason = "github_payload_invalid"
                        raise ValueError("invalid GitHub total_count for received rows")
                    if count > seen_run_count and len(runs) < 100:
                        failure_reason = "github_pagination_incomplete"
                        raise ValueError("short GitHub page contradicts total_count")
                    if seen_run_count == count:
                        break
                    if page >= 10:
                        failure_reason = "github_pagination_incomplete"
                        raise ValueError("GitHub workflow result limit reached without complete evidence")
                    page += 1
                if matched:
                    break
        except (RuntimeError, ValueError, urllib.error.URLError, TimeoutError) as exc:
            failure = {
                "platform_id": platform_id,
                "workflow": workflow,
                "repository": repository,
                "reason_code": failure_reason,
                "message": str(exc)[:300],
            }
            result.failures.append(failure)
            print(
                f"digest evidence failure {platform_id}/{workflow}: {exc}",
                file=sys.stderr,
            )
            continue
        if not matched:
            continue
        stub = {
            "platform_id": platform_id,
            "strategy_profile": strategy,
            "opaque_account_uid": "",
            "target_id": "",
            "actually_ran": True,
            # Existence only — do not assert verified zero fills/orders.
            "fill_count": None,
            "order_count": None,
            "cycle_count": 1,
            "status": "ok",
            "note": (
                f"github_workflow:{workflow}"
                + (f";evidence_role:{evidence_role}" if evidence_role else "")
            ),
            "field_status": {
                "fill_count": "counts_unknown",
                "order_count": "counts_unknown",
                "cycle_count": "known",
            },
            "reason_code": "github_workflow_existence_only",
            "evidence_provenance": "github_workflow_stub",
        }
        key = digest.identity_key(stub)
        if key in seen:
            continue
        seen.add(key)
        result.sources_matched += 1
        result.rows.append(stub)
    return result

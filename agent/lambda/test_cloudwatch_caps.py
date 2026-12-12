"""Capped CloudWatch list results must disclose the cap (cap_list metadata)."""
import json
import os
import sys
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import aws_cloudwatch_mcp as cw_mcp  # noqa: E402


def _call(tool, args, logs=None, cw=None):
    def client(service, *a, **k):
        return logs if service == "logs" else cw
    with mock.patch.object(cw_mcp, "get_client", side_effect=client):
        return json.loads(cw_mcp.lambda_handler({"tool_name": tool, "arguments": args}, None)["body"])


def test_describe_log_groups_api_side_cap_uses_next_token():
    logs = mock.Mock()
    logs.describe_log_groups.return_value = {"logGroups": [{"logGroupName": "g"}], "nextToken": "n"}
    body = _call("describe_log_groups", {}, logs=logs, cw=mock.Mock())
    assert body["truncated"] is True and body["more_pages"] is True and body["returned"] == 1


def test_describe_log_groups_complete_when_no_token():
    logs = mock.Mock()
    logs.describe_log_groups.return_value = {"logGroups": []}
    body = _call("describe_log_groups", {}, logs=logs, cw=mock.Mock())
    assert (body["truncated"], body["total"]) == (False, 0)  # certified empty


def test_alarm_history_and_log_events_disclose_pages():
    cw = mock.Mock()
    cw.describe_alarm_history.return_value = {"AlarmHistoryItems": [{}], "NextToken": "n"}
    assert _call("get_alarm_history", {"alarm_name": "a"}, logs=mock.Mock(), cw=cw)["more_pages"] is True
    logs = mock.Mock()
    logs.filter_log_events.return_value = {"events": [{"message": "x"}] * 3, "nextToken": "n"}
    body = _call("analyze_log_group", {"log_group": "g"}, logs=logs, cw=mock.Mock())
    assert body["more_pages"] is True and body["matchingEvents"] == 3


# ── get_active_alarms: every page, classification counts, actionable first ──────────────────────
from datetime import datetime, timedelta, timezone  # noqa: E402

import pytest  # noqa: E402
from cross_account import classify_alarm  # noqa: E402

NOW = datetime(2026, 12, 11, tzinfo=timezone.utc)


def alarm(name, **kw):
    base = {"AlarmName": name, "StateValue": "ALARM", "StateReason": "Threshold Crossed",
            "StateUpdatedTimestamp": NOW - timedelta(hours=1)}
    return {**base, **kw}


def cw_pages(*pages):
    """pages: (metric_alarms, composite_alarms) tuples, one per describe_alarms page."""
    cw = mock.Mock()
    pager = mock.Mock()
    pager.paginate.return_value = iter([{"MetricAlarms": m, "CompositeAlarms": c} for m, c in pages])
    cw.get_paginator.side_effect = lambda op: pager if op == "describe_alarms" else mock.DEFAULT
    return cw


def _alarms(cw):
    with mock.patch.object(cw_mcp, "_utcnow", return_value=NOW):
        return _call("get_active_alarms", {}, logs=mock.Mock(), cw=cw)


@pytest.mark.parametrize("a,cls", [
    (alarm("TargetTracking-table-AlarmLow-abc"), "autoscaling_scale_in"),
    (alarm("TargetTracking-table-AlarmHigh-abc"), "actionable"),
    (alarm("svc-running-tasks", TreatMissingData="breaching",
           StateReason="Threshold Crossed: no datapoints were received for 1 period"), "missing_data_breaching"),
    (alarm("svc-missing-not-breaching", TreatMissingData="missing",
           StateReason="Threshold Crossed: no datapoints were received for 1 period"), "actionable"),
    (alarm("old", StateUpdatedTimestamp=NOW - timedelta(days=45)), "stale_30d"),
    (alarm("naive-old", StateUpdatedTimestamp=(NOW - timedelta(days=31)).replace(tzinfo=None)), "stale_30d"),
    (alarm("cpu-high"), "actionable"),
    ({"AlarmName": "bare", "StateValue": "ALARM"}, "actionable"),   # no timestamp / reason
    # first match wins: a scale-in alarm that is also old stays autoscaling_scale_in
    (alarm("TargetTracking-t-AlarmLow-x", StateUpdatedTimestamp=NOW - timedelta(days=90)), "autoscaling_scale_in"),
])
def test_classify_alarm_rules(a, cls):
    assert classify_alarm(a, NOW) == cls


def test_alarms_paginate_past_one_page():
    cw = cw_pages(([alarm(f"a{i}") for i in range(15)], []), ([alarm(f"b{i}") for i in range(15)], []))
    body = _alarms(cw)
    assert body["total"] == 30 and body["truncated"] is False and len(body["activeAlarms"]) == 30


def test_more_than_50_alarms_truncates_list_not_total():
    body = _alarms(cw_pages(([alarm(f"a{i}") for i in range(60)], [])))
    assert body["total"] == 60 and len(body["activeAlarms"]) == 50 and body["truncated"] is True
    assert body["returned"] == body["count"] == 50
    assert body["counts"]["actionable"] == 60   # counts cover every alarm, not just the listed 50


def test_actionable_alarms_listed_first_and_counted():
    cw = cw_pages(([alarm("TargetTracking-t-AlarmLow-x"), alarm("cpu-high"),
                    alarm("old", StateUpdatedTimestamp=NOW - timedelta(days=45))], [alarm("composite")]))
    body = _alarms(cw)
    names = [a["name"] for a in body["activeAlarms"]]
    assert names[:2] == ["composite", "cpu-high"]
    assert [a["classification"] for a in body["activeAlarms"]] == [
        "actionable", "actionable", "autoscaling_scale_in", "stale_30d"]
    assert body["counts"] == {"actionable": 2, "autoscaling_scale_in": 1, "missing_data_breaching": 0, "stale_30d": 1}


def test_alarm_page_bound_marks_total_as_lower_bound():
    pages = [([alarm(f"p{p}")], []) for p in range(cw_mcp.ALARM_MAX_PAGES + 3)]
    body = _alarms(cw_pages(*pages))
    assert body["total"] == cw_mcp.ALARM_MAX_PAGES and body["more_pages"] is True and body["truncated"] is True

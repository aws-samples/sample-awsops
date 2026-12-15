"""ECS/EKS/RDS tools read the requested region; ECS list_services without a cluster scans them all."""
import json
import os
import sys
from unittest import mock

import pytest
from botocore.exceptions import ClientError

sys.path.insert(0, os.path.dirname(__file__))
import aws_ecs_mcp as ecs_mcp  # noqa: E402
import aws_eks_mcp as eks_mcp  # noqa: E402
import aws_rds_mcp as rds_mcp  # noqa: E402

ARN = "arn:aws:ecs:us-east-1:111111111111:cluster/{}"


@pytest.fixture(autouse=True)
def _home_region(monkeypatch):
    monkeypatch.setenv("AWS_REGION", "ap-northeast-2")
    monkeypatch.delenv("AWSOPS_ALLOWED_REGIONS", raising=False)


def invoke(mod, tool, args, context=None):
    return mod.lambda_handler({"tool_name": tool, "arguments": args}, context)


def body_of(response):
    return json.loads(response["body"])


class Pager:
    def __init__(self, pages):
        self.pages = pages

    def paginate(self, **kw):
        return iter(self.pages(kw) if callable(self.pages) else self.pages)


def _service(name, desired=2, running=2, deployments=None, events=("evt",)):
    return {"serviceName": name, "desiredCount": desired, "runningCount": running, "pendingCount": 0,
            "deployments": deployments if deployments is not None else [{"rolloutState": "COMPLETED"}],
            "events": [{"message": m} for m in events]}


def ecs_stub(services_by_cluster=None, cluster_names=("a", "b"), overrides=None):
    """ECS client double: list_clusters/list_services paginators; describe_services by name."""
    services_by_cluster = services_by_cluster or {"a": ["s1"], "b": ["api", "s2"]}
    overrides = overrides or {"api": {"running": 1}}
    c = mock.MagicMock()

    def list_services(kw):
        name = kw["cluster"].rsplit("/", 1)[1]
        value = services_by_cluster[name]
        if isinstance(value, Exception):
            raise value
        return [{"serviceArns": [f"arn:aws:ecs:us-east-1:111111111111:service/{name}/{s}" for s in value]}]

    pagers = {"list_clusters": Pager([{"clusterArns": [ARN.format(n) for n in cluster_names]}]),
              "list_services": Pager(list_services)}
    c.get_paginator.side_effect = lambda op: pagers[op]

    def describe(cluster, services):
        assert len(services) <= 10
        return {"services": [_service(s.rsplit("/", 1)[1], **overrides.get(s.rsplit("/", 1)[1], {}))
                             for s in services], "failures": []}
    c.describe_services.side_effect = describe
    return c


def test_ecs_uses_requested_region():
    with mock.patch.object(ecs_mcp, "get_client", return_value=ecs_stub()) as gc:
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_clusters", "region": "us-east-1"}))
    assert {c.args[1] for c in gc.call_args_list} == {"us-east-1"}
    assert body["region"] == "us-east-1"


def test_ecs_omitted_region_keeps_home_region():
    with mock.patch.object(ecs_mcp, "get_client", return_value=ecs_stub()) as gc:
        invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_clusters"})
    assert gc.call_args.args[1] == "ap-northeast-2"


def test_ecs_list_clusters_reads_every_page_up_to_100():
    c = mock.MagicMock()
    arns = [ARN.format(f"c{i}") for i in range(31)]
    c.get_paginator.return_value = Pager([{"clusterArns": arns[:10]}, {"clusterArns": arns[10:]}])
    c.describe_clusters.side_effect = lambda clusters: {
        "clusters": [{"clusterName": a.rsplit("/", 1)[1], "status": "ACTIVE"} for a in clusters]}
    with mock.patch.object(ecs_mcp, "get_client", return_value=c):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_clusters"}))
    assert body["total"] == body["returned"] == len(body["clusters"]) == 31
    assert body["truncated"] is False
    c.get_paginator.assert_called_with("list_clusters")


def test_ecs_list_services_without_cluster_scans_all_clusters():
    with mock.patch.object(ecs_mcp, "get_client", return_value=ecs_stub()):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}))
    assert body["clusters_scanned"] == 2 and body["services_total"] == 3
    assert body["unhealthy"] == [{"cluster": "b", "service": "api", "desired": 2, "running": 1,
                                  "pending": 0, "rollout_states": ["COMPLETED"], "last_event": "evt"}]
    assert sorted(body["services"]) == ["a/s1", "b/s2"]
    assert body["truncated"] is False and body["unassessed_clusters"] == []
    assert body["region"] == "ap-northeast-2"


def test_ecs_unhealthy_rules_cover_failed_rollouts_and_parallel_deployments():
    stub = ecs_stub({"a": ["ok", "failed", "rolling"]}, cluster_names=("a",), overrides={
        "failed": {"deployments": [{"rolloutState": "FAILED"}]},
        "rolling": {"deployments": [{"rolloutState": "IN_PROGRESS"}, {"rolloutState": "COMPLETED"}]},
    })
    with mock.patch.object(ecs_mcp, "get_client", return_value=stub):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}))
    assert sorted(u["service"] for u in body["unhealthy"]) == ["failed", "rolling"]
    assert body["services"] == ["a/ok"]


def test_ecs_scan_describes_services_in_batches_of_ten():
    stub = ecs_stub({"a": [f"s{i}" for i in range(23)]}, cluster_names=("a",), overrides={})
    with mock.patch.object(ecs_mcp, "get_client", return_value=stub):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}))
    assert stub.describe_services.call_count == 3
    assert body["services_total"] == 23 and body["unhealthy"] == []


def test_ecs_scan_caps_healthy_names_at_50_and_says_so():
    stub = ecs_stub({"a": [f"s{i}" for i in range(60)]}, cluster_names=("a",), overrides={})
    with mock.patch.object(ecs_mcp, "get_client", return_value=stub):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}))
    assert len(body["services"]) == 50 and body["services_total"] == 60
    assert body["truncated"] is True


def test_ecs_scan_reports_failed_clusters_as_unassessed():
    denied = ClientError({"Error": {"Code": "AccessDeniedException", "Message": "private detail"}}, "ListServices")
    stub = ecs_stub({"a": ["s1"], "b": denied, "c": RuntimeError("boom")}, cluster_names=("a", "b", "c"))
    with mock.patch.object(ecs_mcp, "get_client", return_value=stub):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}))
    assert body["clusters_scanned"] == 1 and body["services_total"] == 1
    assert body["unassessed_clusters"] == [{"cluster": "b", "reason": "access_denied"},
                                           {"cluster": "c", "reason": "error"}]
    assert body["truncated"] is True
    assert "private detail" not in json.dumps(body)


def test_ecs_scan_stops_at_the_deadline():
    context = mock.Mock()
    context.get_remaining_time_in_millis.return_value = 1_000  # less than the reserve
    with mock.patch.object(ecs_mcp, "get_client", return_value=ecs_stub()):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}, context))
    assert body["clusters_scanned"] == 0
    assert body["unassessed_clusters"] == [{"cluster": "a", "reason": "deadline"},
                                           {"cluster": "b", "reason": "deadline"}]
    assert body["truncated"] is True


def test_ecs_scan_marks_undescribed_services_incomplete():
    stub = ecs_stub({"a": ["s1", "s2"]}, cluster_names=("a",), overrides={})
    stub.describe_services.side_effect = lambda cluster, services: {
        "services": [_service("s1")], "failures": [{"arn": services[1], "reason": "MISSING"}]}
    with mock.patch.object(ecs_mcp, "get_client", return_value=stub):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services"}))
    assert body["services_total"] == 2 and body["details_incomplete"] is True and body["truncated"] is True


def test_ecs_list_services_with_cluster_keeps_single_cluster_path():
    c = mock.MagicMock()
    c.list_services.return_value = {"serviceArns": ["svc"]}
    c.describe_services.return_value = {"services": [{"serviceName": "svc", "status": "ACTIVE"}], "failures": []}
    with mock.patch.object(ecs_mcp, "get_client", return_value=c):
        body = body_of(invoke(ecs_mcp, "ecs_resource_management", {"operation": "list_services", "cluster": "web"}))
    c.list_services.assert_called_once_with(cluster="web")
    assert body["cluster"] == "web" and body["services"][0]["name"] == "svc"


@pytest.mark.parametrize("bad", ["bad", "", None])
def test_invalid_region_is_400_not_fallback(bad):
    for mod, tool, args in ((ecs_mcp, "ecs_resource_management", {"operation": "list_clusters"}),
                            (eks_mcp, "list_eks_clusters", {}),
                            (rds_mcp, "list_db_instances", {})):
        with mock.patch.object(mod, "get_client") as gc:
            response = invoke(mod, tool, {**args, "region": bad})
        assert response["statusCode"] == 400 and body_of(response)["error"] == "invalid_region"
        gc.assert_not_called()


def test_member_account_region_uses_member_role():
    with mock.patch.object(eks_mcp, "get_role_arn", return_value="arn:member"), \
         mock.patch.object(eks_mcp, "get_client") as gc:
        gc.return_value.list_clusters.return_value = {"clusters": []}
        invoke(eks_mcp, "list_eks_clusters", {"region": "us-west-2", "target_account_id": "111111111111"})
    assert gc.call_args.args[1:3] == ("us-west-2", "arn:member")


def test_execute_sql_ignores_region_argument():
    # aws_rds_mcp builds an eager rds client at the top of the handler and the Data API client in
    # the execute_sql branch; both go through get_client and must keep the home region.
    with mock.patch.object(rds_mcp, "get_client") as gc:
        invoke(rds_mcp, "execute_sql", {"sql": "SELECT 1", "resource_arn": "x", "region": "us-east-1"})
    assert gc.call_args_list and all(c.args[1] == "ap-northeast-2" for c in gc.call_args_list)


def test_execute_sql_ignores_even_an_invalid_region_argument():
    with mock.patch.object(rds_mcp, "get_client") as gc:
        response = invoke(rds_mcp, "execute_sql", {"sql": "SELECT 1", "resource_arn": "x", "region": "bad"})
    assert body_of(response).get("error") != "invalid_region"
    assert all(c.args[1] == "ap-northeast-2" for c in gc.call_args_list)


def _eks_client(nodegroup=None, list_error=None):
    c = mock.MagicMock()
    c.list_clusters.return_value = {"clusters": ["c1"]}
    c.describe_cluster.return_value = {"cluster": {"name": "c1", "version": "1.33", "status": "ACTIVE"}}
    if list_error:
        c.list_nodegroups.side_effect = list_error
    else:
        c.list_nodegroups.return_value = {"nodegroups": ["ng"]}
    c.describe_nodegroup.return_value = {"nodegroup": nodegroup or {
        "nodegroupName": "ng", "status": "DEGRADED", "scalingConfig": {"desiredSize": 2},
        "health": {"issues": [{"code": "AsgInstanceLaunchFailures"}]}}}
    return c


def test_eks_list_reports_nodegroup_health():
    with mock.patch.object(eks_mcp, "get_client", return_value=_eks_client()):
        body = body_of(invoke(eks_mcp, "list_eks_clusters", {}))
    assert body["clusters"][0]["nodegroups"] == [{"name": "ng", "status": "DEGRADED", "desired": 2,
                                                  "health_issue_codes": ["AsgInstanceLaunchFailures"]}]
    assert body["region"] == "ap-northeast-2"


def test_eks_nodegroup_read_failure_is_unknown_not_empty():
    denied = ClientError({"Error": {"Code": "AccessDeniedException", "Message": "private detail"}}, "ListNodegroups")
    with mock.patch.object(eks_mcp, "get_client", return_value=_eks_client(list_error=denied)):
        body = body_of(invoke(eks_mcp, "list_eks_clusters", {}))
    cluster = body["clusters"][0]
    assert cluster["nodegroups"] is None and cluster["nodegroups_unassessed"] == "access_denied"
    assert body["truncated"] is True
    assert "private detail" not in json.dumps(body)


def test_eks_list_keeps_up_to_50_clusters():
    c = _eks_client()
    c.list_clusters.return_value = {"clusters": [f"c{i}" for i in range(60)]}
    c.list_nodegroups.return_value = {"nodegroups": []}
    with mock.patch.object(eks_mcp, "get_client", return_value=c):
        body = body_of(invoke(eks_mcp, "list_eks_clusters", {}))
    assert body["returned"] == len(body["clusters"]) == 50 and body["total"] == 60 and body["truncated"] is True


@pytest.mark.parametrize("tool,args", [
    ("get_eks_vpc_config", {"cluster_name": "c1"}),
    ("get_eks_insights", {"cluster_name": "c1"}),
    ("get_cloudwatch_logs", {"cluster_name": "c1"}),
    ("get_cloudwatch_metrics", {"cluster_name": "c1", "metric_name": "m"}),
])
def test_eks_cluster_tools_use_requested_region(tool, args):
    with mock.patch.object(eks_mcp, "get_client") as gc:
        invoke(eks_mcp, tool, {**args, "region": "eu-central-1"})
    assert gc.call_args_list and {c.args[1] for c in gc.call_args_list} == {"eu-central-1"}

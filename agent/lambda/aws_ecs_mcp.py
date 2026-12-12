"""
AWS ECS MCP Lambda - cluster/service/task management, troubleshooting, ECR
AWS ECS MCP Lambda - 클러스터/서비스/태스크 관리, 트러블슈팅, ECR

# Provides 3 tool handlers: resource management, troubleshooting, service readiness check.
# 3개의 도구 핸들러 제공: 리소스 관리, 트러블슈팅, 서비스 준비 상태 확인.
"""
import json
import time
from cross_account import (cap_list, get_client, get_role_arn, resolve_region, resolve_tool_name,
                           scan_deadline, unassessed_reason)

CLUSTER_LIMIT = 100        # list_clusters and the all-cluster list_services scan
DESCRIBE_BATCH = 10        # DescribeServices accepts at most 10 services per call
HEALTHY_NAME_LIMIT = 50    # healthy services named in a scan answer
UNHEALTHY_LIMIT = 100      # unhealthy services detailed in a scan answer


def lambda_handler(event, context):
    # Parse event and extract tool name and arguments / 이벤트를 파싱하고 도구 이름과 인자를 추출
    params = event if isinstance(event, dict) else json.loads(event)
    t = resolve_tool_name(params, context)
    args = params.get("arguments", params)
    target_account_id = args.pop('target_account_id', None)
    role_arn = get_role_arn(target_account_id) if target_account_id else None
    try:
        region = resolve_region(args)
    except ValueError as e:
        return err(str(e))

    # Auto-detect tool from parameters if tool_name not provided / tool_name이 없으면 파라미터로 도구를 자동 감지
    if not t:
        if "action" in params:
            t = "ecs_troubleshooting_tool"
        elif "operation" in params:
            t = "ecs_resource_management"
        elif "service_name" in params and "cluster" in params:
            t = "wait_for_service_ready"
        else:
            t = "ecs_resource_management"
            args = {"operation": "list_clusters"}
        args = params if not args else args

    try:
        # Route to appropriate handler / 적절한 핸들러로 라우팅
        if t == "ecs_resource_management":
            return handle_resource(args, role_arn, region, context)
        elif t == "ecs_troubleshooting_tool":
            return handle_troubleshoot(args, role_arn, region)
        elif t == "wait_for_service_ready":
            return handle_wait_service(args, role_arn, region)
        return {"statusCode": 400, "body": json.dumps({"error": "Unknown tool: " + t})}
    except Exception as e:
        # Global error handler - return 500 with error message / 전역 오류 처리 - 오류 메시지와 함께 500 반환
        return {"statusCode": 500, "body": json.dumps({"error": str(e)})}


# Handle ECS resource management operations / ECS 리소스 관리 작업 처리
def _described_list(response, field, requested, meta):
    """List success does not certify the subsequent per-resource describe reads."""
    details = response.get(field, [])
    incomplete = bool(response.get("failures")) or len(details) != len(requested)
    meta = {**meta, "returned": len(details)}
    if incomplete:
        meta.update(truncated=True, details_incomplete=True,
                    description_failures=len(response.get("failures", [])))
        meta["warning"] = "Some listed resources could not be described; their state is unknown."
    return details, meta


def _all_cluster_arns(ecs):
    arns = []
    for page in ecs.get_paginator('list_clusters').paginate():
        arns.extend(page.get('clusterArns', []))
    return arns


def _resource_name(arn):
    """'arn:aws:ecs:<region>:<account>:cluster/name' -> 'name' (a bare name passes through)."""
    return str(arn).rsplit('/', 1)[-1]


def _service_health(cluster, svc):
    """(is_unhealthy, row). Unhealthy = running != desired, a FAILED rollout, or >1 deployment."""
    deployments = svc.get('deployments') or []
    states = [d.get('rolloutState') for d in deployments]
    desired, running = svc.get('desiredCount', 0), svc.get('runningCount', 0)
    unhealthy = running != desired or "FAILED" in states or len(deployments) > 1
    events = svc.get('events') or []
    return unhealthy, {"cluster": cluster, "service": svc.get('serviceName'), "desired": desired,
                       "running": running, "pending": svc.get('pendingCount', 0),
                       "rollout_states": states,
                       "last_event": (events[0].get('message') or '')[:300] if events else None}


def scan_services(ecs, region, context=None):
    """list_services without a cluster: every cluster in the region (up to CLUSTER_LIMIT), every
    service page, DescribeServices in batches of 10. A cluster that could not be read, or was not
    reached before the Lambda deadline, is listed in unassessed_clusters, never omitted."""
    deadline = scan_deadline(context)
    arns = _all_cluster_arns(ecs)
    scan, cluster_meta = cap_list(arns, CLUSTER_LIMIT)
    unassessed, unhealthy, healthy = [], [], []
    scanned = services_total = 0
    incomplete = False
    for arn in scan:
        name = _resource_name(arn)
        if time.monotonic() >= deadline:
            unassessed.append({"cluster": name, "reason": "deadline"})
            continue
        try:
            service_arns = []
            for page in ecs.get_paginator('list_services').paginate(cluster=arn):
                service_arns.extend(page.get('serviceArns', []))
            described = []
            for i in range(0, len(service_arns), DESCRIBE_BATCH):
                batch = service_arns[i:i + DESCRIBE_BATCH]
                resp = ecs.describe_services(cluster=arn, services=batch)
                got = resp.get('services', [])
                if resp.get('failures') or len(got) != len(batch):
                    incomplete = True
                described.extend(got)
        except Exception as e:  # noqa: BLE001 — one unreadable cluster must not hide the others
            unassessed.append({"cluster": name, "reason": unassessed_reason(e)})
            continue
        scanned += 1
        services_total += len(service_arns)
        for svc in described:
            bad, row = _service_health(name, svc)
            if bad:
                unhealthy.append(row)
            else:
                healthy.append(f"{name}/{row['service']}")
    unhealthy_kept, unhealthy_meta = cap_list(unhealthy, UNHEALTHY_LIMIT)
    healthy_kept, healthy_meta = cap_list(healthy, HEALTHY_NAME_LIMIT)
    body = {"region": region, "clusters_total": len(arns), "clusters_scanned": scanned,
            "services_total": services_total, "unhealthy_total": len(unhealthy),
            "unhealthy": unhealthy_kept, "healthy_total": len(healthy), "services": healthy_kept,
            "returned": len(unhealthy_kept) + len(healthy_kept), "total": services_total,
            "truncated": bool(cluster_meta["truncated"] or unhealthy_meta["truncated"]
                              or healthy_meta["truncated"] or unassessed or incomplete),
            "unassessed_clusters": unassessed}
    if incomplete:
        body.update(details_incomplete=True,
                    warning="Some listed services could not be described; their state is unknown.")
    return body


def handle_resource(args, role_arn=None, region=None, context=None):
    region = region or resolve_region({})
    ecs = get_client('ecs', region, role_arn)
    op = args.get("operation", "list_clusters")

    # List all ECS clusters with running/pending task counts / 모든 ECS 클러스터를 실행/대기 중인 태스크 수와 함께 조회
    if op == "list_clusters":
        clusters, meta = cap_list(_all_cluster_arns(ecs), CLUSTER_LIMIT)
        if not clusters:
            return ok({**meta, "region": region, "clusters": [], "count": 0})
        details, meta = _described_list(ecs.describe_clusters(clusters=clusters),
                                        "clusters", clusters, meta)
        return ok({**meta, "region": region, "clusters": [{"name": c['clusterName'], "status": c['status'],
            "runningTasks": c.get('runningTasksCount', 0), "pendingTasks": c.get('pendingTasksCount', 0),
            "services": c.get('activeServicesCount', 0), "instances": c.get('registeredContainerInstancesCount', 0)}
            for c in details]})

    # List services in a cluster with desired/running counts / 클러스터의 서비스를 원하는/실행 중인 수와 함께 조회
    elif op == "list_services":
        cluster = args.get("cluster") or ""
        if not cluster:
            return ok(scan_services(ecs, region, context))
        resp = ecs.list_services(cluster=cluster)
        services, meta = cap_list(resp.get('serviceArns', []), 10, bool(resp.get('nextToken')))
        if not services:
            return ok({**meta, "region": region, "services": [], "cluster": cluster})
        details, meta = _described_list(ecs.describe_services(cluster=cluster, services=services),
                                        "services", services, meta)
        return ok({**meta, "region": region, "cluster": cluster, "services": [{"name": s['serviceName'], "status": s['status'],
            "desiredCount": s.get('desiredCount', 0), "runningCount": s.get('runningCount', 0),
            "taskDef": s.get('taskDefinition', '').split('/')[-1],
            "launchType": s.get('launchType', 'FARGATE')} for s in details]})

    # List tasks in a cluster (optionally filtered by service) / 클러스터의 태스크 조회 (선택적으로 서비스별 필터링)
    elif op == "list_tasks":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        kwargs = {"cluster": cluster}
        if service:
            kwargs["serviceName"] = service
        resp = ecs.list_tasks(**kwargs)
        tasks, meta = cap_list(resp.get('taskArns', []), 20, bool(resp.get('nextToken')))
        if not tasks:
            return ok({**meta, "region": region, "tasks": [], "cluster": cluster})
        details, meta = _described_list(ecs.describe_tasks(cluster=cluster, tasks=tasks),
                                        "tasks", tasks, meta)
        return ok({**meta, "region": region, "cluster": cluster, "tasks": [{"taskId": t['taskArn'].split('/')[-1], "status": t.get('lastStatus', ''),
            "cpu": t.get('cpu', ''), "memory": t.get('memory', ''),
            "group": t.get('group', ''), "startedAt": str(t.get('startedAt', ''))}
            for t in details]})

    # Describe a specific service with recent events / 특정 서비스의 상세 정보와 최근 이벤트 조회
    elif op == "describe_service":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        details = ecs.describe_services(cluster=cluster, services=[service]).get('services', [{}])[0]
        return ok({"name": details.get('serviceName'), "status": details.get('status'),
            "desiredCount": details.get('desiredCount'), "runningCount": details.get('runningCount'),
            "taskDefinition": details.get('taskDefinition', '').split('/')[-1],
            "launchType": details.get('launchType'), "events": [
                {"createdAt": str(e.get('createdAt', '')), "message": e.get('message', '')}
                for e in details.get('events', [])[:10]],
            # newest-first service events; older ones exist beyond the first 10
            "eventsMeta": cap_list(details.get('events', []), 10)[1]})

    # List active task definition families / 활성 태스크 정의 패밀리 목록 조회
    elif op == "list_task_definitions":
        resp = ecs.list_task_definition_families(status='ACTIVE')
        families, meta = cap_list(resp.get('families', []), 30, bool(resp.get('nextToken')))
        return ok({**meta, "region": region, "families": families})

    # Describe task definition with container details / 태스크 정의 상세 조회 (컨테이너 세부사항 포함)
    elif op == "describe_task_definition":
        td = ecs.describe_task_definition(taskDefinition=args.get("task_definition", "")).get('taskDefinition', {})
        return ok({"family": td.get('taskDefinitionArn', '').split('/')[-1],
            "cpu": td.get('cpu'), "memory": td.get('memory'),
            "networkMode": td.get('networkMode'), "requiresCompatibilities": td.get('requiresCompatibilities', []),
            "containers": [{"name": c['name'], "image": c['image'], "cpu": c.get('cpu', 0),
                "memory": c.get('memory', 0), "essential": c.get('essential', True),
                "ports": [p.get('containerPort') for p in c.get('portMappings', [])]}
                for c in td.get('containerDefinitions', [])]})

    # List ECR repositories / ECR 리포지토리 목록 조회
    elif op == "list_ecr_repositories":
        ecr = get_client('ecr', region, role_arn)
        resp = ecr.describe_repositories()
        repos, meta = cap_list(resp.get('repositories', []), 20, bool(resp.get('nextToken')))
        return ok({**meta, "region": region, "repositories": [{"name": r['repositoryName'], "uri": r['repositoryUri'],
            "createdAt": str(r.get('createdAt', ''))} for r in repos]})

    return ok({"error": "Unknown operation: " + op, "available": [
        "list_clusters", "list_services", "list_tasks", "describe_service",
        "list_task_definitions", "describe_task_definition", "list_ecr_repositories"]})


# Handle ECS troubleshooting actions / ECS 트러블슈팅 작업 처리
def handle_troubleshoot(args, role_arn=None, region=None):
    action = args.get("action", "get_ecs_troubleshooting_guidance")
    ecs = get_client('ecs', region or resolve_region({}), role_arn)

    # Return step-by-step troubleshooting guidance / 단계별 트러블슈팅 가이드 반환
    if action == "get_ecs_troubleshooting_guidance":
        return ok({"guidance": [
            "1. Check service events: ecs_troubleshooting_tool action=fetch_service_events",
            "2. Check task failures: ecs_troubleshooting_tool action=fetch_task_failures",
            "3. Check task logs: ecs_troubleshooting_tool action=fetch_task_logs",
            "4. Check image pull: ecs_troubleshooting_tool action=detect_image_pull_failures",
            "5. Check network: ecs_troubleshooting_tool action=fetch_network_configuration"]})

    # Fetch recent service events for debugging / 디버깅을 위한 최근 서비스 이벤트 조회
    elif action == "fetch_service_events":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        svc = ecs.describe_services(cluster=cluster, services=[service]).get('services', [{}])[0]
        events = [{"at": str(e.get('createdAt', '')), "msg": e.get('message', '')}
                  for e in svc.get('events', [])[:15]]
        return ok({"service": service, "status": svc.get('status'), "events": events})

    # Fetch stopped task failure reasons and container exit codes / 중지된 태스크의 실패 사유 및 컨테이너 종료 코드 조회
    elif action == "fetch_task_failures":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        # List stopped tasks to find failures / 중지된 태스크를 조회하여 실패 원인 확인
        tasks = ecs.list_tasks(cluster=cluster, serviceName=service, desiredStatus='STOPPED').get('taskArns', [])
        if not tasks:
            return ok({"message": "No stopped tasks found"})
        details = ecs.describe_tasks(cluster=cluster, tasks=tasks[:5]).get('tasks', [])
        failures = [{"taskId": t['taskArn'].split('/')[-1], "stoppedReason": t.get('stoppedReason', ''),
            "stopCode": t.get('stopCode', ''),
            "containers": [{"name": c['name'], "exitCode": c.get('exitCode'), "reason": c.get('reason', '')}
                for c in t.get('containers', []) if c.get('exitCode', 0) != 0]}
            for t in details]
        return ok({"failures": failures})

    # Fetch CloudWatch log configuration for task containers / 태스크 컨테이너의 CloudWatch 로그 설정 조회
    elif action == "fetch_task_logs":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        tasks = ecs.list_tasks(cluster=cluster, serviceName=service).get('taskArns', [])
        if not tasks:
            return ok({"message": "No tasks found"})
        task = ecs.describe_tasks(cluster=cluster, tasks=[tasks[0]]).get('tasks', [{}])[0]
        td_arn = task.get('taskDefinition', '')
        td = ecs.describe_task_definition(taskDefinition=td_arn).get('taskDefinition', {})
        containers = td.get('containerDefinitions', [])
        log_info = []
        for c in containers:
            lc = c.get('logConfiguration', {})
            if lc.get('logDriver') == 'awslogs':
                opts = lc.get('options', {})
                log_info.append({"container": c['name'],
                    "logGroup": opts.get('awslogs-group', ''),
                    "logStreamPrefix": opts.get('awslogs-stream-prefix', '')})
        return ok({"taskId": tasks[0].split('/')[-1], "logConfiguration": log_info})

    # Fetch service network configuration (subnets, SGs, LBs) / 서비스 네트워크 설정 조회 (서브넷, 보안 그룹, 로드밸런서)
    elif action == "fetch_network_configuration":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        # Get awsvpc configuration and load balancers / awsvpc 설정 및 로드밸런서 조회
        svc = ecs.describe_services(cluster=cluster, services=[service]).get('services', [{}])[0]
        nc = svc.get('networkConfiguration', {}).get('awsvpcConfiguration', {})
        lbs = svc.get('loadBalancers', [])
        return ok({"subnets": nc.get('subnets', []), "securityGroups": nc.get('securityGroups', []),
            "assignPublicIp": nc.get('assignPublicIp', ''),
            "loadBalancers": [{"targetGroup": lb.get('targetGroupArn', '').split('/')[-1],
                "container": lb.get('containerName', ''), "port": lb.get('containerPort')} for lb in lbs]})

    # Detect container image pull failures from stopped tasks / 중지된 태스크에서 컨테이너 이미지 풀 실패 감지
    elif action == "detect_image_pull_failures":
        cluster = args.get("cluster", "")
        service = args.get("service", "")
        # Check stopped tasks for image/pull related errors / 중지된 태스크에서 이미지/풀 관련 오류 확인
        tasks = ecs.list_tasks(cluster=cluster, serviceName=service, desiredStatus='STOPPED').get('taskArns', [])
        if not tasks:
            return ok({"message": "No stopped tasks"})
        details = ecs.describe_tasks(cluster=cluster, tasks=tasks[:3]).get('tasks', [])
        pulls = [{"taskId": t['taskArn'].split('/')[-1], "reason": t.get('stoppedReason', '')}
                 for t in details if 'pull' in t.get('stoppedReason', '').lower() or 'image' in t.get('stoppedReason', '').lower()]
        return ok({"imagePullFailures": pulls, "tip": "Check ECR permissions, image URI, and VPC endpoints for ECR"})

    return ok({"error": "Unknown action: " + action})


# Check if ECS service has reached desired running count / ECS 서비스가 원하는 실행 수에 도달했는지 확인
def handle_wait_service(args, role_arn=None, region=None):
    ecs = get_client('ecs', region or resolve_region({}), role_arn)
    cluster = args.get("cluster", "")
    service = args.get("service_name", args.get("service", ""))
    svc = ecs.describe_services(cluster=cluster, services=[service]).get('services', [{}])[0]
    return ok({"service": service, "status": svc.get('status'), "desiredCount": svc.get('desiredCount'),
        "runningCount": svc.get('runningCount'), "pendingCount": svc.get('pendingCount'),
        "ready": svc.get('runningCount', 0) == svc.get('desiredCount', 0) and svc.get('desiredCount', 0) > 0})


# Helper: return HTTP 200 success response / 헬퍼: HTTP 200 성공 응답 반환
def ok(body):
    return {"statusCode": 200, "body": json.dumps(body, default=str)}


def err(msg):
    return {"statusCode": 400, "body": json.dumps({"error": msg})}

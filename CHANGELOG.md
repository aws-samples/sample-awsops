# Changelog

[![English](https://img.shields.io/badge/lang-English-blue.svg)](#english)
[![한국어](https://img.shields.io/badge/lang-한국어-red.svg)](#korean)

---

<a id="english"></a>

# English

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**Entry convention:** describe net user-visible behavior per feature, one bullet per feature per category (a cross-feature infra/schema bullet, e.g. a shared migration list, is fine as its own line). No PR numbers, CI-review-round numbers, or iteration counts — those live in git history and the PR thread. When a later fix supersedes an earlier entry for the same feature, amend that entry in place rather than appending a new one.

## [Unreleased]

### Added

- AI chat AWS tools: network, data, monitoring, CloudTrail, IaC, OpenSearch, ECS and EKS tools accept an optional `region` argument and read the resources in that region, so the assistant can answer about resources outside the home region. Only tools whose every AWS call honors the region advertise it; a malformed region is rejected instead of silently reading the home region, and omitting it keeps the home region.

### Changed

- AI chat active-alarm lookup: reads every page of alarms in the ALARM state and returns up to 50 (previously 20 from the first response). Each alarm is classified as actionable, an auto-scaling scale-in alarm, missing data treated as breaching, or in ALARM for more than 30 days, and actionable alarms are listed first.

### Fixed

- Kubernetes service graph: workloads of different kinds that share a name (for example a Deployment and a StatefulSet both called `api`) no longer share datastore and trace links, a Service whose pods are all not ready keeps its workload links, and completed or failed pods no longer claim a reused Endpoints IP. A failed or malformed in-cluster read, an Ingress backend naming a Service that does not exist and a Service whose Endpoints Kubernetes truncated at 1000 addresses are each named in the graph notes instead of being drawn as empty. One MSK cluster is shown as one datastore node, an ExternalName Service links to the managed datastore it aliases, DNS CNAME chains to a load balancer are drawn, and when a workload sits behind both a headless and a ClusterIP Service its trace and datastore edges attach to the ClusterIP Service.
- AI chat ECS and EKS lookups: listing ECS services scans every cluster through pagination and reports unhealthy services, and any cluster it could not read, explicitly instead of stopping at the first page. EKS cluster details include managed node group status, and a cluster or node group that could not be read is marked unassessed rather than shown as empty.
- AI Diagnosis metric evidence: every metric summary names its statistic, aggregation period and 14-day window, including metrics with no datapoints, so a reported value is never read as a different statistic or time range.
- Network topology (`/topology/network`): the page lists every inventory type whose last collection sweep failed, was partial, never ran or is stale, and names each selected VPC and resource type that the read limit cut short, so an incompletely collected VPC no longer looks the same as an empty one. The host's VPCs stay VPCs when the account registry has no host row, a RAM-shared VPC appears when a participant account is selected, RDS Proxies are drawn in their subnets, and Transit Gateway peering, VPN, Direct Connect and other non-VPC attachments are drawn or counted instead of silently dropped. Detail reads interleave across the selected VPCs and resource types so one large VPC no longer crowds out the others, external connections per Transit Gateway are capped with the remainder counted, and a VPC whose row may have been cut by the read limit stays expandable instead of being reported as missing from inventory.
- Unified service lens: one AWS resource stays one node when its request-flow or infrastructure graph is stale, partial, capped or retained, instead of splitting into unrelated copies; that layer is marked not current. The view names sources that are not current, gaps beyond the standing NFM and Kubernetes-ownership limits, and entities or relations omitted by the publication limit outside the collapsed source list, and dims nodes and relations read only from such sources. A single search match opens with its callers and dependencies, other searches state that relations are omitted, same-named services show their cluster and namespace or an unknown scope, and a truncated service list says so. The AI service read adds the same coverage note. Manual publication fails without a 12-digit HOST_ACCOUNT_ID and reports running ECS service tasks it could not link to the host account.
- Infrastructure topology (`/topology/infra` and the resource relationship graph): the saved infrastructure graph now places VPC endpoints, OpenSearch VPC domains and MSK clusters in their VPC, subnets and security groups, links every subnet and security group to its VPC so resources reached only through a security group (ElastiCache, Neptune, Aurora clusters) have a path to their VPC, and the resource relationship graph draws security-group-to-security-group references, keeping the allowed protocols and ports on each edge. When that added context would push a large account past the publication limit, security-group references and then the VPC links are left out instead of withholding the whole graph, and a security group whose rules reference an unusually large number of groups has its references left out and marked instead of holding back the security-group inventory. The map tab keys VPCs, subnets and Transit Gateways by owning account and region, so a shared VPC, subnet or Transit Gateway appears once in multi-account scope, draws Transit Gateway links from synced attachments for every account scope instead of only the host, and marks and counts resources whose subnet rows could not be loaded instead of silently drawing them directly under the VPC.
- AI Diagnosis account selection: a diagnosis request for an unregistered, disabled or malformed account, or for all accounts at once, is rejected with a 400, and an account lookup failure returns a 503, instead of silently diagnosing the host account. A rejected request creates no report and no job; omitting the account or sending it as null still diagnoses the host.
- Site flow request chains: a target group that forwards to an Application Load Balancer continues into that load balancer, a Lambda integration with a version or alias resolves to its function, and a DNS record that is a CNAME, or an alias chain ending at a tracked CloudFront distribution or load balancer, opens the domain's flow (a hop reached through the chain is marked inferred). A record that points at an untracked load balancer is no longer linked to a CloudFront distribution that happens to share its name, and same-named WAF web ACLs stay separate. API Gateway integrations to HTTP endpoints, Cloud Map services or unsynced load balancers are drawn as unresolved backends without the endpoint's query string. A hop whose AWS resource is missing from the loaded inventory (a load balancer, an API Gateway origin or backend, a CloudFront origin group) is drawn dotted with a notice, a domain whose DNS records use a routing policy such as weighted or failover notes that a request follows only one of the highlighted paths, and a flow that ends at an ECS, EC2 or Lambda target notes that downstream calls and datastores past it are not collected. Entering a path follows only the API Gateway routes that path selects instead of lighting every integration, including routes to an unresolved backend. Because the request method is unknown, every method's route is followed: a full match first, then a greedy `{proxy+}` route, then `$default`. A path no route matches, a route whose integration is not drawn, a WebSocket API, a route key that cannot be read, or a path whose route depends on an API stage the inventory does not list stops the highlight at the API with a notice. Large inventories build the flow faster.

## [0.11.0] - 2026-11-26

The EC2 power-state and custom MCP attestation migrations carry the ledger label `2.0.0`. The trace provenance and service topology migrations carry `0.10.1`. Use the release commit and SQL checksums to identify these four migrations.

### Added

- Network topology page: `/topology/network` draws a configuration-based, cross-account network map from central inventory. The fleet view groups VPCs into account and region boxes and joins them through Transit Gateway attachments and VPC peering, matched by attachment or peering ID rather than CIDR. Peers outside the selected accounts appear as stubs. Selecting up to four VPCs opens an AWS-diagram-style detail view with AZ columns, public/private subnets and resource tiles. Inventory now also collects TGW attachments, VPC peering connections and VPC endpoints, shown in the Network group. Fleet search and a connected-resources filter retain parent containers, counterpart context and source completeness notices; regional TGW hubs appear above VPC cards with connections behind resource labels.
- Deploy-time model provider: the optional `model_provider` Terraform variable selects the model family for chat, query generation, synthesis, routing and AI Diagnosis: `mixed` (default, unchanged), `bedrock_claude` (Claude only on Bedrock), `bedrock_openai` (GPT-6 Luna and GPT-6.1 Terra only on Bedrock, no Claude fallback) or `anthropic_api` (Claude through the Anthropic API with a key stored in Secrets Manager). Bedrock model permissions shrink to the chosen family, and `anthropic_api` removes them and grants read access to that one secret only. Anthropic API usage is billed by Anthropic and does not appear on the AI usage/cost pages, which read Bedrock invocation logs; a rotated key is picked up without a redeploy.
- Chat connector auto-registration: with the optional `connector_target_sync_enabled` flag, adding a ClickHouse, Prometheus, Loki, Tempo or Mimir datasource registers that connector on its AgentCore gateway in the background, so chat can use it once the gateway finishes registering the target, without rerunning the AgentCore provisioner. This is ADR-023, an ADR-005 owner-override exception scoped to creating or updating this stack's own gateway targets. The worker first confirms the gateway belongs to this stack (its AgentCore role and IAM authentication), and a missing gateway fails the job visibly. It only creates or updates awsops's own gateway targets that point at this stack's connector functions, never deletes, and leaves a target owned by another stack untouched.
- Cross-account observability over PrivateLink: an optional `privatelink_endpoints` Terraform input creates interface endpoints, with a restricted security group, to ClickHouse, Prometheus, Loki, Tempo or Mimir endpoint services exposed by another AWS account, so the connector Lambdas reach them privately without peering or a public path. An optional `privatelink_zone_name` adds a private DNS zone with short, stable names such as `clickhouse.obs.awsops.internal`. The zone's CNAME records are a second step (`privatelink_zone_records_enabled`) once the provider accepts each connection. Per-endpoint `publish_dns` can defer a new record while preserving existing connections; optional dev CI additions merge new labels without rewriting protected tfvars. All of it defaults to off; the provider-side setup, acceptance and rollback are in the PrivateLink runbook.
- AI Diagnosis evidence-backed six-pillar review (default off): `diagnosis_evidence_loop_enabled` routes reports through bounded, read-only collection of inventory, graph, 14-day metric, measured-memory and Compute Optimizer evidence, reviews it per Well-Architected pillar and renders only evidence-checked facts locally. Analysis runs only on a supported Bedrock Claude diagnosis model under `mixed` or `bedrock_claude`; other providers get a `partial` report without model calls, and nothing is remediated. `diagnosis_network_evidence_enabled` adds Resolver query-log, Network Flow Monitor and RDS Proxy observations. Optional `diagnosis_managed_discovery_enabled` reads existing Application Signals dependencies; the private Omni adapter stays inactive until a read-only, per-space credential IAM boundary is verified, and Terraform rejects nonempty space maps. Service membership and DNS aliases remain configuration, and shared telemetry does not independently confirm instance-to-DB calls. Member accounts are read only through allowlisted `AWSopsReadOnlyRole` ARNs, sending the registered ExternalId. Direct member X-Ray/network-source gaps use `member_xray_network_sources_unsupported`, separately from managed Signals coverage. Capped, unconfirmed or failed evidence is reported as incomplete, missing or degraded rather than healthy. Completed HTTP response bodies retain EOF/content-length validation without resetting a released socket; six-pillar candidate-generation status and explicitly pre-review candidate counts are visible above the report; cross-pillar review may withhold those candidates, and unassessed sections are not shown as healthy. Findings cite the source with available regions, capture time, observation window and any stale-data flag. Sampled or explicitly incomplete evidence carries a “limited scope” label. The evidence appendix in the authenticated report and Markdown archive holds the full citation details, including evidence IDs, coverage qualifiers, account and resource references. Coverage lists are de-duplicated with a per-pillar table; summary and recommendation lines show localized pillar · severity labels with the checked explanation; the administrator intent-candidate panel follows the report. The account assessment covers all six pillars and puts resource names under their findings. A final editor drafts the assessment. A separate check verifies its paragraphs against the admitted findings, and detailed evidence is available in a collapsed appendix. The customer guide opens with a ranked risk and action brief, followed by current architecture, scoped relationships, verification steps and decision criteria for each assessed pillar. When available, the evidence-derived topic leads the list title. Service and source tags appear on the report detail. The browser previews the saved diagnosis and exports it as an offline HTML briefing or editable PowerPoint with VPC placement, sampled calls, metric comparisons and phased decisions. Partial editorial checks retain only accepted rewrites. Customer rankings exclude collection-only gaps and withheld prose; detailed collection diagnostics remain in the Markdown archive and the expandable evidence section.
- Topology discovery from ENIs and database endpoints: inventory now collects network interfaces, RDS/Aurora clusters and RDS Proxies (Network and Storage & DB groups). A load-balancer IP target that is neither an EKS pod nor an ECS task resolves to the synced resource owning that IP's network interface: a load balancer (matched by its ARN, and the request-flow chain continues into that load balancer), Lambda function (marked inferred, because one interface can serve several functions), VPC endpoint, NAT gateway, the instance for its primary IP, or an RDS instance or cluster inferred from VPC and Availability Zone placement and marked inferred. Secondary instance IPs such as VPC CNI pod IPs, RDS interfaces shared with an RDS Proxy subnet, an IP claimed by two different interfaces and owners missing from inventory stay unresolved with a stated reason; the same interface seen under several accounts of a shared VPC counts once when its copies agree. Trace database hosts now bind to Aurora writer, reader and custom endpoints and to RDS Proxy endpoints in addition to instance endpoints. In the saved request-flow and infrastructure graphs these sources only add detail and never change collection status or freshness: one that is missing, failed, stale or cut by the snapshot row limit is left out, along with every inference it guards (RDS placement needs complete RDS instance and RDS Proxy reads). The live request-flow page reads network interfaces in full pages, uses only reads from a succeeded sync and does not read RDS sources, so an RDS-owned IP target stays unresolved there and RDS placement inference is left to the saved graph. Network interface data keeps only private addresses. Placement-inferred owners are not used as identity evidence by the Service + Network view, and network interfaces do not count toward dashboard fleet totals, are never a Core Resources chip in the resource trend; they are charted in the default-hidden Other Resources group. The new collection uses the existing read permissions; the inventory sync Lambda that runs it is updated by the reviewed Terraform plan.
- Topology navigation: the sidebar's Topology entry expands to Site flow, Infra layout, Network topology and Service map, and opens automatically on any topology page, so the infrastructure layout graph and service map no longer require the small in-page buttons. Large request-flow and infrastructure maps start with entry-point or VPC selection. The default infrastructure placement graph filters by VPC, subnet and resource kind and displays readable pages with optional security-group edges; service maps focus on a two-hop service path with optional workload context and explicit full-map access. Search, responsive fitting and source-count disclosure retain scoped identities and collection warnings; shared gateways or databases do not expand unrelated sibling paths. A gated unified service lens reads a pinned Aurora projection and shows its source clocks, measurement populations and gaps. Before the next Web release, even with the pilot off, apply the standalone service_topology migration. It adds topology_source_batches, service_topology_snapshots/entities/relations/heads, their SQL reader views, the service_topology_read function and the dedicated awsops_topology_reader role.
- User guide: `docs-site/` is published as this repository's GitHub Pages site (deployed automatically on pushes to `dev`, or manually via workflow dispatch), retargeted from the previous personal-domain deployment — site URL, navigation/landing GitHub links, robots.txt sitemap and alert runbook cross-references now point at this repository, and the previous dashboard link and personal analytics tracker are removed.
- Kubernetes service graph: the Infra layout page's K8s view (`/topology/infra?view=k8s`) now draws a Kiali-style, namespace-grouped graph of Ingress gateways, Services and managed datastores instead of the Ingress → Service → Pod → Node columns. Edges carry their evidence: solid lines are calls observed in traces, dashed lines are datastore links inferred from Pod environment variables and ConfigMaps, and thin lines are Ingress/Service routing. The new read-only `GET /api/eks/[cluster]/db-refs` route extracts only managed-database hostnames (RDS/Aurora, ElastiCache, OpenSearch, MSK) on the server and matches them to synced RDS, RDS Proxy, OpenSearch and ElastiCache cache-node and replication-group (primary and reader) endpoints; ConfigMap and env values are discarded, Secrets are never read and only the names of referenced Secrets are shown. A datastore is linked to an inventory resource only when that inventory type's latest sync completed successfully, stayed unchanged during the read and was read within its page limit; otherwise it stays an unmatched host name and the page shows a notice. Trace-observed calls appear for clusters of every registered account, host and member alike, when the cluster name is unique across a completely read fleet-wide cluster listing and the service snapshot is read in full; a cluster whose name also exists in another account or region, or a partial listing, shows a notice and draws none, and a partially read snapshot draws none and the page says how many records it could not inspect. Route 53 alias and CNAME records link to the Ingress or LoadBalancer Service gateway whose load-balancer hostname they target exactly. A Route 53 read that reaches its record limit or fails shows a notice instead of silently dropping DNS links. System namespaces are hidden by default, namespaces start collapsed above 40 Services, and Pods and Nodes open only in the Service detail panel. MSK hosts and ElastiCache configuration endpoints stay unresolved host names because inventory stores no endpoint for them. Inside a namespace box, Services follow their call direction when the namespace's call graph is small enough; otherwise, and for Services without calls inside the namespace, they are packed in a compact grid.
- Site flow: `/topology` opens on the site view (`?view=site` is an alias; the previous request flow graph moved to `?view=flow`, and older links carrying flow-graph-only parameters such as the cluster filter still open it), which picks a domain and draws its request flow as a clustered graph — DNS, CloudFront behaviors, load balancers and listener rules, target groups, EKS workloads (including clusters in other registered accounts), trace-observed service calls and datastores. Entering a path highlights its branch and continues past the gateway through trace-observed route templates (last 60 minutes) to downstream services, and the last service's datastores; a route with no downstream call can also be an uninstrumented or messaging hop. A page path served from a static origin is linked to the API route whose route template matches it by name, marked as inferred (dashed), and a highlighted group or edge that is only partly inferred has a dashed highlight. Any hop that cannot be decided is disclosed as a notice instead of drawn, and Refresh reads all evidence again (route aggregates may be reused for up to a minute). While a domain's flow is on screen, the AI chat's built-in agents answer with that flow as context (custom agents do not receive it): it is sent with your question as on-screen data (not as an instruction to the AI), is not saved in the conversation history, and the chat shows a note while it is attached.

### Changed

- AI workspace sidebars: the assistant conversation list and diagnosis settings/report list can be resized from 192–384px or hidden, with browser-local width and visibility preferences. Diagnosis reports and the sidebar scroll independently, table-of-contents navigation stays within the report, and smaller screens use a sidebar overlay.
- Service map from complete trace counts: ClickHouse trace sources using the standard OTel exporter table now count service calls, database access, workloads and messaging across the whole one-hour window with bounded read-only aggregate queries (two, plus a third for span links when the table has them), instead of joining the newest 1,000 spans, so low-volume calls and databases no longer drop out and calls whose parent fell outside the sample no longer show as orphans. If an aggregate query fails, that rebuild falls back to the newest-span sample and is marked partial. Custom or generated ClickHouse queries and Tempo keep span sampling. The node cap keeps each kept database, queue or workload together with its caller. Prometheus/Mimir service-graph metrics add service-to-service calls only: rows Tempo marks as database, queue or uninstrumented-peer connections no longer appear as same-named services. Rebuild the datasource graph catalog (`datasource_index`) to pick up the new metric query. Explicit AgentCore runtime ARNs and model/provider attributes now produce scoped runtime and requested-model observations, including isolated client spans and aggregate rows. Runtime/model cards disclose unverified telemetry identity and never link a claim into AWS inventory.
- Assistant time-series tables: completed answers can show line or bar charts from explicit time and numeric metric columns, with separate scales for each metric and the original table retained. Missing samples and partial-row time labels remain intact; streaming, non-time tables, IDs, malformed values and text bars are never inferred as numeric metrics.
- Web framework and runtime refresh: Next.js 16.4.5, React 19.3.1 and Node 26.13.0 retain authentication, ownership checks and standalone deployment; the request body guard uses the Next.js proxy convention. Refresh JavaScript/Python dependencies and AgentCore SDKs with compatibility pins, Terraform 1.17.1/provider locks, and Python 3.14 Lambda/container runtimes. The documentation guide builds and deploys on Node 26 with refreshed documentation security dependencies and Mermaid 12, preserving all four locales. Preserve gateway authentication, feature gates and release safeguards.
- EKS member onboarding: the member cluster guide is now two owner commands — an Access Entry for the registered member read role and a cluster-scoped `AmazonEKSViewPolicy` association — with no Kubernetes group, kubeconfig, kubectl or RBAC step; View never reads Kubernetes Secrets, and the guide tells owners to remove any existing `AmazonEKSAdminViewPolicy`. Because View cannot list nodes, member node lists come from read-only EC2/node-group APIs through the same role and are labeled as an EC2/node-group view (no kubelet status, instance-type capacity as allocatable, no Fargate nodes); their Ready count shows as "EC2 running N · Ready unknown" and they are left out of reserved-% figures; a failed node read no longer marks the whole cluster unreachable. When an administrator opens EKS, member clusters whose Access Entry is verified are listed first in an "Access Entry verified" callout with a one-click [조회 등록] button; nothing is registered until the administrator clicks it (an app registration record only; AWSops creates no AWS or Kubernetes permissions), and an unregistered cluster stays unregistered. In diagnosis, the Kubernetes map and the node drilldown, EC2/node-group nodes read as "EC2 running · Ready unknown" with Pressure, Allocatable and Reserved shown as unknown instead of as unhealthy or fully allocatable. Entries created from the earlier guide keep working.
- Bedrock models: chat answers with OpenAI GPT-6 Luna (without explicit Bedrock cache points, which GPT models reject); Explore "AI generate" writes queries with GPT-6.1 Terra and retries on Claude Sonnet 5.5 when Terra fails or its draft fails validation; primary, corrections and fallback share a 55-second request deadline with SDK cancellation; AI Diagnosis, routing, synthesis and the background workers move to Claude Sonnet 5.5, Opus 5.5 (AI Diagnosis Deep tier option) and Haiku 5.5. These models reject `temperature`, so requests no longer send it. Haiku calls and Sonnet calls with fixed output caps run without extended thinking so existing budgets still fit; Opus 5.5, which always thinks, gets extra output headroom for Deep report sections and invariant proposals. The web task now always holds a grant for its direct query-generation and assistant models (Terra, Sonnet 5.5, Haiku 5.5), so "AI generate" and the product-help assistant no longer fail with AccessDenied when hybrid routing is off; the chat runtime role additionally allows GPT-6 Luna. With `model_provider = mixed`, the Terraform variable `agentcore_chat_model_id = "global.anthropic.claude-sonnet-5-5"` rolls chat back to Sonnet 5.5 on every provisioning run, and the chat footer shows a model only when the answer carries its model provenance.
- PR review uses the official Claude Code Action on Amazon Bedrock. It reviews the current commit in bounded jobs and links findings from the required check. Missing coverage and blocking findings stop the merge.

### Fixed

- Korean/CJK text input: pressing Enter to confirm an IME composition no longer sends the chat message, runs the data source query or AI query generation, adds a diagnosis tag or subscriber, picks the first topology search match, or activates the command palette selection.
- Topology K8s map: follows the shared account/region selector and lists connected clusters from every registered account in scope, not only the host account. Member clusters are selected and read by their full EKS ARN through the member read role, labeled with account and region, so a shared cluster name never shows another account's data; partially failed or capped cluster listings and rejected scopes are shown instead of an apparently complete list.
- AgentCore cross-account reads: the new optional `agent_external_id` Terraform input sends the target account's ExternalId from the AgentCore tool Lambdas, and the target-account role template has an optional `AgentLambdaRoleArn` trust statement under the same ExternalId condition. Together they let chat tools such as ENI, security group and route lookups assume an onboarded account's read-only role instead of failing with `AccessDenied`. The value is shared by every target, so it works for targets whose trust uses that ExternalId. Unset, nothing changes.
- Graph refresh after a web restart: when a rebuild finds an inventory collection still in progress, the background graph timer retries every two minutes until the collection finishes (bounded by the collector's seven-minute limit) instead of keeping the previous request-flow, infrastructure and service-map graphs until the timing happens to shift, which could last indefinitely after a restart.
- Native observability connectors: connection tests verify bounded query access instead of public health endpoints. Explicit instance reads require ID-bound credentials; migrated defaults must be backfilled through the administrator save flow before rollout. Prometheus and Mimir default to a 10-second execution ceiling, configurable per datasource and tightened by Explore; provider response bytes and body reads are bounded. Valid short Jaeger trace IDs are retained, and local loss, search saturation and unknown results carry distinct completeness evidence.
- Security scanning hardening: deployment workflows select only explicit preview secrets; chat history deletion hides internal errors and session IDs always use cryptographic randomness. The configurator escapes literal HCL strings, screenshot login requires exact configured origins and valid TLS, presenter titles retain text semantics, datasource hostname classification checks the AWS DNS suffix including root-dot and China-partition forms, and rotation diagnostics omit unrelated secret identifiers.
- AgentCore Gateway inbound authentication: the provisioner creates every section gateway with IAM (SigV4) inbound authentication instead of none. Because a gateway's authorizer type cannot be changed after creation, `make agentcore` fails on any existing gateway that still accepts unauthenticated calls, and the AgentCore reference documents the operator replacement procedure.
- AI chat grounding: the chat agent is told the current time, the account and region its tools read, and how to treat capped, unfinished or failed results. Capped AWS list results report how many items were returned and found and whether more exist, a list is called complete only when its tool says so, and a successful empty result is reported as empty. Unfinished or failed Logs Insights queries, AWS-capped route searches, ECS lists with failed descriptions, unreadable serverless-cache listings and Cost Explorer comparisons that stopped early are reported as incomplete or unknown rather than complete or empty. Synced-inventory answers state that they cover the host account and warn when another account was asked for; a requested account that is unregistered, disabled or unverifiable is named instead of silently falling back to the host account; an answer produced without live tools starts with a notice that it uses no real data; and long conversations send only the most recent turns that fit the request size. A follow-up question without a domain keyword ("why is that?", "more detail") stays with the section that answered the previous turn instead of falling back to the general Ops agent, while an explicit keyword, a pin or (with hybrid routing) a classifier choice still re-routes. Questions about a Korean "보안 그룹" (security group), an ENI, a network ACL or a route table go to the Network agent, which has the security-group, NACL and route tools, instead of the IAM-only Security agent, even when they mention a policy or permissions (a question about which IAM role can change a security group stays with Security), and questions that name an AWS resource ID or ARN route to the section that owns it unless they also name another area's subject (metrics, cost, an IAM role, a public-exposure or access question) or span several areas; this routing applies to every chat. Separately, with `chat_section_handoff_enabled` (default off), a built-in section agent that needs another section's read tools continues on that section's gateway in the same answer (at most two extra sections, no custom agents), and an answer that used more than one gateway shows a card listing them. On AgentCore agent answers, the agent is told which regions AWSops is configured to inventory for the target account (when that scope can be read; it is an AWSops setting, not which regions AWS has enabled), so it queries them and names the regions it checked rather than answering account-wide questions from one region. When a thread switches accounts, earlier turns are labelled with the account they were about (where that was recorded), so answers about one account are not presented as facts about another. Earlier answers in a thread also carry the names of the tools they called, so a follow-up turn re-checks them with the named tool instead of assuming they were invented. Long answers get an explicit output budget instead of the model default, so root-cause answers are no longer cut mid-sentence, and an answer that still stops early says whether it hit the length limit or lost the connection. Synced-inventory rows returned by the inventory query tool carry their region and, for EC2, instance id, type, power state and last state change (the reader view allowlists those payload keys; the last-change time is empty for running instances), so region-scoped and running/stopped questions use recorded values instead of resource-name prefixes or an "unknown" answer.
- AI Diagnosis root-cause grounding: every report section is told when the diagnosis ran, its scope and region, and each source's collection status and window, so a failed or empty source is reported as unavailable rather than healthy; Critical and Warning findings must name the target, the evidence field and value, a confirmed or suspected cause (or what data is missing), a read-only verification command or console path and operator-reviewed remediation steps with a confidence level, collected in one root-cause table per section with a larger output budget; Security Hub contributes up to 15 groups (by control or finding type, no resource identifiers) from the first 100 critical/high findings and says when more exist, X-Ray edges show their target service name for the reader (invariant verdicts are unchanged), and inventory samples name the types left unsampled by the size cap or a failed read; remediation stays a reviewed proposal, and a section that contains an `aws` command not provably read-only is flagged and degraded (a best-effort check of the common forms), and the render phase runs inside one wall-clock budget so a Bedrock stall degrades the remaining sections instead of killing the report job; a section cut off at the output limit is marked, and a cut-off, failed or empty model section makes the report partial, as do failed collectors and unexpected collection gaps, while normal sampling caps (a 100-finding Security Hub page, the inventory sample size) are disclosed to the model and listed as incomplete without changing the report status; failed section bodies omit provider exception details. A section that tags Critical or Warning findings but has no root-cause table is flagged and makes the report partial (the table heading is localized per report language, and may carry extra text around it); the coverage list names the gap behind each partial source; Security Hub's sampled findings are the highest-severity ones (or an explicitly tagged unsorted page if the sort is rejected); the service and operation of a mutating AWS CLI command are recognized regardless of letter case (the `aws` itself stays lowercase-only); retries never sleep past the render budget, and section output budgets are capped by `DIAGNOSIS_MAX_OUTPUT_TOKENS` for smaller-output models. A collection gap caused by a host-only source in a member-account report is attributed to the tool's scope limit, never to an assumed IAM permission shortfall. An optional, default-off evidence loop now separates six Well-Architected specialists from bounded discovery and cross-pillar review: same-span instance-to-DB pairs avoid service-name fanout, scoped 14-day metrics and guarded Compute Optimizer candidates support right sizing, and deterministic localized reports print admitted facts with visible unknowns and shared attempt/deadline allocations. The loop runs only on Bedrock Claude Sonnet/Opus 5.5; with the `bedrock_openai` or `anthropic_api` model provider it makes no model call and the report completes as partial with every pillar marked failed. Member reports never substitute host evidence; remediation remains a manual proposal. Discovery now preserves database/workload seeds and selected graph neighborhoods in dense fleets; uniquely scoped CWAgent memory samples qualify 14-day memory coverage, while absent or ambiguous measurements keep sizing blocked. A separate default-off network gate admits Resolver-associated, allowlisted DNS logs, partial NFM contributors and exact proxy/cluster configuration; DNS plus aggregate traffic supports a hypothesis rather than a successful database-call claim. Registered member metrics require an explicit role allowlist and verified assumed credentials. DNS/NFM web caches bound TTL, retained values and pending loads; an offline synthetic benchmark measures repeated-loader reduction without provisioning Neptune or ElastiCache.
- Session check on the SSE heartbeat: `/api/stream` now requires a signed-in session in the web BFF, like every other non-public API route, instead of relying only on the edge cookie check, and a test fails when an exported API handler skips session verification outside the documented exceptions (the edge-authenticated `/api/db` ping and the edge-public login, health and webhook routes), or when the edge public-path list and those exceptions disagree.
- Request flow: Route 53 alias records that point at an ALB or NLB through its `dualstack.` alias name now link to that load balancer on the request-flow page and in the saved request-flow graph instead of being left out.
- S3 bucket placement: S3 collectors enumerate all bounded pages and use ListBuckets region metadata when available, so a denied GetBucketLocation does not discard known bucket placement; inaccessible security attributes remain explicitly unknown and incomplete pagination still blocks publication.
- Topology placement identities: placement identities separate accounts and regions, account-union edges stay within their storage account, and ambiguous legacy resource links offer canonical choices instead of merging resources.
- Custom MCP governance: bundled connectors retain the shared Secrets Manager credential map, while administrator custom MCP uses per-row scoped secrets and version-bound read-only attestation behind a default-off activation gate. Custom MCP connections are pinned to the address set validated at connect time (original Host/SNI and certificate verification kept, redirects and proxies rejected), so a second hostname lookup can no longer redirect the connection.

## [0.10.1] - 2026-09-20

**Migration ledger note:** The features grouped in this release include eight migrations retaining checksum-immutable `-- since: 0.9.0` headers: `01M279W0J9HNG1QT0MAS60KV8K_topology_graph_collection_state.sql`, `01M27AQXZKQQ5J611R01BEFHPD_worker_jobs_lifecycle_timestamps.sql`, `01M27B0000C6QWJ50NRJ8YAH9D_trace_queue_claim_provenance.sql`, `01M2FV44NER7VC3CTX2ZMT9FZG_topology_inventory_evidence.sql`, `01M2GRW64VTMC9AC8M7T9MZKQ4_graph_attempt_disclosure.sql`, `01M2GTT5VHHH3TZ4PDJS99HWMJ_graph_read_indexes.sql`, `01M2HM8BR5ZC0JZWGQ9ZFV1WT2_graph_projection_parity.sql`, `01M2K0BTQ4P4QHHFHR44ZK1YW6_agent_tool_policy_history.sql`. Their declared ledger label remains `0.9.0` rather than the application version `0.10.1`; this is not evidence that those features shipped with the historical 0.9.0 release. FinOps retains the separately disclosed `0.8.0` labels. This is a focused example list, not an exhaustive migration inventory. Other retained labels include legacy `2.0.0`–`2.4.0` and the literal non-semver `2.x.0`; they are equally not application-release evidence. Header-less migrations use the apply-time `APP_VERSION` override or package-version fallback, so existing and fresh environments can record different labels for identical SQL. Existing ledger rows are not rewritten by a version bump. Audit a release using its Git tag/commit, migration files and checksums, not by filtering the ledger for `app_version = '0.10.1'`. Do not rewrite SQL headers or applied checksums to make the labels match.

### Added

- VPC connectivity: `/inventory/vpc` adds an on-demand, account/region-scoped peering and TGW attachment viewer with localized guidance, a section shortcut available during inventory loading or failure, and resource-graph navigation. A ReactFlow graph above the record lists draws active source–PCX–peer and source–TGW–peer paths with scoped identities, distinct unknown peers, clickable node/edge details and whole-path limits of 300 nodes/500 edges with visible omission counts. The `/topology/infra?view=vpc` tab loads inventory choices only until Fetch connections; qualified selection links and placement-node raw IDs query only after a unique match in the current inventory scope. The default placement view and its empty-state VPC-graph shortcut remain separate from live connection results, which are not persisted as graph edges. Retains pending and historical records with unknown peer details; labels active peerings and available attachments separately from records whose current connection is unconfirmed, and shows list arrows only for active peerings. TGW lists describe attachment records; only available attachments with associated route tables receive the associated-table label. Shows the VPC owner or unknown and separates shared-VPC/TGW visibility limits from failed or incomplete reads; either prevents a definitive no-connections claim. Operationally complete reads cache for four minutes even with visibility limits; incomplete reads are retried against AWS, with timestamps reflecting read completion. Picker and API share supported regions, disclose excluded choices and the 500-row cap, preserve selection across refreshes, and avoid empty-list claims after failed refreshes. Configuration does not prove reachability. Requires a reviewed saved-plan apply for the region-conditioned `ec2:DescribeVpcPeeringConnections` grant; reuses the existing TGW read permission.

- Account onboarding: entering an Account ID generates copyable AWS CLI commands and a self-contained, create-only role script with the live host role, an automatic ExternalId, optional CLI profile and wrong-account guard. Account-keyed drafts preserve ExternalIds across edits, omission toggles and browser-session reloads; omitting ExternalId requires a fresh choice after switching accounts or reopening the form. Existing stacks/roles cannot be overwritten; registered accounts retain their ExternalId and use connection tests. The page waits for the account lookup, guides CloudShell execution, distinguishes failed-stack recovery and web-role verification, preserves retry inputs, separates list-refresh failure from successful registration and displays host-only/reader limitations. Independent connection checks separate IAM verification from registration, with bounded STS stages, safe failure evidence, read-only troubleshooting commands and an AI assistant draft that excludes credentials and ExternalId values. Cross-account probes require an enabled registered or explicitly allowlisted target, including in legacy multi-account mode; server single-flight, a 60-second admission cooldown, bounded cancellable registry lookup and required immutable requesting-admin attribution protect the check endpoint. Registration failure guidance offers diagnostics only when the check is available; otherwise it points to read-only CLI and operator scope configuration. Applied account allowlists limit registration, and optional inventory-role trust uses the same ExternalId condition.

- Service + Network topology: `/topology?view=e2e` opts into configuration, saved service and NFM evidence while the default configuration view remains available. Host-only observations never overlay member/all-account configuration; inventory preserves account, region and global-resource selection and NFM/EKS use their configured regions. Explicit NFM queries preserve original cached windows, partial failures, unknown coverage and contributor caps with at most three concurrent categories and cancellation. Search, evidence filters and focus precede the 350-node/700-edge display limit. Source panels distinguish empty, failed, partial, stale, retained and unavailable evidence. Degraded metadata preserves usable graph rows while withholding completeness; scope-bound cluster links also reject stale filters restored by Back/Forward. The Context (cached configuration and traversed components) filter, namespace-qualified endpoint labels, incomplete-source notices and withheld-identity markers keep uncertainty visible; bounded details and category counts preserve capture-time qualifiers. Identity links require scoped endpoint and corroborated workload identities; monitor-name hints, service names and NAT aliases do not prove identity. Four-language guidance explains that unordered traversed context and independent observations do not prove one traced request or complete traffic coverage.
- Deployment dependency readiness: authenticated probes verify the actual web-role account and fresh AgentCore SSM reads, then require a nonce-bound runtime response proving curated inventory access, a known fresh CloudFront record and a bounded model call. With an explicit private runtime configuration, the smoke utility checks collection and owned Lambda/Fargate completion. Every dev Deploy Web release uses a private Terraform contract and restricted workload session, proves the receipt/ECR image before matching-source private migration, promotes that verified digest, then requires exact healthy ECS/image verification followed by controller-generated full runtime evidence including login/DB; health, login or enqueue acknowledgement alone cannot pass. Retained build receipts bind the successful producing job/attempt and survive deploy-only retries; `build=false` requires `image_build_run_id`. Explicit older-image rollback requires schema compatibility acknowledgement, skips DDL and retains the same mandatory verification. The controller synchronously collects every current catalog type with at most four collectors and uses authenticated ledger-only reads to require complete post-marker success, known counts and zero unknown attributes. Partial, failed, stale, missing or unknown evidence blocks the release. Finite shared deadlines, nonce-bound SSM/runtime/model proof and both owned Lambda/Fargate completions remain mandatory; a proven contention retry revalidates all types. Structured collection attempts and inventory quality retain gap diagnostics without exposing private payloads. Manual collect-runtime separates existing-web preparation from full verification. The billed probe is restricted to administrators or deployment-verifiers, with one in-flight call and a per-process cooldown. Readiness uses the dedicated CI_READINESS_ENABLED_DEV override, not the runtime profile: empty preserves explicit tfvars/default false and true/false explicitly opt in/out on dev. A reviewed apply with AgentCore enabled creates only deployment-verifiers; membership additionally requires create_demo_user. Group removal does not immediately revoke existing 12-hour ID-token claims. Disabled AgentCore sets a web-only blank runtime SSM path respected by the status BFF; the incident bridge remains unchanged. No administrator or IAM role is granted. Manual development audits separately report scoped runtime/collector status, schedule metrics and SQL-reader counts/timestamps under restricted sessions, without claiming full readiness or complete collection. Collector code verification uses the configured archive fingerprint, so stale provider observations do not reject a correct rollout or bless unconfigured code. Explicit full-dev readiness plans also publish a bounded advisory view of recognized changes without private plan values; unknown changes still require private inspection. The opt-in member profile pins at most five accounts and EC2/CloudFront reference resources to the reviewed plan. Terraform onboarding preflight admits an approved subset; release verification requires the exact enabled registry, zero unreachable-account counts and fresh references for every target alongside the existing host proof. The collector exposes account_reachability_scope; host-only and unmeasured reachability counts remain null rather than zero. SDK-backed host-only inventories retain their declared scope.

- Web database connection-phase diagnostics: failed physical connections log only the current phase and elapsed milestone timings across TCP, TLS, IAM token generation and PostgreSQL authentication, with required PostgreSQL/TLS regression coverage. Optional manual dev diagnostics add bounded IAM-auth and pressure metrics for the configured instance, ACU bounds and advisory server lifecycle text; empty reads remain distinct from failures, and individual-probe outcomes remain unknown.
- Deferred-DNS deployment: explicit same-branch/SHA saved plans preserve existing certificate ownership and service records, verify operator-selected or attached external certificates without account-wide selection, block all public/private DNS changes and routine validation-CNAME retirement, check ECR before builds, and share Host/SNI-preserving smoke tests before service DNS publication. Required development verification resolves effective credentials privately and requires successful Cognito login plus an authenticated database response. Authorized runtime activation checks the configured CI account, restricts private DNS to owned runtime resources, pins inventory/worker images and transports verified Lambda assets with the saved plan; these checks alone do not prove successful collection. Legacy encrypted-artifact inspection authenticates run/SHA and signed assets before protected rendering. Explicit plan/apply failures retain bounded encrypted tails with authenticated per-attempt recovery. Sealing uses stdin without plaintext staging; local ciphertext is deleted only after confirmed upload success. Child processes preserve AWS STS credentials while excluding GitHub command channels and Terraform logging/argument overrides; Linux cancellation forwards one graceful interrupt, escalates a second and stops Terraform on capture-parent death. Fixed audit categories and numeric action counts replace raw logs without changing command exits or apply gates. Manual saved plans now publish to private versioned SSE-KMS storage, replacing the encrypted handoff with a safe reference. Operator inspection uses IAM/KMS without the CI key; apply requires the reviewed plan hash and existing asset HMAC/source checks. Deploy Web uses the composed image-promotion entrypoint after readonly image and service preflight; it retains the validated project/digest and enforces retained receipts for reuse, migration evidence for current-source dev releases and schema acknowledgement for older-image rollback before publication.
- Private database migration runtime: verified RDS TLS, in-memory credentials, atomic one-shot empty-database initialization and immutable baseline/ULID checksums. Migration audit notices and repair guidance remain readable without exposing connection or credential errors. Failed reader-output lookup, enabled sync with a missing role, elevated reader attributes, and connection/cleanup errors block migration and deployment. Every web migration forces `AUTOMATIC_MIGRATION=1` and checks the complete pending set. A missing ledger fails before automatic initialization; empty-DB bootstrap, historical and unsupported SQL require reviewed standalone migration and reader sync first. Concurrent runners fail immediately while locks cover reader sync. Web release verification adds bounded transient-read retries and prompt terminal-rollout diagnostics without retrying writes.
  The manual Build Development Runtime Image (`build-runtime-images.yml`) workflow builds Steampipe/worker ARM64 images and verifies their digests for the full runtime plan. Verified exported image configurations and platform-specific upload support classic and containerd image stores; Steampipe uses a checksum-pinned portable ARM64 Python runtime without Bullseye package downloads.
  A default-off private development migration capability, invoked manually or by the guarded current-source web release, builds a reviewed ARM64 image, runs one private Fargate task and verifies the stopped task, image digest and successful exit. Development AgentCore requires applied `ci_migrations_enabled=true` (`CI_MIGRATIONS_ENABLED_DEV=true`) and reuses that private migration; migration/build/provisioning require the configured account secret and retain immutable ARM64 digest checks. Required backend-repository ECR scopes must be provisioned; dev uses separate verified build/provision phases with fresh sessions of the same role, aggregate deadlines inside each one-hour session, and no rebuild during digest-bound provisioning. Bounded catalog/status diagnostics preserve failure exit codes. Gateway role and Lambda ARN/credential/schema drift converge while preserving deployed auth/protocol, known IDs and baseline Runtime/teardown behavior. The operator-owned CI deployer requires `bedrock-agentcore:GetGateway`; typed validation/conflict/not-found diagnostics are safe, and API acceptance does not assert readiness. Host provisioning prepares a private Python 3.12 environment with hash-pinned SDK dependencies and verifies imports/service models before AWS setup or image work. Optional AgentCore smoke runs after provisioning: strict producer-backed readiness on dev, advisory compatibility elsewhere without a development-metadata prerequisite before provisioning.
- Async workload observations: ownership-scoped acceptance→first worker start→terminal timing and an optional completion objective over a selected window. Wait includes queue/scheduling and worker lifecycle includes retries; missing/inverted timestamps and truncated samples withhold unsupported timing or attainment. Existing deployments remain compatible before the additive migration, with new timing reported as unknown.

- Donut charts with $ values keep cents (2 fraction digits) in the center total, legend, and tooltip — whole-dollar rounding showed real sub-dollar spend as $0 beside a nonzero slice and disagreed with the adjacent 2dp KPI tiles; capped breakdowns disclose the cap in a card subtitle AND relabel the center figure honestly (e.g. the EC2 instance-types donut says 'Top-10 sum', not 합계 — the fleet total lives in the adjacent EC2 KPI tile).
- EKS Service Resources charts + node network rate view: the /eks/services fleet page gains v1's 'Service Resources' charts — top-15 'CPU per Service (millicores)' and 'Memory per Service (MiB)' bars computed by joining each Service's selector to its Running pods' scheduler-effective requests (max of app-container sum and init-container max, plus overhead — the same figure the node bars use) per (cluster, namespace) (request/reservation values, not live usage — stated in the caption; selectorless or zero-match services are excluded rather than charted as 0, and a cluster whose pods fetch failed is excluded by name in the caption, never silently zeroed); the node-detail ENI traffic tiles additionally show the average rate (B/s–MB/s, packets/s) under the cumulative values, computed over the newest COMPLETE hour bucket (a still-filling bucket divided by the full hour would understate the rate ~12× just past the hour; CloudWatch has no per-ENI dimension — the tiles stay honestly instance-level, both disclosed in the tooltip).
- Transit Gateway parity completion: the TGW list gains ASN/DNS columns (ASN was already synced and shows immediately; the DNS column and the detail panel's full option set — DNS/VPN ECMP/multicast/auto-accept/default association+propagation and their route-table ids — populate on the next sync after the sync-lambda redeploy, blank until then), and the attachments table gains an inline Options column (DNS/IPv6/appliance-mode) read from the per-region VPC-attachment describe — options exist only for VPC attachments (other types read '—', disclosed in the card subtitle), and a denied options describe degrades to missing options without hiding attachments or routes, disclosed per region in the card subtitle (never presented as 'not a VPC attachment'); the options describe follows pagination and EVERY incomplete-view path — a failed page (already-fetched pages are kept), a leftover page past the pagination cap, or a VPC row the response never returned (e.g. RAM-shared cross-account) — is disclosed as incomplete rather than reported as success. The web task role gains the single read-only ec2:DescribeTransitGatewayVpcAttachments action (terraform apply required), with a test pinning every TGW SDK command to its IAM grant.
- Account-scoped resource trend + derived security-count history: the daily inventory snapshot is now written per account (over the sync's trusted-account set — an unreachable account keeps its last same-day row, a reachable-but-empty account records a genuine 0), the trend API accepts the accounts scope (validated CSV; `__all__` resolves server-side to self + the enabled member accounts — never an unfiltered read, which would sum backfill 'aggregate' rows and offboarded-account history) and returns per-day PER-TYPE account coverage, and the home trend chart, delta table, 7d net change, and cost-impact estimate all follow the account selector — the guards additionally require each compared type's coverage to equal the scope that type can ever reach (host-only SDK-collected types like S3 check against the host account; everything else against the full resolved scope — the sync runs per type, so an account can be silent for one type's run only, even on both compared days), so a silent (account, type) day — or the deploy boundary, before per-account history exists — renders '—' in the KPI and delta table, hides the cost-impact panel, and draws as a line gap in the chart (with a disclosure caption) instead of a fabricated fleet change; a CSV selection narrowed by dropped ids, or the all-accounts fallback when the accounts registry is unreadable, is disclosed under the chart, and the cost-impact panel hides whenever its own fetch degraded or resolved a different scope than the chart's (per-account history accrues from this deploy; snapshots still carry no region dimension, so a narrowed region scope keeps hiding the trend-derived KPIs). The sync also historizes three derived security series — Public S3 Buckets, Open Security Groups, Unencrypted EBS — by counting the just-synced inventory with the Security page's own predicates (lockstep-guarded), shown as delta rows and as the chart's own default-hidden Security-series toggle group (appended after the top real types so they are always reachable) but excluded from the day's total to avoid double-counting; EKS/K8s counts are deliberately not historized (v2 has no batch K8s collection — EKS reads are live on-request; ECS tasks/services already trend as their own synced types).
- Inventory/datasources i18n completion: the generic inventory pages (CloudFront/DynamoDB/WAF and every other type) and the datasources hub (form, tab, card dashboard, Explore, log view) now translate their Korean UI strings into en/zh/ja — 17 unregistered literals, the dynamic card/note catalogs (card_catalog titles, datasource-render result notes), the log-view caption pattern, and the donut/chart title patterns were registered; donut titles are composed fully in Korean so one tt() pass translates them (pre-translating the sample suffix produced untranslatable mixed strings); the two English action buttons (Add datasource / Test connection) are localized. A ratchet test pins the static-literal coverage on those surfaces (dynamic strings are covered by the registered catalogs and RULES — the test is a regression guard, not a completeness proof). Column/spec labels deliberately stay English.
- Full-fleet aggregates past the 500-row cap: capped inventory pages fetch server-side GROUP BYs (state tiles, distribution donuts, state-filter and facet dropdown options, and the exact total) over the WHOLE scoped fleet — v1 ran its aggregation SQL fleet-wide, and the v2 sample-based counts were silently inaccurate above 500 resources. Coverage is per-dimension: dimensions whose values are client-derived (lambda's runtime and dynamodb's billing donuts, ecs_task cluster/cpu/memory facets, opensearch's encryption-status donut, msk's kafka-version facet) stay sample-based, and an option list with 50+ distinct values falls back to the sample — every sample-based donut now discloses itself with the '(표본 기준)' qualifier (previously unlabeled). Full-fleet donut 'Other' buckets are computed against the fleet total, so they sum correctly regardless of the server's bucket cap. One aggregation call replaces the previous true-total summary call; the table, Top-N bars, and highlight cards deliberately stay sample-based.
- Per-datasource connection settings: the datasource form gains a Settings section — an upstream query timeout (seconds 1–60, default 10; forwarded as the Prometheus/Mimir API timeout param capped under the connector's HTTP timeout, and as ClickHouse max_execution_time) and a ClickHouse default database (identifier-only, validated on both the web tier and the connector before any HTTP call) — persisted per instance — the ClickHouse bound is the CEILING on every path (Explore, service graph, agent/worker — callers can only tighten it; default 10s, connector HTTP timeout aligned above it) while the Prometheus/Mimir bound applies on the Explore path capped at 10s, and the database rejects system/information_schema on both validation layers; v1's result-cache TTL is deliberately not ported (the v2 query path is uncached by design) and the timeout unit changed from ms to seconds, both disclosed in the guide. ClickHouse settings of 56–60s have an effective 55s ceiling under the Lambda wall limit; the guide distinguishes stored values from effective limits.
- Unified ECS overview page (/inventory/ecs, 'ECS Overview' in the sidebar's ECS subgroup): v1's one-screen posture restored — a summary KPI band (cluster/service counts from the loaded pages ['+' at the 500 cap], task count from the shared summary, and a tasks-below-desired attention tile aggregated only over an untruncated service page — a sample never presents a fleet total), plus the clusters and services tables stacked on one screen; each table links to its full type page for search/facets/detail (the overview is a read-only glance layer), labels a >=500-row page as a sample, shows a stale-data caption under a failed sync, and reads 'not collected yet' pre-sync instead of a fabricated empty fleet.
- Dashboard on-demand sync: the header gains an admin-only 'Sync all' action that dispatches one all-types inventory sync (async batch semantics disclosed in place — a queued acknowledgement [enqueue only, not a completion guarantee; already-running types are skipped], admin-only and sync-disabled states rendered distinctly from transient failures; data lands via the normal Refresh minutes later, no optimistic mutation).
- S3 security drill-downs: the S3 page gains v1's Bucket Map by Region (block tiles colored Public=red > Versioned=green > Standard=cyan with an explicit Unknown=gray — a bucket whose policy flag is unknown stays Unknown even when versioning is known (a denied policy lookup must not paint a reassuring color), never a confident Standard; block click opens the detail panel; sample-labeled past the 500-row cap), and the bucket detail gains an 'IAM Roles with S3 Access' section (ADMIN-ONLY — non-admins see a permission note; roles whose newly synced attached AWS-managed policies match the checked set [AmazonS3*/AdministratorAccess/PowerUserAccess/ReadOnlyAccess incl. job-function paths — other policies can also grant S3, so the empty state is matched-set-framed], max 30; the last sync run's status gates every conclusion — a failed/partial run shows a stale-data banner and the empty state is only conclusive under a succeeded run within 24h on an untruncated page (a data-as-of timestamp rides the footer); a 500-row sample is labeled; inline/bucket-policy access is explicitly out of scope, and pre-sync rows show a 'not synced' note rather than an empty all-clear — visible after a terraform apply + the next sync; note: a failed policy-list hydrate — an SCP block, or a fleet whose aggregate role count exceeds the sync's rate-limit budget — retries without the optional attached-policy column (other hydrates remain and may still fail) a successful fallback refreshes base iam_role rows and only this section shows 'not synced' (the run reports degraded freshness so readers see the blind spot); the whole-run last-good freeze on this path requires the base query to also fail — the final run status otherwise follows the normal sync lifecycle — the ADR-010 amendment's disclosed semantics).
- Grouped cost charts: the ECS Tasks page gains v1's Cost by Service chart (CPU vs Memory daily-cost split per cluster-scoped service from the shared estimator constants — FARGATE tasks only, top 10, sample-labeled past the 500-row cap; EC2 tasks are excluded [no estimate] and serviceless tasks are excluded [nothing to group under]; both $ series share ONE scale so the CPU-vs-Memory comparison stays real), and the EKS container-cost page gains the Node Daily Cost + Pod Count chart (from the page's own OpenCost node allocation + pods list, no new fetch, cost-desc sorted; Top 15 by cost with a counted title; a cluster with ANY unattributed pod renders '—' pod values on its nodes — a shown count could undercount, so it is never a confident number under incomplete attribution) — on a new multi-series grouped-bar primitive whose per-series scaling replaces v1's dual axis for MIXED-unit series only (value labels carry the real numbers/units, and a null value renders '—' with an empty track).
- Detail drill-down quick wins: the Bedrock model detail panel gains per-model Invocations / Token time-series charts over the selected range (the API now preserves per-model series instead of discarding them into the fleet sum; an empty series reads 'no time-series data'), the ElastiCache detail chains each attached security group to its inbound rules (the RDS drill-down section/route reused — synced inventory only, no live AWS call, unsynced SGs read 'not synced'), and the EBS volume detail gains live measured metrics (Read/Write IOPS via period-sum conversion, Queue Length, Burst Balance — latest values + 1-hour sparklines on the shared live-metric contract).
- WAF/EKS quick wins: two new synced inventory types — WAF Rule Groups (scope donut, WCU capacity bar) and WAF IP Sets (IPv4/IPv6 distribution, address counts; an absent addresses field reads unknown, never 0) — joining the Security group overview's per-type count tiles (v1's three-KPI waf page maps to the group overview + dedicated type pages; visible after a terraform apply + the next sync); the EKS container-cost page's remaining hardcoded Korean strings now translate (4-language registration for the title/subtitle/estimate banner/empty states/search placeholder); and the EKS nodes fleet's Total Memory tile gains an allocatable + reserved% hint (omitted when allocatable is unreported).
- Drill-down/onboarding quick wins: the S3 bucket detail gains a Tags section (per-bucket tags newly synced — a bucket with no tags reads '—', an access-denied bucket shows nothing; visible after a terraform apply [new read-only IAM grant + sync-lambda zip] and the next sync), the EKS node drilldown's pods table gains Pod IP and Service Account columns ('-' when unknown), and the /eks page shows a no-access banner when clusters are registered but zero live K8s data is reachable — with the raw per-cluster failure reason and a locale-aware link to the docs-site EKS overview guide.
- Compliance completion email: when a benchmark run successfully completes, a best-effort SNS email goes out with the benchmark name, scope, total/passed/failed counts, pass rate, and a /compliance link — reusing the AI-diagnosis notification topic, flag, and admin pause switch (paused or unconfigured ⇒ silently skipped; a mail failure never affects the run), limited to one mail per benchmark per 60 minutes (re-runs don't re-blast subscribers), with a durable per-run delivery record (a new compliance_runs notified_at/notify_outcome migration, agent read view re-projected; recorded as a dated ADR-013 amendment).
- ECS Tasks page: a collapsible Cost Calculation Basis panel documents the Daily $/Monthly estimates — the Fargate unit-price table and formula rendered from the SAME constants the estimator computes with (the deriver now imports the shared cost-basis source), a worked example, and caveats (Fargate launch type only, ephemeral storage not priced, static prices, ×30 monthly).
- Home dashboard: a Monthly Cost Impact (est.) DIVERGING BAR chart (signed bars around a shared zero axis — increase on the warm pole, decrease on the positive pole, symmetric scaling, the 30d count delta as a muted sub-figure — shown inline on wide screens and as a visible second line on small ones (a title tooltip never surfaces on touch); a non-finite value renders '—', never a fabricated $0; the pole pair's colorblind safety was validated — CVD ΔE 13.9 light / 12.2 dark, ≥ the 8 target — and every bar carries a visible signed label) — 30-day resource-count change × a static per-type unit-cost heuristic, sorted by |impact| (top 8), explicitly labeled as a heuristic rather than billing data; fed by its own fixed 35-day account-scoped trend fetch (visible on the default view), including fully-removed types' savings, hidden when the latest snapshot is stale, when the REGION scope is narrowed (snapshots carry no region dimension; a narrowed account scope now prices that account's own deltas), or when the latest day is missing a weighted type the baseline has (a partial sync fan-out), and excluding no-baseline/no-weight types rather than showing $0.
- Chart quick wins (compliance/S3/subnets): the Compliance page gains v1's Alarms by Section bar chart (alarm counts per section from the same client rollup the pass-rate list uses; zero-alarm sections get no bar, an all-clear run omits the chart), the S3 page gains a Security Status flag-bar chart (bucket counts per Policy Private/Policy Public/Versioned/Logging flag via a new generic independent-flag spec option — the Policy bars measure bucket-policy status only, not the Security page's full exposure predicate; a bucket with no policy counts as Policy Private (both S3 inventory types now share this semantic), an unknown (access-denied) bucket counts into neither side, and until the newly synced bucket-policy public flag lands after the next sync the Policy bars are hidden rather than rendered as a fabricated 0/0), and the Subnets page gains a Subnets-per-VPC count bar.
- Security/topology quick wins: the Security page gains v1's Security Issues Summary bar chart (one bar per issue class — the four checks by finding count plus CVE Critical/High summed from the ECR scan details; zero bars are filtered and an all-zero chart is omitted) and an explicit loading line on first fetch (no more zero-valued tiles/empty charts posing as an all-clear before data arrives); the request-flow topology page gains a kind/health color legend (chips for the kinds and target-health states present in the loaded graph, theme-aware), and the infra/K8s map legend now also explains the card status dots (ok/warn/bad/neutral).
- Chart quick wins: the ElastiCache page renders v1's Node Type Distribution count bar in the chart band alongside the engine donut (a new generic count-distribution spec option), and the OpenSearch page's second donut becomes the derived Encryption Status (Full/Partial/No, semantic colors; a domain with an unknown side is excluded rather than counted as unencrypted).
- Detail/column quick wins: the IAM roles table gains a Description column, the Lambda table gains a human-readable Code Size column (the detail panel shows the readable value instead of raw bytes), the Lambda detail gains a per-layer name:version list and a Network section with an explicit 'Not in VPC' state, and the WAF detail shows the default action as Allow/Block ahead of the raw JSON.
- EKS cost page: a collapsible Cost Calculation Basis panel — the OpenCost-vs-estimate method table (5 cost items), the estimate formula rendered from the SAME unit constants the estimator computes with (single source — the documented numbers can never drift), a worked example, and the caveats (Fargate-style rates, no Spot/RI discounts, requests ≠ usage, network/PV/GPU only with OpenCost).
- Cost page quick wins: Daily Average and Last Month KPI tiles plus an 'N services increasing >20%' subtext on the Services tile; a neutral no-data banner (with an on-demand availability check; the Cost Explorer onboarding hint renders only for the host account after a confirmed 'not enabled' verdict) when the load succeeds with zero data (enable it in the Billing console — up to 24h until data appears); and the service table gains DAY-NORMALIZED threshold-colored change cells (>20% red, >0 orange, <0 green; no-baseline rows read '—' and sort last) and share mini bars with real numeric sorting — the table also picks up the shared metric-table chrome (search box, shown/total counter, problems-only toggle) and switches from mobile cards to horizontal scroll.
- Detail-panel rendering quick wins: EBS attachments flag DeleteOnTermination when set (the volume dies with the instance), the EBS detail gains an encryption verdict banner (green with the KMS key / red with the encrypted-copy recommendation; unknown shows nothing) plus a snapshot-qualified idle-volume cost hint for volumes detached at the last sync, and ECS cluster settings render as label–value rows instead of a raw JSON block.
- Inventory quick wins: the CloudFront table gains a Name column (tag-derived), the CloudTrail table gains a Last Delivery (UTC) column (the most recent SUCCESSFUL delivery — the failure signal is the detail panel's delivery error) and its detail panel gains the CloudWatch Logs role plus the CloudWatch Logs / digest delivery timestamps-and-errors and stop-logging time (visible after the next sync run), and the ECR table gains an Encryption column (the type rendered as-is: AES256/KMS/KMS_DSSE etc.).
- Materialized topology evidence: bounded inventory snapshots, atomic per-account flow/infra publication and host-scoped trace publication preserve the saved graph on failed or unavailable collection, include member-source failures, and report published/degraded, retained or skipped outcomes. Successful fleet-count proof is reused per class/pass and invalidated by ledger changes; transient proof failures remain retryable for later accounts, and truncated source counts stay unknown. Reads and rebuilds share admission to reserve an auth connection; first collections never claim nonexistent saved graphs. Trace infra-read contention skips replacement, registry failures record retained error attempts, and graph collection status preserves nonempty source evidence even when no nodes are derived. Actual ElastiCache security-group identities contribute placement edges. Infra/resource pages show collection status, confirmed-empty states and collapsible source details while preserving canvas space. Flow and infra input use the fixed 8,192-row ceiling without relaxing transfer, graph or source-proof limits. Flow failures retain outcome summaries and do not suppress infra; infra always selects self; complete host context supports normal trace, while published stale/degraded host context permits only telemetry-derived partial trace without infra correlation. Other bad host outcomes retain trace; member gaps still make the overall run incomplete or failed. The rebuild CLI exits 0 for clean publication, 2 for incomplete publication and 1 for failures; web and reader freshness use the same configuration. `get_topology` selects canonical or unambiguous raw node IDs before response caps and reports selection, truncation and saved collection evidence. Optional null IDs keep whole-graph reads, node-cap edge omissions are disclosed, and the existing gated RCA consumer preserves scoped selection and coverage metadata. Optional `CI_GRAPH_REBUILD_INTERVAL_MINS_DEV` accepts 0–1440 only for full dev plans with the read-only runtime profile; omission preserves tfvars/default 0 without editing `TF_TFVARS_DEV`. A reviewed saved-plan apply can opt into 15-minute collection, keeping the initial 60-second attempt, source freshness limits and application-only graph writes. Placement collection does not persist live VPC peering/TGW relationships, and source integration does not establish timer activation.
- AI diagnosis: an admin pause switch for the report/digest emails (one Aurora settings row — pausing needs no deploy; reports completed while a pause spans a digest run are dropped from email exactly like when no topic is configured, and a settings-read failure fails open to publishing), and a printable report view (new-tab white A4 page with a cover block, numbered anchor TOC, per-section page breaks, and Print/Close buttons) alongside the existing PDF export. A synthetic-case evaluation CLI measures evidence grounding, abstention, coverage, latency and known cost; model execution is opt-in and synthetic results are not production accuracy.
- Resource-tile micro-stat sublines (the /inventory/g category pages AND the dashboard-home tiles, rendered from one shared map so the two surfaces cannot drift): per-type state decompositions — EC2 running/stopped, Lambda runtimes (container-image functions count as 'custom') and >300s timeouts, EBS total GiB and unencrypted, RDS Multi-AZ/unencrypted, ECR scan-on-push/immutable, S3 public/versioning-off, IAM no-MFA, SG open-ingress, CloudFront enabled, VPC subnet·NAT·TGW composition, plus ECS services/tasks and WAF rule-groups/IP-sets cross-counts; the dashboard EKS tile adds a live ready-nodes/pods/deploys subline shown only for an explicit single account and region when discovery is complete, every registered cluster answered, and unique cluster names and account/region provenance match the headline source (partial or mismatched populations do not produce a confident decomposition) — all computed from the existing summary aggregation and fleet read (no new AWS calls); sublines and the health verdict are hidden, never zeroed, while loading OR when the aggregation fails.
- Compliance control detail: the slide-over now shows the control's description (the recommendation rationale) alongside Status/Reason/Resource — collected per control on new runs; rows from older runs read '—' rather than a fabricated rationale.
- EKS overview: a collapsible cluster/VPC facet filter — multi-select cluster and VPC chips (VPC chips carry their cluster counts), an active-filter badge, Clear all, and a filtered/total counter — narrowing the cluster cards and the fleet panels below. Account and region changes refresh EKS lists and fleet data without retaining responses from a previous selection. Cross-account registration verifies the selected cluster, preserves its account/region identity through subsequent reads, and keeps same-named clusters separate; existing host registrations remain compatible. Bounded enumeration reports partial failures and truncation instead of silently substituting host-account results. The discovery envelope reports `region` only for one query target; NFM pod transfer remains unavailable for member/nondefault-region clusters. Default member Kubernetes tokens and Access Entry checks use the registered member role, isolating host credentials; existing host-principal entries on member clusters need the corresponding member-role setup. Shared member onboarding uses View plus node-only read RBAC, not Secrets-readable AdminView; admin cleanup of stored registrations/auth remains available after member offboarding.
- EKS nodes fleet page: per-node 3-segment capacity bars (Requested / Available / System-Reserved) for CPU and memory with 'avail X | rsv Y' captions; scheduler-requested totals come from a per-cluster pods read, and a cluster whose pods read fails shows 'requests unknown' rather than a fabricated zero; terminal (Succeeded/Failed) pods are excluded from requested totals on every surface (fleet list, overview node bars, node drill-down) to match scheduler reservations (native-sidecar init requests remain uncounted — a known follow-up), and above 40 nodes the list keeps degraded-data rows first, then the most pressured, with an explicit truncation note.
- EC2 diagnostics table: a Private IP column, and clicking a row slides in a 24-hour network panel — hourly NetworkIn/NetworkOut charts (KST axis) with Total In/Out (24h) tiles, scoped to the instance's own account and region; a missing series reads 'no data' and never fabricates a zero.
- RDS detail panel: each attached security group now chains to its inbound rules — protocol, port range, and source chips (CIDR with description, referenced SG, prefix list; open-internet sources highlighted) — resolved from the synced security-group inventory with no live AWS call; a group missing from inventory reads 'not synced' rather than claiming it has no rules.
- OpenSearch inventory sync gains eight detail columns (service software update availability, log publishing, endpoint HTTPS/TLS/custom-endpoint policy, Auto-Tune, snapshot hour, advanced options, access policies, upgrade state), surfaced as readable detail-panel fields — visible after the next sync run.
- EC2 inventory: a CPU Top 15 bar chart in the chart band ranks instances fleet-wide by their latest CloudWatch CPU (name-tag labels, instance-id fallback) — instances are queried per inventory region with batched GetMetricData, and the same batches feed the fleet-average KPI card.
- OpenSearch detail panel: the raw cluster_config/EBS/VPC/encryption JSON blobs are replaced by structured, labelled sections — Dedicated Master, Zone Awareness, Warm/Cold storage, Multi-AZ Standby, an EBS volume one-liner (type·size·IOPS·throughput), VPC/subnet/SG lists, the KMS key, and advanced-security flags as badges (the raw advanced-security/Cognito blobs stay visible for their underived fields).
- ElastiCache/OpenSearch/MSK detail sparklines + Lambda memory histogram (v1 parity): live-metric detail panels gain a 1-hour 5-minute sparkline block per spec metric (≤2 datapoints → the Avg/Max/Min fallback, a missing series reads 'no data'; one bounded read-only GetMetricData call behind the trends=1 contract, with the resource's own account AND region threaded through), and the Lambda page gains a memory-allocation histogram (function counts per memory size, top 10 numerically sorted) beside the existing Top-N bar via a new generic spec option.
- RDS instance detail time-series (v1 parity): the RDS slide-over gains three trend blocks — 1-hour 5-minute sparklines for the six v1 metrics (CPU, freeable memory, connections, read/write IOPS, free storage; a series with ≤2 datapoints renders the v1 Avg/Max/Min fallback instead of a misleading two-point line, and a missing series reads 'no data'), a 24-hour freeable-memory trend, and a 14-day daily CPU trend, each with Avg/Max/Min tiles. Two bounded, parallel read-only GetMetricData calls (a ~65-minute spark window + a 14-day trend window — Period sets resolution, not a window) behind an opt-in `trends=1` param that returns only the trends; the existing `?id=` response shape and its consumers are untouched; no IAM/Terraform changes.
- Home-dashboard trend quick wins (v1 parity): the resource-trend chart gains show/hide toggle chips grouped as Core Resources (top 5, visible by default) and Other Resources (default-hidden — the chart now DRAWS 5 lines by default where it previously drew 8; the hidden three re-enable with one click, and colors stay pinned when toggling), and an inline summary KPI bar shows tracked resource types · total resources · 7d net change (±-colored; '—' when fewer than two snapshots exist, when no snapshot lands within the delta table's ±2-calendar-day tolerance, when the only qualifying baseline IS the latest snapshot, when the REGION scope is narrowed (snapshots carry no region dimension, and one KPI row must not mix a region-scoped total with an unscoped delta; a narrowed ACCOUNT scope now shows that account's own net change), or when the two compared days snapshot different type sets — STRICT parity, since any diff over a partial sync day is a sync artifact presented as a fleet change; the adjacent delta table likewise renders '—' instead of a fabricated Current 0 / −100% for a type whose sync day is missing).
- EBS volume detail drill-downs (v1 parity): the volume slide-over now shows the attached EC2 instances as enrichment cards (Name/type/state pill from the synced inventory — an instance missing from the sync renders its id with a 'not in inventory' note, never a fabricated state) and the volume's snapshots as a sub-list (newest 20: id · size · encryption badge · date, with an explicit cap note and a 'no snapshots for this volume' empty state). Pure Aurora cross-queries over already-synced rows via one new account-scoped BFF route — no new AWS calls.
- Small v1-parity sweep: CloudTrail event rows open a detail slide-over (event id/region/source IP/user agent/access key/error code, every resource on the event, and — for ADMINS only, matching the repo's identity-data gating — a PROJECTED raw-event view + access key: the userIdentity block is reduced to selected identity attributes and credential-family keys inside request/response params are recursively masked by a normalized deny-list (defense-in-depth atop CloudTrail's own sensitive-field masking, not a completeness guarantee); same LookupEvents call, no new AWS surface); CloudWatch alarms sort worst-first by default, applied in SQL BEFORE the row cap so firing alarms always fit the page (ALARM → INSUFFICIENT_DATA → OK, newest state change first — a column-header click still overrides); the inventory '총 N' tile, page subtitle, filter total, and risk-hero total use a true DB count once the 500-row fetch cap is hit (now supplied by the per-type aggregation endpoint — see the full-fleet aggregates entry above) — and the summary endpoint (which the home dashboard also calls) now honors the region scope it was already being sent, so region-narrowed landing-page counts/splits narrow accordingly; Lambda rows show a formatted last-modified date and render a null runtime as 'custom' (container-image functions — table, donut, facet, and detail all agree); and the Bedrock page gains a 'Models used' KPI tile (models actually invoked in the selected range; the 30d range notes its ~2-week metric-discovery window).
- AI-diagnosis generation UX quick wins (v1 parity): a running diagnosis shows an mm:ss elapsed timer and a per-section checklist grid (completed / pending, in the UI language — driven by a new additive `completed` list the worker streams into the progress JSONB; no per-section spinner on purpose, since concurrent rendering leaves no in-flight telemetry to show; older in-flight rows and a drifted section catalog fall back to the bar-only view), a completed report shows a stats bar (section count · duration · report id — duration comes from a new `finished_at` column stamped at terminal write [one additive migration]; legacy rows without it omit the segment, never fabricated), the empty state previews the full section scope with Deep-tier tags, and completed history rows carry inline MD/DOCX download links (no need to open the report).
- AI-diagnosis parity batch (v1 parity): a completed report now renders as collapsible section cards with a sticky table-of-contents sidebar (click scrolls to the section) and a per-section severity icon derived from body keywords (a display heuristic, labeled as such — not a score; reports without section headings keep the continuous view); report generation language is selectable (한국어/English/中文/日本語 — defaults to the UI language, applies to manual runs and schedules; the language is part of the run's dedup key, so a same-hour language switch starts a new run instead of returning the previous language's report; a legacy dedup-key read fallback ships for one release for rolling-deploy compatibility — REMOVE in the release after this one); the auto-diagnosis schedule gains KST detail settings (weekday for weekly/biweekly, day-of-month 1–28 for monthly, run hour) plus a last-run timestamp display — unset fields keep the previous interval-only behavior; and admins can send a test notification to the diagnosis mailing list from the subscribers panel (one SNS publish scoped to the existing diagnosis topic — the web task's first, admin-only `sns:Publish`; a failed send surfaces its error, never a silent success).
- Inventory KPI/chart quick-win batch (v1 parity): EC2 gains a running total-vCPU tile (per-instance `cpu_options` cores×threads — actual vCPUs, not the type default); RDS a total allocated-storage tile; Lambda long-timeout (>300s, danger) and average-memory tiles; EBS volumes an encryption-rate tile (100% → accent, <80% → danger); ECS clusters get a dedicated KPI band (ACTIVE count, running tasks, active services, container instances) instead of the generic state tiles; ECR rows gain a Scan on Push column (a missing/malformed scanning config counts as No — the API default); and the CloudWatch alarm-state donut uses fixed semantic colors (green OK / red ALARM / gray INSUFFICIENT_DATA) instead of size-ordered palette colors.
- Datasource Explore/management parity batch: curated example-query and natural-language prompt chips for all 8 connector kinds, a dedicated Loki log-stream viewer (timestamps, label badges, scrollable pane), 7d/30d time-range presets (per-kind API bound: prometheus/mimir 30d with an upstream `timeout` forwarded by their connectors — the connector change ships via `terraform apply`, so run the apply before relying on 30d; Loki capped at 7d; the 5000-point density cap stays), a result metadata bar (rows/series · execution ms · query language · shape), a dismissible "AI generated from …" banner after NL→query drafting, KPI tiles and a manual refresh button on the management tab, an "AI로 진단" deep link on each kind's DEFAULT datasource row (the chat tool path resolves per-kind defaults; supported kinds only) that prefills the assistant composer with a section-pinned prompt (`/assistant?q=`, review-only — never auto-sends), and proportional duration bars on Tempo/Jaeger trace results.

- Datasource detail pages gain a pre-built card dashboard: registering a datasource (and each daily index run) derives an expected card set from the cached schema — the queries each card uses are stored ahead of time (new `datasource_dashboard_cards` table + a deterministic `card_catalog` in the index worker; prometheus/mimir 13 cards covering targets, CPU, memory, disk, load, network, containers, and restarts; loki 2, tempo 2, clickhouse 2) — ready Prometheus/Mimir cards are live-validated against the exact datasource before registration, through the same instant/range tool the page will execute (a conclusive PromQL error — body-derived, never a bare HTTP 4xx — disables only that card and is revalidated on the next daily run; a transient connector failure, a failed re-introspection, or a truncated schema that cannot decide a card requirement all preserve the previous card set; the connector metric-metadata tool also gains a definitive `exists` flag and 3-second upstream deadlines) — card building runs inside the existing datasource-index job, so it is gated on `datasource_diagnosis_enabled` (default false; requires `workers_enabled`/`agentcore_enabled`/`integrations_enabled`) like the diag-signal chips — and the page executes the stored queries live on view through the existing read-only query API (stat/timeseries/table cards; unavailable cards render dimmed with what's missing; a failed card shows an inline error, never a silent zero).
- Topology infra page gains two columnar map views — a 5-column infra resource map (External | VPC | Subnet | Compute | NAT) and a per-cluster K8s map (Ingress → Service → Pod → Node; host-account, connected clusters only — the in-cluster read path is host-scoped) — rendered as a real graph (fixed-column ReactFlow with edge lines), with click cross-highlighting, search highlighting, and a color legend. Built on existing inventory/EKS reads plus the pre-existing read-only `/api/tgw` live attachment describe (host-account scope only, first 20 TGWs — degradation is surfaced in the UI); the only server-side addition is the read-only `ingresses` in-cluster kind.
- FinOps baseline-recommendations engine (ADR-020, extends ADR-012, `finops_baseline_enabled`): a daily Fargate batch evaluates a rule catalog (unattached EBS volumes against a published rate card; EC2/RDS rightsizing via Compute Optimizer) against `inventory_resources` + Compute Optimizer — no CUR/Athena cost pipeline in this repo, so amounts come only from a published rate card or Compute Optimizer's own estimate, never invented; Cost Explorer/Cost Optimization Hub/Budgets-based rules are catalogued as future work, not called by this version. The deterministic engine owns status/amount (findings are ordered by amount; there is no separate engine-owned priority field yet); an LLM adds a short Korean explanation only, discarded if it states a different dollar amount. False-positive guards (protected tags, insufficient Compute Optimizer observation window, stale inventory data) demote to `needs_review` rather than hiding a finding. A rule that fails to evaluate no longer looks like a clean run — `finops_runs.status` gains a `partial` state, surfaced by the API/card, and that rule's prior findings are left untouched rather than wiped. Findings are scoped by account/region (not just resource_id), since `inventory_resources` spans every synced account/region. Read-only — no new AWS-mutation path. `ec2_rightsizing`/`rds_rightsizing` call Compute Optimizer only in the worker's host region (a per-region endpoint); each finding's evidence carries an explicit `coverage:"host-region-only"` marker rather than presenting single-region results as account-wide. New `/cost` section (`GET /api/finops/findings`); fixes the ADR-012/terraform drift where `cost-optimization-hub:*` was documented but never granted (the FinOps MCP's Cost Optimization Hub tool has been `AccessDenied` since ADR-012). **Known doc/DB drift (not fixable here):** its three migrations' `-- since: 0.8.0` header is stale — FinOps didn't exist when `[0.8.0]` was cut on 2026-08-19 — but those migrations already merged to main and are checksum-immutable, so the header can't be corrected without breaking `make migrate` for any environment that already applied them. This feature entry is now grouped under `[0.10.1]`; `schema_migrations.app_version` for these three rows will read `0.8.0` regardless.
- Add an SG Rules page (`/network/security-groups/rules`, `sg_rule_activity_enabled`, default false) — this is a SEPARATE, additive pipeline from the pre-existing Usage analysis (`[0.8.0]` below); it does not replace it. Rule inventory (rule id/fingerprint/version history) is derived from configured Security Groups; per-rule daily traffic evidence (`observed_compatible`/`overlapping`/`no_observed_evidence`/`unassessable`/`not_configured`) is computed by a Fargate worker (`sg_rule_scan.py`) that resolves ENI-to-SG membership snapshots and matches them against VPC Flow Logs read through Athena — via an isolated broker Lambda (`sg_rule_athena_broker.py`, ADR-019 Role B) that is the ONLY principal allowed to `sts:AssumeRole` into a target account's `AWSopsSgRuleAthenaRole`; the broker resolves account/table config server-side from an opaque `flow_source_id` (never a caller-supplied query/account), re-validates every identifier against strict allowlists, and requires the workgroup to enforce its own `BytesScannedCutoffPerQuery`. A flow can match more than one rule; partition-projection-aware watermarking and per-day SKIPDATA/truncation coverage flags feed the same honest-degrade contract used elsewhere in this app — an incomplete or unattributable day is `unassessable`, never a confident false zero. **SG-reference resolution across a genuinely cross-account or cross-region VPC-peering/RAM-shared reference is a known, disclosed gap, not a working feature today**: this release has no peering/RAM topology data source, so a rule referencing a security group that cannot be found ANYWHERE in the current account/region's own ENI-membership snapshot resolves `unassessable` (never a confident empty match) — that data source can only be populated in a future change. Matching is **day-granular, not per-flow**: `sg_rule_inventory_versions.valid_from`/`valid_to` are *observation* timestamps (the scan run that first/last saw a fingerprint), not the actual rule-change instant, so a day within the actual gap to the previous successful scan of a version boundary is also `unassessable` rather than confidently attributed to either shape (see "Fixed" below).
- Add a Network Path Check page (`/network-paths`, top-level nav entry, `network_path_check_enabled`, default false): define a source/destination check (ENI, SG, subnet route, NACL, TGW, peering/VPN/DX boundary, Network Firewall, ALB listener/target-group health, K8s NetworkPolicy/Calico/Cilium/Istio-stub layers, DNS/L7) and run it via a Fargate worker (`network_path.py`, resolve → discover → verify → conclude) that never invents a confident verdict from missing/ambiguous data for any SINGLE layer it evaluates (`unknown`/`conditional` instead of a false `allowed`/`blocked` at that layer). **This is a per-layer guarantee, not yet a full-path one**: every layer is still primarily a source-side check, so a candidate path can still report an overall `allowed` based on less than the full bidirectional policy surface for peering/TGW/VPN/DX-fronted destinations whose own ENI isn't resolved, and for ALB/NLB-fronted targets (the target's own SG is not independently checked past `target-group`) — see `network_path.py`'s own "Known structural gap" docstring section. **`fetch_live_topology` is now real** — best-effort candidate-path discovery from CACHED Aurora topology (`topology_nodes`/`topology_edges`, `class='infra'`), no longer the `NotImplementedError` stub this bullet originally described — but a full LIVE AWS/Kubernetes re-read at run time remains deliberately unimplemented, so starting a NEW run (`POST`) in `web/app/api/network-paths/[id]/runs/route.ts` still 503s (`status: "unimplemented"`) via `networkPathLiveTopologyCapabilityGate()` (`web/lib/network-path-gate.ts`); existing check definitions and prior run history remain fully viewable. `LIVE_TOPOLOGY_IMPLEMENTED` stays `false` until that separate live re-read path exists. Calico, Route 53, and K8s Ingress→Service→EndpointSlice now have REAL evaluators (given already-fetched data); Cilium/Istio remain correctly-stubbed `unknown` (never guessed). `resolve_identities()` still reads Pod/Node/ENI identity from the saved check definition's own fields, but a `pod`/`node` source declaring a `cluster` additionally gets that identity CONFIRMED against a live, read-only K8s/EC2 read (`resolve_live_identity`) rather than trusting the definition's fields as already-verified. A rule inventory row now also surfaces its own `vpc_id`.
- Inventory sync: quota-safe collection — Steampipe plugin rate limiter (env-tunable), durable per-type freshness ledger (last_success_at, partial status, unknown_attribute_count disclosure), content-preserving partial runs, and per-type freshness in the inventory MCP tools. An opt-in host guard verifies STS and registry scope, retries transient identity failures within a fixed budget, and exits nonzero after rejected scope without a concurrent restart reviving collection. Unknown attribute coverage recorded as NULL is now degraded rather than healthy; inventory pagination uses a complete key order so tied capture times cannot repeat or omit rows across pages. Exact CloudFront identity lookup returns one disclosed identity-only row; a miss is not evidence of AWS absence. Empty Steampipe scans use the pinned per-account identity table and require exactly one matching account; unverified probes preserve last-good inventory and remain partial. Verified dev profiles support the optional nonsecret `CI_STEAMPIPE_AWS_FILL_RATE_DEV` refill override on full plans; absence preserves tfvars/defaults and Apply replays the reviewed plan. (ADR-021) Sync results, ledger counts and account snapshots use distinct persisted account/region/resource identities, preserving last-row-wins values. Hydrate-fallback unknown-attribute counts use the same persisted identity basis.
- 6 new DB migrations backing the three features above: `sg_rule_activity` (flow sources / rules / rule versions / daily activity / scan runs tables), `network_path_check` (checks / runs / step results tables), `network_path_runs_error` (adds a nullable `error` column to `network_path_runs` so a failed run has somewhere to record why), and `sg_rule_inventory_vpc_id` (adds a `vpc_id` column to the rule inventory so a rule row can surface which VPC it belongs to), `inventory_sync_freshness` (adds `run_token`/`last_success_at`/`last_success_row_count` to `inventory_sync_runs`, widens the status CHECK with 'partial', and recreates the `sql_reader.inventory_sync_runs` view — still excluding `error`/`run_token`), and `inventory_sync_unknown_attrs` (adds `unknown_attribute_count` to the table and the reader view).

### Changed

- Web framework security update: Next.js 15.5.25 and React 19 use async request parameters and cookies while preserving authentication, ownership checks, redirects and standalone deployment. Upgrade Vitest/Vite and patched transitive dependencies.

- Configuration topology evidence: independently scoped EKS/ECS candidates require active pods or RUNNING tasks; Succeeded/Failed pods and STOPPED/DELETED tasks cannot claim reused IPs, while unknown states and conflicting references remain unverified. Duplicate IPs across clusters in one region/VPC are withheld even when names match. Unreadable known scopes block matching IPs; unknown or truncated EKS enumeration withholds account-wide ownership. Saved account/region/global-resource scope, generation/cancellation guards and same-scope retained-graph notices protect partial refreshes; complete empty results replace prior data. All inventory and enrichment reads share two lanes per load, with sequential critical paging (20 × 500 rows) and the shared 30-second browser deadline. Each page requires the single-statement rows/ledger snapshot marker and stable global sweep metadata; ownership never depends on a browser/database clock comparison. Aggregate sweep health, read failures and per-account uncertainty remain distinct. EKS runs only for exact host scope; member/all scopes show non-enumeration reasons. Unconnected clusters use cluster_not_connected rather than a read-failure reason, while their scopes still block unknown ownership. Region metadata is validated. Inventory follows that full scope, and genuine row caps use the configured limits; an incomplete first page does not claim the full cap. Capture ranges and the Refresh freshness chip use source/eligible last-success timestamps in viewer-local time, so rereading old data does not make it fresh. Cached target labels, target-group-only targetCapturedAt and SQL-projection limits remain explicit; no AWS mutation or projection/grant change.
- Runtime IAM narrowing applies on the next Terraform apply to every already-enabled stack, including main, independently of the dev profile: exact three web SSM parameters, runtime discovery/token actions, own-cluster task control and Claude-only model resources. Read conditions include known regions, including future opt-ins. Host-only account registration rejects foreign accounts with HTTP 409; dev host-only configuration requires the verified profile.

- Relocated the security group usage analysis page from `/inventory/security_group` to its own top-level `/network/security-groups/usage` page — the embedded `SgAnalysisSection` component's own behavior/IAM is unchanged, but the new page itself additionally carries a relationship graph, a fixed-24h hits request, and a link to the Rules page; moved out of the generic inventory-type page so it can sit alongside the new SG Rules page under one `security-groups` route group.

### Fixed

- Inventory scope changes: resource pages, category summaries and dashboard counts wait for the saved account/region selection before loading. Switching scope clears the previous view, and late responses or refresh completions cannot overwrite the current selection. Category summaries use the same scope as their resource pages; loading and failed reads remain distinct from a successful empty result.

- Custom-agent policy enforcement: persist restriction history through skill edits and removal, qualify gateway tools, and reject reserved routing names. Initial or final policy outages deny custom candidates while keeping built-in routing and product help usable; fallback is disclosed and saved. Admin forms retain loaded policy and block saving until a failed reload recovers. Apply the additive policy-history migration before updating web/runtime, review existing names and saved caps, and reattach explicit grants to restore restricted tools. Instruction-only integration grants never add gateway tools; successful empty intersections remain deny-all.

- Tempo query generation: preserve discovered attribute scopes and observed value types for four selected HTTP-status/service-name attributes, render legacy cached tags with valid unscoped TraceQL syntax, and check AI drafts with Grafana's TraceQL parser before returning them (one correction attempt). Disable stale-value early termination for schema discovery while retaining count/time bounds; keep virtual intrinsics separate, use scoped v2 tag-value lookups with legacy fallback, and validate generated custom attributes, literal types, and explicit HTTP-status filters; disclose per-attribute sampling limits, treat truncated legacy type evidence as unknown, and distinguish name-discovery limits from type-sampling limits. Complete empty observations refresh after a short one-minute TTL and explain historical queries through Grafana/Tempo API or intrinsic-only recent queries; incomplete empty results retry discovery and report collection failure instead of an idle window. Tempo catalog hashes exclude schema content because these catalogs depend only on successful introspection; catalog versions and generation flags still invalidate them. Admin schema GET/POST summaries expose custom-attribute counts and discovery/type limits. The richer metadata requires deploying the Tempo connector Lambda and refreshing its schema, and updated gateway tool descriptions require AgentCore provisioning; see the [Tempo query-generation runbook](docs/runbooks/tempo-query-generation.md).
- Trace service maps: scope service identities by datasource/account/region/environment/namespace/cluster and preserve asynchronous span links and identifiable broker/queue relationships. The same qualified queue ARN joins callers across accounts/regions within one datasource/environment, with claimed account/region rederived only from destination ARN qualifiers in the writer, API and SQL/AI readers, including retained rows. Non-ARN/malformed destinations and missing qualifiers have null claims, with no reporter/legacy fallback; the UI shows claim values beside the unverified-telemetry disclaimer. It never establishes AWS queue ownership or an inventory bridge. DB host matching adds an explicit-account branch matching trusted configured `HOST_ACCOUNT_ID`, alongside the existing absent-account/`self` branches. Tempo zero-trimmed/64-bit hex IDs match full OTLP bytes, and zero parents mean absent without accepting zero trace/span IDs. APIs, UI and AI reader views expose failed/partial/empty/stale collection, preserve prior graphs on collection failure, and keep traffic counts separate from confidence. Collection panels keep source details collapsed and bounded, show source windows and node/edge loss or unavailable-context evidence, and treat absent metadata as unknown rather than a collector failure. Graph-publication age follows the configured rebuild cadence; inventory source age separately uses the shared inventory threshold and requires successful producer evidence. Apply the projection migration (`make migrate`) and redeploy `inventory_read_mcp` through the Terraform operator flow; see the [rollout and identity contract](docs/runbooks/source-sync-observability.md). Graph reads admit at most two requests per pool with acquisition included in the deadline, release before normalization/serialization and disclose bounded row truncation/read failures separately from collection outcomes. Saved source clocks/status remain visible; legacy single-account row clocks remain display-only. Apply the named collection projection/read-index migrations and web environment binding separately; see the [graph read contract](docs/runbooks/graph-read-contract.md). The bounded flow/infra publisher retains last-good data until source and account coverage are proved; source integration does not activate its schedule. Empty graph publication requires affirmative producer completion; legacy unmarked empty responses remain unconfirmed and retain the prior graph. Paired connector producers compute completion markers from observed response shape, limits and warnings; matching Tempo search IDs without fetched spans remain incomplete. Valid oversized Tempo children retain bounded structured spans under the existing byte cap, and unverified response shape is disclosed without requiring omitted default job counters. Spanless no-fit responses retain the prior graph even with useful siblings. Prometheus/Mimir instant scalar/string results retain one bounded sample; invalid matrix/vector metric labels or samples use bounded null markers (sample strings are limited to 128 characters), and native histogram output is explicitly unsupported. Metric-producer errors over 400 characters use a fixed diagnostic. Explore preserves valid metric/log siblings and discloses invalid response entries omitted during normalization. Explore preserves collection-state disclosure instead of showing unproven empty results as ordinary empties. Run `make agentcore` to reconcile the updated catalog descriptions after the producer rollout. Valid nonempty capped/warning-bearing reads refresh explicitly partial snapshots; unconfirmed empty and missing/failed child data retain the saved graph. Tempo search pins the default limit to 20 and reaching it remains partial. Deploy the paired producer Lambdas and updated diagnosis worker through the reviewed rollout before expecting these contracts. Tempo projection validates each admitted span identity and timing before spending its byte budget; encountered malformed children remain unverified. Shipped graph clients retry typed busy reads within five requests/ten seconds, honor seconds/date retry hints with bounded jitter and a two-second read reserve within that budget, preserve observed busy on exhaustion; other client deadlines use the same timeout envelope as server SQL timeouts. They preserve cancellation and auth errors and display identical current/saved source lists once with saved provenance and non-overlapping summary counts. Inventory placement preserves RDS/Neptune/ElastiCache security-group IDs and Lambda subnet IDs, and does not interpret availability-zone names as subnet IDs.
  Shared graph transaction helpers reserve an authentication slot for bounded background inventory reads. Background checkout expires after two seconds; the post-checkout watchdog preserves write COMMIT outcomes. Graph/inventory reads and new graph writes redact recognized origin-header/OIDC secret fields, including legacy encoded copies. Internal snapshot primitives keep every queried type in the attempt evidence, reconcile ledger versions and participation for every account slice, disclose bounded account selection, preserve consumed flow/detail labels and target-health fields, and localize clipped source types within an 8,192-row envelope and unchanged byte/time guards; they do not activate a publisher or change timer defaults.
  Manual and default-off timed graph rebuilds can continue from flow to infra after failure, but require complete self context or explicitly qualified telemetry-only partial output; failed/retained/skipped host context still withholds trace and member gaps remain in overall outcomes. Registry failures remain synthetic error sources and produce an explicit diagnostic; the CLI exits 1 for known registry, thrown execution or cleanup failures and awaits pool closure. Validated outcomes distinguish incomplete publication (exit 2) from clean publication (exit 0); degraded output is incomplete, and zero nodes alone are not empty proof.
- AI diagnosis evidence: missing, failed or partial observations cannot become healthy verdicts or improvements. Partial/unknown query results carry incompleteness and validated observed counts rather than query errors; malformed placeholders never count as observations. Valid-zero/observed-violation tests exercise the normalized evaluator contract; current diagnosis collectors emit X-Ray `to_ref` without `to` and no `inventory.unencrypted` aggregate, so live edge/encryption invariants remain `unknown` until those adapters provide the required evidence. Reports persist assessment coverage and unassessed verdicts, render their counts/reasons deterministically in Intended vs Actual, and show the same scope in the UI and exports; historical reports without coverage are marked assessment unavailable. Missing incident confidence is conservative, and PDF rendering blocks external resource requests.
- FinOps tools: read resource-specific Compute Optimizer recommendations and savings using the actual SDK contracts; distinguish unknown savings from observed zero and withhold complete totals for missing/error/currency-incompatible evidence.
- ENI configuration evidence (`network-mcp`): preserve security-group peers and IPv6/ICMP details within an explicit 200-row per-group bound, select route tables only from established subnet or VPC-main associations, and retain reported route targets without inventing `local`. Expose incomplete evidence through `partial`/`unknown`, attribute failed/truncated/missing SG reads to their group IDs, and report per-group completeness so unassessed empty arrays remain distinct from confirmed ruleless groups while successful evidence is retained. Initial ENI SDK failures return sanitized non-success evidence; the live tool catalog and network prompt prohibit absence or connectivity verdicts from incomplete evidence. Rollout requires redeploying the `network-mcp` Lambda through the Terraform operator flow, redeploying the AgentCore Runtime for the network prompt, and reconciling the Gateway tool description through the v2 provisioner.
- Explore NL→PromQL generation is anchored to the datasource's FULL cached metric list, ADVISORY: an unknown name (e.g. a recording rule absent from the target, like ':node_memory_MemAvailable_bytes:sum') triggers one corrective retry that shows the model its previous answer and suggests near-miss schema names, and a surviving violation returns the draft WITH a visible warning naming the tokens (softened when the cache is truncated or stale) — never a hard error, since the tokenizer and the cache can both be wrong and the connector stays the runtime authority; the prompt additionally forbids ':'-style recording-rule names not in the schema and label-mismatched vector arithmetic. Korean requests now rank the right metrics into the prompt (a curated 한국어→metric-term vocabulary — '메모리 사용률' floats node_memory_*/container_memory_*; before, a Korean request contributed zero ranking terms and the alphabetical head filled the prompt), the Prometheus/Mimir schema cache grows from the first 500 to 3000 metric names (kube-prometheus stacks lost whole node_*/kube_* families past the old cap — a cache that looks like an old-cap snapshot is re-introspected in the background (cooldown-bounded), and an over-size schema is stored as a bounded copy by every cache writer instead of not at all), and a recording-rule miss is corrected even on a truncated cache when every unknown name's raw core IS a cached metric (the result keeps a review note). Recorded as ADR-018 §D (live, draft-only path) with BASELINE updated in the same change.

- EKS cost request-estimate: the fallback's RAM cost was effectively $0.00 for every pod (the MiB-valued memory request was divided by 1e9 as if bytes) — memory now contributes at GiB semantics, so estimated pod costs rise accordingly.
- Live-metric displays: ElastiCache `CacheHitRate` arrives as a 0–1 ratio and now renders as a real percentage (0.92 → 92%, not 0.9%), and OpenSearch `FreeStorageSpace` — which AWS/ES reports in megabytes — no longer gets divided by 1e6 as if bytes (an ~1,000,000× understatement in the latest-value grid); OpenSearch queries also send the OWNING account's `ClientId`, so member-account domains return data instead of a silent 'no data'.
- SG Rules & Usage (`sg_rule_activity_enabled`): the Athena/Glue flow-log matching path now fails closed instead of producing a confident wrong answer, or silently refusing every scan forever. Account/region scoping resolves from the union of Glue partition keys and table columns (accepting hyphenated aliases like `account-id`); the Athena SQL partition predicate uses a properly typed `DATE '...'`/`TIMESTAMP '...'` literal for a genuinely date/timestamp-typed catalog column (a plain string literal there fails every scan with a type error), while the Glue `GetPartitions` existence check — which parses a subtly different Expression grammar — always double-quotes identifiers and uses a plain string literal instead (a typed literal there risks Glue rejecting the call outright); both sides widen to a two-day {D, D+1} window (a half-open range for a `timestamp`-typed key), since Hive delivery-time partitioning can land a day's flow in the next day's file. The `partition_projection` strategy is validated at two points: at save time, a single date key needs `type=date`+`format=yyyy-MM-dd`, a Hive `year/month/day` layout needs `type=integer` on all three (`digits=2` for month/day only, since Athena's unpadded default doesn't match this module's zero-padded query literals), and a declared `range` must be present and not a closed literal date range already confirmed expired; at scan time, the day being scanned is checked against the full `NOW±N<unit>` grammar and refused if a bound can't be confidently resolved — together closing the "validates `status: valid` yet every real scan errors or false-zeros" failure class end to end. A source whose validation predates these checks self-heals on its next run (re-validates and persists through the broker's own response shape); a re-validation that itself fails refuses the run (`awaiting_validation`) rather than scanning on stale data. `observation_lag` (the day-boundary uncertainty window) is derived from the actual gap to the last successful scan, not a fixed nominal cadence.
- Network Path Check (`network_path_check_enabled`): the per-layer "never invent a confident verdict from missing/ambiguous data" contract now holds across the real evaluators. Calico policy evaluation matches the actual Calico v3 `Rule` schema — `action` is required (a missing or unrecognized action vetoes a confident verdict rather than defaulting to Allow), ports/protocol are read from the correct `source`/`destination` EntityRule (including numeric IANA protocol values), a rule- or policy-level field this adapter doesn't model (negations, ICMP/HTTP matchers, etc.) is caught by an allowlist rather than a growing deny-list, and `order` — modeled only conservatively, since this adapter still has no cross-policy precedence model — still degrades to `unknown` whenever a matching Deny/Pass rule coexists with a matching Allow. SG/NACL/K8s NetworkPolicy peer matching also treats a malformed `peer_ip` the same as a missing one, distinguishes an unresolved `peer_sg_ids` (unknown) from a confirmed-empty `peer_sg_ids=[]` (a decidable non-match), and no longer confidently denies on an unresolvable named port or a `podSelector`/`ipBlock` peer missing identity/namespace confirmation. Route 53 resolution correctly follows CNAME/ALIAS chains (re-checking multi-record/weighted-set ambiguity at every hop, not just the entry name), detects targetless pointers and cycles, synthesizes wildcards from the true RFC 4592 closest encloser, and recognizes an NS-without-SOA zone delegation at any ancestor — including the query name itself, and even when the payload carries no SOA at all — as `unknown` rather than a confident NXDOMAIN `blocked`. Ingress→Service→EndpointSlice resolution follows Kubernetes' real precedence for host (exact > one-label wildcard) and path (`Exact` > longest `Prefix`), validates the referenced port against the Service's declared ports, and degrades to `unknown` — rather than falling back to a lower-precedence match — whenever a host-matching `ImplementationSpecific`-with-path rule's own controller-defined precedence can't be confidently determined. `eval_vpn_or_dx` treats both `aws_side_state` and `route_present` as tri-state (`None` = not fetched → `unknown`, distinct from a confirmed-down/absent value → `blocked`). Live identity resolution (`resolve_live_identity`) validates every check-definition-authored field (account id, namespace/pod/node/cluster names, region) against a safe charset and a registry-backed external-id lookup before using it in a live AWS/K8s call; the EKS access-entry registration script grants a minimal Kubernetes RBAC group instead of an AWS-managed admin-view policy, merging rather than replacing existing group membership; and the target-account CFN template (`infra/cfn/awsops-target-account-role.yaml`, ADR-011) now takes an additive, optional `WorkerTaskRoleArn` parameter so a member-account read from either worker's own task role — not only the host web task role — can be trusted, requiring an operator re-deploy of that stack to take effect (`docs/runbooks/onboard-target-account.md`).
- Direct Connect: partial AWS failures now degrade honestly instead of rendering confident wrong numbers — `/api/dx` gained `degradedRegions` / `metricsDegradedRegions` / `gatewaysDegraded` / per-gateway `associationsAvailable` / `totals.gatewaysAssociationsUnknown`; the UI shows a warning banner, `+`/`≥` lower-bound markers on affected KPI tiles, an "undetermined" (not red "unassociated") badge when the association lookup itself failed, and per-query CloudWatch `StatusCode` failures (PartialData/InternalError) now count as metric degradation. Incomplete evidence inside successful responses also withholds health/redundancy passes; observed missing device metadata fails the metadata-availability check without asserting network failure. Connection health explicitly covers deployed dedicated/hosted rows (ConnectionState supports both), allows only `available`/`down`, discloses all other states (including deleting/unknown/missing) as excluded and unassessed, withholds any whole-fleet health claim and reports missing state evidence. API down totals, the scoped KPI and the deployed-health checklist share one classification; excluded lifecycle metadata alone is not a failure, while an explicit metric-zero observation on an excluded connection stays visible with critical severity and period/current-deployment context. Graph connections, location links and LAG up counts use the same affirmative evidence, with unknown/unassessed members labeled separately. Location summaries count only identified sites across deployed owned/hosted connections, exclude every other connection state, retain proven two-site redundancy alongside unknown-site coverage, and keep owned-only SLA counts separate; unknown sites cannot raise an SLA tier.
- PR review pipeline: two independent Codex/Claude reviewers each cover correctness, security, data integration and documentation, followed by the existing chair. Shared limits admit complete raw/scrubbed diffs up to 6,000 lines/128 KiB, each scrubbed report up to 60,000 bytes, the report bundle up to 120,000 bytes and actual chair stdin up to 256 KiB. Missing evidence or oversized reports block before unnecessary model calls. Failure comments publish fixed diagnostics and unadjudicated severity-keyword presence booleans only, never raw model text or a code-safety claim. The common prompt is supplied once, completion declarations tolerate list spacing/order but require all four unique checklists and substantive per-checklist sections (including security), and policy violations remain blocking without a runtime-failure prerequisite. Models, permissions, image codec bounds and required checks remain; oversized accumulated promotions still require complete batching or authenticated coverage reuse before release.

## [0.9.0] - 2026-08-22

### Added

- Add a topology diagram + resilience assessment to the Direct Connect page (modeled on aws-samples/sample-network-resilience-agent, fitted to the house React Flow conventions): an on-premises → DX location → connection/LAG → VIF → DX Gateway → TGW/VGW layered graph (dagre layout, state-colored nodes/edges — down connections and BGP-down VIFs in red, degraded LAGs and non-associated gateway links in amber/dashed, unattached VIFs dashed), node click opens the existing side detail panel, and a resilience card scoring the AWS Direct Connect SLA tier (Maximum 99.99% = 2+ connections at each of 2+ locations · High 99.9% = 2+ locations · Single 95%) with a critical/warn checklist (connection/VIF health, location redundancy, per-location dual connections, unassociated DXGWs, unattached VIFs) — built entirely from data the page already fetches, no new AWS API calls; 4-language i18n.

## [0.8.0] - 2026-08-19

### Added

- Make the dashboard installable as an iPhone/iPad home-screen app (PWA): web app manifest (standalone display, root scope) + Apple meta tags (apple-touch-icon, apple-mobile-web-app-capable) + 4 generated icons (180 full-bleed apple-touch, 192/512 rounded, 512 maskable), all served without the auth cookie via new Lambda@Edge public-allowlist entries (iOS fetches manifest/icons credential-less — a 3-way lockstep test pins manifest ↔ public/ files ↔ edge allowlist). Safe-area handling for notch devices (viewport-fit=cover with top/bottom/left/right env() padding on the mobile shell, scroll-gap compensation for the grown tab bar), and the browser theme-color meta now tracks the runtime theme (cobalt/teal/dark) instead of tinting dark screens cobalt. No service worker by design: live authenticated ops data gains nothing from offline caching, and iOS install does not require one.
- Rework the Network Firewall rule-hit table for readability and interactivity: the hand-rolled table is replaced with the shared MetricTable (header-click sort on every string/number column, text search, per-element action facets, danger-rows-only toggle), clicking a row opens the rule in the standard side detail panel (SID, rule groups, tri-state hit basis and why-n/a note), and two hit-count charts are added — an action-distribution donut fed by the untruncated per-action aggregation (matches the card badges) and a top-10 rule hits bar with an explicit notice when the top-100 SID aggregation is truncated; both the donut and the "no rule hits" empty state honor `alertCoverageComplete` the same way the bar chart and joined table already do, rather than presenting a temporally-partial window as definitive. MetricTable itself gains three opt-in props reused here: multi-value facets (element-level matching so filtering 'blocked' also matches 'drop, blocked' rows), a render-stage row cap that keeps search/sort operating on the full set while preserving idle rows, and a per-row class hook (restores the idle-rule dimming).
- Add stateful rule hit counts to the Network Firewall page (the 2026-08 AWS feature, which aggregates existing Alert logs rather than exposing a new API — verified against the API reference, latest botocore, and CloudWatch): the Alert-log card now aggregates hits per SID (pre-aggregated across signature/action, with a per-region overfetch and a 100-SID join cutoff — both truncation modes surfaced honestly rather than shown as exact) over the CloudWatch Logs destination and joins them with the SIDs parsed server-side from configured stateful rule groups (sid/msg/action/noalert only — rule bodies still never leave the server), surfacing configured rules with zero matches in range (policy blind spots / shadow rules) — gated on an inference (from ALERT log-group creation time/retention, not proof) that log coverage spans the selected range, not just the current logging config, and on the rule group's own `lastModified` predating the range — separately, any in-scope policy's OR any non-STATELESS rule group's `lastModified` after the range start (or `null`, treated as unknown rather than unmodified) taints attribution for the whole account (not just the groups it currently references, since a removed/deleted/edited rule group can't be enumerated from current topology), as does any ALERT log target reached via prefix-discovery rather than a confirmed logging config (that region's topology is unverifiable, and its hits still merge globally by SID like any other region's). Both range-start comparisons anchor on the earlier of the topology and log-Insights fetches' own server timestamps rather than the browser clock, since the two are independently cached. When the `ruleHits` query fails outright, a region's log groups are chunk-split (`alertTopNPartial`), or discovery is unknown, the joined table is skipped and only the pre-existing raw top-signatures fallback is shown (pass/`noalert` rows don't appear in that fallback) — the join-cutoff and per-region-cap truncations above are a distinct, milder case that keeps the joined table, marking affected rows `?`/`≥N` instead of hiding it. Otherwise, pass rules and `noalert` rules are honestly rendered n/a since neither emits alert log entries, unknown SIDs (managed rule groups) are labeled as such, and domain-list rule groups (unparseable AWS-internal SIDs) taint attribution for the account, when policy-referenced, rather than being silently ignored. Known residual gaps, documented but not closed: a firewall switching policies mid-range, or a firewall deleted mid-range outright, escape every guard above (no per-firewall "policy attached since" timestamp, and no `lastModified` at all, exist in the API) — closing this would require correlating the already-fetched CloudTrail audit stream.
- Add security group usage analysis to the `/inventory/security_group` page (`/api/sg`): usage detection (attached via ENI `Groups` + cross-referenced as a source by other SGs → flags unused cleanup candidates, excluding the non-deletable default SG), rule source/destination identification (sg-references resolved to names, CIDRs matched to inventory VPC names, `0.0.0.0/0`·`::/0` → whole-internet, `pl-` → managed prefix-list names), and per-SG traffic **hit matching** on row click — VPC Flow Logs (CloudWatch Logs destination, default-format parse; ACCEPT rows are attributed to matching ingress rules, REJECT rows surface as peer traffic only) with an NFM fallback (top-contributors over all categories, 1h cap) that identifies traffic peers only — NFM aggregates bytes bidirectionally so hits are never attributed to rules (no false idle signals); hits degrade to unconfirmed (not a confident zero) whenever the underlying evidence is incomplete — no ENI, no query result, the Insights 200-row/50-ENI caps, ICMP type/code fields, or a peer SG outside the scanned scope — so idle-rule counts only ever reflect rules with real matching evidence; scoped to the same regions as the inventory table above (host account); KPI tiles + attached-kind donut; read-only `ec2:DescribeSecurityGroups`/`DescribeManagedPrefixLists`/`DescribeFlowLogs` IAM (applied, terraform in lockstep); 4-language i18n.
- Add a Network Firewall page (`/network-firewall`, Network group): firewall / policy / rule group inventory with per-region fan-out and `AWS/NetworkFirewall` traffic aggregation over the selected range (received / passed / dropped / rejected packets and drop rate; only the 3-dimension `(AZ, Engine, FirewallName)` metric variant is summed — the `EndpointName` variant is published in parallel and would double-count; received packets/bytes additionally sum `Engine=Stateless` only, since Stateful-forwarded traffic is a re-publication of the same packets and would double the drop-rate denominator), plus five analysis lenses — protection settings off (delete / subnet change / policy change), ALERT-logging gaps (no threat visibility; a denied describe call renders as “unknown”, distinct from “off” — observed with an SCP-style deny that hits only the task role), `aws:pass` stateless default actions (traffic bypasses the stateful engine), rule group capacity (immutable after creation, flagged at 80%+) and unassociated rule groups (cleanup candidates), and per-AZ endpoint / config-sync health; KPI tiles, type/capacity charts, a firewall-checks card, three tables with sectioned detail panels; rule bodies (`RulesSource`) are deliberately excluded from responses; read-only IAM grant of 7 explicit `network-firewall:List*`/`Describe*` actions — no wildcard (applied, terraform in lockstep); 4-language i18n. Per the owner's monitoring guide the page also covers the log and audit layers: TLS-inspection metric counters, an Alert-log Insights card (which rule/sid blocked what — top sources/destinations, CloudWatch Logs destinations only with a prefix-discovery fallback when the logging describe is denied; stateful rule hit counts covered separately above), a Flow-log Insights card (top talkers, protocol distribution), a CloudTrail change-audit card (who changed policies/rules, write events first), and a 4-language collapsible diagnosis guide (metrics / logs / complementary sources with per-goal priorities).

## [0.7.0] - 2026-08-05

### Added

- Add a Direct Connect page (`/direct-connect`, Network group): connection / VIF / DX gateway inventory with per-region fan-out (gateways are global, fetched once) and `AWS/DX` CloudWatch analysis — down detection over the selected range (`ConnectionState`/`VirtualInterfaceBgpStatus` minimums), per-VIF monitoring numbers (average/peak Bps, average Pps, peak utilization from the percent-published `VirtualInterfaceUtilization*` metrics with a peak-bps ÷ bandwidth fallback covering LAG bandwidth, and latest `BgpPrefixesAccepted`/`Advertised` counts — hosted sub-1G connections only publish VIF-level Bps), BGP route visibility via the 2026-07 `ListVirtualInterfaceRoutes` API (accepted/advertised routes with AS path, communities, installed time; 200-route cap per VIF, honest degrade where unsupported), and a location-redundancy lens that flags a single-location single point of failure (Resiliency Toolkit recommends 2+ locations); KPI tiles, VIF type/traffic charts, four tables with sectioned detail panels; BGP secrets (`authKey`, `customerRouterConfig`) are stripped and never leave the server; read-only `directconnect:Describe*`+`ListVirtualInterfaceRoutes` IAM grant (applied, terraform in lockstep); 4-language i18n.

## [0.6.0] - 2026-08-03

### Added

- Add a VPC Endpoints page (`/vpc-endpoints`, Network group): all-region endpoint inventory with three analysis lenses — unused Interface endpoints via `AWS/PrivateLinkEndpoints` BytesProcessed (idle endpoints bill hourly per ENI/AZ, shown as an est. $0.0126/h), security signals (full-access policies, private DNS off), and per-VPC S3/DynamoDB Gateway coverage gaps; KPI tiles, type/service charts, a faceted table with sectioned detail; read-only `ec2:DescribeVpcEndpoints` IAM grant; 4-language i18n.
- Add the aws-data chat route (v1 parity): route listing/count/config questions to a BFF-local handler that generates SQL with the codegen model, runs it against the live Steampipe listener (single-statement SELECT-only guard, 200-row cap), self-corrects once on error, streams the SQL preview in status frames, then streams an analysis grounded in the rows; fail-open at every step — Steampipe unreachable degrades to normal routing, double SQL failure falls back to Bedrock with an explicit no-live-data notice.
- Add auto-collect analysis chat routes (v1 parity): 6 registry-based collectors — idle-scan, eks-optimize, db-optimize, msk-optimize, trace-analyze, incident — each collects live context (Steampipe SQL, CloudWatch, CloudTrail; missing sources are marked unavailable instead of failing) and streams a grounded analysis with per-step status frames; total collection failure falls back to Bedrock with an honest notice.
- Activate the container and iac chat sections: EKS/ECS/Istio and CFN/CDK/Terraform questions now route to their gateways instead of the inactive notice (all 9 gateways have READY MCP targets).
- Add EKS fleet-node drilldown: `/eks/nodes` rows open the same rich drilldown as the overview (CPU/Memory tri-split, pods on node, ENI) via a shared `NodeDrilldownPanel` — the overview reuses it too.

### Fixed

- `opencost_config` — read-only OpenCost install config (cluster-scoped helm version/values)
- `prevention_insights` — ADR-032 Phase 4 cross-incident proactive-prevention tier
- `eks_registrations` — EKS runtime registration (in-app query onboarding; EventBridge auto-register)
- `worker_jobs.requested_by` — server-derived requester identity on every enqueue, used to scope
  `GET /api/jobs`(`/[id]`) to the caller's own jobs (2026-07-22 pentest report remediation)
- `worker_jobs` idempotency-per-requester — adds two partial unique indexes (per-requester, plus a
  NULL-requester bucket for internal enqueues) **alongside** the existing global
  `UNIQUE(idempotency_key)` (that column-level constraint is NOT dropped in this PR). This is
  Phase 1 of a two-phase rollout — dropping the old global constraint is deliberately deferred to
  a separate, later PR once this deploy is confirmed stable (round-5 review: shipping both phases
  in one PR would race `make deploy`'s migrate-then-roll-out ordering and cause a guaranteed
  enqueue outage)

### Security

- Ownership is now enforced on the diagnosis and compliance read paths too, not just jobs:
  `GET /api/diagnosis` (list), `GET /api/diagnosis/[id]`, `GET /api/diagnosis/[id]/download`, and
  `GET /api/compliance/runs` (list) + `GET /api/compliance/runs/[id]` all gate on owner-or-admin.
  Before this, any authenticated user could read or download another user's diagnosis report and
  read another user's CIS compliance run (kiro review: the security changelog omitted these)
- `POST /api/jobs` now requires auth and enforces ownership on `GET /api/jobs`(`/[id]`); the
  generic `report`/`compliance` job types were removed from its allowlist entirely — those job
  types trust client-supplied `report_id`/`run_id`/`requested_by` with no ownership check, so
  reaching them via the generic route was a cross-user IDOR write. They're only enqueueable via
  `/api/diagnosis` and `/api/compliance/run`, which compute `requestedBy` server-side
- Idempotency-key conflict lookup (`lib/jobs.ts`) is now scoped to the requesting user — a
  guessable, deterministic key (e.g. a diagnosis report key derived from the victim's email) could
  otherwise return another user's `job_id`/status and attach the attacker's payload to it
- `enqueueJob` now catches a `23505` unique_violation raised by the legacy global
  `UNIQUE(idempotency_key)` constraint above (it isn't the `ON CONFLICT` arbiter, so Postgres
  still enforces it independently) and falls back to the same requester-scoped lookup: a
  same-requester retry still dedupes cleanly, and a genuine cross-requester key collision now
  fails with a clean `409` (`IdempotencyKeyCollisionError`) instead of an opaque `500`. This
  **mitigates** the cross-user idempotency-key collision as an interim measure — full closure
  still requires the follow-up PR that drops the legacy global constraint (see the Phase 1/Phase 2
  note above; PR #195 round-6 review)
- `POST /api/jobs` now namespaces a caller-supplied `idempotency_key` as `u:<requester>:<key>`
  before it reaches the ledger. Because the legacy global `UNIQUE(idempotency_key)` is still
  enforced during Phase 1, an authenticated attacker could otherwise POST a victim's deterministic
  diagnosis key (`report:<email>:<tier>:<model>:<scope>:<hour>` — guessable from the email) to squat
  it, making the victim's own `POST /api/diagnosis` hit `23505`, fail its requester-scoped recovery
  lookup, and `409` + `markReportFailed` for that whole hour bucket. Namespacing makes squatting
  structurally impossible (a caller can only collide with their own keys) and closes the DoS
  **within this PR**, independent of the Phase 2 constraint drop. Server-minted keys (diagnosis,
  compliance) are unchanged — they already derive from the requester's own identity (PR #195
  round-7 review)
- `GET /api/compliance/runs/[id]` now uses the same dual-key (`identity()` + raw `sub`) ownership
  check as the list route and `GET /api/jobs/[id]`, instead of a direct `requested_by !==`
  comparison — a legacy sub-keyed run was visible in the list but 403'd on this detail route
  (PR #195 round-6 review)
- `/api/eks/[cluster]/register` now returns 413 (not a silent default-registration fallback) when
  the request body exceeds the size cap
- Request-body size caps (`readJsonBounded`) on several routes that previously read unbounded JSON
- Stabilize the aws-data route (4 fixes): raise the Steampipe statement timeout to 35s (cold multi-region wide scans exceeded the previous 15s) and the chat route `maxDuration` to 180s (a cold scan plus one self-correction plus a long analysis stream overran 60s); read all text blocks from the codegen response (a leading thinking block made the SQL parser return empty) and raise codegen `max_tokens` to 1024 and analysis `maxTokens` to 8192 (full listings were truncated); drop assistant turns starting with the fallback marker from codegen history (poisoned history); log SQL-generation and per-attempt failure reasons so fail-open never hides the cause.
- Stop aws-data answers claiming rows are missing and restore natural streaming: move the analysis context from a 2k-char JSON slice to compact TSV under a 24k-char budget with an explicit shown/total note, and drain SSE deltas through an adaptive typewriter buffer.
- Restore the eks-optimize collector: the curated Steampipe read policy had no EKS actions, so `aws_eks_cluster` got AccessDenied and collection returned zero rows — grant read-only `eks:Describe*`/`eks:List*` and log the per-leg collection summary on total failure.
- Resolve each Transit Gateway's region from inventory before querying: default-region clients silently returned nothing for off-region TGWs — the detail and metrics paths now fan out per-region clients with per-region degrade (partial results kept).

## [0.5.0] - 2026-08-02

First release of the **v2 line** (versioned independently from the v1 1.x line, starting at 0.5).

### Added

- **Platform — Terraform MSA, private edge & auth**
  - Rebuild the stack as a Terraform MSA (ADR-001): single `terraform/foundation/` root, partial S3 backend, feature-flag gates on every large feature (default false → `plan` = No changes) — CDK dropped.
  - Serve a fully private edge path: CloudFront (TLS) → VPC Origin `https-only:443` → internal ALB HTTPS:443 (regional ACM) → Fargate `awsops-v2-web` (arm64, root path — no basePath); no public ALB.
  - Authenticate at the edge (ADR-002): Cognito User Pool + Lambda@Edge RS256 JWKS verification (iss/aud/token_use) + PKCE public client; self-hosted `/login` form (BFF `InitiateAuth` mints a 12h `awsops_token`); keep the Hosted UI PKCE flow as a dark fallback.
  - Run web as a Next.js 14 thin-BFF exposing 80 API routes — enqueue heavy work, never run it inline.
  - Add the async worker backbone (ADR-009): `POST /api/jobs` → `worker_jobs` ledger + SQS → ESM (kill-switch) → idempotent dispatcher Lambda → Step Functions `$.runtime` Choice → Lambda (short) or `ecs:runTask.sync` Fargate (long/OOM) → status_updater + 5-minute reaper.
  - Ship a Makefile deployment flow: `make configure` (interactive TUI) / `deploy` / `agentcore` / `workers` / `migrate` / `upgrade`.
- **Data — Aurora & migrations**
  - Persist all app state in Aurora Serverless v2 (PG 17.9, 0.5–4 ACU, KMS CMK, RDS-managed master secret) via node-pg — replaces v1 `data/*.json`.
  - Add the v2 DB migration framework (`make migrate`): collision-free ULID files, advisory-locked, fail-loud, version-stamped `app_version` ledger; `make migrate-status`; `scripts/v2/upgrade.sh` (`make upgrade`): RDS snapshot → migrate → idempotency check → deploy (PREVIEW unless `CONFIRM=go`). Migrations in this line include `opencost_config`, `prevention_insights`, `eks_registrations`.
  - Feed inventory through a flag-gated warm Steampipe Fargate (FDW) + sync Lambda → Aurora pipeline (`steampipe_enabled`); back-fill v1 history via `backfill-*.mjs`.
- **Inventory — 41 resource types**
  - Compute (6): EC2, Lambda, ECS Clusters, ECS Services, ECS Tasks, ECR.
  - Storage & DB (11): S3, EBS Volumes, EBS Snapshots, RDS, DynamoDB, ElastiCache, ElastiCache Replication Groups, OpenSearch, OpenSearch Serverless, MSK, Neptune.
  - Network (17): VPC, Subnet, Route Table, NAT Gateway, Internet Gateway, Transit Gateway, Security Group, Route53 Records, CloudFront, CloudFront VPC Origins, ALB, NLB, Target Group, ALB Listener Rules, API Gateway (HTTP), API GW Integrations, API GW Routes.
  - Security (6): IAM Roles, IAM Users, IAM Policies, WAF Web ACLs, CloudTrail Trails, S3 Public Access.
  - Monitoring (1): CloudWatch Alarms.
  - Give every type facet filters with live counts, a state SegmentedControl, tailored highlight KPI cards, distribution donuts + Top-N bars, and a sectioned DetailPanel; flag EOL Lambda runtimes; add CloudTrail event lookup, summary + daily-trend APIs (up to 90 days), and per-type refresh (Steampipe → Aurora sync trigger).
- **EKS suite**
  - Overview with cluster filter + node drilldown; fleet pages for nodes/pods/deployments/services (server-side live aggregation; per-cluster failures degrade to `reachable:false`).
  - K9s-style read-only in-cluster explorer with per-object describe (secrets excluded).
  - Container cost via OpenCost: saved per-cluster config, 1-day allocation (KPI + per-pod cost), install-bundle download (values.yaml + install.sh, run out-of-band), install-status badge.
  - Cluster register/unregister + Access Entry status with onboarding guidance (Terraform grants Access Entry + AmazonEKSAdminViewPolicy, read-only); control-plane + Container Insights metrics; per-instance-type ENI IPv4 limits.
- **Diagnosis tiers — 12 services**
  - Provide range-scoped CloudWatch metric tables for EC2, RDS, ElastiCache, OpenSearch, MSK (broker nodes), DynamoDB, S3, EBS, Lambda, ALB, NLB, and EKS (layered: control plane / nodes / workloads / addons).
  - Attach collapsible per-service diagnosis guides in all 4 UI languages; add a Target Group health table and TGW detail section.
- **Network tools**
  - Network Flow Monitor: live NFM top-contributor queries (pod-level endpoints, 1-hour API window), End-to-End hop-path visualization, onboarding-aware menu gating.
  - DNS query logs: Route53 Resolver + CoreDNS analysis via Logs Insights aggregation (RCODE/type/top domains/NXDOMAIN/sources/firewall; resolver comparison with honest latency gaps).
  - IP addresses: ENI-based IP→resource lookup (15+ owner kinds), unused-EIP / detached-ENI detection, EKS pod-IP join.
  - Topology: read-only graph API (flow/infra classes, `?from=` subgraphs) with infra / resource / services views; AWS-console-style VPC Resource Map.
- **AI**
  - AI assistant: hybrid routing (regex fast-path + Haiku classifier, ADR-003) across 9 chat sections (network/container/data/security/cost/monitoring/iac/ops/observability) with cross-domain auto-synthesis; SSE streaming (markdown renders while streaming); thread history with search, per-thread and delete-all; slash menu, preset chips, follow-up suggestions, session stats bar, floating 🤖 launcher; Bedrock Sonnet 5 / Opus 4.8 / Haiku 4.5.
  - AgentCore (ADR-004): 9 section gateways (8 AWS domains + external-obs) + shared Strands Runtime + Memory + Code Interpreter, provisioned idempotently via boto3 with SSM as config source of truth; control-plane status page.
  - AI comprehensive diagnosis (ADR-008): 15-section parallel Bedrock rendering (bounded concurrency, per-section timeout isolation, `partial` degrade), md/docx/pdf artifacts via S3 proxy download, Intent Engine (`architecture_intent`), report management UI.
  - AI insights: cached insight cards on the Overview dashboard + admin-gated regeneration enqueue (fail-closed when the flag is off, duplicate-job dedup).
  - K8sGPT read-only in-cluster diagnosis per cluster (GET-only Result reads, admin + cluster allowlist, `k8sgpt_enabled`-gated).
  - Agent Space customization: skills/agents catalog CRUD with routing keywords and gateway/model/language selection (admin).
- **Cost**
  - Cost overview: 1m/3m/6m/12m period filter, per-service detail, Cost Explorer availability probe (1h cache, `?force=1`).
  - Container cost: OpenCost per-pod EKS cost incl. NFM per-pod transfer cost; Fargate daily/monthly cost estimates on ECS tasks and MTD cost on ECS clusters in inventory.
  - Bedrock cost: app token spend from `ai_usage_daily` aggregates + per-model usage metrics (client fan-out for "All accounts") on the Bedrock page.
- **Security & compliance**
  - Security findings: Public S3, open security-group ingress, unencrypted EBS, IAM users without MFA — derived read-only in the BFF from `inventory_resources`, with a re-sync endpoint.
  - Container-image CVE findings from ECR image scanning (v2-native successor to v1's Trivy CVE tab).
  - CIS compliance: run Powerpipe benchmarks as async Fargate `compliance` jobs with `compliance_runs`/`compliance_results` history and a static benchmark allowlist.
- **Integrations**
  - External datasources (8 kinds): Prometheus, Mimir, Loki, Tempo, ClickHouse, Jaeger, Dynatrace, Datadog — instance CRUD + credential storage (admin), SSRF-guarded connection test, per-kind default selection, read-only query execution, natural-language query drafting (review-only, never auto-executed), predefined diagnosis signals.
  - Integration registry under ADR-007 governance: egress connectors + ingress webhook sources, single Secrets Manager secret keyed by kind slug, schema introspection/cache.
  - Multi-account (ADR-011): account CRUD with `GetCallerIdentity` anti-spoof verification, per-account region enable/disable, STS AssumeRole read-only fan-out, account/scope selectors in the shell.
- **Operations**
  - Async job queue UI: enqueue/list jobs with per-job status lookup.
  - Per-user auto-diagnosis schedules executed by the worker `schedule_dispatcher`.
  - Diagnosis-completion email notifications via SNS with subscriber management (LIVE under ADR-007 governance).
  - Incident lifecycle (flag-gated, analysis-only per ADR-006): HMAC-signed webhook ingest with active/standby secret rotation, manual trigger, detail views, cross-incident prevention insights.
  - Actions framework (kill-switch gated): list/detail/execute split between integrations-write and mutating-actions gates, fail-closed on empty action names.
  - Operational self-healing (ADR-015, default-off): Aurora secret-rotation event → `ecs:UpdateService force-new-deployment` on the host's own web service only.
- **UI/UX**
  - 4-language UI (Korean/English/Chinese/Japanese) with a language toggle; per-language diagnosis guides.
  - 3 themes (Cobalt/Teal/Dark) with a theme toggle and theme-aware chart colors.
  - Sidebar IA: collapsible groups + 2-level subgroups + per-group overview pages with attention splits; CommandPalette; mobile bottom-tab bar and mobile nav.
  - Reusable UI kit: sortable DataTable, sectioned DetailPanel, StatCard / StatTile / Meter / StatePill / SegmentedControl, resizable panels.
  - Changelog modal + sidebar version display fed by the bilingual CHANGELOG.md.
- **Observability**
  - Monitoring hub: EC2/RDS fleet tabs + single-resource time series with range selection; CloudWatch alarm inventory page.
  - Chat/AgentCore operational telemetry: per-gateway call volume, success rate, and average latency surfaced in the UI.

### Changed

- **BREAKING:** v1 (CDK/EC2/Steampipe monolith, `/awsops` basePath) is decommissioned per ADR-016 —
  v2 serves at the root path with its own auth and data plane.

### Security

- AWS-resource mutation + autonomy frozen (ADR-005); BFF never proxies secrets; in-cluster reads are
  GET-only; auth tokens are write-only in the registration API.

## [1.9.0] - 2026-05-27

### Added

- Event-driven pre-scaling — Phase 1+2 (ADR-010) ([#13](https://github.com/whchoi98/awsops/pull/13))
  - New `/event-scaling` admin page: register events, collect historical CloudWatch metrics (ASG/RDS/MSK/EBS/ALB), Bedrock Sonnet 4.6 multi-phase warmup plan via `PLAN_JSON` marker, downloadable bash scripts per resource type (KEDA/HPA, Aurora reader, MSK partition expansion, ASG warm pool, EBS IOPS)
  - **Review-then-run**: scripts are downloaded for operator review; the dashboard never executes mutating actions
  - New API route `/api/event-scaling` (GET/POST/PUT/DELETE, admin-only)
  - New SQL query file `event-scaling.ts` with CloudWatch GetMetricData batch + resource-state queries
  - 3 new libraries: `event-scaling.ts` (data model + JSON persistence), `event-scaling-prompts.ts`, `event-scaling-scripts.ts`
- ADR-029 (Proposed): Mutating Action Framework — gate model for any future write actions (ADR-010 Phase 3 dependency)
- ADR-030 (Accepted): ECS Fargate + Aurora App State + Dual-Tier ECR
  - **Phase 1 foundation** (this release): `AwsopsDataStack` CDK stack provisioning Aurora Serverless v2 PostgreSQL 15.5 (0.5–4 ACU, writer + reader, KMS-encrypted, IAM auth, private subnets), idempotent 7-table schema (`infra-cdk/data/schema.sql`), app-side pg Pool (`src/lib/db.ts`) with DSN/discrete env var resolution, and deploy script `scripts/13-deploy-aurora.sh` (deploy / schema / status / dsn subcommands)
  - Gated behind `cdk deploy AwsopsDataStack -c enableAurora=true` — default-off, doesn't affect existing single-host deployments
  - **Phase 1 dual-write** (next release): 7 source files will gain Aurora write alongside the current `data/*.json` write; reads stay on JSON until 7-day parity gate clears
- AI code-review workflow ([#12](https://github.com/whchoi98/awsops/pull/12)) — automated PR reviews via GitHub Actions invoking Claude
- Test coverage analysis and improvement plan ([#11](https://github.com/whchoi98/awsops/pull/11)) — `docs/TEST-COVERAGE-PLAN.md` with current gaps and prioritized targets

### Fixed

- Zombie connection cleanup hardened to survive Steampipe FDW hangs — uses a dedicated short-lived `Client` (not pool) so it works even when the pool is exhausted; threshold lowered to 90s for Cost Explorer / IAM summary FDW paths
- CIS benchmark fails with `relation does not exist` in single-account mode — schema resolution fixed for non-aggregator setups
- Benchmark parameter validated against allowlist before shell invocation (prevents command injection)
- `global.anthropic.claude-sonnet-4-6` model ID used for alert diagnosis (was returning a 4xx with the regional ID)

### Infrastructure

- New CDK stack `AwsopsDataStack` (`infra-cdk/lib/awsops-data-stack.ts`) — opt-in via `enableAurora` context flag
- `infra-cdk/data/schema.sql` is source-controlled (negation rule added to `.gitignore`)
- 4 CDK stacks total: `AwsopsStack`, `AwsopsCognitoStack`, `AwsopsAgentCoreStack`, `AwsopsDataStack`

### Documentation

- ADR-029 (Proposed), ADR-030 (Accepted) — 2 new ADRs (29 → 30)
- `docs/architecture.md` — Future: ECS Fargate + Aurora Migration section, data-layer description for Aurora

## [1.8.1] - 2026-04-23

### Added

- Alert-triggered AI diagnosis pipeline (ADR-009): automatic root cause analysis from external alert sources ([#10](https://github.com/whchoi98/awsops/pull/10))
  - Webhook endpoint (`/api/alert-webhook`) for CloudWatch Alarms (SNS), Prometheus Alertmanager, Grafana Alerting, SQS, and generic webhooks
  - Alert correlation engine: groups related alerts into incidents (30s buffer, time/service/resource matching, dedup, severity escalation)
  - Investigation orchestrator: auto-selects collectors + datasource queries based on alert context, change detection (CloudTrail + K8s rollouts)
  - Bedrock Sonnet root cause analysis with structured output (timeline, remediation, prevention)
  - `AlertContext` scopes collector queries to firing alert's services/resources/namespaces (±10min window)
  - Slack notification client (Block Kit, severity-based channel routing, thread updates for webhook + bot modes, resolved state)
  - Knowledge base with monthly summary persistence (`data/alert-diagnosis/summary-YYYY-MM.json`) and past incident similarity search
  - SQS background poller, Alert Settings admin page (`/alert-settings`)
  - HMAC-SHA256 webhook authentication and rate limiting
  - Active incidents exposed via `GET /api/alert-webhook`; header badge + home card poll every 30s
- Documentation expansion:
  - 18 new ADRs (011-028) covering datasources, SNS, reports, Bedrock model, cache warmer, Cognito, SSE, HMAC, adminEmails, CDK split, multi-route, i18n, code interpreter, CloudFront
  - 5 new runbooks: alert pipeline, cache warmer, Cognito auth, deploy flow, multi-account
  - 11 new module CLAUDE.md files (docs/, runbooks/, decisions/, agent/, scripts/, tests/, infra-cdk/, ai-diagnosis/, alert-settings/, k8s/, collectors/)
  - Web guide: new `monitoring/ai-diagnosis.md` and `monitoring/alerts.md` pages (KO+EN), intro/FAQ updates
- `LICENSE` file (MIT)

### Fixed

- Report download buttons use proxy URLs instead of raw S3 presigned URLs (STS session expiry fix)
- SSRF protection for SNS SubscribeURL, admin auth for alert config, PromQL/LogQL injection prevention
- Alert correlation: bounded retry, timer cleanup, dedup map cap, rate limit hardening
- Collector dynamic import restricted to code files via `webpackInclude` magic comment (prevents CLAUDE.md from breaking build)
- `global.anthropic.claude-sonnet-4-6` model ID used for alert diagnosis
- Duplicate AI diagnosis menu item removed from sidebar
- Unused `batchTopics` variable removed; env var replacement fixed
- Dynamic `reportBucket` config restored; 30min stale timeout
- SNS→SQS queue + DLQ + SNS subscription auto-created in `setup-alert-pipeline`
- SNS email notifications strip markdown to plaintext

### Security

- `.gitignore` tracks `.env` + `.env.*`; `.env.example` allowlisted

## [1.8.0] - 2026-04-07

### Added

- External datasource integration with 7 observability platforms: Prometheus, Loki, Tempo, ClickHouse, Jaeger, Dynatrace, Datadog ([#10](https://github.com/whchoi98/awsops/pull/10))
- Datasource management page (`/datasources`) with CRUD, connection test, and auth configuration
- Datasource Explore page (`/datasources/explore`) with direct query execution and AI query generation (natural language to PromQL/LogQL/TraceQL/SQL)
- Multi-datasource AI correlation: cross-analyze external metrics with AWS resources via `datasource` route
- AI routing expanded from 10 to 11 routes (added `datasource` route for external platform queries)
- EKS Access Entry status display and kubeconfig registration ([#11](https://github.com/whchoi98/awsops/pull/11))
- EKS Service Resources tab with clickable navigation and node ENI traffic metrics
- AI comprehensive diagnosis with 15-section Bedrock Opus analysis ([#13](https://github.com/whchoi98/awsops/pull/13))
- Diagnosis report export to DOCX, Markdown, and browser Print-to-PDF
- Scheduled auto-diagnosis (weekly/biweekly/monthly) via report scheduler
- Print-friendly report page (`/ai-diagnosis/report`) with A4 page breaks
- SSRF protection with allowlist-based private network access and defense-in-depth URL validation
- Converse Stream API for multi-route synthesis with real-time SSE streaming
- Typing effect simulation for AgentCore gateway responses
- Automatic zombie PostgreSQL connection cleanup (queries running longer than 5 minutes)
- App version displayed in sidebar, auto-read from package.json

### Fixed

- Exclude Steampipe internal FDW connections (`client_addr IS NULL`) from zombie cleanup
- Remove monitoring queries from cache warmer to prevent pg pool exhaustion from slow CloudWatch FDW calls
- Add time range filters to all monitoring metric queries to prevent unbounded query execution
- Prevent AI chat bubble width jump during SSE streaming ([#8](https://github.com/whchoi98/awsops/pull/8))
- SQL injection prevention: sanitize nodeName and validate ENI IDs before SQL interpolation in EKS pages
- Add missing `involved_object_kind`, `involved_object_name`, `count` columns to warningEvents query
- Fix undefined `errorFile` variable in benchmark route
- Add missing `ClipboardCheck` icon import in Sidebar

### Security

- SSRF defense in depth: URL validation in `datasource-client.ts` protects all outbound fetch paths including AI route
- Admin-only access enforced on datasource query and AI query generation actions
- IPv6 private/link-local address detection added (`fc00::/7`, `fe80::/10`)
- Regex capture groups for safe Tempo/Jaeger trace ID URL insertion
- Remove hardcoded S3 bucket with account ID from report route, read from `config.reportBucket`

## [1.7.0] - 2026-03-24

### Added

- Multi-account support with Steampipe Aggregator pattern (`aws` = all accounts, `aws_{id}` = single account)
- Account management page (`/accounts`) with add/remove/test functionality (admin-only via `adminEmails` config)
- `AccountSelector` dropdown and `AccountBadge` component for per-account navigation
- `buildSearchPath(accountId)` for per-account query scoping and `runCostQueriesPerAccount()` for cost data merging
- `account_id` column added to all 25 SQL query files for multi-account filtering
- Cross-account IAM role setup script (`scripts/11-setup-multi-account.sh`)
- Real-time Bedrock streaming via `InvokeModelWithResponseStreamCommand` with SSE chunk events
- Background cache pre-warming (`cache-warmer.ts`) for dashboard queries on 4-minute interval
- Cache warmer status bar displayed on dashboard, monitoring, and AgentCore pages
- Configurable customer logo in sidebar (`customerLogo`, `customerName`, `customerLogoBg` in config)

### Changed

- All 35 pages integrated with `useAccountContext()` for multi-account awareness
- DataTable auto-adds Account column when multi-account data detected
- Cache key format changed to `sp:{accountId}:{sql}` for per-account cache isolation
- Config `accounts[]` array manages accounts without code changes
- Deployment scripts expanded to 11 steps (Step 11: multi-account setup)

### Fixed

- Pool exhaustion prevention with `RESET search_path` failure handling and connection destruction

### Security

- **CRITICAL**: AssumeRole audit logging with structured JSON for CloudWatch tracking
- **CRITICAL**: ExternalId required for cross-account AssumeRole (Confused Deputy prevention)
- **HIGH**: Admin endpoint rate limiting (5 req/min/user, HTTP 429)
- **HIGH**: Alias/Region input validation (64-char limit, regex pattern)
- **HIGH**: Replace `execSync` with `execFileSync` to prevent shell injection ([#6](https://github.com/whchoi98/awsops/pull/6))

## [1.6.0] - 2026-03-21

### Added

- i18n support with Korean/English language toggle (React Context + localStorage)
- 500+ translation keys in `translations/en.json` and `ko.json`
- AI responses follow language setting (English or Korean output)
- Bedrock monitoring page (`/bedrock`) with per-model usage dashboard (CloudWatch + AWSops token tracking)
- Account Total vs AWSops usage comparison charts
- Token cost display in AI chat (input/output tokens, USD cost)
- ECS container cost page (`/container-cost`) with Fargate pricing and Container Insights metrics
- EKS container cost page (`/eks-container-cost`) with OpenCost API and request-based fallback
- OpenCost installation script (`06f-setup-opencost.sh`) for Prometheus + OpenCost on EKS
- AgentCore Memory Store for conversation history persistence (365-day retention, per-user isolation)
- Conversation history toggle panel at bottom of AI Assistant page

### Changed

- Default Bedrock dashboard time range from 24 hours to 7 days
- Cross-region model IDs added to Bedrock pricing map

## [1.5.2] - 2026-03-15

### Added

- EBS page (`/ebs`) with volumes, snapshots, encryption status, EC2 attachment mapping, idle volume detection
- MSK page (`/msk`) with Kafka clusters, broker node metrics table (CPU/Memory/Network), KRaft controllers
- OpenSearch page (`/opensearch`) with domains, encryption (N2N/At-Rest), VPC config, cluster metrics
- Resource Inventory page (`/inventory`) with 18 resource count trends, multi-line chart, cost impact estimation ([#1](https://github.com/whchoi98/awsops/pull/1))
- CloudWatch metrics tables for MSK, RDS, ElastiCache, and OpenSearch (progress bars + metric values)
- Valkey engine support in ElastiCache with color-coded engine badges
- Cost Explorer MSP/Direct Payer auto-detection at install time
- Cost snapshot fallback showing last known data on query failure
- AgentCore config externalized to `data/config.json` (no hardcoded account ARNs)
- MCP tool usage inference from response keywords displayed as badges in AI chat
- AgentCore Memory with auto-save (question/summary/route/tools/response time per conversation)

### Changed

- Dashboard cards expanded with EBS, MSK, OpenSearch in Network & Storage row
- Pool max connections increased from 3 to 5, batch size from 3 to 5
- Multi-route fallback to Bedrock Direct added, timeout increased from 60s to 90s
- Sign Out moved from Header to Sidebar (next to logo)

### Fixed

- HttpOnly cookie sign-out via server-side API (`POST /api/auth`) instead of client-side deletion

## [1.4.0] - 2026-03-13

### Added

- Multi-route AI classification: 1-3 gateways called in parallel with Bedrock response synthesis
- AgentCore dashboard page (`/agentcore`) with Runtime status, 8 Gateway cards, 125 tool inventory
- AgentCore status API (`/api/agentcore`) for Runtime/Gateway state queries
- CloudFront page (`/cloudfront-cdn`) with distributions, origins, aliases, WAF, protocol settings
- WAF page (`/waf`) with Web ACL list, rules, IP sets
- ECR page (`/ecr`) with repositories, scan config, encryption, tag mutability
- Sign Out button in Header with cookie deletion and Cognito re-authentication
- S3 Bucket TreeMap visualization by region with Public/Versioned/Standard color coding
- S3 IAM Roles section showing roles with S3 access
- RDS Security Groups with inbound rules and chained resource display
- RDS CloudWatch metrics: CPU, Memory, Connections, IOPS, Storage mini-charts
- ElastiCache Security Groups and CloudWatch metrics
- Monitoring instance detail view with full-screen metrics and date range filter (1h/6h/24h/7d/30d)
- Resource Topology redesign: Infrastructure Graph/Map views + Kubernetes 4-column resource map
- VPC Resource Map with AWS Console-style 4-column layout and click highlight
- EKS node cards with CPU/Memory progress bars and ENI detail view
- Cost Explorer period filter, service filter, projected monthly cost, and MoM change

### Changed

- Dashboard layout redesigned to 18 cards (6x3) with 1:1 sidebar mapping
- CIS Compliance updated to v4.0.0 baseline
- AI Assistant header styled to match EC2/VPC pages with ONLINE badge

### Fixed

- PieChart/BarChart Steampipe bigint string to `Number()` conversion across 8 pages
- Cost query `COALESCE(unblended, blended, 0)` for accounts with null blended_cost
- Multi-route build TypeScript implicit any type errors

## [1.3.0] - 2026-03-12

### Added

- 18 dashboard StatsCards (6x3 layout) with 1:1 sidebar menu mapping and sub-metrics
- CIS Compliance pass rate display with alarm/skip/error breakdown
- Monthly Cost sub-metrics: daily average, last month comparison, MoM change
- SSE streaming in AI Assistant with real-time progress indicators
- Response time display, clipboard copy, and follow-up question suggestions in AI chat
- EC2 memory/network info via `aws_ec2_instance_type` JOIN
- Multi-filter support in EC2: text search + State + Instance Type + VPC dropdown
- K8s Overview node cards with CPU/Memory usage progress bars
- K8s node detail view with ENI cards, per-ENI traffic, and Pods table
- EKS Explorer: Status/Node filters, pagination (25/50/100/200), cluster selector
- Route Table tab in VPC with associations, routes, and target/state details
- TGW Route Tables and Attachment detail views

### Changed

- Sidebar font size increased (`text-sm` to `text-[15px]`), icon size 16px to 18px
- StatsCard auto-shrink for long values, unified `h-full` card height

### Fixed

- RDS/ElastiCache metric chart overlap resolved with direct Recharts rendering
- Monitoring EC2 detail chart sizing with dedicated Recharts components
- K8s `parseMiB` const hoisting issue resolved by moving function outside component
- AgentCore `bedrock-agentcore:*` permission and `<tool_call>` tag cleanup
- Bedrock region changed from us-east-1 to ap-northeast-2 (global.* inference)
- Cognito custom domain `SupportedIdentityProviders` and callback URL path fixes

## [1.2.0] - 2026-03-11

### Added

- Network Gateway (17 tools) split from Infra Gateway for VPC, TGW, VPN, ENI, Firewall, Reachability, Flow Logs
- Container Gateway (24 tools) split from Infra Gateway for EKS, ECS, Istio
- AI test script `scripts/test-ai-routes.py` with interactive menu, 104 questions, 9 categories, content validation
- Test guide `docs/AI_TEST_GUIDE.md` with usage, output interpretation, and troubleshooting

### Changed

- **BREAKING:** Infra Gateway (41 tools) split into Network (17) + Container (24) for 54% faster container responses
- Gateway count increased from 7 to 8, route count from 9 to 10
- Bedrock region changed to ap-northeast-2 with global.* inference profile for ~20% latency reduction
- Benchmark route Steampipe password changed from hardcoded to dynamic lookup

### Fixed

- AgentCore permission failure with missing `bedrock-agentcore:*` in IAM role
- EKS access entry `arn:aws:sts::` to `arn:aws:iam::` format conversion
- K8s PVC `capacity`/`access_modes` JSONB serialization error with `::text` casting
- AgentCore response `<tool_call>` tag exposure cleaned with regex removal
- Cognito custom domain `SupportedIdentityProviders` and callback URL path

## [1.1.0] - 2026-03-07

### Added

- 7 role-based AgentCore Gateways replacing single gateway (Network/IaC/Data/Security/Monitoring/Cost/Ops)
- 19 Lambda functions as MCP tool targets with 125 total tools
- Dynamic gateway routing via `payload.gateway` parameter in `agent.py`
- 9-route priority keyword-based routing in `route.ts`
- Role-specific system prompts for each gateway specialist
- `create_targets.py` script for automated Gateway Target creation
- All 16 Lambda source files version controlled under `agent/lambda/`

### Changed

- **BREAKING:** Single gateway (29 tools) replaced with 7 specialized gateways (125 tools) for improved tool selection accuracy
- `network-mcp` rewritten from 1 tool (693B) to 15 tools (17KB)
- `steampipe-query` upgraded from boto3 keyword fallback to real SQL via pg8000
- Legacy gateway (`awsops-gateway-g0ihtogknw`) removed

## [1.0.1] - 2026-03-07

### Added

- CDK infrastructure stack (`awsops-stack.ts`) with VPC, EC2, ALB, CloudFront
- Cognito User Pool with OAuth2 Authorization Code flow
- Lambda@Edge (Python 3.12, us-east-1) for CloudFront JWT authentication
- AgentCore Runtime with Strands agent (arm64 Docker, ECR)
- AgentCore Gateway with MCP protocol and Code Interpreter
- 4 sub-step AgentCore scripts: Runtime (6a), Gateway (6b), Tools (6c), Interpreter (6d)
- Claude Code project scaffolding with auto-sync hooks and module documentation
- Git commit-msg hook to auto-strip Co-Authored-By lines

### Fixed

- CloudFront CachePolicy TTL=0 rejection resolved with managed `CACHING_DISABLED`
- ALB Security Group rules limit with CloudFront prefix list 120+ IPs consolidated to port range
- EC2 UserData Steampipe installation running as root instead of ec2-user
- Steampipe listen mode changed from `local` to `network` for VPC Lambda access
- Gateway Target API structure corrected to `mcp.lambda` with `credentialProviderConfigurations`
- Code Interpreter naming restriction: hyphens changed to underscores
- psycopg2 Lambda incompatibility resolved by switching to pg8000

## [1.0.0] - 2026-03-07

### Added

- AWSops Dashboard with 21 pages and 5 API routes
- Next.js 14 (App Router) with Tailwind CSS dark navy theme
- Steampipe embedded PostgreSQL integration (380+ AWS tables, 60+ K8s tables)
- Recharts metrics visualization and React Flow network topology
- Powerpipe CIS v1.5~v4.0 benchmarks
- AI routing: Code Interpreter, AgentCore, Steampipe+Bedrock, Bedrock Direct
- Bedrock Claude Sonnet/Opus 4.6 integration

[Unreleased]: https://github.com/aws-samples/sample-awsops/compare/v0.11.0...dev
[0.11.0]: https://github.com/aws-samples/sample-awsops/releases/tag/v0.11.0
[0.10.1]: https://github.com/aws-samples/sample-awsops/releases/tag/v0.10.1
[0.9.0]: https://github.com/whchoi98/awsops/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/whchoi98/awsops/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/whchoi98/awsops/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/whchoi98/awsops/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/whchoi98/awsops/releases/tag/v0.5.0
[1.8.1]: https://github.com/whchoi98/awsops/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/whchoi98/awsops/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/whchoi98/awsops/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/whchoi98/awsops/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/whchoi98/awsops/compare/v1.4.0...v1.5.2
[1.4.0]: https://github.com/whchoi98/awsops/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/whchoi98/awsops/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/whchoi98/awsops/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/whchoi98/awsops/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/whchoi98/awsops/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/whchoi98/awsops/releases/tag/v1.0.0

---

<a id="korean"></a>

# 한국어

이 프로젝트의 모든 주요 변경 사항은 이 파일에 기록됩니다.
이 문서는 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)를 기반으로 하며,
[Semantic Versioning](https://semver.org/spec/v2.0.0.html)을 따릅니다.

**작성 규칙:** 기능별로 실제 사용자에게 보이는 최종 동작을 서술하며, 카테고리별로 기능당 1개 항목만 둔다(공유 마이그레이션 목록처럼 여러 기능에 걸치는 인프라/스키마 항목은 별도의 한 줄로 두어도 된다). PR 번호·CI 리뷰 라운드 번호·시도 횟수는 적지 않는다 — 그런 정보는 git 히스토리와 PR 스레드에 남는다. 같은 기능에 대한 이후 수정이 이전 항목을 대체하면 새 항목을 추가하지 말고 기존 항목을 고쳐 쓴다.

## [Unreleased]

### Added

- AI 채팅 AWS 도구: 네트워크, 데이터, 모니터링, CloudTrail, IaC, OpenSearch, ECS, EKS 도구가 선택 인자 `region`을 받아 해당 리전의 리소스를 조회합니다. 이제 홈 리전 밖의 리소스에 대해서도 답할 수 있습니다. 모든 AWS 호출이 그 리전을 따르는 도구에만 이 인자가 노출되고, 형식이 틀린 리전은 홈 리전으로 조용히 바꾸지 않고 거부합니다. 인자를 생략하면 지금처럼 홈 리전을 조회합니다.

### Changed

- AI 채팅 활성 알람 조회: ALARM 상태 알람을 모든 페이지에 걸쳐 읽고 최대 50개를 돌려줍니다(이전에는 첫 응답에서 20개). 알람마다 조치 필요, 오토스케일링 scale-in 알람, 누락 데이터를 위반으로 처리한 알람, 30일 넘게 ALARM 상태인 알람 중 하나로 분류하고, 조치가 필요한 알람을 먼저 보여 줍니다.

### Fixed

- Kubernetes 서비스 그래프: 이름이 같지만 종류가 다른 워크로드(예: 둘 다 `api`인 Deployment와 StatefulSet)가 더 이상 datastore·trace 링크를 공유하지 않습니다. Pod가 모두 not ready인 Service도 워크로드 링크를 유지하고, 완료되거나 실패한 Pod는 재사용된 Endpoints IP를 차지하지 않습니다. 실패했거나 형식이 틀린 클러스터 내부 조회, 존재하지 않는 Service를 가리키는 Ingress backend, Kubernetes가 1000개 주소에서 잘라 낸 Endpoints를 가진 Service는 빈 것으로 그리지 않고 그래프 노트에 각각 명시합니다. MSK 클러스터 하나는 datastore 노드 하나로 표시되고, ExternalName Service는 자신이 가리키는 관리형 datastore와 연결되며, load balancer로 이어지는 DNS CNAME 체인을 그립니다. 워크로드가 headless Service와 ClusterIP Service 뒤에 함께 있으면 trace·datastore 엣지는 ClusterIP Service에 붙습니다.
- AI 채팅 ECS·EKS 조회: ECS 서비스 목록이 첫 페이지에서 멈추지 않고 페이지네이션으로 모든 클러스터를 훑으며, 비정상 서비스와 읽지 못한 클러스터를 명시합니다. EKS 클러스터 상세에는 관리형 노드 그룹 상태가 포함되고, 읽지 못한 클러스터나 노드 그룹은 빈 목록이 아니라 미평가로 표시합니다.
- AI 진단 metric 근거: 모든 metric 요약에 통계 종류, 집계 주기, 14일 조회 기간을 표기합니다. 데이터 포인트가 없는 metric도 마찬가지여서, 보고된 값을 다른 통계나 기간의 값으로 오해하지 않습니다.
- 네트워크 토폴로지(`/topology/network`): 마지막 수집 스윕이 실패했거나 일부만 끝났거나 한 번도 실행되지 않았거나 오래된 인벤토리 유형을 모두 표시하고, 읽기 한도로 일부만 불러온 선택 VPC와 리소스 유형을 이름으로 알려 줍니다. 이제 수집이 덜 된 VPC가 비어 있는 VPC와 똑같이 보이지 않습니다. 계정 레지스트리에 host 행이 없어도 host의 VPC는 VPC로 표시되고, 참여 계정을 선택하면 RAM으로 공유된 VPC가 나타나며, RDS Proxy는 해당 서브넷에 그려지고, Transit Gateway 피어링·VPN·Direct Connect 등 VPC가 아닌 연결은 조용히 버리지 않고 그리거나 개수로 셉니다. 상세 읽기는 선택한 VPC와 리소스 유형을 번갈아 읽어 큰 VPC 하나가 다른 VPC를 밀어내지 않고, Transit Gateway마다 외부 연결 수에 상한을 두고 나머지는 개수로 알리며, 읽기 한도로 행이 잘렸을 수 있는 VPC는 인벤토리에 없다고 단정하지 않고 펼칠 수 있게 둡니다.
- 통합 서비스 렌즈: 요청 흐름·인프라 그래프가 오래됐거나, 일부만 수집됐거나, 상한에 도달했거나, 이전 결과로 유지된 경우에도 같은 AWS 리소스가 서로 무관한 여러 노드로 갈라지지 않고 한 노드로 남으며, 해당 레이어는 최신 아님으로 표시합니다. 접힌 수집 범위 목록 밖에서 최신이 아닌 소스, 상시 NFM·Kubernetes 소유권 한계 외의 수집 공백, 발행 한도로 생략된 노드·관계 수를 보여 주고, 그런 소스에서만 읽은 노드와 관계는 흐리게 표시합니다. 검색 결과가 하나면 호출자·의존 대상과 함께 열고, 그 밖의 검색은 연결 관계가 생략됨을 알립니다. 이름이 같은 서비스는 클러스터·네임스페이스 또는 범위 미확인을 함께 표시하고, 서비스 목록이 잘리면 그 사실을 알립니다. AI 서비스 조회에도 같은 수집 범위 안내를 덧붙입니다. 수동 발행은 12자리 HOST_ACCOUNT_ID가 없으면 실패하고, host 계정에 연결하지 못한 실행 중 ECS 서비스 태스크를 수집 공백으로 보고합니다.
- 인프라 토폴로지(`/topology/infra`와 리소스 관계 그래프): 저장된 인프라 그래프가 VPC 엔드포인트, OpenSearch VPC 도메인, MSK 클러스터를 해당 VPC·서브넷·보안 그룹에 배치합니다. 모든 서브넷과 보안 그룹을 소속 VPC에 연결하므로 보안 그룹으로만 닿는 리소스(ElastiCache, Neptune, Aurora 클러스터)도 VPC까지 경로가 생기고, 리소스 관계 그래프는 보안 그룹 간 참조를 그리고 허용된 프로토콜·포트를 각 엣지에 담습니다. 이 추가 정보 때문에 큰 계정이 게시 한도를 넘으면 그래프 전체를 보류하지 않고 보안 그룹 참조, 그다음 VPC 연결 순으로 뺍니다. 규칙이 참조하는 그룹이 유난히 많은 보안 그룹은 보안 그룹 인벤토리 전체를 보류하지 않고 그 그룹의 참조만 빼고 표시합니다. 맵 탭은 VPC·서브넷·Transit Gateway를 소유 계정과 리전 기준으로 식별해 다중 계정 범위에서 공유 VPC·서브넷·Transit Gateway가 한 번만 나타나고, Transit Gateway 연결을 host뿐 아니라 모든 계정 범위에서 동기화된 attachment로 그리며, 서브넷 행을 불러오지 못한 리소스를 VPC 바로 아래에 조용히 그리지 않고 표시하고 개수를 알려 줍니다.
- AI 진단 계정 선택: 등록되지 않았거나 비활성화됐거나 형식이 틀린 계정, 또는 전체 계정을 한 번에 지정한 진단 요청은 host 계정을 조용히 진단하지 않고 400으로 거부합니다. 계정 조회가 실패하면 503을 돌려줍니다. 거부된 요청은 리포트와 job을 만들지 않고, 계정을 지정하지 않거나 null로 보내면 지금처럼 host 계정을 진단합니다.
- 사이트 흐름 요청 경로: Application Load Balancer로 전달하는 대상 그룹은 그 로드 밸런서까지 이어지고, 버전이나 별칭이 붙은 Lambda 통합은 해당 함수로 연결됩니다. CNAME 레코드나, 추적 중인 CloudFront 배포·로드 밸런서로 끝나는 별칭 체인 레코드도 도메인의 흐름을 엽니다(체인을 거쳐 도달한 구간은 추론으로 표시). 추적하지 않는 로드 밸런서를 가리키는 레코드는 이름이 같은 CloudFront 배포에 더 이상 연결되지 않고, 이름이 같은 WAF 웹 ACL은 따로 표시됩니다. HTTP 엔드포인트, Cloud Map 서비스, 동기화되지 않은 로드 밸런서로 가는 API Gateway 통합은 엔드포인트의 쿼리 문자열 없이 미확인 백엔드로 그립니다. 불러온 인벤토리에서 AWS 리소스(로드 밸런서, API Gateway 원본이나 백엔드, CloudFront 원본 그룹)를 찾지 못한 구간은 점선과 안내로 표시하고, DNS 레코드에 가중치·장애 조치 같은 라우팅 정책이 있는 도메인은 실제 요청이 강조된 경로 중 하나만 따른다고 알려 주며, ECS·EC2·Lambda 대상에서 끝나는 흐름은 그 이후의 서비스 호출과 데이터 저장소를 수집하지 않는다고 알려 줍니다. 경로를 입력하면 모든 통합을 강조하지 않고 그 경로가 선택하는 API Gateway 라우트만 따라가며, 미확인 백엔드로 가는 라우트도 포함합니다. 요청 메서드를 알 수 없으므로 메서드마다 완전 일치, greedy `{proxy+}` 라우트, `$default` 순으로 고른 라우트를 모두 따라갑니다. 일치하는 라우트가 없는 경로, 통합이 그려지지 않은 라우트, WebSocket API, 읽을 수 없는 라우트 키, 인벤토리에 없는 API 스테이지에 따라 라우트가 달라지는 경로는 API에서 강조를 멈추고 안내합니다. 인벤토리가 큰 경우 흐름을 더 빨리 만듭니다.

## [0.11.0] - 2026-11-26

EC2 전원 상태와 사용자 지정 MCP 증명 마이그레이션의 원장 버전은 `2.0.0`입니다. 트레이스 추론 출처와 서비스 토폴로지 마이그레이션의 원장 버전은 `0.10.1`입니다. 이 네 건은 릴리스 커밋과 SQL 체크섬으로 식별할 수 있습니다.

### Added

- 네트워크 토폴로지 페이지: `/topology/network`가 중앙 인벤토리를 바탕으로 계정 간 네트워크 맵을 구성 기준으로 그립니다. 전체 맵은 VPC를 계정·리전 박스로 묶고, Transit Gateway 연결과 VPC 피어링으로 잇습니다. 연결은 CIDR가 아니라 attachment·피어링 ID로 매칭합니다. 선택한 계정 밖의 상대 VPC는 스텁으로 표시됩니다. VPC를 최대 4개 선택하면 AZ 열, public/private 서브넷, 리소스 타일로 구성된 AWS 다이어그램 스타일의 상세 보기가 열립니다. 인벤토리는 TGW attachment, VPC 피어링, VPC 엔드포인트도 수집하며, 이 항목들은 네트워크 그룹에 표시됩니다. 전체 맵의 검색과 연결된 리소스 필터는 상위 컨테이너·상대 연결 문맥·원본의 수집 범위 안내를 보존합니다. 리전 TGW 허브는 VPC 카드 위에 배치하고 연결선은 리소스 라벨 뒤에 표시합니다.
- 배포 시 모델 제공자 선택: 선택 Terraform 변수 `model_provider`로 채팅, 쿼리 생성, 합성, 라우팅, AI 진단에 쓸 모델 계열을 고릅니다. `mixed`(기본값, 기존과 동일), `bedrock_claude`(Bedrock의 Claude만), `bedrock_openai`(Bedrock의 GPT-6 Luna·GPT-6.1 Terra만, Claude 대체 없음), `anthropic_api`(Secrets Manager에 저장한 키로 Anthropic API의 Claude 사용) 중 하나입니다. Bedrock 모델 권한은 선택한 계열로 좁혀지며, `anthropic_api`는 Bedrock 모델 권한을 없애고 해당 시크릿 하나의 읽기 권한만 부여합니다. Anthropic API 사용량은 Anthropic이 청구하며 Bedrock 호출 로그를 읽는 AI 사용량·비용 화면에는 나타나지 않고, 교체한 키는 재배포 없이 반영됩니다.
- 채팅 커넥터 자동 등록: 선택 플래그 `connector_target_sync_enabled`를 켜면 ClickHouse·Prometheus·Loki·Tempo·Mimir 데이터소스를 추가할 때 해당 커넥터를 백그라운드에서 AgentCore 게이트웨이에 등록하므로, AgentCore 프로비저너를 다시 실행하지 않아도 게이트웨이가 target 등록을 마치면 채팅에서 사용할 수 있습니다. 이는 이 스택 자신의 게이트웨이 target 생성·갱신으로 범위를 한정한 ADR-005 owner-override 예외(ADR-023)입니다. worker는 먼저 게이트웨이가 이 스택 소유(이 스택의 AgentCore role과 IAM 인증)인지 확인하고, 게이트웨이가 없으면 job을 눈에 보이게 실패 처리합니다. 또한 이 스택의 커넥터 함수를 가리키는 awsops 소유 게이트웨이 target만 생성·갱신하고, 삭제하지 않으며, 다른 스택이 소유한 target은 건드리지 않습니다.
- PrivateLink 기반 교차 계정 관측 데이터소스 연결: 선택 입력 `privatelink_endpoints`가 다른 AWS 계정이 노출한 ClickHouse·Prometheus·Loki·Tempo·Mimir 엔드포인트 서비스로 가는 인터페이스 엔드포인트와 제한된 보안 그룹을 만들어, 커넥터 Lambda가 피어링이나 공용 경로 없이 비공개로 접속합니다. 선택 입력 `privatelink_zone_name`은 `clickhouse.obs.awsops.internal`처럼 짧고 안정적인 이름의 프라이빗 DNS 영역을 추가하며, CNAME 레코드는 제공자가 연결을 수락한 뒤의 두 번째 단계(`privatelink_zone_records_enabled`)입니다. 엔드포인트별 `publish_dns`로 기존 연결을 유지하면서 새 레코드를 보류할 수 있고, 선택적인 dev CI 추가 설정은 보호된 tfvars를 다시 쓰지 않고 새 연결 이름을 병합합니다. 모두 기본값은 꺼짐이며, 제공자 측 설정·승인·롤백 절차는 PrivateLink 런북에 있습니다.
- AI 진단 근거 기반 6개 필러 리뷰(기본 꺼짐): `diagnosis_evidence_loop_enabled`를 켜면 리포트가 인벤토리·그래프·14일 지표·메모리 실측·Compute Optimizer 증거를 읽기 전용으로 제한된 범위만 수집하고, Well-Architected 필러별로 검토한 뒤 근거가 확인된 사실만 로컬에서 렌더링합니다. 분석은 `mixed` 또는 `bedrock_claude`의 지원되는 Bedrock Claude 진단 모델에서만 실행하며, 다른 제공자는 모델 호출 없이 `partial` 리포트를 받고 어떤 복구도 실행하지 않습니다. `diagnosis_network_evidence_enabled`는 Resolver 쿼리 로그·Network Flow Monitor·RDS Proxy 관측을 추가합니다. 선택 기능인 `diagnosis_managed_discovery_enabled`는 기존 Application Signals 의존성을 읽습니다. Omni 내부 어댑터는 space별 읽기 전용 자격 증명 IAM 범위가 검증될 때까지 비활성 상태이며 Terraform은 비어 있지 않은 space 맵을 거부합니다. 서비스 소속과 DNS 별칭은 구성 근거로 유지하며, 같은 텔레메트리로 인스턴스↔DB 호출을 중복 확정하지 않습니다. 멤버 계정은 허용 목록에 있는 `AWSopsReadOnlyRole`로만 읽고, 등록된 ExternalId를 함께 보냅니다. 멤버의 직접 X-Ray/네트워크 소스 누락은 managed Signals 수집 범위와 별도로 `member_xray_network_sources_unsupported`로 표시합니다. 한도에 걸리거나 확인되지 않았거나 실패한 증거는 정상이 아니라 불완전·누락·저하로 표시합니다. HTTP 응답을 끝까지 읽은 뒤 해제된 소켓의 timeout을 다시 설정하지 않으며 EOF와 응답 길이 검증은 유지합니다. 보고서 상단에서 6개 필러의 후보 생성·실패·기록 없음 상태와 종합 검토 전 후보 수를 확인할 수 있습니다. 후보는 종합 검토에서 제외될 수 있으며, 미평가 섹션은 정상으로 표시하지 않습니다. 소견에는 출처와 함께 확인 가능한 리전·수집 시각·관측 기간을 표시하고, 오래된 근거에는 이를 명시합니다. 표본 수집이거나 수집이 불완전하다고 명시된 근거에는 ‘해당 관측 범위’를 표시합니다. 근거 ID, 수집 범위 조건, 계정 및 리소스 참조를 포함한 상세 인용 정보는 인증 후 열람하는 보고서와 보관용 Markdown의 근거 부록에서 확인할 수 있습니다. 커버리지 목록은 중복을 제거하고 필러별 표로 정리합니다. 요약과 권고에는 현지화된 필러·심각도 라벨과 검증된 설명이 함께 나오고, 관리자용 의도 후보 패널은 리포트 아래에 표시됩니다. 계정 종합진단은 여섯 영역을 모두 표시하며 각 리소스는 관련 소견에 표시합니다. 최종 편집 에이전트가 운영자용 진단을 작성하고 별도 검증 단계가 각 문단을 검증된 진단 소견과 대조합니다. 상세 근거는 접힌 부록에서 확인할 수 있습니다. 고객 가이드 첫 장에는 핵심 리스크와 즉시 확인할 사항을 표로 제시하고, 아키텍처와 영역별 검증 절차·개선 판단 기준을 이어서 보여 줍니다. 목록 제목 맨 앞에 근거가 확인된 점검 주제를 표시하며, 서비스와 출처 태그는 보고서 상세 화면에서 볼 수 있습니다. 저장된 진단을 발표 화면으로 미리 보고 오프라인 HTML과 편집 가능한 PowerPoint로 내보내며 VPC 배치, 호출 표본, 수치 비교와 단계별 판단 기준을 표시합니다. 편집 문단이 일부만 승인되면 해당 문단만 사용합니다. 고객용 핵심 리스크에는 판단 가능한 소견을 담고, 수집 상태와 보류 사유는 감사용 Markdown과 근거 부록에서 확인할 수 있습니다.
- ENI와 DB 엔드포인트 기반 토폴로지 디스커버리: 인벤토리가 네트워크 인터페이스, RDS/Aurora 클러스터, RDS Proxy를 수집합니다(네트워크, 스토리지·DB 그룹). EKS 파드도 ECS 태스크도 아닌 로드밸런서 IP 타깃은 그 IP를 가진 네트워크 인터페이스의 소유 리소스로 판별됩니다. 대상은 로드밸런서(ARN으로 매칭하며, 요청 흐름이 그 로드밸런서로 이어집니다), Lambda 함수(인터페이스 하나가 여러 함수에 쓰일 수 있어 inferred로 표시), VPC 엔드포인트, NAT 게이트웨이, 기본 IP를 가진 인스턴스, 그리고 VPC·가용 영역 배치로 추론한 RDS 인스턴스 또는 클러스터입니다. RDS 추론 결과도 inferred로 표시됩니다. VPC CNI 파드 IP 같은 인스턴스의 보조 IP, RDS Proxy와 서브넷을 공유하는 RDS 인터페이스, 서로 다른 두 인터페이스가 같은 IP를 가진 경우, 인벤토리에 없는 소유 리소스는 판별하지 않고 사유를 남깁니다. 공유 VPC에서 여러 계정에 같은 인터페이스가 잡히면 내용이 일치할 때 하나로 셉니다. 트레이스의 DB 호스트는 인스턴스 엔드포인트뿐 아니라 Aurora writer·reader·사용자 지정 엔드포인트와 RDS Proxy 엔드포인트에도 연결됩니다. 저장된 요청 흐름·인프라 그래프에서 이 원천들은 세부 정보만 보강하며 수집 상태나 최신성을 바꾸지 않습니다. 원천이 없거나 실패했거나 오래됐거나 스냅샷 행 상한에 잘리면, 그 행과 그 원천에 기대는 추론을 모두 제외합니다(RDS 배치 추론에는 RDS 인스턴스와 RDS Proxy 읽기가 모두 완전해야 합니다). 라이브 요청 흐름 화면은 네트워크 인터페이스를 모든 페이지에 걸쳐 읽고, 성공한 동기화의 읽기만 사용하며, RDS 원천은 읽지 않으므로 RDS가 소유한 IP 타깃은 그 화면에서 판별되지 않고 RDS 배치 추론은 저장된 그래프에 맡깁니다. 네트워크 인터페이스 데이터는 private 주소만 보관합니다. 배치로 추론한 소유자는 서비스 + 네트워크 보기에서 식별 근거로 쓰지 않으며, 네트워크 인터페이스는 대시보드의 전체 리소스 합계에 포함되지 않고 리소스 추세에서 Core Resources 칩이 되지 않고 기본 숨김인 Other Resources 그룹에 표시됩니다. 새 수집은 기존 읽기 권한을 사용하며, 이를 실행하는 인벤토리 동기화 Lambda는 검토된 Terraform plan으로 업데이트됩니다.
- 토폴로지 내비게이션: 사이드바의 토폴로지 항목을 펼치면 사이트 흐름·인프라 배치·네트워크 토폴로지·서비스 맵으로 바로 이동할 수 있고, 토폴로지 화면에 있으면 자동으로 펼쳐집니다. 인프라 배치 그래프와 서비스 맵을 찾기 위해 화면 안의 작은 버튼을 쓰지 않아도 됩니다. 큰 요청 흐름·인프라 맵은 진입점 또는 VPC 선택부터 시작합니다. 기본 인프라 배치 그래프는 VPC·서브넷·리소스 종류로 범위를 좁히고 큰 카드 페이지로 탐색하며 보안 그룹 연결선은 선택하여 표시합니다. 서비스 맵은 서비스 상·하위 두 단계 경로와 선택형 워크로드 문맥을 표시하며 전체 그래프도 열 수 있습니다. 검색·반응형 맞춤·표시 건수는 범위별 식별자와 수집 경고를 보존하고, 공유 게이트웨이·DB를 거쳐 무관한 형제 경로까지 펼치지 않습니다. 통합 서비스 렌즈는 기본 비활성화이며, 발행된 Aurora 스냅샷의 출처·관측 시각·지표·수집 공백을 함께 표시합니다. 파일럿이 꺼져 있어도 다음 Web 릴리스 전에 service_topology 마이그레이션을 별도로 적용해야 합니다. topology_source_batches, service_topology_snapshots/entities/relations/heads 테이블, 읽기 뷰, service_topology_read 함수 및 전용 awsops_topology_reader 역할을 추가합니다.
- 사용자 가이드: `docs-site/`를 이 저장소의 GitHub Pages 사이트로 게시합니다(`dev` 브랜치 push 시 자동 배포, 또는 워크플로 수동 실행). 이전 개인 도메인 배포 대상을 이 저장소 기준으로 재조정하여 사이트 URL, 내비게이션·랜딩 페이지의 GitHub 링크, robots.txt sitemap, 알림 런북 상호 참조가 이 저장소를 가리키며, 기존 대시보드 링크와 개인 애널리틱스 트래커는 제거합니다.
- Kubernetes 서비스 그래프: 인프라 배치 페이지의 K8s 보기(`/topology/infra?view=k8s`)가 Ingress → Service → Pod → Node 컬럼 대신 Kiali 스타일의 네임스페이스별 그래프로 Ingress 게이트웨이, Service, 관리형 데이터스토어를 그립니다. 간선은 근거를 나타냅니다. 실선은 트레이스로 관측된 호출, 점선은 Pod 환경 변수와 ConfigMap에서 추론한 데이터스토어 연결, 가는 선은 Ingress/Service 라우팅입니다. 새 읽기 전용 `GET /api/eks/[cluster]/db-refs` 라우트는 서버에서 관리형 데이터베이스 호스트 이름(RDS/Aurora, ElastiCache, OpenSearch, MSK)만 추출해 동기화된 RDS, RDS Proxy, OpenSearch, ElastiCache 캐시 노드 및 복제 그룹(기본·리더) 엔드포인트와 맞춥니다. ConfigMap과 환경 변수 값은 버리고 Secret은 읽지 않으며 참조된 Secret 이름만 표시합니다. 데이터스토어는 해당 인벤토리 유형의 최근 동기화가 성공으로 끝났고 조회 중에 바뀌지 않았으며 조회가 페이지 상한 안에서 끝났을 때만 인벤토리 리소스와 연결합니다. 그렇지 않으면 연결하지 않은 호스트 이름으로 남기고 안내를 표시합니다. 트레이스 호출은 host 계정과 멤버 계정을 가리지 않고 등록된 모든 계정의 클러스터에 표시하며, 전부 읽은 전체 계정 클러스터 목록에서 클러스터 이름이 유일하고 서비스 스냅샷을 전부 읽었을 때만 그립니다. 다른 계정이나 리전에 같은 이름의 클러스터가 있거나 클러스터 목록을 일부만 읽으면 안내를 표시하고 호출을 그리지 않으며, 스냅샷을 일부만 읽으면 검사하지 못한 레코드 수를 알리고 호출을 그리지 않습니다. Route 53 별칭·CNAME 레코드는 로드밸런서 호스트 이름을 정확히 가리키는 Ingress 또는 LoadBalancer Service 게이트웨이에 연결됩니다. Route 53 레코드 조회가 상한에 도달하거나 실패하면 DNS 연결을 조용히 빠뜨리지 않고 안내를 표시합니다. 시스템 네임스페이스는 기본으로 숨기고, Service가 40개를 넘으면 네임스페이스를 접은 채 시작하며, Pod와 Node는 Service 상세 패널에서만 열립니다. MSK 호스트와 ElastiCache 구성 엔드포인트는 인벤토리에 엔드포인트가 없어 확인되지 않은 호스트 이름으로 남습니다. 네임스페이스 상자 안에서 Service는 네임스페이스의 호출 그래프가 충분히 작으면 호출 방향을 따라 배치되고, 그렇지 않거나 네임스페이스 안에서 호출이 없는 Service는 촘촘한 격자로 정렬됩니다.
- 사이트 흐름: `/topology`가 사이트 보기로 열리며(`?view=site`는 같은 보기의 별칭, 이전 요청 흐름 그래프는 `?view=flow`로 이동하고 클러스터 필터 등 요청 흐름 그래프 전용 매개변수가 붙은 이전 링크는 계속 그 그래프로 열림) 도메인을 고르면 DNS, CloudFront 동작, 로드밸런서와 리스너 규칙, 대상 그룹, EKS 워크로드(다른 등록 계정의 클러스터 포함), 트레이스로 관측된 서비스 호출과 데이터 저장소까지 요청 흐름을 묶음(클러스터) 그래프로 보여 줍니다. 경로를 입력하면 해당 분기를 강조하고 트레이스로 관측된 경로 템플릿(최근 60분)을 따라 게이트웨이 이후의 하위 서비스와 마지막 서비스의 데이터 저장소까지 이어 가며, 하위 호출이 없는 경로는 계측되지 않았거나 메시징을 거치는 구간일 수도 있습니다. 정적 원본에서 제공되는 페이지 경로는 경로 템플릿이 이름으로 일치하는 API 경로에 연결해 추론(파선)으로 표시하고, 일부만 추론된 묶음이나 연결은 강조선을 파선으로 그립니다. 판단할 수 없는 구간은 그리지 않고 안내로 알려 주며, 새로고침을 누르면 모든 근거를 다시 읽습니다(경로 집계는 최대 1분 동안 재사용될 수 있음). 도메인의 흐름이 화면에 있는 동안 AI 채팅의 내장 에이전트는 그 흐름을 맥락으로 삼아 답합니다(커스텀 에이전트에는 전달되지 않음). 흐름은 질문과 함께 화면 데이터로 전달되며(AI에 대한 지시가 아님) 대화 기록에는 저장되지 않고, 첨부되는 동안 채팅에 안내가 표시됩니다.

### Changed

- AI 작업 화면 사이드바: AI Assistant 대화 목록과 AI 진단 설정·리포트 목록을 192~384px로 조절하거나 숨길 수 있으며, 폭과 표시 상태를 브라우저에 저장합니다. 진단 본문과 사이드바는 독립적으로 스크롤되고 목차 이동은 본문 영역 안에서만 동작하며, 작은 화면에서는 목록이 오버레이로 열립니다.
- 전체 트레이스 집계 기반 서비스 맵: 표준 OTel exporter 테이블을 쓰는 ClickHouse 트레이스 원본은 최신 스팬 1,000개를 이어 붙이는 대신, 제한된 읽기 전용 집계 쿼리(2개, 테이블에 span link가 있으면 1개 추가)로 1시간 구간 전체의 서비스 호출·DB 접근·워크로드·메시징을 셉니다. 호출량이 적은 연결이나 DB가 맵에서 빠지지 않고, 부모 스팬이 표본 밖에 있던 호출도 끊긴 스팬으로 표시되지 않습니다. 집계 쿼리가 실패하면 그 수집은 최신 스팬 표본으로 대신 읽고 부분 수집으로 표시합니다. 사용자 정의·생성된 ClickHouse 쿼리와 Tempo는 기존 스팬 표본 방식을 유지합니다. 노드 상한을 적용할 때도 남기는 DB·큐·워크로드는 호출하는 서비스와 함께 남깁니다. Prometheus/Mimir 서비스 그래프 지표는 서비스 간 호출만 더하며, Tempo가 DB·큐·계측되지 않은 상대와의 연결로 표시한 행은 더 이상 같은 이름의 서비스로 그려지지 않습니다. 새 지표 쿼리를 쓰려면 데이터소스 그래프 카탈로그(`datasource_index`)를 다시 만들어야 합니다. 명시적인 AgentCore Runtime ARN과 모델·제공자 속성으로 단독 client span 및 집계 행에서도 Runtime·요청 모델 관측을 표시합니다. 해당 카드는 미검증 telemetry 식별자임을 알리고 AWS 인벤토리 소유권으로 연결하지 않습니다.
- 어시스턴트 시계열 표: 완성된 응답의 명시적인 시간·숫자 지표 열을 지표별 별도 축의 선·막대 차트로 표시하고 원본 표를 보존합니다. 빈 샘플과 부분 구간 시간 표시는 유지하며, 스트리밍·비시계열 표·ID·잘못된 수치·문자 막대를 숫자 지표로 추정하지 않습니다.
- 웹 프레임워크·런타임 최신화: Next.js 16.4.5, React 19.3.1, Node 26.13.0으로 인증·소유권 검사·standalone 배포를 유지하고 요청 본문 제한을 Next.js proxy 규약으로 옮깁니다. 호환성 버전 고정과 함께 JavaScript/Python 의존성·AgentCore SDK, Terraform 1.17.1·provider 잠금파일, Python 3.14 Lambda·컨테이너 런타임을 갱신합니다. 문서 가이드는 Node 26에서 빌드·배포하며 문서 사이트의 보안 의존성과 Mermaid 12를 갱신하고 4개 언어를 유지합니다. Gateway 인증·기능 게이트·릴리스 보호 장치는 유지합니다.
- EKS 멤버 온보딩: 멤버 클러스터 가이드가 소유자 명령 두 개(등록된 멤버 읽기 역할의 Access Entry 생성, 클러스터 범위 `AmazonEKSViewPolicy` 연결)로 줄었으며 Kubernetes 그룹·kubeconfig·kubectl·RBAC 단계가 없습니다. View는 Kubernetes Secrets를 읽지 않으며, 가이드는 기존 `AmazonEKSAdminViewPolicy` 연결을 제거하도록 안내합니다. View로는 노드를 조회할 수 없으므로 멤버 노드 목록은 같은 역할로 읽기 전용 EC2/노드그룹 API에서 가져와 EC2/노드그룹 기준으로 표시합니다(kubelet 상태 없음, allocatable은 인스턴스 타입 용량, Fargate 노드 제외). 이 노드의 Ready 수는 "EC2 running N · Ready unknown"으로 표시되며 예약 비율 계산에서 제외됩니다. 노드 조회만 실패해도 클러스터 전체가 조회 불가로 표시되지 않습니다. 관리자가 EKS 화면을 열면 Access Entry가 확인된 멤버 클러스터가 "Access Entry 확인됨" 안내 영역에 먼저 표시되고 [조회 등록] 버튼 한 번으로 등록할 수 있으며, 관리자가 누르기 전에는 등록되지 않습니다(앱 등록 기록만 저장, AWSops는 AWS·Kubernetes 권한을 만들지 않음). 해제한 클러스터는 해제 상태로 유지됩니다. 진단 표·Kubernetes 맵·노드 상세에서도 EC2/노드그룹 노드는 "EC2 running · Ready unknown"으로 표시되며 Pressure·Allocatable·Reserved는 비정상이나 전량 할당 대신 알 수 없음으로 표시됩니다. 이전 가이드로 만든 항목도 그대로 동작합니다.
- Bedrock 모델: 채팅은 OpenAI GPT-6 Luna로 답합니다(GPT 모델이 거부하는 명시적 Bedrock 캐시 포인트는 끔). Explore "AI로 생성"은 GPT-6.1 Terra로 쿼리를 만들고, Terra 호출이 실패하거나 초안이 검증에서 거부되면 Claude Sonnet 5.5로 다시 시도합니다. 기본 모델·수정·폴백은 하나의 55초 요청 제한 시간과 SDK 취소 신호를 공유합니다. AI 진단, 라우팅, 합성, 백그라운드 워커는 Claude Sonnet 5.5, Opus 5.5(AI 진단 Deep 단계 선택), Haiku 5.5로 바뀝니다. 이 모델들은 `temperature`를 거부하므로 요청에서 더 이상 보내지 않습니다. Haiku 호출과 출력 상한이 고정된 Sonnet 호출은 기존 상한이 유지되도록 확장 사고 없이 실행하고, 항상 사고하는 Opus 5.5는 Deep 리포트 섹션과 불변식 제안에 출력 여유분을 더 받습니다. 웹 태스크는 직접 호출하는 쿼리 생성·도움말 모델(Terra, Sonnet 5.5, Haiku 5.5) 권한을 항상 가지므로, 하이브리드 라우팅이 꺼져 있어도 "AI로 생성"과 제품 도움말이 AccessDenied로 실패하지 않습니다. 채팅 런타임 역할은 GPT-6 Luna도 허용합니다. `model_provider = mixed`일 때 Terraform 변수 `agentcore_chat_model_id = "global.anthropic.claude-sonnet-5-5"`로 채팅을 Sonnet 5.5로 되돌리며 매 프로비저닝마다 유지되고, 채팅 하단의 모델 표시는 답변에 모델 출처가 있을 때만 나타납니다.
- PR 리뷰는 Amazon Bedrock에서 공식 Claude Code Action을 실행합니다. 현재 커밋의 변경을 나누어 검토하고 필수 검사에서 결과를 확인할 수 있습니다. 검토 누락이나 중대 지적이 있으면 병합이 차단됩니다.

### 수정

- 한국어/CJK 입력: IME 조합을 확정하려고 Enter를 눌러도 채팅 메시지 전송, 데이터소스 쿼리 실행·AI 쿼리 생성, 진단 태그·구독자 추가, 토폴로지 검색의 첫 결과 선택, 명령 팔레트 선택 실행이 동작하지 않습니다.
- 토폴로지 K8s 맵: 공통 계정·리전 선택을 따르며, host 계정뿐 아니라 범위 안의 모든 등록 계정에서 connected 클러스터를 나열합니다. 멤버 클러스터는 전체 EKS ARN으로 선택하고 멤버 읽기 역할로 조회하며 계정·리전을 함께 표시하므로, 같은 이름의 클러스터가 다른 계정 데이터를 보여 주지 않습니다. 일부 실패했거나 상한에서 잘린 목록과 거부된 범위는 완전한 목록처럼 보이지 않도록 표시합니다.
- AgentCore 교차 계정 조회: 선택 Terraform 입력 `agent_external_id`를 설정하면 AgentCore 도구 Lambda가 대상 계정의 ExternalId를 보내고, 대상 계정 역할 템플릿에는 같은 ExternalId 조건이 붙는 선택 `AgentLambdaRoleArn` 신뢰 문이 추가됩니다. 둘을 함께 설정하면 ENI·보안 그룹·라우팅 조회 같은 채팅 도구가 `AccessDenied`로 실패하지 않고 등록된 계정의 읽기 전용 역할을 맡습니다. 값은 모든 대상 계정이 함께 쓰므로 신뢰 정책에 같은 ExternalId를 쓰는 대상 계정에서만 동작합니다. 설정하지 않으면 아무것도 바뀌지 않습니다.
- web 재시작 후 그래프 갱신: 그래프 재생성 시점에 인벤토리 수집이 진행 중이면 백그라운드 타이머가 수집이 끝날 때까지 2분 간격으로 다시 시도합니다(수집기의 7분 제한까지). 이전에는 재시작 시각에 따라 요청 흐름·인프라·서비스 맵 그래프가 계속 이전 상태로 남을 수 있었습니다.
- 외부 관측 데이터소스: 연결 테스트가 공개 상태 엔드포인트 대신 제한된 실제 조회 권한을 검증합니다. 인스턴스 ID 조회는 해당 ID의 자격 증명만 허용하며, 이전 기본 연결은 배포 전에 관리자 저장 흐름으로 자격 증명을 보완해야 합니다. Prometheus·Mimir의 기본 실행 제한은 10초이며 데이터소스별 설정과 Explore의 더 짧은 제한을 적용합니다. 응답 크기와 본문 읽기 시간을 제한하고, 짧은 Jaeger trace ID를 보존하며 실제 누락·조회 한도 도달·판별 불가 결과를 구분합니다.
- 보안 검사 개선: 배포 워크플로가 명시된 미리보기 시크릿만 선택하며, 채팅 기록 삭제 오류는 내부 정보를 숨기고 세션 ID는 암호학적 난수만 사용합니다. 설정 도구는 HCL 문자열을 안전하게 인코딩하고, 스크린샷 로그인은 지정한 정확한 출처와 유효한 TLS를 요구합니다. 발표자 제목은 텍스트로 보존하며, 데이터소스 호스트 분류는 DNS 루트 점과 중국 파티션을 포함한 AWS 도메인 접미사를 확인하고, 회전 진단에서는 무관한 시크릿 식별자를 생략합니다.
- AgentCore Gateway 유입 인증: 프로비저너가 모든 섹션 Gateway를 인증 없음 대신 IAM(SigV4) 유입 인증으로 생성합니다. Gateway의 인증 방식은 생성 후 바꿀 수 없으므로, 아직 인증 없는 호출을 받는 기존 Gateway가 있으면 `make agentcore`가 실패하며, 운영자 교체 절차는 AgentCore 참조 문서에 안내합니다.
- AI 채팅 근거 강화: 채팅 에이전트가 현재 시각, 도구가 조회하는 계정·리전, 잘리거나 끝나지 않았거나 실패한 결과를 다루는 방법을 전달받습니다. 상한이 걸린 AWS 목록 결과는 반환·조회 개수와 추가 항목 여부를 알려 주고, 도구가 완전하다고 표시한 목록만 완전하다고 말하며, 성공했지만 비어 있는 결과는 비어 있다고 답합니다. 끝나지 않았거나 실패한 Logs Insights 쿼리, AWS가 상한을 둔 경로 검색, 상세 조회가 실패한 ECS 목록, 읽을 수 없는 서버리스 캐시 목록, 중간에 멈춘 Cost Explorer 비교는 완전하거나 비어 있다고 하지 않고 불완전하거나 알 수 없다고 보고합니다. 동기화 인벤토리 답변은 호스트 계정 기준임을 밝히며 다른 계정을 물었을 때 경고하고, 요청한 계정이 등록되지 않았거나 비활성화되었거나 확인할 수 없으면 조용히 호스트 계정으로 바꾸지 않고 그 사실을 밝히며, 실시간 도구 없이 만든 답변은 실제 데이터가 아니라는 안내로 시작하고, 긴 대화는 요청 크기에 맞는 최근 대화만 보냅니다. 도메인 키워드가 없는 후속 질문("그건 왜 그래?", "더 자세히")은 일반 Ops 에이전트로 넘어가지 않고 직전 답변을 한 섹션이 이어서 답합니다. 명시적 키워드, 섹션 고정, (하이브리드 라우팅에서는) 분류기의 선택은 이전처럼 다시 라우팅합니다. "보안 그룹", ENI, 네트워크 ACL, 라우팅 테이블에 대한 질문은 정책이나 권한을 함께 언급해도 IAM 전용 Security 에이전트가 아니라 보안 그룹·NACL·라우트 도구를 가진 Network 에이전트로 라우팅됩니다(어떤 IAM 역할이 보안 그룹을 변경할 수 있는지 묻는 질문은 Security에 남습니다). AWS 리소스 ID나 ARN을 언급한 질문은 다른 영역의 주제(지표, 비용, IAM 역할, 공개 노출이나 접근 문제)를 함께 언급하거나 여러 영역에 걸치지 않는 한 그 리소스를 담당하는 섹션으로 라우팅됩니다. 이 라우팅은 모든 채팅에 적용됩니다. 이와 별개로 `chat_section_handoff_enabled`(기본값 꺼짐)를 켜면 다른 섹션의 조회 도구가 필요한 기본 섹션 에이전트가 같은 답변 안에서 그 섹션의 게이트웨이로 이어서 조회하고(추가 섹션은 최대 2개, 커스텀 에이전트는 제외), 두 개 이상의 게이트웨이를 사용한 답변에는 사용한 게이트웨이를 보여 주는 카드가 표시됩니다. AgentCore 에이전트 답변에서는 에이전트가 AWSops가 대상 계정에 대해 수집하도록 설정된 리전 목록을(조회할 수 있을 때. AWS에서 활성화된 리전이 아니라 AWSops 설정입니다) 받아, 계정 전체 질문을 한 리전만 보고 답하지 않고 해당 리전들을 조회한 뒤 확인한 리전을 밝힙니다. 한 스레드에서 계정을 바꾸면 이전 턴에 (기록된 경우) 해당 계정이 표시되어, 다른 계정에 대한 답변을 현재 계정의 사실로 제시하지 않습니다. 스레드의 이전 답변에는 그 답변이 호출한 도구 이름도 함께 전달되어, 후속 턴이 그 수치를 지어낸 값으로 단정하지 않고 해당 도구로 다시 확인합니다. 긴 답변에는 모델 기본값 대신 명시적인 출력 한도를 적용해 원인 분석 답변이 문장 중간에 끊기지 않으며, 그래도 일찍 끝난 답변은 출력 길이 한도에 도달했는지 연결이 끊겼는지를 알려 줍니다. 인벤토리 조회 도구가 반환하는 동기화 행에 리전이 포함되고 EC2는 인스턴스 ID·유형·전원 상태·마지막 상태 변경 시각도 포함되어(리더 뷰가 이 페이로드 키를 허용하며 실행 중 인스턴스의 상태 변경 시각은 비어 있음), 리전 한정 질문과 실행/중지 질문이 이름 접두사 추정이나 "알 수 없음" 대신 기록된 값으로 답변됩니다.
- AI 진단 원인분석 근거 강화: 리포트의 모든 섹션이 진단 실행 시각, 스코프·리전, 소스별 수집 상태와 수집 범위를 전달받아, 실패하거나 비어 있는 소스를 정상이 아니라 데이터 불가로 보고합니다. Critical·Warning 발견은 대상, 근거 필드와 값, 확인된 원인 또는 추정 원인(근거가 부족하면 필요한 데이터), 읽기 전용 확인 명령 또는 콘솔 경로, 운영자가 검토할 단계별 해결 절차와 신뢰도를 반드시 담으며, 섹션마다 하나의 원인 분석 표로 정리하고 출력 한도를 늘렸습니다. Security Hub는 Critical·High 발견 최대 100건을 컨트롤 또는 발견 유형별로 묶어 최대 15개 그룹으로 제공하고(리소스 식별자 제외) 더 있으면 그 사실을 알려 주며, X-Ray 연결은 읽는 사람을 위해 대상 서비스 이름을 표시하며(불변식 판정은 그대로), 인벤토리 샘플은 크기 한도나 조회 실패로 샘플이 빠진 유형을 알려 줍니다. 해결 절차는 검토용 권고로만 제시하며, 읽기 전용으로 확인되지 않는 `aws` 명령이 섹션에 있으면(흔한 형태에 대한 최선 노력 검사) 표시하고 degraded로 처리하며, 렌더링 단계는 하나의 제한 시간 안에서 실행되어 Bedrock 지연이 생기면 리포트 작업이 중단되는 대신 남은 섹션만 degraded가 됩니다. 출력 길이 한도로 잘린 섹션은 표시되며, 잘리거나 생성에 실패하거나 모델 응답이 빈 섹션, 실패한 수집기와 예상치 못한 수집 누락이 있으면 리포트는 부분 완료가 되며, 정상적인 샘플링 상한(Security Hub 100건 페이지, 인벤토리 샘플 크기)은 모델에 알리고 불완전 목록에만 기록할 뿐 리포트 상태는 바꾸지 않습니다. 실패한 섹션 본문에는 제공자의 내부 오류 정보를 노출하지 않습니다. Critical·Warning 발견을 표시했는데 원인 분석 표가 없는 섹션은 표시되고 리포트를 부분 완료로 만들며(표 제목은 리포트 언어별로 지정하며 제목 앞뒤에 다른 문구가 있어도 인정), 커버리지 목록은 부분 수집 소스마다 누락 사유를 밝히고, Security Hub 표본은 심각도가 가장 높은 발견으로 채우며(정렬이 거부되면 정렬 안 됨으로 표시한 페이지 사용), 리소스를 변경하는 AWS CLI 명령의 서비스·작업 이름은 대소문자와 관계없이 인식하고(`aws` 자체는 소문자만), 재시도 대기는 렌더링 제한 시간을 넘기지 않으며, 섹션 출력 한도는 출력이 작은 모델을 위해 `DIAGNOSIS_MAX_OUTPUT_TOKENS`로 상한을 둡니다. 멤버 계정 리포트에서 host 전용 소스의 수집 공백은 추정한 IAM 권한 부족이 아니라 도구의 스코프 한계로 설명합니다. 기본 비활성인 근거 루프는 6개 Well-Architected 전문 에이전트, 제한된 discovery, pillar 간 검토를 분리합니다. 같은 span의 인스턴스↔DB 연결을 보존해 서비스 이름으로 연결을 확장하지 않으며, 범위가 검증된 14일 지표와 보호 조건을 적용한 Compute Optimizer 후보로 right sizing을 분석합니다. 현지화된 보고서는 검증된 근거의 수치를 코드로 출력하고 미확인 사항과 공통 호출·시간 예산을 표시합니다. 근거 루프는 Bedrock의 Claude Sonnet/Opus 5.5에서만 실행되며, `bedrock_openai` 또는 `anthropic_api` 모델 제공자에서는 모델을 호출하지 않고 모든 pillar를 실패로 표시한 부분 완료 리포트를 만듭니다. 멤버 보고서에 호스트 근거를 대신 사용하지 않으며 조치는 수동 검토 제안으로 유지합니다. 밀집된 인벤토리에서도 DB·워크로드 표본과 선택한 리소스 주변 그래프를 보존하고, 범위가 명확한 실제 CWAgent 메모리 표본으로 14일 커버리지를 검증하며 누락·모호한 측정은 사이징 보류를 유지합니다. 별도 기본 비활성 네트워크 게이트가 Resolver 연관 및 허용 목록을 검증한 DNS 로그, 부분 NFM 관측, 정확한 Proxy·클러스터 구성을 수집하며, DNS와 집계 트래픽은 성공한 DB 호출이 아니라 가설로만 사용합니다. 멤버 지표는 명시적 역할 허용 목록과 검증된 임시 자격 증명을 요구합니다. DNS·NFM 웹 캐시는 TTL·보관 값·진행 중 조회 수를 제한하고, 오프라인 합성 벤치마크로 반복 조회 감소를 측정하며 Neptune·ElastiCache는 생성하지 않습니다.
- SSE 하트비트 세션 검증: `/api/stream`도 다른 비공개 API 라우트와 마찬가지로 web BFF에서 로그인 세션을 확인하며, 엣지의 쿠키 검사에만 의존하지 않습니다. 문서화된 예외(엣지 인증만 거치는 `/api/db` 핑과 엣지 공개인 로그인·헬스·웹훅 라우트) 밖에서 세션 검증을 빠뜨린 API 핸들러가 있거나, 엣지 공개 경로 목록과 이 예외 목록이 서로 맞지 않으면 테스트가 실패합니다.
- 요청 흐름: ALB나 NLB를 `dualstack.` 별칭 이름으로 가리키는 Route 53 별칭 레코드가 이제 빠지지 않고 요청 흐름 페이지와 저장된 요청 흐름 그래프에서 해당 로드 밸런서에 연결됩니다.
- S3 버킷 위치: S3 수집기는 제한된 전체 페이지를 열거하고 ListBuckets 리전 정보를 우선 사용하므로 GetBucketLocation 거부로 이미 확인된 버킷 위치를 버리지 않습니다. 접근할 수 없는 보안 속성은 미확인으로 남기며 불완전한 페이지 수집은 게시를 차단합니다.
- 토폴로지 배치 식별자: 배치 그래프 식별자는 계정·리전을 구분하고 전체 계정 조회의 연결선은 같은 저장 계정 안에서만 연결합니다. 기존 리소스 링크가 모호하면 리소스를 합치지 않고 계정·리전별 식별자를 선택하도록 안내합니다.
- custom MCP 거버넌스: 기본 커넥터는 공유 Secrets Manager 자격증명 맵을 유지하며 관리자 custom MCP는 행별 범위의 secret과 버전 결합 읽기 전용 확인을 사용하고 활성화는 기본 비활성입니다. custom MCP 연결은 연결 시점에 검증한 주소 집합으로 고정되어(원래 Host/SNI·인증서 검증 유지, 리다이렉트·프록시 거부) 두 번째 호스트명 조회로 연결이 바뀌지 않습니다.

## [0.10.1] - 2026-09-20

**마이그레이션 원장 참고:** 이번 릴리스에 정리한 기능에는 체크섬이 불변인 `-- since: 0.9.0` 헤더를 유지하는 마이그레이션 8건이 포함된다: `01M279W0J9HNG1QT0MAS60KV8K_topology_graph_collection_state.sql`, `01M27AQXZKQQ5J611R01BEFHPD_worker_jobs_lifecycle_timestamps.sql`, `01M27B0000C6QWJ50NRJ8YAH9D_trace_queue_claim_provenance.sql`, `01M2FV44NER7VC3CTX2ZMT9FZG_topology_inventory_evidence.sql`, `01M2GRW64VTMC9AC8M7T9MZKQ4_graph_attempt_disclosure.sql`, `01M2GTT5VHHH3TZ4PDJS99HWMJ_graph_read_indexes.sql`, `01M2HM8BR5ZC0JZWGQ9ZFV1WT2_graph_projection_parity.sql`, `01M2K0BTQ4P4QHHFHR44ZK1YW6_agent_tool_policy_history.sql`. 선언된 원장 표기는 앱 버전 `0.10.1`이 아니라 `0.9.0`으로 유지되며, 해당 기능이 과거 0.9.0 릴리스에 포함됐다는 증거가 아니다. FinOps는 별도로 명시한 `0.8.0` 표기를 유지한다. 이는 대표 사례 목록이며 전체 마이그레이션 목록이 아니다. 기존 `2.0.0`–`2.4.0` 및 SemVer가 아닌 리터럴 `2.x.0` 표기도 유지되며 앱 릴리스의 증거가 아니다. 헤더가 없는 파일은 적용 시점의 `APP_VERSION` 재정의 또는 패키지 버전을 사용하므로 동일 SQL도 기존 환경과 신규 환경에서 다른 표기로 기록될 수 있다. 버전 변경은 기존 원장 행을 갱신하지 않는다. 릴리스 감사에는 Git 태그·커밋, 마이그레이션 파일과 체크섬을 사용하고 `app_version = '0.10.1'` 필터로 릴리스 소속을 판단하지 않는다. 표기를 맞추려고 SQL 헤더나 적용된 체크섬을 변경하지 않는다.

### Added

- VPC 간 연결: `/inventory/vpc`에 사용자 클릭으로 계정·리전 범위의 피어링과 TGW 어태치먼트를 조회하는 화면, 다국어 안내, 인벤토리 로딩·실패 중에도 사용할 수 있는 섹션 바로가기와 리소스 그래프 이동을 추가합니다. 기록 목록 위의 ReactFlow 그래프는 활성 기준 VPC–PCX–상대 VPC와 기준 VPC–TGW–상대 VPC 경로를 표시하고, 범위가 포함된 식별자·분리된 미확인 상대·노드와 연결선 클릭 상세·노드 300개/엣지 500개의 전체 경로 단위 상한 및 생략 건수를 제공합니다. `/topology/infra?view=vpc` 탭은 연결 조회를 누르기 전까지 인벤토리 선택지만 읽으며, 전체 선택 키 링크와 배치 노드의 원시 VPC ID는 현재 인벤토리 범위에서 하나로 확인된 뒤에만 연결을 조회합니다. 기본 배치 보기와 빈 상태의 VPC 그래프 바로가기는 라이브 연결 결과와 구분하며, 이 결과를 저장 그래프 엣지로 기록하지 않습니다. 상대 정보가 미확인인 대기·과거 기록도 유지하며, 활성 피어링과 사용 가능한 어태치먼트를 현재 연결이 확인되지 않은 기록과 구분하고 목록의 활성 피어링에만 화살표를 표시합니다. TGW 목록은 어태치먼트 기록을 나타내며, 사용 가능한 어태치먼트의 라우트 테이블 연결 상태가 associated인 경우에만 연결된 테이블로 표시합니다. VPC 소유 계정 또는 미확인 상태를 표시하고 공유 VPC·TGW의 가시성 한계를 조회 실패·불완전성과 구분하며, 어느 쪽이든 연결이 없다고 단정하지 않습니다. 조회가 정상 완료되면 가시성 한계가 있어도 4분간 캐시하고, 불완전한 조회를 재시도하면 AWS를 다시 읽으며 조회 시각은 읽기 완료 시점을 나타냅니다. 선택 목록과 API가 지원 리전 기준을 공유하고 제외된 선택지와 500행 상한을 안내하며, 새로고침 시 선택을 유지하고 실패한 새로고침 뒤에는 빈 목록이라고 단정하지 않습니다. 연결 구성만으로 실제 통신 가능 여부를 확정하지 않습니다. 리전 조건이 적용된 `ec2:DescribeVpcPeeringConnections` 권한은 검토된 저장 계획으로 apply해야 하며, 기존 TGW 읽기 권한을 재사용합니다.

- 저장된 토폴로지 근거: 크기가 제한된 인벤토리 스냅샷과 계정별 flow/infra 및 호스트 범위 trace의 원자적 발행으로 수집 실패·불가 시 기존 그래프를 보존하고, 멤버 소스 실패와 발행·저하·보존·건너뜀 결과를 명시합니다. 성공한 전체 행 수 대조 근거는 클래스별 실행에서 재사용하고 원장 변경 시 무효화하며, 일시 실패는 이후 계정에서 재시도하고 잘린 원본의 개수는 미확인으로 유지합니다. 조회와 재구축은 진입 한도를 공유하여 인증 연결을 확보하며, 첫 수집에서 존재하지 않는 이전 그래프를 보존했다고 표시하지 않습니다. Trace 인프라 조회 경합 시 교체를 건너뛰고 원본 레지스트리 실패는 이전 그래프를 보존하는 오류 시도로 기록하며, 노드가 생성되지 않아도 비어 있지 않은 원본 근거를 수집 상태에 보존합니다. 실제 ElastiCache 보안 그룹 식별자로 배치 관계를 연결합니다. 인프라·리소스 페이지는 수집 상태, 확인된 빈 결과, 접이식 소스 상세를 표시하며 캔버스 공간을 유지합니다. flow와 infra 입력은 고정된 8,192행 상한을 사용하되 전송·그래프·원본 증명 한도는 유지합니다. flow 실패에도 결과 요약을 보존하고 infra를 계속 시도하며, infra는 self를 항상 선택하고 완전한 호스트 근거로 정상 trace를 생성합니다. 게시된 호스트 근거가 오래되거나 저하되면 인프라 상관관계 없이 텔레메트리만 부분 결과로 표시하며, 다른 호스트 실패·보존·건너뜀은 trace를 유지합니다. 멤버 누락은 전체 실행의 불완전·실패 결과로 유지합니다. 재구축 CLI는 깨끗한 게시 시 0, 불완전한 게시 시 2, 실패 시 1을 반환하고 웹과 리더는 같은 최신성 설정을 사용합니다. `get_topology`는 응답 상한 적용 전에 정규 노드 ID 또는 모호하지 않은 원시 ID를 선택하고 선택 결과·잘림·저장된 수집 근거를 명시합니다. 선택적 null ID는 전체 그래프 조회를 유지하고 노드 한도로 생략된 엣지를 표시하며, 기존 비활성 RCA 소비자는 선택 범위와 수집 범위 메타데이터를 보존합니다. 선택적 `CI_GRAPH_REBUILD_INTERVAL_MINS_DEV`는 읽기 전용 런타임 프로필의 전체 dev 계획에서만 0–1440을 허용하며, 미설정 시 `TF_TFVARS_DEV`를 수정하지 않고 tfvars 또는 기본값 0을 유지합니다. 검토된 저장 계획을 적용하여 15분 수집을 선택할 수 있으며, 최초 60초 시도·원본 최신성 한도·애플리케이션 그래프 데이터만 쓰는 동작을 유지합니다. 배치 수집은 라이브 VPC 피어링·TGW 관계를 저장하지 않으며 소스 통합만으로 타이머 활성화를 확인할 수 없습니다.
- 계정 온보딩: Account ID 입력 시 실행 환경의 호스트 역할·자동 ExternalId·선택한 CLI 프로필을 반영한 AWS CLI 명령어와 독립 실행 가능한 새 역할 전용 생성 스크립트를 제공합니다. 계정별 ExternalId는 입력 수정·생략 선택 전환·브라우저 세션 내 재접속에도 유지하며, 계정을 바꾸거나 폼을 다시 열면 ExternalId 생략에 다시 동의해야 합니다. 기존 스택·역할을 덮어쓰지 않으며 등록된 계정은 ExternalId를 유지하고 연결 테스트를 사용합니다. 계정 목록 확인 후 CloudShell 실행·실패 스택 복구·웹 역할 검증을 안내하고, 잘못된 계정에서의 실행을 차단하며 등록 성공과 목록 갱신 실패를 구분합니다. 재시도 입력값과 호스트 전용·조회 주체별 제한을 표시합니다. IAM 연결 확인과 등록을 구분하고, STS 단계별 시간 제한·안전한 실패 근거·읽기 전용 점검 명령어·자격증명과 ExternalId를 제외한 AI 분석 초안을 제공합니다. 기존 다중 계정 모드에서도 활성 등록 계정 또는 명시적으로 허용된 계정만 교차 계정 진단을 수행하며, 서버 단일 실행·요청 접수부터 60초 대기·취소 가능한 등록 계정 조회 시간 제한과 요청 관리자의 불변 식별자 기록을 적용합니다. 등록 실패 시 연결 확인이 가능한 경우에만 진단을 안내하고, 그 외에는 읽기 전용 CLI와 운영자의 확인 범위 설정을 안내합니다. 배포된 계정 허용 목록으로 등록 범위를 제한하고, 선택적 수집기 역할 신뢰에도 동일한 ExternalId 조건을 적용합니다.

- 서비스 + 네트워크 토폴로지: `/topology?view=e2e`에서 구성·저장된 서비스·NFM 근거를 함께 살펴보며 기본 구성 보기는 유지합니다. 호스트 관측은 멤버·전체 계정 구성에 겹쳐 표시하지 않고, 인벤토리는 계정·리전·전역 리소스 선택을 적용하며 NFM/EKS는 각각 설정된 리전을 사용합니다. 명시적 NFM 조회는 최대 3개 분류 동시 실행·취소를 지원하고 캐시의 원래 구간, 부분 실패, 미확인 범위, 상위 기여자 상한을 보존합니다. 검색·근거 필터·포커스를 350개 노드·700개 관계 표시 한도보다 먼저 적용합니다. 소스 패널은 빈 결과·실패·부분·오래됨·이전 결과 유지·미가용을 구분합니다. 불완전한 메타데이터에서도 사용 가능한 그래프는 유지하되 완전성을 확정하지 않고, 범위에 연결된 클러스터 링크는 뒤로·앞으로 이동으로 복원된 이전 범위 필터도 제거합니다. 참고 정보 (캐시된 구성·경유 구성요소) 필터, 네임스페이스를 포함한 엔드포인트 이름, 불완전한 소스 안내와 식별 보류 표시로 불확실성을 드러내며 제한된 상세·분류별 건수와 수집 시각의 의미를 보존합니다. 식별자 연결에는 범위가 확인된 엔드포인트와 뒷받침된 워크로드 식별 근거가 필요하며 모니터 이름 힌트·서비스 이름·NAT 별칭만으로 식별하지 않습니다. 4개 언어 가이드에서 순서 없는 경유 문맥과 독립적인 관측이 하나의 추적된 요청이나 전체 트래픽 수집을 증명하지 않음을 설명합니다.
- 배포 의존성 검증: 인증된 요청으로 실제 웹 역할의 계정과 최신 AgentCore SSM 조회를 확인하고, nonce로 연결된 런타임 응답에서 지정 인벤토리 도구 접근·알려진 최신 CloudFront 레코드·제한된 모델 호출의 성공을 검증합니다. 명시적 비공개 런타임 설정을 전달하면 스모크 도구가 수집과 사용자 소유 Lambda·Fargate 완료를 검사합니다. 모든 dev Deploy Web 배포는 비공개 Terraform 계약과 제한된 workload 세션을 사용하며, 읽기 전용 영수증·ECR 증거를 동일 소스 사설 migration 전에 확인하고 검증된 digest를 승격합니다. 정확한 정상 ECS·이미지 검증 다음에는 로그인·DB를 포함한 controller의 전체 런타임 증거가 필수이며 health·로그인·작업 접수만으로 통과하지 않습니다. 빌드 영수증은 실제 성공한 job/attempt에 연결되어 배포만 재시도해도 유지되며, `build=false`에는 `image_build_run_id`가 필요합니다. 이전 이미지 롤백은 스키마 호환 확인 후 DDL 없이 동일한 필수 검증을 수행합니다. controller는 현재 카탈로그의 모든 타입을 최대 4개 동시 수집기로 동기 수집하고, 인증된 수집 원장 전용 조회로 기준 시각 이후의 완전한 성공·확인된 개수·미확인 속성 0개를 요구합니다. 부분·실패·오래됨·누락·미확인 근거는 배포를 차단합니다. 공유된 제한 시간, nonce로 연결된 SSM·런타임·모델 증거와 사용자 소유 Lambda·Fargate 완료도 필수이며, 확인된 경합 재시도는 전체 타입을 다시 검증합니다. 수집 시도와 인벤토리 품질은 비공개 응답을 노출하지 않고 누락 진단을 보존합니다. 수동 collect-runtime은 기존 웹 준비와 전체 검증을 구분합니다. 유료 probe는 관리자·deployment-verifiers로 제한하고 프로세스별 단일 실행·호출 간격을 적용합니다. readiness는 런타임 프로필 대신 전용 CI_READINESS_ENABLED_DEV로 제어합니다. 미설정은 명시적 tfvars·기본 false를 유지하고 true/false는 dev에서 명시적으로 활성화·비활성화합니다. 검토된 적용 시 AgentCore가 있어야 deployment-verifiers를 만들며 멤버십에는 create_demo_user도 필요합니다. 그룹 제거가 기존 12시간 ID 토큰의 권한을 즉시 폐기하지는 않습니다. AgentCore 비활성 시 웹 전용 빈 SSM 경로를 상태 BFF가 존중하며 incident bridge는 변경하지 않습니다. 관리자·IAM 역할은 부여하지 않습니다. 별도 수동 개발 감사는 제한된 세션으로 런타임·수집기 상태, 스케줄 지표와 SQL reader의 개수·시각을 보고하며 전체 준비 상태나 완전한 수집을 확정하지 않습니다. 수집 코드 검증은 설정된 아카이브 해시를 기준으로 하여 이전 공급자 조회 값 때문에 정상 배포를 거부하거나 설정 밖 코드를 승인하지 않습니다. 명시적 전체 dev readiness 계획은 비밀 값을 제외한 제한된 변경 요약을 제공하며, 확인되지 않은 변경은 계속 비공개 검토가 필요합니다. 명시적으로 켜는 다중 계정 검증은 최대 5개 계정과 EC2·CloudFront 기준 리소스를 검토된 계획에 고정합니다. Terraform 온보딩 사전 검사는 승인된 계정 일부의 등록을 허용하고, 배포 검증은 기존 호스트 증거와 함께 정확한 활성 계정 목록·접근 불가 계정 0개·모든 대상의 최신 기준 리소스를 요구합니다. 수집기는 account_reachability_scope를 공개하고, 호스트 전용·미측정 도달성 개수는 0 대신 null로 유지합니다. SDK 기반 호스트 전용 인벤토리의 수집 범위는 유지합니다.

- 웹 DB 연결 단계 진단: 물리 연결 실패 시 TCP·TLS·IAM 토큰 생성·PostgreSQL 인증의 현재 단계와 단계별 경과 시간만 기록하며, 필수 PostgreSQL/TLS 회귀 테스트로 검증합니다. 선택적 수동 dev 진단에 설정된 인스턴스의 제한된 IAM 인증·부하 지표, ACU 범위와 참고용 서버 lifecycle 텍스트를 추가하며, 빈 조회와 실패를 구분하고 개별 probe 결과는 미확인으로 유지합니다.
- DNS 보류 배포: 같은 브랜치·SHA의 명시적 저장 계획으로 기존 인증서 소유권과 서비스 레코드를 보존하고, 계정 전체 검색 없이 운영자가 지정했거나 이미 연결된 외부 인증서를 검증합니다. 모든 공용·사설 DNS 변경 및 일반 배포의 검증 CNAME 삭제·교체를 차단하고, 빌드 전 ECR 확인과 서비스 DNS 게시 전 Host·SNI를 유지하는 공통 스모크 테스트를 제공합니다. 개발 환경의 필수 검증은 유효 자격증명을 비공개로 평가하고 실제 Cognito 로그인과 인증된 DB 응답까지 확인합니다. 승인된 런타임 활성화는 CI 대상 계정을 검사하고 사설 DNS를 소유 런타임 리소스로 제한하며 인벤토리·워커 이미지 고정과 저장 계획에 결합된 Lambda asset 검증을 제공합니다. 이 검사만으로 수집 성공을 확정하지 않습니다. 기존 암호화 아티팩트 검토는 실행·SHA와 서명된 asset을 인증한 뒤 보호된 파일로 렌더링합니다. 명시적 plan/apply 실패는 인증된 시도별 복구를 지원하는 제한된 암호화 로그 끝부분을 보존합니다. 평문 임시 파일 없이 표준 입력으로 암호화하며 업로드 성공이 확인된 경우에만 로컬 암호문을 삭제합니다. 자식 프로세스는 AWS STS 자격증명을 유지하되 GitHub 명령 채널과 Terraform 로그·인수 환경변수를 제외하며, Linux에서 첫 취소는 정상 종료를 요청하고 두 번째 취소는 프로세스 그룹을 종료하며, 캡처 부모가 종료되면 Terraform도 종료합니다. 원문 대신 고정 진단 분류·작업 수를 보고하고 명령 종료 상태와 apply gate는 변경하지 않습니다. 수동 저장 계획은 비공개 버전 관리·SSE-KMS 저장소에 게시하고 암호화 전달 파일을 안전한 참조로 대체합니다. 운영자는 CI 키 없이 IAM·KMS로 검토하며, 적용에는 검토한 계획 해시와 기존 자산 HMAC·소스 검증이 필요합니다. Deploy Web은 읽기 전용 이미지·서비스 사전 검증 후 통합 이미지 승격 진입점을 사용하며, 검증된 프로젝트·다이제스트를 유지하고 게시 전에 재사용 경로의 보관된 영수증, 현재 소스 dev 배포의 마이그레이션 증거, 이전 이미지 롤백의 스키마 호환성 확인을 검사합니다.
- Private DB migration runtime: RDS TLS 검증·메모리 내 자격증명·빈 DB의 원자적 일회성 초기화·불변 baseline/ULID checksum을 제공합니다. 연결·자격증명 오류 원문을 노출하지 않으면서 migration 감사 notice와 복구 안내를 보존합니다. reader output 조회 실패·동기화 활성 상태의 롤 부재·elevated reader 속성·연결 및 정리 오류는 migration과 배포를 차단합니다. 모든 웹 migration은 `AUTOMATIC_MIGRATION=1`을 강제하고 전체 미적용 집합을 검사합니다. 원장이 없으면 자동 초기화 전에 거부하며, 빈 DB bootstrap·과거 SQL·미지원 SQL은 검토된 별도 migration과 reader 동기화를 먼저 완료해야 합니다. 경합은 즉시 실패하고 잠금은 reader 동기화까지 유지합니다. 웹 배포 검증은 읽기 일시 오류를 제한 시간 안에서 재시도하고 종료된 배포 실패를 빠르게 진단하며 쓰기는 재시도하지 않습니다.
  수동 Build Development Runtime Image(`build-runtime-images.yml`) 워크플로는 Steampipe/worker ARM64 이미지를 빌드하고 전체 런타임 계획에 사용할 digest를 검증합니다. 내보낸 이미지의 실제 config 검증·플랫폼별 업로드로 classic·containerd 이미지 저장소를 지원하며 Steampipe는 Bullseye 패키지 다운로드 대신 checksum을 고정한 ARM64 Python 런타임을 사용합니다.
  기본 비활성 사설 개발 migration 기능은 수동 실행 또는 현재 소스 웹 배포의 보호된 호출로 검토된 ARM64 이미지를 빌드하고 사설 Fargate task 하나를 실행하며 종료 상태·이미지 digest·성공 종료 코드를 확인합니다. 개발 AgentCore는 적용된 `ci_migrations_enabled=true`(`CI_MIGRATIONS_ENABLED_DEV=true`)를 요구하고 사설 migration을 재사용하며 migration·빌드·provisioning 모두 설정 계정 시크릿과 고정 ARM64 digest 검증을 사용합니다. 필요한 백엔드 저장소 ECR 권한 범위를 사전에 준비해야 하며 dev의 검증된 빌드·provision 단계를 동일 역할의 새 세션과 각 1시간 이내 전체 deadline으로 분리하고 digest 기반 provisioning에서는 재빌드하지 않습니다. 제한된 catalog/상태 진단과 실패 종료 코드를 보존합니다. 기존 인증·프로토콜, 알려진 ID 및 Runtime·정리 동작을 유지하면서 Gateway 역할과 Lambda ARN·자격 유형·스키마 차이를 반영합니다. 운영자 소유 CI 배포 역할에는 `bedrock-agentcore:GetGateway`가 필요하며 validation/conflict/not-found 오류를 안전한 코드로 구분하고 API 요청 수락을 readiness로 간주하지 않습니다. 호스트 provisioning은 hash를 고정한 SDK를 비공개 Python 3.12 환경에 설치하고 AWS 설정·이미지 작업 전에 import/API 모델을 검사합니다. 선택 AgentCore smoke는 provisioning 후 실행하며 dev는 producer 기반 readiness를 요구하고 다른 스택은 개발 metadata 부재로 provisioning을 막지 않는 참고용 호환 검사를 유지합니다.
- 비동기 워크로드 관측: 사용자 소유권을 적용한 작업별 접수→최초 워커 시작→종료 시간과 선택 기간의 완료 목표를 제공한다. 대기에는 큐·스케줄링을, 워커 경과 시간에는 재시도를 포함하며 누락·역전된 시각과 잘린 표본에서는 시간·달성률을 확정하지 않는다. 기존 배포는 추가 마이그레이션 전에도 동작하며 새 시간은 미확인으로 표시된다.

- $ 값 도넛 차트가 중앙 합계·범례·툴팁에서 센트(소수 2자리)를 유지 — 달러 반올림이 실존하는 1달러 미만 비용을 0이 아닌 조각 옆에 $0으로 표시하고 인접한 2자리 KPI 타일과 어긋났음; 캡이 있는 분포는 카드 부제로 캡을 공지하고 중앙 수치 라벨도 정직하게 교체(예: EC2 인스턴스 유형 도넛은 합계가 아니라 '상위 10 합계' — 플릿 전체 수는 옆의 EC2 KPI 타일).
- EKS Service Resources 차트 + 노드 네트워크 rate 표기: /eks/services 플릿 페이지에 v1의 'Service Resources' 차트 추가 — 각 Service의 셀렉터를 (클러스터, 네임스페이스) 단위로 Running Pod의 스케줄러 유효 요청량(앱 컨테이너 합과 init 컨테이너 최댓값 중 큰 쪽 + overhead — 노드 바와 동일 산식)과 조인해 'CPU per Service (millicores)'·'Memory per Service (MiB)' top-15 바 2개(요청량/예약 기준이며 실사용량 아님을 캡션에 명시; 셀렉터 없음·매칭 0건 서비스는 0으로 그리지 않고 제외, pods 조회 실패 클러스터는 캡션에 이름과 함께 제외 — 조용한 0 없음); 노드 상세 ENI 트래픽 타일에 평균 rate(B/s–MB/s, pkts/s)를 누적값 아래 병기 — 완결된 직전 1시간 버킷 기준(진행 중 버킷을 3600으로 나누면 정시 직후 ~12× 과소 표시; CloudWatch에 ENI별 차원이 없어 타일은 인스턴스 레벨 유지 — 둘 다 툴팁에 공지).
- Transit Gateway 패리티 완결: TGW 목록에 ASN·DNS 컬럼 추가(ASN은 기존 동기화 컬럼이라 즉시 표시; DNS 컬럼과 상세 패널의 전체 옵션 — DNS/VPN ECMP/멀티캐스트/auto-accept/기본 연결·전파와 해당 라우트 테이블 ID — 은 sync 람다 재배포 후 다음 sync부터 채워지며 그전에는 빈 값), 어태치먼트 테이블에 인라인 Options 컬럼(DNS/IPv6/어플라이언스 모드 — 리전별 VPC 어태치먼트 describe에서 조회) 추가. options는 VPC 어태치먼트에만 존재(다른 타입은 '—', 카드 부제에 공지)하며, options 조회가 거부돼도 어태치먼트/라우트는 그대로 표시되며 누락은 카드 부제에 리전별로 공지('VPC 어태치먼트 아님'으로 오인시키지 않음); options 조회는 페이지네이션을 따르고 모든 불완전 경로 — 페이지 실패(이미 받은 페이지는 유지), 페이지 캡 초과 잔여분, 응답에 없는 VPC 행(예: RAM 공유 크로스 계정) — 를 성공으로 보고하지 않고 불완전으로 공지. 웹 태스크 롤에 read-only ec2:DescribeTransitGatewayVpcAttachments 1종 추가(terraform apply 필요), TGW SDK 커맨드-IAM 매핑을 고정하는 테스트 포함.
- 계정별 리소스 추이 + 파생 보안 카운트 이력화: 일별 인벤토리 스냅샷을 계정별로 기록(sync의 신뢰 계정 집합 기준 — 미도달 계정은 당일 기존 행 보존, 도달했지만 0건인 계정은 진짜 0 기록), 추이 API가 accounts 스코프를 수용(검증된 CSV; `__all__`은 서버에서 self+활성 멤버 계정으로 해석 — 필터를 걷어내지 않음: 무필터 조회는 백필의 'aggregate' 행과 오프보딩된 계정 이력까지 합산)하고 일자·타입별 계정 커버리지를 반환, 홈 추이 차트·수량 변화 테이블·7일 순증감·비용 영향 추정이 계정 선택을 따름 — 가드는 비교 두 시점에서 각 타입의 커버리지가 그 타입이 도달 가능한 스코프와 정확히 일치할 것을 추가로 요구(S3 등 호스트 전용 SDK 수집 타입은 호스트 계정 기준, 나머지는 해석된 전체 스코프 기준 — sync는 타입별로 돌므로 한 계정이 특정 타입 run에서만, 두 시점 모두에서도, 침묵 가능)해, 침묵한 (계정, 타입) 일자나 계정별 이력이 없는 배포 경계는 플릿 변화를 지어내지 않고 KPI·변화 테이블은 '—', 비용 영향 패널은 숨김, 차트는 해당 시점을 공백(라인 갭)으로 표시(공지 캡션 포함); 유효하지 않은 ID로 좁혀진 CSV 선택이나 계정 레지스트리 조회 실패 시의 전체 계정 폴백은 차트 아래에 공지되고, 비용 영향 패널은 자체 조회가 폴백됐거나 차트와 다른 스코프로 해석된 경우 숨김(계정별 이력은 본 배포 이후부터 축적; 스냅샷에는 여전히 리전 차원이 없어 리전 스코프를 좁히면 추이 기반 KPI는 계속 숨김). sync가 파생 보안 시리즈 3종(Public S3 Buckets·Open Security Groups·Unencrypted EBS)을 보안 페이지의 판정 술어 그대로(락스텝 가드) 방금 동기화된 인벤토리에서 COUNT해 이력화 — 변화 테이블 및 차트의 기본 숨김 '보안 시리즈' 토글 그룹(상위 실제 타입 뒤에 항상 추가되어 접근 가능)으로 표시되지만 이중 계산 방지를 위해 일별 total에서는 제외. EKS/K8s 카운트는 의도적으로 미이력화(v2에는 K8s 배치 수집이 없음 — EKS는 온디맨드 라이브 조회; ECS tasks/services는 자체 동기화 타입으로 이미 추이 존재).
- 인벤토리/데이터소스 i18n 완결: 범용 인벤토리 페이지(CloudFront/DynamoDB/WAF 포함 전 타입)와 데이터소스 허브(폼·탭·카드 대시보드·Explore·로그 뷰)의 한국어 UI 문자열이 en/zh/ja로 번역됨 — 미등록 리터럴 17건, 동적 카드/노트 카탈로그(card_catalog 제목, datasource-render 결과 note), 로그 뷰 캡션 패턴, 도넛/차트 제목 패턴을 등록. 도넛 제목은 완전 한국어로 조합해 tt() 1회로 번역(표본 접미사 선번역은 번역 불가한 혼합 문자열을 만들었음), 영문 액션 버튼 2종(Add datasource/Test connection) 현지화. 래칫 테스트가 정적 리터럴 커버리지를 고정(동적 문자열은 등록된 카탈로그와 RULES로 커버 — 완전성 증명이 아닌 회귀 방지 장치). 컬럼/스펙 라벨은 의도적으로 영어 유지.
- 500행 캡 초과 시 전수 집계: 캡에 도달한 인벤토리 페이지가 서버 측 GROUP BY(상태 타일, 분포 도넛, 상태 필터·패싯 드롭다운 옵션, 정확한 총계)를 전체 스코프 플릿 기준으로 조회 — v1은 집계 SQL을 전 플릿에 실행했고 v2의 표본 기반 수치는 500대 초과 시 조용히 부정확했음. 커버리지는 차원별: 클라이언트 파생 값 차원(lambda runtime·dynamodb billing 도넛, ecs_task cluster/cpu/memory 패싯, opensearch 암호화 상태 도넛, msk kafka 버전 패싯)은 표본 유지, 고유값 50개 이상 옵션 목록도 표본 폴백 — 표본 기반 도넛은 모두 '(표본 기준)'으로 자체 공지(종전엔 무표기). 전수 도넛의 '기타'는 플릿 총계 기준으로 계산되어 서버 버킷 캡과 무관하게 합계가 맞음. 집계 호출 1회가 기존 총계용 summary 호출을 대체하며, 테이블·Top-N 바·하이라이트 카드는 의도적으로 표본 유지.
- 데이터소스별 연결 설정: 데이터소스 폼에 Settings 섹션 추가 — 업스트림 쿼리 타임아웃(초 1–60, 기본 10; Prometheus/Mimir는 API timeout 파라미터로 커넥터 HTTP 타임아웃 아래로 캡, ClickHouse는 max_execution_time)과 ClickHouse 기본 database(식별자만, 웹 계층과 커넥터 양쪽에서 HTTP 호출 전 검증) — 인스턴스별로 저장 — ClickHouse 제한은 모든 경로(Explore·서비스 그래프·에이전트/워커)의 상한으로 적용되고(호출자는 더 짧게만 조정 가능; 기본 10초, 커넥터 HTTP 타임아웃을 그 위로 정렬) Prometheus/Mimir 제한은 Explore 경로에 10초 캡으로 적용되며, database는 system/information_schema를 양쪽 검증 계층에서 거부. v1의 결과 캐시 TTL은 의도적으로 미이식(v2 질의 경로는 무캐시 설계), 타임아웃 단위는 ms→초 변경 — 모두 가이드에 공지. ClickHouse의 56–60초 설정은 Lambda 한도 때문에 유효 55초로 단축되며 가이드에서 저장 값과 실제 상한을 구분한다.
- ECS 통합 개요 페이지(/inventory/ecs, 사이드바 ECS 서브그룹의 'ECS 개요'): v1의 한 화면 뷰 복원 — 요약 KPI 밴드(클러스터/서비스 수는 로드된 페이지 기준[500 캡 도달 시 '+'], 태스크 수는 공용 summary, Desired 대비 미달 태스크 타일은 비절단 서비스 페이지에서만 집계 — 표본을 전체 합계처럼 제시하지 않음)와 클러스터·서비스 테이블을 한 화면에 세로로 배치. 각 테이블은 검색/패싯/상세가 있는 타입 페이지로 '전체 보기' 링크(개요는 읽기 전용 글랜스 레이어), 500행 이상은 표본 표기, sync 실패 시 오래된 데이터 캡션, 미수집 시 '미수집' 표시(빈 플릿 조작 없음).
- 대시보드 온디맨드 동기화: 헤더에 관리자 전용 '전체 동기화' 버튼 추가 — 전체 타입 인벤토리 sync를 1회 dispatch(비동기 배치 시맨틱을 그 자리에서 공지 — 큐 등록 확인일 뿐 완료 보장이 아니며 이미 실행 중인 타입은 건너뜀; 관리자 전용·sync 비활성 상태를 일시 오류와 구분해 표시; 데이터는 수 분 후 일반 Refresh로 반영, 낙관적 갱신 없음).
- S3 보안 드릴다운: S3 페이지에 v1의 리전별 버킷 맵(블록 타일 — Public=빨강 > Versioned=초록 > Standard=시안, 플래그 미동기화 버킷은 명시적 Unknown=회색으로 표시해 확정 Standard로 읽히지 않음; 블록 클릭 시 상세 패널, 500행 캡 초과 시 표본 기준 표기; Public 플래그 미상 버킷은 버저닝이 알려져 있어도 Unknown — 거부된 정책 조회가 안심 색으로 가려지지 않음), 버킷 상세에 'S3 접근 권한 보유 IAM Role' 섹션(관리자 전용 — 비관리자에겐 권한 안내 표시; 신규 sync되는 연결 AWS 관리형 정책이 검사 세트[AmazonS3*/AdministratorAccess/PowerUserAccess/ReadOnlyAccess, job-function 경로 포함]에 일치하는 경우 최대 30개 — 다른 정책도 S3를 부여할 수 있어 빈 결과는 검사-세트 한정 문구; 마지막 sync run 상태가 모든 결론을 게이트 — 실패/부분 run에는 오래된 데이터 배너, 빈 결과는 24시간 내 성공·비절단 run에서만 확정(하단에 기준 시각 표기); 500행 표본 표기; 인라인/버킷 정책 경유 접근은 범위 밖임을 명시, 정책 목록 sync 전에는 '미동기화' 안내 — terraform apply + 다음 sync 후 표시; 참고: 정책 목록 하이드레이트 실패(SCP 차단, 또는 전 계정 합산 role 수가 rate-limit 예산 초과) 시 선택적인 연결 정책 열을 제외해 재시도하며(다른 추가 조회는 남아 있어 실패할 수 있음) 기본 iam_role 인벤토리는 유지되고 이 섹션만 '미동기화'로 표시(run은 degraded freshness로 공개) — 이 경로의 run 전체 failed·전 계정 last-good 동결은 기본 쿼리까지 실패한 경우이며 그 외 최종 run 상태는 통상 sync 라이프사이클을 따름 — ADR-010 개정의 공지된 시맨틱) 추가.
- 그룹 비용 차트: ECS Tasks 페이지에 v1의 Cost by Service 차트(클러스터 스코프 서비스별 CPU vs Memory 일일 비용 분해 — 공용 추정 상수 사용, FARGATE 한정 상위 10, 500행 캡 초과 시 표본 기준 표기; EC2 태스크는 추정 불가로·서비스 없는 태스크는 그룹 기준 부재로 제외; 두 $ 시리즈는 하나의 공용 스케일 사용 — CPU vs Memory 비교가 실제 비율 유지), EKS 컨테이너 비용 페이지에 Node별 일일 비용 + Pod 수 차트(페이지 자체의 OpenCost 노드 할당 + pods 목록, 신규 fetch 없음, 비용 내림차순; 비용 상위 15개 + 개수 표기 제목; 귀속 안 된 pod가 하나라도 있는 클러스터는 그 노드들의 Pod 값을 '—'로 표시 — 불완전 귀속에서는 표시 수치가 과소집계일 수 있으므로 절대 확정 숫자로 그리지 않음) 추가 — 신규 멀티 시리즈 그룹 바 프리미티브 기반, v1 이중 축의 시리즈별 자체 스케일 대체는 혼합 단위 시리즈에만 적용(값 라벨이 실제 수치/단위 표기, null 값은 빈 트랙과 '—').
- 상세 드릴다운 퀵윈: Bedrock 모델 상세 패널에 선택 기간 기준 모델별 호출/토큰 시계열 차트(API가 모델별 series를 합산에 버리지 않고 보존; 빈 시리즈는 '시계열 데이터 없음'), ElastiCache 상세에 연결된 보안 그룹별 인바운드 규칙 전개(RDS 드릴다운 섹션/라우트 재사용 — 동기화 인벤토리만 사용, 라이브 AWS 호출 없음, 미동기화 SG는 'not synced'), EBS 볼륨 상세에 실측 라이브 메트릭(기간 합계 환산 Read/Write IOPS·Queue Length·Burst Balance — 최신값 + 1시간 스파크라인, 공용 라이브 메트릭 계약) 추가.
- WAF/EKS 퀵윈: 신규 sync 인벤토리 타입 2종 — WAF Rule Groups(scope 도넛, WCU 용량 바)·WAF IP Sets(IPv4/IPv6 분포, 주소 수 — addresses 필드 부재는 0이 아닌 미상) — Security 그룹 개요의 타입별 카운트 타일에 합류(v1의 waf 3-KPI 페이지는 그룹 개요 + 전용 타입 페이지 구조로 대응; terraform apply + 다음 sync 후 표시); EKS 컨테이너 비용 페이지의 잔여 한국어 하드코딩 문자열 번역 적용(제목/부제/추정 배너/빈 상태/검색 placeholder 4개 언어 등록); EKS 노드 플릿의 Total Memory 타일에 allocatable + reserved% 힌트(allocatable 미보고 시 생략) 추가.
- 드릴다운/온보딩 퀵윈: S3 버킷 상세에 Tags 섹션(버킷별 태그 신규 sync — 태그 없음은 '—', 권한 거부 버킷은 미표시; terraform apply[신규 읽기 전용 IAM 권한 + sync 람다 zip] 후 다음 sync부터 표시), EKS 노드 드릴다운 Pods 테이블에 Pod IP·Service Account 컬럼('-'=미상), /eks 페이지에 접근 불가 배너(클러스터는 등록됐지만 라이브 K8s 데이터를 하나도 읽지 못할 때 — 클러스터별 실패 원문과 언어별 docs 사이트 EKS 개요 가이드 링크 표시) 추가.
- 컴플라이언스 완료 이메일: 벤치마크 실행이 성공적으로 완료되면 벤치마크명·scope·전체/통과/실패 건수·통과율·/compliance 링크가 담긴 best-effort SNS 이메일 발송 — AI 진단 알림의 토픽·플래그·관리자 일시중지 스위치를 재사용(중지/미설정이면 조용히 생략, 메일 실패는 실행 결과에 영향 없음), 벤치마크당 60분 1건 제한(재실행 재발송 방지), 실행별 내구 배달 레코드(compliance_runs notified_at/notify_outcome 신규 마이그레이션, agent 읽기 뷰 재투영; ADR-013 개정으로 기록).
- ECS Tasks 페이지: 접이식 '비용 계산 근거' 패널 — Daily $/Monthly 추정의 Fargate 단가표와 수식을 추정기가 실제로 쓰는 동일 상수로 렌더링(deriver가 공용 cost-basis 소스를 import하도록 변경), 계산 예시와 주의사항(FARGATE launch type 한정, 임시 스토리지 미반영, 고정 단가, ×30 월 추정) 포함.
- 홈 대시보드: '월 비용 영향 추정' DIVERGING 바 차트(공유 0축 기준 서명 바 — 증가는 warm 극, 감소는 positive 극, 대칭 스케일, 30일 수량 델타는 보조 수치 — 넓은 화면은 인라인, 좁은 화면은 눈에 보이는 둘째 줄(title 툴팁은 터치에서 뜨지 않음); 비정상 값은 $0을 지어내지 않고 '—'; 색상쌍 색각 안전성 검증 CVD ΔE 라이트 13.9/다크 12.2 — 목표 8 이상, 모든 바에 서명된 값 라벨) — 30일 리소스 수량 변화 × 타입별 정적 단가 휴리스틱, |영향| 내림차순 상위 8, 청구 데이터가 아닌 근사임을 명시; 전용 35일 계정 스코프 추이 조회로 기본 화면에서도 표시, 완전히 제거된 타입의 절감도 포함, 최신 스냅샷이 오래됐거나 리전 스코프가 좁혀졌거나(스냅샷에 리전 차원 없음; 계정 스코프를 좁히면 해당 계정의 변화량으로 산정) 기준일에 있던 가중치 타입이 최신일에 누락(부분 sync fan-out)이면 숨김, 30일 기준값·단가 항목 없는 타입은 $0로 표시하지 않고 제외.
- 차트 퀵윈(컴플라이언스/S3/서브넷): Compliance 페이지에 v1의 Alarms by Section 막대 차트(pass-rate 목록과 동일한 클라이언트 롤업 기반 섹션별 Alarm 건수 — 0건 섹션은 막대 없음, 전부 통과 run은 차트 생략), S3 페이지에 Security Status 플래그 바 차트(Policy Private/Policy Public/Versioned/Logging 플래그별 버킷 수 — 신규 generic 독립 플래그 spec 옵션; Policy 막대는 버킷 정책 기준만 측정(전체 노출 판정은 Security 페이지 몫), 정책 없는 버킷은 Policy Private로 집계(두 S3 인벤토리 타입이 동일 시맨틱 공유), 미상(권한 거부) 버킷은 어느 쪽에도 세지 않으며, 새로 sync에 추가된 버킷 정책 공개 플래그가 다음 sync로 채워지기 전에는 Policy 막대를 0/0으로 그리지 않고 숨김), Subnets 페이지에 VPC별 서브넷 수 카운트 바 추가.
- 보안/토폴로지 퀵윈: Security 페이지에 v1의 Security Issues Summary 막대 차트(이슈 클래스별 1개 막대 — 4개 점검의 발견 건수 + ECR 스캔 상세에서 합산한 CVE Critical/High; 0건 막대는 제외, 전부 0건이면 차트 자체를 생략)와 최초 조회 중 명시적 로딩 표시(데이터 도착 전 0값 타일/빈 차트가 이상 없음처럼 보이던 문제 해소) 추가; 요청 흐름 토폴로지 페이지에 종류/health 색상 범례(현재 그래프에 존재하는 종류·타깃 health 상태 칩, 다크 모드 대응) 추가, 인프라/K8s 맵 범례에 카드 상태 점(ok/warn/bad/neutral) 설명 추가.
- 차트 퀵윈: ElastiCache 페이지에 v1의 Node Type Distribution 카운트 바를 차트 밴드에 표시(엔진 도넛과 같은 화면)(신규 generic 카운트 분포 spec 옵션), OpenSearch 페이지의 두 번째 도넛을 파생 Encryption Status(Full/Partial/No, 시맨틱 색상 — 한쪽이라도 미상인 도메인은 미암호화로 세지 않고 제외)로 교체.
- 상세/컬럼 퀵윈: IAM 역할 테이블에 Description 컬럼, Lambda 테이블에 사람이 읽는 Code Size 컬럼(상세 패널도 원시 바이트 대신 표시), Lambda 상세에 레이어별 name:version 목록과 명시적 'Not in VPC' 상태의 Network 섹션, WAF 상세에 원시 JSON 앞에 Allow/Block 기본 액션 표시 추가.
- EKS 비용 페이지: 접이식 '비용 계산 근거' 패널 — OpenCost 실측 vs 요청 기반 추정 비교표(5개 비용 항목), 추정기가 실제로 계산에 쓰는 동일 단가 상수로 렌더링되는 수식(단일 소스 — 문서 숫자가 계산과 어긋날 수 없음), 계산 예시, 주의사항(Fargate형 단가, Spot/RI 할인 미반영, 요청≠사용량, Network/PV/GPU는 OpenCost 설치 시에만).
- 비용 페이지 퀵윈: 일평균·전월 총액 KPI 타일 + 서비스 타일의 'N개 >20% 증가' 서브텍스트, 로드는 성공했지만 데이터가 0건일 때 중립적 데이터 없음 배너(온디맨드 가용성 확인 버튼 포함; Cost Explorer 온보딩 안내는 호스트 계정에서 'not_enabled' 판정이 확인된 경우에만 표시 — 활성화 후 표시까지 최대 24시간), 서비스 테이블의 일평균 정규화 임계값 색상 변화율 셀(>20% red, >0 orange, <0 green; 기준월 없는 행은 '—'로 표시하고 마지막에 정렬)과 점유율 미니 바 + 실제 숫자 정렬 — 공용 메트릭 테이블 크롬(검색·표시/전체 카운터·문제만 토글)이 함께 적용되고 모바일은 카드 대신 가로 스크롤로 전환.
- 상세 패널 렌더링 퀵윈: EBS attachment에 DeleteOnTermination 플래그(설정 시 — 인스턴스와 함께 볼륨 삭제), EBS 상세에 암호화 판정 배너(green+KMS 키 / red+암호화 사본 권고; 미상은 표시 안 함)와 마지막 sync 시점 미연결 볼륨의 유휴 비용 힌트(스냅샷 기준 명시), ECS 클러스터 settings를 raw JSON 대신 라벨–값 행으로 렌더링.
- 인벤토리 퀵윈: CloudFront 테이블에 Name 컬럼(태그 파생), CloudTrail 테이블에 Last Delivery (UTC) 컬럼(가장 최근의 성공한 배달 시각 — 실패 신호는 상세의 배달 오류) + 상세 패널에 CW Logs 역할과 CloudWatch Logs/다이제스트 배달 시각·오류, 로깅 중지 시각(다음 sync 실행 후 표시), ECR 테이블에 Encryption 컬럼(타입 값 그대로 — AES256/KMS/KMS_DSSE 등) 추가.
- AI 진단: 리포트/다이제스트 이메일의 관리자 일시중지 스위치(Aurora 설정 1행 — 배포 없이 중지; 다이제스트 실행을 걸친 일시중지 동안 완료된 리포트는 토픽 미구성 때와 동일하게 이메일에서 제외되며, 설정 조회 실패 시 발송 쪽으로 fail-open) + 인쇄용 리포트 뷰(새 탭 흰 배경 A4 — 커버 블록, 번호 앵커 목차, 섹션별 page-break, 인쇄/닫기 버튼)를 기존 PDF 내보내기와 함께 제공. 합성 사례 평가 CLI로 근거 일치·판단 유보·커버리지·지연·확인된 비용을 측정하며, 모델 실행은 명시적 선택이고 합성 사례 결과는 운영 정확도가 아니다.
- 리소스 타일 마이크로스탯 서브라인(/inventory/g 카테고리 페이지와 대시보드 홈 타일 — 하나의 공유 맵에서 렌더링되어 두 표면이 드리프트하지 않음): 타입별 상태 분해 — EC2 running/stopped, Lambda 런타임 수(컨테이너 이미지 함수는 'custom'으로 집계)·>300s 타임아웃, EBS 총 GiB·미암호화, RDS Multi-AZ/미암호화, ECR scan-on-push/immutable, S3 public/versioning off, IAM no-MFA, SG open-ingress, CloudFront enabled, VPC 서브넷·NAT·TGW 구성, 그리고 ECS services/tasks·WAF rule groups/IP sets 크로스 카운트; 대시보드 EKS 타일에는 라이브 ready 노드/파드/디플로이 서브라인 추가 — 계정·리전을 하나씩 명시하고 탐색이 완전하며 등록된 모든 클러스터가 응답한 경우에만, 고유 클러스터 이름과 계정·리전 정보가 타일 집계의 조회 범위와 일치하는지 확인해 표시(부분 수집이나 범위 불일치로 확정 수치를 지어내지 않음) — 모두 기존 summary 집계·fleet 조회에서 계산(신규 AWS 호출 없음); 로딩 중이거나 집계가 실패하면 서브라인과 상태 판정 모두 0을 지어내지 않고 숨김.
- 컴플라이언스 컨트롤 상세: 슬라이드오버에 Status/Reason/Resource와 함께 컨트롤 description(권고 배경 설명) 표시 — 새 실행부터 컨트롤별로 수집하며, 이전 실행의 행은 설명을 지어내지 않고 '—'로 표시.
- EKS 개요: 접이식 클러스터/VPC facet 필터 — 멀티 선택 클러스터·VPC 칩(VPC 칩에 클러스터 수 표시), 활성 필터 배지, 전체 해제, filtered/total 카운터 — 클러스터 카드와 하단 fleet 패널을 함께 좁힘. 계정·리전 변경 시 EKS 목록과 플릿 데이터를 갱신하고 이전 선택의 늦은 응답을 반영하지 않습니다. 교차 계정 등록은 선택한 클러스터를 검증하고 후속 조회에도 계정·리전 정보를 유지하여 동명 클러스터를 구분하며 기존 호스트 등록과 호환됩니다. 조회 범위 제한과 부분 실패를 명시하고 호스트 계정 결과로 조용히 대체하지 않습니다. 탐색 응답의 최상위 `region`은 조회 대상이 하나일 때만 제공하며, 멤버 계정·기본 리전 외 클러스터의 NFM 파드 전송량은 지원하지 않음을 명시합니다. 기본 멤버 Kubernetes 토큰과 Access Entry 확인에는 등록된 멤버 역할을 사용하여 호스트 인증 정보를 분리합니다. 멤버 클러스터에 호스트 역할만 등록했던 환경은 해당 멤버 역할의 접근 설정이 필요합니다. 공유 멤버 역할은 Secrets 조회가 가능한 AdminView 대신 View와 노드 전용 읽기 RBAC를 사용하며, 계정 비활성화·삭제 후에도 관리자가 저장된 등록·인증 정보를 정리할 수 있습니다.
- EKS 노드 fleet 페이지: 노드별 3분할 용량 바(Requested / Available / System-Reserved, CPU·메모리) + 'avail X | rsv Y' 캡션; 스케줄러 요청 합계는 클러스터별 pods 조회로 계산하며, pods 조회가 실패한 클러스터는 0으로 조작하지 않고 '요청량 미상'으로 표시; 종료(Succeeded/Failed) 파드는 모든 표면(fleet 목록·개요 노드 바·노드 드릴다운)의 요청 합계에서 스케줄러 예약과 일치하도록 제외(native-sidecar init 요청은 미집계 — 알려진 후속 과제), 40개 초과 시 저하 데이터 행 우선 → 압박 큰 노드 순으로 표시하고 잘림을 명시.
- EC2 진단 테이블: Private IP 컬럼 추가, 행 클릭 시 24시간 네트워크 패널 슬라이드인 — 시간별 NetworkIn/NetworkOut 차트(KST 축) + Total In/Out(24h) 타일, 인스턴스의 계정·리전 스코프 적용; 누락 시리즈는 0을 만들지 않고 '데이터 불가'로 표시.
- RDS 상세 패널: 연결된 각 보안 그룹의 인바운드 규칙 체이닝 — 프로토콜, 포트 범위, 소스 칩(설명 포함 CIDR, 참조 SG, prefix list; 전체 인터넷 소스 강조) — 동기화된 보안 그룹 인벤토리에서 해석하며 라이브 AWS 호출 없음; 인벤토리에 없는 그룹은 '규칙 없음'이 아닌 '미동기화'로 표시.
- OpenSearch 인벤토리 sync에 상세 컬럼 8종 추가(서비스 소프트웨어 업데이트 가용성, 로그 퍼블리싱, 엔드포인트 HTTPS/TLS/커스텀 엔드포인트 정책, Auto-Tune, 스냅샷 시각, 고급 옵션, 액세스 정책, 업그레이드 상태) — 상세 패널에 읽기 쉬운 필드로 표시, 다음 sync 실행 후 반영.
- EC2 인벤토리: 차트 밴드에 최신 CloudWatch CPU 기준 인스턴스 Top 15 바 차트(Name 태그 라벨, 없으면 인스턴스 ID) — 인벤토리 리전별로 배치 GetMetricData를 호출해 fleet 전체를 순위화하고, 같은 배치가 fleet 평균 KPI 카드도 공급.
- OpenSearch 상세 패널: cluster_config/EBS/VPC/암호화 원시 JSON 블롭을 구조화된 섹션으로 대체 — Dedicated Master, Zone Awareness, Warm/Cold 스토리지, Multi-AZ Standby, EBS 볼륨 한 줄 요약(타입·크기·IOPS·처리량), VPC/서브넷/SG 목록, KMS 키, 고급 보안 플래그 배지(파생되지 않는 필드를 위해 고급 보안/Cognito 원시 블롭은 계속 노출).
- ElastiCache/OpenSearch/MSK 상세 스파크라인 + Lambda 메모리 히스토그램(v1 패리티): 라이브 메트릭 상세 패널에 스펙 메트릭별 최근 1시간 5분 단위 스파크라인 블록 추가(포인트 ≤2개는 Avg/Max/Min 폴백, 시리즈 부재는 '데이터 불가'; trends=1 계약의 bounded read-only GetMetricData 1회 — 리소스의 계정·리전을 그대로 전달), Lambda 페이지에 기존 Top-N 바 옆 메모리 할당 히스토그램(메모리 크기별 함수 수, 상위 10개 숫자 정렬 — 신규 generic 스펙 옵션) 추가.
- RDS 인스턴스 상세 시계열(v1 패리티): RDS 슬라이드오버에 추이 블록 3종 추가 — v1 6개 메트릭(CPU·여유 메모리·커넥션·Read/Write IOPS·여유 스토리지)의 최근 1시간 5분 단위 스파크라인(포인트 ≤2개는 오해를 부르는 2점 선 대신 v1 Avg/Max/Min 폴백, 시리즈 부재는 '데이터 불가'), 여유 메모리 24시간 추이, CPU 14일 일별 추이(각각 Avg/Max/Min 타일 포함). read-only GetMetricData 2회 병렬 호출(스파크용 ~65분 윈도우 + 장기 추이용 14일 윈도우 — Period는 윈도우가 아니라 해상도), opt-in `trends=1`은 추이만 반환 — 기존 `?id=` 응답 형태와 소비자는 그대로; IAM/Terraform 변경 없음.
- 홈 대시보드 추세 퀵윈(v1 패리티): 리소스 추세 차트에 Core Resources(상위 5종, 기본 표시)/Other Resources(기본 숨김 — 기본 뷰가 기존 8라인에서 5라인으로 바뀌며 숨긴 3종은 칩 클릭 한 번으로 복원; 토글해도 라인 색상은 고정) 그룹의 시리즈 토글 칩 추가, 인라인 요약 KPI 바(추적 리소스 타입 수 · 전체 리소스 · 7일 순증감 ± 색상 — 스냅샷 2개 미만, 델타 테이블과 동일한 ±2 캘린더일 허용 범위 내 스냅샷 부재, 유일한 기준점이 최신 스냅샷 자신인 경우[동기화 지연], 리전 스코프 축소 시(스냅샷에 리전 차원이 없어 리전 스코프된 총계와 스코프되지 않은 증감을 한 줄에 섞지 않음; 계정 스코프 축소 시에는 해당 계정의 순증감을 표시), 그리고 두 비교 시점의 스냅샷 타입 구성이 다른 경우(엄격 패리티 — 부분 동기화 일자에 대한 어떤 diff도 플릿 변화로 위장된 동기화 아티팩트이므로) 0을 지어내지 않고 '—') 추가. 인접한 리소스 수량 변화 테이블도 동기화 일자가 없는 타입을 Current 0/−100%로 지어내지 않고 '—'로 표시.
- EBS 볼륨 상세 드릴다운(v1 패리티): 볼륨 슬라이드오버에 연결된 EC2 인스턴스 enrichment 카드(동기화된 인벤토리의 Name/타입/상태 배지 — 동기화에 없는 인스턴스는 상태를 지어내지 않고 id + 'inventory에 없음'으로 표시)와 해당 볼륨의 스냅샷 서브리스트(최신 20개: id · 용량 · 암호화 배지 · 날짜, 상한 표시와 '이 볼륨의 스냅샷 없음' 빈 상태 포함)를 추가. 이미 동기화된 행에 대한 순수 Aurora 교차조회(계정 스코프 BFF 라우트 1개 신설) — 신규 AWS 호출 없음.
- 소규모 v1 패리티 스윕: CloudTrail 이벤트 행 클릭 시 상세 슬라이드오버(이벤트 ID/리전/소스 IP/유저 에이전트/액세스 키/에러 코드, 이벤트의 모든 리소스, 그리고 **관리자 전용**(저장소의 신원 데이터 게이팅 관례와 일치)의 프로젝션된 raw 이벤트 뷰 + 액세스 키 — userIdentity는 선별된 신원 속성으로 축소되고 request/response 파라미터 내 자격증명 계열 키는 정규화된 deny-list로 재귀 마스킹(CloudTrail 자체 민감 필드 마스킹 위의 defense-in-depth — 완전성 보장은 아님); 동일한 LookupEvents 호출, 신규 AWS 표면 없음); CloudWatch 알람 기본 정렬을 worst-first로 — 행 캡 이전 SQL에서 적용되어 발화 중 알람이 항상 페이지에 포함(ALARM → INSUFFICIENT_DATA → OK, 최신 상태 변경 우선 — 컬럼 헤더 클릭 정렬은 그대로 우선); 인벤토리 '총 N' 타일·페이지 부제목·필터 총계·리스크 히어로 총계가 500행 fetch 캡 도달 시 실제 DB 카운트를 사용하며(현재는 타입별 집계 엔드포인트가 공급 — 위 전수 집계 항목 참조), summary 엔드포인트(홈 대시보드도 호출)가 이미 전달받던 리전 스코프를 이제 실제로 반영해 리전 축소 시 랜딩 페이지 카운트/스플릿도 함께 축소됨; Lambda 행의 최종 수정일 포맷 + null 런타임을 'custom'으로 표시(컨테이너 이미지 함수 — 테이블·도넛·패싯·상세 일치); Bedrock 페이지에 '사용 모델' KPI 타일(선택 기간 내 실제 호출된 모델 수; 30d 범위는 ~2주 지표 탐색 윈도우를 표기) 추가.
- AI 진단 생성 UX 퀵윈(v1 패리티): 생성 중 mm:ss 경과 타이머와 섹션별 체크리스트 그리드(완료/대기 2단계, UI 언어로 표시 — 워커가 progress JSONB에 추가로 스트리밍하는 `completed` 목록 기반; 동시 렌더 특성상 진행 중 섹션 텔레메트리가 존재하지 않아 스피너는 의도적으로 제공하지 않음; 이전 형식의 진행 중 행·카탈로그 드리프트 시 기존 진행 바 뷰로 폴백), 완료 리포트에 통계 바(섹션 수 · 소요 · 리포트 ID — 소요는 종료 시점에 기록되는 신규 `finished_at` 컬럼[추가 마이그레이션 1건] 기반; 값이 없는 레거시 행은 소요를 생략하고 절대 임의 산출하지 않음), 빈 상태에 Deep 티어 태그가 붙은 전체 섹션 범위 프리뷰, 완료된 히스토리 행에 인라인 MD/DOCX 다운로드 링크(리포트를 열지 않고 즉시 다운로드) 추가.
- AI 진단 패리티 배치(v1 패리티): 완료 리포트를 접을 수 있는 섹션 카드 + 고정 목차 사이드바(클릭 시 해당 섹션으로 스크롤) + 본문 키워드 기반 섹션별 심각도 아이콘(점수가 아닌 표시 휴리스틱임을 명시; 섹션 헤딩이 없는 리포트는 기존 연속 뷰 유지)으로 렌더링; 리포트 생성 언어 선택(한국어/English/中文/日本語 — UI 언어 기본값, 수동 실행·스케줄 모두 적용; 언어가 실행 dedup 키에 포함되어 같은 시간대 언어 전환 시 이전 언어 리포트를 재사용하지 않고 새로 실행; 롤링 배포 호환을 위한 레거시 dedup 키 read 폴백이 이번 릴리스 한정으로 포함 — 다음 릴리스에서 제거); 자동 진단 스케줄에 KST 상세 설정(매주/격주 요일, 매월 1–28일, 실행 시각)과 최근 실행 시각 표시 추가 — 미설정 필드는 기존 주기-간격 동작 유지; 구독자 패널에서 관리자가 테스트 알림을 발송 가능(기존 진단 토픽 한정 SNS publish 1건 — web 태스크 최초의 관리자 전용 `sns:Publish`; 발송 실패는 조용한 성공이 아니라 에러로 표시).
- 인벤토리 KPI/차트 퀵윈 배치(v1 패리티): EC2에 실행 중 총 vCPU 타일(인스턴스별 `cpu_options` 코어×스레드 — 타입 기본값이 아닌 실제 vCPU), RDS에 총 할당 스토리지 타일, Lambda에 장기 타임아웃(>300s, danger)·평균 메모리 타일, EBS 볼륨에 암호화율 타일(100% → accent, <80% → danger) 추가; ECS 클러스터는 일반 상태 타일 대신 전용 KPI 밴드(ACTIVE 수·실행 태스크·활성 서비스·컨테이너 인스턴스)를 표시; ECR 행에 Scan on Push 컬럼 추가(스캔 설정 누락/파싱 불가 시 API 기본값인 No로 집계); CloudWatch 알람 상태 도넛은 크기순 팔레트 색 대신 고정 시맨틱 컬러(초록 OK / 빨강 ALARM / 회색 INSUFFICIENT_DATA)를 사용.
- 데이터소스 Explore/관리 패리티 배치: 8개 커넥터 타입 전부에 큐레이트 예제 쿼리·자연어 프롬프트 칩, Loki 전용 로그 스트림 뷰어(타임스탬프·라벨 배지·스크롤 패널), 7d/30d 기간 프리셋(kind별 API 상한: prometheus/mimir는 커넥터가 업스트림 `timeout`을 전달하는 조건으로 30d — 커넥터 변경은 `terraform apply`로 배포되므로 30d 의존 전 apply 필요; Loki는 7d; 5000-포인트 밀도 캡 유지), 결과 메타데이터 바(행/시리즈 수 · 실행 ms · 쿼리 언어 · 형태), NL→쿼리 생성 후 닫을 수 있는 "AI 생성됨" 배너, 관리 탭 KPI 타일과 수동 새로고침 버튼, kind별 DEFAULT 데이터소스 행의 "AI로 진단" 딥링크(챗 도구 경로가 kind별 default를 해석하므로 default 행·지원 kind 한정, 섹션 고정 프롬프트로 `/assistant?q=` 컴포저 프리필 — 검토 전용, 자동 전송 없음), Tempo/Jaeger 트레이스 결과의 비례 duration 바 추가.

- 데이터소스 상세 페이지에 사전 생성 카드 대시보드 추가: 등록 시(및 일일 인덱스 배치마다) 캐시된 스키마로부터 예상 카드 세트를 도출하고 각 카드가 사용할 쿼리를 미리 저장(신규 `datasource_dashboard_cards` 테이블 + 인덱스 워커의 결정론적 `card_catalog` — prometheus/mimir는 타깃·CPU·메모리·디스크·로드·네트워크·컨테이너·재시작을 포괄하는 13종, loki 2종·tempo 2종·clickhouse 2종) — ready Prometheus/Mimir 카드는 등록 전에 해당 데이터소스에서, 페이지가 실제 실행할 instant/range 툴 그대로 라이브 검증하며(확정 PromQL 오류 — 응답 본문 기반, 단순 HTTP 4xx 아님 — 는 해당 카드만 비활성화하고 다음 일일 실행에서 재검증, 일시적 커넥터 장애·재수집 실패·카드 요구 메트릭을 판정할 수 없는 절단 스키마는 모두 기존 카드 세트 보존; 커넥터 metric-metadata 툴에는 확정 `exists` 플래그와 업스트림 3초 제한 추가) — 카드 빌드는 기존 datasource-index 잡 내부에서 실행되므로 diag-signal 칩과 동일하게 `datasource_diagnosis_enabled` 게이트(기본 false; `workers_enabled`/`agentcore_enabled`/`integrations_enabled` 선행) 하에 동작 — 페이지가 저장된 쿼리를 기존 read-only 쿼리 API로 조회 시점에 라이브 실행해 렌더링(stat/시계열/테이블 카드, 미충족 카드는 누락 항목과 함께 비활성 표시, 실패 카드는 조용한 0이 아니라 인라인 에러로 표시).
- 토폴로지 인프라 페이지에 컬럼형 맵 뷰 2종 추가 — 5컬럼 인프라 리소스 맵(External | VPC | Subnet | Compute | NAT)과 클러스터별 K8s 맵(Ingress → Service → Pod → Node — in-cluster 조회 경로가 host 스코프라 host 계정의 connected 클러스터만 대상) — 고정 컬럼 ReactFlow에 실제 엣지 연결선을 그리는 그래프로 렌더링되며, 클릭 교차 하이라이트·검색 하이라이트·색상 범례 포함. 기존 인벤토리/EKS 조회와 기존 read-only `/api/tgw` 라이브 어태치먼트 조회(호스트 계정 스코프 한정·최대 20개 — 미조회 시 UI에 표시)를 사용하며, 서버 측 추가는 read-only `ingresses` in-cluster kind 1종뿐.
- FinOps 기본 권장 엔진 추가(ADR-020, ADR-012 확장, `finops_baseline_enabled`): 일별 Fargate 배치가 룰 카탈로그(공개 요율표 기반 미사용 EBS 볼륨; Compute Optimizer 기반 EC2/RDS rightsizing)를 `inventory_resources`/Compute Optimizer에 평가 — 이 저장소엔 CUR/Athena 비용 파이프라인이 없어 금액은 공개 요율표 또는 Compute Optimizer 자체 추정치로만 산출되며 절대 발명되지 않음. Cost Explorer/Cost Optimization Hub/Budgets 기반 룰은 이번 버전에서는 호출되지 않고 카탈로그에 향후 확장으로만 등록됨. 결정론적 엔진이 판정·금액을 소유하며(별도 우선순위 필드는 아직 없고 금액순 정렬만 있음), LLM은 한국어 설명만 덧붙이며 확정 금액과 다른 달러 금액을 말하면 폐기됨. 오탐 가드(보호 태그, Compute Optimizer 관측 기간 부족, 인벤토리 데이터 staleness)는 항목을 숨기지 않고 `needs_review`로 강등. 룰 평가 실패가 더 이상 정상 실행처럼 보이지 않도록 `finops_runs.status`에 `partial` 상태를 추가해 API/카드에 노출하며, 실패한 룰의 기존 finding은 그대로 보존됨. finding은 계정/리전으로 스코프됨(`inventory_resources`가 여러 계정/리전을 아우르므로 resource_id만으로는 식별이 불충분). read-only — 신규 AWS-변경 경로 없음. `ec2_rightsizing`/`rds_rightsizing`은 Compute Optimizer를 워커 호스트 리전(리전별 엔드포인트)에서만 호출 — 각 finding의 evidence에 `coverage:"host-region-only"` 마커를 명시해 단일 리전 결과를 계정 전체로 표기하지 않음. `/cost`에 새 섹션 추가(`GET /api/finops/findings`); ADR-012/terraform 드리프트 수정(`cost-optimization-hub:*`가 문서화됐지만 실제로 부여된 적이 없어 FinOps MCP의 Cost Optimization Hub 툴이 ADR-012 이후 상시 `AccessDenied`였음). **알려진 문서/DB 불일치(여기서 고칠 수 없음):** 관련 마이그레이션 3건의 `-- since: 0.8.0` 헤더는 오래된 값이다 — `[0.8.0]`이 2026-08-19에 컷될 때 FinOps는 아직 존재하지 않았다 — 하지만 그 마이그레이션들은 이미 main에 병합돼 체크섬이 불변이라, 이미 적용한 어떤 환경에서든 `make migrate`를 깨뜨리지 않고는 헤더를 고칠 수 없다. 이 기능 항목은 `[0.10.1]` 릴리스에 정리한다 — `schema_migrations.app_version`의 해당 3행은 계속 `0.8.0`으로 남는다.
- SG Rules 페이지 추가(`/network/security-groups/rules`, `sg_rule_activity_enabled`, 기본 false) — 기존 Usage 분석(`[0.8.0]` 아래)과는 **별개의, 추가적인** 파이프라인이며 이를 대체하지 않는다. 룰 인벤토리(룰 id/fingerprint/버전 히스토리)는 설정된 보안 그룹에서 도출하고, 룰별 일일 트래픽 근거(`observed_compatible`/`overlapping`/`no_observed_evidence`/`unassessable`/`not_configured`)는 Fargate 워커(`sg_rule_scan.py`)가 ENI-SG 멤버십 스냅샷을 Athena로 조회한 VPC Flow Logs와 매칭해 계산 — 격리된 브로커 Lambda(`sg_rule_athena_broker.py`, ADR-019 Role B)를 통해서만 이루어지며, 이 브로커만이 대상 계정의 `AWSopsSgRuleAthenaRole`에 `sts:AssumeRole`할 수 있다; 브로커는 opaque한 `flow_source_id`로부터 계정/테이블 설정을 서버 측에서 직접 해석(caller가 넘긴 쿼리/계정을 절대 신뢰하지 않음)하고 모든 식별자를 엄격한 allowlist로 재검증하며, workgroup이 자체 `BytesScannedCutoffPerQuery`를 강제하도록 요구한다. 한 플로우가 여러 룰에 매칭될 수 있음; 파티션-projection 인지 워터마킹과 일별 SKIPDATA/절단 커버리지 플래그는 이 앱의 다른 곳과 동일한 정직한 강등 원칙을 따름 — 불완전하거나 귀속 불가능한 날은 확신에 찬 거짓 0이 아니라 `unassessable`로 표시. **계정/리전 간(cross-account/cross-region) VPC 피어링·RAM 공유 참조의 SG-참조 해석은 이번 릴리스에서 실제로 동작하지 않는, 명시적으로 남겨둔 갭이다**: 현재 피어링/RAM 토폴로지 데이터 소스가 없으므로, 현재 계정/리전의 ENI 멤버십 스냅샷 어디에도 없는 참조 SG는 확신에 찬 빈 매칭이 아니라 `unassessable`로 처리된다 — 해당 데이터 소스는 향후 별도 변경에서만 채워질 수 있다. 매칭은 **일(day) 단위이며 개별 플로우 단위가 아니다**: `sg_rule_inventory_versions`의 `valid_from`/`valid_to`는 (룰이 실제로 바뀐 시각이 아니라) 그 fingerprint를 처음/마지막으로 관찰한 스캔 실행 시각이므로, 버전 경계로부터 이전 성공한 스캔까지의 실제 간격 이내에 있는 날은 어느 한쪽 형태로 확신 귀속하지 않고 마찬가지로 `unassessable`로 표시한다(아래 "Fixed" 참조).
- Network Path Check 페이지 추가(`/network-paths`, 최상위 nav 항목, `network_path_check_enabled`, 기본 false): 출발지/목적지 체크(ENI, SG, 서브넷 라우트, NACL, TGW, 피어링/VPN/DX 경계, Network Firewall, ALB 리스너/타겟그룹 헬스, K8s NetworkPolicy/Calico/Cilium/Istio-stub 계층, DNS/L7)를 정의하고 Fargate 워커(`network_path.py`, resolve → discover → verify → conclude)로 실행 — 개별 레이어 평가에서는 데이터가 없거나 모호할 때 확신에 찬 거짓 `allowed`/`blocked`를 절대 만들어내지 않고 그 레이어를 `unknown`/`conditional`로 반환한다. **이는 레이어 단위 보장이며, 아직 전체 경로(full-path) 단위의 보장은 아니다**: 모든 레이어가 여전히 주로 source 쪽만 검사하므로, ENI가 확인되지 않는 피어링/TGW/VPN/DX 경유 목적지나 ALB/NLB 대상(대상 자체의 SG는 `target-group` 이후 별도로 검사하지 않음)의 경우 경로 전체 결론이 전체 양방향 정책 표면보다 적은 근거로도 `allowed`로 보고될 수 있다 — `network_path.py`의 "Known structural gap" 문서 참조. **`fetch_live_topology`는 이제 실제 구현이다** — 캐시된 Aurora 토폴로지(`topology_nodes`/`topology_edges`, `class='infra'`)로부터 best-effort 후보 경로를 탐색한다(이 항목이 원래 기술했던 `NotImplementedError` 스텁이 아님), 다만 run 시점의 실시간 AWS/Kubernetes 재조회는 여전히 의도적으로 미구현이라 `web/app/api/network-paths/[id]/runs/route.ts`의 새 run 생성 경로(`POST`)는 여전히 `networkPathLiveTopologyCapabilityGate()`(`web/lib/network-path-gate.ts`)로 게이트되어 503(`status: "unimplemented"`)을 반환한다; 기존 체크 정의와 과거 run 히스토리는 계속 조회 가능하다. `LIVE_TOPOLOGY_IMPLEMENTED`는 그 별도의 실시간 재조회 경로가 실제로 추가될 때까지 `false`로 유지된다. Calico·Route 53·K8s Ingress→Service→EndpointSlice는 이제 (이미 가져온 데이터를 대상으로) 실제 평가기를 갖췄고, Cilium/Istio는 여전히 (추측하지 않고) 정상적으로 `unknown`으로 스텁 처리되어 있다. `resolve_identities()`는 여전히 저장된 체크 정의 자체의 필드에서 Pod/Node/ENI identity를 읽지만, `cluster`를 선언한 `pod`/`node` 소스는 그 identity를 정의의 필드를 이미 검증된 것으로 신뢰하는 대신 라이브 read-only K8s/EC2 조회(`resolve_live_identity`)로 추가 확인한다. 룰 인벤토리 행에도 자신의 `vpc_id`가 노출된다.
- 인벤토리 sync: 쿼터 안전 수집 — Steampipe 플러그인 rate limiter(env 조절), 내구성 freshness 원장(last_success_at·partial 상태·unknown_attribute_count 공개), 내용 보존형 partial 런, 인벤토리 MCP 도구의 타입별 freshness 노출. 선택적 호스트 가드는 STS·레지스트리 범위를 검증하고 일시적 식별자 조회 실패를 제한된 횟수로 재시도하며, 범위 거부 시 비정상 종료하고 동시에 진행된 재시작도 수집을 되살리지 못하게 합니다. NULL로 기록된 미확인 속성 범위는 healthy가 아닌 degraded로 공개하며, 수집 시각이 같아도 전체 키로 정렬하여 페이지 간 행 중복·누락을 방지합니다. CloudFront ID 정확 조회는 identity-only 한 행을 명시하여 반환하며, 미발견은 AWS에서의 부재 증거가 아닙니다. 빈 Steampipe 조회는 고정 버전의 계정별 식별 테이블에서 요청 계정과 일치하는 한 행을 확인하며, 확인 실패 시 마지막 정상 인벤토리를 보존하고 partial 상태를 유지합니다. 검증된 dev 프로필은 비밀 값이 아닌 선택적 `CI_STEAMPIPE_AWS_FILL_RATE_DEV` 변수로 전체 Plan의 refill rate만 덮어쓸 수 있으며, 미설정 시 tfvars 또는 기본값을 사용하고 Apply는 검토된 계획을 재사용합니다. (ADR-021) sync 결과·원장·계정 스냅샷의 개수는 실제 저장된 계정·리전·리소스 식별자를 기준으로 하며 마지막 행의 값을 보존합니다. hydrate 폴백의 미확인 속성 개수도 같은 저장 식별자 기준을 사용한다.
- 위 세 기능을 지원하는 신규 DB 마이그레이션 6건: `sg_rule_activity`(flow source/룰/룰 버전/일별 활동/스캔 run 테이블), `network_path_check`(check/run/step 결과 테이블), `network_path_runs_error`(`network_path_runs`에 nullable `error` 컬럼 추가 — 실패한 run이 그 이유를 남길 곳이 없었음), `sg_rule_inventory_vpc_id`(룰 인벤토리에 `vpc_id` 컬럼 추가 — 룰이 속한 VPC를 노출), `inventory_sync_freshness`(`inventory_sync_runs`에 run_token·last_success_at·last_success_row_count 추가, status CHECK에 'partial' 확장, `sql_reader.inventory_sync_runs` 뷰 재생성 — error/run_token 계속 제외), `inventory_sync_unknown_attrs`(테이블과 리더 뷰에 unknown_attribute_count 추가).

### Changed

- 웹 프레임워크 보안 업데이트: Next.js 15.5.25와 React 19의 비동기 요청 파라미터·쿠키 API를 적용하고 인증·소유권 검사·리다이렉트·standalone 배포를 유지합니다. Vitest/Vite와 취약한 전이 의존성을 패치 버전으로 올립니다.

- 구성 토폴로지 근거: EKS/ECS 후보는 독립적인 범위 확인과 활성 Pod 또는 RUNNING 태스크 근거를 요구합니다. Succeeded/Failed Pod와 STOPPED/DELETED 태스크는 재사용 IP를 점유하지 않으며 미확인 상태·참조 충돌은 확정하지 않습니다. 같은 리전·VPC의 여러 클러스터에서 같은 IP가 나오면 이름이 같아도 보류합니다. 읽을 수 없는 확인된 범위의 IP를 차단하며 EKS 범위 미확인이나 열거 제한 시 전체 소유권을 보류합니다. 저장된 계정·리전·전역 리소스 범위와 세대·취소 검증, 같은 범위의 이전 그래프 유지 안내를 보존하며 완전한 빈 결과는 교체합니다. 모든 인벤토리·이름 보강 조회는 로드마다 두 실행 경로를 공유하고 중요 타입은 각 경로에서 순차 페이지 조회(20 × 500행)를 수행하며 브라우저의 30초 제한을 유지합니다. 페이지마다 한 SQL 문으로 읽은 행·원장의 스냅샷 표시와 동일한 전역 수집 버전을 요구하고, 소유권 판단에 브라우저·DB 시계 비교를 쓰지 않습니다. 집계 수집 상태·조회 실패·계정별 미확인을 구분합니다. EKS는 정확한 호스트 범위에서만 조회하며 멤버·전체 범위의 미조회 사유를 표시합니다. 미연결 클러스터는 조회 실패 대신 cluster_not_connected로 구분하되 해당 범위의 소유권은 계속 보류하고 리전 메타데이터를 검증합니다. 인벤토리는 해당 전체 범위를 사용하며 실제 행 상한은 설정값에서 계산하고 불완전한 첫 페이지를 전체 상한으로 표시하지 않습니다. 수집 시각 범위와 Refresh의 최신성 표시는 원본·허용된 최근 성공 시각을 사용자 시간대로 사용하므로 오래된 데이터를 다시 조회해도 새 데이터가 되지 않습니다. 캐시 대상 이름, 대상 그룹 전용 targetCapturedAt 및 SQL 투영 한계를 유지하며 AWS 변경이나 투영·권한 변경은 없습니다.
- 런타임 IAM 축소는 dev 프로필과 무관하게 main을 포함한 기존 활성 스택의 다음 Terraform apply에 적용됩니다. 웹 SSM 세 파라미터·런타임 조회/토큰 동작·자체 클러스터 태스크 제어·Claude 모델만 허용하며 알려진 리전(이후 opt-in 포함)을 읽기 조건에 포함합니다. 호스트 전용 계정 등록은 외부 계정을 HTTP 409로 거부하고 dev 호스트 모드는 검증된 프로필을 요구합니다.

- 보안 그룹 사용 분석 페이지를 `/inventory/security_group`에서 별도의 최상위 페이지 `/network/security-groups/usage`로 이전 — 내장된 `SgAnalysisSection` 컴포넌트 자체의 동작/IAM은 변경 없으나, 새 페이지 자체는 관계 그래프·고정 24시간 hits 요청·Rules 페이지 링크를 추가로 포함한다. 범용 inventory-type 페이지에서 분리되어 신규 SG Rules 페이지와 같은 `security-groups` 라우트 그룹에 위치한다.

### Fixed

- 인벤토리 범위 전환: 리소스 화면·카테고리 요약·대시보드 개수는 저장된 계정·리전 선택을 복원한 뒤 조회한다. 범위를 바꾸면 이전 화면 상태를 초기화하고 늦은 응답이나 새로고침 완료가 현재 선택의 결과를 덮어쓰지 못하게 한다. 카테고리 요약도 리소스 화면과 같은 범위로 조회하며, 로딩·조회 실패와 정상적인 빈 결과를 구분한다.

- 커스텀 에이전트 정책 적용: 스킬 수정·삭제 뒤에도 제한 이력을 유지하고 게이트웨이 도구 식별자와 예약 이름을 검증한다. 초기·최종 정책 조회 실패는 커스텀 후보를 차단하되 기본 라우팅·제품 도움말은 유지하며 대체 경로를 표시·저장한다. 관리자 폼은 이전 정책 값을 보존하고 조회 복구 전까지 저장을 차단한다. 웹·런타임 업데이트 전에 추가 정책 이력 마이그레이션을 적용하고 기존 이름·허용 목록을 점검해야 한다. 도구 복구는 명시적 권한을 다시 연결해야 하며, 지침 전용 에이전트의 연동 권한은 게이트웨이 권한을 추가하지 않고 빈 교집합은 전체 거부를 유지한다.
- Tempo 쿼리 생성: 수집한 속성 범위와 HTTP 상태·서비스 이름 관련 네 가지 속성의 관측된 값 타입을 보존하고, 이전 캐시의 태그도 유효한 비한정 TraceQL 속성 문법으로 전달하며, AI 초안을 반환하기 전에 Grafana TraceQL 파서로 검사(오류 시 한 번 수정)한다. 개수·시간 제한은 유지하면서 스키마 조회의 stale-value 조기 종료를 사용하지 않고, 가상 내장 필드를 분리하며 범위가 있는 v2 태그 값 조회와 레거시 대체 경로를 지원한다. 생성된 사용자 속성·리터럴 타입·명시적 HTTP 상태 필터를 검증하고, 속성별 타입 표본의 제한을 표시하고, 잘림 정보만 있는 이전 캐시의 타입은 보수적으로 처리하며, 속성명 수집 제한과 타입 표본 제한을 구분한다. 정상적인 빈 관측은 1분의 짧은 캐시 TTL을 적용하고 Grafana·Tempo API를 통한 과거 조회 또는 내장 필터를 이용한 최근 조회를 안내하며, 불완전한 빈 결과는 재수집하고 트레이스 부재 대신 수집 실패를 알린다. Tempo 카탈로그는 수집 성공 여부만 의존하므로 해시에서 스키마 내용을 제외하되 카탈로그 버전·생성 플래그 변경은 계속 반영하고, 관리자 스키마 GET/POST 요약은 사용자 속성 개수와 수집·타입 제한을 표시한다. 확장 메타데이터 적용에는 Tempo 커넥터 Lambda 배포와 스키마 새로고침이 필요하고 게이트웨이 도구 설명 갱신에는 AgentCore 프로비저닝이 필요하며 [Tempo 쿼리 생성 런북](docs/runbooks/tempo-query-generation.md)에 절차를 설명한다.
- 트레이스 서비스 맵: 서비스 식별자는 데이터소스·계정·리전·환경·네임스페이스·클러스터별로 분리하고 비동기 span link와 식별 가능한 브로커/큐 관계를 보존한다. 동일한 큐 ARN은 같은 데이터소스·환경 안에서 호출자의 계정·리전을 넘어 연결하지만, writer·API·SQL/AI 읽기는 보존된 행도 destination ARN의 한정자에서만 계정·리전 claim을 재계산한다. 비-ARN·잘못된 ARN·누락 한정자는 null이며 호출자·레거시 폴백은 없다. 화면은 claim 값과 미검증 텔레메트리 고지를 함께 표시하며 AWS 큐 소유권이나 인벤토리 연결을 증명하지 않는다. DB 호스트 매칭에는 기존 계정 부재·`self` 분기에 신뢰된 설정 `HOST_ACCOUNT_ID`와 명시적 계정이 일치하는 새 분기를 추가한다. Tempo의 선행 0이 생략된/64비트 hex ID를 전체 OTLP 바이트와 연결하고, 0 부모 ID는 부재로 처리하되 0 trace/span ID는 거부한다. 실패·부분 수집·정상 빈 결과·오래된 데이터를 API·화면·AI 읽기 뷰에 표시하고, 수집 실패 시 이전 그래프를 보존하며 호출량을 신뢰도 확률로 표현하지 않는다. 수집 패널은 원본 상세를 접고 높이를 제한하며 원본 조회 구간과 노드·엣지 누락 및 인벤토리 미가용 정보를 표시한다. 메타데이터 부재는 수집 실패가 아닌 미확인으로 처리한다. 그래프 게시 시점은 설정된 수집 주기로, 인벤토리 원본 시점은 공유 인벤토리 임계값과 원본 작업 성공 근거로 각각 판단한다. projection 마이그레이션(`make migrate`)과 기존 Terraform 운영 절차를 통한 `inventory_read_mcp` 재배포가 필요하며 [적용·식별 계약](docs/runbooks/source-sync-observability.md)을 참고한다. 그래프 조회는 풀당 두 요청까지만 허용하고 연결 획득도 제한 시간에 포함하며 정규화·직렬화 전에 연결을 반환하고 행 한도·조회 실패를 수집 결과와 구분한다. 저장된 원본 시각·상태를 표시하고 레거시 단일 계정 행 시각은 표시용으로만 유지한다. 명시된 수집 투영·조회 인덱스 마이그레이션과 웹 환경설정을 별도로 적용해야 하며 [그래프 조회 계약](docs/runbooks/graph-read-contract.md)을 따른다. 제한된 flow/infra 게시기는 원본·계정 범위를 증명할 때까지 이전 데이터를 보존하며 원본 통합이 스케줄을 활성화하지 않는다. 빈 그래프 게시에는 명시적인 원본 수집 완료 근거가 필요하며 완료 표시가 없는 레거시 빈 응답은 미확인으로 남기고 이전 그래프를 보존한다. 연결된 producer는 응답 형태·한도·경고를 검증하여 완료 표시를 계산하며 Tempo 검색 ID에 대응하는 span을 받지 못하면 불완전한 결과로 유지한다. 큰 Tempo 응답은 기존 바이트 한도 안에서 구조화된 span을 보존하고 기본 작업 건수가 생략된 정상 응답을 미완료로 간주하지 않고 미검증 응답 형태를 구분한다. span이 없는 한도 초과 응답은 다른 유용한 응답이 있어도 이전 그래프를 보존한다. Prometheus/Mimir의 scalar/string 즉시 조회는 한 개의 제한된 표본을 보존하고 잘못된 matrix/vector 메트릭 레이블이나 표본은 제한된 null 표시로 대체하며 표본 문자열은 128자로 제한하고 native histogram 출력은 명시적으로 지원하지 않는다. 메트릭 producer의 400자 초과 오류는 고정 진단으로 바꾼다. Explore는 유효한 메트릭·로그 항목을 유지하면서 정규화 중 생략한 잘못된 응답 항목 수를 표시한다. Explore는 미확인 빈 응답을 일반 빈 결과로 표시하지 않고 수집 상태를 고지한다. producer 배포 후 `make agentcore`로 변경된 카탈로그 설명을 반영해야 한다. 한도·경고가 있어도 유효한 데이터가 있는 조회는 부분 스냅샷을 갱신하고, 미확인 빈 응답이나 누락·실패한 자식 데이터가 있으면 저장된 그래프를 보존한다. Tempo 검색 기본 한도는 20으로 고정하며 한도 도달은 부분 결과로 유지한다. 이 계약을 적용하려면 검토된 배포 절차로 연결된 producer Lambda와 진단 worker를 갱신해야 한다. Tempo 스팬 투영은 바이트 한도를 사용하기 전에 식별자와 시각을 검증하고, 발견한 잘못된 스팬은 미확인으로 유지한다. 그래프 클라이언트는 형식이 확인된 busy 조회를 최대 다섯 요청·10초 안에서 재시도하고 제한 시간 안에서 초 단위·날짜 형식의 재시도 지시, 제한된 지터 및 2초의 조회 여유 시간을 적용하며, 소진 시 관측한 busy를 보존한다. 그 밖의 클라이언트 제한 시간은 서버 SQL 시간 초과와 동일한 timeout 응답을 사용한다. 취소·인증 오류를 보존하며 동일한 현재·저장 원본 목록은 저장 근거 표시와 중복되지 않는 요약 개수와 함께 한 번만 보여 준다. 인벤토리 배치는 RDS/Neptune/ElastiCache의 보안 그룹 ID와 Lambda의 서브넷 ID를 보존하고, 가용 영역 이름은 서브넷 ID로 해석하지 않는다.
  공유 그래프 트랜잭션 헬퍼는 제한된 백그라운드 인벤토리 읽기 중에도 인증용 연결을 남긴다. 백그라운드 연결 획득은 2초 뒤 만료되며 연결 후 감시는 쓰기 COMMIT 결과를 보존한다. 그래프·인벤토리 조회와 새 그래프 쓰기는 이전 JSON 인코딩 복사본을 포함해 확인된 원본 헤더·OIDC 비밀 필드를 제외한다. 내부 스냅샷 헬퍼는 조회한 모든 유형을 시도 근거에 유지하고 원장 버전·각 계정 범위의 참여 근거를 대조하고 계정 선택 한도를 표시하며 flow 상세·라벨·타겟 상태 필드를 보존한다. 또한, 8,192행과 기존 바이트·시간 한도 안에서 잘린 원본 유형을 표시한다. 이 변경은 게시기를 활성화하거나 타이머 기본값을 바꾸지 않는다.
  수동·기본 비활성 주기 그래프 재구축은 flow 실패 후에도 infra를 실행할 수 있지만, 완전한 self 근거 또는 인프라 상관관계를 제외한 텔레메트리 부분 결과만 허용하고, 호스트 실패·보존·건너뜀은 trace 수집을 보류하며 멤버 누락은 전체 결과에 유지한다. 레지스트리 실패는 합성 오류 소스로 유지하면서 명시적으로 진단하며, CLI는 확인된 레지스트리 오류·실행 예외·정리 실패 시 1로 종료하고 풀 종료를 기다린다. 검증된 결과는 이전 결과 유지·건너뜀·저하 등 불완전한 게시를 종료 코드 2로, 깨끗한 게시를 0으로 구분한다. 노드가 0개라는 사실만으로 빈 결과를 확정하지 않는다.
- AI 진단 근거: partial/unknown 조회는 오류 대신 불완전성과 검증된 관측 건수를 보존하며 잘못된 placeholder를 관측으로 집계하지 않는다. 누락·실패·부분 관측을 정상 또는 개선으로 판정하지 않는다. 유효한 0·관측된 위반 테스트는 정규화된 평가기 계약을 검증한다. 현재 진단 수집기는 X-Ray `to_ref`만 제공하고 `to`와 `inventory.unencrypted` 집계는 제공하지 않으므로, 필요한 근거를 연결하기 전까지 운영 edge·암호화 불변식은 `unknown`으로 남는다. 보고서에 평가 범위와 미평가 판정을 저장하고 Intended vs Actual의 건수·사유를 결정론적으로 렌더링하며, 화면·내보내기에도 같은 범위를 표시한다. 평가 기록이 없는 과거 보고서는 평가 정보 없음으로 구분한다. 누락된 incident 신뢰도는 보수적으로 처리하며 PDF 렌더러의 외부 리소스 요청을 차단한다.
- FinOps 도구: Compute Optimizer 응답의 자원별 권장·절감액 필드를 실제 SDK 계약에 맞추고 미확인 절감액과 실제 0을 구분한다. 조회 누락·오류·통화 불일치가 있으면 완전한 합계를 만들지 않는다.
- ENI 구성 증거(`network-mcp`): 보안 그룹별 200행 제한과 잘림 표시 안에서 피어와 IPv6/ICMP 세부 정보를 보존하고, 확인된 서브넷 또는 VPC 기본 연결에서만 라우트 테이블을 선택하며, `local`을 임의로 만들지 않고 실제 조회된 라우트 타겟을 유지한다. 불완전한 증거를 `partial`/`unknown`으로 노출하고 SG 조회 실패·잘림·누락을 해당 그룹 ID에 귀속하며, 그룹별 완전성을 표시해 미평가 빈 배열과 규칙이 없다고 확인된 그룹을 구분하면서 성공한 조회의 증거를 보존한다. 최초 ENI SDK 조회 실패는 민감한 오류 세부 정보를 제거한 비성공 증거로 반환하며, 라이브 도구 카탈로그와 네트워크 프롬프트는 불완전한 증거만으로 부재나 연결 성공·실패를 단정하지 않도록 명시한다. 적용하려면 Terraform 운영자 절차로 `network-mcp` Lambda를 재배포하고, 네트워크 프롬프트를 위해 AgentCore Runtime을 재배포하며, v2 프로비저너로 Gateway 도구 설명을 갱신해야 한다.
- Explore 자연어→PromQL 생성이 데이터소스의 전체 캐시 메트릭 목록에 ADVISORY 앵커링됨: 없는 이름(예: 대상에 없는 recording rule ':node_memory_MemAvailable_bytes:sum')은 직전 답을 보여주고 근사 스키마 이름을 제안하는 1회 교정 재시도를 거치며, 그래도 남으면 해당 토큰을 명시한 **경고와 함께 초안을 반환**(캐시가 절단/오래된 경우 오탐 가능성을 문구에 명시) — 하드 오류가 아님: 토크나이저와 캐시 둘 다 틀릴 수 있고 런타임 권위는 커넥터; 프롬프트는 스키마에 없는 ':' 형식 recording-rule 이름을 금지하고 라벨 불일치 벡터 연산을 피하도록 보강. 한국어 요청도 올바른 메트릭을 프롬프트 상위로 배치(큐레이션된 한국어→메트릭 용어 사전 — '메모리 사용률'이 node_memory_*/container_memory_*를 앞으로; 종전엔 한국어 요청이 순위 용어 0개라 알파벳 앞부분이 프롬프트를 채웠음), Prometheus/Mimir 스키마 캐시가 알파벳 앞 500개에서 3000개 메트릭으로 확대(kube-prometheus 스택은 구 캡 너머의 node_*/kube_* 계열 전체가 빠졌음 — 구 캡 스냅샷으로 보이는 캐시는 백그라운드에서 재수집(쿨다운 제한), 크기 초과 스키마는 모든 캐시 기록 경로에서 저장 안 됨 대신 축소 저장), 미지 이름 전부의 raw 코어가 캐시에 있는 recording-rule 오기는 캐시가 절단돼도 교정(결과에 검토 메모 유지). ADR-018 §D(라이브·초안 전용 경로)로 기록, BASELINE 동시 갱신.

- EKS 비용 요청 기반 추정: 폴백의 RAM 비용이 사실상 모든 파드에서 $0.00이던 버그 수정(MiB 단위 메모리 요청을 바이트로 간주해 1e9로 나눔) — 메모리가 GiB 기준으로 반영되어 추정 파드 비용이 그만큼 상승.
- 라이브 메트릭 표시: ElastiCache `CacheHitRate`는 0–1 비율로 도착하므로 실제 백분율로 표시(0.92 → 0.9%가 아닌 92%), AWS/ES가 메가바이트로 보고하는 OpenSearch `FreeStorageSpace`를 바이트로 간주해 1e6으로 나누던 표시 오류(최신값 그리드에서 약 100만 배 과소표시) 수정; OpenSearch 쿼리가 소유 계정의 `ClientId`를 전송해 멤버 계정 도메인이 조용한 '데이터 불가' 대신 데이터를 반환.
- SG Rules & Usage(`sg_rule_activity_enabled`): Athena/Glue flow-log 매칭 경로가 이제 확신에 찬 오답을 내거나 모든 스캔을 영구 거부하는 대신 안전하게 강등된다. 계정/리전 스코핑은 Glue 파티션 키와 테이블 컬럼의 합집합에서 해석되며(`account-id` 같은 하이픈 별칭도 인식), Athena SQL 파티션 predicate는 진짜 date/timestamp 타입 카탈로그 컬럼에 대해 올바른 타입 리터럴(`DATE '...'`/`TIMESTAMP '...'`)을 사용하고(순수 문자열 리터럴을 쓰면 타입 오류로 매 스캔이 실패함), Glue `GetPartitions` 존재 확인은 — 미묘하게 다른 Expression 문법을 쓰므로 — 항상 식별자를 double-quote하고 순수 문자열 리터럴만 사용한다(타입 리터럴을 쓰면 Glue가 호출 자체를 거부할 위험이 있음); 양쪽 모두 2일 {D, D+1} 윈도우로 확장한다(`timestamp` 타입 키에는 half-open 범위)(Hive의 전달-시각 파티셔닝이 어떤 날의 플로우를 다음날 파티션 파일에 넣을 수 있음). `partition_projection` 전략은 두 시점에서 검증된다 — 저장 시점에는 단일 날짜 키가 `type=date`+`format=yyyy-MM-dd`를, Hive `year/month/day` 레이아웃이 세 키 모두 `type=integer`(month/day만 `digits=2` — Athena의 무-패딩 기본값이 이 모듈의 zero-padding된 쿼리 리터럴과 맞지 않기 때문)를 요구하고, 선언된 `range`가 존재해야 하며 이미 만료가 확인된 닫힌 리터럴 날짜 범위가 아니어야 한다; 스캔 시점에는 스캔 대상 날짜를 `NOW±N<unit>` 전체 문법으로 검사하고 경계를 확실히 해석할 수 없으면 거부한다 — 두 시점이 함께 "`status: valid`로 검증되지만 실제 스캔마다 오류나거나 거짓 0을 내는" 결함 부류를 끝까지 닫는다. 이 검사들이 도입되기 전에 검증된 소스는 다음 run에서 자동으로 self-heal(브로커 자체 응답 형식으로 재검증·저장)하며, 재검증 자체가 실패하면 stale 데이터로 스캔하는 대신 run을 거부한다(`awaiting_validation`). `observation_lag`(일자 경계 불확실성 윈도우)는 고정된 명목 주기가 아니라 마지막 성공한 스캔까지의 실제 간격에서 도출된다.
- Network Path Check(`network_path_check_enabled`): "데이터가 없거나 모호할 때 확신에 찬 판정을 만들어내지 않는다"는 레이어별 원칙이 이제 실제 평가기 전반에서 지켜진다. Calico 정책 평가는 실제 Calico v3 `Rule` 스키마를 따른다 — `action`은 필수 필드이며(누락되거나 인식되지 않는 action은 Allow로 가정하는 대신 확신 판정을 무효화함), 포트/프로토콜은 올바른 `source`/`destination` EntityRule에서 읽고(숫자형 IANA 프로토콜 값 포함), 이 어댑터가 모델링하지 않는 룰/정책 레벨 필드(negation, ICMP/HTTP 매처 등)는 계속 늘어나는 deny-list 대신 allowlist로 걸러내며, `order`는 — 이 어댑터가 여전히 정책 간 우선순위를 모델링하지 않으므로 — 보수적으로만 모델링돼 매칭되는 Allow와 Deny/Pass 룰이 공존하면 여전히 `unknown`으로 강등된다. SG/NACL/K8s NetworkPolicy 피어 매칭도 손상된 `peer_ip`를 누락된 것과 동일하게 처리하고, 해석되지 않은 `peer_sg_ids`(unknown)와 확정된 빈 `peer_sg_ids=[]`(확신 있는 비매치)를 구분하며, 해석 불가능한 named port나 identity/namespace 확인이 없는 `podSelector`/`ipBlock` 피어에 대해 더 이상 확신 있는 차단으로 판정하지 않는다. Route 53 해석은 CNAME/ALIAS 체인을 올바르게 따라가며(entry name뿐 아니라 매 hop에서 multi-record/weighted-set 모호성을 재검사), 타겟 없는 포인터와 순환을 탐지하고, 진짜 RFC 4592 closest encloser로부터 와일드카드를 합성하며, NS-without-SOA zone delegation을 어떤 조상에서든(조회 이름 자신 포함, payload에 SOA가 전혀 없는 경우까지) 확신에 찬 NXDOMAIN `blocked` 대신 `unknown`으로 인식한다. Ingress→Service→EndpointSlice 해석은 Kubernetes의 실제 host 우선순위(exact > 한-레이블 wildcard)와 path 우선순위(`Exact` > 가장 긴 `Prefix`)를 따르고 참조된 포트를 Service의 선언된 포트와 대조해 검증하며, host가 매칭되는 `ImplementationSpecific`-with-path 룰의 컨트롤러 정의 우선순위를 확신 있게 판단할 수 없을 때는 낮은 우선순위 매치로 넘어가는 대신 `unknown`으로 강등한다. `eval_vpn_or_dx`는 `aws_side_state`와 `route_present` 모두를 3-상태로 다룬다(`None` = 아직 조회 안 됨 → `unknown`, 확인된 down/부재 값과는 구분되어 → `blocked`). 라이브 identity 해석(`resolve_live_identity`)은 체크 정의가 지정한 모든 필드(계정 id, namespace/pod/node/cluster 이름, 리전)를 실제 라이브 AWS/K8s 호출에 쓰기 전에 안전한 문자셋과 레지스트리 기반 external-id 조회로 검증하며; EKS access-entry 등록 스크립트는 AWS 관리형 admin-view 정책 대신 최소 권한 Kubernetes RBAC 그룹을 부여하고 기존 그룹 멤버십을 대체하지 않고 병합하며; 대상 계정 CFN 템플릿(`infra/cfn/awsops-target-account-role.yaml`, ADR-011)은 이제 추가적인 선택 파라미터 `WorkerTaskRoleArn`을 받아 호스트 web task role뿐 아니라 두 워커 자신의 task role에서의 member-account 조회도 신뢰할 수 있게 하며, 적용에는 그 스택의 운영자 재배포가 필요하다(`docs/runbooks/onboard-target-account.md`).
- Direct Connect: AWS 부분 실패를 확신 있는 오답 대신 정직하게 강등 — `/api/dx`에 `degradedRegions` / `metricsDegradedRegions` / `gatewaysDegraded` / 게이트웨이 행 단위 `associationsAvailable` / `totals.gatewaysAssociationsUnknown` 추가. UI는 경고 배너, 영향받는 KPI 타일의 `+`/`≥` 하한 표기, association 조회 실패 시 빨간 "미할당" 대신 "판정 불가" 배지를 표시하고, CloudWatch 쿼리 단위 `StatusCode` 실패(PartialData/InternalError)도 메트릭 강등으로 집계. 성공 응답에서도 근거가 불완전하면 정상·이중화 판정을 보류하며, 관측된 디바이스 메타데이터 누락은 정보 가용성 검사에서 실패로 표시하되 네트워크 장애로 단정하지 않는다. 커넥션 상태 평가는 ConnectionState를 지원하는 `available`·`down`인 dedicated·hosted만 대상으로 하며 deleting·unknown·누락을 포함한 기타 상태는 제외·미평가로 고지한다. 전체 인벤토리의 정상으로 단정하지 않고 상태 근거 누락을 고지한다. API 다운 집계·범위를 명시한 KPI·배포된 커넥션 체크리스트가 같은 분류를 사용하며, 제외된 수명 주기 상태만으로 장애를 만들지 않는다. 제외 커넥션의 명시적 메트릭 0은 중요 기간 관측으로 유지하되 현재 배포 장애와 구분해 표시한다. 그래프 커넥션·로케이션 링크·LAG의 up 집계도 같은 긍정 근거를 사용하며 미확인·미평가 멤버를 별도로 표시한다. 로케이션 요약은 배포된 owned·hosted의 확인된 위치만 세고 기타 상태는 모두 제외하며 두 위치의 검증된 이중화와 미확인 위치를 함께 표시하며, owned 전용 SLA 수치는 별도로 유지한다. 미확인 위치로 SLA 티어를 높이지 않는다.
- PR 리뷰 파이프라인: Codex와 Claude가 각각 정확성·보안·데이터 통합·문서 전체를 검토하고 기존 chair가 종합한다. 공통 한도로 원본·마스킹 diff 6,000줄/128 KiB, 마스킹 보고서별 60,000바이트, 보고서 묶음 120,000바이트, 실제 chair 입력 256 KiB를 검사한다. 증거 누락과 보고서 초과는 불필요한 모델 호출 전에 차단한다. 실패 댓글은 고정된 진단과 미판정 심각도 키워드 존재 여부만 공개하며 모델 원문이나 코드 안전성 주장은 내보내지 않는다. 공통 프롬프트는 한 번만 전달하고 완료 선언의 항목 공백·순서 차이는 허용하되 네 항목이 중복 없이 모두 있고 보안을 포함한 항목별 실질적인 검토 내용이 있어야 한다. 정책 위반은 실행 오류 재현 없이도 차단한다. 모델·권한·이미지 디코더 한도·필수 검사는 유지하며 누적 대규모 승격에는 전체 분할 검토 또는 인증된 검토 재사용 구현이 여전히 필요하다.

## [0.9.0] - 2026-08-22

### Added

- Direct Connect 페이지에 구성도 + 복원력 평가 추가(aws-samples/sample-network-resilience-agent 참조, 앱의 React Flow 관례에 맞춤): 온프레미스 → DX 로케이션 → 커넥션/LAG → VIF → DX Gateway → TGW/VGW 계층 그래프(dagre 레이아웃, 상태 색상 — 다운 커넥션·BGP 다운 VIF는 빨강, 성능 저하 LAG·미연결 게이트웨이 링크는 주황/점선, 미연결 VIF는 점선), 노드 클릭 시 기존 사이드 상세 패널, AWS Direct Connect SLA 티어(최대 복원력 99.99% = 2개 로케이션 × 각 2개 이상 커넥션 · 높은 복원력 99.9% = 2개 이상 로케이션 · 단일 연결 95%)와 critical/warn 체크리스트(커넥션/VIF 상태·로케이션 이중화·로케이션당 이중 커넥션·미연결 DXGW·미연결 VIF)를 판정하는 복원력 카드 — 페이지가 이미 가진 데이터만 사용, 신규 AWS 호출 없음; 4개 언어 i18n.

## [0.8.0] - 2026-08-19

### Added

- 아이폰/아이패드 홈 화면 앱 설치(PWA) 지원: 웹 앱 manifest(standalone, 루트 스코프) + Apple 메타 태그(apple-touch-icon, apple-mobile-web-app-capable) + 생성 아이콘 4종(180 풀블리드 apple-touch, 192/512 라운드, 512 maskable). iOS는 manifest·아이콘을 인증 쿠키 없이 fetch하므로 Lambda@Edge 공개 allowlist에 등록(3자 lockstep 테스트로 manifest ↔ public/ 파일 ↔ edge allowlist 고정). 노치 기기 안전영역 처리(viewport-fit=cover + 모바일 셸 상/하/좌/우 env() 패딩, 커진 탭바만큼 스크롤 보정), 브라우저 theme-color meta가 런타임 테마(cobalt/teal/dark)를 추적(다크 화면 코발트 틴트 해소). Service Worker는 의도적으로 미도입 — 인증 쿠키 뒤 라이브 운영 데이터는 오프라인 캐시 이득이 없고 iOS 설치에 SW가 필요하지 않음.
- Network Firewall 룰 히트 테이블을 가독성·상호작용 중심으로 재구성: 수제 테이블을 공용 MetricTable로 교체(모든 문자열/숫자 컬럼 헤더 클릭 정렬, 텍스트 검색, 액션 원소 단위 facet, 문제만 토글), 행 클릭 시 표준 사이드 상세 패널에서 룰 상세(SID·룰 그룹·3-state 히트 근거·n/a 사유) 표시, 히트 카운트 그래프 2종 추가 — 액션 분포 도넛은 잘림 없는 액션별 전량 집계 사용(카드 배지와 수치 일치), 룰별 히트 Top 10 바는 top-100 SID 집계 잘림 시 명시 고지 — 도넛과 "룰 히트 없음" 빈 상태 모두 바 차트·조인 테이블과 동일하게 `alertCoverageComplete`를 존중해, 시간적으로 불완전한 구간을 확정치로 표시하지 않음. MetricTable에는 여기서 재사용하는 opt-in prop 3종 추가: 다중값 facet(원소 단위 매칭 — 'blocked' 필터가 'drop, blocked' 행도 포함), 렌더 단계 행 상한(검색·정렬은 전체 행에서 동작, idle 룰 보존), per-row 클래스 훅(idle 룰 디밍 복원).
- Network Firewall 페이지에 stateful 룰 히트 카운트 추가(2026-08 AWS 신기능 — 신규 API가 아니라 기존 Alert 로그 집계 방식임을 API 레퍼런스·최신 botocore·CloudWatch로 검증): Alert 로그 카드가 CloudWatch Logs 대상에서 SID 단위(signature/action은 SID로 미리 합산, 리전별 오버페치 + 100-SID join 컷오프 — 두 절단 모두 정직하게 표면화하고 정확한 값처럼 보이지 않게 표기)로 히트를 집계하고, 설정 stateful 룰 그룹에서 서버 측 파싱한 SID(sid/msg/action/noalert만 — 룰 본문은 여전히 미탑재)와 조인해 기간 내 매칭 0인 설정 룰(정책 사각지대/셰도우 룰)을 표면화 — 단, ALERT 로그가 선택 기간 전체를 커버한다는 추론(로그 그룹 생성 시각/보존기간 기반 — 증명은 아님)이 성립하고, 룰 그룹 자체의 lastModified가 range 시작보다 이전인 경우에만 — 별도로, 조회 범위 내 어느 정책이든 또는 어느 STATELESS 아닌 룰 그룹이든 lastModified가 range 시작 이후거나 `null`(모름, 안 바뀜이 아님)이면 계정 전체 귀속을 불신 처리하고(그 정책/그룹이 *지금* 참조·존재하는 것만이 아니라 — 제거·삭제·in-place 수정된 룰 그룹은 현재 토폴로지로는 열거할 수 없어서다), 로깅 구성 조회가 거부돼 접두사 발견(discovered)으로 찾은 ALERT 로그 대상이 하나라도 있어도 동일하게 처리한다(그 리전의 방화벽·룰 그룹 토폴로지를 확인할 수 없는데 그 히트는 다른 리전과 똑같이 sid로 전역 병합되기 때문). 두 range 시작 비교 모두 브라우저 시계가 아니라 토폴로지·로그 Insights 두 fetch 각각의 서버 생성 시각 중 더 이른 쪽을 기준으로 한다(두 fetch가 독립적으로 캐시되기 때문). `ruleHits` 쿼리 자체가 실패했거나, 어느 리전이든 로그 그룹이 청크 분할됐거나(`alertTopNPartial`), discovery가 unknown이면 조인 표는 생략되고 기존의 raw top-signatures fallback만 표시된다(그 fallback에는 pass/noalert 행이 나타나지 않음) — 위의 join-cutoff·리전별 상한 절단은 이와 다른, 더 약한 경우로 조인 표를 생략하지 않고 그대로 유지하며 해당 행만 `?`/`≥N`으로 표기한다. 그 외 경우, pass 룰과 noalert 룰은 둘 다 Alert 로그를 남기지 않으므로 n/a로 정직 표기, 미파악 SID(관리형 룰 그룹)는 별도 표시, 도메인 리스트 룰 그룹(AWS 내부 생성 SID로 파싱 불가)은 정책이 참조하는 경우 조용히 무시되지 않고 계정 전체 귀속을 오염시킨다. 알려진 미해결 잔여 위험(문서화만 됨): 방화벽이 range 도중 다른 정책으로 전환됐거나 방화벽 자체가 range 도중 삭제됐다면 위 검사를 모두 통과한다(정책/룰그룹과 달리 방화벽에는 API상 lastModified나 "정책 부착 시점" 같은 타임스탬프가 원천적으로 없음) — CloudTrail 감사 로그를 조인하면 닫을 수 있으나 아직 구현되지 않았다.
- `/inventory/security_group` 페이지에 보안 그룹 사용 분석 추가(`/api/sg`): 사용 유무 감지(ENI `Groups` 부착 + 다른 SG가 소스로 상호참조 → 미사용 정리 후보 표면화, 삭제 불가한 default SG는 제외), 룰 소스/목적지 식별(sg 참조는 이름으로, CIDR은 인벤토리 VPC 이름 매칭, `0.0.0.0/0`·`::/0` → 인터넷 전체, `pl-` → 관리형 프리픽스 리스트 이름), 행 클릭 시 SG별 트래픽 **히트 매칭** — VPC Flow Logs(CloudWatch Logs 대상, 기본 포맷 parse; ACCEPT 행만 인바운드 룰에 귀속, REJECT 행은 트래픽 상대로만 표시) 우선, Flow Logs 없으면 NFM 폴백(전 카테고리 top-contributor, 1h 상한)은 트래픽 상대 식별 전용 — NFM은 양방향 바이트 집계라 룰 귀속을 하지 않음(거짓 idle 신호 방지); ENI 없음·조회 실패·Insights 200행/ENI 50개 캡·ICMP type/code·스캔 범위 밖 참조 SG 등 근거가 불완전한 경우엔 hits를 확정 0이 아니라 확인 불가로 강등 — idle 룰 카운트는 실제 매칭 근거가 있는 룰만 반영; 위 인벤토리 표와 동일 리전으로 스코핑(계정은 호스트 고정); KPI 타일 + 부착 리소스 종류 도넛; read-only `ec2:DescribeSecurityGroups`/`DescribeManagedPrefixLists`/`DescribeFlowLogs` IAM(적용됨, terraform lockstep); 4개 언어 i18n.
- Network Firewall 페이지(`/network-firewall`, Network 그룹) 추가: 방화벽/정책/룰 그룹 인벤토리(리전 fan-out) + 선택 기간의 `AWS/NetworkFirewall` 트래픽 집계(수신/통과/드롭/거부 패킷·드롭율 — `(AZ, Engine, FirewallName)` 3차원 메트릭만 합산, `EndpointName` 포함 변형은 동시 발행되어 이중 집계됨; 수신 패킷/바이트는 추가로 Engine=Stateless만 합산 — Stateful 포워딩 트래픽은 동일 패킷의 재발행이라 드롭율 분모가 이중 집계됨), 분석 렌즈 5종 — 보호 설정 off(삭제/서브넷 변경/정책 변경), ALERT 로깅 갭(위협 가시성 없음; 로깅 구성 조회가 거부되면 “확인 불가”로 표시 — “미설정”과 구분, 태스크 롤만 거부되는 SCP류 환경 실측), stateless 기본 액션 `aws:pass`(스테이트풀 엔진 우회), 룰 그룹 용량(생성 후 변경 불가, 80% 이상 플래그)·미연결 룰 그룹(정리 후보), AZ별 엔드포인트/구성 동기화 상태; KPI 타일·타입/용량 차트·방화벽 점검 카드·섹션형 상세 패널이 있는 테이블 3종; 룰 본문(`RulesSource`)은 의도적으로 응답에서 제외; read-only IAM 권한(`network-firewall:List*`/`Describe*` 7개 명시적 액션 — 와일드카드 아님, 적용됨, terraform lockstep); 4개 언어 i18n. owner 모니터링 가이드에 따라 로그·감사 계층까지 포함: TLS 검사 메트릭, Alert 로그 Insights 카드(어떤 규칙(sid)이 무엇을 차단했는지 — Top 소스/목적지, CloudWatch Logs 대상만·로깅 조회 거부 시 접두사 발견 폴백; stateful 룰 히트 카운트는 위에서 별도 서술), Flow 로그 Insights 카드(Top talker·프로토콜 분포), CloudTrail 변경 감사 카드(누가 정책/룰을 바꿨는지, write 우선), 4개 언어 접이식 진단 가이드(지표/로그/보완 소스 + 목적별 우선순위).

## [0.7.0] - 2026-08-05

### Added

- Direct Connect 페이지(`/direct-connect`, Network 그룹) 추가: 커넥션/VIF/DX Gateway 인벤토리(리전 fan-out, 게이트웨이는 글로벌 1회 조회) + `AWS/DX` CloudWatch 분석 — 선택 기간 내 다운 감지(`ConnectionState`/`VirtualInterfaceBgpStatus` 최소값), VIF별 모니터링 수치(평균/피크 Bps, 평균 Pps, 퍼센트로 발행되는 `VirtualInterfaceUtilization*` 메트릭 기반 피크 사용률 — 없으면 피크 bps ÷ 대역폭 폴백(LAG 대역폭 포함), `BgpPrefixesAccepted`/`Advertised` 최신값 — 1G 미만 호스티드 커넥션은 VIF 레벨 Bps만 발행), 2026-07 신규 `ListVirtualInterfaceRoutes` API 기반 BGP 라우트 가시성(수신/광고 라우트의 AS 경로·커뮤니티·설치 시각, VIF당 200건 캡, 미지원 시 정직 강등), 단일 로케이션 단일 장애점을 표시하는 로케이션 이중화 렌즈(Resiliency Toolkit은 2개 이상 로케이션 권장); KPI 타일·VIF 타입/트래픽 차트·섹션형 상세 패널이 있는 테이블 4종; BGP 시크릿(`authKey`, `customerRouterConfig`)은 서버에서 제거되어 절대 응답에 실리지 않음; read-only `directconnect:Describe*`+`ListVirtualInterfaceRoutes` IAM 권한(적용됨, terraform lockstep); 4개 언어 i18n.

## [0.6.0] - 2026-08-03

### Added

- VPC 엔드포인트 페이지(`/vpc-endpoints`, Network 그룹) 추가: 전 리전 엔드포인트 인벤토리 + 분석 렌즈 3종 — `AWS/PrivateLinkEndpoints` BytesProcessed 기반 미사용 Interface 엔드포인트(유휴 엔드포인트도 ENI/AZ당 시간 과금, $0.0126/h 추정치 표기), 보안 시그널(full-access 정책, private DNS off), VPC별 S3/DynamoDB Gateway 커버리지 갭; KPI 타일·타입/서비스 차트·섹션형 상세 포함 facet 테이블; read-only `ec2:DescribeVpcEndpoints` IAM 권한; 4개 언어 i18n.
- aws-data 챗 라우트 추가(v1 패리티): 목록/카운트/구성 질문을 BFF 로컬 핸들러로 라우팅 — codegen 모델로 SQL 생성, 라이브 Steampipe 리스너에서 실행(단일 문장 SELECT 전용 가드, 200행 상한), 오류 시 1회 자기수정, SQL 프리뷰 status frame 스트리밍 후 행 기반 분석 스트리밍; 전 단계 fail-open — Steampipe 불가 시 일반 라우팅으로 degrade, SQL 2회 실패 시 no-live-data 고지와 함께 Bedrock 폴백.
- auto-collect 분석 챗 라우트 추가(v1 패리티): 레지스트리 기반 콜렉터 6종 — idle-scan, eks-optimize, db-optimize, msk-optimize, trace-analyze, incident — 라이브 컨텍스트 수집(Steampipe SQL, CloudWatch, CloudTrail; 누락 소스는 실패 대신 unavailable 표기) + 단계별 status frame과 함께 근거 기반 분석 스트리밍; 전체 수집 실패 시 고지와 함께 Bedrock 폴백.
- container·iac 챗 섹션 활성화: EKS/ECS/Istio 및 CFN/CDK/Terraform 질문이 비활성 안내 대신 해당 게이트웨이로 라우팅(9개 게이트웨이 전부 READY MCP 타겟 보유).
- EKS 플릿 노드 드릴다운 추가: `/eks/nodes` 행에서 개요와 동일한 리치 드릴다운(CPU/Memory 3분할, 노드 내 파드, ENI) 오픈 — 공유 `NodeDrilldownPanel`로 추출(개요도 동일 컴포넌트 재사용).

- `opencost_config` — read-only OpenCost 설치 설정(클러스터별 helm 버전/values)
- `prevention_insights` — ADR-032 Phase 4 교차-인시던트 사전예방 티어
- `eks_registrations` — EKS 런타임 등록(인앱 조회 온보딩; EventBridge 자동등록)
- `worker_jobs.requested_by` — 모든 enqueue에 서버 측에서 유도한 요청자 identity 기록. `GET /api/jobs`(`/[id]`)를
  호출자 본인 작업으로 범위 제한하는 데 사용(2026-07-22 pentest 리포트 후속 조치)
- `worker_jobs` 요청자별 idempotency — 기존 단일 글로벌 `UNIQUE(idempotency_key)`는 그대로 유지한 채,
  그 **옆에** 부분 유니크 인덱스 2개(요청자별 + 내부 enqueue용 NULL-요청자 버킷)를 **추가**(이 PR에서는
  기존 컬럼 제약을 삭제하지 않음). 이번 PR은 2단계 롤아웃 중 Phase 1이며, 옛 글로벌 제약 삭제는 이번
  배포가 안정적으로 확인된 뒤 별도 후속 PR로 의도적으로 미룸(round-5 리뷰: 두 단계를 한 PR에 같이
  실으면 `make deploy`의 migrate-then-roll-out 순서와 경합해 enqueue 장애가 확정적으로 발생)

### 보안

- 소유권 검증이 jobs 뿐 아니라 **진단·컴플라이언스 read 경로**에도 적용된다: `GET /api/diagnosis`(목록),
  `GET /api/diagnosis/[id]`, `GET /api/diagnosis/[id]/download`, `GET /api/compliance/runs`(목록),
  `GET /api/compliance/runs/[id]` 전부 owner-or-admin 게이트를 통과해야 한다. 이전에는 인증된 사용자
  누구나 **다른 사용자의 진단 리포트를 열람·다운로드**하고 다른 사용자의 CIS 컴플라이언스 실행 결과를
  읽을 수 있었다 (EN 섹션에만 있던 항목 — KO/EN 대칭 규약 위반이라 보충)
- `POST /api/jobs`에 인증 요구 + `GET /api/jobs`(`/[id]`)에 소유권 검증 추가. 범용 `report`/`compliance`
  잡 타입은 허용 목록에서 완전히 제거 — 해당 타입은 클라이언트가 넘긴 `report_id`/`run_id`/`requested_by`를
  소유권 검증 없이 신뢰하므로, 범용 라우트로 도달 가능한 상태는 cross-user IDOR 쓰기였음. 이제
  `requestedBy`를 서버에서 계산하는 `/api/diagnosis`, `/api/compliance/run`을 통해서만 enqueue 가능
- idempotency-key 충돌 조회(`lib/jobs.ts`)를 요청자 기준으로 범위 제한 — 예측 가능한 idempotency key(예:
  피해자 이메일에서 파생된 진단 리포트 키)를 알면 다른 사용자의 `job_id`/status를 조회하고 공격자의
  payload를 그 작업에 붙일 수 있었음
- `enqueueJob`이 위의 옛 글로벌 `UNIQUE(idempotency_key)` 제약이 던지는 `23505` unique_violation을
  이제 catch — 이 제약은 `ON CONFLICT`의 arbiter가 아니라서 Postgres가 별도로 계속 강제하며, catch 시
  동일한 요청자 범위 조회로 fallback한다: 동일 요청자의 재시도는 여전히 깨끗하게 dedupe되고, 진짜
  다른 요청자 간의 key 충돌은 opaque `500` 대신 깨끗한 `409`(`IdempotencyKeyCollisionError`)로 실패.
  이는 cross-user idempotency-key 충돌을 **완화**하는 중간 조치이며, 완전한 해결은 위 Phase 1/Phase 2
  노트에 언급된 옛 글로벌 제약 삭제 후속 PR이 나가야 함(PR #195 round-6 리뷰)
- `POST /api/jobs`가 클라이언트가 준 `idempotency_key`를 ledger에 쓰기 전에 `u:<요청자>:<key>`로
  네임스페이싱. Phase 1 동안에는 옛 글로벌 `UNIQUE(idempotency_key)`가 여전히 강제되므로, 그렇지
  않으면 인증된 공격자가 피해자의 결정적 진단 키(`report:<email>:<tier>:<model>:<scope>:<hour>` —
  이메일만 알면 추측 가능)를 이 라우트로 선점할 수 있었고, 그 결과 피해자 본인의
  `POST /api/diagnosis`가 `23505` → 요청자 범위 복구 조회 무소득 → `409` + `markReportFailed`로
  해당 hour 버킷 내내 진단 불가 상태가 됨. 네임스페이싱으로 선점이 구조적으로 불가능해지고(자기 키와만
  충돌 가능) Phase 2 제약 삭제와 무관하게 **이 PR 안에서** DoS가 닫힘. 서버에서 생성되는 키(진단,
  컴플라이언스)는 이미 요청자 신원에서 파생되므로 변경 없음(PR #195 round-7 리뷰)
- `GET /api/compliance/runs/[id]`가 목록 라우트·`GET /api/jobs/[id]`와 동일한 dual-key(`identity()` +
  raw `sub`) 소유권 검증을 쓰도록 변경 — 기존에는 `requested_by !==` 직접 비교라서, 레거시 sub-키 run이
  목록에는 보였지만 상세 라우트에서는 403이 나는 불일치가 있었음(PR #195 round-6 리뷰)
- `/api/eks/[cluster]/register`가 요청 본문이 크기 상한을 넘을 때 조용히 기본값으로 등록하지 않고 413을 반환
- 이전에는 무제한 JSON을 읽던 여러 라우트에 요청 본문 크기 상한(`readJsonBounded`) 적용
### Fixed

- aws-data 라우트 안정화(fix 4건): Steampipe statement timeout 35초 상향(콜드 멀티 리전 광역 스캔이 기존 15초 초과) + 챗 라우트 `maxDuration` 180초 상향(콜드 스캔 + 자기수정 1회 + 장문 분석 스트림이 60초 초과); codegen 응답의 모든 text 블록 읽기(선행 thinking 블록으로 SQL 파서가 빈 문자열 반환) + codegen `max_tokens` 1024·분석 `maxTokens` 8192 상향(전량 목록 답변 절단 해결); fallback 마커로 시작하는 assistant 턴을 codegen 히스토리에서 제외(오염된 히스토리); SQL 생성·시도별 실패 사유 로깅으로 fail-open이 원인을 숨기지 않도록 수정.
- aws-data 답변의 "데이터 없음" 오판 및 스트리밍 체감 수정: 분석 컨텍스트를 2k자 JSON 슬라이스에서 24k자 예산의 압축 TSV(표시/전체 건수 명시)로 전환, SSE 델타를 적응형 typewriter 버퍼로 방출.
- eks-optimize 콜렉터 수집 전면 실패 복구: Steampipe read 정책에 EKS 액션이 없어 `aws_eks_cluster`가 AccessDenied → 수집 0건 — read-only `eks:Describe*`/`eks:List*` 부여 + 전면 실패 시 leg별 수집 요약 로깅.
- Transit Gateway 조회 전 리전을 인벤토리에서 해석하도록 수정: 기본 리전 클라이언트가 타 리전 TGW에 대해 조용히 빈 결과 반환 — 상세·메트릭 경로가 리전별 클라이언트로 fan-out(리전별 degrade로 부분 결과 유지).

## [0.5.0] - 2026-08-02

**v2 라인**의 첫 릴리스입니다 (v1 1.x 라인과 독립적으로 0.5부터 시작).

### Added

- **플랫폼 — Terraform MSA·비공개 엣지·인증**
  - Terraform MSA로 스택 재구축(ADR-001): 단일 `terraform/foundation/` 루트, partial S3 backend, 모든 대형 기능에 기능 플래그 게이트(기본 false → `plan` = No changes) — CDK 폐기.
  - 완전 비공개 엣지 경로 제공: CloudFront(TLS) → VPC Origin `https-only:443` → 내부 ALB HTTPS:443(리전 ACM) → Fargate `awsops-v2-web`(arm64, 루트 경로 — basePath 없음); 공개 ALB 없음.
  - 엣지 인증(ADR-002): Cognito User Pool + Lambda@Edge RS256 JWKS 검증(iss/aud/token_use) + PKCE public client; 자체 `/login` 폼(BFF `InitiateAuth`가 12h `awsops_token` 발급); Hosted UI PKCE 플로우는 다크 폴백으로 보존.
  - web을 Next.js 14 thin-BFF로 운영 — API 라우트 80개, 무거운 작업은 인라인 실행 없이 큐잉.
  - 비동기 워커 백본 추가(ADR-009): `POST /api/jobs` → `worker_jobs` ledger + SQS → ESM(킬스위치) → 멱등 dispatcher Lambda → Step Functions `$.runtime` Choice → Lambda(짧음) 또는 `ecs:runTask.sync` Fargate(긺/OOM) → status_updater + 5분 reaper.
  - Makefile 배포 플로우 제공: `make configure`(대화형 TUI) / `deploy` / `agentcore` / `workers` / `migrate` / `upgrade`.
- **데이터 — Aurora·마이그레이션**
  - 모든 앱 상태를 Aurora Serverless v2(PG 17.9, 0.5–4 ACU, KMS CMK, RDS-관리 master secret)에 node-pg로 영속화 — v1 `data/*.json` 대체.
  - v2 DB 마이그레이션 프레임워크(`make migrate`): 충돌 없는 ULID 파일, advisory-lock, fail-loud, 버전 스탬프(`app_version` ledger); `make migrate-status`; `scripts/v2/upgrade.sh`(`make upgrade`): RDS 스냅샷 → migrate → 멱등 검증 → deploy(`CONFIRM=go` 아니면 PREVIEW). 이 라인의 마이그레이션: `opencost_config`, `prevention_insights`, `eks_registrations`.
  - flag-gated warm Steampipe Fargate(FDW) + sync Lambda → Aurora 인벤토리 파이프라인(`steampipe_enabled`); `backfill-*.mjs`로 v1 이력 백필.
- **인벤토리 — 리소스 41종**
  - Compute (6): EC2, Lambda, ECS Clusters, ECS Services, ECS Tasks, ECR.
  - Storage & DB (11): S3, EBS Volumes, EBS Snapshots, RDS, DynamoDB, ElastiCache, ElastiCache Replication Groups, OpenSearch, OpenSearch Serverless, MSK, Neptune.
  - Network (17): VPC, Subnet, Route Table, NAT Gateway, Internet Gateway, Transit Gateway, Security Group, Route53 Records, CloudFront, CloudFront VPC Origins, ALB, NLB, Target Group, ALB Listener Rules, API Gateway (HTTP), API GW Integrations, API GW Routes.
  - Security (6): IAM Roles, IAM Users, IAM Policies, WAF Web ACLs, CloudTrail Trails, S3 Public Access.
  - Monitoring (1): CloudWatch Alarms.
  - 전 타입 공통: 라이브 카운트 facet 필터, 상태 SegmentedControl, 타입 맞춤 하이라이트 KPI 카드, 분포 도넛 + Top-N 바, 섹션형 DetailPanel; Lambda EOL 런타임 배지; CloudTrail 이벤트 조회, 요약 + 일별 추세 API(최대 90일), 타입별 refresh(Steampipe → Aurora sync 트리거).
- **EKS 스위트**
  - 클러스터 필터 + 노드 드릴다운 개요; 노드/파드/디플로이먼트/서비스 플릿 페이지(서버측 라이브 집계, 클러스터별 실패는 `reachable:false`로 degrade).
  - K9s 스타일 읽기 전용 in-cluster 탐색기 + 오브젝트 단위 describe(secrets 제외).
  - OpenCost 컨테이너 비용: 클러스터별 저장 설정, 1-day allocation(KPI + 파드별 비용), 설치 번들 다운로드(values.yaml + install.sh, out-of-band 실행), 설치 상태 배지.
  - 클러스터 등록/해제 + Access Entry 상태·온보딩 가이드(Terraform이 Access Entry + AmazonEKSAdminViewPolicy 부여, read-only); 컨트롤플레인 + Container Insights 메트릭; 인스턴스 타입별 ENI IPv4 한도.
- **진단 계층 — 12개 서비스**
  - EC2, RDS, ElastiCache, OpenSearch, MSK(브로커 노드), DynamoDB, S3, EBS, Lambda, ALB, NLB, EKS(계층별: 컨트롤 플레인/노드/워크로드/애드온)의 기간 선택 CloudWatch 메트릭 테이블 제공.
  - 서비스별 접이식 진단 가이드를 UI 4개 언어 전부로 제공; Target Group 헬스 테이블 + TGW 상세 섹션 추가.
- **네트워크 도구**
  - Network Flow Monitor: 라이브 NFM top-contributors 조회(파드 수준 엔드포인트, 1시간 API 한도), End-to-End 홉 경로 시각화, 온보딩 인지형 메뉴 게이트.
  - DNS 쿼리 로그: Route53 Resolver + CoreDNS를 Logs Insights 집계로 분석(RCODE/타입/Top 도메인/NXDOMAIN/소스/방화벽; 지연 공백을 정직 표기하는 리졸버 비교).
  - IP 주소: ENI 기반 IP→리소스 조회(소유자 15+종 분류), 미사용 EIP/미부착 ENI 탐지, EKS 파드 IP 조인.
  - 토폴로지: read-only 그래프 API(flow/infra 클래스, `?from=` 서브그래프) + infra/resource/services 뷰; AWS 콘솔 스타일 VPC 리소스 맵.
- **AI**
  - AI 어시스턴트: 9개 챗 섹션(network/container/data/security/cost/monitoring/iac/ops/observability)에 대한 하이브리드 라우팅(정규식 fast-path + Haiku 분류기, ADR-003) + 교차도메인 자동 합성; SSE 스트리밍(스트리밍 중 마크다운 렌더); 대화 이력(검색, 개별/전체 삭제); 슬래시 메뉴·프리셋 칩·후속 질문 제안·세션 통계 바·플로팅 🤖 런처; Bedrock Sonnet 5 / Opus 4.8 / Haiku 4.5.
  - AgentCore(ADR-004): 9 섹션 게이트웨이(8 AWS 도메인 + external-obs) + 공유 Strands Runtime + Memory + Code Interpreter, boto3 멱등 프로비저닝 + SSM 설정 source of truth; 컨트롤플레인 상태 페이지.
  - AI 종합 진단(ADR-008): 15섹션 병렬 Bedrock 렌더(동시성 제한, 섹션별 타임아웃 격리, `partial` degrade), md/docx/pdf 산출물 S3 프록시 다운로드, Intent Engine(`architecture_intent`), 리포트 관리 UI.
  - AI 인사이트: Overview 대시보드용 캐시 인사이트 카드 + admin 게이트 재생성 enqueue(플래그 off 시 fail-closed, 중복 job dedup).
  - K8sGPT 클러스터별 read-only in-cluster 진단(GET 전용 Result 조회, admin + 클러스터 allowlist, `k8sgpt_enabled` 게이트).
  - Agent Space 커스터마이제이션: 라우팅 키워드·게이트웨이/모델/언어 선택이 가능한 스킬/에이전트 카탈로그 CRUD(admin).
- **비용**
  - 비용 개요: 1m/3m/6m/12m 기간 필터, 서비스별 상세, Cost Explorer 가용성 probe(1h 캐시, `?force=1`).
  - 컨테이너 비용: OpenCost 기반 EKS 파드별 비용(NFM 파드별 전송 비용 포함); 인벤토리의 ECS 태스크 Fargate 일간/월간 비용 추정 + ECS 클러스터 MTD 비용.
  - Bedrock 비용: `ai_usage_daily` 집계 기반 앱 토큰 비용 + 모델별 사용량 메트릭("All accounts"는 클라이언트 fan-out) — Bedrock 페이지.
- **보안·컴플라이언스**
  - 보안 findings: Public S3, 개방 보안그룹 ingress, 미암호화 EBS, MFA 미설정 IAM 사용자 — `inventory_resources`에서 BFF read-only 파생 + 재동기화 엔드포인트.
  - ECR 이미지 스캔 기반 컨테이너 이미지 CVE findings(v1 Trivy CVE 탭의 v2 네이티브 후속).
  - CIS 컴플라이언스: Powerpipe 벤치마크를 비동기 Fargate `compliance` job으로 실행 — `compliance_runs`/`compliance_results` 이력 + 정적 벤치마크 allowlist.
- **통합**
  - 외부 데이터소스 8종: Prometheus, Mimir, Loki, Tempo, ClickHouse, Jaeger, Dynatrace, Datadog — 인스턴스 CRUD + 크리덴셜 저장(admin), SSRF 가드 연결 테스트, kind별 기본 인스턴스 지정, read-only 쿼리 실행, 자연어 쿼리 초안 생성(리뷰 전용 — 절대 자동 실행 안 함), 사전 정의 진단 시그널.
  - ADR-007 거버넌스 하의 통합 레지스트리: egress 커넥터 + ingress 웹훅 소스, kind slug 키의 단일 Secrets Manager secret, 스키마 introspect/캐시.
  - 멀티 어카운트(ADR-011): `GetCallerIdentity` anti-spoof 검증 포함 계정 CRUD, 계정별 리전 활성/비활성, STS AssumeRole read-only fan-out, 셸의 계정/스코프 셀렉터.
- **운영**
  - 비동기 작업 큐 UI: 작업 enqueue/목록 + 작업별 상태 조회.
  - 사용자별 자동 진단 스케줄 — 실행은 워커 `schedule_dispatcher` 담당.
  - SNS 기반 진단 완료 이메일 알림 + 구독자 관리(ADR-007 거버넌스 하 LIVE).
  - 인시던트 라이프사이클(flag 게이트, ADR-006 analysis-only): HMAC 서명 웹훅 수신(active/standby 시크릿 로테이션), 수동 트리거, 상세 뷰, 교차 인시던트 예방 인사이트.
  - 액션 프레임워크(킬스위치 게이트): integrations-write / mutating-actions 게이트 분기의 목록/상세/실행, 빈 액션 이름 fail-closed.
  - 운영 자가치유(ADR-015, 기본 off): Aurora 시크릿 회전 이벤트 → 자기 web 서비스 한정 `ecs:UpdateService force-new-deployment`.
- **UI/UX**
  - 4개 언어 UI(한국어/영어/중국어/일본어) + 언어 토글; 언어별 진단 가이드.
  - 3종 테마(Cobalt/Teal/Dark) + 테마 토글 + 테마 연동 차트 색상.
  - 사이드바 IA: 접이식 그룹 + 2단계 서브그룹 + attention split 포함 그룹별 개요 페이지; CommandPalette; 모바일 하단 탭 바 + 모바일 내비.
  - 재사용 UI 킷: 정렬형 DataTable, 섹션형 DetailPanel, StatCard / StatTile / Meter / StatePill / SegmentedControl, 크기 조절 패널.
  - 이중언어 CHANGELOG.md 기반 변경 이력 모달 + 사이드바 버전 표시.
- **관측성**
  - 모니터링 허브: EC2/RDS 플릿 탭 + 기간 선택 단일 리소스 시계열; CloudWatch 알람 인벤토리 페이지.
  - 챗/AgentCore 운영 텔레메트리: 게이트웨이별 호출량·성공률·평균 지연을 UI에 표시.

### Changed

- **BREAKING:** v1(CDK/EC2/Steampipe 모놀리식, `/awsops` basePath)은 ADR-016에 따라 폐기 —
  v2는 루트 경로에서 자체 인증·데이터 플레인으로 서비스.

### Security

- AWS 리소스 변경 + 자율 실행 동결(ADR-005); BFF는 시크릿을 프록시하지 않음; 인-클러스터 조회는
  GET 전용; 인증 토큰은 등록 API에서 쓰기 전용.

## [1.9.0] - 2026-05-27

### Added

- 이벤트 기반 사전 스케일링 — Phase 1+2 (ADR-010) ([#13](https://github.com/whchoi98/awsops/pull/13))
  - 신규 `/event-scaling` 관리자 페이지: 이벤트 등록 → 과거 CloudWatch 메트릭 수집(ASG/RDS/MSK/EBS/ALB) → Bedrock Sonnet 4.6 다단계 워밍업 플랜(`PLAN_JSON` 마커) → 자원 타입별 bash 스크립트 다운로드(KEDA/HPA, Aurora 리더, MSK 파티션 확장, ASG warm pool, EBS IOPS)
  - **검토-후-실행**: 스크립트는 운영자 검토용으로 다운로드만 제공 — 대시보드는 변경 작업을 직접 실행하지 않음
  - 신규 API 라우트 `/api/event-scaling` (GET/POST/PUT/DELETE, admin 전용)
  - 신규 SQL 쿼리 `event-scaling.ts` (CloudWatch GetMetricData 배치 + 자원 상태 쿼리)
  - 라이브러리 3개 추가: `event-scaling.ts` (데이터 모델 + JSON 영속화), `event-scaling-prompts.ts`, `event-scaling-scripts.ts`
- ADR-029 (Proposed): 변경 작업 프레임워크 — 향후 모든 쓰기 작업의 게이트 모델 (ADR-010 Phase 3 선행 조건)
- ADR-030 (Accepted): ECS Fargate + Aurora 앱 상태 + 이중 ECR
  - **Phase 1 기반** (본 릴리스): `AwsopsDataStack` CDK 스택 — Aurora Serverless v2 PostgreSQL 15.5(0.5–4 ACU, Writer + Reader, KMS 암호화, IAM 인증, Private Subnet) 프로비저닝, 7개 테이블 idempotent 스키마(`infra-cdk/data/schema.sql`), 앱 측 pg Pool(`src/lib/db.ts`) DSN/개별 환경변수 지원, 배포 스크립트 `scripts/13-deploy-aurora.sh` (deploy / schema / status / dsn 서브커맨드)
  - `cdk deploy AwsopsDataStack -c enableAurora=true` 컨텍스트 플래그 뒤로 가드 — 기본 off, 기존 단일 호스트 배포는 영향 없음
  - **Phase 1 이중 쓰기** (다음 릴리스): 7개 소스 파일이 기존 `data/*.json` 쓰기와 함께 Aurora 쓰기 추가, 7일 패리티 게이트 통과 전까지 읽기는 JSON 유지
- AI 코드 리뷰 워크플로 ([#12](https://github.com/whchoi98/awsops/pull/12)) — GitHub Actions에서 Claude를 호출해 PR 자동 리뷰
- 테스트 커버리지 분석 및 개선 계획 ([#11](https://github.com/whchoi98/awsops/pull/11)) — `docs/TEST-COVERAGE-PLAN.md`에 현재 갭과 우선순위 정리

### Fixed

- 좀비 연결 정리가 Steampipe FDW 행에서도 살아남도록 강화 — 풀이 아닌 전용 단명 `Client` 사용으로 풀 고갈 상태에서도 동작; Cost Explorer/IAM 요약 FDW 경로용 임계값을 90초로 단축
- 단일 어카운트 모드에서 CIS 벤치마크 `relation does not exist` 오류 — non-aggregator 환경에서 스키마 해석 수정
- 벤치마크 파라미터를 셸 호출 전 allowlist로 검증 (커맨드 인젝션 방지)
- 알림 진단에 `global.anthropic.claude-sonnet-4-6` 모델 ID 사용 (리전 ID로 4xx 반환되던 문제 해결)

### Infrastructure

- 신규 CDK 스택 `AwsopsDataStack` (`infra-cdk/lib/awsops-data-stack.ts`) — `enableAurora` 컨텍스트 플래그로 opt-in
- `infra-cdk/data/schema.sql`은 소스 관리 대상 (`.gitignore`에 negation 규칙 추가)
- CDK 스택 총 4개: `AwsopsStack`, `AwsopsCognitoStack`, `AwsopsAgentCoreStack`, `AwsopsDataStack`

### Documentation

- ADR-029(Proposed), ADR-030(Accepted) 신규 — ADR 29건 → 30건
- `docs/architecture.md` — Future: ECS Fargate + Aurora Migration 섹션, Aurora 데이터 계층 설명 추가

## [1.8.1] - 2026-04-23

### Added

- 알림 트리거 AI 자동 진단 파이프라인 (ADR-009): 외부 알림 소스에서 자동 근본 원인 분석 ([#10](https://github.com/whchoi98/awsops/pull/10))
  - 웹훅 엔드포인트(`/api/alert-webhook`): CloudWatch Alarm(SNS), Prometheus Alertmanager, Grafana, SQS, Generic 지원
  - 알림 상관 분석 엔진: 30초 버퍼링, 시간/서비스/리소스 매칭, 중복 제거, 심각도 에스컬레이션
  - 조사 오케스트레이터: 알림 컨텍스트 기반 컬렉터/데이터소스 자동 선택, 변경 감지(CloudTrail + K8s Rollout)
  - Bedrock Sonnet 근본 원인 분석 (타임라인, 대응 조치, 예방 방안)
  - `AlertContext`로 컬렉터 쿼리를 발화 알림의 서비스/리소스/네임스페이스(±10분)로 스코프 제한
  - Slack 알림 (Block Kit, 심각도별 채널 라우팅, 웹훅·Bot 모드 스레드 업데이트, 해결 상태 포함)
  - 지식 베이스: 월간 요약 영구 저장(`data/alert-diagnosis/summary-YYYY-MM.json`), 과거 인시던트 유사도 검색
  - SQS 백그라운드 폴러, 알림 설정 관리 페이지(`/alert-settings`)
  - HMAC-SHA256 웹훅 인증 + Rate Limiting
  - `GET /api/alert-webhook`으로 활성 인시던트 조회, 헤더 배지 + 홈 카드에서 30초 주기 폴링
- 문서 확장:
  - ADR 18건 신규(011-028): 데이터소스, SNS, 리포트, Bedrock 모델, 캐시 워머, Cognito, SSE, HMAC, adminEmails, CDK 분리, 멀티 라우트, i18n, Code Interpreter, CloudFront
  - 런북 5건 신규: 알림 파이프라인, 캐시 워머, Cognito 인증, 배포 플로우, 멀티 어카운트
  - 모듈 CLAUDE.md 11개 신규: docs/, runbooks/, decisions/, agent/, scripts/, tests/, infra-cdk/, ai-diagnosis/, alert-settings/, k8s/, collectors/
  - Web 가이드: `monitoring/ai-diagnosis.md`, `monitoring/alerts.md` 페이지 신규 (KO+EN), intro/FAQ 업데이트
- `LICENSE` 파일 (MIT)

### Fixed

- 리포트 다운로드 버튼이 S3 presigned URL 대신 프록시 URL 사용 (STS 세션 만료 해결)
- SNS SubscribeURL SSRF 방지, 알림 설정 admin 인증, PromQL/LogQL 인젝션 방지
- 상관 분석: 재시도 제한, 타이머 정리, dedup map 제한, Rate Limit 강화
- 컬렉터 동적 import를 `webpackInclude` 매직 코멘트로 코드 파일로 제한 (CLAUDE.md 포함 시 빌드 실패 방지)
- 알림 진단에 `global.anthropic.claude-sonnet-4-6` 모델 ID 사용
- 사이드바의 중복된 AI 진단 메뉴 항목 제거
- 미사용 `batchTopics` 변수 제거; env var 치환 수정
- `reportBucket` config 동적 읽기 복원; 30분 stale timeout
- `setup-alert-pipeline`에서 SNS→SQS 큐 + DLQ + SNS 구독 자동 생성
- SNS 이메일 알림 마크다운 → 평문 변환

### Security

- `.gitignore`에 `.env` + `.env.*` 추적; `.env.example`은 allowlist

## [1.8.0] - 2026-04-07

### Added

- 7종 외부 관측성 플랫폼 연동: Prometheus, Loki, Tempo, ClickHouse, Jaeger, Dynatrace, Datadog ([#10](https://github.com/whchoi98/awsops/pull/10))
- 데이터소스 관리 페이지(`/datasources`) — CRUD, 연결 테스트, 인증 설정
- 데이터소스 Explore 페이지(`/datasources/explore`) — 직접 쿼리 실행 + AI 쿼리 생성 (자연어 → PromQL/LogQL/TraceQL/SQL)
- 멀티 데이터소스 AI 상관 분석: `datasource` 라우트로 외부 메트릭과 AWS 리소스 교차 분석
- AI 라우팅 10개 → 11개로 확장 (외부 플랫폼 쿼리용 `datasource` 라우트 추가)
- EKS Access Entry 상태 표시 및 kubeconfig 등록 ([#11](https://github.com/whchoi98/awsops/pull/11))
- EKS Service Resources 탭 — 클릭 네비게이션, 노드 ENI 트래픽 메트릭
- AI 종합 진단 — 15섹션 Bedrock Opus 분석 ([#13](https://github.com/whchoi98/awsops/pull/13))
- 진단 리포트 DOCX, Markdown, 브라우저 Print-to-PDF 내보내기
- 자동 진단 스케줄러 (weekly/biweekly/monthly)
- 인쇄용 리포트 페이지(`/ai-diagnosis/report`) — A4 페이지 브레이크
- SSRF 방지: allowlist 기반 사설 네트워크 접근 제어 + 심층 방어 URL 검증
- 멀티 라우트 합성에 Converse Stream API 적용 (실시간 SSE 스트리밍)
- AgentCore 게이트웨이 응답에 타이핑 효과 시뮬레이션 추가
- 좀비 PostgreSQL 연결 자동 정리 (5분 이상 실행 쿼리 종료)
- 사이드바 앱 버전 표시 (package.json에서 자동 읽기)

### Fixed

- Steampipe 내부 FDW 연결(`client_addr IS NULL`)을 좀비 정리 대상에서 제외
- CloudWatch FDW의 느린 API 호출로 인한 pg 풀 고갈 방지를 위해 캐시 워머에서 모니터링 쿼리 제거
- 모든 모니터링 메트릭 쿼리에 시간 범위 필터 추가 (무제한 쿼리 실행 방지)
- AI 채팅 버블이 SSE 스트리밍 중 폭이 점프하는 현상 수정 ([#8](https://github.com/whchoi98/awsops/pull/8))
- EKS 페이지 SQL Injection 방지: nodeName sanitize + ENI ID 정규식 검증
- warningEvents 쿼리에 `involved_object_kind`, `involved_object_name`, `count` 컬럼 추가
- 벤치마크 라우트 `errorFile` 변수 미선언 수정
- Sidebar `ClipboardCheck` 아이콘 import 누락 수정

### Security

- SSRF 심층 방어: `datasource-client.ts`에 URL 검증 추가 (AI route 포함 모든 outbound fetch 보호)
- 데이터소스 쿼리 및 AI 쿼리 생성 액션에 관리자 전용 접근 적용
- IPv6 사설/링크로컬 주소 차단 추가 (`fc00::/7`, `fe80::/10`)
- Tempo/Jaeger trace ID URL 삽입에 정규식 캡처 그룹 사용
- 리포트 라우트에서 계정 ID 하드코딩된 S3 버킷 제거, `config.reportBucket`에서 읽기

## [1.7.0] - 2026-03-24

### Added

- Steampipe Aggregator 패턴 기반 멀티 어카운트 지원 (`aws` = 전체 통합, `aws_{id}` = 개별 계정)
- 계정 관리 페이지(`/accounts`) — 추가/삭제/테스트 기능 (관리자 전용, `adminEmails` 설정)
- `AccountSelector` 드롭다운 및 `AccountBadge` 컴포넌트 (계정별 네비게이션)
- `buildSearchPath(accountId)` 계정별 쿼리 스코핑 및 `runCostQueriesPerAccount()` 비용 데이터 병합
- 25개 전체 SQL 쿼리 파일에 `account_id` 컬럼 추가
- 교차 계정 IAM 역할 설정 스크립트 (`scripts/11-setup-multi-account.sh`)
- `InvokeModelWithResponseStreamCommand` 기반 실시간 Bedrock 스트리밍 (SSE 청크 이벤트)
- 대시보드 쿼리 백그라운드 캐시 프리워밍 (`cache-warmer.ts`, 4분 주기)
- 대시보드/모니터링/AgentCore 페이지에 캐시 워머 상태 바 표시
- 사이드바에 고객 로고 설정 (`customerLogo`, `customerName`, `customerLogoBg`)

### Changed

- 35개 전체 페이지에 `useAccountContext()` 통합 (멀티 어카운트 인식)
- DataTable에서 멀티 어카운트 데이터 감지 시 Account 컬럼 자동 추가
- 캐시 키 형식을 `sp:{accountId}:{sql}`로 변경 (계정별 캐시 분리)
- `config.json`의 `accounts[]` 배열로 코드 수정 없이 계정 관리
- 배포 스크립트 11단계로 확장 (Step 11: 멀티 어카운트 설정)

### Fixed

- `RESET search_path` 실패 시 커넥션 파괴로 풀 고갈 방지

### Security

- **CRITICAL**: AssumeRole 감사 로그 (JSON 구조화, CloudWatch 추적 가능)
- **CRITICAL**: 교차 계정 AssumeRole에 ExternalId 필수화 (Confused Deputy 방지)
- **HIGH**: 관리자 엔드포인트 Rate Limiting (5 req/min/user, HTTP 429)
- **HIGH**: Alias/Region 입력 검증 강화 (64자 제한, 정규식 패턴)
- **HIGH**: `execSync`를 `execFileSync`로 교체 (Shell Injection 방지) ([#6](https://github.com/whchoi98/awsops/pull/6))

## [1.6.0] - 2026-03-21

### Added

- 한국어/영어 전환 다국어(i18n) 지원 (React Context + localStorage)
- `translations/en.json`, `ko.json`에 500+ 번역 키
- AI 응답이 언어 설정에 따라 한국어/영어로 출력
- Bedrock 모니터링 페이지(`/bedrock`) — 모델별 사용량 대시보드 (CloudWatch + AWSops 토큰 추적)
- Account Total vs AWSops 사용량 비교 차트
- AI 채팅에 토큰 비용 표시 (입력/출력 토큰, USD 비용)
- ECS 컨테이너 비용 페이지(`/container-cost`) — Fargate 가격 + Container Insights 메트릭
- EKS 컨테이너 비용 페이지(`/eks-container-cost`) — OpenCost API + Request 기반 폴백
- OpenCost 설치 스크립트(`06f-setup-opencost.sh`) — Prometheus + OpenCost (EKS)
- AgentCore Memory Store 대화 이력 영구 저장 (365일 보관, 사용자별 분리)
- AI Assistant 하단에 대화 이력 토글 패널

### Changed

- Bedrock 대시보드 기본 시간 범위를 24시간에서 7일로 변경
- Bedrock 가격 맵에 교차 리전 모델 ID 추가

## [1.5.2] - 2026-03-15

### Added

- EBS 페이지(`/ebs`) — 볼륨/스냅샷, 암호화 상태, EC2 어태치먼트 매핑, Idle 볼륨 감지
- MSK 페이지(`/msk`) — Kafka 클러스터, 브로커 노드 메트릭 테이블 (CPU/Memory/Network), KRaft 컨트롤러
- OpenSearch 페이지(`/opensearch`) — 도메인, 암호화 (N2N/At-Rest), VPC 구성, 클러스터 메트릭
- Resource Inventory 페이지(`/inventory`) — 18종 리소스 수량 추이, 멀티라인 차트, 비용 영향 추정 ([#1](https://github.com/whchoi98/awsops/pull/1))
- MSK/RDS/ElastiCache/OpenSearch CloudWatch 메트릭 테이블 (프로그레스 바 + 수치)
- ElastiCache Valkey 엔진 지원 (엔진별 색상 배지)
- 설치 시 Cost Explorer MSP/Direct Payer 자동 판별
- Cost 쿼리 실패 시 마지막 스냅샷 데이터 폴백 표시
- AgentCore 설정을 `data/config.json`으로 외부화 (하드코딩 ARN 제거)
- 응답 내용 키워드 매칭으로 MCP 도구 사용 추론 → AI 채팅에 배지 표시
- AgentCore Memory 자동 저장 (질문/요약/라우트/도구/응답시간)

### Changed

- 대시보드에 EBS/MSK/OpenSearch 카드 추가 (Network & Storage 행, 9열)
- pg Pool max 3 → 5, 배치 크기 3 → 5로 확대
- 멀티 라우트 실패 시 Bedrock Direct 폴백 추가, 타임아웃 60초 → 90초로 확대
- Sign Out 버튼을 Header에서 Sidebar 상단(로고 옆)으로 이동

### Fixed

- HttpOnly 쿠키 로그아웃을 서버 사이드 API(`POST /api/auth`)로 변경 (클라이언트 삭제 불가 수정)

## [1.4.0] - 2026-03-13

### Added

- 멀티 라우트 AI 분류 — 복합 질문 시 1-3개 Gateway 병렬 호출 + Bedrock 응답 합성
- AgentCore 대시보드 페이지(`/agentcore`) — Runtime 상태, 8 Gateway 카드, 125 도구 목록
- AgentCore 상태 API(`/api/agentcore`) — Runtime/Gateway 상태 조회
- CloudFront 페이지(`/cloudfront-cdn`) — Distribution, Origins, Aliases, WAF, Protocol
- WAF 페이지(`/waf`) — Web ACL 목록, Rules, IP Sets
- ECR 페이지(`/ecr`) — Repository, Scan 설정, Encryption, Tag Mutability
- Header에 Sign Out 버튼 (쿠키 삭제 → Cognito 재인증)
- S3 Bucket TreeMap 시각화 (리전별, Public/Versioned/Standard 색상 구분)
- S3 IAM Roles 섹션 (S3 접근 가능 역할 표시)
- RDS Security Groups 인바운드 규칙 및 체이닝 리소스 표시
- RDS CloudWatch 메트릭 — CPU, Memory, Connections, IOPS, Storage 미니 차트
- ElastiCache Security Groups 및 CloudWatch 메트릭
- Monitoring 인스턴스 상세 메트릭 뷰 (전체 화면 차트, 날짜 범위 필터 1h/6h/24h/7d/30d)
- Resource Topology 재설계 — Infrastructure Graph/Map 전환 + Kubernetes 4컬럼 리소스 맵
- VPC Resource Map — AWS 콘솔 스타일 4컬럼 레이아웃, 클릭 하이라이트
- EKS 노드 카드에 CPU/Memory 프로그레스 바 및 ENI 상세 뷰
- Cost Explorer 기간/서비스 필터, Projected 월말 비용, MoM 변화율

### Changed

- 대시보드 레이아웃 18 카드(6x3)로 재설계, 사이드바 메뉴와 1:1 매핑
- CIS Compliance 기준을 v4.0.0으로 갱신
- AI Assistant 헤더를 EC2/VPC 페이지와 동일 스타일로 통일 (ONLINE 배지)

### Fixed

- 8개 페이지에서 PieChart/BarChart Steampipe bigint 문자열 → `Number()` 변환
- Cost 쿼리 `COALESCE(unblended, blended, 0)` — blended_cost null 계정 지원
- 멀티 라우트 빌드 TypeScript implicit any 타입 오류

## [1.3.0] - 2026-03-12

### Added

- 대시보드 18개 StatsCards (6x3 레이아웃), 사이드바 메뉴와 1:1 매핑, 카드별 sub-metrics
- CIS Compliance Pass Rate 표시 (alarm/skip/error 세부 분류)
- Monthly Cost sub-metrics — 일평균, 전월 대비, MoM 변화율
- AI Assistant SSE 스트리밍 (실시간 진행 상태 표시)
- AI 채팅에 응답 시간, 클립보드 복사, 연관 추천 질문 기능
- EC2 메모리/네트워크 정보 (`aws_ec2_instance_type` JOIN)
- EC2 다중 필터 — 텍스트 검색 + State + Instance Type + VPC 드롭다운
- K8s Overview 노드 카드에 CPU/Memory 사용량 프로그레스 바
- K8s 노드 상세 뷰 — ENI 카드, ENI별 트래픽, Pod 테이블
- EKS Explorer — Status/Node 필터, 페이지네이션 (25/50/100/200), 클러스터 선택기
- VPC Route Table 탭 (Associations, Routes, target/state 상세)
- TGW Route Tables 및 Attachment 상세 뷰

### Changed

- 사이드바 글씨 크기 확대 (`text-sm` → `text-[15px]`), 아이콘 16px → 18px
- StatsCard 긴 값 자동 축소, `h-full` 카드 높이 통일

### Fixed

- RDS/ElastiCache 메트릭 차트 겹침 — 직접 Recharts 렌더링으로 해결
- Monitoring EC2 상세 차트 크기 — 전용 Recharts 컴포넌트로 수정
- K8s `parseMiB` const hoisting 문제 — 컴포넌트 밖 함수로 이동
- AgentCore `bedrock-agentcore:*` 권한 추가 및 `<tool_call>` 태그 정리
- Bedrock 리전 us-east-1 → ap-northeast-2 변경 (global.* inference)
- Cognito custom domain `SupportedIdentityProviders` 및 콜백 URL 경로 수정

## [1.2.0] - 2026-03-11

### Added

- Infra Gateway에서 Network Gateway(17 도구) 분리 — VPC, TGW, VPN, ENI, Firewall, Reachability, Flow Logs
- Infra Gateway에서 Container Gateway(24 도구) 분리 — EKS, ECS, Istio
- AI 테스트 스크립트 `scripts/test-ai-routes.py` — 대화형 메뉴, 104개 질문, 9 카테고리, 내용 검증
- 테스트 가이드 `docs/AI_TEST_GUIDE.md` — 사용법, 출력 해석, 트러블슈팅

### Changed

- **BREAKING:** Infra Gateway(41 도구) → Network(17) + Container(24) 분리 (Container 54% 속도 개선)
- Gateway 7개 → 8개, 라우트 9개 → 10개로 확장
- Bedrock 리전을 ap-northeast-2로 변경 (global.* inference profile, ~20% 지연 감소)
- 벤치마크 라우트 Steampipe 비밀번호를 하드코딩에서 동적 조회로 변경

### Fixed

- AgentCore IAM 역할에 `bedrock-agentcore:*` 누락으로 Gateway 호출 실패
- EKS access entry `arn:aws:sts::` → `arn:aws:iam::` 형식 변환
- K8s PVC `capacity`/`access_modes` JSONB 직렬화 오류 (`::text` 캐스팅)
- AgentCore 응답에 `<tool_call>` 태그 노출 (regex 제거)
- Cognito custom domain `SupportedIdentityProviders` 및 콜백 URL 경로

## [1.1.0] - 2026-03-07

### Added

- 단일 게이트웨이를 7개 역할 기반 AgentCore Gateway로 교체 (Network/IaC/Data/Security/Monitoring/Cost/Ops)
- MCP 도구 타겟으로 19개 Lambda 함수 추가 (총 125 도구)
- `agent.py`에서 `payload.gateway` 파라미터 기반 동적 게이트웨이 라우팅
- `route.ts`에 9단계 우선순위 키워드 기반 라우팅
- 게이트웨이별 전문가 역할 시스템 프롬프트
- Gateway Target 자동 생성 스크립트 `create_targets.py`
- 16개 Lambda 소스 파일 `agent/lambda/`에 버전 관리

### Changed

- **BREAKING:** 단일 게이트웨이(29 도구) → 7개 전문 게이트웨이(125 도구)로 전환 (도구 선택 정확도 향상)
- `network-mcp` 1개 도구(693B) → 15개 도구(17KB)로 재작성
- `steampipe-query` boto3 키워드 폴백에서 pg8000 실제 SQL로 업그레이드
- 레거시 게이트웨이(`awsops-gateway-g0ihtogknw`) 삭제

## [1.0.1] - 2026-03-07

### Added

- CDK 인프라 스택(`awsops-stack.ts`) — VPC, EC2, ALB, CloudFront
- Cognito User Pool + OAuth2 Authorization Code 인증 흐름
- Lambda@Edge(Python 3.12, us-east-1) CloudFront JWT 인증
- AgentCore Runtime (Strands 에이전트, arm64 Docker, ECR)
- AgentCore Gateway (MCP 프로토콜) 및 Code Interpreter
- 4개 하위 단계 AgentCore 스크립트: Runtime(6a), Gateway(6b), Tools(6c), Interpreter(6d)
- Claude Code 프로젝트 스캐폴딩 (자동 동기화 hooks + 모듈 문서)
- Git commit-msg 훅 (Co-Authored-By 자동 제거)

### Fixed

- CloudFront CachePolicy TTL=0 거부 — managed `CACHING_DISABLED`로 해결
- ALB 보안 그룹 규칙 제한 (CloudFront prefix list 120+ IP) — 포트 범위로 통합
- EC2 UserData Steampipe 설치를 ec2-user 대신 root로 실행
- Steampipe 수신 모드 `local` → `network` 변경 (VPC Lambda 접근 허용)
- Gateway Target API 구조를 `mcp.lambda` + `credentialProviderConfigurations`로 수정
- Code Interpreter 이름에 하이픈 사용 불가 — 언더스코어로 변경
- Lambda에서 psycopg2 호환 불가 — pg8000(순수 Python)으로 전환

## [1.0.0] - 2026-03-07

### Added

- AWSops 대시보드 21개 페이지 + 5개 API 라우트
- Next.js 14 (App Router) + Tailwind CSS 다크 네이비 테마
- Steampipe 내장 PostgreSQL 연동 (380+ AWS 테이블, 60+ K8s 테이블)
- Recharts 메트릭 시각화 및 React Flow 네트워크 토폴로지
- Powerpipe CIS v1.5~v4.0 벤치마크
- AI 라우팅: Code Interpreter, AgentCore, Steampipe+Bedrock, Bedrock Direct
- Bedrock Claude Sonnet/Opus 4.6 통합

[Unreleased]: https://github.com/aws-samples/sample-awsops/compare/v0.11.0...dev
[0.11.0]: https://github.com/aws-samples/sample-awsops/releases/tag/v0.11.0
[0.10.1]: https://github.com/aws-samples/sample-awsops/releases/tag/v0.10.1
[0.9.0]: https://github.com/whchoi98/awsops/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/whchoi98/awsops/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/whchoi98/awsops/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/whchoi98/awsops/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/whchoi98/awsops/releases/tag/v0.5.0
[1.8.1]: https://github.com/whchoi98/awsops/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/whchoi98/awsops/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/whchoi98/awsops/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/whchoi98/awsops/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/whchoi98/awsops/compare/v1.4.0...v1.5.2
[1.4.0]: https://github.com/whchoi98/awsops/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/whchoi98/awsops/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/whchoi98/awsops/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/whchoi98/awsops/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/whchoi98/awsops/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/whchoi98/awsops/releases/tag/v1.0.0

"""Catalog tool schemas stay within AgentCore Gateway's SchemaDefinition shape."""
import subprocess
import sys
from pathlib import Path

import catalog

HERE = Path(__file__).resolve().parent
SCHEMA_KEYS = {"type", "description", "properties", "required", "items"}


def _nodes(node, path):
    yield path, node
    for key, child in (node.get("properties") or {}).items():
        yield from _nodes(child, f"{path}.{key}")
    if "items" in node:
        yield from _nodes(node["items"], f"{path}[]")


def test_every_schema_node_uses_only_gateway_keys():
    bad = [
        (path, sorted(set(node) - SCHEMA_KEYS))
        for name, target in catalog.TARGETS.items()
        for tool in target["tools"]
        for path, node in _nodes(tool["inputSchema"], f"{name}/{tool['name']}")
        if set(node) - SCHEMA_KEYS
    ]
    assert bad == []


def test_catalog_check_passes():
    result = subprocess.run([sys.executable, "catalog_check.py"], cwd=HERE, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr


import provision  # noqa: E402

REGION_PROP = "region"


def test_region_property_only_on_region_aware_tools():
    for name, spec in catalog.TARGETS.items():
        aware = catalog.REGION_AWARE_TOOLS.get(spec["lambda_key"], frozenset())
        for tool in provision._inject_scope(spec["lambda_key"], spec["tools"]):
            props = tool["inputSchema"]["properties"]
            assert "target_account_id" in props, (name, tool["name"])
            assert (REGION_PROP in props) == (tool["name"] in aware), (name, tool["name"])
            if REGION_PROP in props:
                assert props[REGION_PROP]["type"] == "string"
                assert REGION_PROP not in tool["inputSchema"].get("required", [])


def test_region_aware_tools_exist_in_catalog():
    names = {s["lambda_key"]: {t["name"] for t in s["tools"]} for s in catalog.TARGETS.values()}
    for key, tools in catalog.REGION_AWARE_TOOLS.items():
        assert isinstance(tools, frozenset) and tools, key
        assert key in names, key
        assert tools <= names[key], (key, sorted(tools - names[key]))


def test_inject_scope_never_mutates_the_shared_catalog():
    spec = catalog.TARGETS["cloudwatch-mcp-target"]
    before = repr(spec["tools"])
    provision._inject_scope(spec["lambda_key"], spec["tools"])
    assert repr(spec["tools"]) == before


def test_region_property_is_schema_drift():
    spec = catalog.TARGETS["cloudwatch-mcp-target"]
    assert (provision.tool_fingerprint(provision._inject_account(spec["tools"]))
            != provision.tool_fingerprint(provision._inject_scope(spec["lambda_key"], spec["tools"])))

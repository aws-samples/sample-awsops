"""Every tool that advertises a `region` argument really builds every AWS client in that region.

catalog.REGION_AWARE_TOOLS is a per-tool capability list: provision.py adds the `region` schema
property only to those tools. Advertising `region` on a branch that ignores it would bring back
the silent wrong-region answer, so each listed tool is invoked with region=us-west-2 and every
client the handler builds is checked. The handlers run against mocks only: no AWS call, no
network call, no credential lookup.
"""
import importlib
import importlib.util
import json
import re
import sys
import urllib.error
from contextlib import ExitStack
from pathlib import Path
from unittest import mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).parent))
_spec = importlib.util.spec_from_file_location("region_catalog", ROOT / "scripts/v2/agentcore/catalog.py")
catalog = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(catalog)
MODULES = dict(re.findall(r'"([a-z-]+)"\s*=\s*\{\s*file\s*=\s*"([a-z_]+)\.py"',
                          (ROOT / "terraform/foundation/ai.tf").read_text()))
TOOLS = {s["lambda_key"]: {t["name"]: t for t in s["tools"]} for s in catalog.TARGETS.values()}
# Valid values for arguments that a handler validates before it builds a client. Add an entry
# when a case fails with "no client built" because of argument validation, not region handling.
OVERRIDES = {"check_reachability": {"source": "10.0.0.1", "destination": "10.0.0.2", "port": "443"}}
# Client factories a tool module may import from cross_account; each one takes the region as its
# second positional argument.
FACTORIES = ("get_client", "get_resource")


def _args(tool, region):
    schema = tool.get("inputSchema", {})
    out = {}
    for prop in schema.get("required", []):
        kind = schema["properties"].get(prop, {}).get("type", "string")
        out[prop] = 1 if kind in ("integer", "number") else ["x"] if kind == "array" else "x"
    return {**out, **OVERRIDES.get(tool["name"], {}), "region": region}


def _invoke(lambda_key, tool_name, region):
    """Run one tool against mocks; return (response or None, [region of every client built])."""
    mod = importlib.import_module(MODULES[lambda_key])
    with ExitStack() as stack:
        factories = [stack.enter_context(mock.patch.object(mod, name))
                     for name in FACTORIES if hasattr(mod, name)]
        if hasattr(mod, "get_credentials"):  # SigV4 credential lookup (would hit IMDS)
            stack.enter_context(mock.patch.object(mod, "get_credentials", return_value=mock.Mock()))
        stack.enter_context(mock.patch("urllib.request.urlopen",
                                       side_effect=urllib.error.URLError("network disabled in tests")))
        event = {"tool_name": tool_name, "arguments": _args(TOOLS[lambda_key][tool_name], region)}
        try:
            response = mod.lambda_handler(event, None)
        except Exception:  # noqa: BLE001 — mocks may break a later step; only client construction matters
            response = None
    calls = [c for f in factories for c in f.call_args_list]
    return response, [c.args[1] if len(c.args) > 1 else c.kwargs.get("region") for c in calls]


CASES = [(k, n) for k, names in sorted(catalog.REGION_AWARE_TOOLS.items()) for n in sorted(names)]


@pytest.mark.parametrize("lambda_key,tool_name", CASES)
def test_advertised_region_reaches_every_client(lambda_key, tool_name):
    _, regions = _invoke(lambda_key, tool_name, "us-west-2")
    assert regions, f"{tool_name}: no client built"
    assert set(regions) == {"us-west-2"}, (tool_name, regions)


@pytest.mark.parametrize("lambda_key,tool_name", CASES)
def test_invalid_region_is_400_without_any_client(lambda_key, tool_name):
    response, regions = _invoke(lambda_key, tool_name, "Not-A-Region")
    assert response is not None and response["statusCode"] == 400, (tool_name, response)
    assert json.loads(response["body"])["error"] == "invalid_region"
    assert regions == [], (tool_name, regions)


def test_every_region_aware_lambda_key_maps_to_a_module():
    assert set(catalog.REGION_AWARE_TOOLS) <= set(MODULES)

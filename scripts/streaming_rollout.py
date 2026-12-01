"""Prepare a narrowly scoped AWS live-transcription rollout for ``speakup-dev``.

This script never calls AWS. It reads files saved by the read-only inspection
commands in ``docs/live-transcription-rollout.md`` and writes local files:

``summarize``
    Reports the deployed stack state that matters for streaming: stack status,
    the parameters that must be preserved, whether the session route and the
    Transcribe permission already exist, and how the deployed API handler
    differs from this repository's handler.

``patch``
    Starts from the template that is actually deployed (not this repository's
    template) and adds only the two streaming pieces that are missing: the
    JWT-protected ``POST /transcription-streams`` route and the API role's
    ``transcribe:StartStreamTranscriptionWebSocket`` statement. It also writes a
    parameters file that keeps every deployed parameter at its previous value
    except the API code key and version.

Standard library only, so it runs with the system Python.
"""

from __future__ import annotations

import argparse
import difflib
import json
from pathlib import Path
import re
import sys
import zipfile


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
REPO_TEMPLATE = REPOSITORY_ROOT / "infra" / "speakup.yaml"
REPO_API_HANDLER = REPOSITORY_ROOT / "infra" / "lambda" / "api" / "index.py"

ROUTE_LOGICAL_ID = "CreateTranscriptionStreamRoute"
ROUTE_KEY = "POST /transcription-streams"
STREAM_ACTION = "transcribe:StartStreamTranscriptionWebSocket"
API_CODE_PARAMETERS = ("ApiCodeS3Key", "ApiCodeS3Version")

# Parameters whose deployed values the rollout must keep, reported by ``summarize``.
PRESERVED = (
    "Environment",
    "CorsAllowedOrigin",
    "AdditionalCorsAllowedOrigin",
    "BedrockInferenceMode",
    "BedrockModelId",
    "EnableBedrockFeedback",
    "AudioPrepImageUri",
    "ProcessorCodeS3Key",
    "ProcessorCodeS3Version",
    "DataBucketName",
    "MaxAudioDurationSeconds",
    "MaxAudioUploadBytes",
    "MaxActiveWorkflows",
    "GoogleClientId",
)


class RolloutError(RuntimeError):
    """The saved state does not allow a safe, narrow patch."""


# ---------------------------------------------------------------- loading


def load_json(path: Path) -> object:
    return json.loads(path.read_text(encoding="utf-8"))


def template_body(get_template_path: Path) -> str | dict:
    """Return the deployed template from saved ``get-template`` output.

    CloudFormation returns a YAML template as a string and a JSON template as
    an object. A raw template file (not wrapped in ``TemplateBody``) also works.
    """

    text = get_template_path.read_text(encoding="utf-8")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return text
    if isinstance(data, dict) and "TemplateBody" in data:
        return data["TemplateBody"]
    return data


def stack_parameters(describe_stacks_path: Path) -> dict[str, str]:
    data = load_json(describe_stacks_path)
    stacks = data.get("Stacks", []) if isinstance(data, dict) else []
    if len(stacks) != 1:
        raise RolloutError("describe-stacks output must contain exactly one stack")
    return {
        item["ParameterKey"]: item.get("ParameterValue", "")
        for item in stacks[0].get("Parameters", [])
    }


# ------------------------------------------------------------ YAML patch


def _top_level_block(text: str, logical_id: str) -> str:
    """Return one ``Resources`` entry (two-space indented) from YAML text."""

    match = re.search(rf"^  {re.escape(logical_id)}:\n(?:(?:    .*|\s*)\n)*", text, re.MULTILINE)
    if not match:
        raise RolloutError(f"{logical_id} was not found in the repository template")
    return match.group(0).rstrip("\n") + "\n"


def _repo_statement_block(repo_text: str) -> str:
    """Return the repository's conditional Transcribe statement, as YAML lines."""

    lines = repo_text.splitlines(keepends=True)
    for index, line in enumerate(lines):
        if STREAM_ACTION in line:
            start = index
            while start > 0 and lines[start].strip() != "- !If":
                start -= 1
            end = index
            while end < len(lines) and "AWS::NoValue" not in lines[end]:
                end += 1
            if lines[start].strip() != "- !If" or end >= len(lines):
                raise RolloutError("could not isolate the repository's Transcribe statement")
            return "".join(lines[start:end + 1])
    raise RolloutError("the repository template has no Transcribe streaming statement")


def _resource_span(text: str, logical_id: str) -> tuple[int, int]:
    match = re.search(rf"^  {re.escape(logical_id)}:\n", text, re.MULTILINE)
    if not match:
        raise RolloutError(f"the deployed template has no {logical_id} resource")
    following = re.compile(r"^  [A-Za-z0-9]+:\s*$|^[A-Za-z]", re.MULTILINE)
    next_match = following.search(text, match.end())
    return match.start(), next_match.start() if next_match else len(text)


def patch_yaml(deployed: str, repo: str) -> tuple[str, list[str]]:
    """Add the missing streaming pieces to a deployed YAML template."""

    changes: list[str] = []
    patched = deployed
    if not re.search(r"^  IsDevelopment:", patched, re.MULTILINE):
        raise RolloutError(
            "the deployed template has no IsDevelopment condition; review it by hand"
        )

    if STREAM_ACTION not in patched:
        start, end = _resource_span(patched, "ApiFunctionRole")
        role = patched[start:end]
        anchor = re.search(r"^( +)- Sid: StartProcessing\n", role, re.MULTILINE)
        if not anchor:
            raise RolloutError("ApiFunctionRole has no StartProcessing statement to follow")
        indent = anchor.group(1)
        after = re.compile(rf"^{indent}- ", re.MULTILINE).search(role, anchor.end())
        if not after:
            raise RolloutError("could not find the statement after StartProcessing")
        statement = _repo_statement_block(repo)
        repo_indent = re.match(r"( *)", statement).group(1)
        statement = "".join(
            indent + line[len(repo_indent):] if line.startswith(repo_indent) else line
            for line in statement.splitlines(keepends=True)
        )
        insert_at = start + after.start()
        patched = patched[:insert_at] + statement + patched[insert_at:]
        changes.append(f"ApiFunctionRole: add the {STREAM_ACTION} statement (dev only)")

    if not re.search(rf"^  {ROUTE_LOGICAL_ID}:", patched, re.MULTILINE):
        if ROUTE_KEY in patched:
            raise RolloutError(f"{ROUTE_KEY} exists under another logical ID; review it by hand")
        block = _top_level_block(repo, ROUTE_LOGICAL_ID)
        _, end = _resource_span(patched, "CreateUploadRoute")
        patched = patched[:end] + block + patched[end:]
        changes.append(f"{ROUTE_LOGICAL_ID}: add the JWT-protected {ROUTE_KEY} route (dev only)")

    return patched, changes


# ------------------------------------------------------------ JSON patch


def _json_statement() -> dict:
    return {"Fn::If": ["IsDevelopment", {
        "Sid": "StartLiveTranscription",
        "Effect": "Allow",
        "Action": STREAM_ACTION,
        "Resource": "*",
    }, {"Ref": "AWS::NoValue"}]}


def patch_json(deployed: dict) -> tuple[dict, list[str]]:
    template = json.loads(json.dumps(deployed))
    resources = template.get("Resources", {})
    changes: list[str] = []
    if "IsDevelopment" not in template.get("Conditions", {}):
        raise RolloutError("the deployed template has no IsDevelopment condition; review it by hand")
    if STREAM_ACTION not in json.dumps(resources.get("ApiFunctionRole", {})):
        policies = resources["ApiFunctionRole"]["Properties"]["Policies"]
        statements = policies[0]["PolicyDocument"]["Statement"]
        position = next(
            (index + 1 for index, item in enumerate(statements)
             if isinstance(item, dict) and item.get("Sid") == "StartProcessing"),
            len(statements),
        )
        statements.insert(position, _json_statement())
        changes.append(f"ApiFunctionRole: add the {STREAM_ACTION} statement (dev only)")
    if ROUTE_LOGICAL_ID not in resources:
        if ROUTE_KEY in json.dumps(resources):
            raise RolloutError(f"{ROUTE_KEY} exists under another logical ID; review it by hand")
        resources[ROUTE_LOGICAL_ID] = {
            "Type": "AWS::ApiGatewayV2::Route",
            "Condition": "IsDevelopment",
            "Properties": {
                "ApiId": {"Ref": "HttpApi"},
                "RouteKey": ROUTE_KEY,
                "AuthorizationType": "JWT",
                "AuthorizerId": {"Ref": "JwtAuthorizer"},
                "Target": {"Fn::Sub": "integrations/${ApiIntegration}"},
            },
        }
        changes.append(f"{ROUTE_LOGICAL_ID}: add the JWT-protected {ROUTE_KEY} route (dev only)")
    return template, changes


def change_set_parameters(deployed: dict[str, str], api_key: str, api_version: str) -> list[dict]:
    """Keep every deployed parameter except the API code location."""

    missing = [name for name in API_CODE_PARAMETERS if name not in deployed]
    if missing:
        raise RolloutError(f"the deployed stack has no {', '.join(missing)} parameter")
    if not api_key.startswith("deployments/") or not api_version:
        raise RolloutError("pass the uploaded deployments/ key and its S3 version ID")
    result = []
    for name in sorted(deployed):
        if name == "ApiCodeS3Key":
            result.append({"ParameterKey": name, "ParameterValue": api_key})
        elif name == "ApiCodeS3Version":
            result.append({"ParameterKey": name, "ParameterValue": api_version})
        else:
            result.append({"ParameterKey": name, "UsePreviousValue": True})
    return result


# ------------------------------------------------------------ summarize


def _routes(path: Path) -> list[dict]:
    if not path.exists():
        return []
    data = load_json(path)
    return data.get("Items", []) if isinstance(data, dict) else []


def summarize(directory: Path) -> list[str]:
    lines: list[str] = []
    stack = load_json(directory / "stack.json")["Stacks"][0]
    parameters = stack_parameters(directory / "stack.json")
    lines.append(f"Stack {stack.get('StackName')}: {stack.get('StackStatus')} (updated {stack.get('LastUpdatedTime', stack.get('CreationTime'))})")
    if not str(stack.get("StackStatus", "")).endswith("_COMPLETE") or "ROLLBACK" in str(stack.get("StackStatus")):
        lines.append("  STOP: the stack is not in a clean *_COMPLETE state.")
    lines.append("Parameters to preserve:")
    for name in PRESERVED:
        if name in parameters:
            lines.append(f"  {name} = {parameters[name] or '(empty)'}")
    if parameters.get("Environment") != "dev":
        lines.append("  STOP: Environment is not dev, so the template would not create the session route.")
    if parameters.get("GoogleClientId"):
        lines.append("  NOTE: GoogleClientId is set; this rollout keeps it unchanged.")

    body = template_body(directory / "get-template.json")
    text = body if isinstance(body, str) else json.dumps(body)
    lines.append("Deployed template:")
    lines.append(f"  format: {'YAML' if isinstance(body, str) else 'JSON'}")
    lines.append(f"  has {ROUTE_LOGICAL_ID}: {ROUTE_LOGICAL_ID in text}")
    lines.append(f"  has {STREAM_ACTION}: {STREAM_ACTION in text}")
    repo_text = REPO_TEMPLATE.read_text(encoding="utf-8")
    if isinstance(body, str):
        diff = list(difflib.unified_diff(body.splitlines(), repo_text.splitlines(), lineterm="", n=0))
        changed = sum(1 for line in diff if line[:1] in "+-" and line[:3] not in ("+++", "---"))
        lines.append(f"  differs from this repository's template by {changed} changed lines")

    routes = [item.get("RouteKey") for item in _routes(directory / "routes.json")]
    if routes:
        lines.append(f"Deployed routes: {len(routes)}; session route present: {ROUTE_KEY in routes}")

    policy_path = directory / "api-role-policy.json"
    if policy_path.exists():
        lines.append(f"API role allows streaming: {STREAM_ACTION in policy_path.read_text(encoding='utf-8')}")

    archive = directory / "deployed-api.zip"
    if archive.exists():
        with zipfile.ZipFile(archive) as bundle:
            deployed_handler = bundle.read("index.py").decode("utf-8")
        repo_handler = REPO_API_HANDLER.read_text(encoding="utf-8")
        diff = list(difflib.unified_diff(
            deployed_handler.splitlines(), repo_handler.splitlines(),
            "deployed/index.py", "repository/index.py", lineterm="",
        ))
        lines.append(f"Deployed API handler has the session route: {ROUTE_KEY in deployed_handler}")
        lines.append(f"API handler diff (deployed -> repository): {len(diff)} lines")
        (directory / "api-handler.diff").write_text("\n".join(diff) + "\n", encoding="utf-8")
        lines.append(f"  full diff written to {directory / 'api-handler.diff'}; review it before uploading a new API package")
    return lines


# ------------------------------------------------------------------ CLI


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    summary = commands.add_parser("summarize", help="report the saved deployed state")
    summary.add_argument("directory", type=Path)
    patch = commands.add_parser("patch", help="write the minimal streaming template and parameters")
    patch.add_argument("directory", type=Path, help="folder with stack.json and get-template.json")
    patch.add_argument("--api-key", required=True, help="uploaded deployments/ key for api.zip")
    patch.add_argument("--api-version", required=True, help="S3 version ID of that upload")
    args = parser.parse_args(argv)

    try:
        if args.command == "summarize":
            print("\n".join(summarize(args.directory)))
            return 0
        body = template_body(args.directory / "get-template.json")
        repo = REPO_TEMPLATE.read_text(encoding="utf-8")
        if isinstance(body, str):
            patched, changes = patch_yaml(body, repo)
            out = args.directory / "streaming-template.yaml"
            out.write_text(patched, encoding="utf-8")
            diff = difflib.unified_diff(body.splitlines(), patched.splitlines(), "deployed", "patched", lineterm="")
            removed = [line for line in diff if line.startswith("-") and not line.startswith("---")]
            if removed:
                raise RolloutError("the patch removed deployed lines; this should never happen")
        else:
            patched_json, changes = patch_json(body)
            out = args.directory / "streaming-template.json"
            out.write_text(json.dumps(patched_json, indent=2) + "\n", encoding="utf-8")
        deployed_parameters = stack_parameters(args.directory / "stack.json")
        parameters = change_set_parameters(deployed_parameters, args.api_key, args.api_version)
        (args.directory / "parameters.json").write_text(json.dumps(parameters, indent=2) + "\n", encoding="utf-8")
        # Rollback: the template as deployed before this change, with the previous API code.
        rollback_template = args.directory / ("rollback-template.yaml" if isinstance(body, str) else "rollback-template.json")
        rollback_template.write_text(body if isinstance(body, str) else json.dumps(body, indent=2) + "\n", encoding="utf-8")
        rollback = [
            {"ParameterKey": item["ParameterKey"], "ParameterValue": deployed_parameters[item["ParameterKey"]]}
            if item["ParameterKey"] in API_CODE_PARAMETERS else item
            for item in parameters
        ]
        (args.directory / "rollback-parameters.json").write_text(json.dumps(rollback, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote {out}, {args.directory / 'parameters.json'}, {rollback_template.name} and rollback-parameters.json")
        for change in changes or ["no template change needed: both streaming pieces are already deployed"]:
            print(f"  - {change}")
        print("  - API code: ApiCodeS3Key/ApiCodeS3Version (ApiFunction and UploadTriggerFunction share this package)")
        return 0
    except (RolloutError, OSError, KeyError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

"""The streaming rollout patch adds only the two streaming pieces to a deployed template."""

from __future__ import annotations

import json
from pathlib import Path
import re
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import streaming_rollout as rollout  # noqa: E402


REPO = rollout.REPO_TEMPLATE.read_text(encoding="utf-8")


def without_streaming(text: str) -> str:
    """Simulate a deployed template from before the streaming route existed."""

    route = re.search(r"^  CreateTranscriptionStreamRoute:\n(?:    .*\n)*", text, re.MULTILINE)
    text = text[:route.start()] + text[route.end():]
    statement = rollout._repo_statement_block(text)
    return text.replace(statement, "", 1)


def stack_json(parameters: dict[str, str]) -> dict:
    return {"Stacks": [{
        "StackName": "speakup-dev",
        "StackStatus": "UPDATE_COMPLETE",
        "Parameters": [{"ParameterKey": k, "ParameterValue": v} for k, v in parameters.items()],
    }]}


class PatchYamlTest(unittest.TestCase):
    def test_restores_exactly_the_two_streaming_pieces(self) -> None:
        deployed = without_streaming(REPO)
        self.assertNotIn(rollout.STREAM_ACTION, deployed)
        self.assertNotIn("CreateTranscriptionStreamRoute:", deployed)
        patched, changes = rollout.patch_yaml(deployed, REPO)
        self.assertEqual(patched, REPO)
        self.assertEqual(len(changes), 2)

    def test_leaves_a_template_that_already_streams_unchanged(self) -> None:
        patched, changes = rollout.patch_yaml(REPO, REPO)
        self.assertEqual(patched, REPO)
        self.assertEqual(changes, [])

    def test_keeps_unrelated_deployed_differences(self) -> None:
        # A deployed template that differs elsewhere (an older log retention, say)
        # keeps that difference: the patch never pulls in other repository changes.
        deployed = without_streaming(REPO).replace("Default: 14", "Default: 7", 1)
        patched, _ = rollout.patch_yaml(deployed, REPO)
        self.assertIn("Default: 7", patched)
        self.assertEqual(patched, REPO.replace("Default: 14", "Default: 7", 1))

    def test_refuses_a_template_without_the_development_condition(self) -> None:
        deployed = without_streaming(REPO).replace("  IsDevelopment:", "  IsDev:", 1)
        with self.assertRaises(rollout.RolloutError):
            rollout.patch_yaml(deployed, REPO)


class PatchJsonTest(unittest.TestCase):
    def test_adds_route_and_statement(self) -> None:
        deployed = {
            "Conditions": {"IsDevelopment": {}},
            "Resources": {
                "ApiFunctionRole": {"Properties": {"Policies": [{"PolicyDocument": {"Statement": [
                    {"Sid": "StartProcessing"}, {"Sid": "InspectProcessingExecution"},
                ]}}]}},
            },
        }
        patched, changes = rollout.patch_json(deployed)
        statements = patched["Resources"]["ApiFunctionRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
        self.assertEqual(statements[1]["Fn::If"][1]["Action"], rollout.STREAM_ACTION)
        route = patched["Resources"]["CreateTranscriptionStreamRoute"]
        self.assertEqual(route["Properties"]["AuthorizationType"], "JWT")
        self.assertEqual(len(changes), 2)
        self.assertNotIn("CreateTranscriptionStreamRoute", deployed["Resources"])


class ParametersTest(unittest.TestCase):
    def test_keeps_previous_values_except_the_api_code(self) -> None:
        deployed = {
            "ApiCodeS3Key": "deployments/speakup-dev/api-old.zip",
            "ApiCodeS3Version": "old",
            "CorsAllowedOrigin": "http://localhost:3000",
            "AdditionalCorsAllowedOrigin": "https://example.test",
            "BedrockModelId": "openai.gpt-oss-20b",
        }
        result = rollout.change_set_parameters(deployed, "deployments/speakup-dev/api-new.zip", "v2")
        by_key = {item["ParameterKey"]: item for item in result}
        self.assertEqual(by_key["ApiCodeS3Key"]["ParameterValue"], "deployments/speakup-dev/api-new.zip")
        self.assertEqual(by_key["ApiCodeS3Version"]["ParameterValue"], "v2")
        for name in ("CorsAllowedOrigin", "AdditionalCorsAllowedOrigin", "BedrockModelId"):
            self.assertEqual(by_key[name], {"ParameterKey": name, "UsePreviousValue": True})

    def test_rejects_a_key_outside_deployments(self) -> None:
        with self.assertRaises(rollout.RolloutError):
            rollout.change_set_parameters({"ApiCodeS3Key": "x", "ApiCodeS3Version": "y"}, "api.zip", "v")


class CommandLineTest(unittest.TestCase):
    def test_patch_writes_template_and_parameters(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / "get-template.json").write_text(json.dumps({"TemplateBody": without_streaming(REPO)}))
            (directory / "stack.json").write_text(json.dumps(stack_json({
                "Environment": "dev", "ApiCodeS3Key": "deployments/a.zip", "ApiCodeS3Version": "1",
            })))
            code = rollout.main(["patch", str(directory), "--api-key", "deployments/speakup-dev/api-b.zip", "--api-version", "2"])
            self.assertEqual(code, 0)
            self.assertEqual((directory / "streaming-template.yaml").read_text(), REPO)
            self.assertTrue((directory / "parameters.json").exists())
            self.assertEqual((directory / "rollback-template.yaml").read_text(), without_streaming(REPO))
            rollback = {item["ParameterKey"]: item for item in json.loads((directory / "rollback-parameters.json").read_text())}
            self.assertEqual(rollback["ApiCodeS3Key"]["ParameterValue"], "deployments/a.zip")
            self.assertEqual(rollback["ApiCodeS3Version"]["ParameterValue"], "1")
            self.assertEqual(rollback["Environment"], {"ParameterKey": "Environment", "UsePreviousValue": True})
            summary = "\n".join(rollout.summarize(directory))
            self.assertIn("has CreateTranscriptionStreamRoute: False", summary)


if __name__ == "__main__":
    unittest.main()

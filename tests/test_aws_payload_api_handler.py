from importlib.util import module_from_spec, spec_from_file_location
import base64
import hashlib
import json
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

from botocore.credentials import Credentials
from botocore.exceptions import NoCredentialsError

from src.aws_payload.errors import OwnershipViolationError, PayloadNotFoundError
from src.aws_payload.models import PayloadType, Project, Recording, RecordingStatus, UploadIntent


def load_handler_module():
    path = Path("infra/lambda/api/index.py").resolve()
    spec = spec_from_file_location("speakup_api_handler_test", path)
    module = module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def authenticated_event(route, *, body="{}", path=None, query=None):
    return {
        "routeKey": route,
        "body": body,
        "pathParameters": path or {},
        "queryStringParameters": query,
        "requestContext": {
            "requestId": "request-1",
            "authorizer": {"jwt": {"claims": {"sub": "user-1"}}},
        },
    }


class _StreamQuotas:
    def __init__(self):
        self.reserved = []

    def reserve_stream(self, user_id):
        self.reserved.append(user_id)


def streaming_store(module, monkeypatch):
    quotas = _StreamQuotas()
    monkeypatch.setattr(module, "payloads", lambda: SimpleNamespace(quotas=quotas))
    return quotas


def test_health_does_not_require_aws_configuration():
    module = load_handler_module()
    response = module.handler({"routeKey": "GET /health"}, None)
    assert response["statusCode"] == 200
    assert json.loads(response["body"])["status"] == "ok"


def test_protected_route_requires_authenticated_subject():
    module = load_handler_module()
    response = module.handler({"routeKey": "GET /projects"}, None)
    assert response["statusCode"] == 401


def test_transcription_stream_route_reserves_a_quota_before_signing(monkeypatch):
    module = load_handler_module()
    quotas = streaming_store(module, monkeypatch)
    monkeypatch.setattr(
        module,
        "_streaming_session",
        lambda: {
            "websocket_url": "wss://transcribe.example/stream?signature=redacted",
            "expires_at": "2026-11-19T12:00:00Z",
            "language_code": "en-US",
            "media_encoding": "pcm",
            "sample_rate_hz": 16000,
            "session_id": "session-1",
        },
    )
    response = module.handler(
        authenticated_event("POST /transcription-streams"), None
    )
    assert response["statusCode"] == 201
    assert response["headers"]["cache-control"] == "no-store"
    assert json.loads(response["body"])["sample_rate_hz"] == 16000
    assert quotas.reserved == ["user-1"]


def test_transcription_stream_fails_closed_without_quota_storage(monkeypatch):
    module = load_handler_module()
    monkeypatch.setattr(module, "payloads", lambda: SimpleNamespace(quotas=None))
    monkeypatch.setattr(
        module,
        "_streaming_session",
        lambda: (_ for _ in ()).throw(AssertionError("must not sign without a quota")),
    )
    response = module.handler(authenticated_event("POST /transcription-streams"), None)
    assert response["statusCode"] == 503
    assert json.loads(response["body"])["code"] == "ANALYSIS_PAUSED"


def test_transcription_stream_route_rejects_a_request_without_a_signed_in_user(monkeypatch):
    module = load_handler_module()
    monkeypatch.setattr(
        module,
        "_streaming_session",
        lambda: (_ for _ in ()).throw(AssertionError("no session for an anonymous caller")),
    )
    event = authenticated_event("POST /transcription-streams")
    event["requestContext"].pop("authorizer")
    response = module.handler(event, None)
    assert response["statusCode"] == 401


def test_transcription_stream_url_never_reaches_the_logs(monkeypatch, caplog):
    module = load_handler_module()
    signed = "wss://transcribe.example/stream?X-Amz-Signature=do-not-log"
    streaming_store(module, monkeypatch)
    monkeypatch.setattr(module, "_streaming_session", lambda: {"websocket_url": signed, "session_id": "s"})
    with caplog.at_level("DEBUG"):
        response = module.handler(authenticated_event("POST /transcription-streams"), None)
    assert response["statusCode"] == 201
    assert "do-not-log" not in caplog.text


def test_transcribe_websocket_url_is_short_lived_and_uses_temporary_credentials(monkeypatch):
    module = load_handler_module()
    monkeypatch.setenv("AWS_REGION", "us-east-2")
    monkeypatch.setattr(
        module,
        "aws_session",
        lambda: SimpleNamespace(
            get_credentials=lambda: Credentials("ACCESS", "secret", "session-token")
        ),
    )
    url = module._transcribe_websocket_url(
        "12345678-1234-1234-1234-123456789abc"
    )
    parsed = urlparse(url)
    query = parse_qs(parsed.query)
    assert parsed.scheme == "wss"
    assert parsed.netloc == "transcribestreaming.us-east-2.amazonaws.com:8443"
    assert parsed.path == "/stream-transcription-websocket"
    assert query["language-code"] == ["en-US"]
    assert query["media-encoding"] == ["pcm"]
    assert query["sample-rate"] == ["16000"]
    assert query["enable-partial-results-stabilization"] == ["true"]
    assert query["partial-results-stability"] == ["medium"]
    assert query["X-Amz-Expires"] == ["60"]
    assert query["X-Amz-Security-Token"] == ["session-token"]
    assert query["X-Amz-SignedHeaders"] == ["host"]
    assert "secret" not in url


def test_transcription_stream_credential_failure_is_a_safe_503(monkeypatch):
    module = load_handler_module()
    streaming_store(module, monkeypatch)
    monkeypatch.setattr(
        module,
        "_streaming_session",
        lambda: (_ for _ in ()).throw(NoCredentialsError()),
    )
    response = module.handler(
        authenticated_event("POST /transcription-streams"), None
    )
    assert response["statusCode"] == 503
    assert json.loads(response["body"]) == {
        "message": "Backend temporarily unavailable"
    }


def test_account_limits_is_frontend_ready(monkeypatch):
    module = load_handler_module()
    monkeypatch.setattr(
        module,
        "payloads",
        lambda: SimpleNamespace(
            workflow_limits=lambda user_id: {
                "active": 2, "limit": 3, "remaining": 1
            },
            config=SimpleNamespace(
                enforce_workflow_admissions=True,
                max_audio_upload_bytes=104857600,
                abandoned_retention_days=7,
                recovery_days=30,
            ),
        ),
    )
    response = module.handler(authenticated_event("GET /account/limits"), None)
    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {
        "active_workflows": 2,
        "max_active_workflows": 3,
        "remaining_workflows": 1,
        "admission_enforced": True,
        "max_audio_upload_bytes": 104857600,
        "max_audio_duration_seconds": 600,
        "abandoned_retention_days": 7,
        "deleted_recovery_days": 30,
    }


def test_active_workflow_limit_has_stable_frontend_error(monkeypatch):
    from src.aws_payload.errors import ActiveWorkflowLimitError

    module = load_handler_module()
    monkeypatch.setattr(
        module, "_dispatch",
        lambda event: (_ for _ in ()).throw(ActiveWorkflowLimitError("limit")),
    )
    response = module.handler(authenticated_event("POST /recordings/{recordingId}/process"), None)
    assert response["statusCode"] == 429
    assert response["headers"]["retry-after"] == "60"
    assert json.loads(response["body"]) == {
        "code": "ACTIVE_WORKFLOW_LIMIT",
        "message": "active workflow limit reached",
        "retryable": True,
    }


def test_create_project_delegates_to_owner_scoped_service(monkeypatch):
    module = load_handler_module()

    class FakeStore:
        def create_project(self, user_id, **kwargs):
            assert user_id == "user-1"
            return Project(
                user_id,
                kwargs["project_id"],
                kwargs["project_title"],
                kwargs["description"],
                "2026-10-27T12:00:00.000Z",
                "2026-10-27T12:00:00.000Z",
            )

    monkeypatch.setattr(module, "payloads", lambda: FakeStore())
    response = module.handler(
        authenticated_event(
            "POST /projects",
            body=json.dumps(
                {
                    "project_id": "project-1",
                    "project_title": "Demo",
                    "description": "Practice",
                }
            ),
        ),
        None,
    )
    assert response["statusCode"] == 201
    assert json.loads(response["body"])["project_id"] == "project-1"


def test_upload_route_requires_length_and_passes_it_to_reservation(monkeypatch):
    module = load_handler_module()
    checksum = base64.b64encode(hashlib.sha256(b"audio").digest()).decode()
    calls = []

    class FakeStore:
        config = SimpleNamespace(max_audio_upload_bytes=100)

        def get_project(self, user_id, project_id):
            return object()

        def reserve_upload(self, user_id, project_id, content_type, **kwargs):
            calls.append(kwargs)
            recording = Recording(
                user_id, project_id, "recording-1", "2026-01-01T00:00:00Z",
                "2026-01-01T00:00:00Z",
            )
            intent = UploadIntent(
                user_id, project_id, "recording-1", "object-key", content_type,
                "2026-01-01T00:15:00Z", "https://example.invalid/upload",
                expected_content_length=5, max_content_length=100,
            )
            return recording, intent

    monkeypatch.setattr(module, "payloads", lambda: FakeStore())
    monkeypatch.setattr(module, "duplicate_recording_id", lambda *args: None)
    body = {"project_id": "project-1", "content_type": "audio/wav", "sha256": checksum}
    missing = module.handler(authenticated_event("POST /uploads", body=json.dumps(body)), None)
    assert missing["statusCode"] == 400
    body["content_length"] = 5
    accepted = module.handler(authenticated_event("POST /uploads", body=json.dumps(body)), None)
    assert accepted["statusCode"] == 201
    assert calls[0]["content_length"] == 5
    assert json.loads(accepted["body"])["max_content_length"] == 100
    body["idempotency_key"] = "x" * 37
    rejected = module.handler(authenticated_event("POST /uploads", body=json.dumps(body)), None)
    assert rejected["statusCode"] == 400
    assert len(calls) == 1


def test_upload_route_rejects_recording_id_that_breaks_idempotency(monkeypatch):
    module = load_handler_module()
    checksum = base64.b64encode(hashlib.sha256(b"audio").digest()).decode()

    class Store:
        config = SimpleNamespace(max_audio_upload_bytes=100)

        def get_project(self, *args):
            return object()

        def reserve_upload(self, *args, **kwargs):
            raise AssertionError("reservation must not run for mismatched id")

    monkeypatch.setattr(module, "payloads", lambda: Store())
    body = {
        "project_id": "project-1",
        "content_type": "audio/wav",
        "sha256": checksum,
        "content_length": 5,
        "recording_id": "client-chosen-id",
    }
    response = module.handler(
        authenticated_event("POST /uploads", body=json.dumps(body)), None
    )
    assert response["statusCode"] == 400


def test_delete_route_uses_jwt_owner_partition_not_request_body(monkeypatch):
    """A client-supplied owner must never select the deletion partition."""

    module = load_handler_module()
    calls = []
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00Z", status=RecordingStatus.UPLOADED,
    )

    class Store:
        class Recordings:
            def get(self, user_id, recording_id, *, include_deleted):
                calls.append(("get", user_id, recording_id, include_deleted))
                assert user_id == "user-1"
                return recording.as_item()

        recordings = Recordings()

        def soft_delete(self, user_id, recording_id, *, expected_revision):
            calls.append(("delete", user_id, recording_id, expected_revision))
            assert user_id == "user-1"
            return recording

    monkeypatch.setattr(module, "payloads", lambda: Store())
    response = module.handler(
        authenticated_event(
            "DELETE /recordings/{recordingId}",
            body=json.dumps({"user_id": "user-2"}),
            path={"recordingId": "recording-1"},
        ),
        None,
    )

    assert response["statusCode"] == 200
    assert calls == [
        ("get", "user-1", "recording-1", True),
        ("delete", "user-1", "recording-1", 0),
        ("get", "user-1", "recording-1", True),
    ]


def test_api_rejects_malformed_body_and_noninteger_page_limit(monkeypatch):
    module = load_handler_module()
    monkeypatch.setattr(module, "payloads", lambda: SimpleNamespace())
    for body in ("{broken", "[]"):
        response = module.handler(authenticated_event("POST /projects", body=body), None)
        assert response["statusCode"] == 400

    class Store:
        def list_projects(self, *args, **kwargs):
            raise AssertionError("invalid limit must fail before querying")

    monkeypatch.setattr(module, "payloads", lambda: Store())
    for limit in ("1.5", True, [], {}):
        response = module.handler(
            authenticated_event("GET /projects", query={"limit": limit}), None
        )
        assert response["statusCode"] == 400


def test_public_recording_shape_excludes_storage_and_workflow_details(monkeypatch):
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:01:00Z", status=RecordingStatus.COMPLETE,
        content_type="audio/wav", content_length=12,
        original_s3_key="users/user-1/projects/project-1/recordings/recording-1/original.wav",
        payload_refs={"original-audio.v1": {"key": "private-key"}},
        execution_arn="arn:aws:states:us-east-2:123:execution:test:private",
        transcription_job_name="private-job", raw_transcript_s3_key="private-transcript",
        summary_metrics={"word_count": 4}, feedback_s3_key="private-feedback",
    )
    monkeypatch.setattr(
        module, "payloads",
        lambda: SimpleNamespace(get_recording=lambda *_: recording),
    )
    response = module.handler(
        authenticated_event("GET /recordings/{recordingId}", path={"recordingId": "recording-1"}),
        None,
    )
    assert response["statusCode"] == 200
    body = json.loads(response["body"])
    assert body["recording_id"] == "recording-1"
    assert body["summary_metrics"] == {"word_count": 4}
    for private_field in (
        "original_s3_key", "audio_s3_key", "payload_refs", "execution_arn",
        "transcription_job_name", "raw_transcript_s3_key", "feedback_s3_key",
    ):
        assert private_field not in body


def test_review_route_returns_timed_transcript_and_feedback(monkeypatch):
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:01:00Z", status=RecordingStatus.COMPLETE,
    )
    artifacts = {
        "transcript.v1": {"data": {"text": "hello world", "items": [
            {"type": "pronunciation", "start_time": "0.0", "end_time": "0.4",
             "alternatives": [{"content": "hello"}]},
        ]}},
        "feedback.v1": {"data": {"feedback": "Clear opening.", "schema_version": 2,
            "model_id": "internal-model",
            "categories": {"pace": {"observation": "150 WPM.", "next_step": "Keep this pace."}},
            "moments": [
            {"id": "s1", "start_seconds": 0.0, "end_seconds": 0.4,
             "text": "hello", "kind": "strength", "observation": "Clear opening.",
             "next_step": "Keep this clarity."},
        ]}},
    }

    class Store:
        def get_recording(self, user_id, recording_id):
            assert user_id == "user-1"
            assert recording_id == "recording-1"
            return recording

        def get_json_artifact(self, user_id, recording_id, payload_type):
            assert user_id == "user-1"
            return artifacts[payload_type.value]

    monkeypatch.setattr(module, "payloads", lambda: Store())
    response = module.handler(
        authenticated_event("GET /recordings/{recordingId}/review", path={"recordingId": "recording-1"}),
        None,
    )
    assert response["statusCode"] == 200
    body = json.loads(response["body"])
    assert body["transcript"]["items"][0]["start_time"] == "0.0"
    assert body["feedback"]["moments"][0]["id"] == "s1"
    assert body["feedback"]["categories"]["pace"]["next_step"] == "Keep this pace."
    assert "model_id" not in body["feedback"]


def test_review_route_returns_transcript_and_metrics_when_feedback_disabled(monkeypatch):
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:01:00Z", status=RecordingStatus.COMPLETE,
        summary_metrics={"words_per_minute": 150},
    )

    class Store:
        def get_recording(self, user_id, recording_id):
            assert (user_id, recording_id) == ("user-1", "recording-1")
            return recording

        def get_json_artifact(self, user_id, recording_id, payload_type):
            assert (user_id, recording_id) == ("user-1", "recording-1")
            if payload_type is PayloadType.TRANSCRIPT:
                return {"data": {"text": "hello", "items": []}}
            if payload_type is PayloadType.FEEDBACK:
                raise PayloadNotFoundError("feedback was not generated")
            raise AssertionError(payload_type)

    monkeypatch.setattr(module, "payloads", lambda: Store())
    response = module.handler(
        authenticated_event("GET /recordings/{recordingId}/review", path={"recordingId": "recording-1"}),
        None,
    )
    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {
        "recording_id": "recording-1",
        "transcript": {"text": "hello", "items": []},
        "feedback": None,
        "summary_metrics": {"words_per_minute": 150},
    }


def test_review_route_hides_artifacts_until_complete(monkeypatch):
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:01:00Z", status=RecordingStatus.ANALYZED,
    )
    calls = []

    class Store:
        def get_recording(self, *_):
            return recording

        def get_json_artifact(self, *_):
            calls.append(True)
            raise AssertionError("artifacts must not be read before completion")

    monkeypatch.setattr(module, "payloads", lambda: Store())
    response = module.handler(
        authenticated_event("GET /recordings/{recordingId}/review", path={"recordingId": "recording-1"}),
        None,
    )
    assert response["statusCode"] == 409
    assert calls == []


def test_public_failure_reason_does_not_expose_worker_exception():
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:01:00Z", status=RecordingStatus.FAILED,
        failure_reason="S3 object users/user-1/private-key failed: internal trace",
    )
    body = module._recording_body(recording)
    assert body["failure_reason"] == "Processing failed"


def test_public_metrics_are_json_numbers():
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:01:00Z", status=RecordingStatus.COMPLETE,
        summary_metrics={"word_count": Decimal("12"), "words_per_minute": Decimal("123.4")},
    )
    body = json.loads(module.reply(200, module._recording_body(recording))["body"])
    assert body["summary_metrics"] == {"word_count": 12, "words_per_minute": 123.4}


def test_public_recording_exposes_compact_rubric_scores():
    module = load_handler_module()
    recording = Recording(
        "user-1", "project-1", "recording-1", "2026-01-01T00:00:00Z",
        "2026-01-01T00:02:00Z", status=RecordingStatus.COMPLETE,
        summary_metrics={
            "rubric_version": "2026-10-31", "rubric_status": "scored",
            "rubric_scores": {"speaking_rate": Decimal("4"),
                              "filler_words": Decimal("3"),
                              "pauses_inside_sentences": Decimal("2")},
        },
    )
    body = json.loads(module.reply(200, module._recording_body(recording))["body"])
    assert body["summary_metrics"]["rubric_scores"] == {
        "speaking_rate": 4, "filler_words": 3, "pauses_inside_sentences": 2,
    }
    assert "long_pauses" not in body["summary_metrics"]


def test_examples_are_fixed_read_only_owner_checked_catalog(monkeypatch):
    module = load_handler_module()
    strong = Recording(
        module.EXAMPLES["example-strong"]["owner_id"],
        module.EXAMPLES["example-strong"]["project_id"],
        module.EXAMPLES["example-strong"]["recording_id"],
        "2026-01-01T00:00:00Z", "2026-01-01T00:01:00Z",
        status=RecordingStatus.COMPLETE,
        summary_metrics={"words_per_minute": 120},
    )
    artifacts = {
        PayloadType.TRANSCRIPT.value: {"data": {"text": "sample", "items": []}},
        PayloadType.SPEECH_ANALYSIS.value: {"data": {"metrics": {"words_per_minute": 120}}},
        PayloadType.FEEDBACK.value: {"data": {"feedback": "Clear delivery."}},
    }
    calls = []

    class Store:
        config = SimpleNamespace(upload_url_ttl_seconds=300)

        def get_recording(self, user_id, recording_id):
            calls.append(("get_recording", user_id, recording_id))
            if (user_id, recording_id) != (strong.user_id, strong.recording_id):
                raise PayloadNotFoundError("not found")
            return strong

        def get_json_artifact(self, user_id, recording_id, payload_type):
            calls.append(("artifact", user_id, recording_id, payload_type))
            return artifacts[payload_type.value]

        def create_original_download_url(self, user_id, recording_id):
            calls.append(("download", user_id, recording_id))
            return "https://example.invalid/sample"

    monkeypatch.setattr(module, "payloads", lambda: Store())
    listed = module.handler(authenticated_event("GET /examples"), None)
    assert listed["statusCode"] == 200
    listed_body = json.loads(listed["body"])
    assert listed_body["project"]["project_id"] == "example-project"
    assert listed_body["recordings"][0]["recording_id"] == "example-strong"
    assert listed_body["recordings"][0]["project_id"] == "example-project"
    assert "user_id" not in listed_body["recordings"][0]

    other_user = authenticated_event("GET /examples")
    other_user["requestContext"]["authorizer"]["jwt"]["claims"]["sub"] = "user-2"
    other_listed = module.handler(other_user, None)
    assert other_listed["statusCode"] == 200
    assert json.loads(other_listed["body"])["recordings"] == listed_body["recordings"]

    recording = module.handler(authenticated_event("GET /examples/{exampleId}", path={"exampleId": "example-strong"}), None)
    assert "user_id" not in json.loads(recording["body"])

    review = module.handler(authenticated_event("GET /examples/{exampleId}/review", path={"exampleId": "example-strong"}), None)
    assert review["statusCode"] == 200
    assert json.loads(review["body"])["recording_id"] == "example-strong"
    analysis = module.handler(authenticated_event("GET /examples/{exampleId}/analysis", path={"exampleId": "example-strong"}), None)
    assert json.loads(analysis["body"])["recording_id"] == "example-strong"
    download = module.handler(authenticated_event("GET /examples/{exampleId}/download", path={"exampleId": "example-strong"}), None)
    assert json.loads(download["body"])["download_url"].startswith("https://")
    other_user_download = authenticated_event("GET /examples/{exampleId}/download", path={"exampleId": "example-strong"})
    other_user_download["requestContext"]["authorizer"]["jwt"]["claims"]["sub"] = "user-2"
    assert module.handler(other_user_download, None)["statusCode"] == 200
    assert module.handler(authenticated_event("GET /examples/{exampleId}", path={"exampleId": "recording-1"}), None)["statusCode"] == 404
    allowed_owners = {metadata["owner_id"] for metadata in module.EXAMPLES.values()}
    assert all(call[1] in allowed_owners for call in calls if call[0] != "download")


def test_examples_require_authentication_and_do_not_write(monkeypatch):
    module = load_handler_module()
    assert module.handler({"routeKey": "GET /examples"}, None)["statusCode"] == 401

    class NoWrites:
        def __getattr__(self, name):
            if name.startswith(("create", "reserve", "soft", "permanently", "recover", "patch")):
                raise AssertionError(f"example route called write method {name}")
            raise AssertionError(name)

    monkeypatch.setattr(module, "payloads", lambda: NoWrites())
    response = module.handler(authenticated_event("GET /examples/{exampleId}", path={"exampleId": "missing"}), None)
    assert response["statusCode"] == 404


def test_artifact_routes_owner_check_and_expose_only_public_data(monkeypatch):
    module = load_handler_module()
    calls = []
    documents = {
        PayloadType.TRANSCRIPT: {
            "producer": "private",
            "data": {"text": "Um, hello.", "items": [{"type": "pronunciation"}]},
        },
        PayloadType.SPEECH_ANALYSIS: {
            "producer": "private",
            "data": {"metrics": {"filler_occurrences": [{"filler": "um"}]}},
        },
        PayloadType.FEEDBACK: {
            "producer": "private",
            "data": {
                "feedback": "Try a shorter opening.",
                "schema_version": 2,
                "categories": {"pace": {"observation": "150 WPM.", "next_step": "Keep this pace."}},
                "moments": [{"id": "s1", "kind": "strength", "text": "hello"}],
                "metrics": {"words_per_minute": 150},
                "model_id": "private-model",
            },
        },
    }

    class Store:
        def get_json_artifact(self, user_id, recording_id, payload_type):
            calls.append((user_id, recording_id, payload_type))
            return documents[payload_type]

    monkeypatch.setattr(module, "payloads", lambda: Store())
    route = "GET /recordings/{recordingId}/artifacts/{artifactType}"
    responses = {}
    for artifact_type in ("transcript", "analysis", "feedback"):
        response = module.handler(
            authenticated_event(
                route,
                path={"recordingId": "recording-1", "artifactType": artifact_type},
            ),
            None,
        )
        assert response["statusCode"] == 200
        responses[artifact_type] = json.loads(response["body"])

    assert calls == [
        ("user-1", "recording-1", PayloadType.TRANSCRIPT),
        ("user-1", "recording-1", PayloadType.SPEECH_ANALYSIS),
        ("user-1", "recording-1", PayloadType.FEEDBACK),
    ]
    assert responses["transcript"]["data"] == documents[PayloadType.TRANSCRIPT]["data"]
    assert responses["analysis"]["data"] == documents[PayloadType.SPEECH_ANALYSIS]["data"]
    assert responses["feedback"]["data"] == {
        "feedback": "Try a shorter opening.",
        "schema_version": 2,
        "categories": {"pace": {"observation": "150 WPM.", "next_step": "Keep this pace."}},
        "moments": [{"id": "s1", "kind": "strength", "text": "hello"}],
        "metrics": {"words_per_minute": 150},
    }
    for response in responses.values():
        assert "producer" not in response


def test_artifact_route_rejects_unknown_type_without_reading_storage(monkeypatch):
    module = load_handler_module()
    monkeypatch.setattr(
        module,
        "payloads",
        lambda: SimpleNamespace(
            get_json_artifact=lambda *_: (_ for _ in ()).throw(
                AssertionError("storage must not be read")
            )
        ),
    )
    response = module.handler(
        authenticated_event(
            "GET /recordings/{recordingId}/artifacts/{artifactType}",
            path={"recordingId": "recording-1", "artifactType": "secrets"},
        ),
        None,
    )
    assert response["statusCode"] == 400


def test_artifact_route_hides_cross_owner_recordings(monkeypatch):
    module = load_handler_module()
    monkeypatch.setattr(
        module,
        "payloads",
        lambda: SimpleNamespace(
            get_json_artifact=lambda *_: (_ for _ in ()).throw(
                OwnershipViolationError("different owner")
            )
        ),
    )
    response = module.handler(
        authenticated_event(
            "GET /recordings/{recordingId}/artifacts/{artifactType}",
            path={"recordingId": "recording-1", "artifactType": "analysis"},
        ),
        None,
    )
    assert response["statusCode"] == 404


def test_trash_metadata_is_public_and_owner_scoped(monkeypatch):
    module = load_handler_module()
    item = {
        "user_id": "user-1", "recording_id": "r-1", "project_id": "p-1",
        "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z",
        "status": "DELETED", "revision": 4, "recovery_until": "2026-02-01T00:00:00Z",
        "deleted_at": "2026-01-02T00:00:00Z", "original_s3_key": "private",
    }
    def list_deleted(owner, **kwargs):
        assert owner == "user-1"
        assert kwargs == {"limit": 2, "cursor": "page"}
        return SimpleNamespace(items=[item], next_cursor="next")
    monkeypatch.setattr(module, "payloads", lambda: SimpleNamespace(recordings=SimpleNamespace(list_deleted=list_deleted)))
    result = module.handler(authenticated_event("GET /recordings/trash", query={"limit": "2", "cursor": "page"}), None)
    body = json.loads(result["body"])
    assert result["statusCode"] == 200
    assert body["items"][0]["recovery_until"] == item["recovery_until"]
    assert body["items"][0]["revision"] == 4
    assert "original_s3_key" not in body["items"][0]
    assert body["next_cursor"] == "next"

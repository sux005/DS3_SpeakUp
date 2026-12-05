"""Public-launch safety: quotas, emergency switch, presentation deletion, cross-user access.

These tests use moto so DynamoDB conditional writes and transactions behave
like the service. Install requirements-dev.txt to run them.
"""

from __future__ import annotations

from datetime import datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path

import boto3
import pytest

moto = pytest.importorskip("moto")

from src.aws_payload.config import PayloadConfig
from src.aws_payload.errors import (
    ExpensiveWorkPausedError,
    PayloadNotFoundError,
    QuotaExceededError,
    WriteConflictError,
)
from src.aws_payload.factory import AwsClientFactory
from src.aws_payload.keys import created_at_recording_id, owner_project_id
from src.aws_payload.models import RecordingStatus
from src.aws_payload.quotas import CONTROL_KEY, QuotaLimits, UsageQuotas
from src.aws_payload.repositories import InvalidTransitionError
from src.aws_payload.service import SpeakUpPayloadStore


REGION = "us-east-2"
BUCKET = "speakup-launch-test"


def _create_tables(db):
    def table(name, keys, attrs, **extra):
        return db.create_table(
            TableName=name,
            KeySchema=keys,
            AttributeDefinitions=attrs,
            BillingMode="PAY_PER_REQUEST",
            **extra,
        )

    s = lambda name: {"AttributeName": name, "AttributeType": "S"}
    table(
        "t-projects",
        [{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "project_id", "KeyType": "RANGE"}],
        [s("user_id"), s("project_id")],
    )
    table(
        "t-recordings",
        [{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "recording_id", "KeyType": "RANGE"}],
        [s("user_id"), s("recording_id"), s("owner_project_id"), s("created_at_recording_id")],
        GlobalSecondaryIndexes=[{
            "IndexName": "OwnerProjectCreatedAtIndex",
            "KeySchema": [
                {"AttributeName": "owner_project_id", "KeyType": "HASH"},
                {"AttributeName": "created_at_recording_id", "KeyType": "RANGE"},
            ],
            "Projection": {"ProjectionType": "ALL"},
        }],
    )
    table("t-admissions", [{"AttributeName": "user_id", "KeyType": "HASH"}], [s("user_id")])
    table("t-quotas", [{"AttributeName": "quota_key", "KeyType": "HASH"}], [s("quota_key")])


@pytest.fixture
def aws(monkeypatch):
    monkeypatch.setenv("AWS_DEFAULT_REGION", REGION)
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
    for name, value in {
        "QUOTA_PROCESSING_PER_USER_PER_DAY": "2",
        "QUOTA_PROCESSING_GLOBAL_PER_DAY": "3",
        "QUOTA_UPLOADS_PER_USER_PER_DAY": "3",
        "QUOTA_UPLOAD_BYTES_PER_USER_PER_DAY": "1000",
        "QUOTA_STREAMS_PER_USER_PER_DAY": "1",
        "QUOTA_STREAMS_GLOBAL_PER_DAY": "5",
        "EXPENSIVE_WORK_ADMISSION": "open",
    }.items():
        monkeypatch.setenv(name, value)
    with moto.mock_aws():
        db = boto3.resource("dynamodb", region_name=REGION)
        _create_tables(db)
        s3 = boto3.client("s3", region_name=REGION)
        s3.create_bucket(Bucket=BUCKET, CreateBucketConfiguration={"LocationConstraint": REGION})
        config = PayloadConfig(
            REGION, BUCKET, "t-projects", "t-recordings",
            workflow_admissions_table="t-admissions",
            enforce_workflow_admissions=True,
            max_active_workflows=10,
            usage_quotas_table="t-quotas",
        )
        factory = AwsClientFactory(config, dynamodb_resource=db, s3_client=s3)
        yield SpeakUpPayloadStore(config, factory=factory), db


def _uploaded(store, user, project, recording_id, *, status="UPLOADED", length=10):
    """Create a recording directly in a given lifecycle state."""

    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    item = {
        "user_id": user, "project_id": project, "recording_id": recording_id,
        "created_at": now, "updated_at": now, "status": status,
        "content_type": "audio/webm", "content_length": length,
        "original_s3_key": f"users/{user}/projects/{project}/recordings/{recording_id}/original.webm",
    }
    store.recordings._recordings.put_item(Item={
        **item,
        "owner_project_id": owner_project_id(user, project),
        "created_at_recording_id": created_at_recording_id(now, recording_id),
        "revision": 0,
        "schema_version": 1,
    })
    return item


def _admit(store, user, recording_id):
    current = store.recordings.get(user, recording_id)
    return store.transition_recording(
        user, recording_id, RecordingStatus.PROCESSING, expected_revision=int(current["revision"])
    )


def _counter(db, key, attribute):
    item = db.Table("t-quotas").get_item(Key={"quota_key": key}).get("Item") or {}
    return int(item.get(attribute, 0))


# -- quotas -----------------------------------------------------------------

def test_user_processing_quota_is_atomic_and_duplicates_do_not_count(aws):
    store, db = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    for index in range(4):
        _uploaded(store, "alice", "p1", f"r{index}")

    _admit(store, "alice", "r0")
    # A duplicate admission (repeated request / duplicate S3 event) loses the
    # optimistic-revision race and must not consume a second unit.
    with pytest.raises((WriteConflictError, InvalidTransitionError)):
        store.transition_recording("alice", "r0", RecordingStatus.PROCESSING, expected_revision=0)
    assert _counter(db, store.quotas.user_key("alice"), "processing") == 1

    _admit(store, "alice", "r1")
    with pytest.raises(QuotaExceededError) as refused:
        _admit(store, "alice", "r2")
    assert refused.value.scope == "user"
    # The refused recording was not changed and nothing was consumed.
    assert store.recordings.get("alice", "r2")["status"] == "UPLOADED"
    assert _counter(db, store.quotas.user_key("alice"), "processing") == 2


def test_concurrent_admissions_cannot_exceed_the_user_quota(aws):
    store, db = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    for index in range(8):
        _uploaded(store, "alice", "p1", f"c{index}")

    def attempt(index):
        try:
            _admit(store, "alice", f"c{index}")
            return "admitted"
        except QuotaExceededError:
            return "quota"
        except Exception as error:  # moto may surface transaction conflicts
            return type(error).__name__

    # moto evaluates conditions without item locking, so threads can race
    # inside the mock. Real DynamoDB applies a conditional update to one item
    # atomically; verify true concurrency in staging. Here, interleave the
    # admissions deterministically, including duplicates of the same recording.
    order = [0, 1, 0, 2, 1, 3, 4, 5, 6, 7]
    outcomes = [attempt(index) for index in order]
    assert outcomes.count("admitted") == 2
    assert _counter(db, store.quotas.user_key("alice"), "processing") == outcomes.count("admitted")
    processing = [
        index for index in range(8)
        if store.recordings.get("alice", f"c{index}")["status"] == "PROCESSING"
    ]
    assert len(processing) == outcomes.count("admitted")


def test_global_quota_stops_many_accounts(aws):
    store, _ = aws
    for user in ("u1", "u2", "u3", "u4"):
        store.create_project(user, project_id="p", project_title="Talk")
        _uploaded(store, user, "p", "r")
    for user in ("u1", "u2", "u3"):
        _admit(store, user, "r")
    with pytest.raises(QuotaExceededError) as refused:
        _admit(store, "u4", "r")
    assert refused.value.scope == "global"


def test_runtime_emergency_switch_refuses_new_work_but_keeps_reads(aws):
    store, db = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    _uploaded(store, "alice", "p1", "r1")
    _uploaded(store, "alice", "p1", "done", status="COMPLETE")
    db.Table("t-quotas").put_item(Item={"quota_key": CONTROL_KEY, "paused": True})

    with pytest.raises(ExpensiveWorkPausedError):
        _admit(store, "alice", "r1")
    with pytest.raises(ExpensiveWorkPausedError):
        store.quotas.reserve_stream("alice")
    assert _counter(db, store.quotas.user_key("alice"), "processing") == 0
    # Existing results remain readable.
    assert store.get_recording("alice", "done").status is RecordingStatus.COMPLETE

    db.Table("t-quotas").put_item(Item={"quota_key": CONTROL_KEY, "paused": False})
    _admit(store, "alice", "r1")


def test_zero_limit_disables_streaming_without_writing(aws):
    _, db = aws
    quotas = UsageQuotas(db.Table("t-quotas"), QuotaLimits(streams_per_user_per_day=0))
    with pytest.raises(QuotaExceededError):
        quotas.reserve_stream("alice")
    assert db.Table("t-quotas").scan()["Items"] == []


def test_stream_quota_is_per_user_per_day(aws):
    store, _ = aws
    store.quotas.reserve_stream("alice")
    with pytest.raises(QuotaExceededError):
        store.quotas.reserve_stream("alice")
    store.quotas.reserve_stream("bob")


def test_upload_reservations_count_once_per_idempotent_request(aws):
    store, db = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    sha = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="
    first, _ = store.reserve_upload(
        "alice", "p1", "audio/webm", idempotency_key="k1", source_sha256=sha, content_length=400
    )
    replay, _ = store.reserve_upload(
        "alice", "p1", "audio/webm", idempotency_key="k1", source_sha256=sha, content_length=400
    )
    assert replay.recording_id == first.recording_id
    key = store.quotas.user_key("alice")
    assert _counter(db, key, "uploads") == 1
    assert _counter(db, key, "upload_bytes") == 400

    store.reserve_upload("alice", "p1", "audio/webm", idempotency_key="k2", source_sha256=sha, content_length=500)
    with pytest.raises(QuotaExceededError) as refused:
        # 400 + 500 + 200 bytes exceeds the 1000-byte daily allowance.
        store.reserve_upload("alice", "p1", "audio/webm", idempotency_key="k3", source_sha256=sha, content_length=200)
    assert refused.value.resource == "uploads"


# -- presentation deletion --------------------------------------------------

def test_presentation_delete_trashes_attempts_and_restore_is_exact(aws):
    store, _ = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    _uploaded(store, "alice", "p1", "kept", status="COMPLETE")
    _uploaded(store, "alice", "p1", "failed", status="FAILED")
    _uploaded(store, "alice", "p1", "earlier", status="COMPLETE")
    store.soft_delete("alice", "earlier", expected_revision=0)  # already in Trash

    result = store.delete_project("alice", "p1")
    assert result["trashed_recordings"] == 2
    with pytest.raises(PayloadNotFoundError):
        store.get_project("alice", "p1")
    assert [p.project_id for p in store.list_projects("alice").items] == []
    deleted = store.recordings.get("alice", "kept", include_deleted=True)
    assert deleted["status"] == "DELETED" and deleted["status_before_delete"] == "COMPLETE"
    assert store.projects.get("alice", "p1", include_deleted=True)["purge_after"] > 0

    # Repeating the delete is harmless.
    assert store.delete_project("alice", "p1")["trashed_recordings"] == 0

    restored = store.restore_project("alice", "p1")
    assert restored["restored_recordings"] == 2
    assert store.get_project("alice", "p1").project_id == "p1"
    assert "purge_after" not in store.projects.get("alice", "p1")
    assert store.get_recording("alice", "kept").status is RecordingStatus.COMPLETE
    assert store.get_recording("alice", "failed").status is RecordingStatus.FAILED
    # The attempt trashed before the presentation stays in Trash.
    assert store.recordings.get("alice", "earlier", include_deleted=True)["status"] == "DELETED"


def test_presentation_with_zero_attempts_can_be_deleted_and_restored(aws):
    store, _ = aws
    store.create_project("alice", project_id="empty", project_title="Never recorded")
    assert store.delete_project("alice", "empty")["trashed_recordings"] == 0
    assert [p["project_id"] for p in store.list_deleted_projects("alice").items] == ["empty"]
    store.restore_project("alice", "empty")
    assert store.get_project("alice", "empty").project_title == "Never recorded"


def test_presentation_delete_is_refused_while_processing(aws):
    store, _ = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    _uploaded(store, "alice", "p1", "busy", status="TRANSCRIBING")
    _uploaded(store, "alice", "p1", "done", status="COMPLETE")
    with pytest.raises(InvalidTransitionError):
        store.delete_project("alice", "p1")
    # Nothing was hidden or trashed.
    assert store.get_project("alice", "p1")
    assert store.get_recording("alice", "done").status is RecordingStatus.COMPLETE


def test_deleted_presentation_blocks_new_uploads_and_workflow_admission(aws):
    store, db = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    store.projects.soft_delete(
        "alice", "p1", deleted_at="2026-12-04T00:00:00.000Z",
        recovery_until="2027-01-03T00:00:00.000Z", purge_after_epoch=1,
    )
    # An upload that was already UPLOADED cannot start processing, so a
    # workflow can never recreate results inside the deleted presentation.
    _uploaded(store, "alice", "p1", "late")
    with pytest.raises(InvalidTransitionError):
        _admit(store, "alice", "late")
    assert _counter(db, store.quotas.user_key("alice"), "processing") == 0
    with pytest.raises(PayloadNotFoundError):
        store.reserve_upload(
            "alice", "p1", "audio/webm", idempotency_key="k1",
            source_sha256="47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=", content_length=10,
        )


def test_restoring_one_attempt_restores_its_presentation(aws):
    store, _ = aws
    store.create_project("alice", project_id="p1", project_title="Talk")
    _uploaded(store, "alice", "p1", "one", status="COMPLETE")
    store.delete_project("alice", "p1")
    item = store.recordings.get("alice", "one", include_deleted=True)
    store.recover("alice", "one", expected_revision=int(item["revision"]))
    assert store.get_project("alice", "p1")
    assert store.get_recording("alice", "one").status is RecordingStatus.COMPLETE


def test_other_users_cannot_delete_restore_or_read_a_presentation(aws):
    store, _ = aws
    store.create_project("alice", project_id="p1", project_title="Private")
    _uploaded(store, "alice", "p1", "r1", status="COMPLETE")
    with pytest.raises(PayloadNotFoundError):
        store.delete_project("mallory", "p1")
    with pytest.raises(PayloadNotFoundError):
        store.restore_project("mallory", "p1")
    with pytest.raises(PayloadNotFoundError):
        store.get_recording("mallory", "r1")
    store.delete_project("alice", "p1")
    assert store.list_deleted_projects("mallory").items == ()
    with pytest.raises(PayloadNotFoundError):
        store.restore_project("mallory", "p1")


# -- HTTP adapter -----------------------------------------------------------

def _api():
    path = Path("infra/lambda/api/index.py").resolve()
    spec = spec_from_file_location("speakup_api_launch_test", path)
    module = module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def _event(route, user, *, path=None, body="{}"):
    return {
        "routeKey": route, "body": body, "pathParameters": path or {},
        "queryStringParameters": None,
        "requestContext": {"requestId": "req-1", "authorizer": {"jwt": {"claims": {"sub": user}}}},
    }


def test_http_cross_user_requests_are_404_and_change_nothing(aws, monkeypatch):
    store, _ = aws
    api = _api()
    monkeypatch.setattr(api, "payloads", lambda: store)
    store.create_project("alice", project_id="p1", project_title="Private")
    _uploaded(store, "alice", "p1", "r1", status="COMPLETE")
    store.soft_delete("alice", "r1", expected_revision=0)
    _uploaded(store, "alice", "p1", "r2", status="COMPLETE")

    for route, path in (
        ("DELETE /projects/{projectId}", {"projectId": "p1"}),
        ("POST /projects/{projectId}/restore", {"projectId": "p1"}),
        ("GET /projects/{projectId}/recordings", {"projectId": "p1"}),
        ("GET /recordings/{recordingId}", {"recordingId": "r2"}),
        ("GET /recordings/{recordingId}/review", {"recordingId": "r2"}),
        ("GET /recordings/{recordingId}/download", {"recordingId": "r2"}),
        ("DELETE /recordings/{recordingId}", {"recordingId": "r2"}),
        ("POST /recordings/{recordingId}/restore", {"recordingId": "r1"}),
        ("POST /recordings/{recordingId}/process", {"recordingId": "r2"}),
        ("DELETE /recordings/{recordingId}/permanent", {"recordingId": "r1"}),
    ):
        response = api.handler(_event(route, "mallory", path=path, body=json.dumps({"confirmation": path.get("recordingId", "")})), None)
        assert response["statusCode"] == 404, route
    assert store.get_project("alice", "p1")
    assert store.get_recording("alice", "r2").status is RecordingStatus.COMPLETE
    assert store.recordings.get("alice", "r1", include_deleted=True)["status"] == "DELETED"


def test_http_presentation_delete_and_restore_round_trip(aws, monkeypatch):
    store, _ = aws
    api = _api()
    monkeypatch.setattr(api, "payloads", lambda: store)
    store.create_project("alice", project_id="p1", project_title="<b>Talk</b>")
    _uploaded(store, "alice", "p1", "r1", status="COMPLETE")

    deleted = api.handler(_event("DELETE /projects/{projectId}", "alice", path={"projectId": "p1"}), None)
    assert deleted["statusCode"] == 200
    body = json.loads(deleted["body"])
    assert body["trashed_recordings"] == 1 and body["project"]["recovery_until"]
    assert "purge_after" not in body["project"]

    trash = json.loads(api.handler(_event("GET /projects/trash", "alice"), None)["body"])
    assert [item["project_id"] for item in trash["items"]] == ["p1"]

    restored = api.handler(_event("POST /projects/{projectId}/restore", "alice", path={"projectId": "p1"}), None)
    assert restored["statusCode"] == 200
    assert json.loads(restored["body"])["restored_recordings"] == 1


def test_http_quota_and_pause_responses_are_stable_and_leak_no_counts(aws, monkeypatch):
    store, db = aws
    api = _api()
    monkeypatch.setattr(api, "payloads", lambda: store)
    monkeypatch.setattr(api, "_streaming_session", lambda: {"websocket_url": "wss://x", "session_id": "s"})

    assert api.handler(_event("POST /transcription-streams", "alice"), None)["statusCode"] == 201
    refused = api.handler(_event("POST /transcription-streams", "alice"), None)
    assert refused["statusCode"] == 429
    body = json.loads(refused["body"])
    assert body["code"] == "DAILY_LIMIT_REACHED" and body["scope"] == "user"
    assert "1" not in body["message"]

    db.Table("t-quotas").put_item(Item={"quota_key": CONTROL_KEY, "paused": True})
    paused = api.handler(_event("POST /transcription-streams", "bob"), None)
    assert paused["statusCode"] == 503
    assert json.loads(paused["body"])["code"] == "ANALYSIS_PAUSED"

    limits = json.loads(api.handler(_event("GET /account/limits", "alice"), None)["body"])
    assert limits["paused"] is True
    assert "global" not in json.dumps(limits)


def test_upload_trigger_ignores_deleted_recordings_instead_of_retrying(aws, monkeypatch):
    store, _ = aws
    api = _api()
    monkeypatch.setattr(api, "payloads", lambda: store)
    monkeypatch.setenv("DATA_BUCKET", BUCKET)
    store.create_project("alice", project_id="p1", project_title="Talk")
    _uploaded(store, "alice", "p1", "gone", status="COMPLETE")
    store.soft_delete("alice", "gone", expected_revision=0)
    event = {
        "id": "evt-1", "source": "aws.s3", "detail-type": "Object Created",
        "detail": {
            "bucket": {"name": BUCKET},
            "object": {"key": "users/alice/projects/p1/recordings/gone/original.webm"},
        },
    }
    assert api.upload_handler(event, None) == {"status_code": 404}

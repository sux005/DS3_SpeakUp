"""Selective cross-service emulator tests; install requirements-dev.txt to run."""

import boto3
import pytest


moto = pytest.importorskip("moto")

from src.aws_payload.config import PayloadConfig
from src.aws_payload.s3_store import S3PayloadStore


@moto.mock_aws
def test_permanent_purge_removes_all_versions_and_delete_markers():
    client = boto3.client("s3", region_name="us-east-2")
    client.create_bucket(
        Bucket="speakup-moto-private",
        CreateBucketConfiguration={"LocationConstraint": "us-east-2"},
    )
    client.put_bucket_versioning(
        Bucket="speakup-moto-private",
        VersioningConfiguration={"Status": "Enabled"},
    )
    key = "users/user-1/projects/project-1/recordings/recording-1/original.wav"
    client.put_object(Bucket="speakup-moto-private", Key=key, Body=b"one")
    client.put_object(Bucket="speakup-moto-private", Key=key, Body=b"two")
    client.delete_object(Bucket="speakup-moto-private", Key=key)
    store = S3PayloadStore(
        PayloadConfig(
            "us-east-2",
            "speakup-moto-private",
            "speakup-moto-projects",
            "speakup-moto-recordings",
        ),
        client,
    )
    assert store.purge_recording("user-1", "project-1", "recording-1") == 3
    versions = client.list_object_versions(
        Bucket="speakup-moto-private",
        Prefix="users/user-1/projects/project-1/recordings/recording-1/",
    )
    assert not versions.get("Versions")
    assert not versions.get("DeleteMarkers")

@moto.mock_aws
def test_trash_paginates_one_owner_and_rejects_foreign_cursor():
    from src.aws_payload.repositories import RecordingRepository, InvalidCursorError
    db = boto3.resource("dynamodb", region_name="us-east-2")
    table = db.create_table(
        TableName="trash-recordings",
        KeySchema=[{"AttributeName": "user_id", "KeyType": "HASH"}, {"AttributeName": "recording_id", "KeyType": "RANGE"}],
        AttributeDefinitions=[{"AttributeName": "user_id", "AttributeType": "S"}, {"AttributeName": "recording_id", "AttributeType": "S"}],
        BillingMode="PAY_PER_REQUEST",
    )
    for owner in ("owner-a", "owner-b"):
        for i, status in enumerate(("COMPLETE", "DELETED", "PURGE_PENDING")):
            table.put_item(Item={"user_id": owner, "recording_id": str(i), "status": status})
    repo = RecordingRepository(table, table)
    first = repo.list_deleted("owner-a", limit=1)
    assert first.items == ()  # Filtered pages may be empty and still have a cursor.
    assert first.next_cursor
    second = repo.list_deleted("owner-a", limit=1, cursor=first.next_cursor)
    assert second.items[0]["status"] == "DELETED"
    with pytest.raises(InvalidCursorError):
        repo.list_deleted("owner-b", cursor=first.next_cursor)
    final = repo.list_deleted("owner-a", limit=1, cursor=second.next_cursor)
    assert final.items[0]["status"] == "PURGE_PENDING"
    assert not final.next_cursor

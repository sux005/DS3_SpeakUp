"""Persistent usage quotas and the emergency switch for paid work.

Every action that starts paid AWS work (audio preparation, Amazon Transcribe,
Bedrock, live Transcribe streaming) or creates stored bytes is admitted against
counters in one DynamoDB table:

* ``user#<user_id>#<UTC day>`` holds one owner's daily counters.
* ``global#<UTC day>`` holds service-wide daily counters, because attackers
  can create many accounts.
* ``control`` holds the runtime emergency switch (``paused = true``).

Counters are reserved with conditional ``ADD`` updates inside the same
DynamoDB transaction as the state change they pay for. A request that loses an
optimistic-revision race, or an idempotent replay, cancels the whole
transaction, so it consumes nothing. Concurrent requests cannot exceed a limit
because DynamoDB evaluates every condition atomically.

Counters are never refunded: a failed workflow has already incurred its cost.
Items expire through the table's TTL attribute a few days after their day.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import os
from typing import Any

from src.aws_payload.errors import (
    ExpensiveWorkPausedError,
    PayloadConfigurationError,
    QuotaExceededError,
)


ADMISSION_OPEN = "open"
ADMISSION_PAUSED = "paused"
CONTROL_KEY = "control"
# Keep each daily item for three days after its day so operators can inspect
# recent usage; TTL deletion is lazy and costs nothing.
COUNTER_RETENTION_DAYS = 3

PROCESSING = "processing"
UPLOADS = "uploads"
UPLOAD_BYTES = "upload_bytes"
STREAMS = "streams"


def _integer(environment: Mapping[str, str], name: str, default: int, maximum: int) -> int:
    raw = environment.get(name)
    try:
        value = default if raw is None or not raw.strip() else int(raw)
    except ValueError as error:
        raise PayloadConfigurationError(f"{name} must be an integer") from error
    if not 0 <= value <= maximum:
        raise PayloadConfigurationError(f"{name} must be between 0 and {maximum}")
    return value


@dataclass(frozen=True)
class QuotaLimits:
    """Daily admission limits. Zero disables the action entirely.

    Defaults are deliberately conservative for a public student project; the
    CloudFormation parameters of the same names override them.
    """

    processing_per_user_per_day: int = 8
    processing_global_per_day: int = 100
    uploads_per_user_per_day: int = 20
    upload_bytes_per_user_per_day: int = 524_288_000
    streams_per_user_per_day: int = 0
    streams_global_per_day: int = 0

    @classmethod
    def from_environment(cls, environment: Mapping[str, str] | None = None) -> "QuotaLimits":
        """Read limits from Lambda environment variables."""

        values = os.environ if environment is None else environment
        return cls(
            processing_per_user_per_day=_integer(values, "QUOTA_PROCESSING_PER_USER_PER_DAY", 8, 10_000),
            processing_global_per_day=_integer(values, "QUOTA_PROCESSING_GLOBAL_PER_DAY", 100, 1_000_000),
            uploads_per_user_per_day=_integer(values, "QUOTA_UPLOADS_PER_USER_PER_DAY", 20, 10_000),
            upload_bytes_per_user_per_day=_integer(
                values, "QUOTA_UPLOAD_BYTES_PER_USER_PER_DAY", 524_288_000, 1_099_511_627_776
            ),
            streams_per_user_per_day=_integer(values, "QUOTA_STREAMS_PER_USER_PER_DAY", 0, 10_000),
            streams_global_per_day=_integer(values, "QUOTA_STREAMS_GLOBAL_PER_DAY", 0, 1_000_000),
        )


def admission_mode_from_environment(environment: Mapping[str, str] | None = None) -> str:
    """Return the deploy-time admission mode, ``open`` or ``paused``."""

    values = os.environ if environment is None else environment
    mode = (values.get("EXPENSIVE_WORK_ADMISSION") or ADMISSION_OPEN).strip().lower()
    if mode not in {ADMISSION_OPEN, ADMISSION_PAUSED}:
        raise PayloadConfigurationError("EXPENSIVE_WORK_ADMISSION must be open or paused")
    return mode


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class UsageQuotas:
    """Build and evaluate atomic quota reservations against one table."""

    def __init__(
        self,
        table: Any,
        limits: QuotaLimits | None = None,
        *,
        admission_mode: str = ADMISSION_OPEN,
        client: Any | None = None,
        clock: Callable[[], datetime] = _utc_now,
    ) -> None:
        if admission_mode not in {ADMISSION_OPEN, ADMISSION_PAUSED}:
            raise PayloadConfigurationError("admission_mode must be open or paused")
        self._table = table
        self._client = client or table.meta.client
        self.limits = limits or QuotaLimits()
        self.admission_mode = admission_mode
        self._clock = clock

    @property
    def table_name(self) -> str:
        """Name of the DynamoDB table holding counters and the control item."""
        return str(self._table.name)

    # -- keys -------------------------------------------------------------
    def _day(self) -> datetime:
        return self._clock().astimezone(timezone.utc)

    def user_key(self, user_id: str) -> str:
        """Return today's counter key for one owner."""
        return f"user#{user_id}#{self._day():%Y-%m-%d}"

    def global_key(self) -> str:
        """Return today's service-wide counter key."""
        return f"global#{self._day():%Y-%m-%d}"

    def _expires_at(self) -> int:
        day = self._day().replace(hour=0, minute=0, second=0, microsecond=0)
        return int((day + timedelta(days=1 + COUNTER_RETENTION_DAYS)).timestamp())

    # -- emergency switch -------------------------------------------------
    def paused(self) -> bool:
        """Return True when either the deploy-time mode or the runtime switch pauses work."""

        if self.admission_mode == ADMISSION_PAUSED:
            return True
        item = self._table.get_item(Key={"quota_key": CONTROL_KEY}, ConsistentRead=True).get("Item")
        return bool(item and item.get("paused") is True)

    def ensure_open(self) -> None:
        """Raise ``ExpensiveWorkPausedError`` if new paid work is paused."""

        if self.paused():
            raise ExpensiveWorkPausedError("new analysis is paused")

    def _control_check(self) -> dict[str, Any]:
        """Transaction item that fails if the runtime switch is set."""

        return {
            "ConditionCheck": {
                "TableName": self.table_name,
                "Key": {"quota_key": CONTROL_KEY},
                "ConditionExpression": "attribute_not_exists(paused) OR paused = :false",
                "ExpressionAttributeValues": {":false": False},
            }
        }

    # -- reservations -----------------------------------------------------
    def _counter(self, key: str, attribute: str, amount: int, limit: int, scope: str) -> dict[str, Any]:
        return self._counters(key, ((attribute, amount, limit),), scope)

    def _counters(
        self, key: str, counters: tuple[tuple[str, int, int], ...], scope: str
    ) -> dict[str, Any]:
        """One conditional update reserving several counters on one item.

        DynamoDB allows only one operation per item in a transaction, so
        counters sharing a key must be reserved together.
        """

        names: dict[str, str] = {}
        values: dict[str, Any] = {":ttl": self._expires_at()}
        adds: list[str] = []
        conditions: list[str] = []
        for index, (attribute, amount, limit) in enumerate(counters):
            if limit < amount:
                # A zero limit disables the action; never build a condition that
                # would pass on an absent attribute.
                raise QuotaExceededError(
                    f"daily {attribute.replace('_', ' ')} limit reached",
                    scope=scope,
                    resource=counters[0][0],
                )
            names[f"#c{index}"] = attribute
            values[f":a{index}"] = amount
            values[f":r{index}"] = limit - amount
            adds.append(f"#c{index} :a{index}")
            conditions.append(f"(attribute_not_exists(#c{index}) OR #c{index} <= :r{index})")
        return {
            "Update": {
                "TableName": self.table_name,
                "Key": {"quota_key": key},
                "UpdateExpression": "ADD " + ", ".join(adds) + " SET expires_at = if_not_exists(expires_at, :ttl)",
                "ConditionExpression": " AND ".join(conditions),
                "ExpressionAttributeNames": names,
                "ExpressionAttributeValues": values,
            }
        }

    def processing_items(self, user_id: str) -> list[dict[str, Any]]:
        """Transaction items admitting one workflow: switch, user and global counters."""

        if self.admission_mode == ADMISSION_PAUSED:
            raise ExpensiveWorkPausedError("new analysis is paused")
        return [
            self._control_check(),
            self._counter(self.user_key(user_id), PROCESSING, 1, self.limits.processing_per_user_per_day, "user"),
            self._counter(self.global_key(), PROCESSING, 1, self.limits.processing_global_per_day, "global"),
        ]

    def upload_items(self, user_id: str, content_length: int) -> list[dict[str, Any]]:
        """Transaction items admitting one upload reservation of ``content_length`` bytes."""

        if self.admission_mode == ADMISSION_PAUSED:
            raise ExpensiveWorkPausedError("new uploads are paused")
        return [
            self._control_check(),
            self._counters(
                self.user_key(user_id),
                (
                    (UPLOADS, 1, self.limits.uploads_per_user_per_day),
                    (UPLOAD_BYTES, max(0, int(content_length)), self.limits.upload_bytes_per_user_per_day),
                ),
                "user",
            ),
        ]

    def describe_failure(self, items: list[dict[str, Any]], reasons: list[Any]) -> Exception | None:
        """Map transaction cancellation reasons for ``items`` to a domain error.

        ``reasons`` must be aligned with ``items``. Returns None when no quota
        item failed its condition.
        """

        for item, reason in zip(items, reasons):
            if not isinstance(reason, Mapping) or reason.get("Code") != "ConditionalCheckFailed":
                continue
            if "ConditionCheck" in item:
                return ExpensiveWorkPausedError("new analysis is paused")
            update = item["Update"]
            attribute = update["ExpressionAttributeNames"]["#c0"]
            scope = "global" if str(update["Key"]["quota_key"]).startswith("global#") else "user"
            return QuotaExceededError(
                f"daily {attribute.replace('_', ' ')} limit reached", scope=scope, resource=attribute
            )
        return None

    def reserve_stream(self, user_id: str) -> None:
        """Atomically reserve one live-transcription session for today."""

        if self.admission_mode == ADMISSION_PAUSED:
            raise ExpensiveWorkPausedError("live transcription is paused")
        items = [
            self._control_check(),
            self._counter(self.user_key(user_id), STREAMS, 1, self.limits.streams_per_user_per_day, "user"),
            self._counter(self.global_key(), STREAMS, 1, self.limits.streams_global_per_day, "global"),
        ]
        try:
            self._client.transact_write_items(TransactItems=items)
        except Exception as exc:
            response = getattr(exc, "response", {}) or {}
            if response.get("Error", {}).get("Code") != "TransactionCanceledException":
                raise
            failure = self.describe_failure(items, list(response.get("CancellationReasons", [])))
            if failure is None:
                raise
            raise failure from exc

    # -- reporting --------------------------------------------------------
    def snapshot(self, user_id: str) -> dict[str, int | bool]:
        """Return today's usage and limits for one owner (no global counts)."""

        item = self._table.get_item(Key={"quota_key": self.user_key(user_id)}, ConsistentRead=True).get("Item") or {}
        global_item = self._table.get_item(Key={"quota_key": self.global_key()}, ConsistentRead=True).get("Item") or {}
        used = int(item.get(PROCESSING, 0))
        global_used = int(global_item.get(PROCESSING, 0))
        return {
            "paused": self.paused(),
            "daily_analyses_used": used,
            "daily_analyses_limit": self.limits.processing_per_user_per_day,
            "daily_analyses_remaining": max(0, self.limits.processing_per_user_per_day - used),
            "service_capacity_available": global_used < self.limits.processing_global_per_day,
            "daily_uploads_used": int(item.get(UPLOADS, 0)),
            "daily_uploads_limit": self.limits.uploads_per_user_per_day,
            "daily_upload_bytes_limit": self.limits.upload_bytes_per_user_per_day,
            "live_transcription_available": self.limits.streams_per_user_per_day > 0
            and self.limits.streams_global_per_day > 0,
        }

    def ensure_processing_capacity(self, user_id: str) -> None:
        """Advisory pre-check before accepting an upload that will need processing.

        This read is not a reservation; the atomic check happens when the
        workflow is admitted. It prevents users from uploading audio that
        cannot be analysed today.
        """

        self.ensure_open()
        snap = self.snapshot(user_id)
        if not snap["daily_analyses_remaining"]:
            raise QuotaExceededError("daily processing limit reached", scope="user", resource=PROCESSING)
        if not snap["service_capacity_available"]:
            raise QuotaExceededError("daily processing limit reached", scope="global", resource=PROCESSING)

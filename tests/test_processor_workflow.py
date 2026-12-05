"""Unit coverage for processor Lambda actions and replay-safe outcomes."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from boto3.dynamodb.types import TypeSerializer
from botocore.exceptions import ClientError, EndpointConnectionError

from src.aws_payload.models import PayloadType, RecordingStatus
from src.aws_payload.keys import artifact_key
from src.aws_payload.errors import WriteConflictError


PROCESSOR_PATH = Path(__file__).resolve().parents[1] / "infra/lambda/processor/index.py"


def coaching_response(*, segment_id=None):
    answer = {
        "overview": "Clear opening; slow down before the main point.",
        "categories": {
            name: {"observation": f"Measured {name} needs attention.",
                   "next_step": f"Practice one {name} change on the next take."}
            for name in ("general", "pace", "fillers", "pauses")
        },
        "moments": ([{"segment_id": segment_id, "kind": "improve",
                     "observation": "The opening moves past the main point.",
                     "next_step": "Pause after the first sentence."}] if segment_id else []),
    }
    return {
        "output": {"message": {"content": [{"text": json.dumps(answer)}]}},
        "stopReason": "end_turn",
        "usage": {"inputTokens": 40, "outputTokens": 3, "totalTokens": 43},
    }


def load_processor(monkeypatch):
    for key, value in {
        "AWS_DEFAULT_REGION": "us-east-2",
        "AWS_ACCESS_KEY_ID": "test",
        "AWS_SECRET_ACCESS_KEY": "test",
        "ENVIRONMENT": "test",
        "BEDROCK_MODEL_ID": "model-test",
        "BEDROCK_INFERENCE_MODE": "converse",
        "ENABLE_BEDROCK_FEEDBACK": "true",
    }.items():
        monkeypatch.setenv(key, value)
    spec = importlib.util.spec_from_file_location("speakup_processor_test", PROCESSOR_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_processor_artifact_versions_follow_deployed_archive(monkeypatch):
    monkeypatch.setenv("PROCESSOR_BUILD_ID", "deployments/processor-a.zip")
    first = load_processor(monkeypatch)
    monkeypatch.setenv("PROCESSOR_BUILD_ID", "deployments/processor-b.zip")
    second = load_processor(monkeypatch)
    assert first.TRANSCRIBE_VERSION != second.TRANSCRIBE_VERSION
    assert first.TRANSCRIPT_VERSION != second.TRANSCRIPT_VERSION
    assert first.FEEDBACK_VERSION != second.FEEDBACK_VERSION


class FakeStore:
    def __init__(self, *, status=RecordingStatus.PROCESSING, transcript=None, feedback_ref=None):
        self.config = SimpleNamespace(data_bucket="bucket", max_transcript_payload_bytes=100_000)
        self.recording = SimpleNamespace(
            user_id="user-1",
            project_id="project-1",
            recording_id="recording-1",
            original_s3_key="users/user-1/projects/project-1/recordings/recording-1/original.wav",
            diagnostic_audio_s3_key=None,
            status=status,
            revision=3,
            execution_arn="arn:execution:test",
            transcription_job_name=None,
            raw_transcript_s3_key=None,
            summary_metrics=(
                {"rubric_version": "2026-10-31", "word_count": 2}
                if status in (RecordingStatus.ANALYZED, RecordingStatus.COMPLETE)
                else {}
            ),
            payload_refs=(
                {PayloadType.FEEDBACK.value: feedback_ref} if feedback_ref else {}
            ),
        )
        self.transcript = transcript or {"data": {"text": "hello world"}}
        self.stream_bytes = b"{}"
        self.transitions = []
        self.artifacts = []
        self.reconciled = None
        self.missing_artifacts = set()

        self.objects = SimpleNamespace(open_stream=self.open_stream, find_json=self.find_json)

    def find_json(self, *args, **kwargs):
        payload_type = kwargs["payload_type"]
        if payload_type in self.missing_artifacts:
            return None
        reference = self.recording.payload_refs.get(payload_type.value)
        return SimpleNamespace(key=reference["key"]) if reference else None

    def get_recording(self, user_id, recording_id):
        return self.recording

    def transition_recording(self, user_id, recording_id, status, *, expected_revision, updates=None):
        self.transitions.append((status, expected_revision, updates or {}))
        self.recording.status = status
        self.recording.revision += 1
        for key, value in (updates or {}).items():
            setattr(self.recording, key, value)
        return self.recording

    def open_stream(self, reference):
        class Body:
            def __init__(self, value):
                self.value = value

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self, size=-1):
                return self.value[:size]

        return Body(self.stream_bytes)

    def put_json_artifact(self, *args, **kwargs):
        self.artifacts.append(kwargs)
        key = artifact_key(args[0], "project-1", args[1], producer=kwargs["producer"],
                           producer_version=kwargs["producer_version"],
                           artifact_name=kwargs["artifact_name"], content_type="application/json")
        raw = {"key": key, "user_id": args[0], "project_id": "project-1", "recording_id": args[1],
               "payload_type": kwargs["payload_type"].value, "producer": kwargs["producer"],
               "producer_version": kwargs["producer_version"]}
        reference = SimpleNamespace(key=key, as_dict=lambda: raw)
        self.recording.payload_refs[kwargs["payload_type"].value] = raw
        self.recording.revision += 1
        return self.recording, reference

    def reconcile_json_artifact(self, *args, **kwargs):
        return self.reconciled

    def get_json_artifact(self, *args, **kwargs):
        return self.transcript


def event(action, **extra):
    return {
        "action": action,
        "user_id": "user-1",
        "project_id": "project-1",
        "recording_id": "recording-1",
        "execution_arn": "arn:execution:test",
        "audio_s3_key": "users/user-1/projects/project-1/recordings/recording-1/original.wav",
        **extra,
    }


@pytest.mark.parametrize("action", ["start", "status", "analyze", "feedback"])
def test_rejects_workflow_event_for_another_project_before_side_effects(monkeypatch, action):
    module = load_processor(monkeypatch)
    store = FakeStore()
    module.payloads = lambda: store
    with pytest.raises(ValueError, match="scope"):
        module.handler(event(action, project_id="project-2"), None)
    assert store.transitions == []
    assert store.artifacts == []


def test_rejects_wrong_prepared_audio_key_before_transcribe(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    store.recording.diagnostic_audio_s3_key = "users/user-1/projects/project-1/recordings/recording-1/diagnostic.wav"
    module.payloads = lambda: store
    with pytest.raises(ValueError, match="scope"):
        module.handler(event("start", audio_s3_key="users/user-1/projects/project-1/recordings/recording-1/other.wav"), None)


def test_status_returns_transcribe_state_and_failure_reason(monkeypatch):
    module = load_processor(monkeypatch)
    module.payloads = lambda: FakeStore()
    module.TRANSCRIBE = SimpleNamespace(
        get_transcription_job=lambda **kwargs: {
            "TranscriptionJob": {
                "TranscriptionJobStatus": "FAILED",
                "FailureReason": "codec error",
            }
        }
    )

    result = module.handler(event("status", transcription_job_name="job-1", transcript_s3_key="raw.json"), None)

    assert result["transcribe_status"] == "FAILED"
    assert result["failure_reason"] == "codec error"
    assert result["error"] == "codec error"


def test_completed_transcription_does_not_emit_failure_error(monkeypatch):
    module = load_processor(monkeypatch)
    module.payloads = lambda: FakeStore()
    module.TRANSCRIBE = SimpleNamespace(
        get_transcription_job=lambda **kwargs: {
            "TranscriptionJob": {"TranscriptionJobStatus": "COMPLETED"}
        }
    )

    result = module.handler(
        event("status", transcription_job_name="job-1", transcript_s3_key="raw.json"),
        None,
    )

    assert result["transcribe_status"] == "COMPLETED"
    assert result["failure_reason"] == ""
    assert result["error"] == ""


def test_status_reaches_poll_limit_and_allows_completion_on_final_poll(monkeypatch):
    module = load_processor(monkeypatch)
    module.payloads = lambda: FakeStore()
    current = {"TranscriptionJobStatus": "IN_PROGRESS"}
    module.TRANSCRIBE = SimpleNamespace(
        get_transcription_job=lambda **kwargs: {"TranscriptionJob": current}
    )
    poll_event = event("status", transcription_job_name="job-1", poll_attempts=79)

    timed_out = module.handler(poll_event, None)
    assert timed_out["poll_attempts"] == 80
    assert timed_out["error"] == "Transcription polling limit exceeded"

    current["TranscriptionJobStatus"] = "COMPLETED"
    completed = module.handler(poll_event, None)
    assert completed["poll_attempts"] == 80
    assert completed["transcribe_status"] == "COMPLETED"


def test_start_uses_prepared_wav_for_browser_webm_original(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.PROCESSING)
    store.config.data_bucket = "bucket"
    module.payloads = lambda: store
    calls = []
    module.TRANSCRIBE = SimpleNamespace(
        start_transcription_job=lambda **kwargs: calls.append(kwargs)
    )
    browser_event = event(
        "start",
        original_audio_s3_key="users/user-1/projects/project-1/recordings/recording-1/original.webm",
        audio_s3_key="users/user-1/projects/project-1/recordings/recording-1/artifacts/audio-prep/1.1.0/diagnostic.wav",
    )
    store.recording.diagnostic_audio_s3_key = browser_event["audio_s3_key"]

    result = module.handler(browser_event, None)

    assert calls[0]["MediaFormat"] == "wav"
    assert result["transcription_job_name"].startswith("test-recording-1-")
    assert result["transcription_job_name"].endswith("-raw-v1")


def test_start_replay_reuses_the_same_transcribe_job_name(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.PROCESSING)
    module.payloads = lambda: store
    calls = []
    module.TRANSCRIBE = SimpleNamespace(
        start_transcription_job=lambda **kwargs: calls.append(kwargs)
    )
    first = module.handler(event("start"), None)
    second = module.handler(event("start"), None)

    assert first["transcription_job_name"] == second["transcription_job_name"]
    assert len(calls) == 1


def test_start_recovers_when_successful_aws_call_loses_response(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.PROCESSING)
    module.payloads = lambda: store
    calls = []

    def start(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            raise EndpointConnectionError(endpoint_url="https://transcribe.test")
        raise ClientError({"Error": {"Code": "ConflictException", "Message": "exists"}},
                          "StartTranscriptionJob")

    module.TRANSCRIBE = SimpleNamespace(
        start_transcription_job=start,
        get_transcription_job=lambda **kwargs: {"TranscriptionJob": {
            "Media": calls[0]["Media"], "MediaFormat": "wav",
        }},
    )
    with pytest.raises(EndpointConnectionError):
        module.handler(event("start"), None)

    result = module.handler(event("start"), None)

    assert len(calls) == 2
    assert calls[0]["TranscriptionJobName"] == calls[1]["TranscriptionJobName"]
    assert result["transcription_job_name"] == calls[0]["TranscriptionJobName"]
    assert store.recording.status is RecordingStatus.TRANSCRIBING


def test_start_rejects_conflicting_job_media(monkeypatch):
    module = load_processor(monkeypatch)
    module.payloads = lambda: FakeStore()
    module.TRANSCRIBE = SimpleNamespace(
        start_transcription_job=lambda **kwargs: (_ for _ in ()).throw(
            ClientError({"Error": {"Code": "ConflictException"}}, "StartTranscriptionJob")
        ),
        get_transcription_job=lambda **kwargs: {"TranscriptionJob": {
            "Media": {"MediaFileUri": "s3://other/file.wav"}, "MediaFormat": "wav"
        }},
    )
    with pytest.raises(ValueError, match="different input"):
        module.handler(event("start"), None)


def test_start_returns_concurrent_winner_after_revision_conflict(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    module.payloads = lambda: store
    module.TRANSCRIBE = SimpleNamespace(start_transcription_job=lambda **kwargs: None)
    original = store.transition_recording

    def concurrent_winner(*args, **kwargs):
        original(*args, **kwargs)
        raise WriteConflictError("concurrent writer won")

    store.transition_recording = concurrent_winner
    result = module.handler(event("start"), None)

    assert result["transcription_job_name"] == store.recording.transcription_job_name
    assert store.recording.status is RecordingStatus.TRANSCRIBING


def test_start_retries_after_job_started_but_state_write_failed(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    module.payloads = lambda: store
    calls = []

    def start(**kwargs):
        calls.append(kwargs)
        if len(calls) > 1:
            raise ClientError({"Error": {"Code": "ConflictException"}}, "StartTranscriptionJob")

    module.TRANSCRIBE = SimpleNamespace(
        start_transcription_job=start,
        get_transcription_job=lambda **kwargs: {"TranscriptionJob": {
            "Media": calls[0]["Media"], "MediaFormat": "wav",
        }},
    )
    original = store.transition_recording
    store.transition_recording = lambda *args, **kwargs: (_ for _ in ()).throw(
        RuntimeError("DynamoDB unavailable"))
    with pytest.raises(RuntimeError, match="DynamoDB unavailable"):
        module.handler(event("start"), None)
    store.transition_recording = original

    result = module.handler(event("start"), None)

    assert len(calls) == 2
    assert calls[0]["TranscriptionJobName"] == calls[1]["TranscriptionJobName"]
    assert result["transcription_job_name"] == calls[0]["TranscriptionJobName"]


def test_analyze_normalizes_transcript_and_calculates_fillers(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    store.stream_bytes = json.dumps(
        {
            "results": {
                "transcripts": [{"transcript": "um hello"}],
                "items": [
                    {"type": "pronunciation", "start_time": "0.0", "end_time": "1.0", "alternatives": [{"content": "um"}]},
                    {"type": "pronunciation", "start_time": "1.0", "end_time": "2.0", "alternatives": [{"content": "hello"}]},
                ],
            }
        }
    ).encode()
    module.payloads = lambda: store

    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    metrics = result["summary_metrics"]
    assert metrics["word_count"] == 1
    assert metrics["duration_seconds"] == 2.0
    assert metrics["words_per_minute"] == 30.0
    assert metrics["filler_words"] == {"um": 1}
    assert "filler_occurrences" not in metrics
    assert "pauses" not in metrics
    assert "long_pauses" not in metrics
    assert metrics["rubric_status"] == "insufficient_speech"
    assert all(score is None for score in metrics["rubric_scores"].values())
    assert [item["artifact_name"] for item in store.artifacts] == ["transcript", "speech_analysis"]
    analysis = store.artifacts[-1]["data"]["metrics"]
    assert analysis["filler_occurrences"] == [
        {"filler": "um", "start_seconds": 0.0, "end_seconds": 1.0}
    ]
    assert analysis["pauses"] == []
    assert store.transitions[-1][0] is RecordingStatus.ANALYZED


def test_analyze_uses_acoustic_pause_inputs_from_audio_prep_report(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    words = [("so", 0.0, 1.0), ("today", 1.0, 2.0), ("we", 2.6, 3.0), ("talk", 3.0, 4.0)]
    store.stream_bytes = json.dumps({"results": {
        "transcripts": [{"transcript": "so today we talk"}],
        "items": [{"type": "pronunciation", "start_time": str(start), "end_time": str(end),
                   "alternatives": [{"content": word}]} for word, start, end in words],
    }}).encode()
    report = {"data": {"report": {"pause_inputs": {
        "energy_silences": [[2.0, 2.6]],
        "silero_speech": [[0.0, 2.0], [2.6, 4.0]],
        "duration_seconds": 4.0,
    }}}}
    store.get_json_artifact = lambda user_id, recording_id, payload_type: (
        report if payload_type == module.PayloadType.PREPROCESS_REPORT else store.transcript)
    module.payloads = lambda: store

    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    metrics = result["summary_metrics"]
    assert metrics["pause_detection_method"] == "energy_or_silero_and_word_gap"
    assert metrics["pauses_inside_sentences"] == 1


def test_malformed_pause_inputs_are_ignored(monkeypatch):
    module = load_processor(monkeypatch)
    good = {"energy_silences": [[1.0, 1.5]], "silero_speech": None, "duration_seconds": 3}
    assert module._valid_pause_inputs(good)
    for bad in ({**good, "energy_silences": [[2.0, 1.0]]}, {**good, "energy_silences": [["a", 1]]},
                {**good, "energy_silences": [[1.0, 2.0], [1.5, 3.0]]}, {**good, "silero_speech": "x"},
                {**good, "duration_seconds": float("nan")}, {**good, "energy_silences": None}):
        assert not module._valid_pause_inputs(bad)


def test_analyze_falls_back_to_word_gaps_without_a_report(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    store.stream_bytes = json.dumps({"results": {"transcripts": [{"transcript": "hi"}], "items": [
        {"type": "pronunciation", "start_time": "0.0", "end_time": "1.0", "alternatives": [{"content": "hi"}]},
    ]}}).encode()

    def missing(*args, **kwargs):
        raise module.PayloadNotFoundError("no report")

    store.get_json_artifact = missing
    module.payloads = lambda: store

    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    assert result["summary_metrics"]["pause_detection_method"] == "transcribe_word_gaps"


def test_analyze_rejects_oversized_raw_transcript(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore()
    store.stream_bytes = b"x" * 101
    store.config.max_transcript_payload_bytes = 100
    module.payloads = lambda: store

    with pytest.raises(ValueError, match="exceeds"):
        module.handler(event("analyze", transcript_s3_key="raw.json"), None)


@pytest.mark.parametrize("interrupt_after", [1, 2])
def test_analyze_reuses_artifacts_after_interrupted_metadata_writes(monkeypatch, interrupt_after):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.TRANSCRIBING)
    store.stream_bytes = b'{"results":{"transcripts":[{"transcript":"hello"}],"items":[]}}'
    module.payloads = lambda: store
    original = store.put_json_artifact

    def interrupted(*args, **kwargs):
        result = original(*args, **kwargs)
        if len(store.artifacts) == interrupt_after:
            raise RuntimeError("response lost after metadata write")
        return result

    store.put_json_artifact = interrupted
    with pytest.raises(RuntimeError):
        module.handler(event("analyze", transcript_s3_key="raw.json"), None)
    store.put_json_artifact = original

    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    assert result["summary_metrics"]["word_count"] == 0
    assert len(store.artifacts) == 2
    assert store.recording.status is RecordingStatus.ANALYZED


def test_analyze_replays_after_successful_transition_loses_response(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.TRANSCRIBING)
    store.stream_bytes = b'{"results":{"transcripts":[{"transcript":"hello"}],"items":[]}}'
    module.payloads = lambda: store
    original = store.transition_recording

    def interrupted(*args, **kwargs):
        original(*args, **kwargs)
        raise RuntimeError("response lost after transition")

    store.transition_recording = interrupted
    with pytest.raises(RuntimeError):
        module.handler(event("analyze", transcript_s3_key="raw.json"), None)
    store.transition_recording = original
    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    assert result["summary_metrics"]["word_count"] == 0
    assert len(store.artifacts) == 2
    assert len(store.transitions) == 1


def test_analyze_persists_dynamodb_compatible_metrics(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.TRANSCRIBING)
    store.stream_bytes = json.dumps({"results": {"transcripts": [{"transcript": "hello"}],
                                         "items": [{"type": "pronunciation", "start_time": "0.0", "end_time": "1.3",
                                                    "alternatives": [{"content": "hello"}]}]}}).encode()
    module.payloads = lambda: store

    module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    metrics = store.transitions[-1][2]["summary_metrics"]
    TypeSerializer().serialize(metrics)
    assert module.handler(event("analyze", transcript_s3_key="raw.json"), None)["summary_metrics"]["duration_seconds"] == 1.3


def test_analyze_replays_historical_metrics_without_replacing_artifacts(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.summary_metrics = {"word_count": 2, "words_per_minute": 60}
    for payload_type, producer, name in (
        (PayloadType.TRANSCRIPT, "speakup-transcript-normalizer", "transcript"),
        (PayloadType.SPEECH_ANALYSIS, "speakup-speech-analysis", "speech_analysis"),
    ):
        producer_version = (
            "2.0.0" if payload_type is PayloadType.SPEECH_ANALYSIS else "1.0.0"
        )
        store.recording.payload_refs[payload_type.value] = {
            "key": artifact_key("user-1", "project-1", "recording-1", producer=producer,
                                producer_version=producer_version, artifact_name=name,
                                content_type="application/json"),
            "user_id": "user-1", "project_id": "project-1", "recording_id": "recording-1",
            "payload_type": payload_type.value, "producer": producer,
            "producer_version": producer_version,
        }
    module.payloads = lambda: store
    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)
    assert result["summary_metrics"] == {"word_count": 2, "words_per_minute": 60}
    assert store.artifacts == []
    assert store.transitions == []


def test_analyze_recreates_missing_persisted_object_on_replay(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.TRANSCRIBING)
    store.stream_bytes = b'{"results":{"transcripts":[{"transcript":"hello"}],"items":[]}}'
    module.payloads = lambda: store
    first = module.handler(event("analyze", transcript_s3_key="raw.json"), None)
    store.missing_artifacts.add(PayloadType.SPEECH_ANALYSIS)
    original = store.put_json_artifact

    def restored(*args, **kwargs):
        result = original(*args, **kwargs)
        store.missing_artifacts.discard(kwargs["payload_type"])
        return result

    store.put_json_artifact = restored
    replay = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    assert replay["analysis_s3_key"] == first["analysis_s3_key"]
    assert [artifact["artifact_name"] for artifact in store.artifacts] == [
        "transcript", "speech_analysis", "speech_analysis"
    ]
    assert len(store.transitions) == 1


def test_analyze_reconciles_s3_write_before_metadata_patch(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.TRANSCRIBING)
    store.stream_bytes = b'{"results":{"transcripts":[{"transcript":"hello"}],"items":[]}}'
    module.payloads = lambda: store
    original = store.put_json_artifact
    orphan = {}

    def interrupted(*args, **kwargs):
        if not orphan:
            orphan.update(kwargs)
            raise RuntimeError("response lost after S3 write")
        return original(*args, **kwargs)

    def reconcile(*args, **kwargs):
        if orphan and kwargs["payload_type"] == orphan["payload_type"]:
            key = artifact_key(args[0], "project-1", args[1], producer=kwargs["producer"],
                               producer_version=kwargs["producer_version"],
                               artifact_name=kwargs["artifact_name"], content_type="application/json")
            raw = {"key": key, "user_id": args[0], "project_id": "project-1",
                   "recording_id": args[1], "payload_type": kwargs["payload_type"].value,
                   "producer": kwargs["producer"],
                   "producer_version": kwargs["producer_version"]}
            store.recording.payload_refs[kwargs["payload_type"].value] = raw
            store.recording.revision += 1
            return store.recording, SimpleNamespace(as_dict=lambda: raw)
        return None

    store.put_json_artifact = interrupted
    store.reconcile_json_artifact = reconcile
    with pytest.raises(RuntimeError):
        module.handler(event("analyze", transcript_s3_key="raw.json"), None)
    result = module.handler(event("analyze", transcript_s3_key="raw.json"), None)

    assert result["summary_metrics"]["word_count"] == 0
    assert len(store.artifacts) == 1


def test_feedback_reuses_existing_feedback_without_calling_bedrock(monkeypatch):
    module = load_processor(monkeypatch)
    key = artifact_key("user-1", "project-1", "recording-1", producer="speakup-coach",
                       producer_version=module.FEEDBACK_VERSION, artifact_name="feedback",
                       content_type="application/json")
    store = FakeStore(
        status=RecordingStatus.ANALYZED,
        feedback_ref={"key": key, "user_id": "user-1", "project_id": "project-1",
                      "recording_id": "recording-1", "payload_type": PayloadType.FEEDBACK.value,
                      "producer": "speakup-coach", "producer_version": module.FEEDBACK_VERSION},
    )
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(converse=lambda **kwargs: pytest.fail("Bedrock must not run"))

    result = module.handler(event("feedback", summary_metrics={"word_count": 2}), None)

    assert result["status"] == RecordingStatus.COMPLETE.value
    assert store.transitions[-1][2] == {"feedback_s3_key": key}


def test_feedback_disabled_completes_without_bedrock(monkeypatch):
    module = load_processor(monkeypatch)
    monkeypatch.setenv("ENABLE_BEDROCK_FEEDBACK", "false")
    store = FakeStore(status=RecordingStatus.ANALYZED)
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (_ for _ in ()).throw(
            AssertionError("Bedrock must not be called")
        )
    )

    result = module.handler(event("feedback", summary_metrics={"word_count": 2}), None)

    assert result["status"] == "COMPLETE"
    assert result["feedback_status"] == "SKIPPED"
    assert store.transitions[-1][0] is RecordingStatus.COMPLETE
    assert store.artifacts == []


def test_emergency_switch_skips_bedrock_but_completes_with_metrics(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.quotas = SimpleNamespace(paused=lambda: True)
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (_ for _ in ()).throw(
            AssertionError("Bedrock must not be called while paused")
        )
    )

    result = module.handler(event("feedback", summary_metrics={"word_count": 2}), None)

    assert result["status"] == "COMPLETE"
    assert result["feedback_status"] == "SKIPPED"
    assert store.artifacts == []


@pytest.mark.parametrize("analysis_version", ["3.0.0", "current"])
def test_feedback_scope_accepts_only_persisted_normalized_artifacts(monkeypatch, analysis_version):
    module = load_processor(monkeypatch)
    monkeypatch.setenv("ENABLE_BEDROCK_FEEDBACK", "false")
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.raw_transcript_s3_key = (
        "users/user-1/projects/project-1/recordings/recording-1/"
        "artifacts/aws-transcribe/raw-v1/raw.json"
    )
    transcript_key = artifact_key(
        "user-1", "project-1", "recording-1",
        producer="speakup-transcript-normalizer",
        producer_version=module.TRANSCRIPT_VERSION,
        artifact_name="transcript",
        content_type="application/json",
    )
    analysis_key = artifact_key(
        "user-1", "project-1", "recording-1",
        producer="speakup-speech-analysis",
        producer_version=(module.ANALYSIS_VERSION if analysis_version == "current" else analysis_version),
        artifact_name="speech_analysis",
        content_type="application/json",
    )
    store.recording.payload_refs.update({
        PayloadType.TRANSCRIPT.value: {
            "key": transcript_key,
            "user_id": "user-1",
            "project_id": "project-1",
            "recording_id": "recording-1",
            "payload_type": PayloadType.TRANSCRIPT.value,
            "producer": "speakup-transcript-normalizer",
            "producer_version": module.TRANSCRIPT_VERSION,
        },
        PayloadType.SPEECH_ANALYSIS.value: {
            "key": analysis_key,
            "user_id": "user-1",
            "project_id": "project-1",
            "recording_id": "recording-1",
            "payload_type": PayloadType.SPEECH_ANALYSIS.value,
            "producer": "speakup-speech-analysis",
            "producer_version": (module.ANALYSIS_VERSION if analysis_version == "current" else analysis_version),
        },
    })
    module.payloads = lambda: store

    result = module.handler(
        event(
            "feedback",
            transcript_s3_key=transcript_key,
            analysis_s3_key=analysis_key,
        ),
        None,
    )
    assert result["status"] == "COMPLETE"

    store.recording.status = RecordingStatus.ANALYZED
    with pytest.raises(ValueError, match="analysis scope"):
        module.handler(
            event(
                "feedback",
                transcript_s3_key=transcript_key,
                analysis_s3_key="users/other/analysis.json",
            ),
            None,
        )


@pytest.mark.parametrize("old_version", ["1.0.0", "2.0.0"])
def test_feedback_replays_historical_artifact_without_rewriting(monkeypatch, old_version):
    module = load_processor(monkeypatch)
    key = artifact_key("user-1", "project-1", "recording-1", producer="speakup-coach",
                       producer_version=old_version, artifact_name="feedback",
                       content_type="application/json")
    store = FakeStore(status=RecordingStatus.COMPLETE, feedback_ref={
        "key": key, "user_id": "user-1", "project_id": "project-1",
        "recording_id": "recording-1", "payload_type": PayloadType.FEEDBACK.value,
        "producer": "speakup-coach", "producer_version": old_version,
    })
    module.payloads = lambda: store
    result = module.handler(event("feedback"), None)
    assert result["status"] == "COMPLETE"
    assert store.artifacts == []


def test_feedback_rejects_foreign_artifact_reference(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED, feedback_ref={
        "key": "users/other/feedback.json", "user_id": "other", "project_id": "project-1",
        "recording_id": "recording-1", "payload_type": PayloadType.FEEDBACK.value,
        "producer": "speakup-coach", "producer_version": "1.0.0",
    })
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(converse=lambda **kwargs: pytest.fail("Bedrock must not run"))

    with pytest.raises(ValueError, match="does not match"):
        module.handler(event("feedback", summary_metrics={"word_count": 2}), None)
    assert store.transitions == []


def test_feedback_generates_and_persists_model_output(monkeypatch, caplog):
    module = load_processor(monkeypatch)
    store = FakeStore(
        status=RecordingStatus.ANALYZED,
        transcript={"data": {"text": "Hello world.", "items": [
            {"type": "pronunciation", "start_time": "0.2", "end_time": "0.5", "alternatives": [{"content": "Hello"}]},
            {"type": "pronunciation", "start_time": "0.6", "end_time": "1.0", "alternatives": [{"content": "world"}]},
            {"type": "punctuation", "alternatives": [{"content": "."}]},
        ]}},
    )
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: coaching_response(segment_id="s1")
    )

    result = module.handler(
        event("feedback", summary_metrics={"word_count": 2}, transcript_text="secret"),
        None,
    )

    assert result["status"] == RecordingStatus.COMPLETE.value
    assert "transcript_text" not in result
    feedback = store.artifacts[-1]["data"]
    assert feedback["feedback"] == "Clear opening; slow down before the main point."
    assert set(feedback["categories"]) == {"general", "pace", "fillers", "pauses"}
    assert feedback["moments"] == [{
        "id": "s1", "start_seconds": 0.2, "end_seconds": 1.0,
        "text": "Hello world.", "kind": "improve",
        "observation": "The opening moves past the main point.",
        "next_step": "Pause after the first sentence.",
    }]
    assert feedback["schema_version"] == 2
    assert '"stage": "feedback.bedrock"' in caplog.text
    assert '"total_tokens": 43' in caplog.text
    assert "Clear opening; slow down before the main point." not in caplog.text
    assert "secret" not in caplog.text


def test_feedback_prompt_includes_timed_segments_and_explicit_categories(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED, transcript={"data": {
        "text": "Start here. Then continue.",
        "items": [
            {"type": "pronunciation", "start_time": "0.0", "end_time": "0.4", "alternatives": [{"content": "Start"}]},
            {"type": "pronunciation", "start_time": "0.5", "end_time": "0.8", "alternatives": [{"content": "here"}]},
            {"type": "punctuation", "alternatives": [{"content": "."}]},
            {"type": "pronunciation", "start_time": "1.2", "end_time": "1.5", "alternatives": [{"content": "Then"}]},
            {"type": "pronunciation", "start_time": "1.6", "end_time": "2.0", "alternatives": [{"content": "continue"}]},
            {"type": "punctuation", "alternatives": [{"content": "."}]},
        ],
    }})
    module.payloads = lambda: store
    calls = []
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (calls.append(kwargs) or coaching_response(segment_id="s2"))
    )

    module.handler(event("feedback"), None)

    prompt = json.loads(calls[0]["messages"][0]["content"][0]["text"])
    assert prompt["segments"] == [
        {"id": "s1", "start_seconds": 0.0, "end_seconds": 0.8, "text": "Start here."},
        {"id": "s2", "start_seconds": 1.2, "end_seconds": 2.0, "text": "Then continue."},
    ]
    system = calls[0]["system"][0]["text"]
    assert all(topic in system for topic in ("general", "pace", "fillers", "pauses"))
    assert "General feedback covers message and clarity and is not rubric scored" in system
    assert "only the rate is scored by the filler_words band" in system
    assert "only the latter is scored by the pauses_inside_sentences band" in system
    assert "energy_only means quiet audio within transcript word gaps" in system
    assert "long_pauses" not in system
    rubric = prompt["rubric"]
    assert rubric["version"] == "2026-10-31"
    assert rubric["minimum_speaking_seconds"] == 60
    assert [band for band in rubric["score_bands"]["speaking_rate"] if band["score"] == 4] == [{
        "score": 4, "min_value": 135.0, "min_inclusive": True,
        "max_value": 155.0, "max_inclusive": True,
    }]
    assert [band for band in rubric["score_bands"]["filler_words"] if band["score"] == 4][0]["max_value"] == 2.0
    assert [band for band in rubric["score_bands"]["pauses_inside_sentences"] if band["score"] == 4][0]["max_value"] == 9.0
    assert store.artifacts[-1]["data"]["moments"][0]["start_seconds"] == 1.2


def test_timed_segments_keep_punctuation_at_word_limit(monkeypatch):
    module = load_processor(monkeypatch)
    items = [
        {"type": "pronunciation", "start_time": str(index),
         "end_time": str(index + 0.5), "alternatives": [{"content": "word"}]}
        for index in range(26)
    ]
    items.insert(25, {"type": "punctuation", "alternatives": [{"content": "."}]})

    segments = module._timed_segments(items)

    assert len(segments) == 2
    assert segments[0]["text"].endswith("word.")
    assert segments[1]["text"] == "word"


def test_feedback_rejects_unanchored_model_moment(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED, transcript={"data": {
        "text": "Hello", "items": [
            {"type": "pronunciation", "start_time": "0.1", "end_time": "0.4", "alternatives": [{"content": "Hello"}]},
        ],
    }})
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(converse=lambda **kwargs: coaching_response(segment_id="invented"))

    with pytest.raises(ValueError, match="unknown segment"):
        module.handler(event("feedback"), None)
    assert store.artifacts == []


@pytest.mark.parametrize("closing_fence", ["", "\n```"])
def test_coaching_feedback_accepts_markdown_fenced_json(monkeypatch, closing_fence):
    module = load_processor(monkeypatch)
    response = coaching_response()
    text = response["output"]["message"]["content"][0]["text"]

    feedback = module._coaching_feedback(f"```json\n{text}{closing_fence}", [])

    assert feedback["overview"] == "Clear opening; slow down before the main point."


def test_feedback_supports_bedrock_mantle_chat(monkeypatch, caplog):
    module = load_processor(monkeypatch)
    monkeypatch.setenv("BEDROCK_INFERENCE_MODE", "mantle-chat")
    store = FakeStore(status=RecordingStatus.ANALYZED)
    module.payloads = lambda: store
    calls = []
    structured = coaching_response()
    feedback_text = structured["output"]["message"]["content"][0]["text"]
    module._mantle_chat_completion = lambda model_id, prompt: (
        calls.append((model_id, prompt))
        or {
            "feedback": feedback_text,
            "stop_reason": "stop",
            "input_tokens": 50,
            "output_tokens": 80,
            "total_tokens": 130,
        }
    )
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: pytest.fail("Converse must not run")
    )

    result = module.handler(event("feedback", summary_metrics={"word_count": 2}), None)

    assert result["status"] == RecordingStatus.COMPLETE.value
    assert calls[0][0] == "model-test"
    assert json.loads(calls[0][1])["transcript"] == "hello world"
    feedback = store.artifacts[-1]["data"]
    assert feedback["feedback"] == "Clear opening; slow down before the main point."
    assert feedback["schema_version"] == 2
    assert '"total_tokens": 130' in caplog.text
    assert "Clear opening; slow down before the main point." not in caplog.text


def test_feedback_rejects_unknown_bedrock_inference_mode(monkeypatch):
    module = load_processor(monkeypatch)
    monkeypatch.setenv("BEDROCK_INFERENCE_MODE", "unknown")

    with pytest.raises(ValueError, match="must be converse or mantle-chat"):
        module._generate_feedback("model-test", "{}")


def test_mantle_chat_signs_request_and_normalizes_response(monkeypatch):
    module = load_processor(monkeypatch)
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        @staticmethod
        def read():
            return json.dumps({
                "choices": [{
                    "finish_reason": "stop",
                    "message": {"content": "Use a deliberate pause."},
                }],
                "usage": {
                    "prompt_tokens": 100,
                    "completion_tokens": 20,
                    "total_tokens": 120,
                },
            }).encode("utf-8")

    def fake_urlopen(request, timeout):
        captured["request"] = request
        captured["timeout"] = timeout
        return FakeResponse()

    monkeypatch.setattr(module, "urlopen", fake_urlopen)

    result = module._mantle_chat_completion("openai.gpt-oss-20b", "prompt-data")

    request = captured["request"]
    assert request.full_url.endswith("/v1/chat/completions")
    assert request.headers["Authorization"].startswith("AWS4-HMAC-SHA256")
    body = json.loads(request.data)
    assert body["model"] == "openai.gpt-oss-20b"
    assert body["response_format"] == {"type": "json_object"}
    assert body["max_tokens"] == module.MANTLE_MAX_OUTPUT_TOKENS
    assert body["messages"][0]["content"] == module.BEDROCK_SYSTEM_PROMPT
    assert body["messages"][1]["content"] == "prompt-data"
    assert result == {
        "feedback": "Use a deliberate pause.",
        "stop_reason": "stop",
        "input_tokens": 100,
        "output_tokens": 20,
        "total_tokens": 120,
    }


def test_feedback_uses_persisted_metrics_over_workflow_event(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.summary_metrics = {
        "rubric_version": "2026-10-31", "rubric_status": "scored",
        "rubric_scores": {"speaking_rate": 4},
    }
    module.payloads = lambda: store
    calls = []
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (calls.append(kwargs) or coaching_response())
    )

    module.handler(event("feedback", summary_metrics={"rubric_scores": {"speaking_rate": 0}}), None)

    prompt = json.loads(calls[0]["messages"][0]["content"][0]["text"])
    assert prompt["metrics"] == store.recording.summary_metrics


def test_feedback_prompt_names_the_band_each_measurement_falls_in(monkeypatch):
    # A speaking-rate score of 3 has a slow band and a fast band. Saved coaching
    # quoted 120-135 WPM for 167.23 WPM, so the prompt now says which band applies.
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.summary_metrics = {
        "rubric_version": "2026-10-31", "rubric_status": "scored",
        "words_per_minute": 167.23, "fillers_per_100_words": 11.68,
        "pauses_per_speaking_minute": 10.84, "pauses_inside_sentences": 19,
        "rubric_scores": {"speaking_rate": 3, "filler_words": 0, "pauses_inside_sentences": 3},
    }
    module.payloads = lambda: store
    calls = []
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (calls.append(kwargs) or coaching_response())
    )

    module.handler(event("feedback"), None)

    prompt = json.loads(calls[0]["messages"][0]["content"][0]["text"])
    measured = prompt["measured"]
    assert measured["speaking_rate"] == {
        "value": 167.23, "unit": "words per minute", "score": 3,
        "band": {"min_value": 155.0, "min_inclusive": False, "max_value": 170.0, "max_inclusive": True},
        "relation_to_target": "above",
    }
    assert measured["filler_words"]["band"] == {"min_value": 8.0, "min_inclusive": True, "max_value": None, "max_inclusive": None}
    assert measured["filler_words"]["relation_to_target"] == "above"
    assert measured["pauses_inside_sentences"]["value"] == 10.84
    assert measured["pauses_inside_sentences"]["unit"] == "pauses per speaking minute"
    system = calls[0]["system"][0]["text"]
    assert "quote only the band given in measured" in system
    assert "relation_to_target" in system


def test_feedback_prompt_leaves_out_unscored_measurements(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.summary_metrics = {
        "rubric_version": "2026-10-31", "rubric_status": "insufficient_speech",
        "words_per_minute": 150.0,
        "rubric_scores": {"speaking_rate": None, "filler_words": None, "pauses_inside_sentences": None},
    }
    module.payloads = lambda: store
    calls = []
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (calls.append(kwargs) or coaching_response())
    )

    module.handler(event("feedback"), None)

    assert json.loads(calls[0]["messages"][0]["content"][0]["text"])["measured"] == {}


def test_feedback_rejects_metrics_from_another_rubric(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.summary_metrics["rubric_version"] = "older-rubric"
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: pytest.fail("mismatched rubric must not call Bedrock")
    )

    with pytest.raises(ValueError, match="active rubric"):
        module.handler(event("feedback"), None)


def test_feedback_rejects_missing_persisted_metrics(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    store.recording.summary_metrics = {}
    module.payloads = lambda: store
    module.BEDROCK = SimpleNamespace(converse=lambda **kwargs: pytest.fail("Bedrock must not run"))
    with pytest.raises(ValueError, match="persisted metrics"):
        module.handler(event("feedback", summary_metrics={"word_count": 2}), None)


def test_feedback_rejects_transcript_over_model_input_bound(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(
        status=RecordingStatus.ANALYZED,
        transcript={"data": {"text": "x" * 10_000}},
    )
    module.payloads = lambda: store
    monkeypatch.setenv("BEDROCK_MAX_INPUT_CHARS", "4000")
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: pytest.fail("oversized prompt must not call Bedrock")
    )
    with pytest.raises(ValueError, match="too large"):
        module.handler(
            event("feedback", summary_metrics={"word_count": 2}),
            None,
        )


@pytest.mark.parametrize("lost_response", ["artifact", "transition"])
def test_feedback_replay_does_not_call_bedrock_twice(monkeypatch, lost_response):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.ANALYZED)
    module.payloads = lambda: store
    calls = []
    module.BEDROCK = SimpleNamespace(
        converse=lambda **kwargs: (calls.append(kwargs) or coaching_response())
    )
    method = "put_json_artifact" if lost_response == "artifact" else "transition_recording"
    original = getattr(store, method)

    def interrupted(*args, **kwargs):
        original(*args, **kwargs)
        raise RuntimeError("successful response lost")

    setattr(store, method, interrupted)
    feedback_event = event("feedback", summary_metrics={"word_count": 2})
    with pytest.raises(RuntimeError):
        module.handler(feedback_event, None)
    setattr(store, method, original)

    result = module.handler(feedback_event, None)

    assert result["status"] == RecordingStatus.COMPLETE.value
    assert len(calls) == 1
    assert len(store.artifacts) == 1


def test_fail_is_idempotent_for_already_failed_recording(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.FAILED)
    module.payloads = lambda: store

    result = module.handler(event("fail", error="timeout"), None)

    assert result["status"] == RecordingStatus.FAILED.value
    assert store.transitions == []


def test_fail_rejects_wrong_execution_scope(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.PROCESSING)
    module.payloads = lambda: store

    with pytest.raises(ValueError, match="execution"):
        module.handler(event("fail", execution_arn="arn:execution:other"), None)
    assert store.transitions == []


def test_fail_replay_after_lost_transition_response(monkeypatch):
    module = load_processor(monkeypatch)
    store = FakeStore(status=RecordingStatus.PROCESSING)
    module.payloads = lambda: store
    original = store.transition_recording

    def interrupted(*args, **kwargs):
        original(*args, **kwargs)
        raise RuntimeError("successful response lost")

    store.transition_recording = interrupted
    with pytest.raises(RuntimeError):
        module.handler(event("fail", error="worker error"), None)
    store.transition_recording = original

    assert module.handler(event("fail", error="worker error"), None)["status"] == "FAILED"
    assert len(store.transitions) == 1

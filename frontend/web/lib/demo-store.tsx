"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import projectsJson from "@/data/projects.json";
import recordingsJson from "@/data/project-recordings.json";
import demoTranscriptJson from "@/data/demo/transcript.json";
import demoAnalysisJson from "@/data/demo/analysis.json";
import limitsJson from "@/data/account-limits.json";
import type { RecordingAction } from "@/lib/api";
import { isRemoved } from "@/lib/recordings";
import type { AnalysisMetrics, Project, Recording, RecordingReview, RecordingStatus, SummaryMetrics } from "@/lib/types";

type DemoState = {
  projects: Project[];
  recordings: Recording[];
  reviews: Record<string, RecordingReview>;
};

type DemoContextValue = DemoState & {
  listTrash: (cursor?: string) => Promise<{ items: Recording[]; next_cursor?: string }>;
  manageRecording: (recording: Recording, action: RecordingAction, confirmation?: string) => Promise<void>;
  deleteProject: (projectId: string) => Promise<number>;
  restoreProject: (projectId: string) => Promise<void>;
  listDeletedProjects: () => Promise<Project[]>;
  ready: boolean;
  limits: typeof limitsJson;
  audioUrls: Record<string, string>;
  createProject: (title: string, description: string) => string;
  createRecording: (projectId: string, audio: Blob, filename: string) => string;
};

const STORAGE_KEY = "speakup-frontend-demo-v1";
// The seeded review is the real demo clip in data/demo/: a 2-minute talk scored
// by the backend's own scorer from public/demo/sample-take.mp3 (not committed;
// see frontend/web/README.md). Its timestamps match that audio. data/*.json stay as
// short API payload examples. No coaching is attached, because
// data/feedback.json was written for the short example, not this clip.
const seedRecordingId = demoTranscriptJson.recording_id;
const seedAudioUrl = "/demo/sample-take.mp3";
if (demoAnalysisJson.recording_id !== seedRecordingId) {
  throw new Error("Demo review artifacts must belong to one recording");
}
const seedAnalysis = demoAnalysisJson.data.metrics as AnalysisMetrics;
const seedReview: RecordingReview = {
  recording_id: seedRecordingId,
  transcript: demoTranscriptJson.data,
  summary_metrics: summaryOf(seedAnalysis),
  analysis: seedAnalysis,
  feedback: null,
};

// The recording list's summary metrics are the analysis without its event lists.
function summaryOf(analysis: AnalysisMetrics): SummaryMetrics {
  const summary: Record<string, unknown> = { ...analysis };
  for (const key of ["filler_occurrences", "pauses", "long_pauses"]) delete summary[key];
  return summary as SummaryMetrics;
}

// Keeps the seeded recording's review and summary in step with data/demo/, even
// when an older copy was saved in this browser.
function withSeed(state: DemoState): DemoState {
  return {
    ...state,
    recordings: state.recordings.map((recording) =>
      recording.recording_id === seedRecordingId ? { ...recording, summary_metrics: summaryOf(seedAnalysis) } : recording
    ),
    reviews: state.recordings.some((r) => r.recording_id === seedRecordingId) ? { ...state.reviews, [seedRecordingId]: seedReview } : state.reviews,
  };
}

const initialState: DemoState = withSeed({
  projects: projectsJson.items as Project[],
  recordings: recordingsJson.items as Recording[],
  reviews: {},
});

const DemoContext = createContext<DemoContextValue | null>(null);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isSpan(value: unknown): boolean {
  return isObject(value) && isFiniteNumber(value.start_seconds) && isFiniteNumber(value.end_seconds);
}

function isMetrics(value: unknown): boolean {
  if (!isObject(value) || !isObject(value.rubric_scores)) return false;
  const scores = value.rubric_scores;
  return [value.duration_seconds, value.words_per_minute, value.fillers_per_100_words, value.pauses_per_speaking_minute].every(isFiniteNumber)
    && [scores.speaking_rate, scores.filler_words, scores.pauses_inside_sentences].every((score) => score === null || isFiniteNumber(score));
}

function isReview(value: unknown): boolean {
  if (!isObject(value) || typeof value.recording_id !== "string" || !isObject(value.transcript)) return false;
  const transcript = value.transcript;
  if (typeof transcript.text !== "string" || !Array.isArray(transcript.items) || !transcript.items.every((item) =>
    isObject(item) && typeof item.type === "string" && Array.isArray(item.alternatives)
      && item.alternatives.every((alternative: unknown) => isObject(alternative) && typeof alternative.content === "string")
      && (item.start_time === undefined || typeof item.start_time === "string")
      && (item.end_time === undefined || typeof item.end_time === "string")
  )) return false;
  if (value.analysis !== undefined) {
    if (!isMetrics(value.analysis) || !isObject(value.analysis)) return false;
    if (![value.analysis.filler_occurrences, value.analysis.pauses, value.analysis.long_pauses].every(Array.isArray)) return false;
    if (!(value.analysis.filler_occurrences as unknown[]).every((span) => isSpan(span) && isObject(span) && typeof span.filler === "string")) return false;
    if (!(value.analysis.pauses as unknown[]).every(isSpan) || !(value.analysis.long_pauses as unknown[]).every(isSpan)) return false;
  }
  if (value.feedback !== null && value.feedback !== undefined) {
    if (!isObject(value.feedback) || typeof value.feedback.feedback !== "string") return false;
    if (value.feedback.categories !== undefined && (!isObject(value.feedback.categories) || !Object.values(value.feedback.categories).every((category) =>
      isObject(category) && typeof category.observation === "string" && typeof category.next_step === "string"
    ))) return false;
    if (value.feedback.moments !== undefined && (!Array.isArray(value.feedback.moments) || !value.feedback.moments.every((moment: unknown) =>
      isSpan(moment) && isObject(moment) && typeof moment.id === "string" && typeof moment.text === "string"
        && (moment.kind === "strength" || moment.kind === "improve")
        && typeof moment.observation === "string" && typeof moment.next_step === "string"
    ))) return false;
  }
  return true;
}

const statuses: RecordingStatus[] = ["AWAITING_UPLOAD", "UPLOADED", "PROCESSING", "TRANSCRIBING", "ANALYZED", "COMPLETE", "FAILED", "DELETED", "PURGE_PENDING"];

function isDemoState(value: unknown): value is DemoState {
  if (!isObject(value) || !Array.isArray(value.projects) || !Array.isArray(value.recordings) || !isObject(value.reviews)) return false;
  return value.projects.every((project: unknown) => isObject(project)
      && [project.project_id, project.project_title, project.description, project.created_at].every((field) => typeof field === "string"))
    && value.recordings.every((recording: unknown) => isObject(recording)
      && [recording.project_id, recording.recording_id, recording.created_at].every((field) => typeof field === "string")
      && statuses.includes(recording.status as RecordingStatus)
      && (recording.demo_started_at === undefined || isFiniteNumber(recording.demo_started_at))
      && (recording.audio_name === undefined || typeof recording.audio_name === "string")
      && (recording.failure_reason === undefined || typeof recording.failure_reason === "string")
      && (recording.summary_metrics === undefined || isMetrics(recording.summary_metrics)))
    && Object.values(value.reviews).every(isReview);
}

function currentStatus(recording: Recording, now: number): RecordingStatus {
  if (isRemoved(recording.status)) return recording.status;
  if (recording.demo_started_at === undefined) return recording.status;
  const elapsed = now - recording.demo_started_at;
  if (elapsed < 3_000) return "PROCESSING";
  if (elapsed < 6_000) return "TRANSCRIBING";
  if (elapsed < 9_000) return "ANALYZED";
  return "COMPLETE";
}

export function DemoProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DemoState>(initialState);
  const [ready, setReady] = useState(false);
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({ [seedRecordingId]: seedAudioUrl });
  const createdUrls = useRef<string[]>([]);
  const deletedAudio = useRef<Record<string, string>>({});

  useEffect(() => {
    let restored = initialState;
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (isDemoState(parsed)) restored = withSeed(parsed);
      }
    } catch {
      // A blocked or old browser store should not prevent the demo from opening.
    }
    restored = {
      ...restored,
      recordings: restored.recordings.map((recording) =>
        recording.status === "TRANSCRIBING" && !recording.demo_started_at
          ? { ...recording, demo_started_at: Date.now() - 3_000 }
          : recording
      ),
    };
    queueMicrotask(() => {
      setState(restored);
      setReady(true);
    });
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // The demo still works for this tab if browser storage is unavailable.
    }
  }, [ready, state]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setState((previous) => {
        let changed = false;
        const recordings = previous.recordings.map((recording) => {
          const status = currentStatus(recording, now);
          if (status === recording.status) return recording;
          changed = true;
          return { ...recording, status, updated_at: new Date(now).toISOString() };
        });
        return changed ? { ...previous, recordings } : previous;
      });
    }, 500);
    return () => window.clearInterval(timer);
  }, [ready]);

  useEffect(() => {
    const urls = createdUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  function createProject(title: string, description: string) {
    const id = `project-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const project: Project = {
      project_id: id,
      project_title: title.trim(),
      description: description.trim(),
      created_at: now,
    };
    setState((previous) => ({ ...previous, projects: [...previous.projects, project] }));
    return id;
  }

  function createRecording(projectId: string, audio: Blob, filename: string) {
    const id = crypto.randomUUID();
    const now = Date.now();
    const recording: Recording = {
      project_id: projectId,
      recording_id: id,
      created_at: new Date(now).toISOString(),
      status: "PROCESSING",
      demo_started_at: now,
      audio_name: filename,
    };
    const url = URL.createObjectURL(audio);
    createdUrls.current.push(url);
    setAudioUrls((previous) => ({ ...previous, [id]: url }));
    setState((previous) => ({ ...previous, recordings: [...previous.recordings, recording] }));
    return id;
  }

  async function manageRecording(recording: Recording, action: RecordingAction, confirmation?: string) {
    const current = state.recordings.find((r) => r.recording_id === recording.recording_id);
    if (!current) throw new Error("Recording no longer exists.");
    if (current.project_id === "example-project" || current.recording_id.startsWith("example-")) throw new Error("Example speeches are read-only.");
    if ((current.revision ?? 0) !== (recording.revision ?? 0)) throw new Error("Recording changed. Refresh and try again.");
    if (action === "delete" && !["COMPLETE", "FAILED", "AWAITING_UPLOAD", "UPLOADED"].includes(current.status)) throw new Error("Wait for processing to finish before deleting.");
    if (action === "restore" && (current.status !== "DELETED" || !current.recovery_until || Date.parse(current.recovery_until) < Date.now())) throw new Error("This recording can no longer be restored.");
    if (action === "purge" && (confirmation !== current.recording_id || !isRemoved(current.status))) throw new Error("Type the recording ID to confirm permanent deletion.");
    const next: Recording = action === "delete"
      ? { ...current, status: "DELETED", status_before_delete: current.status, deleted_at: new Date().toISOString(), recovery_until: new Date(Date.now() + limitsJson.deleted_recovery_days * 86400000).toISOString(), revision: (current.revision ?? 0) + 1 }
      : { ...current, status: current.status_before_delete ?? "COMPLETE", deleted_at: undefined, recovery_until: undefined, deleted_with_project: undefined, revision: (current.revision ?? 0) + 1 };
    setState((previous) => {
      const reviews = { ...previous.reviews };
      if (action === "purge") delete reviews[current.recording_id];
      // Restoring a take from a deleted presentation brings the presentation back too.
      const projects = action === "restore"
        ? previous.projects.map((p) => p.project_id === current.project_id ? { ...p, deleted_at: undefined, recovery_until: undefined } : p)
        : previous.projects;
      return { ...previous, projects, reviews, recordings: action === "purge" ? previous.recordings.filter((r) => r.recording_id !== current.recording_id) : previous.recordings.map((r) => r.recording_id === next.recording_id ? next : r) };
    });
    if (action === "restore") {
      const url = deletedAudio.current[current.recording_id] ?? (current.recording_id === seedRecordingId ? seedAudioUrl : undefined);
      if (url) setAudioUrls((items) => ({ ...items, [current.recording_id]: url }));
    }
    if (action === "delete" && audioUrls[current.recording_id]) deletedAudio.current[current.recording_id] = audioUrls[current.recording_id];
    if (action === "purge") {
      const url = deletedAudio.current[current.recording_id];
      if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
      delete deletedAudio.current[current.recording_id];
    }
    if (action !== "restore") setAudioUrls((items) => { const next = { ...items }; delete next[current.recording_id]; return next; });
  }

  async function deleteProject(projectId: string) {
    const project = state.projects.find((p) => p.project_id === projectId && !p.deleted_at);
    if (!project) throw new Error("Presentation not found.");
    if (projectId === "example-project") throw new Error("Example speeches are read-only.");
    const visible = state.recordings.filter((r) => r.project_id === projectId && !isRemoved(r.status));
    if (visible.some((r) => !["COMPLETE", "FAILED", "AWAITING_UPLOAD", "UPLOADED"].includes(r.status))) {
      throw new Error("Wait until every attempt has finished processing before deleting this presentation.");
    }
    const stamp = new Date().toISOString();
    const recoveryUntil = new Date(Date.now() + limitsJson.deleted_recovery_days * 86400000).toISOString();
    const ids = new Set(visible.map((r) => r.recording_id));
    for (const id of ids) if (audioUrls[id]) deletedAudio.current[id] = audioUrls[id];
    setState((previous) => ({
      ...previous,
      projects: previous.projects.map((p) => p.project_id === projectId ? { ...p, deleted_at: stamp, recovery_until: recoveryUntil } : p),
      recordings: previous.recordings.map((r) => ids.has(r.recording_id)
        ? { ...r, status: "DELETED", status_before_delete: r.status, deleted_at: stamp, recovery_until: recoveryUntil, deleted_with_project: stamp, revision: (r.revision ?? 0) + 1 }
        : r),
    }));
    setAudioUrls((items) => { const next = { ...items }; for (const id of ids) delete next[id]; return next; });
    return ids.size;
  }

  async function restoreProject(projectId: string) {
    const project = state.projects.find((p) => p.project_id === projectId && p.deleted_at);
    if (!project) return;
    if (!project.recovery_until || Date.parse(project.recovery_until) < Date.now()) throw new Error("This presentation can no longer be restored.");
    const stamp = project.deleted_at;
    const restored = state.recordings.filter((r) => r.status === "DELETED" && r.project_id === projectId && r.deleted_with_project === stamp);
    setState((previous) => ({
      ...previous,
      projects: previous.projects.map((p) => p.project_id === projectId ? { ...p, deleted_at: undefined, recovery_until: undefined } : p),
      recordings: previous.recordings.map((r) => restored.some((item) => item.recording_id === r.recording_id)
        ? { ...r, status: r.status_before_delete ?? "COMPLETE", deleted_at: undefined, recovery_until: undefined, deleted_with_project: undefined, revision: (r.revision ?? 0) + 1 }
        : r),
    }));
    setAudioUrls((items) => {
      const next = { ...items };
      for (const r of restored) {
        const url = deletedAudio.current[r.recording_id] ?? (r.recording_id === seedRecordingId ? seedAudioUrl : undefined);
        if (url) next[r.recording_id] = url;
      }
      return next;
    });
  }

  async function listDeletedProjects() {
    return state.projects.filter((p) => p.deleted_at);
  }

  async function listTrash(cursor?: string) {
    const offset = cursor ? Number(cursor) : 0;
    const items = state.recordings.filter((r) => isRemoved(r.status));
    return { items: items.slice(offset, offset + 50), next_cursor: offset + 50 < items.length ? String(offset + 50) : undefined };
  }

  return (
    <DemoContext.Provider value={{ ...state, projects: state.projects.filter((p) => !p.deleted_at), recordings: state.recordings.filter((r) => !isRemoved(r.status)), listTrash, manageRecording, deleteProject, restoreProject, listDeletedProjects, ready, limits: limitsJson, audioUrls, createProject, createRecording }}>
      {children}
    </DemoContext.Provider>
  );
}

export function useDemoStore() {
  const value = useContext(DemoContext);
  if (!value) throw new Error("DemoProvider is missing");
  return value;
}

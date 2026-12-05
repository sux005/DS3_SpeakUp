"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import limitsFallback from "@/data/account-limits.json";
import {
  ApiError,
  getTrash, manageRecording, type RecordingAction,
  deleteProject as deleteApiProject,
  getDeletedProjects,
  restoreProject as restoreApiProject,
  createProject as createApiProject,
  EXAMPLE_PROJECT_ID,
  getExampleDownloadUrl,
  getExampleRecording,
  getExamples,
  getAccountLimits,
  getDownloadUrl,
  getProjectRecordings,
  getProjects,
  getRecording,
  isExampleRecording,
  loadRecordingReview,
  reserveAndUploadRecording,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useDemoStore } from "@/lib/demo-store";
import type { Project, Recording, RecordingReview } from "@/lib/types";

const live = Boolean(process.env.NEXT_PUBLIC_SPEAKUP_API_URL);

type Limits = typeof limitsFallback;
type Store = {
  live: boolean;
  listTrash: (cursor?: string) => Promise<{ items: Recording[]; next_cursor?: string }>;
  manageRecording: (recording: Recording, action: RecordingAction, confirmation?: string) => Promise<void>;
  /** Move a presentation and its attempts to Trash. Resolves to the number of attempts moved. */
  deleteProject: (projectId: string) => Promise<number>;
  /** Restore a deleted presentation and the attempts deleted with it. */
  restoreProject: (projectId: string) => Promise<void>;
  listDeletedProjects: () => Promise<Project[]>;
  ready: boolean;
  error: string | null;
  projects: Project[];
  recordings: Recording[];
  reviews: Record<string, RecordingReview>;
  audioUrls: Record<string, string>;
  limits: Limits;
  createProject: (title: string, description: string) => string | Promise<string>;
  createRecording: (projectId: string, audio: Blob, filename: string) => string | Promise<string>;
  refreshRecording: (recordingId: string) => Promise<void>;
  loadReview: (recordingId: string) => Promise<void>;
  loadAudio: (recordingId: string) => Promise<void>;
  /** Why loading the account's presentations failed, kept apart from save errors. */
  loadError: string | null;
  /** Load the account's presentations again, after a failed load. */
  reload: () => void;
};

const LiveContext = createContext<Store | null>(null);

function upsertRecording(recordings: Recording[], recording: Recording) {
  const index = recordings.findIndex((item) => item.recording_id === recording.recording_id);
  if (index < 0) return [...recordings, recording];
  const next = [...recordings];
  next[index] = recording;
  return next;
}

// The server's list, plus any item added locally that the list doesn't have yet.
function keepAdded<T>(listed: T[], added: T[], id: (item: T) => string) {
  const known = new Set(listed.map(id));
  return [...listed, ...added.filter((item) => !known.has(id(item)))];
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The request failed. Please try again.";
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped by reload() to run the account load again.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const reload = useCallback(() => setLoadAttempt((attempt) => attempt + 1), []);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [reviews, setReviews] = useState<Record<string, RecordingReview>>({});
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({});
  const [limits, setLimits] = useState<Limits>(limitsFallback);
  const retryKeys = useRef(new WeakMap<Blob, string>());

  const { configured: accounts, ready: authReady, user, getAccessToken } = useAuth();
  const owner = user?.sub ?? null;
  const currentOwner = useRef(owner);
  useEffect(() => { currentOwner.current = owner; }, [owner]);
  const removed = useRef(new Set<string>());

  useEffect(() => { removed.current.clear(); }, [owner]);

  // With accounts set up, every call carries the signed-in person's Cognito access token
  // and the deployed API scopes data to them. Without accounts, the token stays empty and
  // the local development guest bridge supplies a guest identity instead.
  const run = useCallback(async <T,>(operation: (token: string) => Promise<T>): Promise<T> => {
    if (!accounts) return operation("");
    const token = await getAccessToken();
    if (!token) throw new Error("Sign in to load your presentations.");
    return operation(token);
  }, [accounts, getAccessToken]);

  const listAll = useCallback(async <T,>(load: (cursor?: string) => Promise<{ items: T[]; next_cursor?: string }>) => {
    const items: T[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await load(cursor);
      items.push(...page.items);
      cursor = page.next_cursor;
      if (cursor && seen.has(cursor)) throw new Error("The API returned a repeated page cursor.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }, []);

  useEffect(() => {
    if (!live || !authReady) return;
    let active = true;
    // Signed out with accounts set up: nothing to load until someone signs in.
    if (accounts && !owner) {
      queueMicrotask(() => {
        if (!active) return;
        setProjects([]);
        setRecordings([]);
        setReviews({});
        setAudioUrls({});
        setError(null);
        setLoadError(null);
        setReady(true);
      });
      return () => { active = false; };
    }
    queueMicrotask(() => {
      if (!active) return;
      // A different person may have signed in: drop everything cached for the last person.
      setProjects([]);
      setRecordings([]);
      setReviews({});
      setAudioUrls({});
      setReady(false);
      setLoadError(null);
    });
    const load = async () => {
      try {
        if (!accounts) {
          const session = await fetch(`${process.env.NEXT_PUBLIC_SPEAKUP_API_URL}/session`, { cache: "no-store" });
          if (!session.ok) throw new Error("The local analysis session could not start.");
        }
        const [allProjects, nextLimits, examples] = await Promise.all([
          listAll((cursor) => run((jwt) => getProjects(jwt, cursor))),
          run(getAccountLimits),
          run(getExamples).catch((failure) => {
            if (failure instanceof ApiError && failure.status === 404) return null;
            throw failure;
          }),
        ]);
        const byProject = await Promise.all(allProjects.map((project) =>
          listAll((cursor) => run((jwt) => getProjectRecordings(jwt, project.project_id, cursor))),
        ));
        if (!active) return;
        const listedProjects = examples ? [...allProjects.filter((project) => project.project_id !== EXAMPLE_PROJECT_ID), examples.project] : allProjects;
        const listedRecordings = examples ? [...byProject.flat(), ...examples.recordings] : byProject.flat();
        // This load cleared the lists when it started, so anything in them now was added by a
        // save that finished meanwhile (a guest's take right after sign-in). The server's lists
        // may have been read before that save, so keep those items rather than dropping them.
        setProjects((added) => keepAdded(listedProjects, added, (project) => project.project_id));
        setRecordings((added) => keepAdded(listedRecordings, added, (recording) => recording.recording_id).filter((r) => !removed.current.has(r.recording_id)));
        setLimits({ ...limitsFallback, ...nextLimits } as Limits);
        setError(null);
        setLoadError(null);
      } catch (failure) {
        if (active) {
          setError(errorMessage(failure));
          setLoadError(errorMessage(failure));
        }
      } finally {
        if (active) setReady(true);
      }
    };
    void load();
    return () => { active = false; };
  }, [run, listAll, accounts, authReady, owner, loadAttempt]);

  const listTrash = useCallback((cursor?: string) => run((jwt) => getTrash(jwt, cursor)), [run]);
  const changeRecording = useCallback(async (recording: Recording, action: RecordingAction, confirmation?: string) => {
    if (recording.project_id === EXAMPLE_PROJECT_ID || isExampleRecording(recording.recording_id)) throw new Error("Example speeches are read-only.");
    const requestedOwner = owner;
    const result = await run((jwt) => manageRecording(jwt, recording, action, confirmation));
    if (currentOwner.current !== requestedOwner) return;
    const id = recording.recording_id;
    if (action === "restore") {
      removed.current.delete(id);
      setRecordings((items) => upsertRecording(items, result as Recording));
    } else {
      removed.current.add(id);
      setRecordings((items) => items.filter((item) => item.recording_id !== id));
    }
    setReviews((items) => { const next = { ...items }; delete next[id]; return next; });
    setAudioUrls((items) => { const next = { ...items }; delete next[id]; return next; });
  }, [run, owner]);

  const deleteProject = useCallback(async (projectId: string) => {
    if (projectId === EXAMPLE_PROJECT_ID) throw new Error("Example speeches are read-only.");
    const requestedOwner = owner;
    const result = await run((jwt) => deleteApiProject(jwt, projectId));
    if (currentOwner.current !== requestedOwner) return result.trashed_recordings;
    setProjects((items) => items.filter((item) => item.project_id !== projectId));
    setRecordings((items) => {
      for (const item of items) if (item.project_id === projectId) removed.current.add(item.recording_id);
      return items.filter((item) => item.project_id !== projectId);
    });
    return result.trashed_recordings;
  }, [run, owner]);

  const restoreProject = useCallback(async (projectId: string) => {
    await run((jwt) => restoreApiProject(jwt, projectId));
    // The restored attempts come back from the server's lists.
    removed.current.clear();
    reload();
  }, [run, reload]);

  const listDeletedProjects = useCallback(
    () => run((jwt) => listAll((cursor) => getDeletedProjects(jwt, cursor))),
    [run, listAll],
  );

  const createProject = useCallback(async (title: string, description: string) => {
    try {
      const project = await run((jwt) => createApiProject(jwt, title, description));
      setProjects((previous) => [...previous, project]);
      setError(null);
      return project.project_id;
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    }
  }, [run]);

  const createRecording = useCallback(async (projectId: string, audio: Blob, filename: string) => {
    if (projectId === EXAMPLE_PROJECT_ID) throw new Error("Example speeches are read-only.");
    try {
      const file = new File([audio], filename, { type: audio.type || "audio/wav" });
      const idempotencyKey = retryKeys.current.get(audio) ?? crypto.randomUUID();
      retryKeys.current.set(audio, idempotencyKey);
      const recordingId = await run((jwt) => reserveAndUploadRecording(jwt, projectId, file, undefined, idempotencyKey));
      const recording = await run((jwt) => isExampleRecording(recordingId) ? getExampleRecording(jwt, recordingId) : getRecording(jwt, recordingId));
      setRecordings((previous) => upsertRecording(previous, recording));
      retryKeys.current.delete(audio);
      setError(null);
      return recordingId;
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    }
  }, [run]);

  const refreshRecording = useCallback(async (recordingId: string) => {
    try {
      const recording = await run((jwt) => isExampleRecording(recordingId) ? getExampleRecording(jwt, recordingId) : getRecording(jwt, recordingId));
      if (!removed.current.has(recordingId)) setRecordings((previous) => upsertRecording(previous, recording));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    }
  }, [run]);

  const loadReview = useCallback(async (recordingId: string) => {
    try {
      const review = await run((jwt) => loadRecordingReview(jwt, recordingId));
      if (!removed.current.has(recordingId)) setReviews((previous) => ({ ...previous, [recordingId]: review }));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    }
  }, [run]);

  const loadAudio = useCallback(async (recordingId: string) => {
    try {
      const { download_url } = await run((jwt) => isExampleRecording(recordingId) ? getExampleDownloadUrl(jwt, recordingId) : getDownloadUrl(jwt, recordingId));
      if (!removed.current.has(recordingId)) setAudioUrls((previous) => ({ ...previous, [recordingId]: download_url }));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    }
  }, [run]);

  return <LiveContext.Provider value={{ listTrash, manageRecording: changeRecording, deleteProject, restoreProject, listDeletedProjects, live, ready, error, projects, recordings, reviews, audioUrls, limits, createProject, createRecording, refreshRecording, loadReview, loadAudio, loadError, reload }}>{children}</LiveContext.Provider>;
}

export function useAppStore(): Store {
  const demo = useDemoStore();
  const current = useContext(LiveContext);
  if (live) {
    if (!current) throw new Error("LiveProvider is missing");
    return current;
  }
  return {
    // Local sample data never fails to load; these defaults come first so a store can override them.
    loadError: null,
    reload: () => {},
    ...demo,
    live: false,
    error: null,
    refreshRecording: async () => {},
    loadReview: async () => {},
    loadAudio: async () => {},
  };
}

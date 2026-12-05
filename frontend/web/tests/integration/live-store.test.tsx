import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  manageRecording: vi.fn(),
  getTrash: vi.fn(),
  getProjects: vi.fn(),
  getExamples: vi.fn(),
  getExampleRecording: vi.fn(),
  getExampleDownloadUrl: vi.fn(),
  getProjectRecordings: vi.fn(),
  getAccountLimits: vi.fn(),
  createProject: vi.fn(),
  reserveAndUploadRecording: vi.fn(),
  getRecording: vi.fn(),
  loadRecordingReview: vi.fn(),
  getDownloadUrl: vi.fn(),
  deleteProject: vi.fn(),
  restoreProject: vi.fn(),
  getDeletedProjects: vi.fn(),
}));

vi.mock("@/lib/demo-store", () => ({ useDemoStore: () => ({ projects: [], recordings: [], reviews: {}, audioUrls: {}, ready: true, limits: {} }) }));
vi.mock("@/lib/api", () => ({
  EXAMPLE_PROJECT_ID: "example-project",
  isExampleRecording: (id: string) => id === "example-strong" || id === "example-improve",
  ApiError: class ApiError extends Error { constructor(public status: number, public code: string | undefined, message: string) { super(message); } },
  manageRecording: mocks.manageRecording,
  getTrash: mocks.getTrash,
  getProjects: mocks.getProjects,
  getExamples: mocks.getExamples,
  getExampleRecording: mocks.getExampleRecording,
  getExampleDownloadUrl: mocks.getExampleDownloadUrl,
  getProjectRecordings: mocks.getProjectRecordings,
  getAccountLimits: mocks.getAccountLimits,
  createProject: mocks.createProject,
  reserveAndUploadRecording: mocks.reserveAndUploadRecording,
  getRecording: mocks.getRecording,
  loadRecordingReview: mocks.loadRecordingReview,
  getDownloadUrl: mocks.getDownloadUrl,
  deleteProject: mocks.deleteProject,
  restoreProject: mocks.restoreProject,
  getDeletedProjects: mocks.getDeletedProjects,
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SPEAKUP_API_URL", "/api/speakup");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
  for (const mock of Object.values(mocks)) if ("mockReset" in mock) mock.mockReset();
  mocks.getProjects.mockResolvedValue({ items: [{ project_id: "p1", project_title: "Live project", description: "", created_at: "2025-01-01T00:00:00Z" }] });
  mocks.getExamples.mockResolvedValue({ project: { project_id: "example-project", project_title: "Example speeches", description: "", created_at: "2025-01-01T00:00:00Z" }, recordings: [{ project_id: "example-project", recording_id: "example-strong", created_at: "2025-01-01T00:00:00Z", status: "COMPLETE" }] });
  mocks.getExampleRecording.mockResolvedValue({ project_id: "example-project", recording_id: "example-strong", created_at: "2025-01-01T00:00:00Z", status: "COMPLETE" });
  mocks.getExampleDownloadUrl.mockResolvedValue({ download_url: "https://s3.example.test/example" });
  mocks.getProjectRecordings.mockResolvedValue({ items: [] });
  mocks.getAccountLimits.mockResolvedValue({ max_audio_upload_bytes: 1000, max_audio_duration_seconds: 60 });
  mocks.getRecording.mockResolvedValue({ project_id: "p1", recording_id: "r1", created_at: "2025-01-02T00:00:00Z", status: "PROCESSING" });
  mocks.createProject.mockResolvedValue({ project_id: "p2", project_title: "New", description: "", created_at: "2025-01-03T00:00:00Z" });
  mocks.reserveAndUploadRecording.mockResolvedValue("r1");
  mocks.loadRecordingReview.mockResolvedValue({ recording_id: "r1", transcript: { text: "Hello", items: [] }, feedback: null, analysis: { words_per_minute: 120 } });
  mocks.getDownloadUrl.mockResolvedValue({ download_url: "https://s3.example.test/audio" });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("live store API handoff", () => {
  it("reports a failed account load separately and loads again on reload", async () => {
    mocks.getProjects.mockRejectedValueOnce(new Error("Network down"));
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="load-error">{store.loadError ?? ""}</output>
        <output data-testid="projects">{store.projects.map((item) => item.project_id).join(",")}</output>
        <button onClick={store.reload}>Reload</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(screen.getByTestId("load-error").textContent).toBe("Network down"));
    expect(screen.getByTestId("projects").textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.getByTestId("projects").textContent).toContain("p1"));
    expect(screen.getByTestId("load-error").textContent).toBe("");
    expect(mocks.getProjects).toHaveBeenCalledTimes(2);
  });

  it("keeps a project and recording created while the account is still loading", async () => {
    // The account load lists projects slowly; meanwhile a save creates a project and a recording.
    let finishList!: (value: { items: unknown[] }) => void;
    mocks.getProjects.mockReturnValueOnce(new Promise((resolve) => { finishList = resolve; }));
    mocks.getRecording.mockResolvedValue({ project_id: "p2", recording_id: "r1", created_at: "2025-01-03T00:00:00Z", status: "UPLOADED" });
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="projects">{store.projects.map((item) => item.project_id).join(",")}</output>
        <output data-testid="recordings">{store.recordings.map((item) => item.recording_id).join(",")}</output>
        <output data-testid="ready">{String(store.ready)}</output>
        <button onClick={() => { void (async () => store.createRecording(await store.createProject("Warm-up", ""), new Blob(["audio"]), "take.webm"))(); }}>Save</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(mocks.getProjects).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByTestId("recordings").textContent).toBe("r1"));
    // The list was read before the save, so it doesn't include the new project.
    finishList({ items: [{ project_id: "p1", project_title: "Live project", description: "", created_at: "2025-01-01T00:00:00Z" }] });
    await waitFor(() => expect(screen.getByTestId("ready").textContent).toBe("true"));
    expect(screen.getByTestId("projects").textContent).toContain("p2");
    expect(screen.getByTestId("recordings").textContent).toContain("r1");
  });

  it("loads a shared example and never uploads into the example project", async () => {
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="example-audio">{store.audioUrls["example-strong"] ?? ""}</output>
        <button onClick={() => { void store.refreshRecording("example-strong"); void store.loadAudio("example-strong"); }}>Open example</button>
        <button onClick={() => { void Promise.resolve(store.createRecording("example-project", new Blob(["audio"]), "talk.wav")).catch(() => undefined); }}>Record into example</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(mocks.getExamples).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Open example" }));
    await waitFor(() => expect(screen.getByTestId("example-audio").textContent).toBe("https://s3.example.test/example"));
    expect(mocks.getExampleRecording).toHaveBeenCalledWith("", "example-strong");
    fireEvent.click(screen.getByRole("button", { name: "Record into example" }));
    expect(mocks.reserveAndUploadRecording).not.toHaveBeenCalled();
  });
  it("loads owner projects and limits from the API and creates a backend recording", async () => {
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="projects">{store.projects.map((item) => item.project_title).join(",")}</output>
        <output data-testid="recordings">{store.recordings.map((item) => item.recording_id).join(",")}</output>
        <output data-testid="limit">{store.limits.max_audio_upload_bytes}</output>
        <button onClick={() => void store.createRecording("p1", new Blob(["audio"], { type: "audio/wav" }), "talk.wav")}>Upload</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(screen.getByTestId("projects").textContent).toBe("Live project,Example speeches"));
    expect(screen.getByTestId("limit").textContent).toBe("1000");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(screen.getByTestId("recordings").textContent).toBe("example-strong,r1"));
    expect(mocks.reserveAndUploadRecording).toHaveBeenCalledWith("", "p1", expect.any(File), undefined, expect.any(String));
  });

  it("hydrates review and signed audio URL for the requested recording", async () => {
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="review">{store.reviews.r1?.transcript.text ?? ""}</output>
        <output data-testid="audio">{store.audioUrls.r1 ?? ""}</output>
        <button onClick={() => { void store.loadReview("r1"); void store.loadAudio("r1"); }}>Load results</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(mocks.getProjects).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Load results" }));
    await waitFor(() => expect(screen.getByTestId("review").textContent).toBe("Hello"));
    expect(screen.getByTestId("audio").textContent).toBe("https://s3.example.test/audio");
  });

  it("loads paginated projects, creates a project, and refreshes a recording", async () => {
    mocks.getProjects.mockReset().mockResolvedValueOnce({ items: [{ project_id: "p1", project_title: "First", description: "", created_at: "2025-01-01T00:00:00Z" }], next_cursor: "next" }).mockResolvedValueOnce({ items: [{ project_id: "p2", project_title: "Second", description: "", created_at: "2025-01-02T00:00:00Z" }] });
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="projects">{store.projects.map((item) => item.project_title).join(",")}</output>
        <output data-testid="recordings">{store.recordings.map((item) => item.recording_id).join(",")}</output>
        <button onClick={() => void store.createProject("New", "")}>Create</button>
        <button onClick={() => void store.refreshRecording("r1")}>Refresh recording</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(screen.getByTestId("projects").textContent).toBe("First,Second,Example speeches"));
    expect(mocks.getProjects.mock.calls.map((call) => call[1])).toEqual([undefined, "next"]);
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.getByTestId("projects").textContent).toContain("New"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh recording" }));
    await waitFor(() => expect(screen.getByTestId("recordings").textContent).toBe("example-strong,r1"));
  });

  it("reuses an idempotency key when retrying one failed upload", async () => {
    mocks.reserveAndUploadRecording.mockRejectedValueOnce(new Error("S3 unavailable")).mockResolvedValueOnce("r1");
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    const audio = new Blob(["audio"], { type: "audio/wav" });
    const failures: string[] = [];
    function Probe() {
      const store = useAppStore();
      return <>
        <output data-testid="error">{store.error}</output>
        <button onClick={() => { void Promise.resolve(store.createRecording("p1", audio, "talk.wav")).catch((error: Error) => failures.push(error.message)); }}>Upload</button>
      </>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(mocks.getProjects).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(screen.getByTestId("error").textContent).toBe("S3 unavailable"));
    expect(failures).toEqual(["S3 unavailable"]);
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(mocks.reserveAndUploadRecording).toHaveBeenCalledTimes(2));
    const keys = mocks.reserveAndUploadRecording.mock.calls.map((call) => call[4]);
    expect(keys[0]).toBe(keys[1]);
  });

  it("does not load project data when the local guest session fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 503 })));
    const { LiveProvider, useAppStore } = await import("@/lib/live-store");
    function Probe() {
      const store = useAppStore();
      return <output data-testid="state">{`${store.ready}:${store.projects.length}:${store.error}`}</output>;
    }
    render(<LiveProvider><Probe /></LiveProvider>);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("true:0:The local analysis session could not start."));
    expect(mocks.getProjects).not.toHaveBeenCalled();
  });

});


it("removes confirmed deletions from lists and playback caches, preserving the presentation", async () => {
  const recording = { project_id: "p1", recording_id: "r1", created_at: "2025-01-02T00:00:00Z", status: "COMPLETE" as const, revision: 3 };
  mocks.getProjectRecordings.mockResolvedValue({ items: [recording] });
  mocks.getDownloadUrl.mockResolvedValue({ download_url: "https://example.test/audio" });
  mocks.manageRecording.mockRejectedValueOnce(new Error("Conflict")).mockResolvedValueOnce({ ...recording, status: "DELETED" });
  const { LiveProvider, useAppStore } = await import("@/lib/live-store");
  function Probe() {
    const store = useAppStore();
    return <>
      <output data-testid="count">{store.recordings.filter((r) => r.recording_id === "r1").length}</output>
      <output data-testid="projects">{store.projects.length}</output>
      <output data-testid="audio">{store.audioUrls.r1 ?? "none"}</output>
      <button onClick={() => void store.loadAudio("r1")}>Play</button>
      <button onClick={() => void store.manageRecording(recording, "delete").catch(() => {})}>Delete</button>
    </>;
  }
  render(<LiveProvider><Probe /></LiveProvider>);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  fireEvent.click(screen.getByText("Play"));
  await waitFor(() => expect(screen.getByTestId("audio").textContent).toBe("https://example.test/audio"));
  fireEvent.click(screen.getByText("Delete"));
  await waitFor(() => expect(mocks.manageRecording).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId("count").textContent).toBe("1");
  fireEvent.click(screen.getByText("Delete"));
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("0"));
  expect(screen.getByTestId("audio").textContent).toBe("none");
  expect(Number(screen.getByTestId("projects").textContent)).toBeGreaterThan(0);
});


it("deletes a presentation with its attempts, lists it as deleted, and restores it from the server", async () => {
  const recording = { project_id: "p1", recording_id: "r1", created_at: "2025-01-02T00:00:00Z", status: "COMPLETE" as const };
  mocks.getProjectRecordings.mockResolvedValue({ items: [recording] });
  mocks.deleteProject.mockResolvedValue({ project: { project_id: "p1" }, trashed_recordings: 1 });
  mocks.restoreProject.mockResolvedValue({ project: { project_id: "p1" }, restored_recordings: 1 });
  mocks.getDeletedProjects.mockResolvedValueOnce({ items: [{ project_id: "p1", project_title: "Live project" }], next_cursor: "next" })
    .mockResolvedValueOnce({ items: [{ project_id: "p9", project_title: "Older" }] });
  const { LiveProvider, useAppStore } = await import("@/lib/live-store");
  let moved = -1;
  let deleted: string[] = [];
  function Probe() {
    const store = useAppStore();
    return <>
      <output data-testid="projects">{store.projects.map((p) => p.project_id).join(",")}</output>
      <output data-testid="recordings">{store.recordings.filter((r) => r.project_id === "p1").length}</output>
      <button onClick={() => void store.deleteProject("p1").then((n) => { moved = n; })}>Delete presentation</button>
      <button onClick={() => void store.listDeletedProjects().then((items) => { deleted = items.map((p) => p.project_id); })}>List</button>
      <button onClick={() => void store.restoreProject("p1")}>Restore</button>
      <button onClick={() => void store.deleteProject("example-project").catch((error: Error) => { deleted = [error.message]; })}>Delete example</button>
    </>;
  }
  render(<LiveProvider><Probe /></LiveProvider>);
  await waitFor(() => expect(screen.getByTestId("recordings").textContent).toBe("1"));
  fireEvent.click(screen.getByText("Delete presentation"));
  await waitFor(() => expect(moved).toBe(1));
  expect(screen.getByTestId("projects").textContent).not.toContain("p1");
  expect(screen.getByTestId("recordings").textContent).toBe("0");
  fireEvent.click(screen.getByText("List"));
  await waitFor(() => expect(deleted).toEqual(["p1", "p9"]));
  expect(mocks.getDeletedProjects).toHaveBeenLastCalledWith("", "next");
  const loadsBefore = mocks.getProjects.mock.calls.length;
  fireEvent.click(screen.getByText("Restore"));
  await waitFor(() => expect(mocks.restoreProject).toHaveBeenCalledWith("", "p1"));
  // Restoring reloads the account from the server so the restored attempts reappear.
  await waitFor(() => expect(mocks.getProjects.mock.calls.length).toBeGreaterThan(loadsBefore));
  fireEvent.click(screen.getByText("Delete example"));
  await waitFor(() => expect(deleted).toEqual(["Example speeches are read-only."]));
});

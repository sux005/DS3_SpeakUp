import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Recording, RecordingReview } from "@/lib/types";
import { pause, summaryMetrics } from "../fixtures";

const harness = vi.hoisted(() => ({
  params: { projectId: "project-1", recordingId: "recording-1" },
  router: { push: vi.fn() },
  store: {
    projects: [] as Project[],
    recordings: [] as Recording[],
    reviews: {} as Record<string, RecordingReview>,
    audioUrls: {} as Record<string, string>,
    limits: { max_audio_upload_bytes: 104_857_600, max_audio_duration_seconds: 600 },
    ready: true,
    createProject: vi.fn(() => "created-project"),
    createRecording: vi.fn(() => "created-recording"),
    loadError: null as string | null,
    reload: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => harness.params,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => harness.router,
}));
vi.mock("next/image", () => ({ default: (props: Record<string, unknown>) => createElement("img", { ...props, alt: String(props.alt ?? "") }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a> }));
vi.mock("@/components/PageHeading", () => ({
  pageColumn: "",
  PageShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
  PageHeading: ({ crumb, title, subtitle, action }: { crumb: string; title: React.ReactNode; subtitle: string; action?: React.ReactNode }) => <header><span>{crumb}</span><h1>{title}</h1>{action}<p>{subtitle}</p></header>,
}));
vi.mock("@/components/RecorderUploader", () => ({
  RecorderUploader: (() => {
    const audio = new Blob(["audio"], { type: "audio/wav" });
    function RecorderUploaderMock({ onSubmit, onStatusChange, submitLabel = "Analyze demo recording" }: { onSubmit: (blob: Blob, name: string) => void | Promise<void>; onStatusChange?: (status: string) => void; submitLabel?: string }) {
      return <>
        <button type="button" onClick={() => { void Promise.resolve(onSubmit(audio, "test.wav")).catch(() => undefined); }}>{submitLabel}</button>
        <button type="button" onClick={() => onStatusChange?.("ready")}>Mock: take recorded</button>
      </>;
    }
    return RecorderUploaderMock;
  })(),
}));
vi.mock("@/components/ProgressCharts", () => ({ ProgressCharts: ({ takes }: { takes: Recording[] }) => <div data-testid="charts">charts:{takes.length}</div> }));
vi.mock("@/components/AudioReviewPlayer", () => ({
  AudioReviewPlayer: ({ moments, onMomentSelect, seekRequest }: { seekRequest?: { seconds: number }; moments: Array<{ label: string; observation?: string; nextStep?: string; playFrom?: number }>; onMomentSelect?: (moment: { at: number; label: string; observation?: string; nextStep?: string }) => void }) => <div data-testid="player" data-seek={seekRequest?.seconds}>{moments.map((moment, index) => <button key={index} type="button" data-play-from={moment.playFrom} onClick={() => onMomentSelect?.({ ...moment, at: index })}>{moment.label}</button>)}</div>,
}));
vi.mock("@/lib/demo-store", () => ({ useDemoStore: () => harness.store }));

import Home from "@/app/page";
import ProjectPage from "@/app/projects/[projectId]/page";
import NewAttemptPage from "@/app/projects/[projectId]/new/page";
import AnalyzingPage from "@/app/recordings/[recordingId]/analyzing/page";
import ResultsPage from "@/app/recordings/[recordingId]/page";

const project = (id = "project-1"): Project => ({ project_id: id, project_title: "Demo project", description: "", created_at: "2025-01-01T00:00:00.000Z" });
const recording = (id: string, status: Recording["status"] = "COMPLETE", projectId = "project-1"): Recording => ({ project_id: projectId, recording_id: id, created_at: "2025-01-02T00:00:00.000Z", status });

beforeEach(() => {
  harness.store.loadError = null;
  harness.store.reload.mockClear();
  harness.params.projectId = "project-1";
  harness.params.recordingId = "recording-1";
  harness.router.push.mockReset();
  harness.store.projects = [project()];
  harness.store.recordings = [recording("recording-1")];
  harness.store.reviews = {};
  harness.store.audioUrls = {};
  harness.store.ready = true;
  harness.store.createProject.mockReset().mockReturnValue("created-project");
  harness.store.createRecording.mockReset().mockReturnValue("created-recording");
});
afterEach(() => cleanup());

describe("home walkthrough", () => {
  // jsdom has no modal dialogs; open and close them as a browser would.
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
    harness.store.projects = [];
    harness.store.recordings = [];
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  });

  const welcome = () => screen.queryByRole("region", { name: "Welcome from your guide" });
  // The walkthrough is replayed from the Help menu.
  const showAround = () => {
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    fireEvent.click(screen.getByRole("button", { name: /Show me around/ }));
  };

  it("welcomes a first-time visitor in the scene, then points at the real starting controls", async () => {
    render(<Home />);
    const guide = welcome()!;
    // Part of the page rather than a modal: nothing is dimmed and focus is not moved.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(within(guide).getByRole("heading", { name: "Hey! Ready to practice together?" })).toBeTruthy();
    fireEvent.click(within(guide).getByRole("button", { name: "Next" }));
    expect(within(guide).getByRole("heading", { name: "How a practice goes" })).toBeTruthy();
    fireEvent.click(within(guide).getByRole("button", { name: "Next" }));
    fireEvent.click(within(guide).getByRole("button", { name: "Show me around" }));
    expect(welcome()).toBeNull();

    // The tips are not modal: the page stays usable while each control is outlined.
    const tips = await screen.findByRole("region", { name: "Walkthrough" });
    expect(within(tips).getByRole("heading", { name: "Guided practice" })).toBeTruthy();
    const practice = screen.getByRole("link", { name: "Try a 2-minute practice speech" });
    await waitFor(() => expect(practice.getAttribute("data-tour-active")).toBe("true"));
    expect((screen.getByRole("button", { name: "+ New presentation" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(tips).getByRole("button", { name: "Next" }));
    expect(within(tips).getByRole("heading", { name: "Your own presentation" })).toBeTruthy();
    expect(practice.hasAttribute("data-tour-active")).toBe(false);
    fireEvent.click(within(tips).getByRole("button", { name: "Next" }));
    // The site navigation is not on this test page, so that step is left out.
    expect(within(tips).getByRole("heading", { name: "Help is here" })).toBeTruthy();
    fireEvent.click(within(tips).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "Walkthrough" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(practice));
    expect(JSON.parse(window.localStorage.getItem("speakup-walkthrough")!).welcome).toBe("done");
  });

  it("skips with Escape or Skip, remembers it, and can be replayed", async () => {
    const { unmount } = render(<Home />);
    fireEvent.keyDown(within(welcome()!).getByRole("button", { name: "Next" }), { key: "Escape" });
    expect(welcome()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 })));
    expect(JSON.parse(window.localStorage.getItem("speakup-walkthrough")!)).toEqual({ welcome: "skipped", tips: { recorder: true, results: true } });
    unmount();

    render(<Home />);
    expect(welcome()).toBeNull();
    showAround();
    expect(welcome()).toBeTruthy();
    // A replay was asked for, so focus moves to the guide's message.
    await waitFor(() => expect(document.activeElement).toBe(within(welcome()!).getByRole("heading", { name: "Hey! Ready to practice together?" })));
    fireEvent.click(within(welcome()!).getByRole("button", { name: "Skip intro" }));
    expect(welcome()).toBeNull();
  });

  it("does not interrupt returning users, or anyone who finished the earlier intro, but offers a replay", () => {
    harness.store.projects = [project()];
    harness.store.recordings = [recording("recording-1")];
    const { unmount } = render(<Home />);
    expect(welcome()).toBeNull();
    showAround();
    expect(welcome()).toBeTruthy();
    unmount();

    window.localStorage.clear();
    window.localStorage.setItem("speakup-intro-done", "1");
    harness.store.projects = [];
    harness.store.recordings = [];
    render(<Home />);
    expect(welcome()).toBeNull();
  });

  it("never opens over the new-presentation recorder, and hides Replay while it is open", () => {
    window.localStorage.setItem("speakup-walkthrough", JSON.stringify({ welcome: "done", tips: {} }));
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(screen.queryByRole("button", { name: /Show me around/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(welcome()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel new presentation" }));
    // Closing the recorder does not open anything unprompted.
    expect(welcome()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(screen.getByRole("button", { name: /Show me around/ })).toBeTruthy();
  });

  it("does not bring a replayed welcome back after starting a presentation", () => {
    harness.store.projects = [project()];
    harness.store.recordings = [recording("recording-1")];
    window.localStorage.setItem("speakup-walkthrough", JSON.stringify({ welcome: "done", tips: { recorder: true } }));
    render(<Home />);
    showAround();
    expect(welcome()).toBeTruthy();
    const newButton = screen.getByRole("button", { name: "+ New presentation" });
    fireEvent.click(newButton);
    expect(welcome()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(welcome()).toBeNull();
  });

  it("still works for this visit when browser storage is blocked", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<Home />);
    fireEvent.click(within(welcome()!).getByRole("button", { name: "Skip intro" }));
    expect(welcome()).toBeNull();
    getItem.mockRestore();
    setItem.mockRestore();
    // Storage works again: replaying saves normally and clears the in-memory copy.
    showAround();
    expect(welcome()).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem("speakup-walkthrough")!).welcome).toBe("pending");
  });
});

describe("home and project routes", () => {
  it("shows the shared examples separately and keeps their project read-only", () => {
    harness.store.projects = [project(), { ...project("example-project"), project_title: "Example speeches" }];
    harness.store.recordings = [recording("recording-1"), recording("example-strong", "COMPLETE", "example-project"), recording("example-improve", "COMPLETE", "example-project")];
    render(<Home />);
    expect(screen.getByRole("link", { name: /Explore the example speeches/ }).getAttribute("href")).toBe("/projects/example-project");
    expect(screen.queryByRole("heading", { name: "Other presentations" })).toBeNull();
    cleanup();

    harness.params.projectId = "example-project";
    render(<ProjectPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Example speeches" })).toBeTruthy();
    expect(screen.getByText("Stronger delivery")).toBeTruthy();
    expect(screen.getByText("Room to improve")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "+ New attempt" })).toBeNull();
    cleanup();

    render(<NewAttemptPage />);
    expect(screen.getByText("Example speeches are read-only.")).toBeTruthy();
    expect(harness.store.createRecording).not.toHaveBeenCalled();
  });
  it("features the most recently worked-on presentation and lists the others", () => {
    harness.store.projects = [project("project-1"), { ...project("project-2"), project_title: "Second talk" }];
    harness.store.recordings = [recording("recording-1"), { ...recording("recording-2", "PROCESSING", "project-2"), created_at: "2025-02-01T00:00:00.000Z" }];
    render(<Home />);
    const featured = screen.getByRole("article");
    expect(within(featured).getByText("Pick up where you left off")).toBeTruthy();
    expect(within(featured).getByRole("heading", { name: "Second talk" })).toBeTruthy();
    expect(within(featured).getByText("Take 01 is processing")).toBeTruthy();
    expect(within(featured).getByRole("link", { name: "View status" }).getAttribute("href")).toBe("/recordings/recording-2/analyzing");
    expect(within(featured).getByRole("link", { name: "+ New attempt" }).getAttribute("href")).toBe("/projects/project-2/new");
    expect(screen.getByRole("heading", { name: "Other presentations" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Demo project" })).toBeTruthy();
  });

  it.each([
    ["COMPLETE", "Take 01 is recorded", "Review take 01"],
    ["FAILED", "Take 01 failed", null],
    ["DELETED", "0 attempts", null],
  ] as const)("describes a %s latest attempt honestly", (status, note, action) => {
    harness.store.recordings = [recording("recording-1", status)];
    render(<Home />);
    expect(screen.getByText(note)).toBeTruthy();
    if (action) expect(screen.getByRole("link", { name: action }).getAttribute("href")).toBe("/recordings/recording-1");
    else expect(screen.queryByRole("link", { name: /Review|View status/ })).toBeNull();
  });

  it.each([
    ["scored", { rubric_status: "scored" as const }, "Take 01 is scored"],
    ["too short", { rubric_status: "insufficient_speech" as const, rubric_scores: { speaking_rate: null, filler_words: null, pauses_inside_sentences: null } }, "Take 01 is too short to score"],
    ["measured without scores", { rubric_scores: { speaking_rate: null, filler_words: null, pauses_inside_sentences: null } }, "Take 01 is measured, not scored"],
  ])("labels a %s latest attempt from its rubric scores, not just its measurements", (_name, metrics, note) => {
    harness.store.recordings = [{ ...recording("recording-1", "COMPLETE"), summary_metrics: summaryMetrics(metrics) }];
    render(<Home />);
    expect(screen.getByText(note)).toBeTruthy();
  });

  it("counts one attempt in the singular and links to a scored review only when one exists", () => {
    render(<Home />);
    expect(screen.getByText("1 attempt")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "See what a finished review looks like" })).toBeNull();
    cleanup();

    harness.store.reviews = { "recording-1": { analysis: {} } as unknown as RecordingReview };
    render(<Home />);
    expect(screen.getByRole("link", { name: "See what a finished review looks like" }).getAttribute("href")).toBe("/recordings/recording-1");
  });

  it("shows loading and empty presentation states", () => {
    harness.store.ready = false;
    render(<Home />);
    expect(screen.getByRole("status", { name: "Loading local presentations…" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "+ New presentation" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    harness.store.ready = true;
    harness.store.projects = [];
    render(<Home />);
    // A first visit shows the two starting paths instead of an empty list.
    expect(screen.queryByText(/No presentations yet/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Your presentations" })).toBeNull();
    expect(screen.getByRole("link", { name: "Try a 2-minute practice speech" }).getAttribute("href")).toBe("/practice");
    expect((screen.getByRole("button", { name: "+ New presentation" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("link", { name: "2-minute practice" })).toBeNull();
  });

  it("offers the practice speech as a second button once there are presentations", () => {
    render(<Home />);
    expect(screen.getByRole("link", { name: "2-minute practice" }).getAttribute("href")).toBe("/practice");
    expect(screen.queryByText("New here? Start with a warm-up")).toBeNull();
  });

  it("toggles the home form and submits a custom titled presentation", async () => {
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    fireEvent.change(screen.getByPlaceholderText("Defaults to today’s date"), { target: { value: "  Talk  " } });
    expect(harness.store.createProject).not.toHaveBeenCalled();
    expect(harness.store.createRecording).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" }));
    expect(harness.store.createProject).toHaveBeenCalledWith("Talk", "");
    await waitFor(() => expect(harness.store.createRecording).toHaveBeenCalled());
    await waitFor(() => expect(harness.router.push).toHaveBeenCalledWith("/recordings/created-recording/analyzing"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Start with your audio")).toBeNull();
  });

  it("asks before Cancel drops a recorded take, and keeps the form when declined", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    fireEvent.click(screen.getByRole("button", { name: "Mock: take recorded" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("hasn’t been analyzed"));
    expect(screen.getByText("Start with your audio")).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Start with your audio")).toBeNull();
    confirm.mockRestore();
  });

  it("cancels the recorder from inside its panel, asking first when there is a take, and returns focus", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    fireEvent.click(screen.getByRole("button", { name: "Mock: take recorded" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel new presentation" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("hasn’t been analyzed"));
    expect(screen.getByText("Start with your audio")).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel new presentation" }));
    expect(screen.queryByText("Start with your audio")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ New presentation" })));
    confirm.mockRestore();
  });

  it("makes the recent card's New attempt secondary while the new-presentation recorder is open", () => {
    render(<Home />);
    const newAttempt = () => within(screen.getByText("Pick up where you left off").closest("section")!).getByRole("link", { name: "+ New attempt" });
    expect(newAttempt().className).toContain("bg-amber");
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    expect(newAttempt().className).toContain("bg-card");
    expect(newAttempt().className).not.toContain("bg-amber");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(newAttempt().className).toContain("bg-amber");
  });

  it("shows a failed load with Try again instead of an empty presentation list", () => {
    harness.store.projects = [];
    harness.store.recordings = [];
    harness.store.loadError = "Network down";
    render(<Home />);
    expect(screen.getByText("Your presentations couldn’t load.")).toBeTruthy();
    expect(screen.queryByText("No presentations yet.")).toBeNull();
    expect(screen.getAllByText("Network down")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(harness.store.reload).toHaveBeenCalledOnce();
  });

  it("shows a failed load instead of Presentation not found", () => {
    harness.store.projects = [];
    harness.store.loadError = "Network down";
    render(<ProjectPage />);
    expect(screen.getByText("Your presentations couldn’t load.")).toBeTruthy();
    expect(screen.queryByText("Presentation not found.")).toBeNull();
  });

  it("closes the empty form without asking", () => {
    const confirm = vi.spyOn(window, "confirm");
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByText("Start with your audio")).toBeNull();
    confirm.mockRestore();
  });

  it("centers the new presentation form when it opens", () => {
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    try {
      render(<Home />);
      fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
      expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "center" }));
    } finally {
      if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("reuses the created project when recording upload is retried", async () => {
    harness.store.createRecording
      .mockImplementationOnce(() => { throw new Error("upload failed"); })
      .mockReturnValue("retry-recording");
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
    const submit = screen.getByRole("button", { name: "Analyze demo recording" });
    fireEvent.click(submit);
    await waitFor(() => expect(harness.store.createRecording).toHaveBeenCalledTimes(1));
    fireEvent.click(submit);
    await waitFor(() => expect(harness.router.push).toHaveBeenCalledWith("/recordings/retry-recording/analyzing"));
    expect(harness.store.createProject).toHaveBeenCalledTimes(1);
    expect(harness.store.createRecording).toHaveBeenCalledTimes(2);
    expect((harness.store.createRecording.mock.calls[0] as unknown[])[0]).toBe((harness.store.createRecording.mock.calls[1] as unknown[])[0]);
  });

  it("renders project status rows and action links for complete, failed, and processing takes", () => {
    harness.store.recordings = [
      { ...recording("complete"), summary_metrics: summaryMetrics({ fillers_per_100_words: 1, pauses_per_speaking_minute: 2 }) },
      recording("failed", "FAILED"),
      recording("processing", "PROCESSING"),
      recording("local-complete", "COMPLETE"),
    ];
    render(<ProjectPage />);
    expect(screen.getByText("4 attempts · Created Jan 1, 2025")).toBeTruthy();
    expect(screen.getByText(/Local demo/)).toBeTruthy();
    expect(screen.getByText("Processing…")).toBeTruthy();
    expect(screen.getAllByText("Review →").map((node) => node.getAttribute("href"))).toEqual(["/recordings/local-complete", "/recordings/complete"]);
    expect(screen.getByText("Status →").getAttribute("href")).toBe("/recordings/processing/analyzing");
    expect(screen.getByTestId("charts").textContent).toContain("charts:4");
    // The column shows speaking time (what the 60 s minimum counts), not the first-to-last-word span.
    expect(screen.getByText("Date / speaking time")).toBeTruthy();
    expect(screen.getByText(/· 00:09 speaking time$/)).toBeTruthy();
  });

  it("describes removed attempts as removed and failed ones by their reason, never as processing", () => {
    harness.store.recordings = [
      { ...recording("failed", "FAILED"), failure_reason: "The recording could not be transcribed." },
      recording("deleted", "DELETED"),
      recording("purging", "PURGE_PENDING"),
    ];
    render(<ProjectPage />);
    expect(screen.queryByText("Processing…")).toBeNull();
    expect(screen.queryByText("Status →")).toBeNull();
    expect(screen.getByText("The recording could not be transcribed.")).toBeTruthy();
    expect(screen.queryByText("Removed")).toBeNull();
    expect(screen.getByText("1 attempt · Created Jan 1, 2025")).toBeTruthy();
  });

  it("handles missing projects on project and new-attempt routes", () => {
    harness.params.projectId = "missing";
    harness.store.projects = [];
    render(<ProjectPage />);
    expect(screen.getByText("Presentation not found.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "All presentations" }).getAttribute("href")).toBe("/");
    render(<NewAttemptPage />);
    expect(screen.getAllByText("Presentation not found.")).toHaveLength(2);
  });

  it("submits a new attempt for the current project and navigates to its status", async () => {
    render(<NewAttemptPage />);
    expect(screen.getByRole("heading", { name: "Record or upload" })).toBeTruthy();
    expect(screen.getByText(/preview it before submitting/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" }));
    expect(harness.store.createRecording).toHaveBeenCalledWith("project-1", expect.any(Blob), "test.wav");
    await waitFor(() => expect(harness.router.push).toHaveBeenCalledWith("/recordings/created-recording/analyzing"));
  });
});

describe("analyzing route", () => {
  it.each([
    ["AWAITING_UPLOAD", "Adding audio…"],
    ["PROCESSING", "Simulating timestamp alignment…"],
    ["TRANSCRIBING", "Simulating measurements…"],
    ["ANALYZED", "Simulating coaching stage…"],
  ] as const)("marks the current %s stage", (status, message) => {
    harness.store.recordings = [recording("recording-1", status)];
    render(<AnalyzingPage />);
    expect(screen.getByText(message).closest("li")?.getAttribute("aria-current")).toBe("step");
    expect(screen.queryByRole("link", { name: "See results →" })).toBeNull();
  });

  it("supports listening goals and completed local demo without analysis", () => {
    harness.store.recordings = [recording("recording-1", "COMPLETE")];
    render(<AnalyzingPage />);
    expect(screen.getByRole("heading", { name: "Demo processing complete" })).toBeTruthy();
    expect(screen.getByText(/no transcript or scores/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pace" }));
    expect(screen.getByText("Where did you give your audience time to absorb an idea?")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See results →" }).getAttribute("href")).toBe("/recordings/recording-1");
  });

  it.each([["FAILED", "Analysis failed"], ["DELETED", "Recording unavailable"], ["PURGE_PENDING", "Recording unavailable"]] as const)("renders %s status", (status, title) => {
    harness.store.recordings = [recording("recording-1", status)];
    render(<AnalyzingPage />);
    expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Analysis stages" })).toBeNull();
  });
});

describe("results route", () => {
  it.each([
    ["FAILED", "Analysis failed", "This take didn’t make it through."],
    ["DELETED", "Recording unavailable", "This recording is no longer here."],
    ["PURGE_PENDING", "Recording unavailable", "This recording is no longer here."],
    ["PROCESSING", "Results not ready", "This recording is not ready yet."],
  ] as const)("names a %s recording for what it is, with a page heading", (status, heading, message) => {
    harness.store.recordings = [{ ...recording("recording-1", status), failure_reason: status === "FAILED" ? "The recording could not be transcribed." : undefined }];
    render(<ResultsPage />);
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    const processing = status === "PROCESSING";
    expect(screen.queryByText("It is still being processed.") !== null).toBe(processing);
    expect(screen.queryByRole("link", { name: "View status" }) !== null).toBe(processing);
    if (status === "FAILED") {
      expect(screen.getByText(/The recording could not be transcribed\./)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Try another attempt" }).getAttribute("href")).toBe("/projects/project-1/new");
    }
    if (!processing) expect(screen.getByRole("link", { name: "Back to presentation" }).getAttribute("href")).toBe("/projects/project-1");
  });

  it("labels an example review and omits personal practice actions", () => {
    harness.params.recordingId = "example-strong";
    harness.store.projects = [{ ...project("example-project"), project_title: "Example speeches" }];
    harness.store.recordings = [recording("example-strong", "COMPLETE", "example-project")];
    render(<ResultsPage />);
    expect(screen.getByRole("heading", { name: "Example review" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "New attempt →" })).toBeNull();
    expect(screen.queryByTestId("charts")).toBeNull();
  });
  it("shows no-analysis messaging for a complete local recording", () => {
    render(<ResultsPage />);
    expect(screen.getByRole("heading", { name: "Your demo recording" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Analysis is not connected" })).toBeTruthy();
    expect(screen.queryByText("Transcript")).toBeNull();
    expect(screen.getAllByRole("link", { name: "New attempt →" })[0].getAttribute("href")).toBe("/projects/project-1/new");
  });

  it("renders review categories, transcript, and selected feedback moments", () => {
    harness.store.reviews = {
      "recording-1": {
        recording_id: "recording-1",
        transcript: { text: "Hello world.", items: [
          { type: "pronunciation", start_time: "0", end_time: "1", alternatives: [{ content: "Hello" }] },
          { type: "punctuation", alternatives: [{ content: "." }] },
        ] },
        summary_metrics: summaryMetrics({ duration_seconds: 4, words_per_minute: 140 }),
        analysis: { ...summaryMetrics({ duration_seconds: 4, words_per_minute: 140, fillers_per_100_words: 1, pauses_per_speaking_minute: 2, rubric_scores: { speaking_rate: 4, filler_words: 4, pauses_inside_sentences: 3 } }), filler_occurrences: [], pauses: [], long_pauses: [] },
        feedback: { feedback: "Keep the opening clear.", categories: { general: { observation: "Strong point", next_step: "Keep going" }, pace: { observation: "Good pace", next_step: "Pause once" } }, moments: [{ id: "m1", start_seconds: 0, end_seconds: 1, text: "Opening", kind: "strength", observation: "Clear", next_step: "Repeat" }] },
      },
    };
    render(<ResultsPage />);
    expect(screen.getByRole("heading", { name: "Your results" })).toBeTruthy();
    const scores = screen.getByRole("region", { name: "Your scores" });
    expect(within(scores).getAllByRole("article")).toHaveLength(3);
    expect(within(scores).getByText("140")).toBeTruthy();
    expect(within(scores).getByText("Good pace")).toBeTruthy();
    expect(within(scores).getByText(/Pause once/)).toBeTruthy();
    expect(screen.getByText("Hello.")).toBeTruthy();
    // The takeaway comes first and uses the coach's own words.
    const takeaway = screen.getByRole("region", { name: "Your takeaway" });
    expect(within(takeaway).getByText("Keep the opening clear.")).toBeTruthy();
    expect(within(takeaway).getByText("Strong point")).toBeTruthy();
    expect(within(takeaway).getByText("“Opening”")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Your next practice step" })).getByText("Keep going")).toBeTruthy();
    // Evidence sits in the review panel beside the player and transcript.
    const review = screen.getByRole("region", { name: "Listen back" });
    expect(within(review).getByRole("heading", { name: "Moments to replay" })).toBeTruthy();
    expect(within(review).getByText("Hello.")).toBeTruthy();
    // Both entry points add an attempt to this presentation.
    expect(screen.getAllByRole("link", { name: "New attempt →" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "New attempt →" })[0].getAttribute("href")).toBe("/projects/project-1/new");
    fireEvent.click(screen.getByRole("button", { name: "Strength" }));
    expect(screen.getAllByText("Clear")).toHaveLength(3);
    expect(screen.getByText(/Repeat/)).toBeTruthy();
  });

  // Regression: a pause chosen in Moments to replay must start at the word
  // before it, so "I want [pause] food" plays "want", the silence, then "food".
  it("starts a pause chosen in Moments to replay at the word before it", () => {
    harness.store.audioUrls = { "recording-1": "blob:audio" };
    const word = (content: string, start: string, end: string) => ({ type: "pronunciation", start_time: start, end_time: end, alternatives: [{ content }] });
    harness.store.reviews = {
      "recording-1": {
        recording_id: "recording-1",
        transcript: { text: "I want food.", items: [
          word("I", "7.0", "7.2"),
          word("want", "7.4", "8.0"),
          word("food", "8.8", "9.3"),
          { type: "punctuation", alternatives: [{ content: "." }] },
        ] },
        summary_metrics: summaryMetrics({ duration_seconds: 60 }),
        analysis: {
          ...summaryMetrics({ duration_seconds: 60, words_per_minute: 140, fillers_per_100_words: 1, pauses_per_speaking_minute: 2, rubric_scores: { speaking_rate: 4, filler_words: 3, pauses_inside_sentences: 3 } }),
          filler_occurrences: [{ start_seconds: 30, end_seconds: 30.4, filler: "um" }],
          pauses: [
            pause(8.0, 8.8),
            // Before the first word, so there is no word to start from.
            pause(0.5, 1.2),
          ],
          long_pauses: [],
        },
        feedback: null,
      },
    };
    render(<ResultsPage />);
    const replay = within(screen.getByRole("region", { name: "Listen back" }));
    const player = screen.getByTestId("player");
    expect(player.getAttribute("data-seek")).toBeNull();

    fireEvent.click(replay.getByRole("button", { name: "Play 00:08", description: "Pause inside a sentence, 0.8 s" }));
    expect(player.getAttribute("data-seek")).toBe("7.4");
    // The timeline marker for the same pause starts from "want" too.
    expect(within(player).getByRole("button", { name: "Pause inside sentence, 0.8 s" }).getAttribute("data-play-from")).toBe("7.4");

    // With no word before it, a short lead-in, clamped to zero.
    fireEvent.click(replay.getByRole("button", { name: "Play 00:00", description: "Pause inside a sentence, 0.7 s" }));
    expect(player.getAttribute("data-seek")).toBe("0");

    // A filler is unchanged: it plays from its own time.
    fireEvent.click(replay.getByRole("button", { name: "Play 00:30", description: "Filler “um”" }));
    expect(player.getAttribute("data-seek")).toBe("30");

    // Back to the first pause: it seeks there again.
    fireEvent.click(replay.getByRole("button", { name: "Play 00:08", description: "Pause inside a sentence, 0.8 s" }));
    expect(player.getAttribute("data-seek")).toBe("7.4");
  });

  it("guards missing and incomplete recordings", () => {
    harness.params.recordingId = "unknown";
    render(<ResultsPage />);
    expect(screen.getByText("Recording not found.")).toBeTruthy();
    harness.params.recordingId = "recording-1";
    harness.store.recordings = [recording("recording-1", "PROCESSING")];
    render(<ResultsPage />);
    expect(screen.getByText("This recording is not ready yet.")).toBeTruthy();
  });
});

it("keeps the optional description and take after failure and reuses the presentation on retry", async () => {
  harness.store.createRecording.mockRejectedValueOnce(new Error("Upload failed"));
  render(<Home />);
  fireEvent.click(screen.getByRole("button", { name: "+ New presentation" }));
  fireEvent.change(screen.getByLabelText("Description (optional)"), { target: { value: "My practice goals" } });
  fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" }));
  await waitFor(() => expect(harness.store.createRecording).toHaveBeenCalledTimes(1));
  expect(harness.store.createProject).toHaveBeenCalledWith(expect.any(String), "My practice goals");
  expect((screen.getByLabelText("Description (optional)") as HTMLTextAreaElement).value).toBe("My practice goals");
  fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" }));
  await waitFor(() => expect(harness.store.createRecording).toHaveBeenCalledTimes(2));
  expect(harness.store.createProject).toHaveBeenCalledTimes(1);
});

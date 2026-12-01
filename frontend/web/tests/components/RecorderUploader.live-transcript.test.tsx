import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecorderUploader } from "@/components/RecorderUploader";
import * as auth from "@/lib/auth";
import * as awsTranscription from "@/lib/live-transcription";
import { hasUnsavedRecording } from "@/lib/unsaved-recording";

type ResultHandler = (event: {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}) => void;

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = vi.fn(() => true);
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start = vi.fn(() => { this.state = "recording"; });
  pause = vi.fn(() => { this.state = "paused"; });
  resume = vi.fn(() => { this.state = "recording"; });
  stop = vi.fn(() => {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"], { type: this.mimeType }) });
    this.onstop?.();
  });

  constructor(public stream: MediaStream, options?: MediaRecorderOptions) {
    this.mimeType = options?.mimeType ?? this.mimeType;
    FakeRecorder.instances.push(this);
  }
}

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onresult?: ResultHandler;
  onerror?: (event: { error: string }) => void;
  onend?: () => void;
  start = vi.fn(() => undefined);
  stop = vi.fn(() => undefined);

  constructor() {
    FakeRecognition.instances.push(this);
  }

  emitResult(transcript: string, isFinal = false) {
    this.emitResults([{ transcript, isFinal }]);
  }

  emitResults(results: Array<{ transcript: string; isFinal: boolean }>) {
    this.onresult?.({
      resultIndex: 0,
      results: results.map(({ transcript, isFinal }) => ({ isFinal, 0: { transcript } })),
    });
  }
}

function installRecordingMocks() {
  const tracks = [{ stop: vi.fn() }];
  const stream = { getTracks: () => tracks };
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
  });
  Object.defineProperty(window, "MediaRecorder", { configurable: true, value: FakeRecorder });
  Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
  Object.defineProperty(window, "webkitSpeechRecognition", { configurable: true, value: undefined });
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:preview") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
}

async function beginRecording(label = "Record audio") {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: label }));
  });
  await act(async () => { vi.advanceTimersByTime(3000); });
}

describe("RecorderUploader live transcript", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
    });
    FakeRecorder.instances = [];
    FakeRecognition.instances = [];
    FakeRecorder.isTypeSupported.mockClear();
    installRecordingMocks();
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("starts the signed-in AWS stream after the countdown and aborts it on pause", async () => {
    vi.stubEnv("NEXT_PUBLIC_SPEAKUP_AWS_STREAMING", "1");
    vi.spyOn(auth, "useAuth").mockReturnValue({
      user: { sub: "speaker", email: "speaker@example.test", google: false },
      getAccessToken: async () => "test-access-token",
    } as ReturnType<typeof auth.useAuth>);
    const abort = vi.fn();
    const stop = vi.fn().mockResolvedValue(undefined);
    const start = vi.spyOn(awsTranscription, "startLiveTranscription").mockImplementation(async (options) => {
      options.onStateChange("streaming");
      options.onSnapshot({
        finalText: "Opening line",
        partialText: "continues",
        transcript: "Opening line continues",
        wordCount: 3,
        wordsPerMinute: null,
      });
      return { abort, stop };
    });
    render(<RecorderUploader live maxAudioBytes={1024} maxAudioDurationSeconds={30} onSubmit={vi.fn()} />);
    expect(start).not.toHaveBeenCalled();
    await beginRecording();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "test-access-token" }));
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(screen.getByText("continues")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /pause recording/i }));
    expect(abort).toHaveBeenCalledOnce();
    expect(start.mock.calls[0][0].signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /resume recording/i }));
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(start).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: /stop recording/i }));
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("keeps signed-out practice recording without opening a live session", async () => {
    vi.stubEnv("NEXT_PUBLIC_SPEAKUP_AWS_STREAMING", "1");
    const start = vi.spyOn(awsTranscription, "startLiveTranscription");
    render(<RecorderUploader live allowUpload={false} maxAudioBytes={1024} maxAudioDurationSeconds={30} onSubmit={vi.fn()} />);
    await beginRecording();
    expect(start).not.toHaveBeenCalled();
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(screen.getByText(/sign in before recording/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /stop recording/i }));
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("shows 3, 2, 1 before starting the recorder and transcript", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record audio" })));
    const recorder = FakeRecorder.instances[0];
    expect(screen.getByText("Recording starts in 3…")).toBeTruthy();
    expect(recorder.start).not.toHaveBeenCalled();
    expect(FakeRecognition.instances).toHaveLength(0);

    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("Recording starts in 2…")).toBeTruthy();
    expect(screen.queryByText("STARTING IN 2")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("Recording starts in 1…")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(screen.getByText("RECORDING 00:00 / 00:10")).toBeTruthy();
  });

  it("shows interim words while the microphone is recording", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);

    await beginRecording();
    await act(async () => {
      FakeRecognition.instances[0].emitResult("hello everyone");
    });

    expect(screen.getByText("hello everyone")).toBeTruthy();
  });

  it("shows spoken words without highlighting fillers or displaying a filler estimate", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    const recognition = FakeRecognition.instances[0];

    await act(async () => recognition.emitResult("um hello"));
    await act(async () => recognition.emitResult("um hello", true));
    expect(screen.getByText("um hello")).toBeTruthy();
    expect(screen.queryByText(/filler words · live estimate/i)).toBeNull();
    expect(screen.queryByLabelText(/estimated filler words/i)).toBeNull();
    expect(screen.getByLabelText("Pace estimate unavailable")).toBeTruthy();
  });

  it("shows pace against a labeled target band once enough speech is captured", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={60} onSubmit={vi.fn()} />);
    await beginRecording();
    const recognition = FakeRecognition.instances[0];

    await act(async () => recognition.emitResult(Array(35).fill("word").join(" ")));
    expect(screen.getByLabelText("Pace estimate unavailable")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(15000); });
    expect(screen.getByLabelText("Estimated pace 140 words per minute")).toBeTruthy();
    expect(screen.getByText("Within target pace")).toBeTruthy();
    expect(screen.getByRole("img", { name: /current estimate is 140/ })).toBeTruthy();
    expect(screen.getByText("Target 135–155 WPM")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Pace trend from .* to 140 words per minute/ })).toBeTruthy();

    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole("img", { name: /Pace trend from .* to 131 words per minute/ })).toBeTruthy();
    expect(screen.getByText("Pace trend")).toBeTruthy();

    await act(async () => recognition.emitResult(Array(20).fill("word").join(" ")));
    expect(screen.getByText("Below target pace")).toBeTruthy();
    await act(async () => recognition.emitResult(Array(45).fill("word").join(" ")));
    expect(screen.getByText("Above target pace")).toBeTruthy();
  });

  it("shows an early pace and updates the graph as interim words arrive", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={60} onSubmit={vi.fn()} />);
    await beginRecording();
    const recognition = FakeRecognition.instances[0];

    await act(async () => recognition.emitResult(Array(12).fill("word").join(" ")));
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.getByLabelText("Estimated pace 144 words per minute")).toBeTruthy();
    expect(screen.getByText("EARLY ESTIMATE")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Pace trend started at 144 words per minute/ })).toBeTruthy();

    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole("img", { name: /Pace trend from 144 to 120 words per minute/ })).toBeTruthy();
    await act(async () => recognition.emitResult(Array(14).fill("word").join(" ")));
    expect(screen.getByRole("img", { name: /Pace trend from 144 to 140 words per minute/ })).toBeTruthy();
  });

  it("keeps final words when a later interim result changes", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    const recognition = FakeRecognition.instances[0];

    await act(async () => {
      recognition.emitResult("hello", true);
      recognition.emitResults([
        { transcript: "hello", isFinal: true },
        { transcript: " everyone", isFinal: false },
      ]);
    });

    expect(screen.getByText(/hello/)).toBeTruthy();
    expect(screen.getByText(/everyone/)).toBeTruthy();
  });

  it("retains the transcript after recording stops", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => {
      FakeRecognition.instances[0].emitResult("this is my recording", true);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    });

    expect(screen.getByText(/this is my recording/)).toBeTruthy();
  });

  it("pauses the active timer and resumes the same take with its transcript", async () => {
    const onStatusChange = vi.fn();
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} onStatusChange={onStatusChange} />);
    await beginRecording();
    const firstRecognition = FakeRecognition.instances[0];
    await act(async () => firstRecognition.emitResult("first thought", true));
    await act(async () => { vi.advanceTimersByTime(2000); });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pause recording" })));

    expect(FakeRecorder.instances[0].pause).toHaveBeenCalledOnce();
    expect(firstRecognition.stop).toHaveBeenCalledOnce();
    expect(onStatusChange).toHaveBeenLastCalledWith("paused");
    expect(screen.getByText("PAUSED 00:02 / 00:10")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText("PAUSED 00:02 / 00:10")).toBeTruthy();
    expect(FakeRecorder.instances[0].stop).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resume recording" })));
    expect(screen.getByText("Recording resumes in 3…")).toBeTruthy();
    expect(FakeRecorder.instances[0].resume).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("Recording resumes in 2…")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("Recording resumes in 1…")).toBeTruthy();
    expect(screen.queryByText(/RECORDING 00:/)).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(FakeRecorder.instances[0].resume).toHaveBeenCalledOnce();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(onStatusChange).toHaveBeenLastCalledWith("recording");
    await act(async () => FakeRecognition.instances[1].emitResult("second thought", true));
    expect(screen.getByText(/first thought second thought/)).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(8000); });
    expect(FakeRecorder.instances[0].stop).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("can stop while paused and ignore late recognition events", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    const recognition = FakeRecognition.instances[0];
    await act(async () => recognition.emitResult("saved words"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pause recording" })));
    await act(async () => recognition.emitResult("late words", true));
    expect(screen.queryByText(/late words/)).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    expect(FakeRecorder.instances[0].stop).toHaveBeenCalledOnce();
    expect(screen.getByText(/saved words/)).toBeTruthy();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("can cancel or stop during the resume countdown without capturing more audio", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    const recorder = FakeRecorder.instances[0];
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pause recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resume recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel countdown" })));
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(recorder.resume).not.toHaveBeenCalled();
    expect(screen.getByText("PAUSED 00:00 / 00:10")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resume recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(recorder.resume).not.toHaveBeenCalled();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("stays recording if pause fails and keeps the paused take if resume fails", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    const recorder = FakeRecorder.instances[0];
    recorder.pause.mockImplementationOnce(() => { throw new DOMException("busy", "InvalidStateError"); });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pause recording" })));
    expect(screen.getByRole("alert").textContent).toContain("could not be paused");
    expect(screen.getByText("RECORDING 00:00 / 00:10")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pause recording" })));
    recorder.resume.mockImplementationOnce(() => { throw new DOMException("busy", "InvalidStateError"); });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resume recording" })));
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(screen.getByRole("alert").textContent).toContain("could not resume");
    expect(screen.getByText("PAUSED 00:00 / 00:10")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("offers Record again and clears the previous take when the new one starts", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => FakeRecognition.instances[0].emitResult("first take", true));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    expect(screen.getByRole("button", { name: "Record again" })).toBeTruthy();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    expect(screen.getByRole("dialog", { name: "Record again?" })).toBeTruthy();
    expect(screen.getByText(/cannot be recovered/)).toBeTruthy();
    expect(FakeRecorder.instances).toHaveLength(1);
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Record again$/ })));
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(FakeRecorder.instances).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
    expect(screen.queryByLabelText("Preview selected audio")).toBeNull();
    expect(screen.queryByText("first take")).toBeNull();
  });

  it("keeps the current take when the confirmation is cancelled", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep this take" })));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    expect(FakeRecorder.instances).toHaveLength(1);
  });

  it("keeps the take when the native dialog is cancelled or closed", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    await act(async () => fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true })));
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    await act(async () => fireEvent(screen.getByRole("dialog"), new Event("close")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    expect(FakeRecorder.instances).toHaveLength(1);
  });

  it("does not remember the preference when the confirmation is cancelled", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    fireEvent.click(screen.getByRole("checkbox", { name: "Don’t show again" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep this take" })));

    expect(window.localStorage.getItem("speakup-skip-record-again-confirmation")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    expect(screen.getByRole("dialog", { name: "Record again?" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Don’t show again" }) as HTMLInputElement).checked).toBe(false);
  });

  it("keeps the previous take if a confirmed countdown is cancelled", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Record again$/ })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel countdown" })));
    await act(async () => { vi.advanceTimersByTime(3000); });

    expect(FakeRecorder.instances[1].start).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record again" })).toBeTruthy();
  });

  it("does not submit audio during capture, preview, confirmation, or a cancelled retake", async () => {
    const onSubmit = vi.fn();
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} submitLabel="Start presentation with audio" />);

    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    fireEvent.click(screen.getByRole("checkbox", { name: "Don’t show again" }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Record again$/ })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel countdown" })));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start presentation with audio" })));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("remembers the do not show again choice for later takes", async () => {
    const view = render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    fireEvent.click(screen.getByRole("checkbox", { name: "Don’t show again" }));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Record again$/ })));
    expect(window.localStorage.getItem("speakup-skip-record-again-confirmation")).toBe("true");
    view.unmount();

    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record again" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(FakeRecorder.instances).toHaveLength(4);
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
  });

  it("restarts recognition without losing words from an earlier session", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    const recognition = FakeRecognition.instances[0];
    await act(async () => {
      recognition.emitResult("first thought", true);
      recognition.onend?.();
      vi.advanceTimersByTime(300);
      recognition.emitResult("second thought", true);
    });

    expect(recognition.start).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/first thought second thought/)).toBeTruthy();
  });

  it("clears the live transcript when the recording is discarded", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => {
      FakeRecognition.instances[0].emitResult("discard this", true);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Discard recording" })));

    expect(screen.queryByText(/discard this/)).toBeNull();
    await act(async () => {
      FakeRecognition.instances[0].emitResult("late words", true);
    });
    expect(screen.queryByText(/late words/)).toBeNull();
  });

  it("asks before discarding a recorded take, and keeps it when cancelled", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Discard" })));
    expect(screen.getByRole("dialog", { name: "Discard this recording?" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep this take" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Discard" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Discard recording" })));
    expect(screen.queryByLabelText("Preview selected audio")).toBeNull();
  });

  it("warns before leaving the page with a recording that has not been analyzed", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<><a href="/rubric">Rubric</a><RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} /></>);
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);

    expect(hasUnsavedRecording()).toBe(false);
    await beginRecording();
    expect(leave()).toBe(true);
    expect(hasUnsavedRecording()).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    expect(leave()).toBe(true);
    expect(hasUnsavedRecording()).toBe(true);

    const link = screen.getByRole("link", { name: "Rubric" });
    expect(fireEvent.click(link)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("hasn’t been analyzed"));
    confirm.mockReturnValue(true);
    expect(fireEvent.click(link)).toBe(true);
  });

  describe("browser Back and Forward", () => {
    // jsdom has no Navigation API; a stand-in dispatches navigate events like Chromium does.
    const navigateEvent = (navigationType: string, cancelable = true) =>
      Object.assign(new Event("navigate", { cancelable }), { navigationType });
    let navigation: EventTarget;
    beforeEach(() => {
      navigation = new EventTarget();
      Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
    });
    afterEach(() => Reflect.deleteProperty(window, "navigation"));

    async function recordTake(onSubmit = vi.fn()) {
      render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} />);
      await beginRecording();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    }

    it("asks before Back drops an unsaved take, and stays when declined", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await recordTake();
      const back = navigateEvent("traverse");
      navigation.dispatchEvent(back);
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining("hasn’t been analyzed"));
      expect(back.defaultPrevented).toBe(true);
      expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();

      confirm.mockReturnValue(true);
      const again = navigateEvent("traverse");
      navigation.dispatchEvent(again);
      expect(again.defaultPrevented).toBe(false);
    });

    it("leaves other navigations, uncancellable ones and saved takes alone", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const onSubmit = vi.fn().mockResolvedValue("saved");
      await recordTake(onSubmit);
      navigation.dispatchEvent(navigateEvent("push"));
      navigation.dispatchEvent(navigateEvent("traverse", false));
      expect(confirm).not.toHaveBeenCalled();

      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" })));
      const back = navigateEvent("traverse");
      navigation.dispatchEvent(back);
      expect(confirm).not.toHaveBeenCalled();
      expect(back.defaultPrevented).toBe(false);
    });
  });

  it("stops warning once the recording has been submitted", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onSubmit = vi.fn().mockResolvedValue("saved");
    render(<><a href="/rubric">Rubric</a><RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} /></>);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" })));
    expect(onSubmit).toHaveBeenCalled();

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(fireEvent.click(screen.getByRole("link", { name: "Rubric" }))).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(hasUnsavedRecording()).toBe(false);
  });

  it("keeps the take and the warning when the submission is cancelled, such as closing sign-in", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onSubmit = vi.fn().mockResolvedValue("cancelled");
    render(<><a href="/rubric">Rubric</a><RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} /></>);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" })));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    expect(hasUnsavedRecording()).toBe(true);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(fireEvent.click(screen.getByRole("link", { name: "Rubric" }))).toBe(false);
    expect(confirm).toHaveBeenCalled();

    // Submitting again after backing out still works, and a confirmed save ends the warning.
    onSubmit.mockResolvedValue("saved");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" })));
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(hasUnsavedRecording()).toBe(false);
  });

  it("keeps warning after a failed submission, because the take is still unsaved", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("Upload failed."));
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} />);
    await beginRecording();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" })));
    expect(screen.getByRole("alert").textContent).toContain("Upload failed.");
    expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("continues recording when speech recognition is unavailable", async () => {
    Reflect.deleteProperty(window, "SpeechRecognition");
    Reflect.deleteProperty(window, "webkitSpeechRecognition");
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);

    await beginRecording();

    expect(screen.getByText("RECORDING 00:00 / 00:10")).toBeTruthy();
    expect(screen.getByText(/live transcript/i)).toBeTruthy();
  });

  it("keeps capturing audio when browser speech recognition fails", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => FakeRecognition.instances[0].onerror?.({ error: "network" }));

    expect(FakeRecorder.instances[0].state).toBe("recording");
    expect(screen.getByText(/Live transcription stopped/)).toBeTruthy();
  });

  it("after Stop, puts the preview and one main action before the folded live panels", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    const { container } = render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} allowUpload onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => FakeRecognition.instances[0].emitResult("an opening line", true));
    expect(container.querySelector('[data-testid="microphone-level-meter"]')).toBeTruthy();
    expect(container.querySelector("details")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2000); });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));

    // A real status: what was recorded and for how long, not a generated filename.
    expect(screen.getByText("RECORDED · 00:02")).toBeTruthy();
    expect(screen.queryByText(/speakup-recording-/)).toBeNull();
    expect(screen.getByText(/sends this recording|Nothing is sent to AWS/)).toBeTruthy();
    expect(container.querySelector('[data-testid="microphone-level-meter"]')).toBeNull();

    // Preview, then submit, then the live panels, which start folded.
    const preview = screen.getByLabelText("Preview selected audio");
    const submit = screen.getByRole("button", { name: "Analyze demo recording" });
    const panels = container.querySelector("details")!;
    expect(panels.open).toBe(false);
    expect(panels.textContent).toContain("an opening line");
    expect(preview.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(submit.compareDocumentPosition(panels) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "nearest" }));

    // Submit is the only orange button; changing the take is secondary.
    const orange = screen.getAllByRole("button").filter((button) => button.className.includes("bg-amber"));
    expect(orange).toEqual([submit]);
    for (const name of ["Record again", "Discard"]) {
      expect(screen.getByRole("button", { name }).className).toContain("bg-card");
    }
    expect(screen.getByText("Replace audio").className).toContain("bg-card");
    expect(screen.queryByRole("button", { name: "Record audio" })).toBeNull();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  it("stops saying the audio is still recording once recording stops", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    await act(async () => FakeRecognition.instances[0].onerror?.({ error: "network" }));
    expect(screen.getByText(/still recording/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    expect(screen.queryByText(/still recording/)).toBeNull();
    expect(screen.getByText("Live text stopped partway, so it may be incomplete. Your full recording is ready to analyze.")).toBeTruthy();
  });

  it("explains missing live text after Stop when the browser has no speech recognition", async () => {
    Reflect.deleteProperty(window, "SpeechRecognition");
    Reflect.deleteProperty(window, "webkitSpeechRecognition");
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
    await beginRecording();
    expect(screen.getByText(/Recording still works/)).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    expect(screen.queryByText(/Recording still works|still recording/)).toBeNull();
    expect(screen.getByText(/Live text wasn’t available for this take/)).toBeTruthy();
  });

  describe("keyboard focus", () => {
    // A real click focuses the button it lands on; fireEvent.click does not, so press() does both.
    const press = (button: HTMLElement) => act(async () => { button.focus(); fireEvent.click(button); });
    async function recordTake() {
      render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
      await beginRecording();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
    }

    it("moves to the submit button after Stop", async () => {
      await recordTake();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Analyze demo recording" }));
    });

    it("moves to the submit button after choosing a file, since the upload control is replaced", async () => {
      render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
      const input = screen.getByLabelText("Upload audio");
      input.focus();
      await act(async () => { fireEvent.change(input, { target: { files: [new File(["a"], "talk.wav", { type: "audio/wav" })] } }); });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Analyze demo recording" }));
    });

    it("returns to the button that opened a dialog when the dialog is cancelled", async () => {
      await recordTake();
      const recordAgain = screen.getByRole("button", { name: "Record again" });
      recordAgain.focus();
      await press(recordAgain);
      await press(screen.getByRole("button", { name: "Keep this take" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Record again" }));

      const discard = screen.getByRole("button", { name: "Discard" });
      discard.focus();
      await press(discard);
      screen.getByRole("button", { name: "Keep this take" }).focus();
      await act(async () => fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true })));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Discard" }));
    });

    it("returns to the file control when a replacement is declined", async () => {
      await recordTake();
      const input = screen.getByLabelText("Replace audio");
      input.focus();
      await act(async () => { fireEvent.change(input, { target: { files: [new File(["a"], "talk.wav", { type: "audio/wav" })] } }); });
      await press(screen.getByRole("button", { name: "Keep this take" }));
      expect(document.activeElement).toBe(screen.getByLabelText("Replace audio"));
    });

    it("starts each confirmation dialog on the safe Keep this take button", async () => {
      await recordTake();
      await press(screen.getByRole("button", { name: "Record again" }));
      expect(screen.getByRole("dialog", { name: "Record again?" })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep this take" }));
      await press(screen.getByRole("button", { name: "Keep this take" }));

      await press(screen.getByRole("button", { name: "Discard" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep this take" }));
      await press(screen.getByRole("button", { name: "Keep this take" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Discard" }));

      const input = screen.getByLabelText("Replace audio");
      input.focus();
      await act(async () => { fireEvent.change(input, { target: { files: [new File(["a"], "talk.wav", { type: "audio/wav" })] } }); });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep this take" }));
    });

    it("keeps focus on the record control while the microphone opens", async () => {
      render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
      await press(screen.getByRole("button", { name: "Record audio" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel countdown" }));
    });

    it("returns to the take's submit button after cancelling the Record again countdown", async () => {
      await recordTake();
      await press(screen.getByRole("button", { name: "Record again" }));
      await press(within(screen.getByRole("dialog")).getByRole("button", { name: /^Record again$/ }));
      await press(screen.getByRole("button", { name: "Cancel countdown" }));
      expect(screen.getByLabelText("Preview selected audio")).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Analyze demo recording" }));
    });

    it("returns to submit after a cancelled submission, once it is enabled again", async () => {
      const onSubmit = vi.fn(async () => {
        // Behind sign-in the submit button is disabled and focus moves into the dialog.
        (document.activeElement as HTMLElement | null)?.blur();
        return "cancelled" as const;
      });
      render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} />);
      await beginRecording();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
      await press(screen.getByRole("button", { name: "Analyze demo recording" }));
      expect(onSubmit).toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Analyze demo recording" }));
    });

    it("moves to the record button after a confirmed Discard", async () => {
      await recordTake();
      await press(screen.getByRole("button", { name: "Discard" }));
      await press(screen.getByRole("button", { name: "Discard recording" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Record audio" }));
    });

    it("moves to the countdown control after confirming Record again", async () => {
      await recordTake();
      await press(screen.getByRole("button", { name: "Record again" }));
      await press(within(screen.getByRole("dialog")).getByRole("button", { name: /^Record again$/ }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel countdown" }));
    });
  });

  describe("replacing a recorded take with a file", () => {
    let urls = 0;
    async function recordTake() {
      urls = 0;
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => `blob:preview-${++urls}`) });
      render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={vi.fn()} />);
      await beginRecording();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop recording" })));
      expect(screen.getByLabelText("Preview selected audio").getAttribute("src")).toBe("blob:preview-1");
    }
    const replaceWith = (files: File[]) => act(async () => {
      fireEvent.change(screen.getByLabelText("Replace audio"), { target: { files } });
    });
    const takeIsIntact = () => {
      expect(screen.getByLabelText("Preview selected audio").getAttribute("src")).toBe("blob:preview-1");
      expect(screen.getByText(/^RECORDED · /)).toBeTruthy();
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      expect(hasUnsavedRecording()).toBe(true);
    };

    it("rejects an unsupported file without touching the recording", async () => {
      await recordTake();
      await replaceWith([new File(["notes"], "notes.txt", { type: "text/plain" })]);
      expect(screen.getByRole("alert").textContent).toContain("Choose a WAV, MP3, M4A, or WebM audio file.");
      expect(screen.queryByRole("dialog")).toBeNull();
      takeIsIntact();
    });

    it("rejects an oversized file without touching the recording", async () => {
      await recordTake();
      await replaceWith([new File([new Uint8Array(2048)], "long.wav", { type: "audio/wav" })]);
      expect(screen.getByRole("alert").textContent).toContain("too large");
      takeIsIntact();
    });

    it("keeps the recording when the file picker is cancelled", async () => {
      await recordTake();
      await replaceWith([]);
      expect(screen.queryByRole("dialog")).toBeNull();
      takeIsIntact();
    });

    it("asks before replacing, and keeps the recording when declined", async () => {
      await recordTake();
      await replaceWith([new File(["audio"], "talk.wav", { type: "audio/wav" })]);
      expect(screen.getByRole("dialog", { name: "Replace this recording?" })).toBeTruthy();
      expect(screen.getByText(/talk\.wav/)).toBeTruthy();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep this take" })));
      expect(screen.queryByRole("dialog")).toBeNull();
      takeIsIntact();
    });

    it("replaces the recording only after confirmation, then releases the old preview", async () => {
      await recordTake();
      await replaceWith([new File(["audio"], "talk.wav", { type: "audio/wav" })]);
      takeIsIntact();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Replace recording" })));
      expect(screen.getByLabelText("Preview selected audio").getAttribute("src")).toBe("blob:preview-2");
      expect(screen.getByText("SELECTED · talk.wav")).toBeTruthy();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
    });
  });

  it("keeps audio unsubmitted if the recorder cannot start after the countdown", async () => {
    const onSubmit = vi.fn();
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={10} onSubmit={onSubmit} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Record audio" })));
    FakeRecorder.instances[0].start.mockImplementationOnce(() => { throw new Error("microphone lost"); });
    await act(async () => { vi.advanceTimersByTime(3000); });

    expect(screen.getByRole("alert").textContent).toContain("Recording could not start");
    expect(screen.getByRole("button", { name: "Record audio" })).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

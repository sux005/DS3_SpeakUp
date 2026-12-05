import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecorderUploader } from "@/components/RecorderUploader";

const createObjectURL = vi.fn(() => "blob:preview");
const revokeObjectURL = vi.fn();

function choose(file: File) {
  fireEvent.change(screen.getByLabelText("Upload audio"), { target: { files: [file] } });
}

describe("RecorderUploader", () => {
  beforeEach(() => {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("accepts a supported audio file, previews it, and submits the original payload", async () => {
    const onSubmit = vi.fn();
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={onSubmit} />);
    const file = new File([new Uint8Array([1, 2, 3])], "pitch.wav", { type: "audio/wav" });

    choose(file);

    expect(await screen.findByText("SELECTED · pitch.wav")).toBeTruthy();
    expect(screen.getByLabelText("Preview selected audio").getAttribute("src")).toBe("blob:preview");
    fireEvent.click(screen.getByRole("button", { name: "Analyze demo recording" }));
    expect(onSubmit).toHaveBeenCalledWith(file, "pitch.wav");
  });

  it("shows a chosen file's length only once the browser has read it", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    choose(new File(["audio"], "talk.mp3", { type: "audio/mpeg" }));
    expect(await screen.findByText("SELECTED · talk.mp3")).toBeTruthy();

    const preview = screen.getByLabelText("Preview selected audio");
    Object.defineProperty(preview, "duration", { configurable: true, value: Number.POSITIVE_INFINITY });
    fireEvent.loadedMetadata(preview);
    expect(screen.getByText("SELECTED · talk.mp3")).toBeTruthy();

    Object.defineProperty(preview, "duration", { configurable: true, value: 92.4 });
    fireEvent.loadedMetadata(preview);
    expect(screen.getByText("SELECTED · talk.mp3 · 01:32")).toBeTruthy();
  });

  it("shows the upload limit and keeps the meter flat until recording", () => {
    const { container } = render(<RecorderUploader maxAudioBytes={104_857_600} maxAudioDurationSeconds={600} onSubmit={vi.fn()} />);
    expect(screen.getByText("WAV, MP3, M4A or WebM, up to 100 MB.")).toBeTruthy();
    expect(screen.queryByText(/Uses your microphone|level meter moves while/)).toBeNull();
    const bars = [...container.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')];
    expect(bars.length).toBeGreaterThan(20);
    expect(bars.every((bar) => bar.style.height === "0%")).toBe(true);
  });

  it("reports idle, then ready, as audio is chosen and discarded", async () => {
    const onStatusChange = vi.fn();
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} onStatusChange={onStatusChange} />);
    expect(onStatusChange).toHaveBeenLastCalledWith("idle");

    choose(new File([new Uint8Array([1])], "pitch.wav", { type: "audio/wav" }));
    await screen.findByText("SELECTED · pitch.wav");
    expect(onStatusChange).toHaveBeenLastCalledWith("ready");

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onStatusChange).toHaveBeenLastCalledWith("idle");
  });

  it.each([
    ["notes.txt", "text/plain"],
    ["voice.aac", "audio/aac"],
  ])("rejects unsupported file %s", async (name, type) => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    choose(new File(["bad"], name, { type }));

    expect((await screen.findByRole("alert")).textContent).toContain("Choose a WAV, MP3, M4A, or WebM audio file.");
    expect(screen.queryByText(new RegExp(`READY.*${name}`))).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("rejects an oversized file and keeps the submit action hidden", async () => {
    render(<RecorderUploader maxAudioBytes={4} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    choose(new File([new Uint8Array(5)], "large.mp3", { type: "audio/mpeg" }));

    expect((await screen.findByRole("alert")).textContent).toContain("That file is too large");
    expect(screen.queryByRole("button", { name: "Analyze demo recording" })).toBeNull();
  });

  it("tells the page about the current error, and clears it once a good file is chosen", async () => {
    const onErrorChange = vi.fn();
    render(<RecorderUploader maxAudioBytes={4} maxAudioDurationSeconds={90} onSubmit={vi.fn()} onErrorChange={onErrorChange} />);
    expect(onErrorChange).toHaveBeenLastCalledWith(null);
    choose(new File([new Uint8Array(5)], "large.mp3", { type: "audio/mpeg" }));
    await screen.findByRole("alert");
    expect(onErrorChange).toHaveBeenLastCalledWith({ kind: "file", message: expect.stringContaining("That file is too large") });
    // The error replaces the idle "ready" line rather than sitting under it.
    expect(screen.queryByText("DEMO ONLY · Nothing is sent to AWS")).toBeNull();
    choose(new File(["ok"], "ok.mp3", { type: "audio/mpeg" }));
    await screen.findByText(/SELECTED · ok\.mp3/);
    expect(onErrorChange).toHaveBeenLastCalledWith(null);
  });

  it("reports a failed submission as a submit error and puts focus back on submit", async () => {
    const onErrorChange = vi.fn();
    const onSubmit = vi.fn().mockRejectedValue(new Error("The upload didn’t finish. Check your connection and try again."));
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={onSubmit} onErrorChange={onErrorChange} />);
    choose(new File(["audio"], "talk.wav", { type: "audio/wav" }));
    const submit = await screen.findByRole("button", { name: "Analyze demo recording" });
    fireEvent.click(submit);
    expect((await screen.findByRole("alert")).textContent).toBe("The upload didn’t finish. Check your connection and try again.");
    expect(onErrorChange).toHaveBeenLastCalledWith({ kind: "submit", message: "The upload didn’t finish. Check your connection and try again." });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Analyze demo recording" })));
  });

  it("discloses where audio goes before recording, in demo and live mode", () => {
    const { rerender } = render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    let disclosure = screen.getByTestId("processing-disclosure").textContent ?? "";
    expect(disclosure).toContain("browser’s speech recognition");
    expect(disclosure).toContain("Demo audio stays in this browser");
    expect(disclosure).toContain("permission");
    expect(screen.getByRole("link", { name: "Privacy notice" }).getAttribute("href")).toBe("/privacy");

    rerender(<RecorderUploader live maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    disclosure = screen.getByTestId("processing-disclosure").textContent ?? "";
    expect(disclosure).toContain("AWS");
    expect(disclosure).toContain("AI-generated coaching");
    // The live preview can send audio to a speech service, so the status no longer says nothing uploads.
    expect(screen.queryByText(/Nothing uploads until you submit/)).toBeNull();
    expect(screen.getByText("READY TO RECORD · Nothing is saved until you submit")).toBeTruthy();
  });

  it("clears a selected file, preview, and filename when discarded", async () => {
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    choose(new File(["audio"], "discard.webm", { type: "audio/webm" }));
    await screen.findByText("SELECTED · discard.webm");

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.getByText("DEMO ONLY · Nothing is sent to AWS")).toBeTruthy();
    expect(screen.queryByLabelText("Preview selected audio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Analyze demo recording" })).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("reports unsupported microphone APIs instead of throwing", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: undefined });
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Record audio" }));

    expect((await screen.findByRole("alert")).textContent).toContain("does not support microphone recording");
  });

  it("handles microphone permission denial with an actionable error", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: vi.fn() });
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Record audio" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Microphone access was unavailable"));
    expect(screen.getByRole("alert").textContent).toContain("upload a file");
  });

  it("turns Record into Cancel while the microphone opens, keeps focus, and releases a late microphone", async () => {
    let grant: (stream: MediaStream) => void = () => {};
    const stop = vi.fn();
    const getUserMedia = vi.fn(() => new Promise<MediaStream>((resolve) => { grant = resolve; }));
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: vi.fn() });
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    const record = screen.getByRole("button", { name: "Record audio" });
    record.focus();
    fireEvent.click(record);
    const cancel = await screen.findByRole("button", { name: "Cancel microphone" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(await screen.findByRole("button", { name: "Record audio" })).toBeTruthy();
    // The browser answers after the person gave up: the microphone is released, not recorded.
    await act(async () => grant({ getTracks: () => [{ stop }] } as unknown as MediaStream));
    expect(stop).toHaveBeenCalled();
    expect(screen.queryByText(/RECORDING/)).toBeNull();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("points to the browser's permission prompt when the microphone takes a while", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(() => new Promise<MediaStream>(() => {})) } });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: vi.fn() });
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Record audio" }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("OPENING MICROPHONE")).toBeTruthy();
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText(/WAITING FOR MICROPHONE PERMISSION/)).toBeTruthy();
    vi.useRealTimers();
  });

  it("does not suggest uploading where there is no upload control", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(new DOMException("unsupported", "NotSupportedError")) },
    });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: vi.fn() });
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={vi.fn()} allowUpload={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Record audio" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("This browser could not start audio recording. Try another browser."));
  });

  it("puts focus back on submit after a failed submission", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("Uploading the file to S3 failed"));
    render(<RecorderUploader maxAudioBytes={1024} maxAudioDurationSeconds={90} onSubmit={onSubmit} />);
    choose(new File(["audio"], "talk.wav", { type: "audio/wav" }));
    fireEvent.click(await screen.findByRole("button", { name: "Analyze demo recording" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Uploading the file to S3 failed");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Analyze demo recording" })));
  });
});


it("explains speaking-time eligibility before capture and upload behavior beside Score Audio", () => {
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:preview" });
  render(<RecorderUploader live submitLabel="Score Audio" maxAudioBytes={1024} maxAudioDurationSeconds={120} onSubmit={vi.fn()} />);
  expect(screen.getByText("For scores, aim to speak for 90–110 seconds. Shorter recordings still get a transcript and measurements.")).toBeTruthy();
  expect(screen.getByText(/recording timer includes pauses/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Score Audio" })).toBeNull();
  choose(new File(["audio"], "talk.wav", { type: "audio/wav" }));
  expect(screen.getByText(/Score Audio uploads this recording for a transcript, measurements and feedback/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Score Audio" })).toBeTruthy();
});

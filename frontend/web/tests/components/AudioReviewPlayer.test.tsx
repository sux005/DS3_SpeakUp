import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioReviewPlayer, type ReviewMoment } from "@/components/AudioReviewPlayer";

const moments: ReviewMoment[] = [
  { id: "m1", at: 2, label: "Strong opening", observation: "Clear" },
  { id: "m2", at: 8, label: "Try a pause" },
];

describe("AudioReviewPlayer", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: vi.fn().mockResolvedValue(undefined) });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: vi.fn() });
  });

  afterEach(() => vi.restoreAllMocks());

  it("renders the unavailable state and keeps playback controls disabled", () => {
    render(<AudioReviewPlayer moments={moments} />);

    expect(screen.getByText("Audio preview unavailable in demo data.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Play recording" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("slider", { name: "Recording position" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Strong opening/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: /Try a pause/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe("before the audio reports its own length", () => {
    // durationSeconds is the first-to-last-word span from the analysis, not the file's length.
    it("does not show the speech span as the total or cap seeking at it", () => {
      render(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={104.75} moments={[{ id: "late", at: 106, label: "Late moment" }]} />);
      const audio = document.querySelector("audio")!;
      expect(screen.getByText("00:00 / --:--")).toBeTruthy();
      expect(screen.queryByText(/01:44/)).toBeNull();
      expect((screen.getByRole("slider", { name: "Recording position" }) as HTMLInputElement).disabled).toBe(true);

      // A moment after the last word is still reachable; the browser, not the span, limits the seek.
      fireEvent.click(screen.getByRole("button", { name: /Late moment/ }));
      expect(audio.currentTime).toBeGreaterThan(104.75);
    });

    it("uses the audio's own finite length once known, and ignores an unknown one", () => {
      render(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={104.75} moments={[]} />);
      const audio = document.querySelector("audio")!;
      Object.defineProperty(audio, "duration", { configurable: true, value: Number.POSITIVE_INFINITY });
      fireEvent(audio, new Event("durationchange"));
      expect(screen.getByText("00:00 / --:--")).toBeTruthy();

      Object.defineProperty(audio, "duration", { configurable: true, value: 109.08 });
      fireEvent(audio, new Event("loadedmetadata"));
      expect(screen.getByText("00:00 / 01:49")).toBeTruthy();
      const slider = screen.getByRole("slider", { name: "Recording position" }) as HTMLInputElement;
      expect(slider.disabled).toBe(false);
      expect(slider.max).toBe("109.08");
    });

    it("forgets the previous file's length when the source changes", () => {
      const view = render(<AudioReviewPlayer audioUrl="blob:first" moments={[]} />);
      const audio = document.querySelector("audio")!;
      Object.defineProperty(audio, "duration", { configurable: true, value: 30 });
      fireEvent(audio, new Event("loadedmetadata"));
      expect(screen.getByText("00:00 / 00:30")).toBeTruthy();
      view.rerender(<AudioReviewPlayer audioUrl="blob:second" moments={[]} />);
      fireEvent(audio, new Event("loadstart"));
      expect(screen.getByText("00:00 / --:--")).toBeTruthy();
    });
  });

  it("keeps playing when a later prop, such as the measured duration, arrives", async () => {
    const pause = HTMLMediaElement.prototype.pause as ReturnType<typeof vi.fn>;
    const view = render(<AudioReviewPlayer audioUrl="blob:audio" moments={[]} onTimeChange={vi.fn()} />);
    fireEvent(document.querySelector("audio")!, new Event("play"));
    expect(screen.getByRole("button", { name: "Pause recording" })).toBeTruthy();
    pause.mockClear();

    view.rerender(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={22} moments={[]} onTimeChange={vi.fn()} />);
    expect(pause).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pause recording" })).toBeTruthy();
  });

  it("still pauses when the audio source changes or the player goes away", () => {
    const pause = HTMLMediaElement.prototype.pause as ReturnType<typeof vi.fn>;
    const view = render(<AudioReviewPlayer audioUrl="blob:first" durationSeconds={10} moments={[]} />);
    pause.mockClear();
    view.rerender(<AudioReviewPlayer audioUrl="blob:second" durationSeconds={10} moments={[]} />);
    expect(pause).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it("does not call an interrupted play blocked", async () => {
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: vi.fn().mockRejectedValue(new DOMException("The play() request was interrupted by a call to pause().", "AbortError")) });
    render(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={10} moments={[]} seekRequest={{ seconds: 3 }} />);
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Playback was blocked/)).toBeNull();
  });

  it("shows the page's message while there is no audio, and only the error once loading fails", async () => {
    const view = render(<AudioReviewPlayer moments={[]} unavailableMessage="Loading audio…" />);
    expect(screen.getByText("Loading audio…")).toBeTruthy();
    expect(screen.queryByText(/demo data/)).toBeNull();
    view.unmount();

    render(<AudioReviewPlayer audioUrl="blob:audio" moments={[]} />);
    fireEvent(document.querySelector("audio")!, new Event("error"));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded");
    expect(screen.queryByText(/demo data/)).toBeNull();
  });

  it("plays, pauses, reports time, and stops when the media ends", async () => {
    const onTimeChange = vi.fn();
    render(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={12} moments={[]} onTimeChange={onTimeChange} />);
    const audio = document.querySelector("audio")!;
    Object.defineProperty(audio, "duration", { configurable: true, value: 12 });
    fireEvent(audio, new Event("loadedmetadata"));

    fireEvent.click(screen.getByRole("button", { name: "Play recording" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Pause recording" })).toBeTruthy());
    Object.defineProperty(audio, "currentTime", { configurable: true, value: 4 });
    fireEvent(audio, new Event("timeupdate"));
    expect(onTimeChange).toHaveBeenCalledWith(4);
    expect(screen.getByText("00:04 / 00:12")).toBeTruthy();

    fireEvent(audio, new Event("ended"));
    expect(screen.getByRole("button", { name: "Play recording" })).toBeTruthy();
  });

  it("clamps slider seeks and invokes moment callbacks", () => {
    const onTimeChange = vi.fn();
    const onMomentSelect = vi.fn();
    render(
      <AudioReviewPlayer
        audioUrl="blob:audio"
        durationSeconds={10}
        moments={moments}
        onTimeChange={onTimeChange}
        onMomentSelect={onMomentSelect}
      />,
    );
    const audio = document.querySelector("audio")!;
    Object.defineProperty(audio, "duration", { configurable: true, value: 10 });
    fireEvent(audio, new Event("loadedmetadata"));
    Object.defineProperty(audio, "currentTime", { configurable: true, writable: true, value: 0 });
    const slider = screen.getByRole("slider", { name: "Recording position" });
    fireEvent.change(slider, { target: { value: "99" } });
    expect(audio.currentTime).toBe(10);
    expect(onTimeChange).toHaveBeenCalledWith(10);

    fireEvent.click(screen.getByRole("button", { name: /Strong opening/ }));
    expect(audio.currentTime).toBe(2);
    expect(onMomentSelect).toHaveBeenCalledWith(moments[0]);
  });

  it("surfaces a playback rejection without crashing", async () => {
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: vi.fn().mockRejectedValue(new Error("blocked")) });
    render(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={4} moments={[]} />);

    fireEvent.click(screen.getByRole("button", { name: "Play recording" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Playback was blocked");
    expect(screen.getByRole("button", { name: "Play recording" })).toBeTruthy();
  });

  it("updates duration from loaded metadata and reports media errors", async () => {
    render(<AudioReviewPlayer audioUrl="blob:audio" durationSeconds={0} moments={[]} />);
    const audio = document.querySelector("audio")!;
    Object.defineProperty(audio, "duration", { configurable: true, value: 7.5 });
    fireEvent(audio, new Event("loadedmetadata"));
    expect(screen.getByText("00:00 / 00:07")).toBeTruthy();
    fireEvent(audio, new Event("error"));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded");
  });
});

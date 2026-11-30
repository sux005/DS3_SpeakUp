import { describe, expect, it } from "vitest";
import { guideLine, recorderBubble } from "@/lib/recorder-bubble";

describe("guide lines beside the recorder", () => {
  it("follows the recorder state when there is no error, and is quiet while recording", () => {
    expect(guideLine("idle", null)).toBe(recorderBubble.idle);
    expect(guideLine("ready", null)).toBe("Have a listen before you start the review.");
    expect(guideLine("recording", null)).toBeNull();
  });

  it("answers the kind of problem the recorder reports, not the wording of its message", () => {
    expect(guideLine("idle", { kind: "microphone", message: "This browser could not start audio recording. Try another browser or upload a file." })).toBe("Recording didn’t start. The error message explains what to try.");
    expect(guideLine("idle", { kind: "file", message: "Choose a WAV, MP3, M4A, or WebM audio file." })).toBe("That file won’t work here. The error message explains why.");
    expect(guideLine("paused", { kind: "control", message: "Recording could not resume. You can stop and keep this take." })).toBe("That didn’t work, but your take is still here.");
    // An upload that fails after submitting is not the file's fault, even though the message mentions a file.
    expect(guideLine("ready", { kind: "submit", message: "The upload didn’t finish. Check your connection and try again." })).toBe("Your take is still here, so you can try again.");
  });

  it("never gives a direction such as 'below', which is not true for every layout or screen reader", () => {
    for (const kind of ["microphone", "file", "control", "submit"] as const) {
      expect(guideLine("idle", { kind, message: "x" })).not.toMatch(/below|above/);
    }
  });

  it("stays quiet during active recording even when something fails", () => {
    expect(guideLine("recording", { kind: "control", message: "Recording could not be paused. Try again or stop this take." })).toBeNull();
  });
});

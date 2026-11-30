import type { RecorderError, RecorderErrorKind, RecorderStatus } from "@/components/RecorderUploader";

// What the guide says beside a recorder. While recording it says nothing: the
// red indicator and timer beside the controls already carry that state.
export const recorderBubble: Record<RecorderStatus, string | null> = {
  idle: "Ready to record.",
  countdown: "Get ready to speak.",
  recording: null,
  paused: null,
  ready: "Have a listen before you start the review.",
};

// After an error the guide points to the recorder's own message, which is the
// real information. Lines avoid directions like "below": the guide sits above
// the controls on phones and is read after them by screen readers.
const errorLine: Record<RecorderErrorKind, string> = {
  microphone: "Recording didn’t start. The error message explains what to try.",
  file: "That file won’t work here. The error message explains why.",
  control: "That didn’t work, but your take is still here.",
  submit: "Your take is still here, so you can try again.",
};

/** The guide's line for the recorder's state and its current error. Quiet while actively recording. */
export function guideLine(status: RecorderStatus, error: RecorderError | null): string | null {
  if (!error || status === "recording") return recorderBubble[status];
  return errorLine[error.kind];
}

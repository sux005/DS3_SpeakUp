import type { RecorderStatus } from "@/components/RecorderUploader";

// What the guide says beside a recorder. While recording it says nothing: the
// red indicator and timer beside the controls already carry that state.
export const recorderBubble: Record<RecorderStatus, string | null> = {
  idle: "Ready to record.",
  countdown: "Get ready to speak.",
  recording: null,
  paused: null,
  ready: "Have a listen before you start the review.",
};

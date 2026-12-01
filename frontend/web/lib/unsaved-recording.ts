/** Asked before anything would drop a recording that hasn't been analyzed yet. */
export const UNSAVED_RECORDING_WARNING = "Your recording hasn’t been analyzed yet. Leave and lose it?";
export const SIGN_OUT_WARNING = "Signing out will lose the recording you haven’t analyzed yet. Sign out anyway?";

// How many recorders on screen hold a take that hasn't been saved. Controls outside
// the recorder, such as Sign out, check this before doing something that drops it.
let unsavedRecordings = 0;

/** Mark a take as unsaved until the returned function is called. */
export function holdUnsavedRecording() {
  unsavedRecordings += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    unsavedRecordings -= 1;
  };
}

export const hasUnsavedRecording = () => unsavedRecordings > 0;

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/Button";
import { MascotState } from "@/components/MascotState";
import { MascotCoach } from "@/components/MascotCoach";
import { guideLine } from "@/lib/recorder-bubble";
import { ContextTips, RECORDER_TIPS } from "@/components/Walkthrough";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { RecorderUploader, type RecorderError, type RecorderStatus, type SubmitResult } from "@/components/RecorderUploader";
import { useAuth } from "@/lib/auth";
import { useAppStore } from "@/lib/live-store";
import { PRACTICE_PROMPTS, PRACTICE_SECONDS, nextPrompt, promptDescription, type PracticePrompt } from "@/lib/practice-prompts";

// The 2-minute warm-up speech. A newcomer gets a topic with a few things to talk
// about, records for up to two minutes, and the take becomes their first
// presentation: a starting score. Later attempts added to that same presentation
// are compared with it; other presentations are not.
export default function PracticePage() {
  const router = useRouter();
  const { createProject, createRecording, limits, ready, error, live } = useAppStore();
  const { configured, user, openSignIn, signInOpen } = useAuth();
  // Ends a guest's pending submission if they close sign-in without signing in.
  const endPendingSignIn = useRef<((result: SubmitResult) => void) | null>(null);
  // The warm-up presentation from a save that failed partway, so a retry reuses it.
  const savedProject = useRef<{ title: string; id: string } | null>(null);
  const [prompt, setPrompt] = useState<PracticePrompt>(PRACTICE_PROMPTS[0]);
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [recorderError, setRecorderError] = useState<RecorderError | null>(null);

  // Pick a random topic after the first render, so the server and browser agree on the first paint.
  useEffect(() => {
    const random = PRACTICE_PROMPTS[Math.floor(Math.random() * PRACTICE_PROMPTS.length)];
    queueMicrotask(() => setPrompt(random));
  }, []);

  const onStatusChange = useCallback((next: RecorderStatus) => setStatus(next), []);

  async function save(audio: Blob, filename: string) {
    const title = `Warm-up: ${prompt.title}`;
    let projectId = savedProject.current?.title === title ? savedProject.current.id : undefined;
    if (!projectId) {
      projectId = await createProject(title, promptDescription(prompt));
      savedProject.current = { title, id: projectId };
    }
    const recordingId = await createRecording(projectId, audio, filename);
    router.push(`/recordings/${recordingId}/analyzing`);
    return "saved" as const;
  }

  // Anyone can record. Saving needs an account when accounts are set up, so a guest
  // signs in first and the take they just recorded is saved right after. The
  // returned promise lasts until that save ends, so the recorder shows it saving,
  // and a failed save rejects it, leaving the take in the recorder to retry.
  // Closing sign-in reports "cancelled", so the take stays protected.
  async function submit(audio: Blob, filename: string): Promise<SubmitResult> {
    if (configured && !user) {
      return new Promise<SubmitResult>((resolve, reject) => {
        endPendingSignIn.current = resolve;
        openSignIn(() => {
          endPendingSignIn.current = null;
          save(audio, filename).then(resolve, reject);
        });
      });
    }
    return save(audio, filename);
  }

  useEffect(() => {
    if (signInOpen || !endPendingSignIn.current) return;
    const end = endPendingSignIn.current;
    endPendingSignIn.current = null;
    end("cancelled");
  }, [signInOpen]);

  // Signing in reloads the account, which briefly makes the store not ready.
  // Only the first load replaces the page; once there is a take, the recorder stays.
  if (!ready && status === "idle") return <PageShell><MascotState busy message="Getting your practice ready…" /></PageShell>;

  return (
    <PageShell>
      <PageHeading
        crumb="MY PRESENTATIONS"
        crumbHref="/"
        title="2-minute practice speech"
        plainTitle
        subtitle="Talk about the topic below for up to two minutes. This guided warm-up gives you a topic to try. Submitting saves it as a presentation under My presentations: open it and choose New attempt to compare your practice."
      />

      {/* The topic reads as open text above the one contained workspace, the recorder. */}
      <section aria-labelledby="prompt-title" className="flex w-full max-w-3xl flex-col gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="label">Your topic</p>
          <h2 id="prompt-title" className="font-display text-3xl font-bold text-ink">{prompt.title}</h2>
        </div>
        <p className="text-[17px] text-ink">{prompt.intro}</p>
        <div>
          <p className="font-semibold text-ink">Things you could cover</p>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-[17px] text-ink">
            {prompt.points.map((point) => <li key={point}>{point}</li>)}
          </ul>
        </div>
        <p className="text-sm text-muted">You don’t have to cover every point or use them in order. Speak the way you would to a friend.</p>
        {/* Changing the topic belongs with the topic, after you have read it. */}
        <div>
          <Button variant="secondary" disabled={status !== "idle"} onClick={() => setPrompt(nextPrompt(prompt))}>
            Another topic
          </Button>
        </div>
      </section>

      <section data-surface="dark" aria-labelledby="record-title" className="frame-panel flex w-full flex-col gap-8 rounded-xl p-6 md:flex-row md:items-end md:gap-10 md:p-10">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <h2 id="record-title" className="font-display text-2xl font-bold text-cream">Record when you’re ready</h2>
            <p className="max-w-xl text-cream/85">Take a few seconds to think first if you like. Recording stops on its own at 2:00, or stop early when you’re done.</p>
            {configured && !user && <p className="max-w-xl text-cream/85">You’ll sign in when you submit, so your recording and results can be saved to your account.</p>}
          </div>
          {/* The recorder already shows a failed save; announce it once. */}
          {error && error !== recorderError?.message && <p className="text-sm font-semibold text-amber" role="alert">{error}</p>}
          <RecorderUploader
            live={live}
            maxAudioBytes={limits.max_audio_upload_bytes}
            maxAudioDurationSeconds={PRACTICE_SECONDS}
            allowUpload={false}
            submitLabel={live ? "Score Audio" : "Analyze demo recording"}
            onStatusChange={onStatusChange}
            onErrorChange={setRecorderError}
            onSubmit={submit}
          />
        </div>
        <MascotCoach state="recording">{guideLine(status, recorderError)}</MascotCoach>
      </section>
      {/* After a finished walkthrough, point out the recorder once, only while it is idle. */}
      <ContextTips area="recorder" steps={RECORDER_TIPS} ready={status === "idle" && !signInOpen} />
    </PageShell>
  );
}

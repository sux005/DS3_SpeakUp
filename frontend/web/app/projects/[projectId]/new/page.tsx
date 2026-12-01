"use client";

import { Suspense, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ButtonLink } from "@/components/Button";
import { NewAttemptSkeleton } from "@/components/LoadingSkeleton";
import { MascotState } from "@/components/MascotState";
import { LoadFailed } from "@/components/LoadFailed";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { MascotCoach } from "@/components/MascotCoach";
import { guideLine } from "@/lib/recorder-bubble";
import { ContextTips, RECORDER_TIPS } from "@/components/Walkthrough";
import { RecorderUploader, type RecorderError, type RecorderStatus } from "@/components/RecorderUploader";
import { useAppStore } from "@/lib/live-store";
import { EXAMPLE_PROJECT_ID } from "@/lib/api";
import { getProject, notFoundDetail } from "@/lib/recordings";

export default function NewAttemptPage() {
  return <Suspense fallback={<PageShell><NewAttemptSkeleton /></PageShell>}><NewAttemptContent /></Suspense>;
}

function NewAttemptContent() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const { projects, limits, ready, createRecording, error, live, loadError, reload } = useAppStore();
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [recorderError, setRecorderError] = useState<RecorderError | null>(null);
  if (!ready) return <PageShell><NewAttemptSkeleton /></PageShell>;
  if (loadError) return <PageShell><LoadFailed message={loadError} onRetry={reload} /></PageShell>;
  const project = getProject(projects, projectId);
  if (!project) return <PageShell><MascotState message="Presentation not found." detail={notFoundDetail(live)}><ButtonLink href="/">All presentations</ButtonLink></MascotState></PageShell>;
  if (projectId === EXAMPLE_PROJECT_ID) return <PageShell><MascotState message="Example speeches are read-only." detail="Create your own presentation to record a new attempt."><ButtonLink href="/">All presentations</ButtonLink></MascotState></PageShell>;

  async function submit(audio: Blob, filename: string) {
    const id = await createRecording(projectId, audio, filename);
    router.push(`/recordings/${id}/analyzing`);
    return "saved" as const;
  }

  return (
    <PageShell>
      <PageHeading
        crumb={`${project.project_title.toUpperCase()} / NEW ATTEMPT`}
        crumbHref={`/projects/${projectId}`}
        title="Record or upload"
        subtitle={live ? "Record a new attempt and we’ll process it in your SpeakUp account." : "Try the local recording flow. Speech scoring requires the AWS pipeline, which is not connected here."}
      />
      {/* The recorder already shows a failed save; announce it once. */}
      {error && error !== recorderError?.message && <p className="w-full text-sm text-rust" role="alert">{error}</p>}

      <section data-surface="dark" aria-labelledby="add-audio-title" className="frame-panel flex w-full flex-col gap-8 rounded-md p-6 md:flex-row md:items-end md:gap-10 md:p-10">
        <div className="flex min-w-0 flex-1 flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <h2 id="add-audio-title" className="font-display text-2xl font-bold text-cream">Add your audio</h2>
            <p className="max-w-xl text-cream/85">Preview or discard your audio before starting the review.</p>
          </div>
          <RecorderUploader
            live={live}
            submitLabel={live ? "Start presentation with audio" : "Analyze demo recording"}
            maxAudioBytes={limits.max_audio_upload_bytes}
            maxAudioDurationSeconds={limits.max_audio_duration_seconds}
            onSubmit={submit}
            onStatusChange={setStatus}
            onErrorChange={setRecorderError}
          />
          <p className="text-sm text-cream/80">{live ? "Audio is uploaded securely for processing." : "Audio stays in this browser session and is not uploaded to AWS."}</p>
        </div>
        <MascotCoach state="recording">{guideLine(status, recorderError)}</MascotCoach>
      </section>
      <ContextTips area="recorder" steps={RECORDER_TIPS} ready={status === "idle"} />

    </PageShell>
  );
}

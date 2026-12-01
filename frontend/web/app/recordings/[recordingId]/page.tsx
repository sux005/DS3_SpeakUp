"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Button, ButtonLink } from "@/components/Button";
import { ResultsSkeleton, ReviewSkeleton } from "@/components/LoadingSkeleton";
import { MascotState } from "@/components/MascotState";
import { LoadFailed } from "@/components/LoadFailed";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { ProgressCharts } from "@/components/ProgressCharts";
import { RecordingActions } from "@/components/RecordingActions";
import { AudioReviewPlayer } from "@/components/AudioReviewPlayer";
import { ScoreCards } from "@/components/ScoreCards";
import { EvidenceList, NextStep, Takeaway } from "@/components/ResultsSummary";
import { SyncedTranscript } from "@/components/SyncedTranscript";
import { ContextTips, RESULTS_TIPS } from "@/components/Walkthrough";
import { useAuth } from "@/lib/auth";
import { momentsFromAnalysis, momentsFromFeedback } from "@/lib/markers";
import { useAppStore } from "@/lib/live-store";
import { EXAMPLE_PROJECT_ID } from "@/lib/api";
import { formatClock, formatDate, formatTake, getProject, getTake, getTakes, isRemoved, notFoundDetail } from "@/lib/recordings";
import { toSentences, wordTimes } from "@/lib/transcript";
import type { FeedbackMoment } from "@/lib/types";

export default function ResultsPage() {
  return <Suspense fallback={<PageShell><ResultsSkeleton /></PageShell>}><ResultsContent /></Suspense>;
}

function ResultsContent() {
  const router = useRouter();
  const { recordingId } = useParams<{ recordingId: string }>();
  const { projects, recordings, reviews, audioUrls, ready, live, error, refreshRecording, loadReview, loadAudio, loadError, reload } = useAppStore();
  const { signInOpen } = useAuth();
  const [seekRequest, setSeekRequest] = useState<{ seconds: number }>();
  const [currentTime, setCurrentTime] = useState(0);
  const [selectedMoment, setSelectedMoment] = useState<FeedbackMoment | undefined>();
  const [revealRequest, setRevealRequest] = useState<{ seconds: number }>();
  const [audioFailed, setAudioFailed] = useState(false);
  // The recording whose signed audio link could not be fetched (distinct from the file failing to play).
  const [audioLinkFailedFor, setAudioLinkFailedFor] = useState<string | null>(null);
  const [reviewLoadFailed, setReviewLoadFailed] = useState(false);
  const handleAudioError = useCallback(() => setAudioFailed(true), []);
  const recording = recordings.find((item) => item.recording_id === recordingId);
  const retryReview = useCallback(() => {
    setReviewLoadFailed(false);
    void loadReview(recordingId).catch(() => setReviewLoadFailed(true));
  }, [loadReview, recordingId]);

  useEffect(() => {
    if (!live || !recordingId) return;
    let cancelled = false;
    const refresh = async () => {
      if (!cancelled) {
        try {
          await refreshRecording(recordingId);
        } catch {
          // The store records provider errors for the page to display.
        }
      }
    };
    void refresh();
    return () => { cancelled = true; };
  }, [live, recordingId, refreshRecording]);

  useEffect(() => {
    if (!live || recording?.status !== "COMPLETE") return;
    void loadReview(recordingId).catch(() => setReviewLoadFailed(true));
  }, [live, recording?.status, recordingId, loadReview]);

  useEffect(() => {
    if (!live || recording?.status !== "COMPLETE") return;
    void loadAudio(recordingId).catch(() => setAudioLinkFailedFor(recordingId));
  }, [live, recording?.status, recordingId, loadAudio]);

  if (!ready) return <PageShell><ResultsSkeleton /></PageShell>;
  if (loadError) return <PageShell><LoadFailed message={loadError} onRetry={reload} /></PageShell>;
  if (error && !recording) return <PageShell><p role="alert">{error}</p><ButtonLink href="/">All presentations</ButtonLink></PageShell>;
  const take = getTake(recordings, recordingId);
  if (!take) return <PageShell><MascotState message="Recording not found." detail={notFoundDetail(live)}><ButtonLink href="/">All presentations</ButtonLink></MascotState></PageShell>;
  // Only a recording that is still on its way gets "not ready"; failed and removed ones say so.
  if (take.status === "FAILED") return <PageShell><h1 className="sr-only">Analysis failed</h1><MascotState tone="error" message="This take didn’t make it through." detail={`${take.failure_reason ?? "Processing failed."} Nothing was scored.`}><ButtonLink href={`/projects/${take.project_id}/new`}>Try another attempt</ButtonLink><ButtonLink variant="secondary" href={`/projects/${take.project_id}`}>Back to presentation</ButtonLink></MascotState></PageShell>;
  if (isRemoved(take.status)) return <PageShell><h1 className="sr-only">Recording unavailable</h1><MascotState message="This recording is no longer here." detail="It was removed, so there is nothing to play or review."><ButtonLink href={`/projects/${take.project_id}`}>Back to presentation</ButtonLink></MascotState></PageShell>;
  if (take.status !== "COMPLETE") return <PageShell><h1 className="sr-only">Results not ready</h1><MascotState tone="loading" message="This recording is not ready yet." detail="It is still being processed."><ButtonLink href={`/recordings/${recordingId}/analyzing`}>View status</ButtonLink></MascotState></PageShell>;
  const project = getProject(projects, take.project_id);
  if (!project) return <PageShell><MascotState message="Presentation not found." detail={notFoundDetail(live)}><ButtonLink href="/">All presentations</ButtonLink></MascotState></PageShell>;

  const review = reviews[recordingId];
  const example = take.project_id === EXAMPLE_PROJECT_ID;
  const metrics = review?.analysis;
  const sentences = metrics && review ? toSentences(review.transcript.items, metrics) : [];
  const feedbackMoments = review?.feedback?.moments ?? [];
  const words = review ? wordTimes(review.transcript.items) : [];
  const moments = [...momentsFromAnalysis(metrics, words), ...momentsFromFeedback(feedbackMoments)].sort((a, b) => a.at - b.at);
  const categories = review?.feedback?.categories;
  const takeLabel = example ? (recordingId === "example-strong" ? "STRONGER DELIVERY" : "ROOM TO IMPROVE") : formatTake(take.take).toUpperCase();

  const canSeek = Boolean(audioUrls[recordingId]) && !audioFailed;
  const practiceHref = `/projects/${take.project_id}/new`;
  // Play from `seconds` and bring the sentence at `eventAt` into view. The two
  // differ for a pause, which is played from the word before it.
  const playFrom = (seconds: number, eventAt = seconds) => {
    setSeekRequest({ seconds });
    setRevealRequest({ seconds: eventAt });
  };

  return (
    <PageShell>
      {/* 1. Context and the way back to practicing */}
      <div className="flex w-full flex-col gap-4">
        <PageHeading
          crumb={`${project.project_title.toUpperCase()} / ${takeLabel}`}
          crumbHref={`/projects/${take.project_id}`}
          action={!example && <RecordingActions recording={take}
            menuLabel={`Actions for ${formatTake(take.take)}`}
            label={`${project.project_title} · ${formatTake(take.take)}`}
            onDeleted={() => router.replace(`/projects/${take.project_id}?notice=recording-trashed`)} />}
          title={example ? "Example review" : live || metrics ? "Your results" : "Your demo recording"}
          subtitle={`${formatDate(take.created_at)}${metrics ? ` · ${formatClock(metrics.speaking_duration_seconds)} speaking time` : ""}${live ? "" : " · Local preview"}`}
        />
        {/* Once there is a review, its next step below is the main action, so this stays a quiet link. */}
        {!example && <span>{review
          ? <Link href={practiceHref} className="nav-link font-semibold text-teal underline decoration-2 underline-offset-4">New attempt →</Link>
          : <ButtonLink href={practiceHref}>New attempt →</ButtonLink>}</span>}
      </div>

      {!metrics && live && !reviewLoadFailed && <ReviewSkeleton />}
      {!metrics && (!live || reviewLoadFailed) && (
        <div className="w-full rounded-lg border-2 border-line bg-pale p-6">
          <h2 className="font-display text-2xl font-bold text-ink">{live ? "Review could not load" : "Analysis is not connected"}</h2>
          <p className="mt-2 text-muted">{live ? "Your recording is complete, but its transcript and feedback could not be loaded." : "This recording belongs to this presentation and is available for playback during this browser session. The local demo does not generate transcript, scores, or coaching."}</p>
          {live && <Button variant="secondary" onClick={retryReview}>Retry loading review</Button>}
        </div>
      )}

      {!example && <p className="max-w-3xl text-muted">{moments.length > 0
        ? "Replay a highlighted moment, choose one thing to work on, then record a new attempt."
        : "Listen back to your recording, then record a new attempt."} Another attempt stays in this presentation{live ? " so you can compare measurements" : ""}.</p>}

      {/* 2. The takeaway: one strength, one priority */}
      {review && <Takeaway review={review} metrics={metrics} canSeek={canSeek} onSeek={playFrom} />}

      {/* 3. The three measures */}
      {metrics && (
        <section aria-labelledby="scores-heading" className="flex w-full flex-col gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="scores-heading" className="font-display text-2xl font-bold text-ink">Your scores</h2>
            <Link href="/rubric" className="nav-link text-sm font-semibold text-teal">How scoring works →</Link>
          </div>
          <ScoreCards metrics={metrics} categories={categories} />
        </section>
      )}

      {/* 4. Review: listen, replay moments and read along in one place */}
      <section aria-labelledby="listen-heading" data-surface="dark" className="frame-panel w-full rounded-xl p-4 sm:p-7">
        <div className={`grid gap-x-8 gap-y-7 ${review ? "lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" : ""}`}>
          <div className="flex min-w-0 flex-col gap-5">
            <h2 id="listen-heading" className="font-display text-2xl font-bold text-cream">Listen back</h2>
            {/* The tips point at the player itself, not the whole tall panel. */}
            <div data-tour="listen-back">
            <AudioReviewPlayer audioUrl={audioUrls[recordingId]} durationSeconds={metrics?.duration_seconds} seekRequest={seekRequest}
              unavailableMessage={live ? (audioLinkFailedFor === recordingId ? "This recording couldn’t be loaded. Refresh the page to try again." : "Loading audio…") : undefined}
              moments={moments} onTimeChange={setCurrentTime} onLoadError={handleAudioError} onMomentSelect={(moment) => {
                setRevealRequest({ seconds: moment.at });
                if ((moment.kind === "strength" || moment.kind === "improve") && moment.observation && moment.nextStep) setSelectedMoment({
                  id: moment.id ?? `${moment.at}`,
                  start_seconds: moment.at,
                  end_seconds: moment.end ?? moment.at,
                  text: moment.text ?? moment.label,
                  kind: moment.kind,
                  observation: moment.observation,
                  next_step: moment.nextStep,
                });
              }} />
            </div>
            {selectedMoment && (
              <div key={selectedMoment.id} className="appear rounded-xl border-2 border-night-line bg-night-soft p-4 text-mint" aria-live="polite">
                <p className="font-mono text-xs uppercase text-amber">{selectedMoment.kind === "strength" ? "Strength" : "Try this"} · {selectedMoment.text}</p>
                <p className="mt-2 text-[15px]">{selectedMoment.observation}</p>
                <p className="mt-1 text-[15px] text-cream"><span className="font-semibold">Next step:</span> {selectedMoment.next_step}</p>
              </div>
            )}
            {review && <EvidenceList review={review} metrics={metrics} canSeek={canSeek} onSeek={playFrom} />}
          </div>
          {review && (sentences.length > 0 ? (
            <div className="min-w-0 lg:pt-14">
              <SyncedTranscript
                sentences={sentences}
                pauses={metrics?.pauses ?? []}
                moments={feedbackMoments}
                currentTime={currentTime}
                canSeek={canSeek}
                onSeek={(seconds) => setSeekRequest({ seconds })}
                revealRequest={revealRequest}
              />
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2 lg:pt-14">
              <h3 className="font-display text-xl font-bold text-cream">Transcript</h3>
              <p className="text-mint">{review.transcript.text || "No transcript available."}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 5. One thing to do next */}
      {review && !example && <NextStep review={review} metrics={metrics} practiceHref={practiceHref} />}

      {/* 6. History, once there is something to compare */}
      {!example && <ProgressCharts takes={getTakes(recordings, take.project_id)} single="note" />}
      {!live && <p className="text-xs text-muted">Demo sample scores are shown only for the seeded recording. New local recordings have no calculated scores.</p>}
      {error && !reviewLoadFailed && <p className="text-sm text-amber" role="alert">{error}</p>}
      {/* First results after a finished walkthrough: point out what is here, once. */}
      <ContextTips area="results" steps={RESULTS_TIPS} ready={Boolean(review && metrics) && !signInOpen} />
    </PageShell>
  );
}

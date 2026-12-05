"use client";

import { Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { RecordingActions } from "@/components/RecordingActions";
import { PresentationActions } from "@/components/PresentationActions";
import { ButtonLink, buttonClass } from "@/components/Button";
import { ProjectSkeleton } from "@/components/LoadingSkeleton";
import { MascotState } from "@/components/MascotState";
import { LoadFailed } from "@/components/LoadFailed";
import { PageHeading, PageShell } from "@/components/PageHeading";
import { ProgressCharts } from "@/components/ProgressCharts";
import { useAppStore } from "@/lib/live-store";
import { EXAMPLE_PROJECT_ID } from "@/lib/api";
import {
  formatClock,
  formatDate,
  formatTake,
  getProject,
  getTakes, isRemoved, notFoundDetail } from "@/lib/recordings";
import type { Take } from "@/lib/types";

const columns = "md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.3fr)_180px]";

function TakeResult({ take }: { take: Take }) {
  const m = take.summary_metrics;
  if (m) {
    return `${m.words_per_minute} / ${m.fillers_per_100_words} / ${m.pauses_per_speaking_minute}`;
  }
  if (take.status === "COMPLETE") return "Local demo · no scores";
  if (take.status === "FAILED") return take.failure_reason ?? "Failed";
  if (isRemoved(take.status)) return "Removed";
  return "Processing…";
}

function TakeAction({ take }: { take: Take }) {
  if (take.status === "COMPLETE") {
    return (
      <Link href={`/recordings/${take.recording_id}`} className={buttonClass("review")}>
        Review →
      </Link>
    );
  }
  // Nothing to open for a failed or removed take.
  if (take.status === "FAILED" || isRemoved(take.status)) return null;
  return (
    <Link href={`/recordings/${take.recording_id}/analyzing`} className="nav-link font-semibold text-teal underline decoration-2 underline-offset-4">
      Status →
    </Link>
  );
}

function takeName(take: Take) {
  if (take.recording_id === "example-strong") return "Stronger delivery";
  if (take.recording_id === "example-improve") return "Room to improve";
  return formatTake(take.take);
}

export default function ProjectPage() {
  return <Suspense fallback={<PageShell><ProjectSkeleton /></PageShell>}><ProjectContent /></Suspense>;
}

function ProjectContent() {
  const search = useSearchParams();
  const { projectId } = useParams<{ projectId: string }>();
  const { projects, recordings, ready, error, loadError, reload, live } = useAppStore();
  if (!ready) return <PageShell><ProjectSkeleton /></PageShell>;
  if (loadError) return <PageShell><LoadFailed message={loadError} onRetry={reload} /></PageShell>;
  const project = getProject(projects, projectId);
  if (!project) return <PageShell><MascotState message="Presentation not found." detail={notFoundDetail(live)}><ButtonLink href="/">All presentations</ButtonLink></MascotState></PageShell>;

  const takes = getTakes(recordings, projectId);
  const example = projectId === EXAMPLE_PROJECT_ID;
  // Charts show measurements; ProgressCharts labels which attempts were actually scored.
  const hasMeasurements = takes.some((take) => take.summary_metrics);

  return (
    <PageShell>
      <div className="flex w-full flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <PageHeading
          crumb={example ? "EXAMPLE SPEECHES" : "ALL PRESENTATIONS"}
          crumbHref="/"
          title={project.project_title}
          plainTitle
          subtitle={example ? "Two scored speeches with detailed reviews" : `${takes.length} ${takes.length === 1 ? "attempt" : "attempts"} · Created ${formatDate(project.created_at, true)}`}
        />
        {!example && <ButtonLink href={`/projects/${projectId}/new`}>+ New attempt</ButtonLink>}
      </div>
      {search.get("notice") === "recording-trashed" && <p role="status" className="text-sm text-teal">Recording moved to Trash</p>}
      {project.description && <p className="w-full whitespace-pre-wrap break-words text-muted">{project.description}</p>}
      {error && <p className="w-full text-sm text-rust" role="alert">{error}</p>}

      {/* The attempts come first: they are what people come here to open. The comparison
          supports them below, as an open section rather than another card. */}
      <section aria-labelledby="attempts-heading" className="flex w-full flex-col">
          <h2 id="attempts-heading" className="font-display text-2xl font-bold text-ink">{example ? "Compare the speeches" : "Your attempts"}</h2>
          <div className={`label hidden gap-6 pt-4 pb-2 md:grid ${columns}`}>
            <span>{example ? "Speech" : "Attempt"}</span>
            <span>Date / speaking time</span>
            <span>Pace / fillers / pauses</span>
          </div>
          <ul className="mt-2 border-b-2 border-line md:mt-0">
            {[...takes].reverse().map((take) => (
              <li
                key={take.recording_id}
                className={`grid items-center gap-1.5 border-t-2 border-line py-4 md:gap-6 ${columns}`}
              >
                <span className="text-lg font-bold text-ink">{takeName(take)}</span>
                <span className="text-[15px] text-muted">
                  {formatDate(take.created_at)}
                  {/* Speaking time is what scoring needs 60 s of: first to last word, minus pauses. */}
                  {take.summary_metrics && ` · ${formatClock(take.summary_metrics.speaking_duration_seconds)} speaking time`}
                </span>
                <span className={`text-base tabular-nums ${take.status === "FAILED" ? "text-rust" : "text-teal"}`}>
                  <TakeResult take={take} />
                </span>
                <span className="mt-1.5 flex w-full items-center justify-between gap-3 md:mt-0">
                  <span><TakeAction take={take} /></span>
                  <RecordingActions recording={take} menuLabel={`Actions for ${takeName(take)}`} label={`${project.project_title} · ${takeName(take)}`} />
                </span>
              </li>
            ))}
            {takes.length === 0 && <li className="border-t-2 border-line py-5 text-muted">No attempts yet. Choose New attempt to record or upload one.</li>}
          </ul>
      </section>

      {hasMeasurements && !example && (
        <section aria-label="Comparison across attempts" className="w-full">
          <ProgressCharts takes={takes} />
        </section>
      )}

      <p className="text-sm text-muted">
        Units: WPM / fillers per 100 words / pauses per speaking-minute.{hasMeasurements && " Shading marks the target range for a score of 4."}
      </p>
      {!example && (
        <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 border-t-2 border-line pt-4">
          <PresentationActions project={project} takes={takes} />
        </div>
      )}
    </PageShell>
  );
}

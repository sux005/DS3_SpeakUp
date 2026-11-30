"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { pageColumn } from "@/components/PageHeading";
import { Button, ButtonLink } from "@/components/Button";
import { HomeSkeleton } from "@/components/LoadingSkeleton";
import { LoadFailed } from "@/components/LoadFailed";
import { DuskScene } from "@/components/DuskScene";
import { MascotCoach } from "@/components/MascotCoach";
import { guideLine } from "@/lib/recorder-bubble";
import { Coachmarks, ContextTips, RECORDER_TIPS, WelcomeDialog, type CoachStep, type GuideMessage } from "@/components/Walkthrough";
import { finishWelcome, rememberReturning, replayWalkthrough, skipWelcome, useTour } from "@/lib/tour";
import { RecorderUploader, type RecorderError, type RecorderStatus } from "@/components/RecorderUploader";
import { useAuth, useRequireSignIn } from "@/lib/auth";
import { useAppStore } from "@/lib/live-store";
import { EXAMPLE_PROJECT_ID } from "@/lib/api";
import { formatDate, formatTake, getTakes } from "@/lib/recordings";
import { hasRubricScores } from "@/lib/scores";
import { UNSAVED_RECORDING_WARNING } from "@/lib/unsaved-recording";
import type { Take } from "@/lib/types";

// What happened to a presentation's latest attempt, and where to go for it.
function latestAttempt(take: Take) {
  const label = formatTake(take.take);
  if (take.status === "COMPLETE") {
    // Measurements alone are not scores: a take with too little speech is measured but unscored.
    const note = hasRubricScores(take.summary_metrics) ? `${label} is scored`
      : take.summary_metrics?.rubric_status === "insufficient_speech" ? `${label} is too short to score`
      : take.summary_metrics ? `${label} is measured, not scored`
      : `${label} is recorded`;
    return { note, href: `/recordings/${take.recording_id}`, action: `Review ${label.toLowerCase()}` };
  }
  if (take.status === "FAILED") return { note: `${label} failed` };
  if (take.status === "DELETED" || take.status === "PURGE_PENDING") return { note: `${label} was removed` };
  return { note: `${label} is processing`, href: `/recordings/${take.recording_id}/analyzing`, action: "View status" };
}

// The welcome: what SpeakUp is for and how a practice goes. Then the home
// coachmarks point at the real starting controls. Nothing here records,
// asks for the microphone or creates anything.
const WELCOME: GuideMessage[] = [
  {
    title: "Hi! I’m your practice guide.",
    body: "SpeakUp helps you rehearse a presentation out loud. Record or upload a talk, and you get a transcript plus your pace, filler words and pauses.",
  },
  {
    title: "How a practice goes",
    body: "Record, listen back, then submit. A minute or two later you can replay every filler and pause, and try again. I won’t start anything for you.",
  },
];

const HOME_STEPS: CoachStep[] = [
  {
    target: "start-practice",
    title: "Guided practice",
    body: "Start here for a first score. You get an easy topic, a few points to cover and up to two minutes.",
  },
  {
    target: "new-presentation",
    title: "Your own presentation",
    body: "Record or upload your real talk. Each time you practice it again, it becomes a new attempt you can compare.",
  },
  {
    target: "nav-presentations",
    title: "Your presentations",
    body: "Everything you record is kept under My presentations, with each attempt and its results.",
  },
  {
    target: "how-it-works",
    title: "Want the details?",
    body: "How it works walks through each step, and the Rubric explains every score. When you open a recorder or your first results, I’ll point out what’s there.",
  },
];

export default function Home() {
  const router = useRouter();
  const { projects, recordings, reviews, createProject, createRecording, limits, ready, error, live, loadError, reload } = useAppStore();
  const { configured: accounts, user, signInOpen } = useAuth();
  const requireSignIn = useRequireSignIn();
  const signedOut = accounts && !user;
  const exampleProject = projects.find((project) => project.project_id === EXAMPLE_PROJECT_ID);
  // A finished, scored take to point newcomers at, when one exists.
  const scored = recordings.find((recording) => recording.status === "COMPLETE" && reviews[recording.recording_id]?.analysis);
  const [creating, setCreating] = useState(false);
  const [recorderStatus, setRecorderStatus] = useState<RecorderStatus>("idle");
  const [recorderError, setRecorderError] = useState<RecorderError | null>(null);
  const [title, setTitle] = useState("");
  const pendingProject = useRef<{ name: string; id: string } | null>(null);
  const newPresentationRef = useRef<HTMLElement>(null);
  const tour = useTour();
  // "Replay walkthrough" opens the welcome even for someone with presentations.
  const [replaying, setReplaying] = useState(false);
  // After the welcome, the coachmarks on this page.
  const [coaching, setCoaching] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!creating) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    newPresentationRef.current?.scrollIntoView?.({ behavior: reducedMotion ? "instant" : "smooth", block: "center" });
  }, [creating]);

  // Once there are presentations, the next first paint should use the compact hero.
  useEffect(() => {
    if (ready && projects.some((project) => project.project_id !== EXAMPLE_PROJECT_ID)) rememberReturning();
  }, [ready, projects]);

  function startCoaching() {
    finishWelcome();
    setReplaying(false);
    setCoaching(true);
  }

  // Skipping returns focus to the page heading, the top of what was behind the welcome.
  function skip() {
    skipWelcome();
    setReplaying(false);
    setCoaching(false);
    queueMicrotask(() => headingRef.current?.focus());
  }

  // Finishing the tips leaves focus on the first way to start practicing.
  function endCoaching(how: "finished" | "skipped") {
    setCoaching(false);
    if (how === "skipped") skipWelcome();
    queueMicrotask(() => (document.querySelector<HTMLElement>('[data-tour="start-practice"]') ?? headingRef.current)?.focus());
  }

  function replay() {
    replayWalkthrough();
    setCoaching(false);
    setReplaying(true);
  }

  // Cancel hides the recorder, which would drop a take, so it asks first.
  // Returns whether it closed.
  function cancelCreating() {
    if (recorderStatus !== "idle" && !window.confirm(UNSAVED_RECORDING_WARNING)) return false;
    setCreating(false);
    setRecorderStatus("idle");
    return true;
  }

  // Closing from inside the panel removes the focused button, so focus returns to
  // the control that opens the panel again.
  const newPresentationButtonRef = useRef<HTMLButtonElement>(null);
  const [focusNewButton, setFocusNewButton] = useState(false);
  useEffect(() => {
    if (!focusNewButton) return;
    newPresentationButtonRef.current?.focus();
    queueMicrotask(() => setFocusNewButton(false));
  }, [focusNewButton]);
  function closeFromPanel() {
    if (cancelCreating()) setFocusNewButton(true);
  }

  async function startPresentation(audio: Blob, filename: string) {
    // Throwing keeps the take in the recorder; only "saved" counts as saved.
    if (!ready) throw new Error("Your presentations are still loading. Try again in a moment.");
    const name = title.trim() || `Presentation ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date())}`;
    let projectId = pendingProject.current?.name === name ? pendingProject.current.id : undefined;
    if (!projectId) {
      projectId = await createProject(name, "");
      pendingProject.current = { name, id: projectId };
    }
    const recordingId = await createRecording(projectId, audio, filename);
    router.push(`/recordings/${recordingId}/analyzing`);
    return "saved" as const;
  }

  // Most recently worked-on presentation first: by its latest attempt, else by when it was created.
  const presentations = projects.filter((project) => project.project_id !== EXAMPLE_PROJECT_ID)
    .map((project) => {
      const takes = getTakes(recordings, project.project_id);
      const last = takes.at(-1);
      return { project, attempts: takes.length, last, touched: last?.created_at ?? project.created_at };
    })
    .sort((a, b) => b.touched.localeCompare(a.touched));
  const [recent, ...others] = presentations;
  // A failed load is not a first visit: the error and Retry come first.
  const firstVisit = ready && !loadError && presentations.length === 0;
  const latest = recent?.last && latestAttempt(recent.last);
  const quietEmpty = ready && !loadError && !recent && !signedOut;
  // A first visit with nothing to list or explain below the hero skips the empty band.
  const nothingBelowHero = quietEmpty && !creating && !exampleProject && !scored && !error && live;

  // The welcome opens for a first visit (or a replay), never over an open recorder,
  // a take in progress or the sign-in window.
  const showWelcome = tour?.welcome === "pending" && (firstVisit || replaying) && !creating && recorderStatus === "idle" && !signInOpen && !coaching;

  return (
    <main className="flex w-full flex-col">
      {/* The dusk jungle runs edge to edge. It is taller on a first visit and steps
          back once there are presentations. */}
      <section aria-labelledby="home-heading" data-surface="dark" className="relative isolate w-full overflow-hidden border-b-2 border-outline bg-night">
        <DuskScene eager className="-z-20" position="50% 40%" />
        {/* A navy wash behind the text keeps it readable across every crop of the artwork. */}
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-b from-night/85 via-night/25 to-night/85 md:bg-linear-to-r md:from-night/90 md:via-night/50 md:to-night/0" />
        <div className={`${pageColumn} flex flex-col gap-8 ${firstVisit ? "pt-12 pb-14 md:pt-24 md:pb-28" : "pt-6 pb-6 md:pt-14 md:pb-14"}`}>
          <div className="flex max-w-xl flex-col items-start gap-4">
            <h1 id="home-heading" ref={headingRef} tabIndex={-1} className={`outline-none font-pixel leading-[1.05] font-bold text-cream ${firstVisit ? "text-[2.6rem] md:text-6xl" : "text-[2rem] md:text-5xl"}`}>Practice your next presentation</h1>
            {/* Returning visitors on phones go straight to their presentations below. */}
            <p className={`text-[17px] text-cream/90 md:block md:text-lg ${firstVisit ? "" : "hidden"}`}>
              Record or upload a talk. SpeakUp gives you a transcript and measures your pace, filler words and pauses, with every moment ready to replay.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {firstVisit && <ButtonLink href="/practice" data-tour="start-practice">Try a 2-minute practice speech</ButtonLink>}
              <Button ref={newPresentationButtonRef} data-tour="new-presentation" variant={firstVisit || recent ? "secondary" : "primary"} disabled={!ready} aria-expanded={creating} aria-controls="new-presentation" onClick={() => creating ? cancelCreating() : requireSignIn(() => setCreating(true))}>
                {creating ? "Cancel" : "+ New presentation"}
              </Button>
              {!firstVisit && <ButtonLink variant="secondary" href="/practice" data-tour="start-practice">2-minute practice</ButtonLink>}
            </div>
            <div className="flex flex-wrap items-center gap-x-5 text-[15px] font-semibold">
              <Link href="/how-it-works" data-tour="how-it-works" className="nav-link gap-1.5 text-cream underline-offset-4">How it works <span aria-hidden="true">→</span></Link>
              {tour !== null && !showWelcome && !coaching && !creating && (
                <button type="button" onClick={replay} className="nav-link cursor-pointer text-cream/85 underline-offset-4">
                  Replay walkthrough
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
      {showWelcome && <WelcomeDialog messages={WELCOME} onStart={startCoaching} onSkip={skip} />}
      {coaching && <Coachmarks steps={HOME_STEPS} onDone={endCoaching} label="Walkthrough" />}
      <ContextTips area="recorder" steps={RECORDER_TIPS} ready={creating && recorderStatus === "idle" && !signInOpen && !coaching && !showWelcome} />

      <div className={`${pageColumn} relative flex flex-col items-start gap-8 pt-8 pb-4 ${nothingBelowHero ? "hidden" : ""}`}>
        {creating && (
          <section ref={newPresentationRef} id="new-presentation" data-surface="dark" className="frame-panel relative z-10 flex w-full flex-col gap-8 rounded-md p-6 md:flex-row md:items-end md:gap-10 md:p-8">
            {/* The same framed navy panel, with the guide, as every other recorder. */}
            <div className="flex min-w-0 flex-1 flex-col gap-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-2xl font-bold text-cream">Start with your audio</h2>
                <p className="mt-1.5 text-cream/85">Upload a file or record now. We’ll create the presentation when you start the review.</p>
              </div>
              {/* The hero's Cancel can be scrolled out of view; this cancels from where you are.
                  Top right of the whole panel on wider screens, beside the heading on phones. */}
              <button type="button" onClick={closeFromPanel} aria-label="Cancel new presentation"
                className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border-2 border-cream/60 px-3 text-sm font-semibold text-cream hover:border-cream md:absolute md:top-5 md:right-5">
                <span aria-hidden="true">×</span>Cancel
              </button>
            </div>
            <label className="flex max-w-xl flex-col gap-2 font-semibold text-cream">
              Presentation title (optional)
              <input maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)}
                className="rounded-md border-2 border-outline bg-cream p-3 text-base font-normal text-night placeholder:text-night/70" placeholder="We’ll use today’s date if you skip this" />
            </label>
            <RecorderUploader live={live} maxAudioBytes={limits.max_audio_upload_bytes}
              maxAudioDurationSeconds={limits.max_audio_duration_seconds}
              submitLabel="Start presentation with audio"
              onStatusChange={setRecorderStatus}
              onErrorChange={setRecorderError}
              onSubmit={startPresentation} />
            </div>
            <MascotCoach state="recording">{guideLine(recorderStatus, recorderError)}</MascotCoach>
          </section>
        )}

        {exampleProject && (
          <section aria-labelledby="examples-heading" className="relative z-10 w-full border-t-2 border-line pt-6">
            <p className="label">Explore before you record</p>
            <h2 id="examples-heading" className="mt-2 font-display text-2xl font-bold text-ink">Example speeches</h2>
            <p className="mt-2 max-w-2xl text-muted">Hear a stronger delivery and one with clear areas to improve. Open either detailed review to see how SpeakUp explains pace, filler words, and pauses.</p>
            <Link href={`/projects/${EXAMPLE_PROJECT_ID}`} className="mt-4 inline-block font-semibold text-teal underline decoration-2 underline-offset-4">Explore the example speeches →</Link>
          </section>
        )}

        <section aria-labelledby={quietEmpty ? undefined : "presentations-heading"} className="flex w-full flex-col gap-6">
          {/* A first visit has nothing to list yet: the hero's two starting paths are the next step. */}
          {!quietEmpty && <h2 id="presentations-heading" className={recent ? "sr-only" : "font-display text-[28px] font-bold text-ink"}>Your presentations</h2>}
          {/* A failed load gets its own screen with Retry; this line is for other errors, such as a failed save. */}
          {error && error !== loadError && error !== recorderError?.message && <p className="text-sm text-rust" role="alert">{error}</p>}
          {!ready ? <HomeSkeleton label={live ? "Loading presentations…" : "Loading local presentations…"} /> : loadError ? (
            <LoadFailed message={loadError} onRetry={reload} />
          ) : !recent ? (
            signedOut && (
              <div className="flex flex-col gap-1">
                <p className="text-lg font-semibold text-ink">Sign in to see your presentations.</p>
                <p className="text-muted">Your recordings and scores are saved to your account, so you can track progress over time.</p>
              </div>
            )
          ) : (
            <>
              {/* The returning visitor's main task, in the same framed navy panel as the guide. */}
              <article data-surface="dark" className="frame-panel relative z-10 flex w-full flex-col gap-5 rounded-md p-6 md:flex-row md:items-end md:justify-between md:p-7">
                <div className="flex min-w-0 flex-col gap-2">
                  <p className="label text-mint">Pick up where you left off</p>
                  <h3 className="text-[26px] leading-tight font-bold break-words text-cream">{recent.project.project_title}</h3>
                  <p className="flex flex-wrap items-center gap-x-2 text-[15px] text-cream/85">
                    <span>{recent.attempts} {recent.attempts === 1 ? "attempt" : "attempts"}</span>
                    {recent.last && latest && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Last attempt {formatDate(recent.last.created_at)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{latest.note}</span>
                        {latest.href && (
                          <Link href={latest.href} className="font-semibold text-amber underline decoration-2 underline-offset-4">{latest.action}</Link>
                        )}
                      </>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-3">
                  {/* While the new-presentation recorder is open, its submit is the one main action. */}
                  <ButtonLink variant={creating ? "secondary" : "primary"} href={`/projects/${recent.project.project_id}/new`}>+ New attempt</ButtonLink>
                  <ButtonLink variant="secondary" href={`/projects/${recent.project.project_id}`}>Open presentation →</ButtonLink>
                </div>
              </article>

              {others.length > 0 && (
                <div className="flex w-full flex-col gap-3">
                  <h2 className="font-display text-2xl font-bold text-ink">Other presentations</h2>
                  <ul className="w-full border-y-2 border-line">
                    {others.map(({ project, attempts, last }) => (
                      <li key={project.project_id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t-2 border-line py-3.5 first:border-t-0">
                        <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-baseline gap-x-3">
                          <h3 className="text-[17px] font-bold break-words text-ink">{project.project_title}</h3>
                          <p className="flex flex-wrap gap-x-2 text-sm text-muted">
                            <span>{attempts} {attempts === 1 ? "attempt" : "attempts"}</span>
                            {last && <><span aria-hidden="true">·</span><span>Last attempt {formatDate(last.created_at)}</span></>}
                          </p>
                        </div>
                        <Link href={`/projects/${project.project_id}`} className="nav-link text-[15px] font-semibold text-teal">Open presentation →</Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>

        <div className="flex flex-col gap-2">
          {scored && (
            <p className="text-muted">
              New here?{" "}
              <Link href={`/recordings/${scored.recording_id}`} className="font-semibold text-teal underline decoration-2 underline-offset-4">
                See what a finished review looks like
              </Link>
              .
            </p>
          )}
          {/* Without presentations, the section above already asks a signed-out visitor to sign in. */}
          {signedOut ? recent && <p className="text-sm text-muted">Sign in to save your recordings and scores to your SpeakUp account.</p>
            : !live && <p className="text-sm text-muted">Local demo data stays in this browser. AWS sign-in and sync are not connected.</p>}
        </div>
      </div>
    </main>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { pageColumn } from "@/components/PageHeading";
import { Button, ButtonLink } from "@/components/Button";
import { HomeSkeleton } from "@/components/LoadingSkeleton";
import { LoadFailed } from "@/components/LoadFailed";
import { DuskScene } from "@/components/DuskScene";
import { HelpMenu } from "@/components/HelpMenu";
import { MascotCoach } from "@/components/MascotCoach";
import { guideLine } from "@/lib/recorder-bubble";
import { Coachmarks, ContextTips, RECORDER_TIPS, SceneGuide, type CoachStep, type GuideMessage } from "@/components/Walkthrough";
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
    title: "Hey! Ready to practice together?",
    body: "Record a talk or upload one, and I’ll help you look at your pace, filler words and pauses, one step at a time.",
  },
  {
    title: "How a practice goes",
    body: "Record, listen back, then submit. A minute or two later you can replay every filler and pause, and try again.",
  },
  {
    title: "Where to start",
    body: "Try the 2-minute warm-up for a first score, or start a presentation with your own talk. I won’t start anything for you.",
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
    target: "help",
    title: "Help is here",
    body: "Open Help for a written guide to each step, or to see this walkthrough again. The Rubric explains every score. When you open a recorder or your first results, I’ll point out what’s there.",
  },
];

// A few fireflies over the artwork's own: soft, slow twinkles that stop under reduced motion.
const FIREFLIES = [[8, 62, 0], [17, 38, 1.4], [29, 74, 2.6], [44, 55, 0.7], [58, 68, 3.1], [66, 41, 1.9], [74, 77, 0.3], [83, 52, 2.2], [91, 66, 1.1], [36, 30, 3.6]];
function Fireflies() {
  return (
    <div className="absolute inset-0 overflow-hidden">
      {FIREFLIES.map(([left, top, delay]) => (
        <span key={`${left}-${top}`} className="firefly" style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${delay}s` }} />
      ))}
    </div>
  );
}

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
  const [description, setDescription] = useState("");
  const pendingProject = useRef<{ name: string; description: string; id: string } | null>(null);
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
    let projectId = pendingProject.current?.name === name && pendingProject.current.description === description ? pendingProject.current.id : undefined;
    if (!projectId) {
      projectId = await createProject(name, description);
      pendingProject.current = { name, description, id: projectId };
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

  // The welcome appears in the scene for a first visit (or a replay), never over an
  // open recorder, a take in progress or the sign-in window.
  const showWelcome = tour?.welcome === "pending" && (firstVisit || replaying) && !creating && recorderStatus === "idle" && !signInOpen && !coaching;
  // The landing is the full scene for newcomers; returning visitors get a compact band.
  // A replay keeps the hero's size, so the guide arrives without the page jumping.
  const immersive = firstVisit;

  return (
    <main className="relative isolate flex w-full flex-col">
      {/* The dusk jungle runs edge to edge. It is taller on a first visit and steps
          back once there are presentations. */}
      {/* The hero is not its own stacking layer, so the open Help menu (z-30) stays above
          the content below, and the scene (negative z) runs on behind that content. */}
      <section aria-labelledby="home-heading" data-surface="dark" className="home-hero relative w-full">
        {/* The scene continues past the hero, behind the first content, and fades
            into the page instead of ending at an edge. */}
        <div aria-hidden="true" className="hero-scene pointer-events-none absolute inset-x-0 top-0 -z-10 h-[calc(100%+12rem)]">
          <DuskScene eager position="58% 45%" />
          <Fireflies />
          {/* Contrast only where the text sits: a soft navy shade behind the copy
              (top on phones, left on wider screens), so the sunset, mountains,
              waterfall and foreground stay visible. */}
          <div className="hero-shade absolute inset-0" />
        </div>
        <div className={`${pageColumn} flex flex-col gap-10 ${immersive ? "min-h-[calc(100svh-4.5rem)] justify-between pt-12 pb-10 md:pt-20 md:pb-12 [@media(max-height:640px)]:pt-6 [@media(max-height:640px)]:pb-6 [@media(max-height:640px)]:gap-6" : "pt-6 pb-8 md:pt-14 md:pb-16"}`}>
          <div className="hero-copy flex max-w-4xl flex-col items-start gap-4">
            <p className="frame-tab">SpeakUp <span aria-hidden="true">·</span> Your practice adventure</p>
            <h1 id="home-heading" ref={headingRef} tabIndex={-1} className={`outline-none font-title leading-[1.1] font-normal text-cream uppercase text-[1.75rem] sm:text-[2.1rem] md:text-[3rem] lg:text-[3.6rem] [@media(max-height:640px)]:text-[2.1rem]`}>Practice your <span className="hero-accent block">next presentation</span></h1>
            {/* Returning visitors on phones go straight to their presentations below. */}
            <p className={`max-w-lg text-[17px] ${showWelcome ? "[@media(max-height:640px)]:hidden" : ""} text-cream/90 md:block md:text-lg ${firstVisit ? "" : "hidden"}`}>
              Record or upload a talk. SpeakUp gives you a transcript, measures your pace, filler words and pauses, and coaches you on what to work on next, with every moment ready to replay.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {firstVisit && <ButtonLink href="/practice" data-tour="start-practice">Try a 2-minute practice speech</ButtonLink>}
              <Button ref={newPresentationButtonRef} data-tour="new-presentation" variant={firstVisit || recent ? "secondary" : "primary"} disabled={!ready} aria-expanded={creating} aria-controls="new-presentation" onClick={() => {
                // Starting a presentation ends a replayed welcome, so it never comes back and takes focus.
                setReplaying(false);
                if (creating) cancelCreating();
                else requireSignIn(() => setCreating(true));
              }}>
                {creating ? "Cancel" : "+ New presentation"}
              </Button>
              {!firstVisit && <ButtonLink variant="secondary" href="/practice" data-tour="start-practice">2-minute practice</ButtonLink>}
            </div>
            <p className="max-w-lg text-sm text-cream/85">A presentation keeps all your practice recordings of the same talk together.</p>
            <div className="text-[15px]">
              <HelpMenu onShowAround={replay} canShowAround={tour !== null && !showWelcome && !coaching && !creating} />
            </div>
          </div>
          {showWelcome && <SceneGuide messages={WELCOME} onStart={startCoaching} onSkip={skip} focusOnOpen={replaying} />}
        </div>
      </section>
      {coaching && <Coachmarks steps={HOME_STEPS} onDone={endCoaching} label="Walkthrough" />}
      <ContextTips area="recorder" steps={RECORDER_TIPS} ready={creating && recorderStatus === "idle" && !signInOpen && !coaching && !showWelcome} />

      <div className={`${pageColumn} relative flex flex-col items-start gap-8 pt-8 pb-4 ${nothingBelowHero ? "hidden" : ""}`}>
        {!signedOut && <Link href="/trash" className="nav-link text-sm text-muted underline">Trash</Link>}
        {creating && (
          <section ref={newPresentationRef} id="new-presentation" data-surface="dark" className="frame-panel relative z-10 flex w-full flex-col gap-8 rounded-md p-6 md:flex-row md:items-end md:gap-10 md:p-8">
            {/* The same framed navy panel, with the guide, as every other recorder. */}
            <div className="flex min-w-0 flex-1 flex-col gap-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-2xl font-bold text-cream">Start with your audio</h2>
                <p className="mt-1.5 text-cream/85">Record or upload your own talk, then preview it. We’ll create the presentation when you submit.</p>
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
                className="rounded-md border-2 border-outline bg-cream p-3 text-base font-normal text-night placeholder:text-night/70" placeholder="Defaults to today’s date" />
            </label>
            <label className="flex max-w-xl flex-col gap-2 font-semibold text-cream">
              Description (optional)
              <textarea maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)}
                className="rounded-md border-2 border-outline bg-cream p-3 text-base font-normal text-night" />
            </label>
            <RecorderUploader live={live} maxAudioBytes={limits.max_audio_upload_bytes}
              maxAudioDurationSeconds={limits.max_audio_duration_seconds}
              submitLabel={live ? "Score Audio" : "Analyze demo recording"}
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

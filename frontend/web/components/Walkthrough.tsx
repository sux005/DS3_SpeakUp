"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { buttonClass } from "@/components/Button";
import { PixelGuide } from "@/components/PixelGuide";
import { finishTips, shouldShowTips, useTour, type TipArea } from "@/lib/tour";

export type GuideMessage = { title: string; body: string };
export type CoachStep = GuideMessage & {
  /** The `data-tour` value of the real control this step points at. */
  target: string;
};

// About 45 characters a second; any activation shows the rest at once.
const CHARACTER_MS = 22;

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * Gradually reveals a message. `advance` shows the whole message while it is
 * still appearing and reports false; once it is complete it reports true, so
 * the caller can move on. Nothing advances on its own. Reduced motion shows
 * each message at once.
 */
function useReveal(text: string) {
  const start = () => (prefersReducedMotion() ? text.length : 0);
  const [shown, setShown] = useState(start);
  // A new message starts again from the beginning (React's pattern for
  // adjusting state when a prop changes, without an extra effect).
  const [previousText, setPreviousText] = useState(text);
  if (text !== previousText) {
    setPreviousText(text);
    setShown(start());
  }
  const revealing = shown < text.length;

  useEffect(() => {
    if (!revealing) return;
    const timer = window.setInterval(() => setShown((count) => Math.min(text.length, count + 1)), CHARACTER_MS);
    return () => window.clearInterval(timer);
  }, [revealing, text]);

  const finish = useCallback(() => setShown(text.length), [text]);
  return { shown, revealing, finish };
}

/**
 * Text for a polite live region that is already on the page when it appears.
 * Many screen readers ignore text that is present when a live region is added,
 * so the first message is filled in just after mounting; later changes are
 * announced as they happen.
 */
function useAnnouncement(text: string) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 150);
    return () => window.clearTimeout(timer);
  }, []);
  return ready ? text : "";
}

/**
 * A held Enter or Space repeats its keydown, and a button that changes under
 * the key (Next becoming "Show me around") would take the repeat as a second
 * activation. Only fresh presses count.
 */
function ignoreHeldKey(event: KeyboardEvent) {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
}

/**
 * The guide speaking: its framed portrait (a gentle bob while words appear,
 * still under reduced motion), the message title and body, and a live region
 * that gives screen readers each whole message instead of letter-by-letter text.
 */
function GuideSpeech({ message, titleId, revealing, shown, onActivateText, compact = false, announceTitle = true }: {
  message: GuideMessage;
  titleId: string;
  revealing: boolean;
  shown: number;
  onActivateText: () => void;
  compact?: boolean;
  /** False when focus is on the title already, so it is not read twice. */
  announceTitle?: boolean;
}) {
  const announcement = useAnnouncement(announceTitle ? `${message.title}. ${message.body}` : message.body);
  return (
    <div className="flex items-start gap-4">
      <span aria-hidden="true" className={`guide-portrait frame-portrait shrink-0 p-1.5 ${compact ? "w-16" : "w-24 sm:w-28"} ${revealing ? "guide-talking" : ""}`}>
        <PixelGuide className="w-full" sizes="(min-width: 640px) 112px, 96px" />
      </span>
      <div className="min-w-0 flex-1">
        {/* The title takes focus when the guide opens, so screen readers start on the message.
            It is not a control, so it has no ring: Tab moves on to Skip and Next, which show theirs. */}
        <h2 id={titleId} tabIndex={-1} className={`font-pixel leading-tight font-bold text-cream outline-none ${compact ? "text-lg" : "text-xl sm:text-2xl"}`}>
          {message.title}
        </h2>
        {/* The words appear gradually for sighted readers; screen readers get the whole
            message from the live region instead of letter-by-letter changes. */}
        {/* An invisible copy of the whole message reserves its final height, so the panel
            never grows while words appear (and never slides over what it points at). */}
        <div aria-hidden="true" className={`mt-2 grid leading-relaxed text-cream/90 ${compact ? "text-[15px]" : "text-base sm:text-[17px]"}`}>
          <p className="invisible col-start-1 row-start-1">{message.body}</p>
          <p data-guide-body onClick={revealing ? onActivateText : undefined}
            className={`col-start-1 row-start-1 ${revealing ? "cursor-pointer" : ""}`}>
            {message.body.slice(0, shown)}
          </p>
        </div>
        <p aria-live="polite" className="sr-only">{announcement}</p>
      </div>
    </div>
  );
}

/**
 * The guide's welcome as part of the home scene, like a game's dialogue box:
 * a framed navy panel in the jungle clearing with the dinosaur's portrait
 * breaking out of its top edge. It is ordinary page content, not a modal: the
 * page stays usable and nothing takes focus on load (focus moves into it only
 * when someone asks to see it again, `focusOnOpen`). Text appears gradually;
 * the first activation shows it all, the next moves on, nothing advances on its
 * own. The last message offers "Show me around" (the coachmarks) or "Got it".
 */
export function SceneGuide({ messages, onStart, onSkip, focusOnOpen = false }: {
  messages: GuideMessage[];
  onStart: () => void;
  /** Skip, Escape or "Got it". */
  onSkip: () => void;
  focusOnOpen?: boolean;
}) {
  const titleId = useId();
  const [index, setIndex] = useState(0);
  const message = messages[index];
  const last = index === messages.length - 1;
  const { shown, revealing, finish } = useReveal(message.body);
  // A replay focuses the title, so its first announcement is the body alone.
  const announcement = useAnnouncement(focusOnOpen && index === 0 ? message.body : `${message.title}. ${message.body}`);

  useEffect(() => {
    if (!focusOnOpen) return;
    // Focus without the browser's instant jump, then bring the whole guide into view.
    const title = document.getElementById(titleId);
    title?.focus({ preventScroll: true });
    title?.closest("section")?.scrollIntoView?.({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [focusOnOpen, titleId]);

  function next() {
    if (revealing) return finish();
    if (!last) setIndex(index + 1);
  }

  return (
    <section
      aria-label="Welcome from your guide"
      onKeyDown={(event) => {
        ignoreHeldKey(event);
        if (event.key === "Escape") {
          event.preventDefault();
          onSkip();
        }
      }}
      className="scene-guide relative w-full max-w-4xl pt-5"
    >
      <p className="frame-tab absolute top-0 left-5 z-10">Your guide</p>
      {/* The portrait breaks out above the panel on wider screens, as in the scene's design. */}
      <span aria-hidden="true" className={`guide-portrait frame-portrait absolute -top-24 right-4 z-10 hidden w-40 p-2 md:block lg:w-44 ${revealing ? "guide-talking" : ""}`}>
        <PixelGuide className="w-full" sizes="176px" />
      </span>
      <div data-surface="dark" className="frame-panel rounded-md p-5 pt-8 sm:p-6 sm:pt-8">
        {/* The message keeps clear of the portrait; the actions use the full width. */}
        <div className="md:pr-48 lg:pr-52">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="frame-portrait w-16 shrink-0 p-1 md:hidden"><PixelGuide className="w-full" sizes="64px" /></span>
            <h2 id={titleId} tabIndex={-1} className="font-pixel text-xl leading-tight font-bold text-cream outline-none sm:text-2xl">{message.title}</h2>
          </div>
          <div aria-hidden="true" className="mt-2 grid text-base leading-relaxed text-cream/90 sm:text-[17px]">
            <p className="invisible col-start-1 row-start-1">{message.body}</p>
            <p data-guide-body onClick={revealing ? finish : undefined} className={`col-start-1 row-start-1 ${revealing ? "cursor-pointer" : ""}`}>
              {message.body.slice(0, shown)}
            </p>
          </div>
        </div>
        <p aria-live="polite" className="sr-only">{announcement}</p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="text-sm text-cream/80">{index + 1} of {messages.length}</p>
          <div className="flex flex-wrap items-center gap-2">
            {!last || revealing ? (
              <>
                <button type="button" onClick={onSkip} className="min-h-11 cursor-pointer px-3 text-[15px] font-semibold text-cream underline-offset-4 hover:underline">
                  Skip intro
                </button>
                <button type="button" onClick={next} className="min-h-11 cursor-pointer px-3 text-[15px] font-semibold text-amber underline-offset-4 hover:underline">
                  Next <span aria-hidden="true">→</span>
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={onSkip} className="min-h-11 cursor-pointer px-3 text-[15px] font-semibold text-cream underline-offset-4 hover:underline">
                  Got it
                </button>
                <button type="button" onClick={onStart} className={buttonClass("primary")}>
                  Show me around <span aria-hidden="true">→</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Coachmarks: a non-modal guide panel that points at real controls one at a
 * time. The page stays usable (nothing is inert): the current control is
 * outlined and scrolled into view above the panel, which docks at the bottom
 * of the screen so it never sits on top of what it describes. Steps whose
 * control is not on the page are left out. Escape or "Skip tips" ends them.
 */
export function Coachmarks({ steps, onDone, focusOnStart = true, label = "Guide tips" }: {
  steps: CoachStep[];
  /** Called when the last step is finished or the tips are skipped. */
  onDone: (how: "finished" | "skipped") => void;
  focusOnStart?: boolean;
  label?: string;
}) {
  // Only steps whose control is on the page. Found after the first render, once
  // the controls beside this component have been added to the page.
  const [available, setAvailable] = useState<CoachStep[] | null>(null);
  useEffect(() => {
    const present = steps.filter((step) => document.querySelector(`[data-tour="${step.target}"]`));
    queueMicrotask(() => setAvailable(present));
    // The steps are fixed for the life of this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [index, setIndex] = useState(0);
  // On wider screens the panel docks on the side away from the control it describes.
  const [side, setSide] = useState<"left" | "right">("right");
  // On wider screens the panel sits beside its control (below it, or above when there is
  // no room below) and follows it while the page scrolls; without room it docks instead.
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  // The latest onDone, so a parent's inline callback doesn't re-run the step effect.
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; });
  const panelRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const step = available?.[index];
  const { shown, revealing, finish } = useReveal(step?.body ?? "");

  useEffect(() => {
    if (available === null) return;
    if (!step) {
      done.current("finished");
      return;
    }
    const target = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    if (!target) return;
    target.setAttribute("data-tour-active", "true");
    // The page's scroll padding (set from the panel's height, see globals.css) keeps
    // the control clear of the docked panel and the sticky header, however the
    // scroll goes. A control taller than the space left shows from its top.
    const panelHeight = panelRef.current?.offsetHeight ?? 0;
    const headerBottom = () => document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
    document.documentElement.style.setProperty("--coach-height", `${panelHeight}px`);
    // The sticky header can wrap onto two rows on narrow or zoomed screens.
    document.documentElement.style.setProperty("--coach-top", `${Math.max(0, headerBottom()) + 16}px`);
    const box = target.getBoundingClientRect();
    const away = box.left + box.width / 2 > window.innerWidth / 2 ? "left" : "right";
    queueMicrotask(() => setSide(away));
    const room = window.innerHeight - panelHeight - 120;
    target.scrollIntoView?.({ block: target.offsetHeight > room ? "start" : "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });

    const place = () => {
      const panel = panelRef.current;
      const wide = window.matchMedia?.("(min-width: 640px)").matches ?? false;
      if (!wide || !panel) return setAnchor(null);
      const r = target.getBoundingClientRect();
      // A control scrolled out of view: dock, so the panel and its buttons stay reachable.
      if (r.bottom < headerBottom() || r.top > window.innerHeight) return setAnchor(null);
      const gap = 14, margin = 20;
      let top = r.bottom + gap;
      if (top + panel.offsetHeight > window.innerHeight - margin) {
        // No room below: above, unless that would go under the sticky header.
        top = r.top - panel.offsetHeight - gap;
        if (top < headerBottom() + 8) return setAnchor(null);
      }
      const left = Math.min(Math.max(r.left, margin), window.innerWidth - panel.offsetWidth - margin);
      setAnchor({ top, left });
    };
    let frame = requestAnimationFrame(place);
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    window.addEventListener("scroll", follow, { passive: true });
    window.addEventListener("resize", follow);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", follow);
      window.removeEventListener("resize", follow);
      target.removeAttribute("data-tour-active");
    };
  }, [step, available]);

  useEffect(() => {
    if (focusOnStart && available?.length) document.getElementById(titleId)?.focus();
  }, [focusOnStart, titleId, available]);

  if (!available || !step) return null;
  const last = index === available.length - 1;

  function next() {
    if (revealing) return finish();
    if (last) onDone("finished");
    else setIndex(index + 1);
  }

  function onKeyDown(event: KeyboardEvent) {
    ignoreHeldKey(event);
    if (event.key === "Escape") {
      event.preventDefault();
      onDone("skipped");
    }
  }

  return (
    <section
      ref={panelRef}
      aria-label={label}
      data-surface="dark"
      onKeyDown={onKeyDown}
      style={anchor ? { top: anchor.top, left: anchor.left, right: "auto", bottom: "auto" } : undefined}
      className={`coachmark frame-panel fixed inset-x-3 bottom-3 z-[90] rounded-md p-4 sm:inset-x-auto sm:bottom-5 sm:w-[26rem] sm:p-5 ${side === "left" ? "sm:left-5" : "sm:right-5"}`}
    >
      <GuideSpeech compact message={step} titleId={titleId} revealing={revealing} shown={shown} onActivateText={finish} announceTitle={!(focusOnStart && index === 0)} />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-cream/80">{index + 1} of {available.length}</p>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" onClick={() => onDone("skipped")} className="min-h-11 cursor-pointer px-2.5 text-sm font-semibold text-cream underline-offset-4 hover:underline">
            Skip tips
          </button>
          {index > 0 && (
            <button type="button" onClick={() => {
              setIndex(index - 1);
              // Back disappears on the first step; keep focus in the panel.
              if (index === 1) requestAnimationFrame(() => document.getElementById(titleId)?.focus());
            }} className="min-h-11 cursor-pointer px-2.5 text-sm font-semibold text-cream underline-offset-4 hover:underline">
              <span aria-hidden="true">←</span> Back
            </button>
          )}
          <button type="button" onClick={next} className="min-h-11 cursor-pointer px-2.5 text-sm font-semibold text-amber underline-offset-4 hover:underline">
            {last && !revealing ? "Done" : "Next"} <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>
    </section>
  );
}

// Contextual tips, shown once each after a finished welcome, when their controls exist.
export const RECORDER_TIPS: CoachStep[] = [
  {
    target: "record",
    title: "Record",
    body: "Press Record when you’re ready. A three-second countdown runs first, and your browser asks for the microphone the first time.",
  },
  {
    target: "record",
    title: "Pause, Resume and Stop",
    body: "Once you’re recording, Pause and Resume keep it as one take, and Stop ends it.",
  },
  {
    target: "upload",
    title: "Already have a recording?",
    body: "Upload a WAV, MP3, M4A or WebM file instead of recording.",
  },
  {
    target: "recorder-status",
    title: "Before you submit",
    body: "After you stop, listen back and record again if you like. Submitting uploads the audio for processing, which usually takes a minute or two.",
  },
];

export const RESULTS_TIPS: CoachStep[] = [
  {
    target: "scores",
    title: "Your measurements",
    body: "Pace, filler words and pauses, each with a score from 0 to 4 when there is enough speech. “About this score” shows the bands.",
  },
  {
    target: "listen-back",
    title: "Listen back",
    body: "Press Play, or choose a marker on the timeline, to hear a moment again.",
  },
  {
    target: "transcript",
    title: "Transcript evidence",
    body: "Fillers and pauses are marked in the text. Click a sentence to jump there, or use the filters to see only fillers or pauses.",
  },
  {
    target: "next-step",
    title: "What to try next",
    body: "Record another attempt of this presentation to see what changes.",
  },
];

/**
 * One area's tips, shown once in this browser after the welcome was finished
 * (not skipped). `ready` must say the area is in a safe state: for example the
 * recorder is idle and sign-in is closed. The tips never take focus on their
 * own, and starting to use the area (ready turning false) counts as done.
 */
export function ContextTips({ area, steps, ready }: { area: TipArea; steps: CoachStep[]; ready: boolean }) {
  const tour = useTour();
  const [closed, setClosed] = useState(false);
  const eligible = shouldShowTips(tour, area) && !closed;
  const [started, setStarted] = useState(false);
  if (eligible && ready && !started) setStarted(true);

  useEffect(() => {
    if (started && !ready && !closed) {
      finishTips(area);
      queueMicrotask(() => setClosed(true));
    }
  }, [started, ready, closed, area]);

  if (!eligible || !ready) return null;
  return (
    <Coachmarks
      steps={steps}
      focusOnStart={false}
      label="Tips"
      onDone={() => {
        finishTips(area);
        setClosed(true);
      }}
    />
  );
}
